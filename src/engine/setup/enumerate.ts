/**
 * SETUP（171〜350）のルート探索と評価。
 *
 * 目的は最大得点ではなく「次ラウンドに良い 3 本チェックアウトを残すこと」。
 * したがって取得点は評価軸のひとつでしかなく、残り点の質の方を強く重み付けする。
 *
 * 探索は 2 段構えにしている。
 *   Phase A: 全組み合わせを数値だけで評価する（文字列を作らない）
 *   Phase B: 上位だけ日本語の理由文を生成する
 * これにより 62^3 の総当たりでも体感遅延が出ない。
 */
import { THROWABLE_DARTS, TRIPLE_DARTS, findDart, formatRoute, routeKey, type Dart } from '../../domain/dart';
import {
  DARTS_PER_VISIT,
  MAX_SETUP_REMAINING,
  MIN_CHECKOUT,
} from '../../domain/checkoutRules';
import type { ReasonPolarity, SetupReasonCode } from '../../domain/reasonCodes';
import {
  DEFAULT_SETUP_MAIN_TARGET,
  GRADE_THRESHOLDS,
  SETUP_DIFFICULTY_WEIGHT,
  SETUP_LOW_SCORE_THRESHOLD,
  SETUP_POINTS_WEIGHT,
  SETUP_REASON_WEIGHTS,
  type RouteGrade,
} from '../../data/rankingRules';
import {
  renderSetupReason,
  type MainTargetComparison,
  type ReasonContext,
} from '../../data/explanations';
import { evaluateLeave, isTonTrap, leaveTierOf, type LeaveTier } from './leaveQuality';
import {
  difficultyOf,
  lastDartAwareSequenceTable,
  mainTargetFirstSequenceTable,
  scoringTripleFirstSequenceTables,
  targetKeyOf,
  type SequenceEntry,
  type SequenceTable,
} from './sequences';
import {
  canReachTenpai,
  isSingleMissTenpaiSafe,
  lastDartMissKeepsTenpai,
  singleMissDartOf,
} from './tenpai';
import { isScoringPlanState, lastDartStandardOf, lastDartUpgradeOf, plannedRoutesOf } from './scoringPlan';

export { canReachTenpai, isSingleMissTenpaiSafe, singleMissDartOf } from './tenpai';

export interface SetupReason {
  readonly code: SetupReasonCode;
  readonly weight: number;
  readonly polarity: ReasonPolarity;
  readonly label: string;
  readonly summary: string;
  readonly detail: string | null;
}

export interface RankedSetupRoute {
  readonly darts: readonly Dart[];
  readonly key: string;
  readonly routeText: string;
  /** このビジットで取る点数。 */
  readonly scored: number;
  /** 次ラウンドへ残る点数。 */
  readonly leave: number;
  readonly leaveTier: LeaveTier;
  /** 残しの質と取得点の評価。基本範囲（scoringPlan.ts）の順位・推奨度はこの値では決まらない。 */
  readonly score: number;
  readonly reasons: readonly SetupReason[];
  readonly grade: RouteGrade;
}

export interface SetupOptions {
  /** 続けて狙う主目標（既定は T20）。 */
  readonly mainTarget?: string;
  /** 返す候補の最大数。 */
  readonly maxRoutes?: number;
  /**
   * 第一ターゲットのシングル落ち耐性によるふるいを外す。
   *
   * 通常の推奨（Practice / NEXT VISIT / TRAINING の採点）では使わない。
   * TRAINING の「1 投目をどこへ狙うか」を教材にするときだけ、
   * **危険な開始ターゲットも含めた候補**が要るので、この入口から取る。
   */
  readonly includeSingleMissUnsafe?: boolean;
}

const DEFAULT_MAX_ROUTES = 40;
/** Phase B（理由文の生成）へ渡す上限。 */
const DETAILED_LIMIT = 60;
/** 並べ替えの前に残す候補の数。同じシーケンスは高々 2 回現れるので DETAILED_LIMIT の 2 倍。 */
const SLOT_POOL = DETAILED_LIMIT * 2;

interface ScoredSetup {
  readonly codes: readonly SetupReasonCode[];
  readonly score: number;
  readonly scored: number;
  readonly leave: number;
  readonly continuityTargetId: string | null;
  readonly thinTargets: number;
  /** 第一ターゲットが同ナンバーのシングルへ落ちたときの状況（表示用）。 */
  readonly singleMiss: { dartId: string; leave: number; dartsAfter: number } | null;
}

/**
 * 1 ルートの SETUP スコアを計算する（文字列を作らない軽量版）。
 * ランキングでも単体評価でも同じこの関数を通し、採点のぶれをなくす。
 */
