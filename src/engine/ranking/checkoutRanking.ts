/**
 * チェックアウトルートの戦術評価。
 *
 * 数学的に成立するルートを同格に扱わず、data/rankingRules.ts の重みに従って
 * 説明可能なスコアを付ける。重みはこのファイルではなくデータ側にあり、
 * ここには「どの特徴を見るか」だけを書く。
 */
import { displayDartId, findDart, formatRoute, isFinishingDart, type Dart } from '../../domain/dart';
import { isBogey, isCheckoutable } from '../../domain/checkoutRules';
import type { CheckoutReasonCode, ReasonPolarity } from '../../domain/reasonCodes';
import {
  CHECKOUT_REASON_WEIGHTS,
  DART_COUNT_PENALTY,
  DISCOURAGING_REASON_CODES,
  DOUBLE_QUALITY,
  GOOD_DOUBLE_TIERS,
  GRADE_THRESHOLDS,
  TRIPLE_COUNT_PENALTY,
  USER_DOUBLE_PREFERENCE_BONUS,
  WEAK_DOUBLE_TIERS,
  type RouteGrade,
} from '../../data/rankingRules';
import { renderCheckoutReason, type ReasonContext } from '../../data/explanations';
import { missVariantsOf } from '../../data/boardAdjacency';
import { getStandardRouteFor } from '../../data/standardCheckoutRoutes';
import { enumerateCheckoutRoutes, type CheckoutRoute } from '../checkout/enumerate';

export interface RouteReason {
  readonly code: CheckoutReasonCode;
  readonly weight: number;
  readonly polarity: ReasonPolarity;
  readonly label: string;
  readonly summary: string;
  readonly detail: string | null;
}

export interface RankedCheckoutRoute {
  readonly darts: readonly Dart[];
  readonly key: string;
  readonly routeText: string;
  /** 並び順に使う総合スコア（基準ルート加点を含む）。 */
  readonly score: number;
  /**
   * 基準ルート加点を除いた戦術スコア。
   * 「基準ルートだから良い」ではなく「戦術的にどうか」で採点するために使う。
   */
  readonly tacticalScore: number;
  readonly reasons: readonly RouteReason[];
  readonly isStandard: boolean;
  readonly grade: RouteGrade;
}

export interface CheckoutRankingOptions {
  /** MY ROUTE の得意ダブル（順位順）。例: ['D16', 'D20', 'D8']。 */
  readonly preferredDoubles?: readonly string[];
  /** 基準ルートへの加点を行うか。MY ROUTE では false にして好みを優先する。 */
  readonly applyStandardBonus?: boolean;
}

/** 狙う的の識別子。BULL とアウターブルは同じ的として扱う。 */
function targetKeyOf(dart: Dart): string {
  return dart.baseNumber === null ? 'BULL_AREA' : String(dart.baseNumber);
}

interface RouteFeatures {
  readonly route: CheckoutRoute;
  readonly codes: CheckoutReasonCode[];
  /** コードごとの重み倍率（EXTRA_TARGET_SWITCH のように複数回加算するもの用）。 */
  readonly multipliers: Map<CheckoutReasonCode, number>;
  readonly extraScore: number;
  readonly context: ReasonContext;
  readonly containsTriple: boolean;
  readonly containsBull: boolean;
  readonly singleMissSafe: boolean | null;
}

const minPlainCache = new Map<string, number>();

const topRouteTextCache = new Map<string, string | null>();

/**
 * 外れたあとの説明に出す上がり方（2026-11-01 監査フェーズ 2 / 2-1）。
 *
 * 以前は説明専用の軽い指標（`sampleCheckoutRoute`）で選んでいたため、ランキングとは別のルート
 * （例: 62 / 2 本で非推奨のダブル→ダブル D15 → D16）が出ていた。いまは**その残り・本数の
 * ランキング 1 位**（既定の設定。基準ルートがあれば基準ルート）を出す。
 * 外れたあとは本数が必ず 1 本減るので、ランキングの呼び出しは有限回で止まる。
 */
function topRouteTextFor(remaining: number, dartsAvailable: number): string | null {
  const cacheKey = `${remaining}/${dartsAvailable}`;
  if (topRouteTextCache.has(cacheKey)) return topRouteTextCache.get(cacheKey) ?? null;
  const top = rankCheckoutRoutes(remaining, dartsAvailable)[0];
  const text = top === undefined ? null : top.routeText;
  topRouteTextCache.set(cacheKey, text);
  return text;
}

