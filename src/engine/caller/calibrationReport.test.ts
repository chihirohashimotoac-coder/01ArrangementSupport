/**
 * 校正表と独立評価の結果が、いまのエンジン・依存・ハーネスに対応していることを確認する。
 * ハッシュが変わったら `npm run calibrate:caller` / `npm run audit:caller` をやり直す（結果を流用しない）。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { modelHashes } from '../../../scripts/caller/modelHash';
import { CALLER_CALIBRATION } from '../../data/callerCalibration.generated';

const report = JSON.parse(readFileSync('docs/reports/caller-calibration-audit.json', 'utf8')) as {
  modelVersion: string;
  hashes: { modelHash: string; dependencyHash: string; harnessHash: string };
  presetPass: boolean;
  failedCells: Array<[number, number]>;
  counts: { cappedLegs: number };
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

  it('プリセット全合格・打ち切り 0、未校正セルは評価の不合格セルと一致する', () => {
    expect(report.presetPass).toBe(true);
    expect(report.counts.cappedLegs).toBe(0);
    expect(CALLER_CALIBRATION.status).toBe('calibrated');
    expect(CALLER_CALIBRATION.uncalibratedCells.map((c) => [...c])).toEqual(report.failedCells);
  });
});
