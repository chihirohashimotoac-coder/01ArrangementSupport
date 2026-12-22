/**
 * 校正表と独立評価の結果が、いまのエンジン・依存・ハーネスに対応していることを確認する。
 * ハッシュが変わったら `npm run calibrate:caller` / `npm run audit:caller` をやり直す（結果を流用しない）。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EVAL, EVAL_TRIALS, readLedger, seedOverlap, tuningEntries } from '../../../scripts/caller/auditConfig';
import { modelHashes } from '../../../scripts/caller/modelHash';
import { CALLER_CALIBRATION } from '../../data/callerCalibration.generated';
import { CALLER_CALIBRATION_GATE } from '../../data/callerCalibrationGate.generated';
import { calibrationTableHash } from './ability';

const report = JSON.parse(readFileSync('docs/reports/caller-calibration-audit.json', 'utf8')) as {
  modelVersion: string;
  hashes: { modelHash: string; dependencyHash: string; harnessHash: string };
  presetPass: boolean;
  failedCells: Array<[number, number]>;
  counts: { cappedLegs: number };
  evaluation: { seeds: number[] };
};

describe('CALLER 校正の独立評価', () => {
  it('評価結果のハッシュがいまのエンジン・依存・ハーネスと一致する', () => {
    const now = modelHashes();
    expect({ ...report.hashes, version: report.modelVersion }).toMatchObject({
      modelHash: now.modelHash,
      dependencyHash: now.dependencyHash,
      harnessHash: now.harnessHash,
      version: CALLER_CALIBRATION.modelVersion,
    });
  });

  it('評価 seed は台帳で表の調整に関わった seed と試合 seed で重ならず、いまの表の評価として記録されている', () => {
    const ledger = readLedger(process.cwd());
    expect(EVAL.seeds).toEqual(report.evaluation.seeds);
    expect(seedOverlap(tuningEntries(ledger), EVAL.seeds, EVAL_TRIALS)).toEqual([]);
    // 最後の探索・再探索より後に、いまの評価 seed の評価が記録されている
    const lastFit = ledger.reduce((last, e, i) => (e.use === 'eval' ? last : i), -1);
    const after = ledger.slice(lastFit + 1).filter((e) => e.use === 'eval').map((e) => e.seed);
    expect(EVAL.seeds.every((seed) => after.includes(seed))).toBe(true);
    // 検査そのものの確認: 再探索を追記すると、それより前の評価 seed は調整に関わった扱いになり重なりが出る（監査 P1-7 Major 2・P1-8 Major 2）
    const refitted = [...ledger, { use: 'refit' as const, seed: 0x5eed0099, trials: 10, at: null }];
    expect(seedOverlap(tuningEntries(refitted), EVAL.seeds, EVAL_TRIALS)).toHaveLength(2 * EVAL_TRIALS);
    expect(seedOverlap(tuningEntries(ledger), [ledger[0].seed], 10)).toHaveLength(10);
  });

  it('プリセット全合格・打ち切り 0、未校正セルは評価の不合格セルと一致する', () => {
    expect(report.presetPass).toBe(true);
    expect(report.counts.cappedLegs).toBe(0);
    // 入力の許可（ゲート）は、いまの表を評価した結果そのもの
    expect(CALLER_CALIBRATION_GATE).toMatchObject({
      status: 'verified',
      modelVersion: CALLER_CALIBRATION.modelVersion,
      modelHash: modelHashes().modelHash,
      tableHash: calibrationTableHash(CALLER_CALIBRATION),
      dependencyHash: modelHashes().dependencyHash,
    });
    expect(CALLER_CALIBRATION_GATE.evalSeeds).toEqual(report.evaluation.seeds);
    expect(CALLER_CALIBRATION_GATE.uncalibratedCells.map((c) => [...c])).toEqual(report.failedCells);
  });
});