export function scoreSetupRoute(
  remaining: number,
  darts: readonly Dart[],
  dartsAvailable: number,
  mainTarget: string,
): ScoredSetup {
  const scored = darts.reduce((sum, dart) => sum + dart.score, 0);
  const leave = remaining - scored;
  const leaveEval = evaluateLeave(leave);
  const codes: SetupReasonCode[] = [...leaveEval.codes];

  let continuityTargetId: string | null = null;
  for (let i = 1; i < darts.length; i += 1) {
    if (targetKeyOf(darts[i]) === targetKeyOf(darts[i - 1])) {
      continuityTargetId = darts[i].id;
      break;
    }
  }
  if (continuityTargetId !== null) codes.push('SETUP_TARGET_CONTINUITY');

  const last = darts[darts.length - 1];
  const headIsMainTarget =
    darts.length >= 2 && darts.slice(0, -1).every((dart) => dart.id === mainTarget);
  if ((last.kind === 'single' || last.id === 'SB') && headIsMainTarget) {
    codes.push('SETUP_THIRD_DART_ADJUST');
  }

  if (darts.some((dart) => dart.id === 'SB')) codes.push('SETUP_USES_SBULL');

  const thinTargets = darts.filter((dart) => dart.kind === 'double').length;
  if (thinTargets > 0) codes.push('SETUP_THIN_TARGET');

  /*
   * 第一ターゲットのシングル落ち耐性。
   * まだ投げ直せる本数がある場面でだけ意味を持つ観点なので、残り 1 本では付けない。
   * 重みは 0（docs/APPROVALS.md A-9）。順位は rankSetupRoutes 側の明示的な
   * ふるいで決まり、ここでは「なぜそうなのか」を表示するためのコードだけを持つ。
   */
  const missDart = dartsAvailable >= 2 ? singleMissDartOf(darts[0]) : null;
  const singleMiss =
    missDart === null
      ? null
      : {
          dartId: missDart.id,
          leave: remaining - missDart.score,
          dartsAfter: dartsAvailable - 1,
        };
  if (singleMiss !== null) {
    codes.push(
      isSingleMissTenpaiSafe(remaining, darts[0], dartsAvailable)
        ? 'SETUP_SINGLE_MISS_TENPAI_SAFE'
        : 'SETUP_SINGLE_MISS_DEAD_END',
    );
  }

  /*
   * ビジット最後の 1 投が縦ズレしてもテンパイが残るか（戦術 v2 / docs/APPROVALS.md A-29）。
   * SETUP は残り本数を投げ切るので、ルートの最後の 1 投がビジット最後の 1 投にあたる。
   * 狙いどおりの残しがテンパイでないときは「外れてもテンパイ」にならないので付けない。
   */
  const beforeLast = remaining - (scored - last.score);
  if (leaveEval.checkoutable && lastDartMissKeepsTenpai(beforeLast, last)) {
    codes.push('SETUP_LAST_DART_MISS_KEEPS_TENPAI');
  }

  // 「ビジットを丸ごと無駄にした」指標なので、3 本投げ切る場面でだけ評価する。
  if (
    dartsAvailable === DARTS_PER_VISIT &&
    darts.length === DARTS_PER_VISIT &&
    scored < SETUP_LOW_SCORE_THRESHOLD * DARTS_PER_VISIT
  ) {
    codes.push('SETUP_LOW_SCORE');
  }


  const reasonScore = codes.reduce(
    (sum, code) => sum + SETUP_REASON_WEIGHTS[code] * (code === 'SETUP_THIN_TARGET' ? thinTargets : 1),
    0,
  );
  const difficulty = darts.reduce((sum, dart) => sum + difficultyOf(dart), 0);
  const score =
    reasonScore + scored * SETUP_POINTS_WEIGHT - difficulty * SETUP_DIFFICULTY_WEIGHT;

  return { codes, score, scored, leave, continuityTargetId, thinTargets, singleMiss };
}

function buildReasons(evaluated: ScoredSetup, darts: readonly Dart[]): SetupReason[] {
  const leaveEval = evaluateLeave(evaluated.leave);
  const context: ReasonContext = {
    remaining: evaluated.leave,
    dartsAvailable: DARTS_PER_VISIT,
    routeText: formatRoute(darts),
    firstDartId: darts[0].id,
    finishDartId: darts[darts.length - 1].id,
    missDartId: evaluated.singleMiss?.dartId ?? null,
    missLeave: evaluated.singleMiss?.leave ?? null,
    dartsAfterMiss: evaluated.singleMiss?.dartsAfter ?? 0,
    missRecoveryText: leaveEval.standardRouteText,
    bullUse: leaveEval.bullUse,
    leavesTenpai: leaveEval.checkoutable,
    neighborNotes: [],
    verticalNotes: [],
    // LEAVE_GOOD_FINISH_DOUBLE の詳細（残りの上がりのダブルと、外しても続く理由）。
    doubleReason: leaveEval.finishDoubleText,
    userPreferenceRank: null,
    switchCount: 0,
    continuityTargetId: evaluated.continuityTargetId,
  };

  return evaluated.codes.map((code) => {
    const rendered = renderSetupReason(code, context);
    const multiplier = code === 'SETUP_THIN_TARGET' ? evaluated.thinTargets : 1;
    return {
      code,
      weight: SETUP_REASON_WEIGHTS[code] * multiplier,
      polarity: rendered.polarity,
      label: rendered.label,
      summary: rendered.summary,
      detail: rendered.detail,
    };
  });
}

