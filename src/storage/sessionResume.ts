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
import { DARTS_PER_VISIT, type BustReason } from '../domain/checkoutRules';
import { findDart } from '../domain/dart';
import { getSegmentById } from '../domain/segments';
import { MAX_MISS_LEVELS, MAX_PPR, MISS_DIRECTIONS, type MaxMissLevel, type MissDirection } from '../engine/simulation/accuracy';
import { MAX_START_SCORE, MIN_START_SCORE, type SimulationGame } from '../engine/simulation/game';
import type { TrainingSettings } from '../engine/training/questions';
import type { ReviewTarget } from '../engine/training/model';
import { readJson, removeKey, writeJson } from './localJson';

export const TRAINING_SESSION_KEY = 'oas.training.session.v1';
export const SIMULATION_SESSION_KEY = 'oas.simulation.session.v1';

const VERSION = 1;

/** 出題を作り直すための 1 回ぶんの生成条件。 */
export interface TrainingChunk {
  readonly seed: number;
  readonly count: number;
  readonly reviewTargets: readonly (ReviewTarget | number)[];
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
    Array.isArray(value.reviewTargets)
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

const PHASES = ['aiming', 'score-entry', 'finished'];

const isBool = (value: unknown): value is boolean => typeof value === 'boolean';
const isCount = (value: unknown): value is number => isInt(value) && value >= 0;
const isPpr = (value: unknown): boolean => typeof value === 'number' && value >= 0 && value <= MAX_PPR;
const isPoint = (value: unknown): boolean => isObject(value) && Number.isFinite(value.x) && Number.isFinite(value.y);
const dartOf = (value: unknown) => (typeof value === 'string' ? findDart(value) : undefined);
const BUST_REASONS: readonly (BustReason | null)[] = [null, 'BELOW_ZERO', 'LEFT_ONE', 'NOT_DOUBLE_FINISH'];
const isBustReason = (value: unknown): boolean => BUST_REASONS.includes(value as BustReason | null);

/** 狙える区画（盤面の外周の MISS は狙えない）。 */
const isAimSegment = (value: unknown): boolean => {
  const segment = typeof value === 'string' ? getSegmentById(value) : undefined;
  return segment !== undefined && segment.ring !== 'miss';
};

/** 再開時に seed から空打ちする回数の上限（壊れた値で画面を固めないため。正しいゲームは数千回まで）。 */
const MAX_DRAWS = 1_000_000;
const isDraws = (value: unknown): boolean => isCount(value) && value <= MAX_DRAWS;

function validSimulationSettings(value: unknown): boolean {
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

function validThrows(value: unknown): value is readonly unknown[] {
  return (
    Array.isArray(value) &&
    value.length <= DARTS_PER_VISIT &&
    value.every(
      (record, index) =>
        isObject(record) &&
        isCount(record.round) &&
        record.dartNumber === index + 1 &&
        isCount(record.dartIndex) &&
        isCount(record.leftBefore) &&
        isAimSegment(record.intendedSegmentId) &&
        dartOf(record.intendedDartId) !== undefined &&
        isPoint(record.intendedPoint) &&
        isPoint(record.actualPoint) &&
        // 得点は着弾から決まる（食い違うと、正しい合計を入力できないゲームになる）
        typeof record.score === 'number' &&
        record.score === dartOf(record.actualDartId)?.score &&
        isCount(record.leftAfter) &&
        isBool(record.bust) &&
        isBustReason(record.bustReason) &&
        isBool(record.checkout) &&
        isDraws(record.drawsBefore),
    )
  );
}

const isIntList = (value: unknown): boolean => Array.isArray(value) && value.every(isInt);

const validEntry = (value: unknown): boolean =>
  value === null ||
  (isObject(value) && isInt(value.entered) && isInt(value.actual) && isBool(value.miss) && isIntList(value.wrongEntries));

/** ラウンドの共通部分（進行中・確定済み）。 */
const validRound = (value: Record<string, unknown>): boolean =>
  isInt(value.round) &&
  isCount(value.leftBefore) &&
  validThrows(value.throws) &&
  isBool(value.bust) &&
  isBustReason(value.bustReason) &&
  isBool(value.checkout) &&
  validEntry(value.entry);

/** 進行中のラウンド（`ActiveRound`）。未確定の計算ミスは直下の `wrongEntries` に持つ。 */
function validActiveRound(value: unknown, phase: unknown): boolean {
  if (!isObject(value) || !validRound(value) || !isIntList(value.wrongEntries)) return false;
  const throws = value.throws as readonly unknown[];
  // 入力待ちなのは、投げ終えたラウンドだけ（食い違うと、投げることも進むこともできない画面になる）
  return value.complete === (phase === 'score-entry') && (value.complete ? throws.length > 0 : throws.length < DARTS_PER_VISIT);
}

/**
 * 確定したラウンド（`RoundRecord`）。`advanceRound()` は `wrongEntries` を直下に持たせず、
 * 暗算の記録は `entry` の中に置く（BUST のラウンドは entry が null）。
 */
const validCommittedRound = (value: unknown): boolean =>
  isObject(value) && validRound(value) && isCount(value.leftAfter) && isCount(value.scored);

/** UNDO した投の続き（1 ラウンドぶんまで）。以前の版の保存には無い。 */
function validReplay(value: unknown, depth = 1): boolean {
  if (value === null || value === undefined) return true;
  return (
    isObject(value) &&
    depth <= DARTS_PER_VISIT &&
    isAimSegment(value.segmentId) &&
    isDraws(value.drawsBefore) &&
    validReplay(value.next, depth + 1)
  );
}

export function parseSimulationSession(raw: unknown): SavedSimulationSession | null {
  if (!isObject(raw) || raw.version !== VERSION || !isObject(raw.game)) return null;
  const game = raw.game;
  if (!validSimulationSettings(game.settings)) return null;
  if (!isInt(game.seed) || !isDraws(game.draws)) return null;
  if (typeof game.phase !== 'string' || !PHASES.includes(game.phase)) return null;
  if (!isCount(game.left)) return null;
  if (!Array.isArray(game.rounds) || !game.rounds.every(validCommittedRound)) return null;
  if (!(game.phase === 'finished' ? game.current === null : validActiveRound(game.current, game.phase))) return null;
  if (!validReplay(game.replay)) return null;
  if (typeof game.abandoned !== 'boolean') return null;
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
