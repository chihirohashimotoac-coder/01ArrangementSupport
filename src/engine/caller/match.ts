/**
 * CALLER の試合（501 / ストレートイン / ダブルアウト / セパレートブル / 最大 3 投）。
 *
 * - ビジットは「残り点・残り本数・先行着弾・固定ペルソナ → 狙い → 実寸散布 → 着弾判定 → 次投」を
 *   1 投ずつ順に計算する。得点を先に抽選して内訳を選ぶ方式は使わない。
 * - BUST（負数・残り 1・ダブル以外で 0）はその投で終わり、ビジット開始時の残りへ戻す。
 *   合法な上がり（ダブル / DB）はその投で終わる。未投のダーツは作らない。
 * - 単独は 1 Leg、2 人は Bo1/3/5/7/9。最初の Leg の先攻は公平な抽選、以後は交代。
 *   相手が先に上がった Leg の敗者は、その時点の残りと投数のまま打ち切る（架空の完走を足さない）。
 * - 訪問数・投数の上限や自動の勝者決定は持たない（長い Leg も続く）。
 * - 状態はすべて JSON にできるプレーンなデータ。乱数は用途別のストリームの状態（uint32）で保存する。
 *
 * 真の試合状態だけを持つ。画面に出す「確認済みのスコア」とは別に管理する（contract.ts）。
 */
import { applyDart } from '../../domain/checkoutRules';
import { MISS_DART, findDart, type Dart } from '../../domain/dart';
import { TRANSITION_DARTS } from '../simulation/accuracy';
import { aimSegmentForDart, type Landing, type Point } from '../simulation/boardGeometry';
import { throwWithSigma } from '../simulation/throwSimulator';
import { CALLER_CALIBRATION } from '../../data/callerCalibration.generated';
import {
  sigmaForAbility,
  validateAbility,
  type AbilityError,
  type CallerAbility,
  type CallerMode,
  type CallerSigma,
} from './ability';
import {
  bounceProbability,
  chooseRoute,
  continuePlan,
  decideAim,
  type RoutePlan,
} from './aimPolicy';
import { drawPersona, isValidPersona, type CallerPersona } from './persona';
import { deriveSeed, gaussian, isUint32, streamFrom, type StreamRandom } from './rng';

export const CALLER_MATCH_SCHEMA_VERSION = 1;
export const START_SCORE = 501;
export const BEST_OF_OPTIONS = [1, 3, 5, 7, 9] as const;
export type BestOf = (typeof BEST_OF_OPTIONS)[number];

/** Leg ごとの好不調（σ の共通倍率）。平均 1・変動係数 0.10 の対数正規という仮説。 */
export const LEG_FORM_CV = 0.1;

/** 物理区画（内外シングルを区別する 82 区画）と盤外。 */
export type PhysicalRegion = string;

export type DartResult = 'board' | 'out' | 'bounce';

export interface CallerDart {
  /** ビジット内の何投目か（1〜3）。 */
  readonly index: number;
  /** この Leg での通し投数（物理投数, 1 始まり）。 */
  readonly legDart: number;
  readonly planKind: RoutePlan['kind'];
  readonly planReason: RoutePlan['reason'];
  readonly planKey: string;
  readonly planStep: number;
  readonly planGrade: RoutePlan['grade'];
  readonly planRank: number | null;
  /** 計画上の狙い。 */
  readonly planned: string;
  /** 実際に狙った区画（遮蔽で切り替えた場合は切替後）。 */
  readonly aim: string;
  readonly obstructed: boolean;
  readonly switched: boolean;
  readonly blockedAtAim: boolean;
  readonly result: DartResult;
  /** 得点としての区画（S20 / T20 / D20 / SB / BULL / MISS）。バウンスは MISS（0 点）。 */
  readonly dartId: string;
  /** 物理区画（SI20 / SO20 / T20 / D20 / SB / DB / OUT）。バウンスは null。 */
  readonly region: PhysicalRegion | null;
  /** 先端の実寸座標（mm）。バウンスは刺さっていないので null。 */
  readonly point: Point | null;
  readonly score: number;
  readonly remainingBefore: number;
  readonly outcome: 'continue' | 'checkout' | 'bust';
  readonly sigma: number;
}

