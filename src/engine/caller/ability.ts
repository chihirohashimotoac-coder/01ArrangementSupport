/**
 * CALLER の「選手の実力」（First9 / 3DA）と、校正表から散布幅 σ を求める補間。
 *
 * - 実力別プリセットの名称・数値は**自動投擲する選手の実力**を示す設計値であり、
 *   コーラー練習の難易度・公式ランク・実測集団の代表値ではない（仕様書 2.1）。
 * - 直接入力は候補範囲表の内側だけを受け付ける。範囲外・未校正セル・不正な桁は
 *   **丸めもクランプもせずに拒否**する（仕様書 2.2）。
 * - σ は校正表（`src/data/callerCalibration.generated.ts`）の節点から対数補間する。
 *   First9 の行のあいだは対数補間、3DA は各行の下端 / 中点 / 上端のあいだの正規化位置で補間する。
 */
import {
  CALLER_CALIBRATION,
  type CallerCalibrationRow,
} from '../../data/callerCalibration.generated';
import { CALLER_CALIBRATION_GATE } from '../../data/callerCalibrationGate.generated';

/**
 * 係数表の内容のハッシュ（53 bit の cyrb53 を 16 進）。独立評価はこの値をゲートへ書き、
 * 実行時にいまの表と照合する（表の書き換えが途中で止まっても、古い合否を新しい表に使わない）。
 */
