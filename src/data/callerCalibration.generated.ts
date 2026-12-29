/**
 * CALLER の校正表（自動生成・手編集禁止）。
 * 生成: npm run calibrate:caller（scripts/caller/）。
 * 探索 seed first=1592590337 late=1592590338、試行 First9=4000 / 単独=1500 Leg / 対戦=600 Bo3。合否は audit:caller の独立評価で判定する。 再探索: seed=1592590341 試行=8000 節点=late-10-1-solo/late-10-0-solo/late-10-2-solo/late-10-3-solo/late-10-1-dual/late-10-2-dual/late-10-4-solo/late-10-0-dual/late-10-3-dual/late-11-0-solo/late-11-1-solo/late-11-2-solo/late-10-4-dual/late-11-3-solo/late-11-0-dual/late-11-1-dual/late-11-4-solo/late-11-2-dual/late-12-0-solo/late-11-3-dual/late-12-1-solo/late-11-4-dual/late-12-2-solo/late-12-3-solo/late-12-0-dual/late-12-1-dual/late-12-4-solo/late-12-2-dual/late-13-0-solo/late-12-3-dual/late-13-1-solo/late-13-2-solo/late-12-4-dual/late-13-3-solo/late-13-0-dual/late-13-1-dual/late-13-2-dual/late-13-4-solo/late-13-3-dual/late-14-0-solo/late-14-1-solo/late-14-2-solo/late-13-4-dual/late-14-3-solo/late-14-0-dual/late-14-1-dual/late-14-4-solo/late-14-2-dual/late-15-0-solo/late-15-1-solo/late-14-3-dual/late-14-4-dual/late-15-2-solo/late-15-3-solo/late-15-0-dual/late-15-1-dual/late-15-4-solo/late-15-2-dual/late-16-0-solo/late-16-1-solo/late-15-3-dual/late-16-2-solo/late-15-4-dual/late-16-3-solo/late-16-0-dual/late-16-1-dual/late-16-4-solo/late-16-2-dual/late-16-3-dual/late-16-4-dual。
 *
 * - firstSigma: 1〜9 投目の散布幅 σ（mm）。First9 共通校正。
 * - averages: 3DA の節点（各行の下端・下端と中点の間・中点・中点と上端の間・上端）。
 * - lateSigma: 後半 σ（mm）。単独（solo）と同実力 2 人 Bo3（dual）を別々に校正。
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

export interface CallerCalibration {
  readonly modelVersion: string;
  readonly rows: readonly CallerCalibrationRow[];
}

export const CALLER_CALIBRATION: CallerCalibration = {
  modelVersion: 'caller-model-1',
  rows: [
    { first9: 20, firstSigma: 111.220365, averages: [18, 19, 20, 22.5, 25],
      lateSigma: { solo: [34.859842, 33.145375, 31.907687, 27.55987, 24.393548], dual: [48.210235, 44.948117, 41.999973, 37.07132, 33.035097] } },
    { first9: 25, firstSigma: 82.673186, averages: [18, 20.25, 22.5, 27.5, 32.5],
      lateSigma: { solo: [35.430787, 31.884203, 28.201506, 22.699435, 18.815252], dual: [48.669277, 42.743154, 38.347475, 29.357928, 22.664861] } },
    { first9: 30, firstSigma: 58.293292, averages: [18, 21.5, 25, 32.5, 40],
      lateSigma: { solo: [36.600885, 30.58959, 25.559904, 19.071706, 14.708423], dual: [50.17458, 41.53844, 34.826161, 24.235754, 17.221152] } },
    { first9: 37.5, firstSigma: 35.680884, averages: [21.5, 26.75, 32, 38.5, 45],
      lateSigma: { solo: [31.599808, 24.942632, 20.397574, 16.159906, 12.983772], dual: [43.14324, 33.392223, 26.167436, 19.825273, 15.191581] } },
    { first9: 45, firstSigma: 24.407055, averages: [25, 32, 39, 44.5, 50],
      lateSigma: { solo: [28.291463, 21.561771, 16.976195, 14.138071, 11.500747], dual: [37.926818, 28.343284, 21.124875, 17.227837, 13.778986] } },
    { first9: 50, firstSigma: 20.665647, averages: [30, 36.75, 43.5, 49.25, 55],
      lateSigma: { solo: [24.015491, 18.49267, 15.262101, 12.468034, 10.025893], dual: [31.632909, 24.424359, 18.76189, 15.008836, 11.95519] } },
    { first9: 55, firstSigma: 18.03274, averages: [35, 41.5, 48, 54, 60],
      lateSigma: { solo: [20.835674, 16.775076, 13.830056, 11.117459, 8.954058], dual: [27.222469, 21.073367, 16.829707, 13.473931, 10.540659] } },
    { first9: 62.5, firstSigma: 15.239268, averages: [40, 47, 54, 60.75, 67.5],
      lateSigma: { solo: [18.703682, 15.320344, 12.380765, 9.609709, 7.172698], dual: [23.832522, 19.103117, 15.261093, 11.638715, 8.535599] } },
    { first9: 70, firstSigma: 13.072399, averages: [45, 52.5, 60, 67.5, 75],
      lateSigma: { solo: [16.860679, 13.735676, 10.727811, 8.229233, 5.674036], dual: [22.314161, 17.325402, 13.549784, 10.082117, 6.756745] } },
    { first9: 77.5, firstSigma: 11.384941, averages: [52.5, 60, 67.5, 75, 82.5],
      lateSigma: { solo: [14.787449, 12.027984, 9.295544, 6.620919, 4.311845], dual: [19.163973, 15.253795, 11.637893, 8.323034, 5.028001] } },
    { first9: 85, firstSigma: 9.912357, averages: [60, 67.5, 75, 82.5, 90],
      lateSigma: { solo: [12.922726, 10.35883, 7.820527, 5.505388, 3.270925], dual: [16.952664, 13.461049, 10.155709, 6.869382, 3.542905] } },
    { first9: 95, firstSigma: 8.275835, averages: [67.5, 75.5, 83.5, 90.5, 97.5],
      lateSigma: { solo: [11.836512, 9.231066, 6.715234, 4.530398, 2.297932], dual: [15.943092, 12.458983, 9.020572, 5.959313, 2.54351] } },
    { first9: 105, firstSigma: 6.832607, averages: [75, 83.5, 92, 98.5, 105],
      lateSigma: { solo: [11.127479, 8.441596, 5.886606, 3.851002, 1.497559], dual: [15.63047, 12.100938, 8.478466, 5.490558, 2.001485] } },
    { first9: 112.5, firstSigma: 5.91298, averages: [82.5, 90.5, 98.5, 104.25, 110],
      lateSigma: { solo: [10.131158, 7.743982, 5.289905, 3.427367, 1.242063], dual: [14.97209, 11.679034, 8.274944, 5.497369, 2.304319] } },
    { first9: 120, firstSigma: 5.096549, averages: [90, 97.5, 105, 110, 115],
      lateSigma: { solo: [9.667717, 7.361622, 4.945945, 3.321153, 1.294138], dual: [14.909658, 11.936346, 8.482952, 5.95647, 3.065522] } },
    { first9: 125, firstSigma: 4.631153, averages: [92.5, 101.25, 110, 113.75, 117.5],
      lateSigma: { solo: [10.032842, 7.393197, 4.57445, 3.307907, 1.752997], dual: [15.951319, 12.484427, 8.492424, 6.509205, 4.237638] } },
    { first9: 130, firstSigma: 4.198579, averages: [95, 105, 115, 117.5, 120],
      lateSigma: { solo: [10.744643, 7.705531, 4.329438, 3.449496, 2.394568], dual: [17.274885, 13.27878, 8.682351, 7.268113, 5.730078] } },
  ],
};