export type VisitResult = 'normal' | 'bust' | 'checkout';

export interface CallerVisit {
  readonly player: number;
  readonly leg: number;
  /** その Leg でのその選手の何ビジット目か（1 始まり）。 */
  readonly visitNumber: number;
  readonly start: number;
  readonly darts: readonly CallerDart[];
  readonly result: VisitResult;
  /** 獲得点（BUST は 0）。 */
  readonly scored: number;
  readonly remainingAfter: number;
  /** 実際に投げた本数（1〜3）。 */
  readonly actualDarts: number;
  /** 統計上の投数（上がったビジットは実本数、それ以外は 3）。 */
  readonly recordedDarts: number;
}

export interface PlayerRng {
  readonly aim: number;
  readonly throw: number;
  readonly bounce: number;
  readonly leg: number;
}

export interface CallerPlayerState {
  readonly ability: CallerAbility;
  readonly persona: CallerPersona;
  readonly baseSigma: CallerSigma;
  /** 現在の Leg の好不調倍率。 */
  readonly legFactor: number;
  readonly rng: PlayerRng;
  readonly remaining: number;
  /** 現在の Leg での物理投数。 */
  readonly legDarts: number;
  /** 現在の Leg でのビジット数。 */
  readonly legVisits: number;
}

export interface VisitInProgress {
  readonly player: number;
  readonly start: number;
  readonly remaining: number;
  readonly darts: readonly CallerDart[];
  readonly plan: RoutePlan | null;
  readonly finished: VisitResult | null;
}

export type MatchStatus = 'in-leg' | 'leg-complete' | 'match-complete';

export interface CallerMatchState {
  readonly schemaVersion: typeof CALLER_MATCH_SCHEMA_VERSION;
  readonly modelVersion: string;
  readonly seed: number;
  readonly mode: CallerMode;
  readonly bestOf: BestOf;
  readonly players: readonly CallerPlayerState[];
  readonly leg: number;
  readonly legStarter: number;
  readonly firstStarter: number;
  readonly turn: number;
  readonly legWins: readonly number[];
  readonly legWinner: number | null;
  readonly matchWinner: number | null;
  readonly status: MatchStatus;
  readonly current: VisitInProgress | null;
}

export interface CallerPlayerConfig {
  readonly ability: CallerAbility;
  /** 校正ハーネス専用。製品は省略し、校正表から求める。 */
  readonly baseSigma?: CallerSigma;
}

export interface CallerMatchConfig {
  readonly players: readonly CallerPlayerConfig[];
  readonly bestOf: BestOf;
}

export type CallerConfigErrorCode = AbilityError | 'PLAYERS' | 'BEST_OF' | 'SEED';

export class CallerConfigError extends Error {
  readonly code: CallerConfigErrorCode;
  constructor(code: CallerConfigErrorCode) {
    super(`CALLER の設定が不正です: ${code}`);
    this.code = code;
  }
}

const TAG = { persona: 1, aim: 2, throw: 3, bounce: 4, leg: 5, match: 99 } as const;

function playerTag(player: number, tag: number): number {
  return player * 1000 + tag;
}

/** 平均 1・変動係数 cv の対数正規。 */
export function drawLegFactor(random: StreamRandom, cv: number = LEG_FORM_CV): number {
  if (cv <= 0) return 1;
  const s = Math.sqrt(Math.log1p(cv * cv));
  return Math.exp(s * gaussian(random) - (s * s) / 2);
}

