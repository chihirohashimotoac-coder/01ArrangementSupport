/**
 * ラウンド（1 ビジット）単位の結果から、残し方と結果を評価する（連携プロトコル v1）。
 *
 * ## SIMULATION のレビューとは別物
 *
 * `engine/simulation/review.ts` は**狙い（INTENDED TARGET）**を評価する。試合記録には
 * 狙いが無いので、ここでは review を呼ばず、狙いを作り出すこともしない。使うのは
 * 「残り点そのもの」と「その場面のアプリの推奨」を返す既存の公開 API だけ。
 *
 * - `suggestFor`（ラウンド開始時の推奨アレンジ）
 * - `evaluateLeave` / `leaveTierOf`（残した数字の質）
 * - `nextVisitLeaveProfileOf`（次のビジットで何を要求される残りか）
 * - `isCheckoutable` / `isBogey` / `minDartsToCheckout`（ルール上の事実）
 * - `canReachTenpai`（その開始点からテンパイを作る得点が 3 本で届くか）
 *
 * ランキング・重み・基準ルートには一切触れない。
 */
import {
  DARTS_PER_VISIT,
  MAX_CHECKOUT,
  MAX_SETUP_REMAINING,
  MIN_CHECKOUT,
  isBogey,
  isCheckoutable,
  minDartsToCheckout,
} from '../domain/checkoutRules';
import { THROWABLE_DARTS } from '../domain/dart';
import { suggestFor, type Suggestion } from '../engine/recovery/suggest';
import { evaluateLeave, leaveTierOf, type LeaveTier } from '../engine/setup/leaveQuality';
import { canReachTenpai, type RankedSetupRoute } from '../engine/setup/enumerate';
import { nextVisitLeaveProfileOf, type LeaveProfileKind } from '../engine/simulation/leaveProfile';
import { PRACTICAL_LEAVE_VALUE_JA, renderSetupReason, type ReasonContext } from '../data/explanations';
import { routeGradeLabelJa } from '../data/gradeLabels';
import { ROUND_NOTE_JA, tenpaiReachableNoteJa } from '../data/integrationTexts';
import { LEAVE_TIER_LABEL } from '../data/leaveTierLabels';
import type { RoundInputV1 } from './protocol';

export type NotEvaluatedReason = keyof typeof ROUND_NOTE_JA;
export type StartPhase = 'checkout' | 'bogey' | 'setup' | 'above-range';

export interface Recommendation {
  readonly kind: 'checkout' | 'setup' | 'next-visit';
  /** 画面表記のルート（例: "T20 → S11 → D-BULL"）。 */
  readonly routeText: string;
  /** そのルートで残る点（上がりなら null）。 */
  readonly leave: number | null;
  readonly gradeLabel: string;
}

export interface LeaveReason {
  readonly label: string;
  readonly summary: string;
  readonly polarity: 'positive' | 'negative' | 'neutral';
}

export interface RoundStart {
  readonly left: number;
  readonly phase: StartPhase;
  /** 3 本で上がれる残りから始まったか（チェックアウト機会）。 */
  readonly checkoutChance: boolean;
  readonly minDarts: 1 | 2 | 3 | null;
  /** ラウンド開始時のアプリの第 1 案。 */
  readonly recommended: Recommendation | null;
}

export interface RoundOutcome {
  readonly finished: boolean;
  readonly left: number;
  /** 次のラウンドに 3 本で上がれる残りか（上がったときは null）。 */
  readonly tenpai: boolean | null;
  readonly bogey: boolean;
  readonly tier: LeaveTier | null;
  /** 残りの質の短いラベル（TRAINING の結果画面と同じ）。 */
  readonly tierJa: string | null;
  readonly profile: LeaveProfileKind | null;
  readonly profileJa: string | null;
  /** 残りの基準ルート（画面表記）。 */
  readonly standardRoute: string | null;
  readonly reasons: readonly LeaveReason[];
}

export interface Alternative {
  readonly routeText: string;
  readonly leave: number;
  readonly tier: LeaveTier;
  readonly tierJa: string;
  readonly tenpai: boolean;
  readonly gradeLabel: string;
}

