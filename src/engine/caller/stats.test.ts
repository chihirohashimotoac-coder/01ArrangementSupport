/**
 * R13（選手統計）: 手計算 fixture との一致。分母・欠損・完全 First9 の扱い。
 */
import { describe, expect, it } from 'vitest';
import { applyDart } from '../../domain/checkoutRules';
import { findDart } from '../../domain/dart';
import type { CallerDart, CallerVisit, VisitResult } from './match';
import { addVisit, closeLeg, emptyStats, mergeStats, quantile, scoreBin, summarize } from './stats';

/** 着弾 ID の物理区画（単打は外側の S とする）。 */
const regionOf = (id: string) => (id === 'MISS' ? 'OUT' : id === 'BULL' ? 'DB' : id.startsWith('S') && id !== 'SB' ? `SO${id.slice(1)}` : id);

/** fixture の 1 投。座標（point）は集計に使わないので持たない。 */
function dart(aim: string, dartId: string, result: CallerDart['result'] = dartId === 'MISS' ? 'out' : 'board'): CallerDart {
  return {
    index: 1, legDart: 1, planKind: 'scoring', planReason: 'scoring', planKey: aim, planStep: 0, planGrade: null, planRank: null,
    planned: aim, aim, obstructed: false, switched: false, blockedAtAim: false, result, dartId,
    region: result === 'bounce' ? null : regionOf(dartId), point: null,
    score: 0, remainingBefore: 0, outcome: 'continue', sigma: 1,
  };
}

function visit(n: number, start: number, scored: number, result: VisitResult, darts: CallerDart[]): CallerVisit {
  return {
    player: 0, leg: 1, visitNumber: n, start, darts, result, scored, remainingAfter: start - scored,
    actualDarts: darts.length, recordedDarts: result === 'checkout' ? darts.length : 3,
  };
}

/**
 * 着弾列を applyDart で 1 投ずつ判定してビジットを作る（BUST・上がりの投で終わる）。
 * 着弾 MISS は盤外（out）、BOUNCE は BOUNCE OUT（0 点・無着弾）。狙いは aims（省略時は着弾と同じ、盤外・BOUNCE は T20）。
 */
function judged(n: number, start: number, landings: readonly string[], aims?: readonly string[]): CallerVisit {
  let remaining = start;
  const darts: CallerDart[] = [];
  let result: VisitResult = 'normal';
  for (const [i, landing] of landings.entries()) {
    const bounce = landing === 'BOUNCE';
    const id = bounce ? 'MISS' : landing;
    const aim = aims?.[i] ?? (id === 'MISS' ? 'T20' : id);
    const applied = applyDart(remaining, findDart(id)!);
    darts.push({ ...dart(aim, id, bounce ? 'bounce' : undefined), index: darts.length + 1, score: findDart(id)!.score, remainingBefore: remaining, outcome: applied.outcome });
    if (applied.outcome === 'bust') { result = 'bust'; break; }
    remaining = applied.remainingAfter;
    if (applied.outcome === 'checkout') { result = 'checkout'; break; }
  }
  if (darts.length !== landings.length || (result === 'normal' && darts.length !== 3)) throw new Error(`成立しない投擲列: ${start} ${landings.join(' ')}`);
  return visit(n, start, result === 'bust' ? 0 : start - remaining, result, darts);
}