/**
 * BULL / S-BULL を使わずに上がれる最少本数（無ければ BULL を含めた最少本数）。
 * 「本数に余裕があるのに 1 本を繋ぎに使う」（SPENDS_EXTRA_DART）と MY ROUTE の判定に使う。
 * 50 のように 1 本で上がるには BULL が要る残りでは、S18 → D16 の 2 本を「余分」と見なさない。
 */
export function minPlainDartsOf(remaining: number, dartsAvailable: number): number {
  const cacheKey = `${remaining}/${dartsAvailable}`;
  const cached = minPlainCache.get(cacheKey);
  if (cached !== undefined) return cached;
  let plain = Infinity;
  let any = Infinity;
  for (const route of enumerateCheckoutRoutes(remaining, dartsAvailable)) {
    any = Math.min(any, route.darts.length);
    if (!route.darts.some((dart) => dart.baseNumber === null)) {
      plain = Math.min(plain, route.darts.length);
    }
  }
  const value = Number.isFinite(plain) ? plain : any;
  minPlainCache.set(cacheKey, value);
  return value;
}

function analyze(
  route: CheckoutRoute,
  remaining: number,
  dartsAvailable: number,
  options: CheckoutRankingOptions,
  standardKey: string | null,
): RouteFeatures {
  const codes: CheckoutReasonCode[] = [];
  const multipliers = new Map<CheckoutReasonCode, number>();
  let extraScore = 0;

  const darts = route.darts;
  const first = darts[0];
  const finish = darts[darts.length - 1];
  const isStandard = standardKey !== null && route.key === standardKey;

  if (isStandard && options.applyStandardBonus !== false) codes.push('STANDARD_ROUTE');
  if (darts.length === 1) codes.push('FINISH_IN_ONE');
  if (darts.length < dartsAvailable) codes.push('FEWER_DARTS');

  // --- 縦ズレ（トリプル/ダブル → シングル）の安全性 ------------------------
  let missDartId: string | null = null;
  let missLeave: number | null = null;
  let missRecoveryText: string | null = null;
  let singleMissSafe: boolean | null = null;
  const dartsAfterMiss = dartsAvailable - 1;

  /**
   * 着弾 dart で残りがいくつになり、そこから上がりが残るか。
   * 隣のダブルへ外れてちょうど 0 になる場合は上がり（戦術 v2 / A-28）。
   */
  const leaveIsSafe = (landed: Dart): { leave: number; safe: boolean } => {
    const leave = remaining - landed.score;
    const finishes = leave === 0 && isFinishingDart(landed);
    return { leave, safe: finishes || (leave >= 2 && isCheckoutable(leave, dartsAfterMiss)) };
  };

  /** 上がりが残らない着弾の説明。超過・残り 1・ダブル以外で 0 は BUST（Double Out）。 */
  const lostNote = (landed: Dart, leave: number): string =>
    `${displayDartId(landed.id)} だと ${leave < 2 ? 'BUST になります' : `${leave} 残りで上がれません`}`;

  const verticalNotes: string[] = [];

  /*
   * 縦ズレ: トリプル / ダブル → 同じナンバーのシングル、BULL → S-BULL（戦術 v2 / A-28）。
   * 以前は BULL 始動の外れを見ておらず、S-BULL へ外れると上がれない BULL 始動が S / A になっていた。
   */
  if (
    dartsAfterMiss >= 1 &&
    (first.kind === 'triple' || first.kind === 'double' || first.id === 'BULL')
  ) {
    const missDart = findDart(first.id === 'BULL' ? 'SB' : `S${first.baseNumber}`);
    if (missDart) {
      missDartId = missDart.id;
      const { leave, safe } = leaveIsSafe(missDart);
      missLeave = leave;
      singleMissSafe = safe;
      if (safe) {
        missRecoveryText = leave >= 2 ? topRouteTextFor(leave, dartsAfterMiss) : null;
        codes.push('SINGLE_MISS_SAFE');
      } else {
        codes.push('SINGLE_MISS_LOSES_CHECKOUT');
        // 残り 1 は次のラウンドへ持ち越すノーテンではなく、その場で BUST になる。
        if (leave >= 2 && isBogey(leave)) codes.push('SINGLE_MISS_LEAVES_BOGEY');
      }
    }
  }

  // シングル狙いには「トリプルから落ちる」リスクがない代わりに、
  // 上下のリング（トリプル / ダブル）へ抜ける可能性がある。
  // それでも上がりが残るなら、太い的を狙える利点として加点する。
  /*
   * 本数に余裕があるのに、1 投目のシングルで 1 本を繋ぎに使うルート（戦術 v2 / A-28）。
   * 例: 81（3 本）の S1 → T16 → D16。81 は T19 → D12 の 2 本で上がれる。
   * このルートには SAFE_SINGLE_START を付けない。
   */
  const minPlainDarts = minPlainDartsOf(remaining, dartsAvailable);
  const spendsExtraDart = first.kind === 'single' && darts.length > minPlainDarts;

  if (dartsAfterMiss >= 1 && first.kind === 'single' && first.baseNumber !== null) {
    const overshoots = [findDart(`T${first.baseNumber}`), findDart(`D${first.baseNumber}`)].filter(
      (dart): dart is Dart => dart !== undefined,
    );
    let allSafe = overshoots.length > 0;
    for (const dart of overshoots) {
      const { leave, safe } = leaveIsSafe(dart);
      if (!safe) allSafe = false;
      verticalNotes.push(
        safe
          ? `${dart.id} でも ${leave} 残りで上がりが残ります`
          : lostNote(dart, leave),
      );
    }
    if (allSafe && !spendsExtraDart) codes.push('SAFE_SINGLE_START');
  }
  if (spendsExtraDart) codes.push('SPENDS_EXTRA_DART');

  // --- 横ズレ（隣ナンバー）の安全性 ---------------------------------------
  const neighborNotes: string[] = [];
  if (dartsAfterMiss >= 1) {
    const horizontal = missVariantsOf(first).filter((v) => v.direction === 'horizontal');
    let safeCount = 0;
    for (const variant of horizontal) {
      const { leave, safe } = leaveIsSafe(variant.dart);
      if (safe && leave === 0) {
        safeCount += 1;
        neighborNotes.push(`${displayDartId(variant.dart.id)} ならそのまま上がりです`);
      } else if (safe) {
        safeCount += 1;
        const top = topRouteTextFor(leave, dartsAfterMiss);
        neighborNotes.push(`${displayDartId(variant.dart.id)} なら ${leave} 残りで ${top ?? '上がりが残ります'}`);
      } else {
        neighborNotes.push(lostNote(variant.dart, leave));
      }
    }
    if (horizontal.length > 0) {
      if (safeCount === horizontal.length) codes.push('NEIGHBOR_SAFE');
      else if (safeCount === 0) codes.push('NEIGHBOR_RISK');
    }
  }

  // --- 上がりダブルの質 ----------------------------------------------------
  const quality = DOUBLE_QUALITY[finish.id];
  if (quality) {
    if (GOOD_DOUBLE_TIERS.includes(quality.tier)) codes.push('GOOD_DOUBLE');
    else if (WEAK_DOUBLE_TIERS.includes(quality.tier)) codes.push('WEAK_DOUBLE');
  }

  // --- MY ROUTE の得意ダブル ----------------------------------------------
  let userPreferenceRank: number | null = null;
  const preferred = options.preferredDoubles ?? [];
  const preferenceIndex = preferred.indexOf(finish.id);
  if (preferenceIndex >= 0) {
    userPreferenceRank = preferenceIndex + 1;
    const bonus =
      USER_DOUBLE_PREFERENCE_BONUS[
        Math.min(preferenceIndex, USER_DOUBLE_PREFERENCE_BONUS.length - 1)
      ];
    extraScore += bonus;
    codes.push('USER_DOUBLE_PREFERENCE');
  }

  // --- BULL 依存 -----------------------------------------------------------
  const containsBull = darts.some((dart) => dart.baseNumber === null);
  if (containsBull) codes.push('BULL_REQUIRED');

  // --- 的の継続 / 切り替え -------------------------------------------------
  let switchCount = 0;
  let continuityTargetId: string | null = null;
  for (let i = 1; i < darts.length; i += 1) {
    if (targetKeyOf(darts[i]) === targetKeyOf(darts[i - 1])) {
      if (continuityTargetId === null) continuityTargetId = darts[i].id;
    } else {
      switchCount += 1;
    }
  }
  if (continuityTargetId !== null) codes.push('TARGET_CONTINUITY');
  if (switchCount >= 2) {
    codes.push('EXTRA_TARGET_SWITCH');
    multipliers.set('EXTRA_TARGET_SWITCH', switchCount - 1);
  }

  // 最終ダート以外のダブル（繋ぎでダブルリングを狙っている本数）。
  const nonFinalDoubles = darts.slice(0, -1).filter((dart) => dart.kind === 'double').length;
  if (nonFinalDoubles > 0) {
    codes.push('NON_FINAL_DOUBLE');
    multipliers.set('NON_FINAL_DOUBLE', nonFinalDoubles);
  }

  const containsTriple = darts.some((dart) => dart.kind === 'triple');

  const context: ReasonContext = {
    remaining,
    dartsAvailable,
    routeText: formatRoute(darts),
    firstDartId: first.id,
    finishDartId: finish.id,
    missDartId,
    missLeave,
    dartsAfterMiss,
    missRecoveryText,
    neighborNotes,
    verticalNotes,
    doubleReason: quality?.reasonJa ?? null,
    userPreferenceRank,
    switchCount,
    continuityTargetId,
    minPlainDarts,
    bullUse: !containsBull ? null : darts.some((dart) => dart.id === 'BULL') ? 'dbull' : 'sbull',
  };

  return {
    route,
    codes,
    multipliers,
    extraScore,
    context,
    containsTriple,
    containsBull,
    singleMissSafe,
  };
}