export interface RoundResultV1 {
  readonly id: string;
  readonly status: 'evaluated' | 'not-evaluated';
  readonly reason: NotEvaluatedReason | null;
  readonly noteJa: string | null;
  /** 開始の残りが読めないとき（つじつまが合わない記録）は null。 */
  readonly start: RoundStart | null;
  readonly outcome: RoundOutcome | null;
  /** 3 本で届いた残し方（アプリの上位案、最大 3 件）。SETUP 帯と Bogey からの開始だけ。 */
  readonly alternatives: readonly Alternative[];
  /** テンパイを作る得点が届く範囲だったのに、テンパイ以外が残ったときの注記。 */
  readonly improvementJa: string | null;
}

const MAX_ALTERNATIVES = 3;

/** 3 本で取れる得点（MISS を含む）。ルール上の事実なので盤面の定義から作る。 */
const VISIT_TOTALS: ReadonlySet<number> = (() => {
  const singles = [0, ...THROWABLE_DARTS.map((dart) => dart.score)];
  const totals = new Set<number>();
  for (const a of singles) for (const b of singles) for (const c of singles) totals.add(a + b + c);
  return totals;
})();

/** 記録が Double Out のルール上ありえない（つじつまが合わない）か。 */
function inconsistency(round: RoundInputV1): boolean {
  if (round.start < MIN_CHECKOUT) return true;
  if (!VISIT_TOTALS.has(round.scored)) return true;
  if (round.start - round.scored !== round.left) return true;
  if (round.finished) return round.left !== 0 || !isCheckoutable(round.start, round.darts);
  return round.darts !== DARTS_PER_VISIT || round.left < MIN_CHECKOUT;
}

const LEAVE_CONTEXT: Omit<ReasonContext, 'remaining' | 'missRecoveryText' | 'doubleReason'> = {
  dartsAvailable: DARTS_PER_VISIT,
  routeText: '',
  firstDartId: '',
  finishDartId: '',
  missDartId: null,
  missLeave: null,
  dartsAfterMiss: 0,
  neighborNotes: [],
  verticalNotes: [],
  userPreferenceRank: null,
  switchCount: 0,
  continuityTargetId: null,
};

function outcomeOf(round: RoundInputV1): RoundOutcome {
  if (round.finished) {
    return { finished: true, left: 0, tenpai: null, bogey: false, tier: null, tierJa: null, profile: null, profileJa: null, standardRoute: null, reasons: [] };
  }
  const evaluation = evaluateLeave(round.left);
  const profile = round.left <= MAX_CHECKOUT ? nextVisitLeaveProfileOf(round.left).kind : null;
  const context: ReasonContext = {
    ...LEAVE_CONTEXT,
    remaining: round.left,
    missRecoveryText: evaluation.standardRouteText,
    doubleReason: evaluation.finishDoubleText,
    bullUse: evaluation.bullUse,
  };
  return {
    finished: false,
    left: round.left,
    tenpai: evaluation.checkoutable,
    bogey: evaluation.isBogey,
    tier: leaveTierOf(round.left),
    tierJa: LEAVE_TIER_LABEL[leaveTierOf(round.left)],
    profile,
    profileJa: profile === null ? null : PRACTICAL_LEAVE_VALUE_JA[profile],
    standardRoute: evaluation.standardRouteText,
    reasons: evaluation.codes.map((code) => {
      const rendered = renderSetupReason(code, context);
      return { label: rendered.label, summary: rendered.summary, polarity: rendered.polarity };
    }),
  };
}

function setupRecommendation(kind: 'setup' | 'next-visit', route: RankedSetupRoute, best: boolean): Recommendation {
  return { kind, routeText: route.routeText, leave: route.leave, gradeLabel: routeGradeLabelJa(route.grade, false, kind === 'setup' && best) };
}

function recommendationOf(suggestion: Suggestion): Recommendation | null {
  const checkout = suggestion.checkoutRoutes[0];
  if (checkout) {
    return { kind: 'checkout', routeText: checkout.routeText, leave: null, gradeLabel: routeGradeLabelJa(checkout.grade, checkout.isStandard) };
  }
  if (suggestion.nextVisitRoute) return setupRecommendation('next-visit', suggestion.nextVisitRoute, true);
  const setup = suggestion.setupRoutes[0];
  return setup ? setupRecommendation('setup', setup, true) : null;
}

