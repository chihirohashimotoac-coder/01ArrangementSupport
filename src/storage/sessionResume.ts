/**
 * 進行中の TRAINING / SIMULATION の一時保存（2026-11-01 監査 U-H3）。
 *
 * Android / ブラウザの「戻る」や、更新バナーからの再読み込みで途中経過が
 * 消えないようにするための保存。学習履歴（trainingHistory.ts）とは別のキーで、
 * 1 セッションぶんだけを持つ。
 *
 * - 版（`version`）を付け、知らない版・壊れたデータは**読まずに捨てる**
 *   （画面が落ちる原因にしない）。
 * - TRAINING は出題そのものではなく、**出題を作り直すための入力**（seed・復習対象・
 *   問題数）を保存する。出題は同じ seed から同じ並びが作られる（sampling.ts）。
 * - SIMULATION のゲーム状態はもともとプレーンなデータ（seed と乱数の消費数）なので
 *   そのまま保存する。
 */
import { DARTS_PER_VISIT, applyDart, type ThrowResult } from '../domain/checkoutRules';
import { findDart } from '../domain/dart';
import { getSegmentById } from '../domain/segments';
import { MAX_MISS_LEVELS, MAX_PPR, MISS_DIRECTIONS, type MaxMissLevel, type MissDirection } from '../engine/simulation/accuracy';
import { landingAt, type Point } from '../engine/simulation/boardGeometry';
import { MAX_ROUNDS, MAX_START_SCORE, MIN_START_SCORE, type SimulationGame } from '../engine/simulation/game';
import type { TrainingSettings } from '../engine/training/questions';
import { SAMPLER_VERSION, type ReviewTarget } from '../engine/training/model';
import { readJson, removeKey, writeJson } from './localJson';

export const TRAINING_SESSION_KEY = 'oas.training.session.v1';
export const SIMULATION_SESSION_KEY = 'oas.simulation.session.v1';

const VERSION = 1;

/** 出題を作り直すための 1 回ぶんの生成条件。 */
export interface TrainingChunk {
  readonly seed: number;
  readonly count: number;
  readonly reviewTargets: readonly (ReviewTarget | number)[];
  /** 出題の作り方の版（`SAMPLER_VERSION`）。版を保存していなかったころのデータには無い。 */
  readonly sampler?: number;
}

export interface SavedTrainingSession {
  readonly version: typeof VERSION;
  readonly savedAt: number;
  readonly settings: TrainingSettings;
  readonly chunks: readonly TrainingChunk[];
  /** いま解いている問題の番号（0 始まり）。 */
  readonly index: number;
  /** 回答欄に入っている的（Dart ID）。 */
  readonly answer: readonly string[];
  /** この問題を採点済みか（採点済みなら再開時に結果を出し直す。履歴へは二重に記録しない）。 */
  readonly answered: boolean;
  readonly remainingSeconds: number | null;
}

export interface SavedSimulationSession {
  readonly version: typeof VERSION;
  readonly savedAt: number;
  readonly game: SimulationGame;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);

const validRange = (value: unknown): boolean =>
  isObject(value) && isInt(value.min) && isInt(value.max) && value.min <= value.max;

function validTrainingSettings(value: unknown): value is TrainingSettings {
  if (!isObject(value)) return false;
  return (
    typeof value.mode === 'string' &&
    validRange(value.checkoutRange) &&
    validRange(value.setupRange) &&
    typeof value.reviewWeakFirst === 'boolean' &&
    ['checkout', 'setup', 'recovery', 'mixed'].includes(value.mode) &&
    (value.questionCount === null || isInt(value.questionCount)) &&
    (value.timeLimitSeconds === null || isInt(value.timeLimitSeconds))
  );
}

function validChunk(value: unknown): value is TrainingChunk {
  return (
    isObject(value) &&
    isInt(value.seed) &&
    isInt(value.count) &&
    value.count > 0 &&
    value.count <= 100 &&
    Array.isArray(value.reviewTargets) &&
    (value.sampler === undefined ||
      (isInt(value.sampler) && value.sampler >= 1 && value.sampler <= SAMPLER_VERSION))
  );
}

