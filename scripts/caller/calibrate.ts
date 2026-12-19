/**
 * CALLER の校正（オフライン専用）。
 *
 *   npm run calibrate:caller            … 全節点を校正し、校正表を書き出す
 *   npm run calibrate:caller -- --refit=15-0-solo,15-1-solo --trials=8000 --seed=0x5eed0003
 *     … 独立評価で未達だったセルの節点だけを、新しい探索 seed と多い試行数で探索し直す（他の節点は今の表のまま）。
 *       判断に使った評価（いまのゲートの評価 seed）も「調整に関わった seed」として表に記録する。
 *   npm run calibrate:caller -- --record-search=fit:0x5eed0001:4000,consulted-eval:0xe7a20001:2000
 *     … 係数を変えずに、表の search（調整に関わった seed の記録）だけを書き直す（記録を持たない表に履歴を付けるとき）
 *
 * 1. First9 共通校正: 各行の序盤 σ を、単独の序盤 3 ビジットの First9 が行の値になるよう二分探索。
 * 2. 後半 σ: 各行 × 3DA 節点 × モード（単独 1 Leg / 同実力 2 人 Bo3）で 3DA が節点の値になるよう二分探索。
 * 探索は共通乱数（同じ探索 seed）で行う。評価は別の seed で audit.ts が行う（探索値を合格扱いしない）。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { runPool } from './pool';
import type { FitResult, Task } from './tasks';
import { CALIBRATION_FIRST9_ROWS } from './grid';
import { writeCalibrationGate, writeCalibrationTable, type TableRow } from './writeTable';
import { averageAtPosition, KNOT_POSITIONS } from '../../src/engine/caller/ability';
import { CALLER_CALIBRATION } from '../../src/data/callerCalibration.generated';
import { CALLER_CALIBRATION_GATE } from '../../src/data/callerCalibrationGate.generated';
import { EVAL, type SearchRecord } from './auditConfig';
import { sigmaForFirst9Ppr, sigmaForPpr } from '../../src/engine/simulation/accuracy';

export const MODEL_VERSION = 'caller-model-1';
export const FIT = { firstSeed: 0x5eed0001, lateSeed: 0x5eed0002, firstTrials: 4000, soloTrials: 1500, dualTrials: 600, iterations: 11 };

/** 未達セルの節点だけを探索し直す（独立評価の seed は使わない）。 */
async function refit(spec: string, trials: number, seed: number) {
  const started = Date.now();
  const keys = spec.split(',').map((k) => /^(\d+)-(\d+)-(solo|dual)$/.exec(k.trim()));
  if (keys.some((m) => m === null)) throw new Error(`--refit の形式が不正です: ${spec}`);
  const rows = CALLER_CALIBRATION.rows;
  const tasks: Task[] = keys.map((m) => {
    const [r, k, mode] = [Number(m![1]), Number(m![2]), m![3] as 'solo' | 'dual'];
    const row = rows[r];
    return { kind: 'fit-late', id: `late-${r}-${k}-${mode}`, mode, first9: row.first9, average: row.averages[k], firstSigma: row.firstSigma,
      guess: row.lateSigma[mode][k], seed, trials, iterations: FIT.iterations };
  });
  const res = await runPool<FitResult>(tasks, { onDone: (t, r, ms, d) => console.log(`[${d}/${tasks.length}] ${t.id} ${r.status} sigma=${r.sigma.toFixed(4)} value=${r.value.toFixed(3)} ${ms}ms`) });
  const failed = [...res].filter(([, v]) => v.status !== 'fit').map(([k]) => k);
  if (failed.length > 0) throw new Error(`挟み込みに失敗: ${failed.join(',')}`);
  const table: TableRow[] = rows.map((row, r) => ({
    first9: row.first9, firstSigma: row.firstSigma, averages: [...row.averages],
    lateSigma: {
      solo: row.lateSigma.solo.map((v, k) => res.get(`late-${r}-${k}-solo`)?.sigma ?? v),
      dual: row.lateSigma.dual.map((v, k) => res.get(`late-${r}-${k}-dual`)?.sigma ?? v),
    },
  }));
  const fitLog = JSON.parse(readFileSync('docs/reports/caller-calibration-fit.json', 'utf8'));
  fitLog.refits = [...(fitLog.refits ?? []), { seed, trials, minutes: (Date.now() - started) / 60000,
    knots: Object.fromEntries([...res].map(([k, v]) => [k, { sigma: v.sigma, value: v.value, n: v.attempts.length }])) }];
  writeFileSync('docs/reports/caller-calibration-fit.json', JSON.stringify(fitLog, null, 1));
  // 表より先にゲートを無効にする（表の書き込み中に止まっても、古い合否で新しい表を使わない）。
  writeCalibrationGate({ modelVersion: MODEL_VERSION, status: 'unverified', modelHash: null, tableHash: null, dependencyHash: null, evalSeeds: [], uncalibratedCells: [], note: '独立評価の前。' });
  const consulted: SearchRecord[] = CALLER_CALIBRATION_GATE.evalSeeds.map((s) => ({ use: 'consulted-eval', seed: s, trials: Math.max(EVAL.soloTrials, EVAL.dualTrials) }));
  const search = [...CALLER_CALIBRATION.search, ...consulted, { use: 'refit', seed, trials } as SearchRecord]
    .filter((x, i, all) => all.findIndex((y) => y.use === x.use && y.seed === x.seed && y.trials === x.trials) === i);
  writeCalibrationTable({ modelVersion: MODEL_VERSION, rows: table, search, note: noteOf(fitLog) });
}

