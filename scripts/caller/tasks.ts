/**
 * 校正・監査の 1 単位の作業（worker で実行する）。結果は小さな集計だけを返す。
 */
import { measure, pooled, type MeasureResult, type MeasureSide } from './measure';
import { summarize, type PlayerStats } from '../../src/engine/caller/stats';
import type { CallerMode, CallerSigma } from '../../src/engine/caller/ability';

export type Task =
  | { kind: 'fit-first'; id: string; first9: number; average: number; guess: number; seed: number; trials: number; iterations: number }
  | { kind: 'fit-late'; id: string; mode: CallerMode; first9: number; average: number; firstSigma: number; guess: number; seed: number; trials: number; iterations: number }
  | { kind: 'eval'; id: string; mode: CallerMode; first9: number; average: number; sigma: CallerSigma; seed: number; trials: number }
  | { kind: 'eval-pair'; id: string; sides: MeasureSide[]; seed: number; trials: number };

export interface FitResult {
  status: 'fit' | 'not-bracketed';
  sigma: number;
  value: number;
  attempts: Array<[number, number]>;
}

/** f が σ について減少することを仮定し、log σ で二分探索する。 */
function solve(target: number, guess: number, iterations: number, f: (sigma: number) => number): FitResult {
  const attempts: Array<[number, number]> = [];
  const run = (s: number) => {
    const v = f(s);
    attempts.push([s, v]);
    return v;
  };
  let lo = guess / 2;
  let hi = guess * 2;
  let flo = run(lo);
  let fhi = run(hi);
  for (let k = 0; k < 6 && flo < target; k += 1) {
    hi = lo;
    fhi = flo;
    lo /= 2;
    flo = run(lo);
  }
  for (let k = 0; k < 6 && fhi > target; k += 1) {
    lo = hi;
    flo = fhi;
    hi *= 2;
    fhi = run(hi);
  }
  if (flo < target || fhi > target) {
    const best = attempts.reduce((a, b) => (Math.abs(a[1] - target) < Math.abs(b[1] - target) ? a : b));
    return { status: 'not-bracketed', sigma: best[0], value: best[1], attempts };
  }
  for (let i = 0; i < iterations; i += 1) {
    const mid = Math.sqrt(lo * hi);
    if (run(mid) > target) lo = mid;
    else hi = mid;
  }
  const best = attempts.reduce((a, b) => (Math.abs(a[1] - target) < Math.abs(b[1] - target) ? a : b));
  return { status: 'fit', sigma: best[0], value: best[1], attempts };
}

export function compact(stats: PlayerStats) {
  const s = summarize(stats);
  return {
    first9: s.first9,
    average: s.average,
    visits: stats.visits,
    earlyVisits: stats.first9Visits,
    recordedDarts: stats.recordedDarts,
    physicalDarts: stats.physicalDarts,
    legsPlayed: stats.legsPlayed,
    legsWon: stats.legsWon,
    earlyBins: stats.earlyBins,
    allBins: stats.allBins,
    busts: stats.busts,
    zeroNormal: stats.zeroNormal,
    misses: stats.misses,
    bounces: stats.bounces,
    oneEighties: stats.oneEighties,
    doubleAttempts: stats.doubleAttempts,
    doubleHits: stats.doubleHits,
    doubleHitRate: s.doubleHitRate,
    checkoutOpportunities: stats.checkoutOpportunities,
    checkoutSuccesses: stats.checkoutSuccesses,
    checkoutRate: s.checkoutRate,
    completeFirst9: s.completeFirst9,
    winningDarts: s.winningDarts,
    reasons: stats.reasons,
    selections: stats.selections,
    obstructed: stats.obstructed,
    switched: stats.switched,
    nonTopPlans: stats.nonTopPlans,
  };
}

const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

/** 打ち切られた敗者の Leg の分布（終了時の残り点・実投数）。生の値は返さない。 */
function lostLegSummary(lost: MeasureResult['lostLegs'][number]) {
  const remaining = [...lost.remaining].sort((a, b) => a - b);
  const darts = [...lost.actualDarts].sort((a, b) => a - b);
  if (remaining.length === 0) return { legs: 0 };
  const bands: Array<[string, number, number]> = [['2-40', 2, 40], ['41-100', 41, 100], ['101-170', 101, 170], ['171-300', 171, 300], ['301-501', 301, 501]];
  return {
    legs: remaining.length,
    remaining: {
      p10: quantile(remaining, 0.1), p50: quantile(remaining, 0.5), p90: quantile(remaining, 0.9),
      mean: remaining.reduce((a, b) => a + b, 0) / remaining.length,
      bands: Object.fromEntries(bands.map(([label, lo, hi]) => [label, remaining.filter((r) => r >= lo && r <= hi).length])),
    },
    actualDarts: { p10: quantile(darts, 0.1), p50: quantile(darts, 0.5), p90: quantile(darts, 0.9), mean: darts.reduce((a, b) => a + b, 0) / darts.length },
  };
}

export function runTask(task: Task): unknown {
  switch (task.kind) {
    case 'fit-first':
      return solve(task.first9, task.guess, task.iterations, (sigma) => {
        const r = measure('solo', [{ first9: task.first9, average: task.average, sigma: { firstSigma: sigma, lateSigma: sigma } }], task.trials, task.seed, { earlyOnly: true });
        return pooled(r).summary.first9 ?? 0;
      });
    case 'fit-late': {
      const sides = task.mode === 'solo' ? 1 : 2;
      return solve(task.average, task.guess, task.iterations, (sigma) => {
        const side: MeasureSide = { first9: task.first9, average: task.average, sigma: { firstSigma: task.firstSigma, lateSigma: sigma } };
        const r = measure(task.mode, Array.from({ length: sides }, () => side), task.trials, task.seed);
        return pooled(r).summary.average ?? 0;
      });
    }
    case 'eval': {
      const sides = task.mode === 'solo' ? 1 : 2;
      const side: MeasureSide = { first9: task.first9, average: task.average, sigma: task.sigma };
      const r = measure(task.mode, Array.from({ length: sides }, () => side), task.trials, task.seed);
      const p = pooled(r);
      return { trials: r.trials, completedLegs: r.completedLegs, cappedLegs: r.cappedLegs, completedMatches: r.completedMatches, pooled: compact(p.all), legFactors: r.legFactors };
    }
    case 'eval-pair': {
      const r = measure('dual', task.sides, task.trials, task.seed);
      return { trials: r.trials, completedLegs: r.completedLegs, cappedLegs: r.cappedLegs, completedMatches: r.completedMatches, players: r.stats.map(compact),
        lostLegs: r.lostLegs.map(lostLegSummary), legFactors: r.legFactors };
    }
  }
}
