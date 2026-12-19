/**
 * CALLER の校正表（自動生成・手編集禁止）。
 * 生成: npm run calibrate:caller（scripts/caller/）。
 * 探索 seed first=1592590337 late=1592590338、試行 First9=4000 / 単独=1500 Leg / 対戦=600 Bo3。合否は audit:caller の独立評価で判定する。 再探索: seed=1592590339 試行=8000 節点=late-14-2-solo/late-14-1-solo/late-14-0-solo/late-15-0-solo/late-15-2-solo/late-15-1-solo/late-16-1-solo/late-16-0-solo/late-16-2-solo；seed=1592590340 試行=8000 節点=late-12-3-solo/late-12-2-solo/late-12-1-solo/late-12-0-solo/late-12-4-solo/late-13-0-solo/late-13-2-solo/late-13-1-solo/late-13-3-solo/late-13-4-solo/late-14-1-solo/late-14-0-solo/late-14-2-solo/late-14-3-solo/late-14-4-solo/late-15-0-solo/late-15-1-solo/late-15-2-solo/late-15-3-solo/late-15-4-solo/late-16-0-solo/late-16-1-solo/late-16-2-solo/late-16-3-solo/late-16-4-solo。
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
  modelVersion: 'caller-model-1',
  rows: [
    { first9: 20, firstSigma: 111.710797, averages: [18, 19, 20, 22.5, 25],
      lateSigma: { solo: [32.053286, 30.189397, 28.749032, 25.375363, 22.293402], dual: [43.057171, 40.443755, 38.514145, 33.628361, 29.285194] } },
    { first9: 25, firstSigma: 82.589286, averages: [18, 20.25, 22.5, 27.5, 32.5],
      lateSigma: { solo: [32.424264, 28.188514, 25.341033, 20.886043, 17.033182], dual: [44.238916, 39.676135, 34.457899, 26.848545, 20.854231] } },
    { first9: 30, firstSigma: 58.194728, averages: [18, 21.5, 25, 32.5, 40],
      lateSigma: { solo: [32.402324, 27.375485, 23.677731, 17.18373, 13.189739], dual: [44.750928, 37.274708, 31.251414, 22.194218, 15.899124] } },
    { first9: 37.5, firstSigma: 35.524238, averages: [21.5, 26.75, 32, 38.5, 45],
      lateSigma: { solo: [28.606859, 22.427882, 18.415705, 14.678932, 11.80186], dual: [38.925, 30.620803, 24.093299, 18.27857, 13.911895] } },
    { first9: 45, firstSigma: 24.365787, averages: [25, 32, 39, 44.5, 50],
      lateSigma: { solo: [25.803277, 19.559245, 15.736755, 12.982232, 10.418513], dual: [35.348668, 25.85054, 19.542813, 15.776623, 12.842333] } },
    { first9: 50, firstSigma: 20.588853, averages: [30, 36.75, 43.5, 49.25, 55],
      lateSigma: { solo: [22.096963, 17.458695, 13.910406, 11.371492, 9.051757], dual: [29.007506, 22.306456, 17.498354, 13.998053, 11.210601] } },
    { first9: 55, firstSigma: 17.917151, averages: [35, 41.5, 48, 54, 60],
      lateSigma: { solo: [18.951828, 15.603039, 12.402065, 10.098599, 7.741326], dual: [25.132663, 19.680789, 15.738853, 12.372387, 9.581144] } },
    { first9: 62.5, firstSigma: 15.049622, averages: [40, 47, 54, 60.75, 67.5],
      lateSigma: { solo: [17.361606, 14.327323, 10.99026, 8.501603, 6.337021], dual: [22.454337, 17.804545, 13.853109, 10.672749, 7.753354] } },
    { first9: 70, firstSigma: 12.779302, averages: [45, 52.5, 60, 67.5, 75],
      lateSigma: { solo: [15.73583, 12.68122, 9.924395, 7.444767, 4.972411], dual: [20.420665, 16.334563, 12.535027, 9.377703, 6.100246] } },
    { first9: 77.5, firstSigma: 10.98002, averages: [52.5, 60, 67.5, 75, 82.5],
      lateSigma: { solo: [14.055463, 10.96272, 8.29635, 5.997883, 3.919338], dual: [18.006938, 14.518367, 10.957478, 7.794103, 4.530262] } },
    { first9: 85, firstSigma: 9.495319, averages: [60, 67.5, 75, 82.5, 90],
      lateSigma: { solo: [12.216709, 9.245342, 6.961012, 4.977208, 2.881047], dual: [15.939925, 12.648331, 9.395138, 6.402422, 2.909464] } },
    { first9: 95, firstSigma: 7.718492, averages: [67.5, 75.5, 83.5, 90.5, 97.5],
      lateSigma: { solo: [10.905681, 8.667866, 6.296998, 4.202476, 2.068351], dual: [15.298192, 11.810237, 8.597296, 5.652833, 2.269335] } },
    { first9: 105, firstSigma: 6.156223, averages: [75, 83.5, 92, 98.5, 105],
      lateSigma: { solo: [10.79364, 8.26071, 5.725481, 3.765933, 1.552261], dual: [15.254183, 12.09275, 8.444101, 5.52785, 2.167176] } },
    { first9: 112.5, firstSigma: 5.25066, averages: [82.5, 90.5, 98.5, 104.25, 110],
      lateSigma: { solo: [9.9679, 7.603736, 5.300658, 3.562191, 1.441024], dual: [14.75078, 11.894446, 8.393412, 5.538455, 2.590599] } },
    { first9: 120, firstSigma: 4.463311, averages: [90, 97.5, 105, 110, 115],
      lateSigma: { solo: [9.447759, 7.351663, 5.150954, 3.536946, 1.601164], dual: [14.829137, 11.807768, 8.792809, 6.339203, 3.372522] } },
    { first9: 125, firstSigma: 3.999849, averages: [92.5, 101.25, 110, 113.75, 117.5],
      lateSigma: { solo: [9.971907, 7.555087, 4.951468, 3.71887, 2.326282], dual: [15.902804, 12.633194, 8.737327, 7.060004, 4.861841] } },
    { first9: 130, firstSigma: 3.611544, averages: [95, 105, 115, 117.5, 120],
      lateSigma: { solo: [10.686616, 7.927742, 4.844302, 3.952251, 3.034718], dual: [17.623308, 13.569547, 9.140699, 7.856494, 6.303923] } },
  ],
  search: [
    { use: 'fit', seed: 0x5eed0001, trials: 4000 },
    { use: 'fit', seed: 0x5eed0002, trials: 1500 },
    { use: 'consulted-eval', seed: 0xe7a10001, trials: 2000 },
    { use: 'consulted-eval', seed: 0xe7a10002, trials: 2000 },
    { use: 'consulted-eval', seed: 0xe7a20001, trials: 2000 },
    { use: 'consulted-eval', seed: 0xe7a20002, trials: 2000 },
    { use: 'refit', seed: 0x5eed0003, trials: 8000 },
    { use: 'consulted-eval', seed: 0xe7a30001, trials: 2000 },
    { use: 'consulted-eval', seed: 0xe7a30002, trials: 2000 },
    { use: 'refit', seed: 0x5eed0004, trials: 8000 },
  ],
};
