/**
 * SETUP の基本範囲で使う「1 投ごとの選び方」（オーナー指示書 2026-12-26。docs/SETUP_THEORY.md §12）。
 *
 *   1. T20 → T19 → T18 の順に見て、トリプルに入っても同じナンバーのシングルに落ちても、
 *      残りの本数でテンパイを作れる最初の的を狙う
 *   2. 1 が無ければ、入ったときにテンパイを作れる的のうち、いちばん点が高いもの（ダブルは使わない）
 *   3. 計画の最後の 1 投で残りが 170 以下なら、振り返りと同じ比較（A-22）で明確に上位の的があるとき、
 *      それに替える（docs/APPROVALS.md A-40）
 *   4. 3 本 171〜220 で T20 が 2 本入る本線だけは、3 を使わず、最後の 1 投を
 *      CHECKOUT（残り 3 本）の基準ルートの初手に合わせる（オーナー指示 2026-12-26）
 *
 * 見るのは「いま投げる 1 投」の 2 つの着弾だけ。その先のシングル落ちは、外れてから計算し直す。
 * 残り点ごとの例外表は持たない。
 */
import { DARTS_PER_VISIT, MAX_CHECKOUT, MIN_CHECKOUT } from '../../domain/checkoutRules';
import { THROWABLE_DARTS, requireDart, type Dart } from '../../domain/dart';
import { DEFAULT_SETUP_MAIN_TARGET } from '../../data/rankingRules';
import { getStandardRoute } from '../../data/standardCheckoutRoutes';
import { practicalLastDartChoice } from '../simulation/lastDartChoice';
import { evaluateLeave } from './leaveQuality';
import { canReachTenpai, singleMissDartOf } from './tenpai';

const SCORING_TRIPLES = ['T20', 'T19', 'T18'].map(requireDart);
const T20 = requireDart('T20').score;
const T20_LOSS = T20 - requireDart('S20').score;

/**
 * 基本範囲か。全投 T20 でも Bust せず、そのうち 1 本が S20 に落ちても 170 以下になる残り
 * （3 本 182〜310 / 2 本 171〜250 / 1 本 171〜190）。主目標が既定（T20）のときだけ。
 */
export function isScoringPlanState(
  remaining: number,
  darts: number,
  mainTarget: string = DEFAULT_SETUP_MAIN_TARGET,
): boolean {
  const allTreble = remaining - T20 * darts;
  return (
    mainTarget === DEFAULT_SETUP_MAIN_TARGET &&
    remaining > MAX_CHECKOUT &&
    allTreble >= MIN_CHECKOUT &&
    allTreble + T20_LOSS <= MAX_CHECKOUT
  );
}

/** 残り本数でテンパイを作れるか。0 本なら、その残り自体がテンパイか。 */
function staysAlive(left: number, darts: number): boolean {
  if (left < MIN_CHECKOUT) return false;
  return darts > 0 ? canReachTenpai(left, darts) : left <= MAX_CHECKOUT && evaluateLeave(left).checkoutable;
}

/** 上の 1・2 だけで選ぶ的。 */
function scoringAimsOf(left: number, darts: number): readonly Dart[] {
  const alive = (dart: Dart) => staysAlive(left - dart.score, darts - 1);
  const safe = SCORING_TRIPLES.filter((dart) => alive(dart) && alive(singleMissDartOf(dart)!));
  if (safe.length > 0) return safe;
  const hits = THROWABLE_DARTS.filter((dart) => dart.kind !== 'double' && alive(dart));
  return hits.length === 0 ? [] : [hits.reduce((best, dart) => (dart.score > best.score ? dart : best))];
}

/** 3 本 171〜220 の本線で、最後の 1 投に初手を使う CHECKOUT 基準ルート（T20 が 2 本入った残り）。範囲外は null。 */
export function lastDartStandardOf(start: number, darts: number): readonly Dart[] | null {
  return darts === DARTS_PER_VISIT && start > MAX_CHECKOUT && start <= 220
    ? getStandardRoute(start - 2 * T20)!.darts
    : null;
}

/** 計画の最後の 1 投（残り 170 以下）で、上の 3 によって的を替えるときの前と後。替えないなら null。 */
export function lastDartUpgradeOf(left: number): { readonly from: Dart; readonly to: Dart } | null {
  if (left > MAX_CHECKOUT) return null;
  const from = scoringAimsOf(left, 1)[0];
  if (from === undefined) return null;
  // 得意ダブルの交換条件は使わない（計画は得意ダブルの設定によらない）。
  const to = practicalLastDartChoice(left, from.id, { proposals: [], preferredDoubles: [] });
  return to === null ? null : { from, to: to.dart };
}

function aimsOf(left: number, darts: number): readonly Dart[] {
  const upgrade = darts === 1 ? lastDartUpgradeOf(left) : null;
  return upgrade === null ? scoringAimsOf(left, darts) : [upgrade.to];
}

/** 毎投 `aimsOf` に沿うルートのすべて。先頭が推奨の計画。作れなければ空。 */
export function scoringRoutesOf(left: number, darts: number): readonly (readonly Dart[])[] {
  if (darts === 0) return [[]];
  return aimsOf(left, darts).flatMap((dart) =>
    scoringRoutesOf(left - dart.score, darts - 1).map((rest) => [dart, ...rest]),
  );
}

/**
 * 残しの質の順位より前に置く計画。先頭が第 1 候補。対象外は null。
 * 171〜181 / 3 本は基本範囲の外なので、置くのは上の 4 の本線だけ（続く候補は従来どおり）。
 */
export function plannedRoutesOf(
  start: number,
  darts: number,
  mainTarget: string,
): readonly (readonly Dart[])[] | null {
  if (!Number.isInteger(start)) return null;
  const routes = isScoringPlanState(start, darts, mainTarget) ? scoringRoutesOf(start, darts) : null;
  const standard = mainTarget === DEFAULT_SETUP_MAIN_TARGET ? lastDartStandardOf(start, darts) : null;
  if (standard === null) return routes;
  const [main] = SCORING_TRIPLES;
  const best = [main, main, standard[0]];
  return [best, ...(routes ?? []).filter((route) => route.some((dart, index) => dart.id !== best[index].id))];
}