/** 残し方の上位案（同じ残りは 1 件にまとめる）。 */
function alternativesOf(suggestion: Suggestion): Alternative[] {
  const routes =
    suggestion.mode === 'setup'
      ? suggestion.setupRoutes
      : suggestion.nextVisitProposals.map((proposal) => proposal.route);
  const out: Alternative[] = [];
  const seen = new Set<number>();
  for (const route of routes) {
    if (seen.has(route.leave)) continue;
    seen.add(route.leave);
    out.push({
      routeText: route.routeText,
      leave: route.leave,
      tier: route.leaveTier,
      tierJa: LEAVE_TIER_LABEL[route.leaveTier],
      tenpai: isCheckoutable(route.leave, DARTS_PER_VISIT),
      gradeLabel: routeGradeLabelJa(route.grade, false, suggestion.mode === 'setup' && out.length === 0),
    });
    if (out.length >= MAX_ALTERNATIVES) break;
  }
  return out;
}

function startOf(left: number): { start: RoundStart; suggestion: Suggestion | null } {
  if (left > MAX_SETUP_REMAINING) {
    return { start: { left, phase: 'above-range', checkoutChance: false, minDarts: null, recommended: null }, suggestion: null };
  }
  const suggestion = suggestFor(left, DARTS_PER_VISIT);
  const phase: StartPhase = left > MAX_CHECKOUT ? 'setup' : isBogey(left) ? 'bogey' : 'checkout';
  return {
    start: {
      left,
      phase,
      checkoutChance: phase === 'checkout',
      minDarts: minDartsToCheckout(left),
      recommended: recommendationOf(suggestion),
    },
    suggestion,
  };
}

type Body = Omit<RoundResultV1, 'id'>;
const cache = new Map<string, Body>();
/** 同じ記録の評価を使い回す件数の上限（超えたら古いものから捨てる）。 */
const CACHE_LIMIT = 5000;

function evaluateBody(round: RoundInputV1): Body {
  const empty = { outcome: null, alternatives: [], improvementJa: null } as const;
  if (inconsistency(round)) {
    return { status: 'not-evaluated', reason: 'INCONSISTENT', noteJa: ROUND_NOTE_JA.INCONSISTENT, start: null, ...empty };
  }
  const { start, suggestion } = startOf(round.start);
  if (suggestion === null) {
    return { status: 'not-evaluated', reason: 'OUT_OF_RANGE', noteJa: ROUND_NOTE_JA.OUT_OF_RANGE, start, ...empty };
  }
  if (!round.finished && round.scored === 0) {
    return { status: 'not-evaluated', reason: 'ZERO_SCORE', noteJa: ROUND_NOTE_JA.ZERO_SCORE, start, ...empty };
  }
  const outcome = outcomeOf(round);
  // 上がりを狙える場面（checkout）では残し方を比べない。Bogey と SETUP 帯だけ。
  const leavePhase = start.phase === 'bogey' || start.phase === 'setup';
  const improvementJa =
    leavePhase && !outcome.finished && outcome.tenpai === false && canReachTenpai(round.start, DARTS_PER_VISIT)
      ? tenpaiReachableNoteJa(round.start, round.left)
      : null;
  return {
    status: 'evaluated',
    reason: null,
    noteJa: null,
    start,
    outcome,
    alternatives: leavePhase ? alternativesOf(suggestion) : [],
    improvementJa,
  };
}

/** 1 ラウンドを評価する。同じ記録の評価は再計算しない。 */
export function evaluateRound(round: RoundInputV1): RoundResultV1 {
  const key = `${round.start}/${round.scored}/${round.left}/${round.darts}/${round.finished ? 1 : 0}`;
  let body = cache.get(key);
  if (!body) {
    body = evaluateBody(round);
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
    cache.set(key, body);
  }
  return { id: round.id, ...body };
}

export function evaluateRounds(rounds: readonly RoundInputV1[]): RoundResultV1[] {
  return rounds.map(evaluateRound);
}
