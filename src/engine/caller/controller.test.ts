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
  while (c.getState().session!.pending!.stage === 'revealing') c.reveal(id);
}

/** 1 ビジットを正しく回答して確定まで進める。 */
async function playOne(c: CallerController) {
  c.next();
  await revealAll(c);
  const id = c.getState().session!.pending!.visitId;
  for (const [stage, input] of rightAnswers(c)) c.submit(id, stage, input);
  await c.confirm(id);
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
    c.reveal(id); // 保存の確認前の開示は無視
    expect(c.getState().session!.pending!.revealed).toBe(0);
    await flush();
    expect(c.getState().failure).toBe('quota');
    expect(c.getState().revealReady).toBe(false);
    c.reveal(id);
    expect(c.getState().session!.pending!.revealed).toBe(0);
    expect(await c.retry()).toBe(true);
    expect(c.getState().revealReady).toBe(true);
    expect(store.active!.pending!.visitId).toBe(id);
    c.reveal(id);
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
    c.abandon();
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

    c.close();
    await c.start(SETTINGS, 8, 's2');
    await c.abort();
    expect(c.getState().session!.status).toBe('aborted');
    expect(store.history.get('s2')!.status).toBe('aborted');
    expect(store.active).toBeNull();
  });

  it('保存先が例外を投げても保存済みとは扱わない', async () => {
    const throwing: CallerStore = {
      ...new MemoryCallerStore(),
      loadActive: async () => ({ kind: 'none' }),
      saveSnapshot: async (): Promise<SaveResult> => {
        throw new Error('boom');
      },
      commitVisit: async () => ({ ok: false, reason: 'error' }),
      finishSession: async () => ({ ok: false, reason: 'error' }),
      discardActive: async () => ({ ok: false, reason: 'error' }),
    };
    const c = new CallerController(throwing, () => 0);
    expect(await c.start(SETTINGS, 7, 's1')).toBe(false);
    expect(c.getState().failure).toBe('error');
  });
});
