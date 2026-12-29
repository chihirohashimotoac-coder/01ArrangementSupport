/**
 * CALLER 校正表の独立評価の合否（自動生成・手編集禁止）。
 * 生成: npm run calibrate:caller（unverified に戻す）→ npm run audit:caller（評価結果を書く）。
 * 独立評価 2026-12-29T06:53:02.161Z: 1217/1220 条件合格、プリセット全合格。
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
  modelVersion: 'caller-model-1',
  status: 'verified',
  modelHash: '26eeecb790077506e450cb453ec646615680a78bb09818fd287206df51896242',
  tableHash: '025c8a4c63b9f2',
  dependencyHash: '88fde105dacbc3727bdd32cd64541915de6c114718d84b5cdb9e5603dc9708df',
  evalSeeds: [3886481409, 3886481410],
  uncalibratedCells: [[12, 0], [13, 0], [14, 0], [15, 1]],
};
