/**
 * 再開（restore）: 保存先から読んだ試合を、最後に保存に成功した時点から同じ結果で続ける。
 * 別のタブ（別の進行役）が同じ試合を再開したら、古い方は conflict で止まり保存先に触れない。
 */
import { describe, expect, it } from 'vitest';
import { CALLER_PRESETS } from './ability';
import type { CallerSettings } from './contract';
import { CallerController, type CallerInput } from './controller';
import { MemoryCallerStore } from '../../storage/callerMemoryStore';

const MID = CALLER_PRESETS.find((p) => p.id === 'intermediate')!;
const SETTINGS: CallerSettings = {
  players: 2,
  bestOf: 3,
  abilities: [
    { first9: MID.first9, average: MID.average },
    { first9: MID.first9, average: MID.average },
  ],
  sameAbility: true,
  presetIds: ['intermediate', 'intermediate'],
  tempo: { kind: 'fixed', ms: 1200 },
  timeLimitSeconds: 5,
};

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

/** 試合が終わるまで正しく答えて進める（Leg の区切りは「次の Leg」）。 */
async function playToEnd(c: CallerController) {
  for (let guard = 0; guard < 2000 && !c.isOver(); guard += 1) {
    const s = c.getState().session!;
    if (s.status === 'leg-break') c.nextLeg();
    else if (s.status === 'long-leg-check') c.continueLongLeg();
    if (c.getState().session!.pending === null) c.next();
    await revealAll(c);
    const id = c.getState().session!.pending!.visitId;
    for (const [stage, input] of rightAnswers(c)) c.submit(id, stage, input);
    await c.confirm(id);
    c.release(id);
    await flush();
  }
}

/** n ビジット確定し、次のビジットを開示して獲得点で 1 回誤答し、回答時間を 6 秒（超過）進めた状態。 */
async function midVisit(c: CallerController, n: number) {
  for (let i = 0; i < n; i += 1) {
    const s = c.getState().session!;
    if (s.status === 'leg-break') c.nextLeg();
    c.next();
    await revealAll(c);
    const id = c.getState().session!.pending!.visitId;
    for (const [stage, input] of rightAnswers(c)) c.submit(id, stage, input);
    await c.confirm(id);
    c.release(id);
  }
  c.next();
  await revealAll(c);
  const p = c.getState().session!.pending!;
  c.submit(p.visitId, 'score', p.visit.result === 'bust' ? { kind: 'text', text: '0' } : { kind: 'bust' });
  c.tick(6000);
  await flush();
}

async function reopen(store: MemoryCallerStore): Promise<CallerController> {
  const loaded = await store.loadActive();
  if (loaded.kind !== 'ok') throw new Error(`loadActive: ${loaded.kind}`);
  const c = new CallerController(store, () => 0);
  expect(c.restore(loaded.session, loaded.visits)).toBe(true);
  return c;
}

describe('CALLER の再開（restore）', () => {
  it('最後に保存した時点（投・表示位置・回答段階・誤答・時間・超過）から中断の状態で再開し、続きは中断しなかった試合と同じ', async () => {
    const store = new MemoryCallerStore();
    const a = new CallerController(store, () => 0);
    await a.start(SETTINGS, 99, 's1');
    await midVisit(a, 5);
    const before = a.getState();

    const b = await reopen(store);
    const restored = b.getState();
    expect(restored.session!.status).toBe('paused');
    expect({ ...restored.session!, status: 'active' }).toEqual({ ...before.session!, revision: restored.session!.revision });
    expect(restored.session!.pending!.wrong).toHaveLength(1);
    expect(restored.session!.pending!.overLimit).toBe(true);
    expect(restored.records).toEqual(before.records);
    expect([restored.revealReady, restored.busy, restored.failure]).toEqual([true, false, null]);
    expect(b.lastSavedRevision()).toBe(store.active!.revision);

    // 明示的に再開して最後まで進める。中断せずに進めた試合と、全ビジットが一致する（再抽選なし）
    b.resume();
    const p = b.getState().session!.pending!;
    for (const [stage, input] of rightAnswers(b)) b.submit(p.visitId, stage, input);
    await b.confirm(p.visitId);
    b.release(p.visitId);
    await playToEnd(b);

    const c = new CallerController(new MemoryCallerStore(), () => 0);
    await c.start(SETTINGS, 99, 's1');
    await playToEnd(c);
    expect(b.getState().records.map((r) => r.visit)).toEqual(c.getState().records.map((r) => r.visit));
    expect(b.getState().records.map((r) => r.display)).toEqual(c.getState().records.map((r) => r.display));
    expect(b.getState().finished).toBe(true);
    expect(store.history.get('s1')!.session.status).toBe('complete');
  });

  it('別のタブが同じ試合を再開して保存したら、古いタブは conflict で止まり、手放しても保存先に触れない', async () => {
    const store = new MemoryCallerStore();
    const a = new CallerController(store, () => 0);
    await a.start(SETTINGS, 99, 's1');
    await midVisit(a, 2);
    const b = await reopen(store);
    b.resume();
    await flush();
    const revision = store.active!.revision;
    a.pause();
    await flush();
    expect(a.getState().failure).toBe('conflict');
    expect(await a.abandon()).toBe(true);
    expect(a.getState().session).toBeNull();
    expect([store.active!.sessionId, store.active!.revision, store.active!.status]).toEqual(['s1', revision, 'active']);
    expect(b.getState().failure).toBeNull();
  });

  it('終わったのに終了の保存が済んでいなかった試合は、再開で終了を保存する（二重登録しない）', async () => {
    const store = new MemoryCallerStore();
    const a = new CallerController(store, () => 0);
    await a.start({ ...SETTINGS, players: 1, bestOf: 1, abilities: [SETTINGS.abilities[0]], presetIds: ['intermediate'] }, 5, 's1');
    store.fail = null;
    // 終了の保存だけを失敗させ、保存先に「完了したが進行中のまま」を残す
    const finish = store.finishSession.bind(store);
    store.finishSession = async () => ({ ok: false, reason: 'unavailable' });
    await playToEnd(a);
    expect(a.getState().failure).toBe('unavailable');
    expect(store.active!.status).toBe('complete');
    store.finishSession = finish;

    const b = await reopen(store);
    await flush();
    expect(b.getState().finished).toBe(true);
    expect(store.active).toBeNull();
    expect([...store.history.keys()]).toEqual(['s1']);
    // 同じ終了の再試行（登録した revision の 1 つ前から）は成功として何もしない（Phase 4 監査 1/3 Major 2 で、違う revision は conflict）
    const done = store.history.get('s1')!.session;
    expect(await finish(done, done.revision - 1)).toEqual({ ok: true, revision: done.revision });
    expect(store.history.size).toBe(1);
  });

  it('進行中の試合がある・保存の途中・失敗の未解決の間は再開しない', async () => {
    const store = new MemoryCallerStore();
    const a = new CallerController(store, () => 0);
    await a.start(SETTINGS, 99, 's1');
    const loaded = await store.loadActive();
    if (loaded.kind !== 'ok') throw new Error('load');
    expect(a.restore(loaded.session, loaded.visits)).toBe(false);
    expect(a.getState().session!.sessionId).toBe('s1');
  });
});
