/**
 * CALLER の狙い選択（ルートの選択・継続・再計画・遮蔽による T20⇔T19 切替）。
 *
 * - 候補と評価（S/A/B/C・基準ルート）は既存の `rankCheckoutRoutes` / `suggestFor` が
 *   返したものを使う。ここで評価は書き換えない。候補から外すのは、つなぎ（上がりの最後の 1 投
 *   以外）で BULL 以外のダブルを使うものだけ（オーナー承認 2026-12-22）。
 * - 基本は S / A から選ぶ。3DA 60 未満の選手だけが、ときどき B（ごくまれに C）を選ぶ。
 * - 残りの本数でテンパイ（170 以下）を作れないうちは、全員が主軸だけを狙う。
 * - 選手本人の優先順位（好み）は評価とは別に、選択の重みとしてだけ掛ける。
 * - 選んだルートは、狙い通りに入っている限り続ける。外れた・残り点の帯が変わったときだけ
 *   選び直す（仕様書 3.2）。
 *
 * 選択確率・重みはすべて**仮説の初期値**（実測で同定していない）。
 */
import { MAX_CHECKOUT, MAX_SETUP_REMAINING, isCheckoutable } from '../../domain/checkoutRules';
import type { RouteGrade } from '../../data/rankingRules';
import { rankCheckoutRoutes } from '../ranking/checkoutRanking';
import { suggestFor } from '../recovery/suggest';
import type { RandomSource } from '../training/random';
import { aimPointOf, aimSegmentForDart, type Point } from '../simulation/boardGeometry';
import { deriveSeed } from './rng';
import type { CallerPersona, PrimaryTarget } from './persona';

export type PlanKind = 'checkout' | 'next-visit' | 'setup' | 'scoring';

/** なぜそのルートを選んだか。 */
export type ChoiceReason =
  /** S / A の先頭（理論）に従った。S / A が無い場面の第 1 候補もここ。 */
  | 'theory'
  /** 好み（得意ダブル・BULL・慣れ・的を変えない等）で S / A から選んだ。 */
  | 'preference'
  /** 3DA 60 未満の選手が B（ごくまれに C）を選んだ。 */
  | 'loose'
  /** まだテンパイを作れないので主軸を狙う。 */
  | 'scoring'
  /** 候補が無いときの主軸フォールバック。 */
  | 'fallback';

export type RangeCategory = 'scoring' | 'setup' | 'finish';

export interface RouteCandidate {
  readonly key: string;
  readonly darts: readonly string[];
  readonly grade: RouteGrade | null;
  readonly isStandard: boolean;
}

export interface CandidateSet {
  readonly kind: 'checkout' | 'next-visit' | 'setup' | 'scoring';
  readonly candidates: readonly RouteCandidate[];
}

export interface RoutePlan {
  readonly kind: PlanKind;
  readonly reason: ChoiceReason;
  readonly key: string;
  readonly darts: readonly string[];
  /** 次に投げる手順の位置（0 始まり）。 */
  readonly step: number;
  readonly grade: RouteGrade | null;
  readonly isStandard: boolean;
  /** 既存評価の並び（0 = 第 1 候補）。スコアリングでは null。 */
  readonly rank: number | null;
  /** 計画を立てたときの残り点の帯。帯が変わったら計画し直す。 */
  readonly category: RangeCategory;
}

/** 仮説の初期値（テスト・文書から参照する）。 */
export const AIM_POLICY = {
  /** 遮蔽の代理判定（先行ダーツの先端と次の狙い点の距離, mm）。3 次元衝突の再現ではない。 */
  obstructionRadiusMm: 8,
  bounceBase: 0.003,
  bounceObstructedExtra: 0.01,
  /** B / C を選ぶときのうち C にする割合、上位何件から選ぶか、順位による重みの減衰。 */
  looseCShare: 0.05,
  looseTop: 10,
  looseDecay: 3,
  preference: {
    gradeS: 1,
    gradeA: 0.5,
    preferredDouble: 3,
    primaryNumber: 1.3,
    perExtraTargetNoSwitch: 0.3,
    habitMin: 0.8,
    habitSpan: 0.45,
  },
} as const;

export function categoryOf(remaining: number): RangeCategory {
  if (remaining > MAX_SETUP_REMAINING) return 'scoring';
  if (remaining > MAX_CHECKOUT) return 'setup';
  return 'finish';
}

/** BULL（'BULL'）以外のダブル。 */
const isDouble = (id: string): boolean => /^D\d/.test(id);

const candidateCache = new Map<string, CandidateSet>();

/** テスト用：キャッシュを捨てる（キャッシュ有無で結果が変わらないことの確認に使う）。 */
export function clearCandidateCache(): void {
  candidateCache.clear();
}

