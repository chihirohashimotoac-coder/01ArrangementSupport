/**
 * CALLER の選手側統計（仕様書 6.1）。校正ハーネスと製品の結果画面は**同じこの集計**を使う。
 *
 * - 3DA = 3 × 得点合計 ÷ 記録投数合計。記録投数は上がったビジットは実本数、それ以外は 3
 *   （早期 BUST も 3・得点 0）。実投数は別に数える。
 * - First9 = 各 Leg の序盤 3 ビジットの観測点と記録投数による加重集計。
 *   9 投そろわない Leg（相手が先に上がった・9 投以内に上がった）は加重集計には入るが、
 *   「完全 First9」の Leg 値（SD の母集団）には入れない。
 * - 分母 0 は null（0% と表示しない）。
 * - ダブル狙い命中（狙った D / DB に同じ区画で入った）と、
 *   3 本で上がれる残りから始まったビジットの成功は別の指標。
 */
import { isCheckoutable } from '../../domain/checkoutRules';
import type { CallerVisit } from './match';

/** ビジット得点の 8 区分: 0, 1〜30, 31〜59, 60, 61〜99, 100〜139, 140〜179, 180。 */
export function scoreBin(score: number): number {
  if (score === 0) return 0;
  if (score <= 30) return 1;
  if (score < 60) return 2;
  if (score === 60) return 3;
  if (score < 100) return 4;
  if (score < 140) return 5;
  if (score < 180) return 6;
  return 7;
}

export const SCORE_BIN_LABELS = ['0', '1-30', '31-59', '60', '61-99', '100-139', '140-179', '180'] as const;

export interface PlayerStats {
  legsPlayed: number;
  legsWon: number;
  visits: number;
  points: number;
  recordedDarts: number;
  physicalDarts: number;
  first9Points: number;
  first9Recorded: number;
  first9Visits: number;
  /** 9 投そろった Leg の First9（Leg 値）。 */
  completeFirst9: number[];
  oneEighties: number;
  busts: number;
  /** 盤外（MISS）の投数。 */
  misses: number;
  bounces: number;
  /** BUST 以外で 0 点だったビジット。 */
  zeroNormal: number;
  doubleAttempts: number;
  doubleHits: number;
  checkoutOpportunities: number;
  checkoutSuccesses: number;
  earlyBins: number[];
  allBins: number[];
  /** 勝った Leg の実投数（物理投数。記録投数ではない）。 */
  winningDarts: number[];
  /** 選択理由の内訳（投数）。 */
  reasons: Record<string, number>;
  /** ルートを選んだ回数（計画の 1 投目）を `理由/評価` 別に数える（A 評価の意図的選択の頻度など）。 */
  selections: Record<string, number>;
  /** 遮蔽された投・切替・A 評価以下の計画を選んだ投。 */
  obstructed: number;
  switched: number;
  nonTopPlans: number;
}

export function emptyStats(): PlayerStats {
  return {
    legsPlayed: 0,
    legsWon: 0,
    visits: 0,
    points: 0,
    recordedDarts: 0,
    physicalDarts: 0,
    first9Points: 0,
    first9Recorded: 0,
    first9Visits: 0,
    completeFirst9: [],
    oneEighties: 0,
    busts: 0,
    misses: 0,
    bounces: 0,
    zeroNormal: 0,
    doubleAttempts: 0,
    doubleHits: 0,
    checkoutOpportunities: 0,
    checkoutSuccesses: 0,
    earlyBins: Array(8).fill(0),
    allBins: Array(8).fill(0),
    winningDarts: [],
    reasons: {},
    selections: {},
    obstructed: 0,
    switched: 0,
    nonTopPlans: 0,
  };
}

