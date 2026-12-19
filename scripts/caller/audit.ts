/**
 * CALLER 校正表の独立評価（オフライン専用）。
 *
 *   npm run audit:caller
 *
 * - 評価点（各モード）: 校正節点（角）・行上の節点間の中点・行間の節点位置の中点・セル中心。
 *   3DA・First9 は入力として有効な 0.1 刻みに丸めた点を使う（セルの内側にとどまる）。
 *   σ は製品と同じ sigmaForAbility（補間）で求める。
 * - 探索 seed とは別の評価 seed 2 つ。各 seed で単独 2,000 Leg・同実力 2 人 1,000 Bo3。
 * - 合格: 各 seed・各モードで First9 と 3DA の絶対誤差がそれぞれ 2 点以内、研究上限による打ち切り 0。
 * - セルは、角・辺の中点・中心のすべてが両モード・両 seed で合格したときだけ「校正済み」。
 *   プリセットは全数合格が必須。
 * 結果: docs/reports/caller-calibration-audit.json（集計のみ。生の投擲データは保存しない）。
 */
import { writeFileSync } from 'node:fs';
import { runPool } from './pool';
import type { Task } from './tasks';
import { modelHashes } from './modelHash';
import { CALLER_CALIBRATION } from '../../src/data/callerCalibration.generated';
import { CALLER_PRESETS, KNOT_POSITIONS, averageAtPosition, averageBoundsFor, sigmaForAbility, type CallerMode } from '../../src/engine/caller/ability';

export const EVAL = { seeds: [0xe7a10001, 0xe7a10002], soloTrials: 2000, dualTrials: 1000, tolerance: 2 };
const r1 = (v: number) => Math.round(v * 10) / 10;
/** 0.1 刻みへ丸める。範囲の端を越える場合は内側へ（入力として有効な点にする）。 */
function inside(first9: number, average: number): number {
  const b = averageBoundsFor(first9)!;
  const v = r1(average);
  if (v > b.high + 1e-9) return Math.floor(b.high * 10 + 1e-9) / 10;
  if (v < b.low - 1e-9) return Math.ceil(b.low * 10 - 1e-9) / 10;
  return v;
}

interface Point { id: string; first9: number; average: number; type: 'anchor' | 'row-edge' | 'gap-edge' | 'center'; cells: Array<[number, number]> }

function points(): Point[] {
  const rows = CALLER_CALIBRATION.rows.map((r) => r.first9);
  const out: Point[] = [];
  const cellsAround = (ri: number[], ki: number[]) => ri.flatMap((r) => ki.map((k) => [r, k] as [number, number])).filter(([r, k]) => r >= 0 && r < rows.length - 1 && k >= 0 && k < 4);
  rows.forEach((f9, r) => {
    KNOT_POSITIONS.forEach((u, k) => out.push({ id: `a-${r}-${k}`, first9: f9, average: inside(f9, averageAtPosition(f9, u)), type: 'anchor', cells: cellsAround([r - 1, r], [k - 1, k]) }));
    for (let k = 0; k < 4; k += 1) {
      const u = (KNOT_POSITIONS[k] + KNOT_POSITIONS[k + 1]) / 2;
      out.push({ id: `h-${r}-${k}`, first9: f9, average: inside(f9, averageAtPosition(f9, u)), type: 'row-edge', cells: cellsAround([r - 1, r], [k]) });
    }
  });
  for (let r = 0; r < rows.length - 1; r += 1) {
    const f9 = r1((rows[r] + rows[r + 1]) / 2);
    KNOT_POSITIONS.forEach((u, k) => out.push({ id: `v-${r}-${k}`, first9: f9, average: inside(f9, averageAtPosition(f9, u)), type: 'gap-edge', cells: cellsAround([r], [k - 1, k]) }));
    for (let k = 0; k < 4; k += 1) {
      const u = (KNOT_POSITIONS[k] + KNOT_POSITIONS[k + 1]) / 2;
      out.push({ id: `c-${r}-${k}`, first9: f9, average: inside(f9, averageAtPosition(f9, u)), type: 'center', cells: [[r, k]] });
    }
  }
  return out;
}

interface Pooled { first9: number; average: number; doubleHitRate: number | null; physicalDarts: number; [key: string]: unknown }
interface EvalResult { trials: number; completedLegs: number; cappedLegs: number; completedMatches: number; pooled?: Pooled; players?: Array<{ physicalDarts: number }> }
interface Row { id: string; type: Point['type']; first9: number; average: number; mode: CallerMode; seed: number; outF9: number; outDA: number; legs: number; capped: number; dblHit: number | null; pass: boolean }