/** キャッシュを使わずに候補を作る。 */
export function buildCandidates(remaining: number, dartsLeft: number, primary: PrimaryTarget): CandidateSet {
  if (remaining > MAX_SETUP_REMAINING) return { kind: 'scoring', candidates: [] };
  if (remaining <= MAX_CHECKOUT && isCheckoutable(remaining, dartsLeft)) {
    return {
      kind: 'checkout',
      candidates: rankCheckoutRoutes(remaining, dartsLeft)
        .map((route) => ({
          key: route.key,
          darts: route.darts.map((dart) => dart.id),
          grade: route.grade,
          isStandard: route.isStandard,
        }))
        .filter((c) => !c.darts.slice(0, -1).some(isDouble)),
    };
  }
  const suggestion = suggestFor(remaining, dartsLeft, { mainTarget: primary });
  const routes =
    remaining <= MAX_CHECKOUT
      ? suggestion.nextVisitProposals.map((proposal) => proposal.route)
      : suggestion.setupRoutes;
  return {
    kind: remaining <= MAX_CHECKOUT ? 'next-visit' : 'setup',
    candidates: routes
      .filter((route) => route.darts.length > 0 && route.darts.every((dart) => aimSegmentForDart(dart.id) && !isDouble(dart.id)))
      .map((route) => ({
        key: route.key,
        darts: route.darts.map((dart) => dart.id),
        grade: route.grade,
        isStandard: false,
      })),
  };
}

/**
 * 候補（純粋関数の結果のキャッシュ）。
 * 入力は残り点・残り本数・主軸だけで、ルールと評価はプロセス中に変わらないため安全。
 */
export function candidatesFor(remaining: number, dartsLeft: number, primary: PrimaryTarget): CandidateSet {
  const key = `${remaining}/${dartsLeft}/${primary}`;
  let set = candidateCache.get(key);
  if (set === undefined) {
    set = buildCandidates(remaining, dartsLeft, primary);
    candidateCache.set(key, set);
  }
  return set;
}