function buildReasons(
  codes: readonly CheckoutReasonCode[],
  multipliers: Map<CheckoutReasonCode, number>,
  context: ReasonContext,
): RouteReason[] {
  return codes.map((code) => {
    const rendered = renderCheckoutReason(code, context);
    const weight = CHECKOUT_REASON_WEIGHTS[code] * (multipliers.get(code) ?? 1);
    return {
      code,
      weight,
      polarity: rendered.polarity,
      label: rendered.label,
      summary: rendered.summary,
      detail: rendered.detail,
    };
  });
}

function hasDiscouragingReason(reasons: readonly RouteReason[]): boolean {
  return reasons.some((reason) =>
    (DISCOURAGING_REASON_CODES as readonly string[]).includes(reason.code),
  );
}

function gradeOf(score: number, bestScore: number): RouteGrade {
  const gap = bestScore - score;
  if (gap <= GRADE_THRESHOLDS.S) return 'S';
  if (gap <= GRADE_THRESHOLDS.A) return 'A';
  if (gap <= GRADE_THRESHOLDS.B) return 'B';
  return 'C';
}

/**
 * 残り点・残り本数に対する全ルートを評価し、推奨度順に並べて返す。
 * 同点のときはキー順で決定論的に並ぶ。
 */
export function rankCheckoutRoutes(
  remaining: number,
  dartsAvailable: number,
  options: CheckoutRankingOptions = {},
): readonly RankedCheckoutRoute[] {
  const routes = enumerateCheckoutRoutes(remaining, dartsAvailable);
  if (routes.length === 0) return [];

  const standard = getStandardRouteFor(remaining, dartsAvailable);
  const standardKey = standard ? standard.darts.map((d) => d.id).join('-') : null;

  const analyzed = routes.map((route) =>
    analyze(route, remaining, dartsAvailable, options, standardKey),
  );

  // --- 比較によって決まる理由コード（第2パス） ----------------------------
  // ダブル→ダブル（NON_FINAL_DOUBLE）は「トリプルを使わない代替」に数えない（戦術 v2 / A-28）。
  const minTripleFreeLength = analyzed.reduce((min, item) => {
    if (item.containsTriple || item.containsBull) return min;
    if (item.codes.includes('NON_FINAL_DOUBLE')) return min;
    return Math.min(min, item.route.darts.length);
  }, Number.POSITIVE_INFINITY);

  const safeStartLengths = new Set<number>();
  for (const item of analyzed) {
    if (item.singleMissSafe === true) safeStartLengths.add(item.route.darts.length);
  }

  for (const item of analyzed) {
    if (item.singleMissSafe === false && safeStartLengths.has(item.route.darts.length)) {
      item.codes.push('SAFER_START_EXISTS');
    }
    if (item.containsTriple && minTripleFreeLength <= item.route.darts.length) {
      item.codes.push('UNNECESSARY_TRIPLE');
    }
  }

  const scored = analyzed.map((item) => {
    const reasons = buildReasons(item.codes, item.multipliers, item.context);
    const reasonScore = reasons.reduce((sum, reason) => sum + reason.weight, 0);
    const tripleCount = item.route.darts.filter((dart) => dart.kind === 'triple').length;
    const structural =
      DART_COUNT_PENALTY * item.route.darts.length + TRIPLE_COUNT_PENALTY * tripleCount;
    const score = reasonScore + item.extraScore - structural;
    const standardBonus = item.codes.includes('STANDARD_ROUTE')
      ? CHECKOUT_REASON_WEIGHTS.STANDARD_ROUTE
      : 0;
    return {
      darts: item.route.darts,
      key: item.route.key,
      routeText: item.context.routeText,
      score,
      tacticalScore: score - standardBonus,
      reasons,
      isStandard: standardKey !== null && item.route.key === standardKey,
    };
  });

  scored.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  const bestTactical = scored.reduce((max, item) => Math.max(max, item.tacticalScore), -Infinity);
  // 最高評価のルートが非推奨理由を持たないなら、「その欠点を避ける選択肢がある」と言える。
  const bestHasDiscouragingReason = scored
    .filter((item) => item.tacticalScore === bestTactical)
    .every((item) => hasDiscouragingReason(item.reasons));

  const topByTactical = scored.find((item) => item.tacticalScore === bestTactical) ?? scored[0];
  return scored.map((item) => {
    // 基準ルートは定義上つねに S。
    if (item.isStandard) return { ...item, grade: 'S' as const };
    const byScore = gradeOf(item.tacticalScore, bestTactical);
    const discouraged = !bestHasDiscouragingReason && hasDiscouragingReason(item.reasons);
    const grade = discouraged ? ('C' as const) : byScore;
    /*
     * 点数の差だけで C になったルートには、その旨の理由を付ける（戦術 v2 / A-30）。
     * 「C には必ず否定理由が 1 つ以上ある」を構造で保証する。推奨度は変えない。
     */
    if (grade === 'C' && !item.reasons.some((reason) => reason.polarity === 'negative')) {
      const rendered = renderCheckoutReason('BELOW_TOP_ROUTE', {
        ...BELOW_TOP_CONTEXT,
        remaining,
        dartsAvailable,
        routeText: item.routeText,
        topRouteText: topByTactical.routeText,
        scoreGap: bestTactical - item.tacticalScore,
      });
      const reason: RouteReason = {
        code: 'BELOW_TOP_ROUTE',
        weight: CHECKOUT_REASON_WEIGHTS.BELOW_TOP_ROUTE,
        polarity: rendered.polarity,
        label: rendered.label,
        summary: rendered.summary,
        detail: rendered.detail,
      };
      return { ...item, reasons: [...item.reasons, reason], grade };
    }
    return { ...item, grade };
  });
}

