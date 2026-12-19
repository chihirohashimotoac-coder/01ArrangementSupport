/**
 * R11（入力・補間）: 実力別プリセット、直接入力の範囲・小数・非有限・未校正セル、補間の性質。
 */
import { describe, expect, it } from 'vitest';
import { CALLER_CALIBRATION } from '../../data/callerCalibration.generated';
import {
  CALLER_PRESETS,
  CALLER_RANGE_ROWS,
  DEFAULT_CALLER_PRESET_ID,
  KNOT_POSITIONS,
  averageAtPosition,
  averageBoundsFor,
  averagePositionOf,
  cellOf,
  sigmaForAbility,
  validateAbility,
} from './ability';

describe('実力別プリセットと候補範囲', () => {
  it('9 プリセット（First9 / 3DA）と初期値 中級 70 / 60', () => {
    expect(CALLER_PRESETS.map((p) => [p.labelJa, p.first9, p.average])).toEqual([
      ['入門', 20, 18], ['初心者', 30, 25], ['初級', 45, 39], ['初中級', 55, 48], ['中級', 70, 60],
      ['上級', 85, 75], ['競技上位', 105, 92], ['プロ相当', 120, 105], ['最上位', 130, 115],
    ]);
    expect(CALLER_PRESETS.find((p) => p.id === DEFAULT_CALLER_PRESET_ID)?.labelJa).toBe('中級');
  });

  it('プリセットはすべて校正済みで受け付ける', () => {
    for (const p of CALLER_PRESETS) expect(validateAbility(p)).toBeNull();
  });

  it('範囲表の行間は上下端を線形補間する（First9 < 3DA も一律には拒否しない）', () => {
    expect(averageBoundsFor(62.5)).toEqual({ low: 40, mid: 54, high: 67.5 });
    expect(averageBoundsFor(20)).toEqual({ low: 18, mid: 20, high: 25 });
    expect(validateAbility({ first9: 20, average: 25 })).toBeNull();
  });

  it('範囲外・桁・非有限は丸めずに拒否する', () => {
    expect(validateAbility({ first9: 19.9, average: 18 })).toBe('FIRST9_OUT_OF_RANGE');
    expect(validateAbility({ first9: 130.1, average: 115 })).toBe('FIRST9_OUT_OF_RANGE');
    expect(validateAbility({ first9: 70, average: 44.9 })).toBe('AVERAGE_OUT_OF_RANGE');
    expect(validateAbility({ first9: 70, average: 75.1 })).toBe('AVERAGE_OUT_OF_RANGE');
    expect(validateAbility({ first9: 130, average: 120.1 })).toBe('AVERAGE_OUT_OF_RANGE');
    expect(validateAbility({ first9: 70.05, average: 60 })).toBe('TOO_MANY_DECIMALS');
    expect(validateAbility({ first9: 70.000000001, average: 60 })).toBe('TOO_MANY_DECIMALS');
    expect(validateAbility({ first9: 70, average: 59.99999999 })).toBe('TOO_MANY_DECIMALS');
    expect(validateAbility({ first9: Number.NaN, average: 60 })).toBe('NOT_FINITE');
    expect(validateAbility({ first9: 70, average: Infinity })).toBe('NOT_FINITE');
    expect(validateAbility({ first9: 70.1, average: 60.3 })).toBeNull();
  });

  it('範囲の端ちょうどは受け付ける', () => {
    for (const [f9, low, , high] of CALLER_RANGE_ROWS) {
      expect(validateAbility({ first9: f9, average: low })).toBeNull();
      expect(validateAbility({ first9: f9, average: high })).toBeNull();
    }
  });
});

describe('校正表と補間', () => {
  it('校正表は検証済みの状態で、行・節点の数と単調性が整合する', () => {
    const rows = CALLER_CALIBRATION.rows;
    for (let i = 1; i < rows.length; i += 1) {
      expect(rows[i].first9).toBeGreaterThan(rows[i - 1].first9);
      // 上手いほど序盤 σ は小さい。
      expect(rows[i].firstSigma).toBeLessThan(rows[i - 1].firstSigma);
    }
    for (const row of rows) {
      expect(row.averages).toHaveLength(KNOT_POSITIONS.length);
      row.averages.forEach((a, k) => expect(a).toBeCloseTo(averageAtPosition(row.first9, KNOT_POSITIONS[k]), 6));
      for (const mode of ['solo', 'dual'] as const) {
        const late = row.lateSigma[mode];
        expect(late.every((s) => Number.isFinite(s) && s > 0)).toBe(true);
        // 3DA が高いほど後半 σ は小さい。
        for (let k = 1; k < late.length; k += 1) expect(late[k]).toBeLessThan(late[k - 1]);
      }
    }
  });

  it('節点ちょうどでは表の値そのもの、節点の間は両端の間に入る', () => {
    const row = CALLER_CALIBRATION.rows[8];
    const at = sigmaForAbility({ first9: row.first9, average: row.averages[2] }, 'solo');
    expect(at.firstSigma).toBeCloseTo(row.firstSigma, 9);
    expect(at.lateSigma).toBeCloseTo(row.lateSigma.solo[2], 9);
    const mid = sigmaForAbility({ first9: row.first9, average: (row.averages[2] + row.averages[3]) / 2 }, 'solo');
    expect(mid.lateSigma).toBeLessThan(row.lateSigma.solo[2]);
    expect(mid.lateSigma).toBeGreaterThan(row.lateSigma.solo[3]);
  });

  it('セルの位置: 正規化位置 0〜2 を 4 区間に分ける', () => {
    expect(averagePositionOf(70, 45)).toBe(0);
    expect(averagePositionOf(70, 60)).toBe(1);
    expect(averagePositionOf(70, 75)).toBe(2);
    expect(cellOf(70, 60)).toEqual({ row: 7, knot: 1 });
    expect(cellOf(70, 75)).toEqual({ row: 7, knot: 3 });
  });

  it('範囲外の σ 要求は例外（呼び出し側の検証漏れを隠さない）', () => {
    expect(() => sigmaForAbility({ first9: 10, average: 10 }, 'solo')).toThrow();
  });
});