/** 試合を作る。設定が不正なら例外（丸め・クランプはしない）。 */
export function createMatch(config: CallerMatchConfig, seed: number): CallerMatchState {
  if (!isUint32(seed)) throw new CallerConfigError('SEED');
  if (config.players.length !== 1 && config.players.length !== 2) throw new CallerConfigError('PLAYERS');
  if (!(BEST_OF_OPTIONS as readonly number[]).includes(config.bestOf)) throw new CallerConfigError('BEST_OF');
  if (config.players.length === 1 && config.bestOf !== 1) throw new CallerConfigError('BEST_OF');
  const mode: CallerMode = config.players.length === 1 ? 'solo' : 'dual';
  const players = config.players.map((p, j): CallerPlayerState => {
    if (p.baseSigma === undefined) {
      const error = validateAbility(p.ability);
      if (error !== null) throw new CallerConfigError(error);
    }
    const legSeed = deriveSeed(seed, playerTag(j, TAG.leg));
    const legRandom = streamFrom(legSeed);
    const legFactor = drawLegFactor(legRandom);
    return {
      ability: { ...p.ability },
      persona: drawPersona(p.ability.first9, deriveSeed(seed, playerTag(j, TAG.persona))),
      baseSigma: p.baseSigma ?? sigmaForAbility(p.ability, mode),
      legFactor,
      rng: {
        aim: deriveSeed(seed, playerTag(j, TAG.aim)),
        throw: deriveSeed(seed, playerTag(j, TAG.throw)),
        bounce: deriveSeed(seed, playerTag(j, TAG.bounce)),
        leg: legRandom.state,
      },
      remaining: START_SCORE,
      legDarts: 0,
      legVisits: 0,
    };
  });
  const starter = mode === 'solo' ? 0 : streamFrom(deriveSeed(seed, TAG.match)).next() < 0.5 ? 0 : 1;
  return {
    schemaVersion: CALLER_MATCH_SCHEMA_VERSION,
    modelVersion: CALLER_CALIBRATION.modelVersion,
    seed,
    mode,
    bestOf: config.bestOf,
    players,
    leg: 1,
    legStarter: starter,
    firstStarter: starter,
    turn: starter,
    legWins: players.map(() => 0),
    legWinner: null,
    matchWinner: null,
    status: 'in-leg',
    current: null,
  };
}

export function legsToWin(bestOf: BestOf): number {
  return Math.floor(bestOf / 2) + 1;
}

/** σ（その投）。1〜9 投目は序盤 σ、10〜15 投目で後半 σ へ線形に移る（既存 SIMULATION と同じ遷移）。 */
export function sigmaForLegDart(player: CallerPlayerState, legDart: number): number {
  const first = player.baseSigma.firstSigma * player.legFactor;
  const late = player.baseSigma.lateSigma * player.legFactor;
  if (legDart <= 9) return first;
  const step = Math.min(legDart - 9, TRANSITION_DARTS);
  const weight = 1 - step / TRANSITION_DARTS;
  return first * weight + late * (1 - weight);
}

/** 着弾 → 物理区画名。 */
export function regionOf(landing: Landing): PhysicalRegion {
  switch (landing.ring) {
    case 'inner-bull':
      return 'DB';
    case 'outer-bull':
      return 'SB';
    case 'miss':
      return 'OUT';
    case 'inner-single':
      return `SI${landing.baseNumber}`;
    case 'outer-single':
      return `SO${landing.baseNumber}`;
    case 'triple':
      return `T${landing.baseNumber}`;
    case 'double':
      return `D${landing.baseNumber}`;
  }
}

export interface ThrowInput {
  readonly landing: Landing | null;
  readonly bounce: boolean;
}

/**
 * 1 投を適用する（ルール判定）。乱数を使わない純粋関数で、強制入力のテストにも使う。
 * バウンスは着弾なし・0 点・1 投消費。MISS（盤外）とは結果の種類で区別する。
 */
export function applyThrow(
  visit: VisitInProgress,
  meta: Omit<CallerDart, 'result' | 'dartId' | 'region' | 'point' | 'score' | 'remainingBefore' | 'outcome' | 'index'>,
  input: ThrowInput,
): VisitInProgress {
  if (visit.finished !== null || visit.darts.length >= 3) throw new Error('このビジットは終わっています。');
  const bounced = input.bounce || input.landing === null;
  const dart: Dart = bounced ? MISS_DART : input.landing!.dart;
  const applied = applyDart(visit.remaining, dart);
  const record: CallerDart = {
    ...meta,
    index: visit.darts.length + 1,
    result: bounced ? 'bounce' : input.landing!.outBoard ? 'out' : 'board',
    dartId: dart.id,
    region: bounced ? null : regionOf(input.landing!),
    point: bounced ? null : input.landing!.point,
    score: dart.score,
    remainingBefore: visit.remaining,
    outcome: applied.outcome,
  };
  const darts = [...visit.darts, record];
  if (applied.outcome === 'bust') return { ...visit, darts, remaining: visit.start, finished: 'bust' };
  if (applied.outcome === 'checkout') return { ...visit, darts, remaining: 0, finished: 'checkout' };
  return { ...visit, darts, remaining: applied.remainingAfter, finished: darts.length === 3 ? 'normal' : null };
}

