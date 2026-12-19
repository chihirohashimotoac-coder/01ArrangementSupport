/**
 * CALLER 校正表の独立評価の合否（自動生成・手編集禁止）。
 * 生成: npm run calibrate:caller（unverified に戻す）→ npm run audit:caller（評価結果を書く）。
 * 独立評価 2026-12-19T08:34:35.770Z: 1220/1220 条件合格、プリセット全合格。
 *
 * - status が verified でなければ、どのセルも入力を許可しない（探索直後の表を合格扱いしない）。
 * - uncalibratedCells: 独立評価に合格していないセル [行区間, 節点区間]。入力を許可しない。
 * - modelHash: 評価したエンジン本体と校正表のハッシュ。一致は unit test で確認する。
 *   保存した試合はこの値を含むモデル ID を持ち、違うモデルでは再開しない。
 * - tableHash: 評価した係数表の内容のハッシュ。実行時にいまの表と一致しなければ、どのセルも許可しない。
 */
export interface CallerCalibrationGate {
  readonly modelVersion: string;
  readonly status: 'unverified' | 'verified';
  readonly modelHash: string | null;
  readonly tableHash: string | null;
  readonly evalSeeds: readonly number[];
  readonly uncalibratedCells: ReadonlyArray<readonly [number, number]>;
}

export const CALLER_CALIBRATION_GATE: CallerCalibrationGate = {
  modelVersion: 'caller-model-1',
  status: 'verified',
  modelHash: 'de0e58a65eb3ad46d173eea054df0612ffde096d4d08105afe3ea2e1689b3a96',
  tableHash: '0f819e28823cc7',
  evalSeeds: [3886284801, 3886284802],
  uncalibratedCells: [],
};