function hashString(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 慣れたルートの好み（ペルソナ固有・決定論的）。 */
export function habitFactor(persona: CallerPersona, key: string): number {
  const u = deriveSeed(persona.habitSeed, hashString(key)) / 4294967296;
  return AIM_POLICY.preference.habitMin + AIM_POLICY.preference.habitSpan * u;
}

function targetNumberOf(id: string): string {
  return id === 'BULL' || id === 'SB' ? 'BULL' : id.slice(1);
}

/** 好み優先で選ぶときの重み。S/A 以外は 0（呼び出し側で除外済み）。 */
export function preferenceWeight(candidate: RouteCandidate, kind: CandidateSet['kind'], persona: CallerPersona): number {
  const p = AIM_POLICY.preference;
  let weight = candidate.grade === 'S' ? p.gradeS : candidate.grade === 'A' ? p.gradeA : 0;
  if (weight === 0) return 0;
  const last = candidate.darts[candidate.darts.length - 1];
  if (kind === 'checkout' && last === persona.preferredDouble) weight *= p.preferredDouble;
  if (candidate.darts.some((id) => id === 'BULL' || id === 'SB')) weight *= persona.bullAffinity;
  if (candidate.darts.includes(persona.primary)) weight *= p.primaryNumber;
  if (persona.switchProbability === 0) {
    const targets = new Set(candidate.darts.map(targetNumberOf)).size;
    weight /= 1 + p.perExtraTargetNoSwitch * (targets - 1);
  }
  return weight * habitFactor(persona, candidate.key);
}

/** B / C を選ぶときの重み（同じ評価の中の順位で減衰。等確率にはしない）。 */
export function looseWeight(rank: number): number {
  return rank < AIM_POLICY.looseTop ? Math.exp(-rank / AIM_POLICY.looseDecay) : 0;
}

function weightedPick(weights: readonly number[], random: RandomSource): number {
  const total = weights.reduce((sum, w) => sum + w, 0);
  if (!(total > 0)) return 0;
  let u = random.next() * total;
  for (let i = 0; i < weights.length; i += 1) {
    if (weights[i] <= 0) continue;
    u -= weights[i];
    if (u < 0) return i;
  }
  for (let i = weights.length - 1; i >= 0; i -= 1) if (weights[i] > 0) return i;
  return 0;
}

function primaryPlan(
  reason: 'scoring' | 'fallback',
  primary: PrimaryTarget,
  dartsLeft: number,
  category: RangeCategory,
): RoutePlan {
  const darts = Array.from({ length: dartsLeft }, () => primary);
  return { kind: 'scoring', reason, key: darts.join('-'), darts, step: 0, grade: null, isStandard: false, rank: null, category };
}

function planFrom(
  set: CandidateSet,
  index: number,
  reason: ChoiceReason,
  category: RangeCategory,
): RoutePlan {
  const c = set.candidates[index];
  return {
    kind: set.kind,
    reason,
    key: c.key,
    darts: c.darts,
    step: 0,
    grade: c.grade,
    isStandard: c.isStandard,
    rank: index,
    category,
  };
}

/**
 * ルートを選ぶ。乱数は「狙い」ストリームだけから引く。
 *
 * 1. 残りの本数でテンパイ（170 以下）を作れないなら、主軸を狙う（乱数は引かない）。
 * 2. u < looseRate（3DA 60 未満だけ 0 より大きい）なら B、そのうち looseCShare は C を、順位の重みで選ぶ。
 * 3. それ以外は S / A から。理論準拠（次の乱数 < theoryAdherence）なら先頭、そうでなければ好みの重み。
 *    S / A が無い場面は第 1 候補。
 */
export function chooseRoute(
  remaining: number,
  dartsLeft: number,
  persona: CallerPersona,
  random: RandomSource,
): RoutePlan {
  const category = categoryOf(remaining);
  if (remaining - 60 * dartsLeft > MAX_CHECKOUT) return primaryPlan('scoring', persona.primary, dartsLeft, category);
  const set = candidatesFor(remaining, dartsLeft, persona.primary);
  if (set.candidates.length === 0) return primaryPlan('fallback', persona.primary, dartsLeft, category);
  const indexesOf = (...grades: RouteGrade[]) =>
    set.candidates.flatMap((c, i) => (c.grade !== null && grades.includes(c.grade) ? [i] : []));
  const u = random.next();
  if (u < persona.looseRate) {
    const indexes = indexesOf(u < persona.looseRate * AIM_POLICY.looseCShare ? 'C' : 'B');
    if (indexes.length > 0) {
      const index = indexes[weightedPick(indexes.map((_, n) => looseWeight(n)), random)];
      return planFrom(set, index, 'loose', category);
    }
  }
  const good = indexesOf('S', 'A');
  if (good.length === 0) return planFrom(set, 0, 'theory', category);
  if (random.next() < persona.theoryAdherence) return planFrom(set, good[0], 'theory', category);
  const weights = set.candidates.map((c) => preferenceWeight(c, set.kind, persona));
  return planFrom(set, weightedPick(weights, random), 'preference', category);
}

/**
 * 1 投を投げたあと、計画を続けるか（続けるなら次の計画、選び直すなら null）。
 *
 * - ルート（上がり / NEXT VISIT / SETUP）は、狙った区画にそのまま入ったときだけ続ける。
 *   入っていれば残りの手順は計画どおり成立するので、残り点の帯が変わっても続ける
 *   （仕様 3.2「ミス・不成立・正当な戦術変更のときだけ再選択」、承認 A-32「SETUP の計画は 170 以下へ入っても続く」）。
 * - 主軸狙いは、帯が同じなら命中先を問わず続け、帯が変わったら選び直す
 *   （SETUP / 上がりの局面へ入ったら戦術を立て直すのが正当な変更）。
 */
export function continuePlan(plan: RoutePlan, landedId: string, remainingAfter: number): RoutePlan | null {
  const nextStep = plan.step + 1;
  if (nextStep >= plan.darts.length) return null;
  if (plan.kind === 'scoring') {
    return categoryOf(remainingAfter) === plan.category ? { ...plan, step: nextStep } : null;
  }
  if (landedId !== plan.darts[plan.step]) return null;
  return { ...plan, step: nextStep };
}

/** 遮蔽の代理判定に使う、ビジット内で既に刺さっているダーツの先端（実寸 mm）。 */
export function isObstructed(aimId: string, occupied: readonly Point[]): boolean {
  const segment = aimSegmentForDart(aimId);
  if (segment === undefined) return false;
  const p = aimPointOf(segment);
  const r = AIM_POLICY.obstructionRadiusMm;
  return occupied.some((q) => Math.hypot(q.x - p.x, q.y - p.y) <= r);
}

export interface AimDecision {
  /** 実際に狙う区画（切替後）。 */
  readonly aim: string;
  /** 計画上の区画。 */
  readonly planned: string;
  /** 計画上の狙いが遮蔽されていたか。 */
  readonly obstructed: boolean;
  /** T20⇔T19 を切り替えたか。 */
  readonly switched: boolean;
  /** 最終的な狙いが遮蔽されているか（バウンス追加確率の判定に使う）。 */
  readonly blockedAtAim: boolean;
}

/**
 * 計画の次の区画を狙う。主軸狙いで T20 / T19 が遮蔽されていれば、
 * 打ち分けるペルソナだけが確率的に反対側へ切り替える。アレンジ / 上がりの計画は上書きしない。
 */
export function decideAim(
  plan: RoutePlan,
  occupied: readonly Point[],
  persona: CallerPersona,
  random: RandomSource,
): AimDecision {
  const planned = plan.darts[plan.step];
  const obstructed = isObstructed(planned, occupied);
  const switchable =
    plan.kind === 'scoring' && (planned === 'T20' || planned === 'T19');
  if (obstructed && switchable && persona.switchProbability > 0) {
    if (random.next() < persona.switchProbability) {
      const alternative = planned === 'T20' ? 'T19' : 'T20';
      if (!isObstructed(alternative, occupied)) {
        return { aim: alternative, planned, obstructed, switched: true, blockedAtAim: false };
      }
    }
  }
  return { aim: planned, planned, obstructed, switched: false, blockedAtAim: obstructed };
}

/** バウンスアウトの確率（基礎 0.3%、狙いが遮蔽されていれば独立に +1.0 ポイント）。 */
export function bounceProbability(blockedAtAim: boolean): number {
  const extra = blockedAtAim ? AIM_POLICY.bounceObstructedExtra : 0;
  return 1 - (1 - AIM_POLICY.bounceBase) * (1 - extra);
}