function requireTurn(state: CallerMatchState): void {
  if (state.status !== 'in-leg') throw new Error('Leg が進行中ではありません。');
}

/** ビジットを始める（まだ 1 投も投げない）。 */
export function startVisit(state: CallerMatchState): CallerMatchState {
  requireTurn(state);
  if (state.current !== null) throw new Error('ビジットの途中です。');
  const player = state.players[state.turn];
  return {
    ...state,
    current: { player: state.turn, start: player.remaining, remaining: player.remaining, darts: [], plan: null, finished: null },
  };
}

/** 現在のビジットで 1 投を投げる。 */
export function throwNextDart(state: CallerMatchState): CallerMatchState {
  requireTurn(state);
  const visit = state.current;
  if (visit === null || visit.finished !== null) throw new Error('投げられるビジットがありません。');
  const player = state.players[visit.player];
  const aimRandom = streamFrom(player.rng.aim);
  const throwRandom = streamFrom(player.rng.throw);
  const bounceRandom = streamFrom(player.rng.bounce);
  const dartsLeft = 3 - visit.darts.length;
  const plan = visit.plan ?? chooseRoute(visit.remaining, dartsLeft, player.persona, aimRandom);
  const occupied = visit.darts.flatMap((d) => (d.point !== null && d.result === 'board' ? [d.point] : []));
  const decision = decideAim(plan, occupied, player.persona, aimRandom);
  const segment = aimSegmentForDart(decision.aim);
  if (segment === undefined) throw new Error(`狙えない区画です: ${decision.aim}`);
  const legDart = player.legDarts + 1;
  const sigma = sigmaForLegDart(player, legDart);
  const thrown = throwWithSigma(segment, sigma, 'even', 'medium', throwRandom);
  const bounce = bounceRandom.next() < bounceProbability(decision.blockedAtAim);
  const next = applyThrow(
    visit,
    {
      legDart,
      planKind: plan.kind,
      planReason: plan.reason,
      planKey: plan.key,
      planStep: plan.step,
      planGrade: plan.grade,
      planRank: plan.rank,
      planned: decision.planned,
      aim: decision.aim,
      obstructed: decision.obstructed,
      switched: decision.switched,
      blockedAtAim: decision.blockedAtAim,
      sigma,
    },
    { landing: thrown.landing, bounce },
  );
  const last = next.darts[next.darts.length - 1];
  const nextPlan = next.finished === null ? continuePlan(plan, last.dartId, next.remaining) : null;
  const players = state.players.map((p, j) =>
    j === visit.player
      ? { ...p, legDarts: legDart, rng: { ...p.rng, aim: aimRandom.state, throw: throwRandom.state, bounce: bounceRandom.state } }
      : p,
  );
  return { ...state, players, current: { ...next, plan: nextPlan } };
}

/** ビジットを確定し、記録と次の状態を返す。上がったら Leg / 試合の終了を判定する。 */
export function finishVisit(state: CallerMatchState): { state: CallerMatchState; visit: CallerVisit } {
  const v = state.current;
  if (v === null || v.finished === null) throw new Error('確定できるビジットがありません。');
  const player = state.players[v.player];
  const scored = v.start - v.remaining;
  const actualDarts = v.darts.length;
  const visit: CallerVisit = {
    player: v.player,
    leg: state.leg,
    visitNumber: player.legVisits + 1,
    start: v.start,
    darts: v.darts,
    result: v.finished,
    scored,
    remainingAfter: v.remaining,
    actualDarts,
    recordedDarts: v.finished === 'checkout' ? actualDarts : 3,
  };
  const players = state.players.map((p, j) =>
    j === v.player ? { ...p, remaining: v.remaining, legVisits: p.legVisits + 1 } : p,
  );
  if (v.finished !== 'checkout') {
    const turn = state.mode === 'solo' ? 0 : 1 - v.player;
    return { state: { ...state, players, current: null, turn }, visit };
  }
  const legWins = state.legWins.map((w, j) => (j === v.player ? w + 1 : w));
  const won = legWins[v.player] >= legsToWin(state.bestOf);
  return {
    state: {
      ...state,
      players,
      current: null,
      legWins,
      legWinner: v.player,
      matchWinner: won ? v.player : null,
      status: won ? 'match-complete' : 'leg-complete',
    },
    visit,
  };
}

