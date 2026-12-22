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
import { MISS_DART, type Dart } from '../../domain/dart';
import { TRANSITION_DARTS } from '../simulation/accuracy';
import { aimSegmentForDart, type Landing, type Point } from '../simulation/boardGeometry';
import { throwWithSigma } from '../simulation/throwSimulator';
import { CALLER_CALIBRATION } from '../../data/callerCalibration.generated';
import { CALLER_CALIBRATION_GATE } from '../../data/callerCalibrationGate.generated';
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
import { drawPersona, type CallerPersona } from './persona';
import { deriveSeed, gaussian, isUint32, streamFrom, type StreamRandom } from './rng';

export const CALLER_MATCH_SCHEMA_VERSION = 1;
export const START_SCORE = 501;
export const BEST_OF_OPTIONS = [1, 3, 5, 7, 9] as const;
export type BestOf = (typeof BEST_OF_OPTIONS)[number];

/**
 * 保存した試合が持つモデル ID。係数表の版と、独立評価したエンジン本体・係数表のハッシュ（ゲートの modelHash）、
 * 投擲に使う既存モジュール（ルール・評価・散布など）のハッシュ（dependencyHash）。
 * エンジン・表を変えると評価のやり直しが必要になり（calibrationReport.test.ts）、ハッシュが変わるので、
 * 古いモデルで始めた試合は MODEL_MISMATCH として保留する（新しいモデルで続きを作り直さない）。
 */
export const CALLER_MODEL_ID = `${CALLER_CALIBRATION.modelVersion}#${CALLER_CALIBRATION_GATE.modelHash ?? 'unverified'}#${CALLER_CALIBRATION_GATE.dependencyHash ?? 'unverified'}`;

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
      // 保存する実力は数値 2 つだけ（プリセットの id・名称などは試合状態に入れない。復元の照合と一致させる）。
      ability: { first9: p.ability.first9, average: p.ability.average },
      persona: drawPersona(p.ability.average, deriveSeed(seed, playerTag(j, TAG.persona))),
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
    modelVersion: CALLER_MODEL_ID,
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

/**
 * 作り直した値（expected）と保存値（saved）が同じか。型・値・キーを保って比べる（JSON 文字列化は Infinity と null を
 * 区別しないので使わない）。数値は === で比べる（JSON は -0 を 0 にするので区別しない。NaN は一致しないので拒否される）。
 * キー: 保存値のキーはすべて作り直した値にもなければならない（値が undefined の余分なキーも拒否）。作り直した値の
 * 値が undefined のキーだけは、JSON 保存で消えるので保存値に無くてよい（構造化複製では残る）。
 */
function sameValue(expected: unknown, saved: unknown): boolean {
  if (typeof expected !== typeof saved) return false;
  if (typeof expected !== 'object' || expected === null || saved === null) return expected === saved;
  if (Array.isArray(expected) !== Array.isArray(saved)) return false;
  // JSON・構造化複製の結果は素の配列・オブジェクトで、自身のプロパティは列挙可能なデータだけ（length を除く）。
  // Date や Map（キーが無く {} に見える）、列挙不可やアクセサ・シンボルのプロパティ（Object.keys に出ない）は拒否する
  if (Object.getPrototypeOf(saved) !== (Array.isArray(saved) ? Array.prototype : Object.prototype)) return false;
  if (Object.getOwnPropertySymbols(saved).length > 0) return false;
  const descriptors = Object.entries(Object.getOwnPropertyDescriptors(saved)).filter(([k]) => !(Array.isArray(saved) && k === 'length'));
  if (descriptors.some(([, d]) => !d.enumerable || !('value' in d))) return false;
  if (Array.isArray(expected)) {
    const other = saved as unknown[];
    // 空き要素（delete arr[i]）や添字以外のキー（arr.extra = 1）は every が飛ばすので、キーが 0..n-1 ちょうどかも照合する
    const dense = (arr: unknown[]) => {
      const keys = Object.keys(arr);
      return keys.length === arr.length && keys.every((k, i) => k === String(i));
    };
    return expected.length === other.length && dense(expected) && dense(other) && expected.every((v, i) => sameValue(v, other[i]));
  }
  const x = expected as Record<string, unknown>;
  const y = saved as Record<string, unknown>;
  const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
  return (
    Object.keys(y).every((k) => has(x, k) && sameValue(x[k], y[k])) &&
    Object.keys(x).every((k) => x[k] === undefined || has(y, k))
  );
}

interface Progress {
  readonly leg: number;
  readonly status: string;
  readonly players: ReadonlyArray<{ readonly legVisits: number }>;
  readonly current: { readonly darts: readonly unknown[] } | null;
}

/** 試合の進み具合（Leg・その Leg のビジット数・途中ビジットの投数・Leg の終了）。手順に沿って単調に増える。 */
function progressOf(s: Progress): number[] {
  return [
    s.leg,
    s.players.reduce((sum, p) => sum + p.legVisits, 0),
    s.current === null ? -1 : s.current.darts.length,
    s.status === 'in-leg' ? 0 : 1,
  ];
}

