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

export interface MeasureResult {
  readonly trials: number;
  readonly completedLegs: number;
  readonly cappedLegs: number;
  readonly completedMatches: number;
  /** 選手別（solo は 1 件、dual は 2 件）。 */
  readonly stats: PlayerStats[];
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
      legVisits.forEach((visits, j) => closeLeg(stats[j], visits, state.legWinner === j));
      if (state.status === 'match-complete') {
        completedMatches += 1;
        break;
      }
      state = startNextLeg(state);
    }
  }
  return { trials, completedLegs, cappedLegs, completedMatches, stats };
}

/** 両選手を合算した要約（同実力の校正・監査用）。 */
export function pooled(result: MeasureResult) {
  const all = emptyStats();
  for (const s of result.stats) mergeStats(all, s);
  return { all, summary: summarize(all) };
}