/** ビジットを最後まで計算する（1〜3 投）。 */
export function playVisit(state: CallerMatchState): { state: CallerMatchState; visit: CallerVisit } {
  let s = startVisit(state);
  while (s.current!.finished === null) s = throwNextDart(s);
  return finishVisit(s);
}

/** 次の Leg を始める。両者 501、先攻は交代、好不調倍率は選手別に新しく抽選。ペルソナは不変。 */
export function startNextLeg(state: CallerMatchState): CallerMatchState {
  if (state.status !== 'leg-complete') throw new Error('次の Leg を始められる状態ではありません。');
  const legStarter = state.mode === 'solo' ? 0 : 1 - state.legStarter;
  const players = state.players.map((p) => {
    const legRandom = streamFrom(p.rng.leg);
    const legFactor = drawLegFactor(legRandom);
    return { ...p, legFactor, rng: { ...p.rng, leg: legRandom.state }, remaining: START_SCORE, legDarts: 0, legVisits: 0 };
  });
  return {
    ...state,
    players,
    leg: state.leg + 1,
    legStarter,
    turn: legStarter,
    legWinner: null,
    status: 'in-leg',
    current: null,
  };
}

// ---------------------------------------------------------------------------
// 直列化・検証
// ---------------------------------------------------------------------------

