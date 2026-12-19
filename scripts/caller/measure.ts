/**
 * CALLER 校正・監査用の試行ハーネス（production bundle へ入れない）。
 *
 * 製品と同じエンジン（createMatch / playVisit / startNextLeg）と同じ集計（stats.ts）だけを使う。
 * σ は校正のため直接与える（製品は校正表から求める）。
 */
import { createMatch, playVisit, startNextLeg, type CallerMatchState, type CallerVisit } from '../../src/engine/caller/match';
import { addVisit, closeLeg, emptyStats, mergeStats, summarize, type PlayerStats } from '../../src/engine/caller/stats';
import { deriveSeed } from '../../src/engine/caller/rng';
import type { CallerMode, CallerSigma } from '../../src/engine/caller/ability';

/** 研究用の打ち切り（1 Leg あたりの 1 選手のビジット数）。製品には上限を設けない。 */
export const RESEARCH_VISIT_CAP = 1000;

export interface MeasureSide {
  readonly first9: number;
  readonly average: number;
  readonly sigma: CallerSigma;
}

export interface MeasureOptions {
  /** 序盤 3 ビジットだけを測る（First9 の校正用）。 */
  readonly earlyOnly?: boolean;
}

/** Leg ごとの好不調倍率の集計（平均・変動係数を求めるための和）。 */
export interface FactorMoments {
  n: number;
  sum: number;
  sumSq: number;
  min: number;
  max: number;
}

export interface MeasureResult {
  readonly trials: number;
  readonly completedLegs: number;
  readonly cappedLegs: number;
  readonly completedMatches: number;
  /** 選手別（solo は 1 件、dual は 2 件）。 */
  readonly stats: PlayerStats[];
  /** 選手別: 相手が先に上がって打ち切った Leg の、終了時の残り点と実投数（物理投数）。 */
  readonly lostLegs: Array<{ remaining: number[]; actualDarts: number[] }>;
  /** 実際に投げた Leg（序盤だけの測定を含む）の好不調倍率。 */
  readonly legFactors: FactorMoments;
}

/**
 * solo: 1 人 1 Leg を trials 回。dual: 2 人 Bo3 を trials 回。
 * 試行 i の試合 seed は deriveSeed(seed, i)。異なる seed は独立。
 */
export function measure(
  mode: CallerMode,
  sides: readonly MeasureSide[],
  trials: number,
  seed: number,
  options: MeasureOptions = {},
): MeasureResult {
  const stats = sides.map(() => emptyStats());
  let completedLegs = 0;
  let cappedLegs = 0;
  let completedMatches = 0;
  const lostLegs = sides.map(() => ({ remaining: [] as number[], actualDarts: [] as number[] }));
  const legFactors: FactorMoments = { n: 0, sum: 0, sumSq: 0, min: Infinity, max: -Infinity };
  for (let i = 0; i < trials; i += 1) {
    let state: CallerMatchState = createMatch(
      {
        players: sides.map((s) => ({ ability: { first9: s.first9, average: s.average }, baseSigma: s.sigma })),
        bestOf: mode === 'solo' ? 1 : 3,
      },
      deriveSeed(seed, i),
    );
    let capped = false;
    for (;;) {
      for (const p of state.players) {
        legFactors.n += 1;
        legFactors.sum += p.legFactor;
        legFactors.sumSq += p.legFactor * p.legFactor;
        legFactors.min = Math.min(legFactors.min, p.legFactor);
        legFactors.max = Math.max(legFactors.max, p.legFactor);
      }
      const legVisits: CallerVisit[][] = sides.map(() => []);
      while (state.status === 'in-leg') {
        const turn = state.turn;
        if (options.earlyOnly && legVisits[turn].length >= 3) break;
        if (legVisits[turn].length >= RESEARCH_VISIT_CAP) {
          capped = true;
          break;
        }
        const r = playVisit(state);
        state = r.state;
        legVisits[r.visit.player].push(r.visit);
        addVisit(stats[r.visit.player], r.visit);
      }
      if (options.earlyOnly) break;
      if (capped) {
        cappedLegs += 1;
        break;
      }
      completedLegs += 1;
      legVisits.forEach((visits, j) => {
        closeLeg(stats[j], visits, state.legWinner === j);
        if (state.legWinner !== j) {
          lostLegs[j].remaining.push(state.players[j].remaining);
          lostLegs[j].actualDarts.push(visits.reduce((sum, v) => sum + v.actualDarts, 0));
        }
      });
      if (state.status === 'match-complete') {
        completedMatches += 1;
        break;
      }
      state = startNextLeg(state);
    }
  }
  return { trials, completedLegs, cappedLegs, completedMatches, stats, lostLegs, legFactors };
}

/** 両選手を合算した要約（同実力の校正・監査用）。 */
export function pooled(result: MeasureResult) {
  const all = emptyStats();
  for (const s of result.stats) mergeStats(all, s);
  return { all, summary: summarize(all) };
}
