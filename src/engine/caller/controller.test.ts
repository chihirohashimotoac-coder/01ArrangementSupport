/**
 * CALLER の進行役（保存の順序・開示の前の保存・失敗時の停止と選択肢・古いイベントと連打の無視）。
 * 保存先はメモリ実装に障害を注入して確かめる（Phase 2。実ストレージは Phase 3）。
 */
import { describe, expect, it } from 'vitest';
import { CALLER_PRESETS } from './ability';
import type { CallerSettings, CallerStore, SaveResult } from './contract';
import { CallerController, type CallerInput } from './controller';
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

/** 保存の列が空になるまで待つ。 */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function rightAnswers(c: CallerController): Array<[stage: 'score' | 'remaining', input: CallerInput]> {
  const v = c.getState().session!.pending!.visit;
  if (v.result === 'bust') return [['score', { kind: 'bust' }]];
  if (v.result === 'checkout') return [['score', { kind: 'game-shot' }]];
  return [
    ['score', { kind: 'text', text: String(v.scored) }],
    ['remaining', { kind: 'text', text: String(v.remainingAfter) }],
  ];
}

async function revealAll(c: CallerController) {
  await flush();
  const id = c.getState().session!.pending!.visitId;
  while (c.getState().session!.pending!.stage === 'revealing') c.reveal(id, c.getState().session!.pending!.revealed);
}

/** 1 ビジットを正しく回答して確定まで進める。 */
async function playOne(c: CallerController) {
  c.next();
  await revealAll(c);
  const id = c.getState().session!.pending!.visitId;
  for (const [stage, input] of rightAnswers(c)) c.submit(id, stage, input);
  await c.confirm(id);
  c.release(id);
}