type FitLog = { refits?: Array<{ seed: number; trials: number; knots: object }> };
const noteOf = (fitLog: FitLog) =>
  fitLog.refits?.length ? `${TABLE_NOTE} 再探索: ${fitLog.refits.map((x) => `seed=${x.seed} 試行=${x.trials} 節点=${Object.keys(x.knots).join('/')}`).join('；')}。` : TABLE_NOTE;

/** 係数を変えずに search だけを書き直す。形式: use:seed:trials をカンマ区切り。 */
function recordSearch(spec: string) {
  const search = spec.split(',').map((part) => {
    const m = /^(fit|refit|consulted-eval):(0x[0-9a-f]+|\d+):(\d+)$/i.exec(part.trim());
    if (m === null) throw new Error(`--record-search の形式が不正です: ${part}`);
    return { use: m[1] as SearchRecord['use'], seed: Number(m[2]), trials: Number(m[3]) };
  });
  const fitLog = JSON.parse(readFileSync('docs/reports/caller-calibration-fit.json', 'utf8')) as FitLog;
  // 表の内容（係数）が変わらなくても、表の hash が変わるのでゲートは未検証に戻す
  writeCalibrationGate({ modelVersion: MODEL_VERSION, status: 'unverified', modelHash: null, tableHash: null, dependencyHash: null, evalSeeds: [], uncalibratedCells: [], note: '独立評価の前。' });
  writeCalibrationTable({ modelVersion: MODEL_VERSION, rows: CALLER_CALIBRATION.rows.map((r) => ({ first9: r.first9, firstSigma: r.firstSigma, averages: [...r.averages], lateSigma: { solo: [...r.lateSigma.solo], dual: [...r.lateSigma.dual] } })), search, note: noteOf(fitLog) });
}

const TABLE_NOTE = `探索 seed first=${FIT.firstSeed} late=${FIT.lateSeed}、試行 First9=${FIT.firstTrials} / 単独=${FIT.soloTrials} Leg / 対戦=${FIT.dualTrials} Bo3。合否は audit:caller の独立評価で判定する。`;

async function main() {
  const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
  const record = arg('record-search');
  if (record !== undefined) return recordSearch(record);
  const spec = arg('refit');
  if (spec !== undefined) return refit(spec, Number(arg('trials') ?? 8000), Number(arg('seed') ?? 0x5eed0003));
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
  // 探索直後の表は未検証。独立評価（audit:caller）が合否を書くまで、どのセルも入力を許可しない。
  // 表より先にゲートを無効にする（表の書き込み中に止まっても、古い合否で新しい表を使わない）。
  writeCalibrationGate({ modelVersion: MODEL_VERSION, status: 'unverified', modelHash: null, tableHash: null, dependencyHash: null, evalSeeds: [], uncalibratedCells: [], note: '独立評価の前。' });
  writeCalibrationTable({
    modelVersion: MODEL_VERSION,
    rows: table,
    search: [
      { use: 'fit', seed: FIT.firstSeed, trials: FIT.firstTrials },
      { use: 'fit', seed: FIT.lateSeed, trials: Math.max(FIT.soloTrials, FIT.dualTrials) },
    ],
    note: TABLE_NOTE,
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