async function main() {
  const started = Date.now();
  const pts = points();
  const tasks: Task[] = [];
  for (const p of pts) for (const mode of ['solo', 'dual'] as CallerMode[]) for (const seed of EVAL.seeds) {
    tasks.push({ kind: 'eval', id: `${p.id}|${mode}|${seed}`, mode, first9: p.first9, average: p.average, sigma: sigmaForAbility({ first9: p.first9, average: p.average }, mode), seed, trials: mode === 'solo' ? EVAL.soloTrials : EVAL.dualTrials });
  }
  const pairs: Array<[[number, number], [number, number]]> = [[[45, 39], [70, 60]], [[20, 18], [130, 115]], [[70, 60], [105, 92]], [[55, 48], [85, 75]]];
  for (const [i, [a, b]] of pairs.entries()) for (const seed of EVAL.seeds) {
    tasks.push({ kind: 'eval-pair', id: `pair-${i}|dual|${seed}`, seed, trials: EVAL.dualTrials, sides: [a, b].map(([f9, average]) => ({ first9: f9, average, sigma: sigmaForAbility({ first9: f9, average }, 'dual') })) });
  }
  const avg = (t: Task) => ('average' in t ? t.average : 0);
  tasks.sort((x, y) => avg(x) - avg(y));
  let darts = 0;
  const results = await runPool<EvalResult>(tasks, {
    onDone: (t, r, ms, done) => {
      darts += r.pooled?.physicalDarts ?? r.players?.reduce((s, p) => s + p.physicalDarts, 0) ?? 0;
      if (done % 50 === 0 || done === tasks.length) console.log(`[${done}/${tasks.length}] ${t.id} ${ms}ms`);
    },
  });
  const rows: Row[] = [];
  const failures: Array<Row & { cells: Array<[number, number]> }> = [];
  let maxF9 = 0, maxDA = 0, capped = 0;
  for (const p of pts) for (const mode of ['solo', 'dual'] as CallerMode[]) for (const seed of EVAL.seeds) {
    const r = results.get(`${p.id}|${mode}|${seed}`)!;
    const pl = r.pooled!;
    const ef = pl.first9 - p.first9, ea = pl.average - p.average;
    maxF9 = Math.max(maxF9, Math.abs(ef)); maxDA = Math.max(maxDA, Math.abs(ea)); capped += r.cappedLegs;
    const pass = Math.abs(ef) <= EVAL.tolerance && Math.abs(ea) <= EVAL.tolerance && r.cappedLegs === 0;
    const row: Row = { id: p.id, type: p.type, first9: p.first9, average: p.average, mode, seed, outF9: +pl.first9.toFixed(3), outDA: +pl.average.toFixed(3), legs: r.completedLegs, capped: r.cappedLegs, dblHit: pl.doubleHitRate === null ? null : +pl.doubleHitRate.toFixed(4), pass };
    rows.push(row);
    if (!pass) failures.push({ ...row, cells: p.cells });
  }
  const failedCells = new Map<string, [number, number]>();
  for (const f of failures) for (const c of f.cells) failedCells.set(c.join(','), c);
  const presetDetails = CALLER_PRESETS.map((preset) => {
    const p = pts.find((x) => x.first9 === preset.first9 && x.average === preset.average && x.type === 'anchor');
    if (!p) return { preset: preset.id, error: 'not an anchor' };
    return { preset: preset.id, first9: preset.first9, average: preset.average, modes: Object.fromEntries((['solo', 'dual'] as const).map((mode) => [mode, EVAL.seeds.map((seed) => { const r = results.get(`${p.id}|${mode}|${seed}`)!; return { seed, completedLegs: r.completedLegs, cappedLegs: r.cappedLegs, completedMatches: r.completedMatches, ...r.pooled }; })])) };
  });
  const presetPass = CALLER_PRESETS.every((preset) => rows.filter((r) => r.first9 === preset.first9 && r.average === preset.average && r.type === 'anchor').every((r) => r.pass));
  const highDouble = rows.filter((r) => r.dblHit !== null && r.dblHit > 0.8).map((r) => `${r.first9}/${r.average}/${r.mode}:${r.dblHit}`);
  const pairResults = pairs.map((pair, i) => ({ pair, seeds: EVAL.seeds.map((seed) => results.get(`pair-${i}|dual|${seed}`)) }));
  const report = {
    generatedAt: new Date().toISOString(),
    modelVersion: CALLER_CALIBRATION.modelVersion,
    tableStatus: CALLER_CALIBRATION.status,
    hashes: modelHashes(),
    evaluation: EVAL,
    method: 'Points: anchors, row-edge midpoints, gap-edge midpoints, cell centers; averages rounded to 0.1. sigma via product sigmaForAbility. Pass: |F9|<=2 and |3DA|<=2 per seed and mode, capped=0. Cell calibrated iff all its corner/edge/center points pass in both modes and seeds.',
    counts: { points: pts.length, conditions: rows.length, pass: rows.filter((r) => r.pass).length, fail: failures.length, cappedLegs: capped, physicalDarts: darts, minutes: +((Date.now() - started) / 60000).toFixed(2) },
    maxAbsError: { first9: +maxF9.toFixed(3), average: +maxDA.toFixed(3) },
    presetPass,
    failedCells: [...failedCells.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]),
    highDoubleHitWarnings: highDouble,
    failures,
    presets: presetDetails,
    differentAbilityPairs: pairResults,
    rows,
  };
  writeFileSync('docs/reports/caller-calibration-audit.json', JSON.stringify(report));
  console.log(JSON.stringify({ counts: report.counts, maxAbsError: report.maxAbsError, presetPass, failedCells: report.failedCells, highDouble: highDouble.length }, null, 1));
}

void main();
