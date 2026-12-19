/**
 * CALLER の校正表（自動生成・手編集禁止）。
 * 生成: npm run calibrate:caller（scripts/caller/）。
 * 探索 seed first=1592590337 late=1592590338、試行 First9=4000 / 単独=1500 Leg / 対戦=600 Bo3。合否は audit:caller の独立評価で判定する。
 *
 * - firstSigma: 1〜9 投目の散布幅 σ（mm）。First9 共通校正。
 * - averages: 3DA の節点（各行の下端・下端と中点の間・中点・中点と上端の間・上端）。
 * - lateSigma: 後半 σ（mm）。単独（solo）と同実力 2 人 Bo3（dual）を別々に校正。
 * - uncalibratedCells: 校正ゲートに合格していないセル [行区間, 節点区間]。入力を許可しない。
 *
 * 推定モデルの係数であり、実戦の選手分布を測った値ではない。
 */
export interface CallerCalibrationRow {
  readonly first9: number;
  readonly firstSigma: number;
  readonly averages: readonly number[];
  readonly lateSigma: { readonly solo: readonly number[]; readonly dual: readonly number[] };
}

export interface CallerCalibration {
  readonly modelVersion: string;
  readonly status: 'placeholder' | 'calibrated';
  readonly rows: readonly CallerCalibrationRow[];
  readonly uncalibratedCells: ReadonlyArray<readonly [number, number]>;
}

export const CALLER_CALIBRATION: CallerCalibration = {
  modelVersion: 'caller-model-1',
  status: 'calibrated',
  rows: [
    { first9: 20, firstSigma: 111.710797, averages: [18, 19, 20, 22.5, 25],
      lateSigma: { solo: [32.07499, 30.168969, 28.924709, 25.931011, 22.278316], dual: [43.057171, 40.416388, 38.592435, 33.833854, 29.245575] } },
    { first9: 25, firstSigma: 82.589286, averages: [18, 20.25, 22.5, 27.5, 32.5],
      lateSigma: { solo: [32.622399, 28.805762, 25.375363, 20.914338, 16.952664], dual: [44.179065, 39.542078, 34.387996, 26.541361, 20.854231] } },
    { first9: 30, firstSigma: 58.194728, averages: [18, 21.5, 25, 32.5, 40],
      lateSigma: { solo: [32.44622, 27.394022, 23.79019, 17.488831, 13.261358], dual: [44.841896, 37.224279, 31.230267, 22.044492, 15.899124] } },
    { first9: 37.5, firstSigma: 35.524238, averages: [21.5, 26.75, 32, 38.5, 45],
      lateSigma: { solo: [28.606859, 22.427882, 18.378346, 14.858877, 11.793874], dual: [38.925, 30.538006, 24.093299, 18.032782, 14.158903] } },
    { first9: 45, firstSigma: 24.365787, averages: [25, 32, 39, 44.5, 50],
      lateSigma: { solo: [25.803277, 19.519566, 15.736755, 12.912121, 10.446761], dual: [34.54442, 25.815567, 19.516373, 15.894533, 12.81628] } },
    { first9: 50, firstSigma: 20.588853, averages: [30, 36.75, 43.5, 49.25, 55],
      lateSigma: { solo: [22.141881, 17.601086, 13.900993, 11.394607, 9.051757], dual: [29.642687, 22.3518, 17.569567, 13.979115, 11.218192] } },
    { first9: 55, firstSigma: 17.917151, averages: [35, 41.5, 48, 54, 60],
      lateSigma: { solo: [18.964661, 15.539798, 12.410463, 10.229317, 7.746568], dual: [24.980017, 19.70745, 15.664454, 12.651868, 9.60062] } },
    { first9: 62.5, firstSigma: 15.049622, averages: [40, 47, 54, 60.75, 67.5],
      lateSigma: { solo: [17.420466, 14.182586, 11.049936, 8.664273, 6.319886], dual: [22.423959, 17.792497, 13.937762, 10.72344, 7.869679] } },
    { first9: 70, firstSigma: 12.783628, averages: [45, 52.5, 60, 67.5, 75],
      lateSigma: { solo: [15.831987, 12.689807, 10.09377, 7.354609, 4.989269], dual: [20.462176, 16.378851, 12.688691, 9.409495, 6.137523] } },
    { first9: 77.5, firstSigma: 10.983737, averages: [52.5, 60, 67.5, 75, 82.5],
      lateSigma: { solo: [13.970096, 11.059614, 8.324476, 5.941312, 3.906095], dual: [18.043542, 14.323141, 10.876193, 7.788829, 4.651449] } },
    { first9: 85, firstSigma: 9.495319, averages: [60, 67.5, 75, 82.5, 90],
      lateSigma: { solo: [12.249832, 9.308136, 7.022538, 4.980578, 2.910449], dual: [15.875317, 12.682625, 9.363394, 6.402422, 3.084905] } },
    { first9: 95, firstSigma: 7.718492, averages: [67.5, 75.5, 83.5, 90.5, 97.5],
      lateSigma: { solo: [10.868833, 8.726738, 6.21653, 4.228156, 2.131602], dual: [15.174431, 11.738506, 8.643978, 5.796198, 2.352228] } },
    { first9: 105, firstSigma: 6.160392, averages: [75, 83.5, 92, 98.5, 105],
      lateSigma: { solo: [10.60534, 8.25512, 5.71, 3.882411, 1.751617], dual: [15.295542, 12.084567, 8.553403, 5.745301, 2.297079] } },
    { first9: 112.5, firstSigma: 5.259553, averages: [82.5, 90.5, 98.5, 104.25, 110],
      lateSigma: { solo: [10.124303, 7.892155, 5.431414, 3.740101, 1.812711], dual: [14.961959, 11.663233, 8.594639, 5.579848, 2.602903] } },
    { first9: 120, firstSigma: 4.475413, averages: [90, 97.5, 105, 110, 115],
      lateSigma: { solo: [9.766378, 7.640858, 5.295911, 3.917587, 2.090556], dual: [14.854253, 11.617493, 8.569522, 6.317784, 3.562597] } },
    { first9: 125, firstSigma: 4.018847, averages: [92.5, 101.25, 110, 113.75, 117.5],
      lateSigma: { solo: [10.210978, 7.689229, 5.121918, 4.055456, 2.807937], dual: [16.11956, 12.962364, 9.074886, 7.190221, 5.149779] } },
    { first9: 130, firstSigma: 3.629926, averages: [95, 105, 115, 117.5, 120],
      lateSigma: { solo: [10.550054, 7.906306, 4.893739, 4.169352, 3.377274], dual: [17.647183, 13.450663, 9.277839, 8.104973, 6.534187] } },
  ],
  uncalibratedCells: [],
};
