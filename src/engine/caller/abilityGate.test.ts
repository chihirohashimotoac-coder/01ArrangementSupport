/**
 * 独立評価の合否（ゲート）と入力の許可。探索直後（unverified）はどのセルも許可しない。
 */
import { describe, expect, it, vi } from 'vitest';

const gate = vi.hoisted(() => ({
  modelVersion: 'caller-model-1',
  status: 'unverified' as 'unverified' | 'verified',
  modelHash: null,
  evalSeeds: [] as number[],
  uncalibratedCells: [] as Array<[number, number]>,
}));
vi.mock('../../data/callerCalibrationGate.generated', () => ({ CALLER_CALIBRATION_GATE: gate }));

const { cellOf, validateAbility } = await import('./ability');

describe('校正ゲートと入力の許可', () => {
  it('独立評価の前（unverified）は、プリセットも含めてどのセルも許可しない', () => {
    gate.status = 'unverified';
    expect(validateAbility({ first9: 70, average: 60 })).toBe('CELL_NOT_CALIBRATED');
  });

  it('verified でも、不合格セルは許可しない（ほかのセルは許可する）', () => {
    gate.status = 'verified';
    const cell = cellOf(70, 60)!;
    gate.uncalibratedCells = [[cell.row, cell.knot]];
    expect(validateAbility({ first9: 70, average: 60 })).toBe('CELL_NOT_CALIBRATED');
    expect(validateAbility({ first9: 130, average: 115 })).toBeNull();
    gate.uncalibratedCells = [];
    expect(validateAbility({ first9: 70, average: 60 })).toBeNull();
  });
});
