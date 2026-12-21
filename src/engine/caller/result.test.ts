import { describe, expect, it } from 'vitest';
import type { CallerSettings, CallerVisitRecord, WrongAnswer } from './contract';
import type { CallerVisit, VisitResult } from './match';
import { buildCallerResult, isHistorySummary, median, type CallerHistorySummary } from './result';

/** 手計算用の最小の明細（集計が読む項目だけを持つ）。 */
function rec(
  sequence: number,
  v: { player: number; leg: number; visitNumber: number; start: number; result: VisitResult; scored: number; darts: [string, 'board' | 'out' | 'bounce'][]; recorded: number },
  wrong: WrongAnswer['answer'][],
  elapsedMs: number,
  extra: { overLimit?: boolean; inputErrors?: number } = {},
): CallerVisitRecord {
  const darts = v.darts.map(([id, result], i) => ({ index: i + 1, aim: id, dartId: id, result, planReason: 'x', planStep: i, planGrade: null, planRank: null, obstructed: false, switched: false, score: 0, region: null }));
  const visit = {
    player: v.player,
    leg: v.leg,
    visitNumber: v.visitNumber,
    start: v.start,
    darts,
    result: v.result,
    scored: v.scored,
    remainingAfter: v.result === 'checkout' ? 0 : v.start - (v.result === 'bust' ? 0 : v.scored),
    actualDarts: darts.length,
    recordedDarts: v.recorded,
  } as unknown as CallerVisit;
  return {
    visitId: `s:${sequence}`,
    sessionId: 's',
    sequence,
    visit,
    display: [],
    scoreFixed: v.result === 'normal' ? v.scored : null,
    wrong: wrong.map((answer) => ({ stage: 'score', answer, atMs: 0 })),
    inputErrors: extra.inputErrors ?? 0,
    elapsedMs,
    overLimit: extra.overLimit ?? false,
  };
}

const SETTINGS: CallerSettings = {
  players: 2,
  bestOf: 3,
  abilities: [
    { first9: 70, average: 60 },
    { first9: 70, average: 60 },
  ],
  sameAbility: true,
  presetIds: ['intermediate', 'intermediate'],
  tempo: { kind: 'fixed', ms: 1200 },
  timeLimitSeconds: 10,
};

// Leg 1: P0 60 → P1 0（MISS・MISS・BOUNCE、BUST と誤答、時間超過）→ P0 D20 で GAME SHOT（40 と誤答）
// Leg 2: P0 BUST（0 と GAME SHOT で誤答）→ P1 D16 で GAME SHOT（BUST と誤答）。中止（Leg 1-1）
const RECORDS = [
  rec(1, { player: 0, leg: 1, visitNumber: 1, start: 501, result: 'normal', scored: 60, darts: [['S20', 'board'], ['S20', 'board'], ['S20', 'board']], recorded: 3 }, [], 3000),
  rec(2, { player: 1, leg: 1, visitNumber: 1, start: 501, result: 'normal', scored: 0, darts: [['OUT', 'out'], ['OUT', 'out'], ['OUT', 'bounce']], recorded: 3 }, [{ kind: 'bust' }], 12000, { overLimit: true, inputErrors: 1 }),
  rec(3, { player: 0, leg: 1, visitNumber: 2, start: 40, result: 'checkout', scored: 40, darts: [['D20', 'board']], recorded: 1 }, [{ kind: 'number', value: 40 }], 5000),
  rec(4, { player: 0, leg: 2, visitNumber: 1, start: 2, result: 'bust', scored: 0, darts: [['S20', 'board']], recorded: 3 }, [{ kind: 'number', value: 0 }, { kind: 'game-shot' }], 1000),
  rec(5, { player: 1, leg: 2, visitNumber: 1, start: 32, result: 'checkout', scored: 32, darts: [['D16', 'board']], recorded: 1 }, [{ kind: 'bust' }], 7000),
];