function gradeOf(score: number, best: number): RouteGrade {
  const gap = best - score;
  if (gap <= GRADE_THRESHOLDS.S) return 'S';
  if (gap <= GRADE_THRESHOLDS.A) return 'A';
  if (gap <= GRADE_THRESHOLDS.B) return 'B';
  return 'C';
}

const rankingCache = new Map<string, readonly RankedSetupRoute[]>();

/** ビジットを丸ごと無駄にしたか（3 本すべてを投げる場面でだけ評価する）。 */
function lowScorePenaltyOf(total: number, dartsAvailable: number, dartCount: number): number {
  if (dartsAvailable !== DARTS_PER_VISIT || dartCount !== DARTS_PER_VISIT) return 0;
  if (total >= SETUP_LOW_SCORE_THRESHOLD * DARTS_PER_VISIT) return 0;
  return SETUP_REASON_WEIGHTS.SETUP_LOW_SCORE;
}

/** 本線以外の推奨度。毎投の選び方に沿うルートは A、沿わないルートは残しが良くても B まで。 */
function gradeBesidePlan(followsPlanRule: boolean, grade: RouteGrade): RouteGrade {
  if (followsPlanRule) return 'A';
  return grade === 'C' ? 'C' : 'B';
}

const planCache = new Map<string, readonly RankedSetupRoute[]>();

/**
 * SETUP の候補を推奨度順に返す。
 *
 * 基本範囲（主目標 T20 の 3 本 182〜310 / 2 本 171〜250 / 1 本 171〜190）は、1 投ごとの選び方
 * （scoringPlan.ts）で作った本線を先頭に置き、残しの質で並べた候補をその下へ続ける。
 * それ以外は残しの質の順位（rankByLeaveQuality）のまま。
 */
export function rankSetupRoutes(
  remaining: number,
  dartsAvailable: number,
  options: SetupOptions = {},
): readonly RankedSetupRoute[] {
  const darts = Math.min(Math.max(dartsAvailable, 0), DARTS_PER_VISIT);
  const mainTarget = options.mainTarget ?? DEFAULT_SETUP_MAIN_TARGET;
  // 件数の指定が無いとき（画面・CALLER）は、本線に続けて残しの質の上位 40 件を並べる。本線は 40 件に数えない
  // （全体を 40 件で切ると、233 の T19 → T19 → S19 のような従来の候補が押し出される）。
  // 件数の指定があるとき（振り返り）は、残しの質の候補を内部上限まで入れてから、その件数で切る。
  const byLeaveLimit = options.maxRoutes === undefined ? DEFAULT_MAX_ROUTES : DETAILED_LIMIT;
  const cacheKey = `${remaining}/${darts}/${mainTarget}/${options.includeSingleMissUnsafe === true ? 'any' : 'safe'}/${byLeaveLimit}`;
  const cached = planCache.get(cacheKey);
  if (cached) return cached.slice(0, options.maxRoutes);
  const plans = plannedRoutesOf(remaining, darts, mainTarget);
  if (plans === null) {
    return rankByLeaveQuality(remaining, dartsAvailable, options);
  }

  const inPlanRange = isScoringPlanState(remaining, darts, mainTarget);
  const planned = plans.map((route) => evaluateSetupRoute(remaining, darts, route)!);
  const plannedKeys = new Set(planned.map((route) => route.key));
  const others = rankByLeaveQuality(remaining, darts, { ...options, maxRoutes: byLeaveLimit })
    .filter((route) => !plannedKeys.has(route.key))
    .map((route) => ({
      ...route,
      grade: inPlanRange ? gradeBesidePlan(false, route.grade) : route.grade,
      // 「BEST にした理由」は残しの質で選んだときの説明なので、本線の下では外す。
      reasons: route.reasons.filter(({ code }) => !BEST_ONLY_CODES.includes(code)),
    }));
  const ranked = [...planned, ...others];

  const [best] = ranked;
  const comparison = darts >= 2 ? mainTargetComparisonOf(remaining, darts, mainTarget, ranked) : null;
  const [first] = best.darts;
  const missLeave = remaining - singleMissDartOf(first)!.score;
  const main = findDart(mainTarget)!;
  const lastLeft = best.leave + best.darts[darts - 1].score;
  const standard = lastDartStandardOf(remaining, darts);
  const upgrade = standard === null ? lastDartUpgradeOf(lastLeft) : null;
  ranked[0] = {
    ...best,
    reasons: [
      ...(comparison === null
        ? []
        : [displayReason('SETUP_WHY_NOT_MAIN_TARGET', best.leave, { mainTargetComparison: comparison })]),
      displayReason('SETUP_MAX_SCORING', best.leave, {
        scoringAim: {
          aimText: formatRoute([first]),
          missText: formatRoute([singleMissDartOf(first)!]),
          hitLeave: remaining - first.score,
          missLeave,
          dartsAfter: darts - 1,
          lastDartStandard:
            standard === null
              ? null
              : { left: lastLeft, routeText: formatRoute(standard), aimText: formatRoute([standard[0]]), leave: best.leave },
          lastDart:
            upgrade === null
              ? null
              : {
                  aimText: formatRoute([upgrade.to]),
                  leave: best.leave,
                  insteadOfText: formatRoute([upgrade.from]),
                  insteadOfLeave: lastLeft - upgrade.from.score,
                },
          rejected:
            darts === 1 && first.id !== main.id
              ? {
                  aimText: formatRoute([main]),
                  missText: formatRoute([singleMissDartOf(main)!]),
                  missLeave: remaining - singleMissDartOf(main)!.score,
                }
              : null,
        },
      }),
      ...best.reasons,
    ],
  };
  planCache.set(cacheKey, ranked);
  return ranked.slice(0, options.maxRoutes);
}

