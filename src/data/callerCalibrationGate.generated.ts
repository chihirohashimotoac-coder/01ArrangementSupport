/**
 * CALLER 校正表の独立評価の合否（自動生成・手編集禁止）。
 * 生成: npm run calibrate:caller（unverified に戻す）→ npm run audit:caller（評価結果を書く）。
 * 独立評価 2026-12-26T07:53:41.519Z: 949/1220 条件合格、プリセット未達。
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
  status: 'unverified',
  modelHash: '75034e670f60d42b6f5fbb3cc9383d099a91607f890a8bf953db2414d44e30ed',
  tableHash: '115d0dca84656b',
  dependencyHash: 'fe5b9dde0f1f5200e55d8201ec8d5ce9f11d85e0d19843eed6549d7ef5a6f2e5',
  evalSeeds: [3886350337, 3886350338],
  uncalibratedCells: [[9, 3], [10, 3], [11, 3], [12, 0], [12, 1], [12, 2], [12, 3], [13, 0], [13, 1], [13, 2], [13, 3], [14, 0], [14, 1], [14, 2], [14, 3], [15, 0], [15, 1], [15, 2], [15, 3]],
};
