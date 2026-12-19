/**
 * 独立評価の合否（ゲート）と入力の許可。探索直後（unverified）はどのセルも許可しない。
 */
import { describe, expect, it, vi } from 'vitest';

const gate = vi.hoisted(() => ({
  modelVersion: 'caller-model-1',
  status: 'unverified' as 'unverified' | 'verified',
  modelHash: null,
  tableHash: null as string | null,
  evalSeeds: [] as number[],
  uncalibratedCells: [] as Array<[number, number]>,
}));
vi.mock('../../data/callerCalibrationGate.generated', () => ({ CALLER_CALIBRATION_GATE: gate }));

const { calibrationTableHash, cellOf, validateAbility } = await import('./ability');
const { CALLER_CALIBRATION } = await import('../../data/callerCalibration.generated');
const { createMatch, restoreMatch, serializeMatch } = await import('./match');

describe('校正ゲートと入力の許可', () => {
  it('独立評価の前（unverified）は、プリセットも含めてどのセルも許可しない', () => {
    gate.status = 'unverified';
    expect(validateAbility({ first9: 70, average: 60 })).toBe('CELL_NOT_CALIBRATED');
  });

  it('verified でも、評価した表といまの表が違えば（表の書き換えが途中で止まった等）どのセルも許可しない', () => {
    gate.status = 'verified';
    gate.tableHash = 'not-this-table';
    expect(validateAbility({ first9: 70, average: 60 })).toBe('CELL_NOT_CALIBRATED');
    expect(validateAbility({ first9: 130, average: 115 })).toBe('CELL_NOT_CALIBRATED');
    gate.tableHash = calibrationTableHash(CALLER_CALIBRATION);
    expect(validateAbility({ first9: 70, average: 60 })).toBeNull();
    // 表の値が 1 か所でも違えばハッシュが変わる
    const edited = JSON.parse(JSON.stringify(CALLER_CALIBRATION));
    edited.rows[4].firstSigma += 1e-6;
    expect(calibrationTableHash(edited)).not.toBe(gate.tableHash);
  });

  it('verified でも、不合格セルは許可しない（ほかのセルは許可する）', () => {
    gate.status = 'verified';
    gate.tableHash = calibrationTableHash(CALLER_CALIBRATION);
    const cell = cellOf(70, 60)!;
    gate.uncalibratedCells = [[cell.row, cell.knot]];
    expect(validateAbility({ first9: 70, average: 60 })).toBe('CELL_NOT_CALIBRATED');
    expect(validateAbility({ first9: 130, average: 115 })).toBeNull();
    gate.uncalibratedCells = [];
    expect(validateAbility({ first9: 70, average: 60 })).toBeNull();
  });

  it('保存後の再評価でそのセルだけ不合格になった試合は、壊れたデータではなく MODEL_MISMATCH として保留する', () => {
    gate.status = 'verified';
    gate.tableHash = calibrationTableHash(CALLER_CALIBRATION);
    gate.uncalibratedCells = [];
    const saved = JSON.parse(serializeMatch(createMatch({ players: [{ ability: { first9: 70, average: 60 } }], bestOf: 1 }, 3)));
    expect(restoreMatch(saved).ok).toBe(true);
    const cell = cellOf(70, 60)!;
    gate.uncalibratedCells = [[cell.row, cell.knot]];
    expect(restoreMatch(saved)).toEqual({ ok: false, error: 'MODEL_MISMATCH' });
    gate.uncalibratedCells = [];
  });
});