describe('CALLER の進行役', () => {
  it('開始・開示・回答・確定の順に保存し、確定で明細と snapshot が 1 件ずつ増える', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    expect(await c.start(SETTINGS, 7, 's1')).toBe(true);
    expect(store.active?.revision).toBe(0);
    await playOne(c);
    await flush();
    const s = c.getState();
    expect(s.session!.completedVisits).toBe(1);
    expect(store.visits.size).toBe(1);
    expect(store.active!.completedVisits).toBe(1);
    expect(store.active!.revision).toBe(store.writes - 1);
    expect(s.records).toHaveLength(1);
  });

  it('ビジットの snapshot の保存が成功するまで開示しない（失敗したら止まり、再試行で開示できる）', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    store.fail = 'quota';
    c.next();
    const id = c.getState().session!.pending!.visitId;
    c.reveal(id, 0); // 保存の確認前の開示は無視
    expect(c.getState().session!.pending!.revealed).toBe(0);
    await flush();
    expect(c.getState().failure).toBe('quota');
    expect(c.getState().revealReady).toBe(false);
    c.reveal(id, 0);
    expect(c.getState().session!.pending!.revealed).toBe(0);
    expect(await c.retry()).toBe(true);
    expect(c.getState().revealReady).toBe(true);
    expect(store.active!.pending!.visitId).toBe(id);
    c.reveal(id, 0);
    c.reveal(id, 0); // 同じ投の開示イベントの再送は 1 投しか進めない
    expect(c.getState().session!.pending!.revealed).toBe(1);
  });

  it('確定の保存に失敗したらスコアボードを進めない。保存なしで続けると進み、以後は書かない', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.next();
    await revealAll(c);
    const id = c.getState().session!.pending!.visitId;
    for (const [stage, input] of rightAnswers(c)) c.submit(id, stage, input);
    await flush();
    store.fail = 'denied';
    expect(await c.confirm(id)).toBe(false);
    expect(c.getState().failure).toBe('denied');
    expect(c.getState().session!.completedVisits).toBe(0);
    expect(c.getState().session!.called.lastScored[0]).toBeNull();
    expect(store.visits.size).toBe(0);
    const writes = store.writes;
    c.continueUnsaved();
    expect(c.getState().unsaved).toBe(true);
    expect(c.getState().session!.completedVisits).toBe(1);
    c.release(id);
    await playOne(c);
    await flush();
    expect(store.writes).toBe(writes);
  });

  it('確定の保存中に中断されたら、確定後も中断のまま（次のビジットを始めない）', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.next();
    await revealAll(c);
    const id = c.getState().session!.pending!.visitId;
    for (const [stage, input] of rightAnswers(c)) c.submit(id, stage, input);
    const committing = c.confirm(id);
    c.pause(); // 保存の完了前にタブが非表示になった
    expect(await committing).toBe(true);
    await flush();
    const s = c.getState().session!;
    expect(s.completedVisits).toBe(1);
    expect(s.status).toBe('paused');
    c.release(id);
    c.next();
    expect(c.getState().session!.pending).toBeNull();
    expect(store.active!.status).toBe('paused');
  });

  it('conflict では保存なしの続行を選べない', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    store.active = { ...store.active!, revision: 5 }; // 別のタブが書いた
    c.next();
    await flush();
    expect(c.getState().failure).toBe('conflict');
    c.continueUnsaved();
    expect(c.getState().unsaved).toBe(false);
    expect(c.getState().failure).toBe('conflict');
    await c.abandon();
    expect(c.getState().session).toBeNull();
    expect(store.active!.revision).toBe(5); // 他のタブのデータは消さない
  });

  it('古い visitId・段階違いの回答と確定の連打は無視し、誤答を二重に数えない', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 11, 's1');
    c.next();
    await revealAll(c);
    const id = c.getState().session!.pending!.visitId;
    c.submit('s1:999', 'score', { kind: 'text', text: '0' });
    c.submit(id, 'remaining', { kind: 'text', text: '0' });
    expect(c.getState().session!.pending!.wrong).toHaveLength(0);
    const answers = rightAnswers(c);
    for (const [stage, input] of answers) {
      c.submit(id, stage, input);
      c.submit(id, stage, input); // 連打: 段階が進んだので 2 回目は無視されるか、同じ段階の正解
    }
    expect(c.getState().session!.pending!.wrong).toHaveLength(0);
    const first = c.confirm(id);
    const second = c.confirm(id);
    expect(await second).toBe(false);
    expect(await first).toBe(true);
    expect(store.visits.size).toBe(1);
    expect(c.getState().session!.completedVisits).toBe(1);
  });

  it('Phase 4 監査 2/3 Minor 2: 同じ誤答の多重送信は 1 回だが、入力を直してから同じ値を確定し直したら別の試行として数える', async () => {
    const c = new CallerController(new MemoryCallerStore(), () => 0);
    await c.start(SETTINGS, 11, 's1');
    c.next();
    await revealAll(c);
    const p = c.getState().session!.pending!;
    const wrong = String((p.visit.scored + 1) % 181);
    c.submit(p.visitId, 'score', { kind: 'text', text: wrong });
    c.submit(p.visitId, 'score', { kind: 'text', text: wrong }); // 多重送信（Enter と確定ボタンなど）
    expect(c.getState().session!.pending!.wrong).toHaveLength(1);
    c.setDraft(p.visitId, 'score', ''); // 入力欄を消して
    c.setDraft(p.visitId, 'score', wrong); // 同じ数字を打ち直し
    c.submit(p.visitId, 'score', { kind: 'text', text: wrong });
    expect(c.getState().session!.pending!.wrong).toHaveLength(2);
  });

  it('Phase 4 例外措置 Minor 1: 専用ボタンの同じ答えは、表示し直した後に押し直せば別の試行として数え、同じ表示からの二重の処理は 1 回', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 11, 's1');
    c.next();
    await revealAll(c);
    const p = c.getState().session!.pending!;
    expect(p.visit.result).toBe('normal'); // BUST は誤答
    const basis = () => c.getState().session!.pending!.wrong.length + c.getState().session!.pending!.inputErrors;
    const seen = basis(); // 画面が表示した時点の回答の数
    c.submit(p.visitId, 'score', { kind: 'bust' }, seen);
    c.submit(p.visitId, 'score', { kind: 'bust' }, seen); // 同じ操作の二重の処理（表示し直す前）
    expect(c.getState().session!.pending!.wrong).toHaveLength(1);
    c.submit(p.visitId, 'score', { kind: 'bust' }, basis()); // 誤答を見た後に、もう一度 BUST を押した
    c.submit(p.visitId, 'score', { kind: 'game-shot' }, basis());
    expect(c.getState().session!.pending!.wrong.map((w) => w.answer.kind)).toEqual(['bust', 'bust', 'game-shot']);
    c.submit('s1:999', 'score', { kind: 'bust' }, basis()); // 古い visitId は無視
    expect(c.getState().session!.pending!.wrong).toHaveLength(3);
    for (const [stage, input] of rightAnswers(c)) c.submit(p.visitId, stage, input);
    c.submit(p.visitId, 'score', { kind: 'bust' }, basis()); // 正解した後の段階違いは無視
    expect(c.getState().session!.pending!.wrong).toHaveLength(3);
    const first = c.confirm(p.visitId);
    expect(await c.confirm(p.visitId)).toBe(false); // 正解後の重複確定はしない
    expect(await first).toBe(true);
    expect(store.visits.get(p.visitId)!.wrong).toHaveLength(3); // 保存した明細も同じ回数
  });

  it('入力エラーは誤答に数えず、誤答は記録して同じ段階に留まる', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.next();
    await revealAll(c);
    const id = c.getState().session!.pending!.visitId;
    c.submit(id, 'score', { kind: 'text', text: '' });
    c.submit(id, 'score', { kind: 'text', text: '12.5' });
    c.submit(id, 'score', { kind: 'text', text: '181' });
    expect(c.getState().feedback?.kind).toBe('input-error');
    const p = c.getState().session!.pending!;
    expect(p.inputErrors).toBe(3);
    expect(p.wrong).toHaveLength(0);
    const wrong: CallerInput = p.visit.result === 'normal' ? { kind: 'bust' } : { kind: 'text', text: '0' };
    c.submit(id, 'score', wrong);
    expect(c.getState().feedback?.kind).toBe('wrong');
    expect(c.getState().session!.pending!.wrong).toHaveLength(1);
    expect(c.getState().session!.pending!.stage).toBe('score');
  });

  it('回答時間は 1 秒ごとにチェックポイントを保存し、中断中は進まない', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start({ ...SETTINGS, timeLimitSeconds: 3 }, 7, 's1');
    c.next();
    await revealAll(c);
    await flush();
    const before = store.writes;
    for (let i = 0; i < 10; i += 1) c.tick(250);
    await flush();
    expect(c.getState().session!.pending!.elapsedMs).toBe(2500);
    expect(store.writes - before).toBe(2);
    expect(store.active!.pending!.elapsedMs).toBe(2500); // snapshot は書く時点の最新を書く
    c.pause();
    c.tick(5000);
    expect(c.getState().session!.pending!.elapsedMs).toBe(2500);
    c.resume();
    c.tick(500); // 再開の保存（照合）が通るまで時計は進まない
    expect(c.getState().session!.pending!.elapsedMs).toBe(2500);
    await flush();
    c.tick(500);
    expect(c.getState().session!.pending!.overLimit).toBe(false); // ちょうど 3000 は超過ではない
    c.tick(1);
    expect(c.getState().session!.pending!.overLimit).toBe(true);
  });

  it('同じ seed なら、誤答・入力エラー・時間の有無にかかわらず真の投擲列は同じ', async () => {
    const run = async (noisy: boolean) => {
      const c = new CallerController(new MemoryCallerStore(), () => 0);
      await c.start(SETTINGS, 4242, 's1');
      for (let i = 0; i < 6 && !c.isOver(); i += 1) {
        c.next();
        await revealAll(c);
        const id = c.getState().session!.pending!.visitId;
        if (noisy) {
          c.submit(id, 'score', { kind: 'text', text: 'abc' });
          c.submit(id, 'score', { kind: 'text', text: '180' });
          c.tick(777);
        }
        for (const [stage, input] of rightAnswers(c)) c.submit(id, stage, input);
        await c.confirm(id);
        c.release(id);
      }
      return c.getState().records.map((r) => r.visit.darts.map((d) => `${d.region}@${d.point?.x},${d.point?.y}`).join('|'));
    };
    expect(await run(true)).toEqual(await run(false));
  });

  it('試合が終わると履歴へ登録して進行中を解除し、中止も履歴に残る', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    for (let i = 0; i < 400 && !c.isOver(); i += 1) {
      if (c.getState().session!.status === 'long-leg-check') c.continueLongLeg();
      await playOne(c);
    }
    await flush();
    expect(c.getState().session!.status).toBe('complete');
    expect(c.getState().finished).toBe(true);
    expect(store.active).toBeNull();
    expect(store.history.has('s1')).toBe(true);

    expect(await c.close()).toBe(true);
    await c.start(SETTINGS, 8, 's2');
    await c.abort();
    expect(c.getState().session!.status).toBe('aborted');
    expect(store.history.get('s2')!.session.status).toBe('aborted');
    expect(store.active).toBeNull();
  });

  it('同じ回答の連続送信（多重タップ）は 1 回として扱い、別の回答は新しい試行として数える', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.next();
    await revealAll(c);
    const id = c.getState().session!.pending!.visitId;
    const v = c.getState().session!.pending!.visit;
    const wrong: CallerInput = v.result === 'normal' ? { kind: 'bust' } : { kind: 'text', text: '0' };
    c.submit(id, 'score', wrong);
    c.submit(id, 'score', wrong);
    expect(c.getState().session!.pending!.wrong).toHaveLength(1);
    c.submit(id, 'score', { kind: 'text', text: '' });
    c.submit(id, 'score', { kind: 'text', text: ' ' });
    expect(c.getState().session!.pending!.inputErrors).toBe(1);
    c.submit(id, 'score', wrong); // 別の試行を挟んだ再送信は新しい試行
    expect(c.getState().session!.pending!.wrong).toHaveLength(2);
  });

  it('確定の保存を再試行している間は進行を止め、同じビジットを二重に確定しない', async () => {
    const store = new MemoryCallerStore();
    let gate: (() => void) | null = null;
    const commit = store.commitVisit.bind(store);
    store.commitVisit = async (...args) => {
      if (gate === null && store.fail === null) await new Promise<void>((resolve) => (gate = resolve));
      return commit(...args);
    };
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.next();
    await revealAll(c);
    const id = c.getState().session!.pending!.visitId;
    for (const [stage, input] of rightAnswers(c)) c.submit(id, stage, input);
    await flush();
    store.fail = 'quota';
    expect(await c.confirm(id)).toBe(false);
    const retrying = c.retry(); // 保存先の応答を保留させる
    await flush();
    expect(c.getState().busy).toBe(true);
    expect(await c.confirm(id)).toBe(false); // 確定のタイマーが再び動いても受け付けない
    gate!();
    expect(await retrying).toBe(true);
    await flush();
    expect(store.visits.size).toBe(1);
    expect(c.getState().records).toHaveLength(1);
    expect(c.getState().session!.completedVisits).toBe(1);
  });

  it('確定の保存に成功したら結果を hold で見せ、release まで次のビジットを始めない', async () => {
    const c = new CallerController(new MemoryCallerStore(), () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.next();
    await revealAll(c);
    const id = c.getState().session!.pending!.visitId;
    const v = c.getState().session!.pending!.visit;
    for (const [stage, input] of rightAnswers(c)) c.submit(id, stage, input);
    await c.confirm(id);
    expect(c.getState().hold).toBe(id);
    expect(c.getState().session!.called.remaining[0]).toBe(v.remainingAfter); // 更新済みのスコアを見せる
    c.next();
    expect(c.getState().session!.pending).toBeNull();
    c.release('s1:999');
    expect(c.getState().hold).toBe(id);
    c.release(id);
    c.next();
    expect(c.getState().session!.pending).not.toBeNull();
  });

  it('終了の保存が終わるまで、結果から新しい試合を始めたり設定へ戻ったりできない', async () => {
    const store = new MemoryCallerStore();
    let gate: (() => void) | null = null;
    const finish = store.finishSession.bind(store);
    store.finishSession = async (...args) => {
      await new Promise<void>((resolve) => (gate = resolve));
      return finish(...args);
    };
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    const finishing = c.abort();
    await flush();
    expect(c.isOver()).toBe(true);
    expect(c.getState().finished).toBe(false);
    expect(await c.start(SETTINGS, 8, 's2')).toBe(false);
    expect(await c.close()).toBe(false);
    expect(c.getState().session!.sessionId).toBe('s1');
    gate!();
    expect(await finishing).toBe(true);
    expect(await c.close()).toBe(true);
    expect(await c.start(SETTINGS, 8, 's2')).toBe(true);
    expect(store.active!.sessionId).toBe('s2');
  });

  it('保存の失敗から中止すると自分の進行中を破棄して戻り、同じタブで新しく始められる', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    store.fail = 'quota';
    c.next();
    await flush();
    expect(c.getState().failure).toBe('quota');
    store.fail = 'quota'; // 破棄も失敗したら失敗の表示に戻る
    expect(await c.abandon()).toBe(false);
    expect(c.getState().failure).toBe('quota');
    expect(c.getState().session!.sessionId).toBe('s1');
    expect(await c.abandon()).toBe(true);
    expect(c.getState().session).toBeNull();
    expect(store.active).toBeNull();
    expect(await c.start(SETTINGS, 8, 's2')).toBe(true);
    expect(c.getState().failure).toBeNull();
  });

  it('超過が確定した瞬間（1 秒の区切りの前でも）に保存する', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start({ ...SETTINGS, timeLimitSeconds: 3 }, 7, 's1');
    c.next();
    await revealAll(c);
    c.tick(3000);
    await flush();
    expect(store.active!.pending!.overLimit).toBe(false);
    c.tick(1);
    await flush();
    expect(store.active!.pending!.elapsedMs).toBe(3001);
    expect(store.active!.pending!.overLimit).toBe(true);
  });

  it('破棄の保存に失敗したら「保存せずに続ける」は選べず、やめると中断中の試合と revision がそのまま残る', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.pause();
    await flush();
    const revision = store.active!.revision;
    store.fail = 'quota';
    expect(await c.discard()).toBe(false);
    expect(c.getState().failedDiscard).toBe(true);
    c.continueUnsaved();
    expect(c.getState().unsaved).toBe(false);
    expect(c.getState().failure).toBe('quota');
    c.cancel();
    expect(c.getState().failure).toBeNull();
    expect(c.getState().session!.status).toBe('paused');
    expect(store.active!.revision).toBe(revision);
    expect(await c.discard()).toBe(true); // あとから破棄でき、同じタブで新しく始められる
    expect(await c.start(SETTINGS, 8, 's2')).toBe(true);
  });

  it('中止での破棄に失敗して「やめる」と、元の保存の失敗の選択肢に戻る', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    store.fail = 'quota';
    c.next();
    await flush();
    store.fail = 'denied';
    expect(await c.abandon()).toBe(false);
    expect(c.getState().failedDiscard).toBe(true);
    c.cancel();
    expect(c.getState().failure).toBe('quota');
    expect(c.getState().failedDiscard).toBe(false);
    expect(await c.retry()).toBe(true); // 元の snapshot の保存をやり直せる
    expect(c.getState().revealReady).toBe(true);
  });

  it('破棄の保存の途中は二度目の破棄を受け付けない', async () => {
    const store = new MemoryCallerStore();
    let calls = 0;
    let gate: (() => void) | null = null;
    const discard = store.discardActive.bind(store);
    store.discardActive = async (...args) => {
      calls += 1;
      await new Promise<void>((resolve) => (gate = resolve));
      return discard(...args);
    };
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.pause();
    const first = c.discard();
    expect(await c.discard()).toBe(false);
    await flush();
    gate!();
    expect(await first).toBe(true);
    expect(calls).toBe(1);
    expect(await c.start(SETTINGS, 8, 's2')).toBe(true);
    expect(store.active!.sessionId).toBe('s2');
  });

  it('確定の保存に失敗した後に中断してから再試行すると、保存先にも中断として書く', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.next();
    await revealAll(c);
    const id = c.getState().session!.pending!.visitId;
    for (const [stage, input] of rightAnswers(c)) c.submit(id, stage, input);
    await flush();
    store.fail = 'quota';
    expect(await c.confirm(id)).toBe(false);
    c.pause(); // 失敗の表示中にタブを隠した
    await flush();
    expect(await c.retry()).toBe(true);
    await flush();
    expect(c.getState().session!.status).toBe('paused');
    expect(store.active!.status).toBe('paused');
    expect(store.active!.completedVisits).toBe(1);
    expect(store.visits.size).toBe(1);
  });

  it('保存の失敗中に積まれた保存（中止の終了保存）も、再試行で順にやり直す', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    store.fail = 'quota';
    c.pause(); // この snapshot が失敗する
    const finishing = c.abort(); // 失敗が分かる前に中止した（終了保存は失敗の後ろに積まれる）
    expect(await finishing).toBe(false);
    expect(c.getState().failure).toBe('quota');
    expect(await c.retry()).toBe(true);
    expect(c.getState().finished).toBe(true);
    expect(c.getState().busy).toBe(false);
    expect(store.active).toBeNull();
    expect(store.history.get('s1')!.session.status).toBe('aborted');
    expect(await c.close()).toBe(true);
    expect(await c.start(SETTINGS, 8, 's2')).toBe(true);
  });

  it('保存の失敗中に積まれた保存は、「保存せずに続ける」でも順に画面へ反映する', async () => {
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    store.fail = 'quota';
    c.pause();
    void c.abort();
    await flush();
    c.continueUnsaved();
    expect(c.getState().finished).toBe(true);
    expect(c.getState().busy).toBe(false);
    expect(await c.close()).toBe(true);
    await flush();
    expect(store.active).toBeNull(); // 保存なしで手放した古い snapshot は消しておく
  });

  it('保存先が例外を投げても保存済みとは扱わない', async () => {
    const throwing: CallerStore = Object.assign(new MemoryCallerStore(), {
      saveSnapshot: async (): Promise<SaveResult> => {
        throw new Error('boom');
      },
      commitVisit: async (): Promise<SaveResult> => ({ ok: false, reason: 'error' }),
      finishSession: async (): Promise<SaveResult> => ({ ok: false, reason: 'error' }),
      discardActive: async (): Promise<SaveResult> => ({ ok: false, reason: 'error' }),
    });
    const c = new CallerController(throwing, () => 0);
    expect(await c.start(SETTINGS, 7, 's1')).toBe(false);
    expect(c.getState().failure).toBe('error');
  });
});
