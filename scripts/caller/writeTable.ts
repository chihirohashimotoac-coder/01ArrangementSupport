/**
 * CALLER の校正表（src/data/callerCalibration.generated.ts）を書き出す。
 * 製品へ入るのは、この小さな係数表だけ（ハーネスと試行結果は入れない）。
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SearchRecord } from './auditConfig';

export interface TableRow {
  first9: number;
  firstSigma: number;
  averages: number[];
  lateSigma: { solo: number[]; dual: number[] };
}

export interface TableInput {
  modelVersion: string;
  rows: TableRow[];
  /** 表の調整に関わった seed（探索・再探索・再探索の判断に使った評価）。独立評価はこれと重ならない seed を使う。 */
  search: readonly SearchRecord[];
  note: string;
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

export function writeCalibrationTable(input: TableInput, root = process.cwd()): string {
  const rows = input.rows
    .map(
      (row) =>
        `    { first9: ${row.first9}, firstSigma: ${r6(row.firstSigma)}, averages: [${row.averages.map(r6).join(', ')}],\n` +
        `      lateSigma: { solo: [${row.lateSigma.solo.map(r6).join(', ')}], dual: [${row.lateSigma.dual.map(r6).join(', ')}] } },`,
    )
    .join('\n');
  const text = `/**
 * CALLER の校正表（自動生成・手編集禁止）。
 * 生成: npm run calibrate:caller（scripts/caller/）。
 * ${input.note}
 *
 * - firstSigma: 1〜9 投目の散布幅 σ（mm）。First9 共通校正。
 * - averages: 3DA の節点（各行の下端・下端と中点の間・中点・中点と上端の間・上端）。
 * - lateSigma: 後半 σ（mm）。単独（solo）と同実力 2 人 Bo3（dual）を別々に校正。
 * - search: 表の調整に関わった seed と試行数（fit = 探索、refit = 再探索、consulted-eval = 再探索する節点の判断に使った評価）。
 *   独立評価（audit:caller）は、これらと試合 seed が重なる評価 seed では合否を書かない。
 * 入力を許可するかどうか（独立評価の合否）は callerCalibrationGate.generated.ts が持つ。
 *
 * 推定モデルの係数であり、実戦の選手分布を測った値ではない。
 */
export interface CallerCalibrationRow {
  readonly first9: number;
  readonly firstSigma: number;
  readonly averages: readonly number[];
  readonly lateSigma: { readonly solo: readonly number[]; readonly dual: readonly number[] };
}

export interface CallerCalibrationSearch {
  readonly use: 'fit' | 'refit' | 'consulted-eval';
  readonly seed: number;
  readonly trials: number;
}

export interface CallerCalibration {
  readonly modelVersion: string;
  readonly rows: readonly CallerCalibrationRow[];
  readonly search: readonly CallerCalibrationSearch[];
}

export const CALLER_CALIBRATION: CallerCalibration = {
  modelVersion: '${input.modelVersion}',
  rows: [
${rows}
  ],
  search: [
${input.search.map((x) => `    { use: '${x.use}', seed: 0x${x.seed.toString(16)}, trials: ${x.trials} },`).join('\n')}
  ],
};
`;
  const path = resolve(root, 'src/data/callerCalibration.generated.ts');
  writeFileSync(path, text);
  return path;
}

export interface GateInput {
  modelVersion: string;
  /** unverified: 独立評価の前（または不合格）。どのセルも入力を許可しない。 */
  status: 'unverified' | 'verified';
  /** 評価したときの modelHash（エンジン本体と校正表）。 */
  modelHash: string | null;
  /** 評価した係数表の内容のハッシュ（calibrationTableHash）。実行時にいまの表と照合する。 */
  tableHash: string | null;
  /** 評価したときの dependencyHash（投擲に使う既存モジュール）。保存した試合のモデル ID に含める。 */
  dependencyHash: string | null;
  evalSeeds: number[];
  uncalibratedCells: Array<[number, number]>;
  note: string;
}

/** 独立評価の合否（src/data/callerCalibrationGate.generated.ts）。校正表とは別ファイルにし、modelHash に含めない。 */
export function writeCalibrationGate(input: GateInput, root = process.cwd()): string {
  const text = `/**
 * CALLER 校正表の独立評価の合否（自動生成・手編集禁止）。
 * 生成: npm run calibrate:caller（unverified に戻す）→ npm run audit:caller（評価結果を書く）。
 * ${input.note}
 *
 * - status が verified でなければ、どのセルも入力を許可しない（探索直後の表を合格扱いしない）。
 * - uncalibratedCells: 独立評価に合格していないセル [行区間, 節点区間]。入力を許可しない。
 * - modelHash: 評価したエンジン本体と校正表のハッシュ。一致は unit test で確認する。
 * - dependencyHash: 評価したときの、投擲に使う既存モジュールのハッシュ。
 *   保存した試合は modelHash と dependencyHash を含むモデル ID を持ち、違うモデルでは再開しない。
 * - tableHash: 評価した係数表の内容のハッシュ。実行時にいまの表と一致しなければ、どのセルも許可しない。
 */
export interface CallerCalibrationGate {
  readonly modelVersion: string;
  readonly status: 'unverified' | 'verified';
  readonly modelHash: string | null;
  readonly tableHash: string | null;
  readonly dependencyHash: string | null;
  readonly evalSeeds: readonly number[];
  readonly uncalibratedCells: ReadonlyArray<readonly [number, number]>;
}

export const CALLER_CALIBRATION_GATE: CallerCalibrationGate = {
  modelVersion: '${input.modelVersion}',
  status: '${input.status}',
  modelHash: ${input.modelHash === null ? 'null' : `'${input.modelHash}'`},
  tableHash: ${input.tableHash === null ? 'null' : `'${input.tableHash}'`},
  dependencyHash: ${input.dependencyHash === null ? 'null' : `'${input.dependencyHash}'`},
  evalSeeds: [${input.evalSeeds.join(', ')}],
  uncalibratedCells: [${input.uncalibratedCells.map(([a, b]) => `[${a}, ${b}]`).join(', ')}],
};
`;
  const path = resolve(root, 'src/data/callerCalibrationGate.generated.ts');
  writeFileSync(path, text);
  return path;
}