/**
 * 残しの質で順位を決める探索。基本範囲の外・T20 以外の主目標の順位と、
 * TRAINING の出題分類（保存済みの出題列を変えないため）に使う。
 *
 * スコアは「残りの質 + 取得点 × 係数 + シーケンス固有の評価」に分解できるので、
 * 取得点 0〜180 を走査し、取得点ごとの代表シーケンス（sequences.ts）を組み合わせる。
 * テンパイを作れる残りを優先し、1 つも作れない場合だけ条件を外して探索し直す。
 */
export function rankByLeaveQuality(
  remaining: number,
  dartsAvailable: number,
  options: SetupOptions = {},
): readonly RankedSetupRoute[] {
  if (!Number.isInteger(remaining) || remaining < MIN_CHECKOUT || remaining > MAX_SETUP_REMAINING) {
    return [];
  }
  const darts = Math.min(Math.max(dartsAvailable, 0), DARTS_PER_VISIT);
  if (darts <= 0) return [];

  const mainTarget = options.mainTarget ?? DEFAULT_SETUP_MAIN_TARGET;
  const limit = options.maxRoutes ?? DEFAULT_MAX_ROUTES;
  const allowUnsafe = options.includeSingleMissUnsafe === true;
  const cacheKey = `${remaining}/${darts}/${mainTarget}/${allowUnsafe ? 'any' : 'safe'}`;
  const cached = rankingCache.get(cacheKey);
  if (cached) return cached.slice(0, limit);

  const table = lastDartAwareSequenceTable(darts, mainTarget);

  interface Slot {
    readonly darts: readonly Dart[];
    readonly total: number;
    readonly leave: number;
    readonly score: number;
    readonly key: string;
    /** 主目標（既定 T20）が先頭に続く本数。同点のときの並びに使う（A-29）。 */
    readonly mainPrefix: number;
  }

  /*
   * 候補は数万件になる（最後の 1 投の加点で順位が変わりうる候補も表に持つため）。
   * まず数値だけで評価し、上位 SLOT_POOL 件ぶんの境目以上（同点はすべて含む）だけを
   * Slot にして並べる。表示に使うのは重複を除いた上位 DETAILED_LIMIT 件で、
   * 同じシーケンスは高々 2 つの表（通常の表と主目標始動の表）にしか現れないので、
   * 全件を並べたときと同じ上位が得られる。
   */
  const collect = (
    tables: readonly SequenceTable[],
    tenpaiOnly: boolean,
    singleMissSafeOnly: boolean,
  ): Slot[] => {
    const entries: SequenceEntry[] = [];
    const totals: number[] = [];
    const scores: number[] = [];
    for (const source of tables) {
      for (let total = 0; total < source.length; total += 1) {
        const bucket = source[total];
        if (bucket.length === 0) continue;
        // 取得点は単調増加なので、最後の残りが 2 以上なら途中も 2 以上（Bust しない）。
        const leave = remaining - total;
        if (leave < MIN_CHECKOUT) continue;
        const leaveEval = evaluateLeave(leave);
        if (tenpaiOnly && !leaveEval.checkoutable) continue;

        const base =
          leaveEval.score +
          total * SETUP_POINTS_WEIGHT +
          lowScorePenaltyOf(total, dartsAvailable, darts);

        for (const entry of bucket) {
          if (
            singleMissSafeOnly &&
            !isSingleMissTenpaiSafe(remaining, entry.darts[0], darts)
          ) {
            continue;
          }
          const last = entry.darts[entry.darts.length - 1];
          const missBonus = leaveEval.checkoutable && lastDartMissKeepsTenpai(leave + last.score, last)
            ? SETUP_REASON_WEIGHTS.SETUP_LAST_DART_MISS_KEEPS_TENPAI
            : 0;
          entries.push(entry);
          totals.push(total);
          scores.push(base + entry.intrinsic + missBonus);
        }
      }
    }
    if (entries.length === 0) return [];

    let floor = -Infinity;
    if (scores.length > SLOT_POOL) {
      const sorted = Float64Array.from(scores).sort();
      floor = sorted[sorted.length - SLOT_POOL];
    }
    const found: Slot[] = [];
    for (let i = 0; i < entries.length; i += 1) {
      if (scores[i] < floor) continue;
      const entryDarts = entries[i].darts;
      let mainPrefix = 0;
      while (mainPrefix < entryDarts.length && entryDarts[mainPrefix].id === mainTarget) {
        mainPrefix += 1;
      }
      found.push({
        darts: entryDarts,
        total: totals[i],
        leave: remaining - totals[i],
        score: scores[i],
        key: routeKey(entryDarts),
        mainPrefix,
      });
    }
    return found;
  };

  /**
   * 得点用トリプル（T1〜T20）から始まり、そのトリプルが同ナンバーのシングルへ
   * 落ちてもテンパイを作れるルートだけを集める。
   *
   * シングル落ち耐性は「得点のためにトリプルを狙い、同じナンバーのシングルへ
   * 落ちた」場合の評価なので、第一ターゲットの選択でもその意味論をそのまま使う。
   * 安全なトリプルが 1 つも無ければ空を返し、呼び出し側が次のふるいへ落ちる。
   *
   * 主目標（既定 T20）そのものが安全なら、シングル落ち耐性を理由とした
   * 振り直しはしない。そのときの候補は安全な得点用トリプル全体で、
   * そのどれを狙うかは従来どおりビジット全体の評価
   * （残りの質 → 取得点 → 難易度）が決める。
   *
   * これは「主目標が安全なら必ず主目標から投げる」という意味ではない。
   * 残りの質は取得点より重い（docs/APPROVALS.md A-7）ので、T20 が安全でも
   * 別のトリプルの方が良い残しを作れる残り点では、そちらが第 1 候補になる。
   * 例: 279 / 3 本は T13 → S20 → T20（160 残し）で、T20 始動の最良
   * T20 → T20 → S20 は 139 残しにしかならない。この挙動は v1.3.4 以前からの
   * もので、ここで T20 を強制すると承認済みの重みが良いと評価する残しを
   * 捨てることになるため、そうしない（docs/APPROVALS.md A-18）。
   *
   * 主目標が安全でないとき **だけ**、狙う的を 1 つに絞る。振り直しを迫られた
   * 場面で選ぶのは「シングルへ落ちても立て直せるトリプルのうち、いちばん点が
   * 高いもの」。T20 を捨てるなら捨てる点は最小限にする、という戦術で、
   * TRAINING の SETUP / FIRST DART が教える推奨（安全な的のうち取得点順）と
   * 同じ考え方にあたる。残り点ごとの例外表は持たない。
   */
  const collectSafeScoringTripleFirst = (): Slot[] => {
    const pool = safeFirstTriples(remaining, darts, mainTarget);
    if (pool.length === 0) return [];
    const sources = scoringTripleFirstSequenceTables(darts, mainTarget);
    return collect(
      pool.map((first) => sources.get(first.id)!),
      true,
      false,
    );
  };

  /*
   * ふるいは 4 段。重みをいじって順位を作るのではなく、
   * 「戦術上その条件を満たすものだけを見る」という明示的な比較にしてある。
   *
   *   1. テンパイを残せて、かつ **得点用トリプルから始まり**、
   *      そのトリプルがシングルへ落ちても立て直せる
   *   2. テンパイを残せて、第一ターゲットがシングルへ落ちても立て直せる
   *      （安全な得点用トリプルが 1 つも無い場合）
   *   3. テンパイを残せる
   *   4. 条件なし（テンパイを作れない残り点）
   *
   * 1 を最上段に置くのが v1.3.7 の意味論修正。シングル落ち耐性は
   * 「得点用トリプルを狙って同ナンバーのシングルへ落ちた」場合の評価なので、
   * S19 のようにシングルそのものを狙うルートは、外しても着弾が変わらないという
   * 理由だけで「耐性がある」と扱われてしまう。それを第一ターゲットの選択理由に
   * しないために、安全な得点用トリプルがあるならそちらから選ぶ。
   * S19 は「T19 を狙った結果としての実着弾」であり、その後の再計算は
   * これまでどおり残り点・残り本数に対する通常の評価で行う。
   *
   * 残り 1 本の場面では、外した時点でビジットが終わるため 1 と 2 は必ず空になり、
   * これまでどおり 3 が使われる。302〜309 のラスト 1 投調整は変わらない。
   */
  /*
   * 主目標から始まるシーケンスは枝刈りせずに持つ表（A-9）も一緒に見る。
   * 同点のときに主目標始動を先にする（A-29）ので、その候補が表から落ちていてはいけない。
   */
  const tables = [table, mainTargetFirstSequenceTable(darts, mainTarget)];
  let slots = allowUnsafe ? [] : collectSafeScoringTripleFirst();
  if (slots.length === 0 && !allowUnsafe) slots = collect(tables, true, true);
  if (slots.length === 0) slots = collect(tables, true, false);
  if (slots.length === 0) slots = collect(tables, false, false);
  if (slots.length === 0) return [];

  /*
   * 同点のときは、主目標（既定 T20）が先頭に続く本数が多いルートを先にする（戦術 v2 / A-29）。
   * 以前は表記の辞書順で、D20 → T20 → T20 のような D 始動が先頭に出ていた。最後は表記順。
   */
  slots.sort(
    (a, b) => b.score - a.score || b.mainPrefix - a.mainPrefix || a.key.localeCompare(b.key),
  );

  const planned = slots;
  // 1 投目はどれも同じで、2 投目以降の主目標の本数では並べない（同点は表記順）。
  const recover = (plan: Slot): Slot[] =>
    secondDartRecoveryRoutes(remaining, plan.darts)
      .map((route): Slot => {
        const { score, scored, leave } = scoreSetupRoute(remaining, route, darts, mainTarget);
        return { darts: route, total: scored, leave, score, key: routeKey(route), mainPrefix: 0 };
      })
      .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  const recovering = allowUnsafe || darts !== DARTS_PER_VISIT ? [] : recover(slots[0]);
  if (recovering.length > 0) slots = recovering;

  const best = slots[0].score;
  const detailed: RankedSetupRoute[] = [];
  const seen = new Set<string>();
  for (const slot of slots) {
    if (seen.has(slot.key)) continue;
    seen.add(slot.key);
    const evaluated = scoreSetupRoute(remaining, slot.darts, dartsAvailable, mainTarget);
    detailed.push({
      darts: slot.darts,
      key: slot.key,
      routeText: formatRoute(slot.darts),
      scored: slot.total,
      leave: slot.leave,
      leaveTier: leaveTierOf(slot.leave),
      score: slot.score,
      reasons: buildReasons(evaluated, slot.darts),
      grade: gradeOf(slot.score, best),
    });
    if (detailed.length >= DETAILED_LIMIT) break;
  }

  /*
   * BEST が主目標（既定 T20）から始まらないときは、その理由を比較の形で添える（監査フェーズ 2 / 2-2）。
   * 「主目標がシングルへ落ちたらテンパイを作れるか」と「BEST の 1 投目がシングルへ落ちたら作れるか」を
   * エンジンの計算（isSingleMissTenpaiSafe）で比べ、文章は data/explanations.ts で組み立てる。表示のみで順位は変えない。
   */
  if (detailed.length > 0 && darts >= 2) {
    // A-38 で差し替えたあとの候補で比べ、実際の残しと同じ数字を書く。
    // 差し替えると候補の 1 投目は BEST と同じものだけになるので、主目標側にも同じ絞り込みをかけて足す。
    const mainPlan = recovering.length > 0 ? planned.find(({ darts: [first] }) => first.id === mainTarget) : undefined;
    const compared = mainPlan ? [detailed[0], recover(mainPlan)[0] ?? mainPlan] : detailed;
    const comparison = mainTargetComparisonOf(remaining, darts, mainTarget, compared);
    const notes = [
      comparison && displayReason('SETUP_WHY_NOT_MAIN_TARGET', detailed[0].leave, { mainTargetComparison: comparison }),
      recovering.length > 0 &&
        displayReason('SETUP_SECOND_DART_RECOVERS', detailed[0].leave, {
          secondDartChange: {
            before: secondDartOptionOf(remaining, planned[0]),
            after: secondDartOptionOf(remaining, detailed[0]),
          },
        }),
    ].filter((note) => !!note);
    detailed[0] = { ...detailed[0], reasons: [...notes, ...detailed[0].reasons] };
  }

  rankingCache.set(cacheKey, detailed);
  return detailed.slice(0, limit);
}

