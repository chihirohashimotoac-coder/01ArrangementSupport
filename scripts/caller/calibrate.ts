/**
 * CALLER の校正（オフライン専用）。
 *
 *   npm run calibrate:caller            … 全節点を校正し、校正表を書き出す
 *   npm run calibrate:caller -- --rows=0,1  … 指定行だけ（診断用）
 *
 * 1. First9 共通校正: 各行の序盤 σ を、単独の序盤 3 ビジットの First9 が行の値になるよう二分探索。
 * 2. 後半 σ: 各行 × 3DA 節点 × モード（単独 1 Leg / 同実力 2 人 Bo3）で 3DA が節点の値になるよう二分探索。
 * 探索は共通乱数（同じ探索 seed）で行う。評価は別の seed で audit.ts が行う（探索値を合格扱いしない）。
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { runPool } from './pool';
import type { FitResult, Task } from './tasks';
import { CALIBRATION_FIRST9_ROWS } from './grid';
import { writeCalibrationTable, type TableRow } from './writeTable';
import { averageAtPosition, KNOT_POSITIONS } from '../../src/engine/caller/ability';
import { sigmaForFirst9Ppr, sigmaForPpr } from '../../src/engine/simulation/accuracy';

export const MODEL_VERSION = 'caller-model-1';
export const FIT = { firstSeed: 0x5eed0001, lateSeed: 0x5eed0002, firstTrials: 4000, soloTrials: 1500, dualTrials: 600, iterations: 11 };

async function main() {
  const started = Date.now();
  const rows = CALIBRATION_FIRST9_ROWS;
  const firstTasks: Task[] = rows.map((first9, r) => ({
    kind: 'fit-first', id: `first-${r}`, first9, average: averageAtPosition(first9, 1), guess: sigmaForFirst9Ppr(first9),
    seed: FIT.firstSeed, trials: FIT.firstTrials, iterations: FIT.iterations + 1,
  }));
  const log = (t: Task, res: FitResult, ms: number, done: number, total: number) =>
    console.log(`[${done}/${total}] ${t.id} ${res.status} sigma=${res.sigma.toFixed(4)} value=${res.value.toFixed(3)} ${ms}ms`);
  const first = await runPool<FitResult>(firstTasks, { onDone: (t, r, ms, d) => log(t, r, ms, d, firstTasks.length) });
  const lateTasks: Task[] = [];
  rows.forEach((first9, r) => {
    const firstSigma = first.get(`first-${r}`)!.sigma;
    KNOT_POSITIONS.forEach((u, k) => {
      const average = averageAtPosition(first9, u);
      for (const mode of ['solo', 'dual'] as const) {
        lateTasks.push({
          kind: 'fit-late', id: `late-${r}-${k}-${mode}`, mode, first9, average, firstSigma, guess: sigmaForPpr(average),
          seed: FIT.lateSeed, trials: mode === 'solo' ? FIT.soloTrials : FIT.dualTrials, iterations: FIT.iterations,
        });
      }
    });
  });
  // 重い作業（低い 3DA）から先に配る。
  lateTasks.sort((a, b) => (a as { average: number }).average - (b as { average: number }).average);
  const late = await runPool<FitResult>(lateTasks, { onDone: (t, r, ms, d) => log(t, r, ms, d, lateTasks.length) });
  const table: TableRow[] = rows.map((first9, r) => ({
    first9,
    firstSigma: first.get(`first-${r}`)!.sigma,
    averages: KNOT_POSITIONS.map((u) => averageAtPosition(first9, u)),
    lateSigma: {
      solo: KNOT_POSITIONS.map((_, k) => late.get(`late-${r}-${k}-solo`)!.sigma),
      dual: KNOT_POSITIONS.map((_, k) => late.get(`late-${r}-${k}-dual`)!.sigma),
    },
  }));
  const failed = [...first.entries(), ...late.entries()].filter(([, v]) => v.status !== 'fit').map(([k]) => k);
  writeCalibrationTable({
    modelVersion: MODEL_VERSION,
    status: 'calibrated',
    rows: table,
    uncalibratedCells: [],
    note: `探索 seed first=${FIT.firstSeed} late=${FIT.lateSeed}、試行 First9=${FIT.firstTrials} / 単独=${FIT.soloTrials} Leg / 対戦=${FIT.dualTrials} Bo3。合否は audit:caller の独立評価で判定する。`,
  });
  mkdirSync('docs/reports', { recursive: true });
  writeFileSync(
    'docs/reports/caller-calibration-fit.json',
    JSON.stringify({ modelVersion: MODEL_VERSION, fit: FIT, rows, notBracketed: failed, minutes: (Date.now() - started) / 60000,
      first: Object.fromEntries([...first].map(([k, v]) => [k, { status: v.status, sigma: v.sigma, value: v.value, n: v.attempts.length }])),
      late: Object.fromEntries([...late].map(([k, v]) => [k, { status: v.status, sigma: v.sigma, value: v.value, n: v.attempts.length }])) }, null, 1),
  );
  console.log('not bracketed:', failed.length ? failed.join(',') : 'none', 'minutes', ((Date.now() - started) / 60000).toFixed(1));
}

void main();
