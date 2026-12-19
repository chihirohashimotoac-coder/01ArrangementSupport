/**
 * 校正表と独立評価の結果が、いまのエンジン・依存・ハーネスに対応していることを確認する。
 * ハッシュが変わったら `npm run calibrate:caller` / `npm run audit:caller` をやり直す（結果を流用しない）。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EVAL, seedOverlap } from '../../../scripts/caller/auditConfig';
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

  it('評価 seed は表の調整に関わった seed（探索・再探索・判断に使った評価）と試合 seed で重ならない', () => {
    expect(CALLER_CALIBRATION.search.length).toBeGreaterThan(0);
    expect(EVAL.seeds).toEqual(report.evaluation.seeds);
    expect(seedOverlap(CALLER_CALIBRATION.search, EVAL.seeds, Math.max(EVAL.soloTrials, EVAL.dualTrials))).toEqual([]);
    // 検査そのものの確認: 探索 seed を評価に使えば重なりが出る（監査 P1-7 Major 2 の再現）
    expect(seedOverlap(CALLER_CALIBRATION.search, [CALLER_CALIBRATION.search[0].seed], 10)).toHaveLength(10);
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