/** 第 1 候補を選ぶふるいの 1 段目を通る、1 投目のトリプル（rankByLeaveQuality の collectSafeScoringTripleFirst）。 */
function safeFirstTriples(remaining: number, darts: number, mainTarget: string): readonly Dart[] {
  const safe = TRIPLE_DARTS.filter((dart) => isSingleMissTenpaiSafe(remaining, dart, darts));
  const main = findDart(mainTarget);
  if (safe.length === 0 || main?.kind !== 'triple' || safe.some(({ id }) => id === main.id)) return safe;
  return [safe.reduce((best, dart) => (dart.score > best.score ? dart : best))];
}

/**
 * 3 本持ちの第 1 候補が、2 投目のトリプルのシングル落ちでテンパイを失うときに、代わりに選ぶルート
 * （docs/APPROVALS.md A-38）。第 1 候補の 2 投目に問題が無いか、代わりが無ければ空。
 *
 *   - 1 投目は第 1 候補と同じ
 *   - 2 投目は、シングルへ落ちてもテンパイを作れるトリプル
 *   - 3 投目は BULL 以外のダブルを使わず、同じナンバーのトリプルでもテンパイが残るならシングルを直接狙わない
 */
function secondDartRecoveryRoutes(
  remaining: number,
  [first, second]: readonly Dart[],
): (readonly Dart[])[] {
  const left = remaining - first.score;
  const survivesSingle = (dart: Dart) =>
    dart.kind === 'triple' && isSingleMissTenpaiSafe(left, dart, DARTS_PER_VISIT - 1);
  if (second.kind !== 'triple' || survivesSingle(second)) return [];

  const leavesTenpai = (leave: number) => leave >= MIN_CHECKOUT && evaluateLeave(leave).checkoutable;
  return THROWABLE_DARTS.filter(survivesSingle).flatMap((next) =>
    THROWABLE_DARTS.filter((last) => {
      const leave = left - next.score - last.score;
      if (last.kind === 'double' || !leavesTenpai(leave)) return false; // D-BULL は kind が 'bull'
      return last.kind !== 'single' || !leavesTenpai(leave - 2 * last.score);
    }).map((last) => [first, next, last]),
  );
}