/** 保存データの形を確かめる。少しでも合わなければ null（捨てる）。 */
export function parseTrainingSession(raw: unknown): SavedTrainingSession | null {
  if (!isObject(raw) || raw.version !== VERSION) return null;
  if (!validTrainingSettings(raw.settings)) return null;
  if (!Array.isArray(raw.chunks) || raw.chunks.length === 0 || raw.chunks.length > 200) return null;
  if (!raw.chunks.every(validChunk)) return null;
  if (!isInt(raw.index) || raw.index < 0) return null;
  if (!Array.isArray(raw.answer) || !raw.answer.every((id) => typeof id === 'string')) return null;
  if (typeof raw.answered !== 'boolean') return null;
  if (!(raw.remainingSeconds === null || isInt(raw.remainingSeconds))) return null;
  return {
    version: VERSION,
    savedAt: isInt(raw.savedAt) ? raw.savedAt : 0,
    settings: raw.settings,
    chunks: raw.chunks,
    index: raw.index,
    answer: raw.answer as string[],
    answered: raw.answered,
    remainingSeconds: raw.remainingSeconds as number | null,
  };
}

const isCount = (value: unknown): value is number => isInt(value) && value >= 0;
const isPpr = (value: unknown): boolean => typeof value === 'number' && value >= 0 && value <= MAX_PPR;
const isPoint = (value: unknown): value is Point => isObject(value) && Number.isFinite(value.x) && Number.isFinite(value.y);
const isIntList = (value: unknown): value is readonly number[] => Array.isArray(value) && value.every(isInt);

/** 狙える区画（盤面の外周の MISS は狙えない）。 */
function aimOf(value: unknown) {
  const segment = typeof value === 'string' ? getSegmentById(value) : undefined;
  return segment?.ring === 'miss' ? undefined : segment;
}

/** 再開時に seed から空打ちする回数の上限（壊れた値で画面を固めないため。正しいゲームは数千回まで）。 */
const MAX_DRAWS = 1_000_000;
const isDraws = (value: unknown): value is number => isCount(value) && value <= MAX_DRAWS;
/** 投の乱数の位置は、そこまでに消費した数を超えない（超えると、投げ直したあとの保存を再開できなくなる）。 */
const isDrawsBefore = (value: unknown, draws: number): boolean => isCount(value) && value <= draws;

function validSimulationSettings(value: unknown): value is { startScore: number } {
  return (
    isObject(value) &&
    isInt(value.startScore) &&
    value.startScore >= MIN_START_SCORE &&
    value.startScore <= MAX_START_SCORE &&
    isPpr(value.first9Ppr) &&
    isPpr(value.averagePpr) &&
    MISS_DIRECTIONS.includes(value.missDirection as MissDirection) &&
    MAX_MISS_LEVELS.includes(value.maxMiss as MaxMissLevel)
  );
}

/** 保存値の項目が、ルールから決まる値とすべて一致するか。 */
const matches = (saved: Record<string, unknown>, expected: Record<string, unknown>): boolean =>
  Object.entries(expected).every(([key, value]) => saved[key] === value);

/** 暗算の記録。正解した合計だけが確定する。`actual` が null のラウンド（BUST・投げている途中）には無い。 */
const validEntry = (value: unknown, actual: number | null): boolean =>
  value === null ||
  (actual !== null &&
    isObject(value) &&
    isIntList(value.wrongEntries) &&
    matches(value, { entered: actual, actual, miss: value.wrongEntries.length > 0 }));

/**
 * ラウンドの記録を、始めの残りからルールどおりに数え直して照合する（合わなければ null）。
 * 項目の形だけを見ると、BUST を消した保存などで、残りがマイナスになったり進めなくなったりする。
 */
function replayRound(value: unknown, round: number, leftBefore: number, dartsBefore: number, draws: number) {
  if (!isObject(value) || !Array.isArray(value.throws) || value.throws.length > DARTS_PER_VISIT) return null;
  let left = leftBefore;
  let total = 0;
  let result: ThrowResult | null = null;
  for (const [index, record] of value.throws.entries()) {
    if (!isObject(record) || (result !== null && result.outcome !== 'continue')) return null;
    const aim = aimOf(record.intendedSegmentId);
    const dart = typeof record.actualDartId === 'string' ? findDart(record.actualDartId) : undefined;
    if (aim === undefined || dart === undefined) return null;
    result = applyDart(left, dart);
    const expected = {
      round,
      dartNumber: index + 1,
      dartIndex: dartsBefore + index + 1,
      leftBefore: left,
      intendedDartId: aim.dart.id,
      score: dart.score,
      leftAfter: result.remainingAfter,
      ...outcomeOf(result),
    };
    if (!matches(record, expected) || !isPoint(record.intendedPoint) || !isDrawsBefore(record.drawsBefore, draws)) return null;
    // 盤面の印は座標から、得点は着弾の ID から出すので、同じ区画を指していること
    if (!isPoint(record.actualPoint) || landingAt(record.actualPoint).dart.id !== dart.id) return null;
    left = result.remainingAfter;
    total += dart.score;
  }
  const outcome = outcomeOf(result);
  const { bust, checkout } = outcome;
  const complete = bust || checkout || value.throws.length === DARTS_PER_VISIT;
  if (!matches(value, { round, leftBefore, ...outcome }) || !validEntry(value.entry, complete && !bust ? total : null)) return null;
  return { bust, checkout, complete, scored: bust ? 0 : total, leftAfter: bust ? leftBefore : left, darts: dartsBefore + value.throws.length };
}

