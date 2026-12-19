/**
 * R13（選手統計）: 手計算 fixture との一致。分母・欠損・完全 First9 の扱い。
 */
import { describe, expect, it } from 'vitest';
import { applyDart } from '../../domain/checkoutRules';
import { findDart } from '../../domain/dart';
import type { CallerDart, CallerVisit, VisitResult } from './match';
import { addVisit, closeLeg, emptyStats, mergeStats, quantile, scoreBin, summarize } from './stats';

function dart(aim: string, dartId: string, result: CallerDart['result'] = 'board'): CallerDart {
  return {
    index: 1, legDart: 1, planKind: 'scoring', planReason: 'scoring', planKey: aim, planStep: 0, planGrade: null, planRank: null,
    planned: aim, aim, obstructed: false, switched: false, blockedAtAim: false, result, dartId, region: null, point: null,
    score: 0, remainingBefore: 0, outcome: 'continue', sigma: 1,
  };
}

function visit(n: number, start: number, scored: number, result: VisitResult, darts: CallerDart[]): CallerVisit {
  return {
    player: 0, leg: 1, visitNumber: n, start, darts, result, scored, remainingAfter: start - scored,
    actualDarts: darts.length, recordedDarts: result === 'checkout' ? darts.length : 3,
  };
}

const T = (n = 3) => Array.from({ length: n }, () => dart('T20', 'T20'));

describe('R13 選手統計の集計', () => {
  it('8 区分の境界', () => {
    expect([0, 1, 30, 31, 59, 60, 61, 99, 100, 139, 140, 179, 180].map(scoreBin)).toEqual([0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6, 7]);
  });

  it('手計算: 3DA は 3×得点÷記録投数、早期 BUST は記録 3・得点 0、上がりは実本数', () => {
    // ルール上成立する列（監査 P1-2 Minor 1）: 180・180・101 で残り 40、初投 T20 で BUST（40−60 < 0）、
    // 次のビジットの初投 D20 で上がる。applyDart で各投の判定を確かめてから集計する。
    expect(applyDart(40, findDart('T20')!).outcome).toBe('bust');
    expect(applyDart(40, findDart('D20')!).outcome).toBe('checkout');
    const visits = [
      visit(1, 501, 180, 'normal', T()),
      visit(2, 321, 180, 'normal', T()),
      visit(3, 141, 101, 'normal', T()),
      visit(4, 40, 0, 'bust', [dart('T20', 'T20')]),
      visit(5, 40, 40, 'checkout', [dart('D20', 'D20')]),
    ];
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
    const loser = [visit(1, 501, 45, 'normal', T()), visit(2, 456, 26, 'normal', T())];
    loser.forEach((v) => addVisit(s, v));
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
    addVisit(s, visit(1, 501, 0, 'normal', [dart('T20', 'MISS', 'out'), dart('T20', 'MISS', 'bounce'), dart('T20', 'MISS', 'out')]));
    addVisit(s, visit(2, 40, 0, 'bust', [dart('D20', 'S20'), dart('D10', 'S20')]));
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
    addVisit(a, visit(1, 501, 60, 'normal', T()));
    addVisit(b, visit(1, 501, 180, 'normal', T()));
    const m = emptyStats();
    mergeStats(m, a);
    mergeStats(m, b);
    expect(m.points).toBe(240);
    expect(m.oneEighties).toBe(1);
    expect(m.earlyBins[3] + m.earlyBins[7]).toBe(2);
  });
});