function compareProgress(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** 製品の手順どおりに 1 段進める（ビジット開始 → 1 投ずつ → 確定 → 次の Leg）。 */
function advance(s: CallerMatchState): CallerMatchState {
  if (s.status === 'leg-complete') return startNextLeg(s);
  if (s.current === null) return startVisit(s);
  if (s.current.finished === null) return throwNextDart(s);
  return finishVisit(s).state;
}

export type RestoreError = 'NOT_OBJECT' | 'UNKNOWN_SCHEMA' | 'MODEL_MISMATCH' | 'CORRUPT';

/**
 * 保存データから試合を復元する。知らない版・モデルの違いはエラーとして返し、作り直さない。
 *
 * 試合は（実力・Bo・seed）から決定的に決まるので、同じ設定で試合を作り直し、保存された進み具合まで
 * 製品と同じ手順で進めて、**全項目（計画・着弾座標・区画・乱数状態・手番・勝ち数など）が保存データと一致する
 * ときだけ**受け入れる。1 か所でも違えば CORRUPT（続きを投げる前に止める。丸めたり直したりしない）。
 * 製品の試合だけが対象（校正ハーネスの σ 直接指定の試合は復元しない）。
 */
export function restoreMatch(raw: unknown): { ok: true; state: CallerMatchState } | { ok: false; error: RestoreError } {
  // 例外（壊れた値・Proxy の罠など）は外へ出さず CORRUPT にする。呼び出し側は戻り値だけを見ればよい
  try {
    if (!isObj(raw)) return { ok: false, error: 'NOT_OBJECT' };
    if (!isPlainData(raw)) return { ok: false, error: 'CORRUPT' };
    // 記述子を調べた後に複製し、以後は複製だけを読む（記述子と読み取りの値が食い違う Proxy は複製できず CORRUPT）
    return restoreChecked(structuredClone(raw));
  } catch {
    return { ok: false, error: 'CORRUPT' };
  }
}

/** 調べる節点数の上限（共有参照を組み合わせた入力で走査が爆発しないように）。正規の状態は 13 節点（Bo9 の 482 ビジット後も同じ）。 */
const PLAIN_DATA_NODE_LIMIT = 100_000;

/**
 * 保存値が JSON・構造化複製で作れる素のデータだけか。値を読む前に、プロパティ記述子だけで調べる（getter を呼ばない）。
 * 素の配列・オブジェクト（プロトタイプが Array / Object）、自身のプロパティは列挙可能なデータ（配列の length を除く）、
 * シンボルのキーなし、循環参照なし、値は文字列・数値・真偽値・null・undefined。
 */
function isPlainData(root: object): boolean {
  let budget = PLAIN_DATA_NODE_LIMIT;
  const ancestors = new Set<object>();
  const visit = (v: unknown): boolean => {
    if (v === null || v === undefined || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return true;
    if (typeof v !== 'object') return false;
    if ((budget -= 1) < 0 || ancestors.has(v)) return false;
    const isArray = Array.isArray(v);
    if (Object.getPrototypeOf(v) !== (isArray ? Array.prototype : Object.prototype)) return false;
    if (Object.getOwnPropertySymbols(v).length > 0) return false;
    ancestors.add(v);
    const ok = Object.entries(Object.getOwnPropertyDescriptors(v)).every(
      ([k, d]) => (isArray && k === 'length') || (d.enumerable === true && 'value' in d && visit(d.value)),
    );
    ancestors.delete(v);
    return ok;
  };
  return visit(root);
}

function restoreChecked(raw: Record<string, unknown>): { ok: true; state: CallerMatchState } | { ok: false; error: RestoreError } {
  if (raw.schemaVersion !== CALLER_MATCH_SCHEMA_VERSION) return { ok: false, error: 'UNKNOWN_SCHEMA' };
  if (raw.modelVersion !== CALLER_MODEL_ID) return { ok: false, error: 'MODEL_MISMATCH' };
  const n = raw.mode === 'solo' ? 1 : 2;
  const shaped =
    isUint32(raw.seed) &&
    (raw.mode === 'solo' || raw.mode === 'dual') &&
    (BEST_OF_OPTIONS as readonly unknown[]).includes(raw.bestOf) &&
    isInt(raw.leg, 1, raw.bestOf as number) &&
    ['in-leg', 'leg-complete', 'match-complete'].includes(raw.status as string) &&
    Array.isArray(raw.players) &&
    raw.players.length === n &&
    Array.from(raw.players).every(
      (p) =>
        isObj(p) &&
        isObj(p.ability) &&
        typeof p.ability.first9 === 'number' &&
        typeof p.ability.average === 'number' &&
        isInt(p.legVisits, 0, Number.MAX_SAFE_INTEGER),
    ) &&
    (raw.current === null || (isObj(raw.current) && Array.isArray(raw.current.darts) && raw.current.darts.length <= 3));
  if (!shaped) return { ok: false, error: 'CORRUPT' };
  const saved = raw as unknown as CallerMatchState;
  let state: CallerMatchState;
  try {
    state = createMatch(
      { players: saved.players.map((p) => ({ ability: { first9: p.ability.first9, average: p.ability.average } })), bestOf: saved.bestOf },
      saved.seed,
    );
  } catch (error) {
    // 再評価でセルが不合格になった（エンジン・表は同じ）場合は、壊れたデータではなく今のモデルで再開できない保存として保留する。
    const uncalibrated = error instanceof CallerConfigError && error.code === 'CELL_NOT_CALIBRATED';
    return { ok: false, error: uncalibrated ? 'MODEL_MISMATCH' : 'CORRUPT' };
  }
  const target = progressOf(saved);
  for (;;) {
    const order = compareProgress(progressOf(state), target);
    if (order === 0) return sameValue(state, raw) ? { ok: true, state } : { ok: false, error: 'CORRUPT' };
    if (order > 0 || state.status === 'match-complete') return { ok: false, error: 'CORRUPT' };
    state = advance(state);
  }
}

/** 2 つの状態が同じか（テスト・競合検出用）。 */
export function sameMatch(a: CallerMatchState, b: CallerMatchState): boolean {
  return serializeMatch(a) === serializeMatch(b);
}