export function serializeMatch(state: CallerMatchState): string {
  return JSON.stringify(state);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isPos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/**
 * 途中のビジットを保存された投から再計算して照合する（壊れていれば続きを投げる前に CORRUPT として止める）。
 * 投ごとの開始残点・得点・判定・終了状態・残点が、ルール（applyDart）と一致しなければ拒否する。
 */
function isVisitInProgress(v: unknown, playerCount: number): boolean {
  if (!isObj(v)) return false;
  if (!isInt(v.player, 0, playerCount - 1) || !isInt(v.start, 2, START_SCORE) || v.start === 1) return false;
  if (!Array.isArray(v.darts) || v.darts.length > 3) return false;
  if (!(v.plan === null || (isObj(v.plan) && Array.isArray(v.plan.darts) && isInt(v.plan.step, 0, 2)))) return false;
  let remaining = v.start;
  let finished: VisitResult | null = null;
  for (const [i, d] of v.darts.entries()) {
    if (!isObj(d) || finished !== null || d.index !== i + 1 || d.remainingBefore !== remaining) return false;
    const dart = typeof d.dartId === 'string' ? findDart(d.dartId) : undefined;
    if (dart === undefined || d.score !== dart.score) return false;
    if (d.result === 'bounce' ? dart.id !== MISS_DART.id || d.point !== null : d.result !== 'board' && d.result !== 'out') return false;
    const applied = applyDart(remaining, dart);
    if (d.outcome !== applied.outcome) return false;
    if (applied.outcome === 'bust') {
      remaining = v.start;
      finished = 'bust';
    } else {
      remaining = applied.remainingAfter;
      if (applied.outcome === 'checkout') finished = 'checkout';
      else if (i === 2) finished = 'normal';
    }
  }
  return v.remaining === remaining && v.finished === finished;
}

/** 試合全体の整合（手番・勝ち数・勝者・状態）。 */
function isConsistentMatch(s: CallerMatchState): boolean {
  const need = legsToWin(s.bestOf);
  const won = s.legWins.reduce((a, b) => a + b, 0);
  if (won !== s.leg - (s.status === 'in-leg' ? 1 : 0)) return false;
  if (s.mode === 'solo' && (s.turn !== 0 || s.legStarter !== 0 || s.firstStarter !== 0)) return false;
  if (s.status === 'in-leg') {
    if (s.legWinner !== null || s.matchWinner !== null || s.legWins.some((w) => w >= need)) return false;
    if (s.players.some((p) => p.remaining === 0)) return false;
    if (s.current !== null && (s.current.player !== s.turn || s.current.start !== s.players[s.turn].remaining)) return false;
    return true;
  }
  if (s.current !== null || s.legWinner === null || s.players[s.legWinner].remaining !== 0) return false;
  if (s.status === 'leg-complete') return s.matchWinner === null && s.legWins.every((w) => w < need);
  return s.matchWinner === s.legWinner && s.legWins[s.matchWinner] === need;
}

export type RestoreError ='NOT_OBJECT' | 'UNKNOWN_SCHEMA' | 'MODEL_MISMATCH' | 'CORRUPT';

/**
 * 保存データから試合を復元する。形が合わない・知らない版・モデル版の違いは**エラーとして返す**。
 * 勝手に作り直したり、乱数を引き直したりしない。
 */
export function restoreMatch(raw: unknown): { ok: true; state: CallerMatchState } | { ok: false; error: RestoreError } {
  if (!isObj(raw)) return { ok: false, error: 'NOT_OBJECT' };
  if (raw.schemaVersion !== CALLER_MATCH_SCHEMA_VERSION) return { ok: false, error: 'UNKNOWN_SCHEMA' };
  if (raw.modelVersion !== CALLER_CALIBRATION.modelVersion) return { ok: false, error: 'MODEL_MISMATCH' };
  const n = raw.mode === 'solo' ? 1 : 2;
  const ok =
    isUint32(raw.seed) &&
    (raw.mode === 'solo' || raw.mode === 'dual') &&
    (BEST_OF_OPTIONS as readonly unknown[]).includes(raw.bestOf) &&
    Array.isArray(raw.players) &&
    raw.players.length === n &&
    raw.players.every(
      (p) =>
        isObj(p) &&
        isObj(p.ability) &&
        typeof p.ability.first9 === 'number' &&
        typeof p.ability.average === 'number' &&
        isValidPersona(p.persona) &&
        isObj(p.baseSigma) &&
        isPos(p.baseSigma.firstSigma) &&
        isPos(p.baseSigma.lateSigma) &&
        isPos(p.legFactor) &&
        isObj(p.rng) &&
        isUint32(p.rng.aim) &&
        isUint32(p.rng.throw) &&
        isUint32(p.rng.bounce) &&
        isUint32(p.rng.leg) &&
        isInt(p.remaining, 0, START_SCORE) &&
        p.remaining !== 1 &&
        isInt(p.legDarts, 0, Number.MAX_SAFE_INTEGER) &&
        isInt(p.legVisits, 0, Number.MAX_SAFE_INTEGER),
    ) &&
    isInt(raw.leg, 1, 9) &&
    isInt(raw.legStarter, 0, n - 1) &&
    isInt(raw.firstStarter, 0, n - 1) &&
    isInt(raw.turn, 0, n - 1) &&
    Array.isArray(raw.legWins) &&
    raw.legWins.length === n &&
    raw.legWins.every((w) => isInt(w, 0, 5)) &&
    [raw.legWinner, raw.matchWinner].every((w) => w === null || isInt(w, 0, n - 1)) &&
    ['in-leg', 'leg-complete', 'match-complete'].includes(raw.status as string) &&
    (raw.current === null || isVisitInProgress(raw.current, n));
  if (!ok) return { ok: false, error: 'CORRUPT' };
  const state = structuredClone(raw) as unknown as CallerMatchState;
  if (!isConsistentMatch(state)) return { ok: false, error: 'CORRUPT' };
  return { ok: true, state };
}

/** 2 つの状態が同じか（テスト・競合検出用）。 */
export function sameMatch(a: CallerMatchState, b: CallerMatchState): boolean {
  return serializeMatch(a) === serializeMatch(b);
}
