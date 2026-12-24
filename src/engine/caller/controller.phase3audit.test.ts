/**
 * CALLER Phase 3 の Codex 監査 1/3 の指摘の再現（保存のライフサイクル側）。
 * 保存先の応答は手で開く保留で制御し、実時間の待ちは使わない。
 */
import { describe, expect, it } from 'vitest';
import { CALLER_PRESETS } from './ability';
import type { CallerSettings, CallerStore } from './contract';
import { CallerController } from './controller';
import { restoreSession } from './restore';
import { MemoryCallerStore } from '../../storage/callerMemoryStore';

const MID = CALLER_PRESETS.find((p) => p.id === 'intermediate')!;
const SETTINGS: CallerSettings = {
  players: 1,
  bestOf: 1,
  abilities: [{ first9: MID.first9, average: MID.average }],
  sameAbility: true,
  presetIds: ['intermediate'],
  tempo: { kind: 'fixed', ms: 1200 },
  timeLimitSeconds: null,
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** 保存先の saveSnapshot の次の呼出しを、open するまで保留させる。 */
function holdNextSnapshot(store: MemoryCallerStore) {
  const original = store.saveSnapshot.bind(store);
  let release: (() => void) | null = null;
  store.saveSnapshot = async (...args: Parameters<CallerStore['saveSnapshot']>) => {
    store.saveSnapshot = original;
    await new Promise<void>((resolve) => (release = resolve));
    return original(...args);
  };
  // 書込みは保存の列から非同期に呼ばれるので、呼ばれるのを待ってから開く
  return {
    open: async () => {
      await flush();
      release!();
    },
  };
}

/** 開示を終えて回答段階まで進め、中断して保存した試合を、別の進行役で読み込んで再開の準備をする。 */
async function savedMidVisit(store: MemoryCallerStore) {
  const first = new CallerController(store, () => 0);
  await first.start(SETTINGS, 7, 's1');
  first.next();
  await flush();
  const id = first.getState().session!.pending!.visitId;
  while (first.getState().session!.pending!.stage === 'revealing') first.reveal(id, first.getState().session!.pending!.revealed);
  await flush();
  first.pause();
  await flush();
  const loaded = await store.loadActive();
  if (loaded.kind !== 'ok') throw new Error('not saved');
  return loaded;
}

describe('Phase 3 監査 1/3', () => {
  it('Major 2: 読み込んだ試合の明示的な再開は、保存先の照合（保存の成功）まで回答・開示を止め、競合なら止まる', async () => {
    const store = new MemoryCallerStore();
    const loaded = await savedMidVisit(store);
    const c = new CallerController(store, () => 0);
    expect(c.restore(loaded.session, loaded.visits)).toBe(true);
    const held = holdNextSnapshot(store);
    c.resume();
    expect(c.getState().session!.status).toBe('active');
    expect(c.getState().busy).toBe(true); // 照合が返るまで回答も開示も受け付けない
    await held.open();
    await flush();
    expect(c.getState().busy).toBe(false);

    // 別の進行役（別のタブ）が先に進めていたら、再開の保存は競合して止まる。
    const other = new MemoryCallerStore();
    const again = await savedMidVisit(other);
    const late = new CallerController(other, () => 0);
    late.restore(again.session, again.visits);
    const winner = new CallerController(other, () => 0);
    winner.restore(again.session, again.visits);
    winner.resume();
    await flush();
    late.resume();
    expect(late.getState().busy).toBe(true);
    await flush();
    expect(late.getState().failure).toBe('conflict');
  });

  it('Major 5: 保存が終わっていない間は saving が立つ（更新の確認で未確認として伝える）', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    expect(c.getState().saving).toBe(false);
    const held = holdNextSnapshot(store);
    c.pause();
    expect(c.getState().saving).toBe(true);
    await held.open();
    await flush();
    expect(c.getState().saving).toBe(false);
  });

  it('Major 4: 回答欄の未送信の入力は snapshot に入り、読み込んだ後も同じビジット・段階で戻る', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.next();
    await flush();
    const id = c.getState().session!.pending!.visitId;
    while (c.getState().session!.pending!.stage === 'revealing') c.reveal(id, c.getState().session!.pending!.revealed);
    await flush();
    c.setDraft(id, 'score', '4');
    c.setDraft('other:1', 'score', '9'); // 別のビジットなら無視
    c.pause();
    await flush();
    expect(store.active!.pending!.draft).toEqual({ stage: 'score', text: '4' });
    const loaded = await store.loadActive();
    expect(loaded.kind === 'ok' && loaded.session.pending!.draft).toEqual({ stage: 'score', text: '4' });
    // 形の崩れた入力値は破損として扱う（消さない）
    const bad = { ...store.active!, pending: { ...store.active!.pending!, draft: { stage: 'score', text: 5 } } };
    expect(restoreSession(bad, [])).toEqual({ ok: false, reason: 'corrupt' });
  });

  it('Minor 2: 中断の保存は、その時刻を最終保存として残す', async () => {
    const store = new MemoryCallerStore();
    let now = 0;
    const c = new CallerController(store, () => now);
    await c.start(SETTINGS, 7, 's1');
    now = 70_000;
    c.pause();
    await flush();
    expect(store.active!.updatedAt).toBe(70_000);
  });

  it('監査 2/3 Major 2: 回答欄の入力は、その場で保存を積む（保存が終わるまで saving）', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.next();
    await flush();
    const id = c.getState().session!.pending!.visitId;
    while (c.getState().session!.pending!.stage === 'revealing') c.reveal(id, c.getState().session!.pending!.revealed);
    await flush();
    c.setDraft(id, 'score', '6');
    expect(c.getState().saving).toBe(true);
    await flush();
    expect(c.getState().saving).toBe(false);
    expect(store.active!.pending!.draft).toEqual({ stage: 'score', text: '6' });
  });

  it('続けて打った入力の保存は 1 回にまとめ、最新の入力を書く。書いている途中の入力は次の 1 回で書く', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.next();
    await flush();
    const id = c.getState().session!.pending!.visitId;
    while (c.getState().session!.pending!.stage === 'revealing') c.reveal(id, c.getState().session!.pending!.revealed);
    await flush();
    const before = store.active!.revision;
    for (const text of ['4', '47', '4']) c.setDraft(id, 'score', text);
    await flush();
    expect(store.active!.pending!.draft!.text).toBe('4');
    expect(store.active!.revision).toBe(before + 1);

    const held = holdNextSnapshot(store);
    c.setDraft(id, 'score', '45');
    await flush(); // 書き始めた後の打鍵
    c.setDraft(id, 'score', '451');
    c.setDraft(id, 'score', '45');
    c.setDraft(id, 'score', '456');
    const view = c.getView();
    await held.open();
    await flush();
    expect(c.getState().saving).toBe(false);
    expect(c.getView()).toBe(view); // 書込みの完了だけでは練習の画面を描き直さない
    expect(store.active!.pending!.draft!.text).toBe('456');
    expect(store.active!.revision).toBe(before + 3);

    // 入力の保存に失敗しても、その後の打鍵を含めて再試行で書く
    store.fail = 'quota';
    c.setDraft(id, 'score', '1');
    await flush();
    expect(c.getState().failure).toBe('quota');
    c.setDraft(id, 'score', '12');
    c.setDraft(id, 'score', '123');
    expect(await c.retry()).toBe(true);
    expect(store.active!.pending!.draft!.text).toBe('123');
  });

  it('入力の保存は回答時間のチェックポイントを兼ね、次の期限をそこから数え直す', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.next();
    await flush();
    const id = c.getState().session!.pending!.visitId;
    while (c.getState().session!.pending!.stage === 'revealing') c.reveal(id, c.getState().session!.pending!.revealed);
    await flush();
    c.tick(950);
    c.setDraft(id, 'score', '12');
    await flush();
    expect(store.active!.pending!.elapsedMs).toBe(950);
    expect(c.checkpointDueIn()).toBe(1000);

    // 前の保存が遅くて入力の保存が列で待つ間も、チェックポイントを重ねて積まない
    const held = holdNextSnapshot(store);
    c.tick(1000);
    const before = store.active!.revision;
    c.tick(950);
    c.setDraft(id, 'score', '123');
    c.tick(50);
    await held.open();
    await flush();
    expect(store.active!.pending!.elapsedMs).toBe(2950);
    expect(store.active!.revision).toBe(before + 2);
  });

  it('監査 2/3 Minor 1: 破棄の再試行が成功したら、破棄で無効になった後続の書込みに引きずられず true を返す', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    store.fail = 'quota';
    expect(await c.discard()).toBe(false);
    const original = store.discardActive.bind(store);
    let release: () => void = () => {};
    store.discardActive = async (...args) => {
      await new Promise<void>((resolve) => (release = resolve));
      return original(...args);
    };
    const retrying = c.retry();
    await flush();
    c.pause(); // 破棄の保存を待つ間にタブを隠した
    release();
    expect(await retrying).toBe(true);
    expect(c.getState().session).toBeNull();
    expect(store.active).toBeNull();
  });

  it('監査 2/3 Minor 2: 確定で書く snapshot も、書いた時刻を最終保存として残す', async () => {
    const store = new MemoryCallerStore();
    let now = 0;
    const c = new CallerController(store, () => now);
    await c.start(SETTINGS, 7, 's1');
    c.next();
    await flush();
    const id = c.getState().session!.pending!.visitId;
    while (c.getState().session!.pending!.stage === 'revealing') c.reveal(id, c.getState().session!.pending!.revealed);
    await flush();
    const v = c.getState().session!.pending!.visit;
    const held = holdNextSnapshot(store);
    if (v.result === 'bust') c.submit(id, 'score', { kind: 'bust' });
    else if (v.result === 'checkout') c.submit(id, 'score', { kind: 'game-shot' });
    else c.submit(id, 'score', { kind: 'text', text: String(v.scored) });
    const confirming = c.confirm(id);
    now = 120_000;
    await held.open();
    await confirming;
    expect(store.active!.updatedAt).toBe(120_000);
  });

  it('監査 3/3 Minor 1: 失敗中の破棄（中止）の再試行が成功したら、待つ間に積んだ中断が無効になっても true を返す', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    store.fail = 'quota';
    c.next(); // 開示前の snapshot が失敗する
    await flush();
    expect(c.getState().failure).toBe('quota');
    const original = store.discardActive.bind(store);
    let release: () => void = () => {};
    let calls = 0;
    store.discardActive = async (...args) => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => (release = resolve));
        return { ok: false, reason: 'quota' };
      }
      return original(...args);
    };
    const abandoning = c.abandon(); // 「中止」（この試合を手放す）
    await flush();
    c.pause(); // 破棄を待つ間にタブを隠した（中断の snapshot が積まれる）
    release(); // 破棄も失敗する
    expect(await abandoning).toBe(false);
    expect(c.getState().failure).toBe('quota');
    expect(await c.retry()).toBe(true); // 破棄は成功した（中断の snapshot は手放した試合のものなので書かない）
    expect(c.getState().session).toBeNull();
    expect(store.active).toBeNull();
  });

  it('監査 3/3 Minor 1（失敗は隠さない）: 再試行の破棄がまた失敗したら false を返す', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    store.fail = 'quota';
    expect(await c.discard()).toBe(false);
    store.fail = 'quota';
    expect(await c.retry()).toBe(false);
    expect(c.getState().failure).toBe('quota');
    expect(store.active).not.toBeNull();
  });

  it('監査 3/3 Minor 2: 最終確定の書込みが遅れて後の時刻に書かれても、履歴の finishedAt はその時刻より古くならない', async () => {
    const store = new MemoryCallerStore();
    let now = 0;
    const c = new CallerController(store, () => now);
    await c.start(SETTINGS, 7, 's1');
    for (let guard = 0; guard < 200; guard += 1) {
      c.next();
      await flush();
      const id = c.getState().session!.pending!.visitId;
      while (c.getState().session!.pending!.stage === 'revealing') c.reveal(id, c.getState().session!.pending!.revealed);
      await flush();
      const v = c.getState().session!.pending!.visit;
      const last = v.result === 'checkout';
      const held = last ? holdNextSnapshot(store) : null;
      if (v.result === 'bust') c.submit(id, 'score', { kind: 'bust' });
      else if (v.result === 'checkout') c.submit(id, 'score', { kind: 'game-shot' });
      else c.submit(id, 'score', { kind: 'text', text: String(v.scored) });
      now = last ? 1000 : now + 10;
      const confirming = c.confirm(id);
      if (held !== null) {
        now = 120_000; // 先の保存を待つ間に時間が過ぎてから確定を書く
        await held.open();
      }
      await confirming;
      await flush();
      c.release(id);
      if (last) break;
    }
    expect(c.getState().finished).toBe(true);
    const h = store.history.get('s1')!;
    expect(h.session.updatedAt).toBe(120_000);
    expect(h.summary.finishedAt).toBe(120_000);
  });
});