export function calibrationTableHash(table: typeof CALLER_CALIBRATION): string {
  const text = JSON.stringify(table);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

const TABLE_HASH = calibrationTableHash(CALLER_CALIBRATION);

export type CallerMode = 'solo' | 'dual';

export interface CallerAbility {
  readonly first9: number;
  readonly average: number;
}

export interface CallerPreset extends CallerAbility {
  readonly id: string;
  readonly labelJa: string;
}

/** 実力別プリセット（仕様書 2.1）。初期値は中級 70 / 60。 */
export const CALLER_PRESETS: readonly CallerPreset[] = [
  { id: 'intro', labelJa: '入門', first9: 20, average: 18 },
  { id: 'beginner', labelJa: '初心者', first9: 30, average: 25 },
  { id: 'novice', labelJa: '初級', first9: 45, average: 39 },
  { id: 'lower-intermediate', labelJa: '初中級', first9: 55, average: 48 },
  { id: 'intermediate', labelJa: '中級', first9: 70, average: 60 },
  { id: 'advanced', labelJa: '上級', first9: 85, average: 75 },
  { id: 'competitive', labelJa: '競技上位', first9: 105, average: 92 },
  { id: 'pro', labelJa: 'プロ相当', first9: 120, average: 105 },
  { id: 'elite', labelJa: '最上位', first9: 130, average: 115 },
];

export const DEFAULT_CALLER_PRESET_ID = 'intermediate';

/** 候補範囲表（First9 行・3DA 下端・校正中点・上端）。仕様書 2.2。 */
export const CALLER_RANGE_ROWS: ReadonlyArray<readonly [number, number, number, number]> = [
  [20, 18, 20, 25],
  [30, 18, 25, 40],
  [45, 25, 39, 50],
  [55, 35, 48, 60],
  [70, 45, 60, 75],
  [85, 60, 75, 90],
  [105, 75, 92, 105],
  [120, 90, 105, 115],
  [130, 95, 115, 120],
];

export const FIRST9_MIN = 20;
export const FIRST9_MAX = 130;
export const AVERAGE_MIN = 18;
export const AVERAGE_MAX = 120;

/** 校正節点の 3DA 位置（下端 0・中点 1・上端 2 の正規化位置）。 */
export const KNOT_POSITIONS: readonly number[] = [0, 0.5, 1, 1.5, 2];

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const loglerp = (a: number, b: number, t: number): number =>
  Math.exp(lerp(Math.log(a), Math.log(b), t));

function bracket<T>(items: readonly T[], value: number, keyOf: (item: T) => number) {
  for (let i = 0; i < items.length - 1; i += 1) {
    const lo = keyOf(items[i]);
    const hi = keyOf(items[i + 1]);
    if (value >= lo && value <= hi) {
      return { lower: items[i], upper: items[i + 1], index: i, t: hi === lo ? 0 : (value - lo) / (hi - lo) };
    }
  }
  return null;
}

/** First9 に対する 3DA の下端・中点・上端（範囲表の行間を線形補間）。範囲外は null。 */
export function averageBoundsFor(first9: number): { low: number; mid: number; high: number } | null {
  if (!Number.isFinite(first9) || first9 < FIRST9_MIN || first9 > FIRST9_MAX) return null;
  const b = bracket(CALLER_RANGE_ROWS, first9, (row) => row[0]);
  if (b === null) return null;
  return {
    low: lerp(b.lower[1], b.upper[1], b.t),
    mid: lerp(b.lower[2], b.upper[2], b.t),
    high: lerp(b.lower[3], b.upper[3], b.t),
  };
}

/** 3DA の正規化位置（下端 0・中点 1・上端 2）。範囲外は null。 */
export function averagePositionOf(first9: number, average: number): number | null {
  const bounds = averageBoundsFor(first9);
  if (bounds === null || !Number.isFinite(average)) return null;
  const eps = 1e-9;
  if (average < bounds.low - eps || average > bounds.high + eps) return null;
  if (average <= bounds.mid) {
    return bounds.mid === bounds.low ? 1 : (average - bounds.low) / (bounds.mid - bounds.low);
  }
  return 1 + (average - bounds.mid) / (bounds.high - bounds.mid);
}

/** 正規化位置の 3DA（節点を作るときに使う）。 */
export function averageAtPosition(first9: number, position: number): number {
  const bounds = averageBoundsFor(first9);
  if (bounds === null) throw new Error(`First9 ${first9} は候補範囲外です。`);
  return position <= 1
    ? lerp(bounds.low, bounds.mid, position)
    : lerp(bounds.mid, bounds.high, position - 1);
}

export type AbilityError =
  | 'NOT_FINITE'
  | 'TOO_MANY_DECIMALS'
  | 'FIRST9_OUT_OF_RANGE'
  | 'AVERAGE_OUT_OF_RANGE'
  | 'CELL_NOT_CALIBRATED';

/** 0.1 刻みの値そのものか（入力文字列 "70.1" を数値にした値は通り、70.000000001 は通らない）。 */
export function hasAtMostOneDecimal(value: number): boolean {
  return Math.round(value * 10) / 10 === value;
}

/**
 * 直接入力の検証。合格したときだけ null を返す。
 * 値を丸めたり範囲へ寄せたりはしない（呼び出し側は値をそのまま使う）。
 */
export function validateAbility(ability: CallerAbility): AbilityError | null {
  const { first9, average } = ability;
  if (!Number.isFinite(first9) || !Number.isFinite(average)) return 'NOT_FINITE';
  if (!hasAtMostOneDecimal(first9) || !hasAtMostOneDecimal(average)) return 'TOO_MANY_DECIMALS';
  if (first9 < FIRST9_MIN || first9 > FIRST9_MAX) return 'FIRST9_OUT_OF_RANGE';
  if (average < AVERAGE_MIN || average > AVERAGE_MAX) return 'AVERAGE_OUT_OF_RANGE';
  if (averagePositionOf(first9, average) === null) return 'AVERAGE_OUT_OF_RANGE';
  if (!isCalibratedCell(first9, average)) return 'CELL_NOT_CALIBRATED';
  return null;
}

/** 校正セル（行の区間 × 3DA の節点区間）の識別子。 */
export function cellOf(first9: number, average: number): { row: number; knot: number } | null {
  const rows = CALLER_CALIBRATION.rows;
  const b = bracket(rows, first9, (row) => row.first9);
  const position = averagePositionOf(first9, average);
  if (b === null || position === null) return null;
  let knot = 0;
  while (knot < KNOT_POSITIONS.length - 2 && position > KNOT_POSITIONS[knot + 1]) knot += 1;
  return { row: b.index, knot };
}

/** そのセルが校正ゲートに合格しているか（未合格セルは入力を許可しない）。 */
export function isCalibratedCell(first9: number, average: number): boolean {
  const cell = cellOf(first9, average);
  if (cell === null) return false;
  const gate = CALLER_CALIBRATION_GATE;
  if (gate.status !== 'verified' || gate.modelVersion !== CALLER_CALIBRATION.modelVersion || gate.tableHash !== TABLE_HASH) {
    return false;
  }
  return !gate.uncalibratedCells.some(
    ([row, knot]) => row === cell.row && knot === cell.knot,
  );
}

function rowLateSigma(row: CallerCalibrationRow, mode: CallerMode, position: number): number {
  const knots = row.lateSigma[mode];
  for (let i = 0; i < KNOT_POSITIONS.length - 1; i += 1) {
    const lo = KNOT_POSITIONS[i];
    const hi = KNOT_POSITIONS[i + 1];
    if (position <= hi || i === KNOT_POSITIONS.length - 2) {
      return loglerp(knots[i], knots[i + 1], (position - lo) / (hi - lo));
    }
  }
  return knots[knots.length - 1];
}

export interface CallerSigma {
  readonly firstSigma: number;
  readonly lateSigma: number;
}

/**
 * 実力とモードから基礎 σ を求める。範囲外は例外（呼び出し前に validateAbility を通す）。
 * 相手の実力や試合中の成績では一切変えない。
 */
export function sigmaForAbility(ability: CallerAbility, mode: CallerMode): CallerSigma {
  const rows = CALLER_CALIBRATION.rows;
  const b = bracket(rows, ability.first9, (row) => row.first9);
  const position = averagePositionOf(ability.first9, ability.average);
  if (b === null || position === null) {
    throw new Error(`実力 ${ability.first9} / ${ability.average} は候補範囲外です。`);
  }
  return {
    firstSigma: loglerp(b.lower.firstSigma, b.upper.firstSigma, b.t),
    lateSigma: loglerp(
      rowLateSigma(b.lower, mode, position),
      rowLateSigma(b.upper, mode, position),
      b.t,
    ),
  };
}