/** 基準ルートとの比較で「基準に無い弱点」として数える理由。 */
const PEER_WEAKNESS_CODES: readonly string[] = [...DISCOURAGING_REASON_CODES, 'SPENDS_EXTRA_DART'];

/**
 * TRAINING の採点で、基準ルートと同等の別解を S にする（戦術 v2 / A-31。対象の推奨度は 2026-11-02 に A まで広げた）。
 *
 * 次をすべて満たすときだけ、推奨度を S にして `PEER_OF_STANDARD` を付けたルートを返す。
 * 満たさなければ null（推奨度は変えない）。
 *   - その状態の第 1 候補が基準ルートである
 *   - 回答は基準ルートではなく、推奨度が S 以外（A / B / C）
 *   - 戦術スコア（基準ルート加点を除く）が基準ルート以上
 *   - 基準ルートに無い非推奨理由（DISCOURAGING_REASON_CODES と SPENDS_EXTRA_DART）を持たない
 *
 * Practice の OTHER ROUTES の推奨度はこの関数を通さないので変わらない。
 * 点差だけで付いた BELOW_TOP_ROUTE は、C ではなくなるので外す。
 */
export function peerOfStandard(
  remaining: number,
  dartsAvailable: number,
  route: RankedCheckoutRoute,
  ranked: readonly RankedCheckoutRoute[],
): RankedCheckoutRoute | null {
  // 推奨度 A の別解も対象にする（2026-11-02 オーナー決定。B / C だけだと A の別解と評価が逆転していた）。
  if (route.isStandard || route.grade === 'S') return null;
  const standard = ranked.find((item) => item.isStandard);
  if (standard === undefined || ranked[0]?.key !== standard.key) return null;
  if (route.tacticalScore < standard.tacticalScore) return null;
  const allowed = new Set(
    standard.reasons
      .map((reason) => reason.code)
      .filter((code) => (DISCOURAGING_REASON_CODES as readonly string[]).includes(code)),
  );
  const ownWeaknesses = route.reasons
    .map((reason) => reason.code)
    .filter((code) => PEER_WEAKNESS_CODES.includes(code));
  if (!ownWeaknesses.every((code) => allowed.has(code))) return null;

  const rendered = renderCheckoutReason('PEER_OF_STANDARD', {
    ...BELOW_TOP_CONTEXT,
    remaining,
    dartsAvailable,
    routeText: route.routeText,
    standardRouteText: standard.routeText,
  });
  const reason: RouteReason = {
    code: 'PEER_OF_STANDARD',
    weight: CHECKOUT_REASON_WEIGHTS.PEER_OF_STANDARD,
    polarity: rendered.polarity,
    label: rendered.label,
    summary: rendered.summary,
    detail: rendered.detail,
  };
  return {
    ...route,
    grade: 'S',
    reasons: [reason, ...route.reasons.filter((item) => item.code !== 'BELOW_TOP_ROUTE')],
  };
}