/** 2 投目がトリプルのルートの、2 投目とシングル落ちの残り（SETUP_SECOND_DART_RECOVERS 用）。 */
function secondDartOptionOf(remaining: number, { darts, leave }: Pick<RankedSetupRoute, 'darts' | 'leave'>) {
  const [first, second] = darts;
  const miss = singleMissDartOf(second)!;
  return {
    routeText: formatRoute(darts),
    leave,
    secondText: formatRoute([second]),
    secondMissText: formatRoute([miss]),
    secondMissLeave: remaining - first.score - miss.score,
  };
}

const BEST_ONLY_CODES: readonly SetupReasonCode[] = [
  'SETUP_WHY_NOT_MAIN_TARGET',
  'SETUP_SECOND_DART_RECOVERS',
  'SETUP_MAX_SCORING',
];

/** BEST にだけ添える、表示専用（重み 0）の理由。 */
function displayReason(
  code: (typeof BEST_ONLY_CODES)[number],
  leave: number,
  context: Partial<ReasonContext>,
): SetupReason {
  const rendered = renderSetupReason(code, { ...DISPLAY_REASON_CONTEXT, remaining: leave, ...context });
  return {
    code,
    weight: SETUP_REASON_WEIGHTS[code],
    polarity: rendered.polarity,
    label: rendered.label,
    summary: rendered.summary,
    detail: rendered.detail,
  };
}

