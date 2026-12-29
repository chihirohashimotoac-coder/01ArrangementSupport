import { describe, expect, it } from 'vitest';
import { measure, scatterStats } from '../../../scripts/lib/simulationHarness';
import {
  MAX_MISS_LEVELS,
  MAX_PPR,
  MISS_DIRECTIONS,
  SIGMA_ANCHORS,
  TRANSITION_DARTS,
  FIRST9_SIGMA_ANCHORS,
  averageCapFor,
  clampPpr,
  effectiveAveragePpr,
  lateSigma,
  scatterProfile,
  sigmaForDart,
  sigmaForFirst9Ppr,
  sigmaForPpr,
} from './accuracy';

describe('PPR → 散布幅 σ', () => {
  it('PPR が高いほど σ は小さい（どの方向でも・どちらの表でも単調）', () => {
    const violations: string[] = [];
    for (const direction of MISS_DIRECTIONS) {
      for (let ppr = 0; ppr < MAX_PPR; ppr += 1) {
        if (sigmaForPpr(ppr + 1, direction) > sigmaForPpr(ppr, direction)) {
          violations.push(`全体 ${direction} ${ppr} → ${ppr + 1}`);
        }
        if (sigmaForFirst9Ppr(ppr + 1, direction) > sigmaForFirst9Ppr(ppr, direction)) {
          violations.push(`First9 ${direction} ${ppr} → ${ppr + 1}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('167 でだけ σ = 0 になり、166 では 0 にならない', () => {
    for (const direction of MISS_DIRECTIONS) {
      expect(sigmaForPpr(MAX_PPR, direction)).toBe(0);
      expect(sigmaForPpr(166, direction)).toBeGreaterThan(0);
      expect(sigmaForFirst9Ppr(MAX_PPR, direction)).toBe(0);
      expect(sigmaForFirst9Ppr(166, direction)).toBeGreaterThan(0);
    }
  });

  it('167 を超える入力・負の入力は範囲へ丸める', () => {
    expect(clampPpr(300)).toBe(MAX_PPR);
    expect(clampPpr(-10)).toBe(0);
    expect(clampPpr(Number.NaN)).toBe(0);
    expect(sigmaForPpr(500)).toBe(0);
  });

  it('アンカー表はどの方向も 167 で終わる', () => {
    for (const direction of MISS_DIRECTIONS) {
      for (const anchors of [SIGMA_ANCHORS[direction], FIRST9_SIGMA_ANCHORS[direction]]) {
        expect(anchors[anchors.length - 1]).toEqual({ ppr: MAX_PPR, sigma: 0 });
      }
    }
  });

  it('アンカー点では表の値をそのまま返す', () => {
    const wrong: string[] = [];
    for (const direction of MISS_DIRECTIONS) {
      for (const anchor of SIGMA_ANCHORS[direction]) {
        const value = sigmaForPpr(anchor.ppr, direction);
        if (Math.abs(value - anchor.sigma) > 1e-9) {
          wrong.push(`全体 ${direction} ${anchor.ppr}: ${value} !== ${anchor.sigma}`);
        }
      }
      for (const anchor of FIRST9_SIGMA_ANCHORS[direction]) {
        const value = sigmaForFirst9Ppr(anchor.ppr, direction);
        if (Math.abs(value - anchor.sigma) > 1e-9) {
          wrong.push(`First9 ${direction} ${anchor.ppr}: ${value} !== ${anchor.sigma}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('同じ PPR でも First9 用の σ のほうが大きい（純粋な得点投げのぶん）', () => {
    const wrong: string[] = [];
    for (const direction of MISS_DIRECTIONS) {
      for (const ppr of [40, 60, 80, 100, 120]) {
        if (sigmaForFirst9Ppr(ppr, direction) <= sigmaForPpr(ppr, direction)) {
          wrong.push(`${direction} ${ppr}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('投数で σ を分ける（着弾モデル v3 / 案 3\'）', () => {
  it('1〜9 投目は First9 の σ、10 投目から数投かけて後半の σ へ移る', () => {
    for (const direction of MISS_DIRECTIONS) {
      for (let dart = 1; dart <= 9; dart += 1) {
        expect(sigmaForDart(60, 60, dart, direction)).toBeCloseTo(sigmaForFirst9Ppr(60, direction), 10);
      }
      const early = sigmaForFirst9Ppr(60, direction);
      const late = lateSigma(60, 60, direction);
      const step = (late - early) / TRANSITION_DARTS;
      expect(sigmaForDart(60, 60, 10, direction)).toBeCloseTo(early + step, 8);
      expect(sigmaForDart(60, 60, 9 + TRANSITION_DARTS, direction)).toBeCloseTo(late, 10);
      expect(sigmaForDart(60, 60, 200, direction)).toBeCloseTo(late, 10);
    }
  });

  it('FIRST 9 60 / AVERAGE 60 のように序盤より後半が良い設定も、上限で丸めずに投げる', () => {
    for (const direction of MISS_DIRECTIONS) {
      expect(effectiveAveragePpr(60, 60, direction)).toBe(60);
      expect(effectiveAveragePpr(55, 60, direction)).toBe(60);
      // 後半の σ は序盤の σ より小さい（精度が高い）。
      expect(lateSigma(60, 60, direction)).toBeLessThan(sigmaForFirst9Ppr(60, direction));
    }
  });

  it('0〜167 の First9 × Average の全組み合わせで、σ は有限で 0 以上', () => {
    const violations: string[] = [];
    for (const direction of MISS_DIRECTIONS) {
      for (let first9 = 0; first9 <= MAX_PPR; first9 += 1) {
        for (let average = 0; average <= MAX_PPR; average += 1) {
          for (const dart of [1, 12, 30]) {
            const sigma = sigmaForDart(first9, average, dart, direction);
            if (!Number.isFinite(sigma) || sigma < 0) violations.push(`${direction} ${first9}/${average}/${dart}: ${sigma}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('同じ First9 なら、Average が高いほど後半の σ は小さい（単調）', () => {
    const violations: string[] = [];
    for (const direction of MISS_DIRECTIONS) {
      for (let first9 = 0; first9 <= MAX_PPR; first9 += 5) {
        for (let average = 0; average < MAX_PPR; average += 1) {
          if (lateSigma(first9, average + 1, direction) > lateSigma(first9, average, direction) + 1e-9) {
            violations.push(`${direction} ${first9}/${average}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('後半を狙いどおりにしても届かない Average だけは、届く上限として投げる（First9 20 / Average 150）', () => {
    const cap = averageCapFor(20, 'even');
    expect(cap).toBeLessThan(150);
    expect(effectiveAveragePpr(20, 150, 'even')).toBeCloseTo(cap, 10);
    expect(lateSigma(20, 150, 'even')).toBe(0);
  });

  it('First9 と Average がどちらも 167 のときだけ、ゲーム全体で σ = 0', () => {
    for (const dart of [1, 9, 10, 40]) expect(sigmaForDart(MAX_PPR, MAX_PPR, dart, 'even')).toBe(0);
    // Average だけ 167 にしても、序盤は First9 の精度。
    expect(sigmaForDart(20, MAX_PPR, 5, 'even')).toBeGreaterThan(0);
    // First9 だけ 167 なら、序盤だけ 100%。
    expect(sigmaForDart(MAX_PPR, 60, 5, 'even')).toBe(0);
    expect(sigmaForDart(MAX_PPR, 60, 20, 'even')).toBeGreaterThan(0);
  });

  it('First9 160 超は 167 の境界（上限 167）へ向かって補間する（公開前点検 M-1）', () => {
    const violations: string[] = [];
    for (const direction of MISS_DIRECTIONS) {
      for (let average = 0; average <= MAX_PPR; average += 1) {
        const sigma = sigmaForDart(MAX_PPR, average, 20, direction);
        if (average < MAX_PPR ? !(sigma > 0) : sigma !== 0) violations.push(`${direction} 167/${average}: ${sigma}`);
        // 160 のすぐ上で飛ばない。
        const jump = lateSigma(160.001, average, direction) - lateSigma(160, average, direction);
        if (Math.abs(jump) > 0.01) violations.push(`${direction} 160/${average}: ${jump} 飛ぶ`);
        // 167 未満の First9 は、Average をいくら上げても全投 σ = 0 にはならない。
        for (const first9 of [161, 164, 166]) {
          if (!(lateSigma(first9, average, direction) > 0)) violations.push(`${direction} ${first9}/${average}: 0`);
        }
      }
      for (let first9 = 160; first9 < MAX_PPR; first9 += 1) {
        if (averageCapFor(first9 + 1, direction) <= averageCapFor(first9, direction)) violations.push(`${direction} 上限 ${first9}`);
      }
      expect(averageCapFor(MAX_PPR, direction)).toBe(MAX_PPR);
    }
    expect(violations).toEqual([]);
  });

  it('設定した First9 PPR が、実測の First9 PPR とおおむね一致する', () => {
    const deviations: string[] = [];
    for (const ppr of [40, 60, 100]) {
      const sigma = sigmaForFirst9Ppr(ppr);
      const result = measure(
        {
          startScore: 501,
          first9Sigma: sigma,
          lateSigma: sigma,
          direction: 'even',
          maxMiss: 'medium',
        },
        400,
        20260916,
      );
      if (Math.abs(result.first9Ppr - ppr) > 6) {
        deviations.push(`First9 ${ppr} → 実測 ${result.first9Ppr.toFixed(1)}`);
      }
    }
    expect(deviations).toEqual([]);
  }, 30000);
});

describe('ブレ方向と最大ブレ', () => {
  it('縦ブレは σY > σX、横ブレは σX > σY、均等は同じ', () => {
    const vertical = scatterProfile(10, 'vertical', 'medium');
    const horizontal = scatterProfile(10, 'horizontal', 'medium');
    const even = scatterProfile(10, 'even', 'medium');
    expect(vertical.sigmaY).toBeGreaterThan(vertical.sigmaX);
    expect(horizontal.sigmaX).toBeGreaterThan(horizontal.sigmaY);
    expect(even.sigmaX).toBeCloseTo(even.sigmaY, 10);
  });

  it('方向を変えても散布の面積（σx·σy）は変わらない', () => {
    const areas = MISS_DIRECTIONS.map((direction) => {
      const profile = scatterProfile(10, direction, 'medium');
      return profile.sigmaX * profile.sigmaY;
    });
    for (const area of areas) expect(area).toBeCloseTo(100, 8);
  });

  it('最大ブレを上げても通常成分は変わらず、大ミスの確率と幅だけが増える', () => {
    const profiles = MAX_MISS_LEVELS.map((level) => scatterProfile(10, 'even', level));
    for (const profile of profiles) expect(profile.sigmaX).toBeCloseTo(10, 10);
    for (let i = 1; i < profiles.length; i += 1) {
      expect(profiles[i].outlierRate).toBeGreaterThan(profiles[i - 1].outlierRate);
      expect(profiles[i].outlierScale).toBeGreaterThan(profiles[i - 1].outlierScale);
    }
  });

  it('σ = 0 なら散布はまったく生じない', () => {
    const profile = scatterProfile(0, 'vertical', 'large');
    expect(profile.sigmaX).toBe(0);
    expect(profile.sigmaY).toBe(0);
  });
});

/*
 * ここから先は実際に大量に投げて確かめる。
 * 本格的な監査は `npm run audit:simulation` にあり、ここには
 * 「代表ケースがモデルの前提を満たしているか」だけを高速に置く。
 */
describe('着弾分布（代表ケース）', () => {
  const SAMPLES = 20000;

  it('ブレ方向が実際の座標分布へ反映される', () => {
    const sigma = sigmaForPpr(60);
    const vertical = scatterStats('T20', sigma, 'vertical', 'medium', SAMPLES);
    const horizontal = scatterStats('T20', sigma, 'horizontal', 'medium', SAMPLES);
    const even = scatterStats('T20', sigma, 'even', 'medium', SAMPLES);
    expect(vertical.sdY).toBeGreaterThan(vertical.sdX * 1.2);
    expect(horizontal.sdX).toBeGreaterThan(horizontal.sdY * 1.2);
    expect(Math.abs(even.sdX - even.sdY) / even.sdX).toBeLessThan(0.1);
  });

  it('PPR が高いほど散布は小さくなる', () => {
    const violations: string[] = [];
    let previous = Number.POSITIVE_INFINITY;
    for (const ppr of [40, 60, 80, 100, 120, 150, MAX_PPR]) {
      const stats = scatterStats('T20', sigmaForPpr(ppr), 'even', 'medium', SAMPLES);
      if (stats.meanRadius > previous) violations.push(`PPR ${ppr}`);
      previous = stats.meanRadius;
    }
    expect(violations).toEqual([]);
  });

  it('最大ブレを上げると外れ値と OUT BOARD が増える', () => {
    const sigma = sigmaForPpr(60);
    const small = scatterStats('T20', sigma, 'even', 'small', SAMPLES);
    const medium = scatterStats('T20', sigma, 'even', 'medium', SAMPLES);
    const large = scatterStats('T20', sigma, 'even', 'large', SAMPLES);
    expect(medium.outlierRate).toBeGreaterThan(small.outlierRate);
    expect(large.outlierRate).toBeGreaterThan(medium.outlierRate);
    expect(large.outBoardRate).toBeGreaterThan(small.outBoardRate);
  });

  it('Average 167 は狙い通り 100%、166 は着弾がばらつく', () => {
    const perfect = scatterStats('T20', sigmaForPpr(MAX_PPR), 'even', 'large', 2000);
    expect(perfect.hitRate).toBe(1);
    expect(perfect.meanRadius).toBe(0);
    const almost = scatterStats('T20', sigmaForPpr(166), 'even', 'medium', 2000);
    expect(almost.meanRadius).toBeGreaterThan(0);
  });

  it('BULL とダブルも、確率表ではなく座標から自然に判定される', () => {
    const sigma = sigmaForPpr(60);
    const bull = scatterStats('BULL', sigma, 'even', 'medium', SAMPLES);
    expect(bull.hitRate).toBeGreaterThan(0);
    expect(bull.hitRate).toBeLessThan(1);
    const double = scatterStats('D16', sigma, 'even', 'medium', SAMPLES);
    expect(double.hitRate).toBeGreaterThan(0);
    expect(double.hitRate).toBeLessThan(1);
    // ダブルを狙えば、外れたぶんの一部は必ず盤外へ出る。
    expect(double.outBoardRate).toBeGreaterThan(0);
  });
});

describe('PPR キャリブレーション（固定戦略の 501）', () => {
  /*
   * 設定 PPR とシミュレーション結果が大きく乖離しないことの回帰テスト。
   * 本数を絞った高速版で、全面的な監査は `npm run audit:simulation`。
   */
  const TOLERANCE = 6;

  it(
    '設定 Average に対して、実測 PPR が ±6 に収まる',
    () => {
      const deviations: string[] = [];
      for (const ppr of [40, 60, 100, 150]) {
        const sigma = sigmaForPpr(ppr);
        const result = measure(
          {
            startScore: 501,
            first9Sigma: sigma,
            lateSigma: sigma,
            direction: 'even',
            maxMiss: 'medium',
          },
          400,
          20260916,
        );
        if (Math.abs(result.ppr - ppr) > TOLERANCE) {
          deviations.push(`Average ${ppr} → 実測 ${result.ppr.toFixed(1)}`);
        }
      }
      expect(deviations).toEqual([]);
    },
    30000,
  );

  it(
    'ブレ方向・最大ブレを変えても、実測 PPR は大きく動かない',
    () => {
      const deviations: string[] = [];
      const ppr = 60;
      for (const direction of MISS_DIRECTIONS) {
        for (const maxMiss of MAX_MISS_LEVELS) {
          const sigma = sigmaForPpr(ppr, direction);
          const result = measure(
            {
              startScore: 501,
              first9Sigma: sigma,
              lateSigma: sigma,
              direction,
              maxMiss,
            },
            300,
            4242,
          );
          if (Math.abs(result.ppr - ppr) > TOLERANCE) {
            deviations.push(`${direction}/${maxMiss} → ${result.ppr.toFixed(1)}`);
          }
        }
      }
      expect(deviations).toEqual([]);
    },
    30000,
  );

  it(
    '実際の設定（First9 60 / Average 60）で投げると、First9 も Average も設定に近い（着弾モデル v3）',
    () => {
      const result = measure(
        {
          startScore: 501,
          first9Sigma: sigmaForFirst9Ppr(60),
          lateSigma: lateSigma(60, 60),
          direction: 'even',
          maxMiss: 'medium',
        },
        400,
        20260916,
      );
      expect(Math.abs(result.first9Ppr - 60)).toBeLessThanOrEqual(TOLERANCE);
      expect(Math.abs(result.ppr - 60)).toBeLessThanOrEqual(TOLERANCE);
    },
    30000,
  );

  it(
    'Average 167 は 9 ダーツで上がりきる',
    () => {
      const result = measure(
        {
          startScore: 501,
          first9Sigma: 0,
          lateSigma: 0,
          direction: 'even',
          maxMiss: 'medium',
        },
        20,
        7,
      );
      expect(result.averageDarts).toBe(9);
      expect(result.ppr).toBeCloseTo(MAX_PPR, 6);
      expect(result.checkoutRate).toBe(1);
    },
    30000,
  );
});