/** 1 ビジットを加える。 */
export function addVisit(stats: PlayerStats, visit: CallerVisit): void {
  stats.visits += 1;
  stats.points += visit.scored;
  stats.recordedDarts += visit.recordedDarts;
  stats.physicalDarts += visit.actualDarts;
  const bin = scoreBin(visit.scored);
  stats.allBins[bin] += 1;
  if (visit.visitNumber <= 3) {
    stats.first9Points += visit.scored;
    stats.first9Recorded += visit.recordedDarts;
    stats.first9Visits += 1;
    stats.earlyBins[bin] += 1;
  }
  if (visit.scored === 180) stats.oneEighties += 1;
  if (visit.result === 'bust') stats.busts += 1;
  if (visit.result === 'normal' && visit.scored === 0) stats.zeroNormal += 1;
  if (isCheckoutable(visit.start, 3)) {
    stats.checkoutOpportunities += 1;
    if (visit.result === 'checkout') stats.checkoutSuccesses += 1;
  }
  for (const dart of visit.darts) {
    if (dart.result === 'bounce') stats.bounces += 1;
    if (dart.result === 'out') stats.misses += 1;
    if (dart.aim === 'BULL' || dart.aim.startsWith('D')) {
      stats.doubleAttempts += 1;
      if (dart.dartId === dart.aim) stats.doubleHits += 1;
    }
    stats.reasons[dart.planReason] = (stats.reasons[dart.planReason] ?? 0) + 1;
    if (dart.planStep === 0) {
      const key = `${dart.planReason}/${dart.planGrade ?? '-'}`;
      stats.selections[key] = (stats.selections[key] ?? 0) + 1;
    }
    if (dart.obstructed) stats.obstructed += 1;
    if (dart.switched) stats.switched += 1;
    if (dart.planRank !== null && dart.planRank > 0) stats.nonTopPlans += 1;
  }
}

/** 1 Leg ぶん（その選手のビジット列）を締める。 */
export function closeLeg(stats: PlayerStats, legVisits: readonly CallerVisit[], won: boolean): void {
  stats.legsPlayed += 1;
  if (won) {
    stats.legsWon += 1;
    stats.winningDarts.push(legVisits.reduce((sum, v) => sum + v.actualDarts, 0));
  }
  const early = legVisits.filter((v) => v.visitNumber <= 3);
  const recorded = early.reduce((sum, v) => sum + v.recordedDarts, 0);
  if (early.length === 3 && recorded === 9) {
    stats.completeFirst9.push(early.reduce((sum, v) => sum + v.scored, 0) / 3);
  }
}

export function mergeStats(into: PlayerStats, from: PlayerStats): void {
  const numeric = [
    'legsPlayed', 'legsWon', 'visits', 'points', 'recordedDarts', 'physicalDarts', 'first9Points',
    'first9Recorded', 'first9Visits', 'oneEighties', 'busts', 'misses', 'bounces', 'zeroNormal',
    'doubleAttempts', 'doubleHits', 'checkoutOpportunities', 'checkoutSuccesses', 'obstructed',
    'switched', 'nonTopPlans',
  ] as const;
  for (const key of numeric) into[key] += from[key];
  into.completeFirst9.push(...from.completeFirst9);
  into.winningDarts.push(...from.winningDarts);
  for (let i = 0; i < 8; i += 1) {
    into.earlyBins[i] += from.earlyBins[i];
    into.allBins[i] += from.allBins[i];
  }
  for (const [k, v] of Object.entries(from.reasons)) into.reasons[k] = (into.reasons[k] ?? 0) + v;
  for (const [k, v] of Object.entries(from.selections)) into.selections[k] = (into.selections[k] ?? 0) + v;
}

const ratio = (num: number, den: number): number | null => (den > 0 ? num / den : null);

export interface StatsSummary {
  readonly first9: number | null;
  readonly average: number | null;
  readonly doubleHitRate: number | null;
  readonly checkoutRate: number | null;
  readonly completeFirst9: { n: number; mean: number | null; sd: number | null };
  readonly winningDarts: { n: number; p10: number | null; p50: number | null; p90: number | null };
}

/** 分位点（昇順に並べて floor((n−1)p) 番目）。 */
export function quantile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * p)];
}

export function summarize(stats: PlayerStats): StatsSummary {
  const f9 = stats.completeFirst9;
  const mean = f9.length > 0 ? f9.reduce((s, v) => s + v, 0) / f9.length : null;
  const sd = mean === null ? null : Math.sqrt(f9.reduce((s, v) => s + (v - mean) ** 2, 0) / f9.length);
  return {
    first9: stats.first9Recorded > 0 ? (3 * stats.first9Points) / stats.first9Recorded : null,
    average: stats.recordedDarts > 0 ? (3 * stats.points) / stats.recordedDarts : null,
    doubleHitRate: ratio(stats.doubleHits, stats.doubleAttempts),
    checkoutRate: ratio(stats.checkoutSuccesses, stats.checkoutOpportunities),
    completeFirst9: { n: f9.length, mean, sd },
    winningDarts: {
      n: stats.winningDarts.length,
      p10: quantile(stats.winningDarts, 0.1),
      p50: quantile(stats.winningDarts, 0.5),
      p90: quantile(stats.winningDarts, 0.9),
    },
  };
}