/** 表示専用の理由の文を組み立てるときの、使わない項目の既定値。 */
const DISPLAY_REASON_CONTEXT: ReasonContext = {
  remaining: 0,
  dartsAvailable: DARTS_PER_VISIT,
  routeText: '',
  firstDartId: '',
  finishDartId: '',
  missDartId: null,
  missLeave: null,
  dartsAfterMiss: 0,
  missRecoveryText: null,
  neighborNotes: [],
  verticalNotes: [],
  doubleReason: null,
  userPreferenceRank: null,
  switchCount: 0,
  continuityTargetId: null,
};

/**
 * BEST の 1 投目が主目標でないとき、両者のシングル落ちを比べる材料。
 * 主目標・BEST の 1 投目のどちらかにシングル落ちが定義できない（S-BULL 狙いなど）ときは null。
 */
function mainTargetComparisonOf(
  remaining: number,
  darts: number,
  mainTarget: string,
  ranked: readonly Pick<RankedSetupRoute, 'darts' | 'leave'>[],
): MainTargetComparison | null {
  const best = ranked[0];
  const bestFirst = best.darts[0];
  const main = findDart(mainTarget);
  if (main === undefined || bestFirst.id === main.id) return null;
  // 説明の比較だけ、D-BULL の外れを S-BULL として扱う（ふるいの判定 isSingleMissTenpaiSafe は変えない）。
  const missOf = (dart: Dart) => (dart.id === 'BULL' ? findDart('SB') ?? null : singleMissDartOf(dart));
  const mainMiss = missOf(main);
  const bestMiss = missOf(bestFirst);
  if (mainMiss === null || bestMiss === null) return null;
  const mainMissLeave = remaining - mainMiss.score;
  const bestMissLeave = remaining - bestMiss.score;
  if (mainMissLeave < MIN_CHECKOUT || bestMissLeave < MIN_CHECKOUT) return null;
  const mainBest = ranked.find((route) => route.darts[0].id === main.id) ?? null;
  return {
    mainText: formatRoute([main]),
    mainMissText: formatRoute([mainMiss]),
    mainMissLeave,
    mainMissTenpai: canReachTenpai(mainMissLeave, darts - 1),
    bestText: formatRoute([bestFirst]),
    bestMissText: formatRoute([bestMiss]),
    bestMissLeave,
    bestMissTenpai: canReachTenpai(bestMissLeave, darts - 1),
    dartsAfterMiss: darts - 1,
    bestLeave: best.leave,
    mainBestRouteText: mainBest === null ? null : formatRoute(mainBest.darts),
    mainBestLeave: mainBest?.leave ?? null,
    bestLeaveEasier: mainBest === null || evaluateLeave(best.leave).score > evaluateLeave(mainBest.leave).score,
  };
}