describe('buildCallerResult（手計算との照合）', () => {
  it('採点・段階別・誤認・時間・Leg・選手別の指標が手計算と一致する', () => {
    const r = buildCallerResult(SETTINGS, RECORDS);
    expect(r.visits).toBe(5);
    expect([r.firstTry, r.firstTryRate]).toEqual([1, 0.2]);
    expect([r.wrong, r.wrongVisits, r.inputErrors]).toEqual([5, 4, 1]);
    expect(r.stages).toEqual({ score: { attempts: 3, wrong: 1 }, remaining: { attempts: 2, wrong: 0 }, special: { attempts: 7, wrong: 4 } });
    expect([r.zeroBustConfusions, r.bustGameShotConfusions]).toEqual([2, 2]);
    // 時間: [3000, 12000, 5000, 1000, 7000] → 平均 28000 / 5 = 5600、中央値 5000、超過 1 / 5
    expect(r.time).toEqual({ meanMs: 5600, medianMs: 5000, overLimit: 1, overLimitRate: 0.2 });
    expect([r.legWins, r.winner]).toEqual([[1, 1], null]);
    const [p0, p1] = r.players;
    // P0: 60 + 40 + 0 = 100 点 / 記録 3 + 1 + 3 = 7 投 → 3DA 300 / 7。First9 は visitNumber ≤ 3 の全部（同じ）
    expect(p0.summary.average).toBeCloseTo(300 / 7, 10);
    expect(p0.summary.first9).toBeCloseTo(300 / 7, 10);
    expect([p0.stats.legsPlayed, p0.stats.legsWon, p0.stats.busts, p0.stats.physicalDarts, p0.stats.recordedDarts]).toEqual([2, 1, 1, 5, 7]);
    // P1: 0 + 32 = 32 点 / 3 + 1 = 4 投 → 24。MISS 2・BOUNCE OUT 1
    expect(p1.summary.average).toBe(24);
    expect([p1.stats.legsPlayed, p1.stats.legsWon, p1.stats.misses, p1.stats.bounces, p1.stats.zeroNormal]).toEqual([2, 1, 2, 1, 1]);
  });

  it('分母 0 と時間制限 OFF は null（画面では「—」）。過半数に達した選手が勝者', () => {
    const empty = buildCallerResult({ ...SETTINGS, timeLimitSeconds: null }, []);
    expect([empty.firstTryRate, empty.time.meanMs, empty.time.medianMs, empty.time.overLimitRate, empty.winner]).toEqual([null, null, null, null, null]);
    expect(empty.players.map((p) => [p.summary.average, p.summary.first9])).toEqual([[null, null], [null, null]]);
    const off = buildCallerResult({ ...SETTINGS, timeLimitSeconds: null }, RECORDS);
    expect(off.time.overLimitRate).toBeNull();
    const won = buildCallerResult({ ...SETTINGS, bestOf: 1 }, RECORDS.slice(0, 3));
    expect([won.legWins, won.winner]).toEqual([[1, 0], 0]);
  });

  it('中央値は偶数件なら中央 2 件の平均', () => {
    expect([median([4, 1, 3, 2]), median([5]), median([])]).toEqual([2.5, 5, null]);
  });
});

describe('isHistorySummary（Phase 4 例外措置 Major 5）', () => {
  const ok: CallerHistorySummary = {
    finishedAt: 1000,
    status: 'complete',
    players: 2,
    bestOf: 3,
    abilities: [
      { first9: 60, average: 55 },
      { first9: 40, average: 38 },
    ],
    presetIds: ['elite', null],
    visits: 30,
    firstTryRate: 0.9,
    meanAnswerMs: 2100,
    legWins: [2, 1],
    winner: 0,
  };
  const holed = (length: number, fill: Record<number, unknown>): unknown[] => {
    const a: unknown[] = [];
    a.length = length;
    for (const [i, v] of Object.entries(fill)) a[Number(i)] = v;
    return a;
  };

  it('正常な要約は通す', () => {
    expect(isHistorySummary(ok)).toBe(true);
    expect(isHistorySummary(JSON.parse(JSON.stringify(ok)))).toBe(true);
  });

  it('配列（abilities・presetIds・legWins）に空き要素があれば、長さが合っていても正常として扱わない', () => {
    const bad = {
      abilities: { ...ok, abilities: holed(2, { 1: ok.abilities[1] }) },
      presetIds: { ...ok, presetIds: holed(2, { 0: 'elite' }) },
      legWins: { ...ok, legWins: holed(2, { 0: 2 }) },
    };
    const accepted = Object.entries(bad).filter(([, v]) => isHistorySummary(v)).map(([k]) => k);
    expect(accepted).toEqual([]);
  });

  it('選手ごとの配列の長さが選手数と合わない要約は正常として扱わない', () => {
    const bad = {
      presetIds: { ...ok, presetIds: ['elite'] },
      legWins: { ...ok, legWins: [2, 1, 0] },
    };
    const accepted = Object.entries(bad).filter(([, v]) => isHistorySummary(v)).map(([k]) => k);
    expect(accepted).toEqual([]);
  });
});