const outcomeOf = (result: ThrowResult | null) => ({
  bust: result?.outcome === 'bust',
  bustReason: result?.bustReason ?? null,
  checkout: result?.outcome === 'checkout',
});

/** 開始点から全ラウンドを数え直し、いまの残り・進行の段階まで一致するか。 */
function followsRules(game: Record<string, unknown>, startScore: number, draws: number): boolean {
  if (!Array.isArray(game.rounds)) return false;
  let left = startScore;
  let darts = 0;
  let checkout = false;
  for (const [index, saved] of game.rounds.entries()) {
    const round = replayRound(saved, index + 1, left, darts, draws);
    if (round === null || checkout || !round.complete || (saved.entry === null) !== round.bust) return false;
    if (!matches(saved, { scored: round.scored, leftAfter: round.leftAfter })) return false;
    ({ leftAfter: left, darts, checkout } = round);
  }
  if (game.left !== left) return false;
  const finished = checkout || game.rounds.length >= MAX_ROUNDS;
  if (finished) return matches(game, { phase: 'finished', current: null, abandoned: !checkout });
  const current = replayRound(game.current, game.rounds.length + 1, left, darts, draws);
  return (
    current !== null &&
    isObject(game.current) &&
    isIntList(game.current.wrongEntries) &&
    game.current.complete === current.complete &&
    matches(game, { phase: current.complete ? 'score-entry' : 'aiming', abandoned: false })
  );
}

/** UNDO した投の続き（1 ラウンドぶんまで）。以前の版の保存には無い。 */
function validReplay(value: unknown, draws: number, depth = 1): boolean {
  if (value === null || value === undefined) return true;
  return (
    isObject(value) &&
    depth <= DARTS_PER_VISIT &&
    aimOf(value.segmentId) !== undefined &&
    isDrawsBefore(value.drawsBefore, draws) &&
    validReplay(value.next, draws, depth + 1)
  );
}

export function parseSimulationSession(raw: unknown): SavedSimulationSession | null {
  if (!isObject(raw) || raw.version !== VERSION || !isObject(raw.game)) return null;
  const game = raw.game;
  if (!validSimulationSettings(game.settings)) return null;
  if (!isInt(game.seed) || !isDraws(game.draws)) return null;
  if (!followsRules(game, game.settings.startScore, game.draws) || !validReplay(game.replay, game.draws)) return null;
  return {
    version: VERSION,
    savedAt: isInt(raw.savedAt) ? raw.savedAt : 0,
    game: game as unknown as SimulationGame,
  };
}

export function loadTrainingSession(): SavedTrainingSession | null {
  const parsed = parseTrainingSession(readJson<unknown>(TRAINING_SESSION_KEY, null));
  if (parsed === null) removeKey(TRAINING_SESSION_KEY);
  return parsed;
}

/** `savedAt` は、再開した採点済みの問題を保存し直すときだけ渡す（元の時刻を引き継ぐ）。 */
export function saveTrainingSession(
  session: Omit<SavedTrainingSession, 'version' | 'savedAt'>,
  savedAt: number = Date.now(),
): void {
  writeJson(TRAINING_SESSION_KEY, { ...session, version: VERSION, savedAt });
}

export function clearTrainingSession(): void {
  removeKey(TRAINING_SESSION_KEY);
}

export function loadSimulationSession(): SavedSimulationSession | null {
  const parsed = parseSimulationSession(readJson<unknown>(SIMULATION_SESSION_KEY, null));
  if (parsed === null) removeKey(SIMULATION_SESSION_KEY);
  return parsed;
}

export function saveSimulationSession(game: SimulationGame): void {
  writeJson(SIMULATION_SESSION_KEY, { version: VERSION, savedAt: Date.now(), game });
}

export function clearSimulationSession(): void {
  removeKey(SIMULATION_SESSION_KEY);
}