describe('R13 選手統計の集計', () => {
  it('8 区分の境界', () => {
    expect([0, 1, 30, 31, 59, 60, 61, 99, 100, 139, 140, 179, 180].map(scoreBin)).toEqual([0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6, 7]);
  });

  it('手計算: 3DA は 3×得点÷記録投数、早期 BUST は記録 3・得点 0、上がりは実本数', () => {
    // ルール上成立する列（監査 P1-2 / P1-3 Minor 1）。各ビジットは投擲列から applyDart で判定して組み立てる:
    // T20×3（180）→ T20×3（180）→ T20 S20 T7（101）で残り 40 → 初投 T20 で BUST → 初投 D20 で上がる。
    const visits = [['T20', 'T20', 'T20'], ['T20', 'T20', 'T20'], ['T20', 'S20', 'T7'], ['T20'], ['D20']].reduce<CallerVisit[]>((acc, ids, i) => {
      const start = acc.length === 0 ? 501 : acc[acc.length - 1].remainingAfter;
      acc.push(judged(i + 1, start, ids));
      return acc;
    }, []);
    expect(visits.map((v) => `${v.start}:${v.result}:${v.scored}`)).toEqual(['501:normal:180', '321:normal:180', '141:normal:101', '40:bust:0', '40:checkout:40']);
    const s = emptyStats();
    visits.forEach((v) => addVisit(s, v));
    closeLeg(s, visits, true);
    const sum = summarize(s);
    // 得点 501、記録投数 3+3+3+3+1 = 13、実投数 3+3+3+1+1 = 11
    expect(s.points).toBe(501);
    expect(s.recordedDarts).toBe(13);
    expect(s.physicalDarts).toBe(11);
    expect(sum.average).toBeCloseTo((3 * 501) / 13, 10);
    expect(sum.first9).toBeCloseTo(461 / 3, 10);
    expect(sum.completeFirst9).toEqual({ n: 1, mean: 461 / 3, sd: 0 });
    expect(s.busts).toBe(1);
    expect(s.legsWon).toBe(1);
    // 勝者 Leg の投数は実投数 11（記録投数 13 ではない。早期 BUST の 1 投は 1 と数える）
    expect(sum.winningDarts.p50).toBe(11);
    // ルートを選んだ回数（計画の 1 投目）は 理由/評価 別に数える
    expect(s.selections['scoring/-']).toBe(visits.flatMap((v) => v.darts).length);
    // D20 を狙って D20 に入った = ダブル狙い 1/1。3 本で上がれる残りから始まったビジットは 141・40・40 の 3 回で成功 1。
    expect(sum.doubleHitRate).toBe(1);
    expect(s.checkoutOpportunities).toBe(3);
    expect(sum.checkoutRate).toBeCloseTo(1 / 3, 10);
  });

  it('9 投そろわない Leg（敗者の打ち切り）は加重 First9 に入るが、完全 First9 には入れない', () => {
    const s = emptyStats();
    // 投擲列から判定して組み立てる（監査 P1-4 Minor 1）: T15 MISS MISS = 45、S20 S6 MISS = 26
    const loser = [judged(1, 501, ['T15', 'MISS', 'MISS']), judged(2, 456, ['S20', 'S6', 'MISS'])];
    expect(loser.map((v) => v.scored)).toEqual([45, 26]);
    loser.forEach((v) => addVisit(s, v));
    // 盤外の 3 投は MISS として数える（監査 P1-5 Minor 2）
    expect(s.misses).toBe(3);
    closeLeg(s, loser, false);
    expect(summarize(s).first9).toBeCloseTo((3 * 71) / 6, 10);
    expect(summarize(s).completeFirst9.n).toBe(0);
    expect(summarize(s).completeFirst9.sd).toBeNull();
  });

  it('分母 0 は null（0% と表示しない）', () => {
    const sum = summarize(emptyStats());
    expect(sum.average).toBeNull();
    expect(sum.first9).toBeNull();
    expect(sum.doubleHitRate).toBeNull();
    expect(sum.checkoutRate).toBeNull();
    expect(quantile([], 0.5)).toBeNull();
  });

  it('MISS（盤外）と BOUNCE OUT、通常 0 と BUST を分けて数える', () => {
    const s = emptyStats();
    const visits = [judged(1, 501, ['MISS', 'BOUNCE', 'MISS']), judged(2, 40, ['S20', 'S20'], ['D20', 'D10'])];
    expect(visits.map((v) => `${v.result}:${v.scored}:${v.darts.map((d) => `${d.result}/${d.region}`).join(',')}`)).toEqual([
      'normal:0:out/OUT,bounce/null,out/OUT',
      'bust:0:board/SO20,board/SO20',
    ]);
    visits.forEach((v) => addVisit(s, v));
    expect(s.misses).toBe(2);
    expect(s.bounces).toBe(1);
    expect(s.zeroNormal).toBe(1);
    expect(s.busts).toBe(1);
    expect(s.doubleAttempts).toBe(2);
    expect(s.doubleHits).toBe(0);
  });

  it('合算は加算的（独立集計の合計と一致）', () => {
    const a = emptyStats();
    const b = emptyStats();
    addVisit(a, judged(1, 501, ['S20', 'S20', 'S20']));
    addVisit(b, judged(1, 501, ['T20', 'T20', 'T20']));
    const m = emptyStats();
    mergeStats(m, a);
    mergeStats(m, b);
    expect(m.points).toBe(240);
    expect(m.oneEighties).toBe(1);
    expect(m.earlyBins[3] + m.earlyBins[7]).toBe(2);
  });
});