/** BELOW_TOP_ROUTE の文を組み立てるときの、使わない項目の既定値。 */
const BELOW_TOP_CONTEXT: ReasonContext = {
  remaining: 0,
  dartsAvailable: 0,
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
 * MY ROUTE の最上位（戦術 v2 / A-28。ARRANGE_RULES §6）。
 *
 * 得意ダブルを加点し、基準ルート加点を外して並べたうえで、次のものは最上位にしない。
 *   - 通常評価（STANDARD）で C のルート
 *   - ダブル→ダブル（NON_FINAL_DOUBLE）と、本数を使う繋ぎのシングル（SPENDS_EXTRA_DART）
 *   - BULL を使わずに上がれる最少本数より多い本数を使うルート
 *     （得意ダブルへ持っていくのは、1 投目を外したあとの場面に限る）
 * 該当しない候補が 1 つも無ければ、従来どおり並びの先頭を返す。
 */
export function selectMyRoute(
  remaining: number,
  dartsAvailable: number,
  preferredDoubles: readonly string[],
): RankedCheckoutRoute | null {
  const mine = rankCheckoutRoutes(remaining, dartsAvailable, {
    preferredDoubles,
    applyStandardBonus: false,
  });
  if (mine.length === 0) return null;
  const normalGrade = new Map(
    rankCheckoutRoutes(remaining, dartsAvailable).map((route) => [route.key, route.grade]),
  );
  const minPlain = minPlainDartsOf(remaining, dartsAvailable);
  const eligible = (route: RankedCheckoutRoute) =>
    normalGrade.get(route.key) !== 'C' &&
    !route.reasons.some(
      (reason) => reason.code === 'NON_FINAL_DOUBLE' || reason.code === 'SPENDS_EXTRA_DART',
    ) &&
    route.darts.length <= minPlain;
  return mine.find(eligible) ?? mine[0];
}

/** 指定ルートの評価だけを取り出す（TRAINING の採点で使う）。 */
export function evaluateCheckoutRoute(
  remaining: number,
  dartsAvailable: number,
  darts: readonly Dart[],
  options: CheckoutRankingOptions = {},
): RankedCheckoutRoute | null {
  const key = darts.map((d) => d.id).join('-');
  const ranked = rankCheckoutRoutes(remaining, dartsAvailable, options);
  return ranked.find((route) => route.key === key) ?? null;
}

/** ルートが合法な Double Out かどうか（採点で「成立はしている」を判定する）。 */
export function isFinishingRoute(darts: readonly Dart[]): boolean {
  return darts.length > 0 && isFinishingDart(darts[darts.length - 1]);
}