/**
 * 指定ルートの SETUP 評価（TRAINING の採点で使う）。
 * ランキング上位に入らないルートでも必ず評価できるよう、列挙を介さず直接計算する。
 */
export function evaluateSetupRoute(
  remaining: number,
  dartsAvailable: number,
  darts: readonly Dart[],
  options: SetupOptions = {},
): RankedSetupRoute | null {
  if (darts.length === 0) return null;
  const mainTarget = options.mainTarget ?? DEFAULT_SETUP_MAIN_TARGET;
  const available = Math.min(Math.max(dartsAvailable, 0), DARTS_PER_VISIT);
  if (darts.length > available) return null;

  // Bust するルートは評価対象にしない。
  let left = remaining;
  for (const dart of darts) {
    left -= dart.score;
    if (left < MIN_CHECKOUT) return null;
  }

  const evaluated = scoreSetupRoute(remaining, darts, available, mainTarget);
  const [best] = rankByLeaveQuality(remaining, available, { ...options, maxRoutes: 1 });
  const byLeave = gradeOf(evaluated.score, best?.score ?? evaluated.score);
  const key = routeKey(darts);
  let grade = byLeave;
  const planned = darts.length === available ? plannedRoutesOf(remaining, available, mainTarget)?.map(routeKey) : null;
  if (planned != null) {
    if (key === planned[0]) grade = 'S';
    else if (isScoringPlanState(remaining, available, mainTarget)) grade = gradeBesidePlan(planned.includes(key), byLeave);
  } else if (
    // A-38 が第 1 候補を替えた残りで、1 投目のふるいは通り、2 投目がシングルへ落ちるとテンパイを失うルート。
    // A-38 で候補から外したルートなので、点数が第 1 候補より高くても S にはしない。
    byLeave === 'S' &&
    darts.length === DARTS_PER_VISIT &&
    best?.reasons.some(({ code }) => code === 'SETUP_SECOND_DART_RECOVERS') &&
    safeFirstTriples(remaining, available, mainTarget).some(({ id }) => id === darts[0].id) &&
    !isSingleMissTenpaiSafe(remaining - darts[0].score, darts[1], DARTS_PER_VISIT - 1)
  ) {
    grade = 'A';
  }

  return {
    darts,
    key,
    routeText: formatRoute(darts),
    scored: evaluated.scored,
    leave: evaluated.leave,
    leaveTier: leaveTierOf(evaluated.leave),
    score: evaluated.score,
    reasons: buildReasons(evaluated, darts),
    grade,
  };
}

/**
 * 「とりあえず TON」の警告。
 * ちょうど 100 点を取ると Bogey になる残り点かどうかと、その場合の残りを返す。
 */
export function tonTrapWarning(remaining: number): { leaveAfterTon: number } | null {
  if (!isTonTrap(remaining)) return null;
  return { leaveAfterTon: remaining - 100 };
}

/** テスト用にキャッシュを空にする。 */
export function clearSetupRankingCache(): void {
  rankingCache.clear();
  planCache.clear();
}
