/**
 * CALLER 校正表の独立評価の本体（オフライン専用）。直接は起動しない。
 *
 *   npm run audit:caller   （入口 audit.ts がスナップショットを作り、その中でこのファイルを起動する）
 *
 * - 評価点（各モード）: 校正節点（角）・行上の節点間の中点・行間の節点位置の中点・セル中心。
 *   3DA・First9 は入力として有効な 0.1 刻みに丸めた点を使う（セルの内側にとどまる）。
 *   節点が 0.1 刻みに乗らない場合（例 37.5 / 26.75）は、節点そのものの座標も別に評価する。
 *   σ は製品と同じ sigmaForAbility（補間）で求める。
 * - 探索 seed とは別の評価 seed 2 つ。各 seed で単独 2,000 Leg・同実力 2 人 1,000 Bo3。
 *   表を作り直したら、前回と違う新しい評価 seed で表全体を評価し直す（評価 seed を調整に再利用しない）。
 * - 合格: 各 seed・各モードで First9 と 3DA の絶対誤差がそれぞれ 2 点以内、研究上限による打ち切り 0。
 * - セルは、角・辺の中点・中心のすべてが両モード・両 seed で合格したときだけ「校正済み」。
 *   プリセットは全数合格が必須。
 * 結果: docs/reports/caller-calibration-audit.json（集計のみ。生の投擲データは保存しない）と、
 * 合否 src/data/callerCalibrationGate.generated.ts。不合格があれば終了コード 1。
 *
 * 評価は src/ と scripts/ を一時ディレクトリへ写したスナップショットの中だけで行う（親プロセス・worker のバンドル・ハッシュの
 * すべてが同じコピーを読む。スナップショットの外で起動されたら何も書かずに終了する）。評価中に作業ツリーが変わっても、証跡のハッシュは実際に評価したコードのものになる。
 * いまの作業ツリーと一致するかは unit test（calibrationReport.test.ts）が確かめる。
 */
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { EVAL, EVAL_TRIALS, LEDGER_FILE, SNAPSHOT_MARKER, SNAPSHOT_PREFIX, appendLedger, findNonRegular, readLedger, seedOverlap, tuningEntries } from './auditConfig';
import { writeCalibrationGate } from './writeTable';
import { runPool } from './pool';
import type { Task } from './tasks';
import { GATE_FILE, modelHashes } from './modelHash';
import { CALLER_CALIBRATION } from '../../src/data/callerCalibration.generated';
import { CALLER_PRESETS, KNOT_POSITIONS, averageAtPosition, averageBoundsFor, calibrationTableHash, sigmaForAbility, type CallerMode } from '../../src/engine/caller/ability';

/**
 * 評価 seed の履歴（一度表の調整に関わった seed は再利用しない）:
 * - [0xe7a10001, 0xe7a10002]: 初版の表（監査指摘でモデルを修正し表を作り直したため使わない）
 * - [0xe7a20001, 0xe7a20002]: 作り直した表。First9 120〜130 × 3DA 下端寄りの 4 セルが単独で未達 → 該当節点を再探索
 * - [0xe7a30001, 0xe7a30002]: 再探索後。125 / 113.75 単独が 2.07 で未達 → First9 105〜130 の単独の全節点を 8,000 Leg で再探索
 */
const r1 = (v: number) => Math.round(v * 10) / 10;
/** 0.1 刻みへ丸める。範囲の端を越える場合は内側へ（入力として有効な点にする）。 */
function inside(first9: number, average: number): number {
  const b = averageBoundsFor(first9)!;
  const v = r1(average);
  if (v > b.high + 1e-9) return Math.floor(b.high * 10 + 1e-9) / 10;
  if (v < b.low - 1e-9) return Math.ceil(b.low * 10 - 1e-9) / 10;
  return v;
}

interface Point { id: string; first9: number; average: number; type: 'anchor' | 'anchor-exact' | 'row-edge' | 'gap-edge' | 'center'; cells: Array<[number, number]> }

function points(): Point[] {
  const rows = CALLER_CALIBRATION.rows.map((r) => r.first9);
  const out: Point[] = [];
  const cellsAround = (ri: number[], ki: number[]) => ri.flatMap((r) => ki.map((k) => [r, k] as [number, number])).filter(([r, k]) => r >= 0 && r < rows.length - 1 && k >= 0 && k < 4);
  rows.forEach((f9, r) => {
    KNOT_POSITIONS.forEach((u, k) => {
      const exact = averageAtPosition(f9, u);
      const cells = cellsAround([r - 1, r], [k - 1, k]);
      out.push({ id: `a-${r}-${k}`, first9: f9, average: inside(f9, exact), type: 'anchor', cells });
      // 節点が 0.1 刻みに乗らないときは、節点そのもの（入力値ではない）も評価する。
      if (r1(exact) !== exact) out.push({ id: `ax-${r}-${k}`, first9: f9, average: exact, type: 'anchor-exact', cells });
    });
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
interface Moments { n: number; sum: number; sumSq: number; min: number; max: number }
interface EvalResult { trials: number; completedLegs: number; cappedLegs: number; completedMatches: number; pooled?: Pooled; players?: Array<{ physicalDarts: number }>; legFactors: Moments }
interface Row { id: string; type: Point['type']; first9: number; average: number; mode: CallerMode; seed: number; outF9: number; outDA: number; legs: number; capped: number; dblHit: number | null; pass: boolean }

async function main(outRoot: string) {
  const started = Date.now();
  // cwd はスナップショット。ハッシュも評価もこのコピーから取る
  const hashes = modelHashes();
  // 評価の入口で拒否する条件（どれかに当たれば何も書かずに終了コード 1）:
  // ハッシュの対象の実体がスナップショットの外にある / 台帳に探索の記録がない / 評価 seed が表の調整に関わった seed と試合 seed で重なる
  const cwd = realpathSync(process.cwd());
  const inside = (f: string) => realpathSync(resolve(cwd, f)).startsWith(cwd + sep);
  const outside = hashes.files.filter((f) => !inside(f));
  const ledger = readLedger(outRoot);
  const overlap = seedOverlap(tuningEntries(ledger), EVAL.seeds, EVAL_TRIALS);
  const problem =
    outside.length > 0
      ? `ハッシュの対象がスナップショットの外にあります: ${outside.join(', ')}`
      : !ledger.some((e) => e.use === 'fit')
        ? `${LEDGER_FILE} に探索の記録がありません。`
        : overlap.length > 0
          ? `評価 seed ${EVAL.seeds.join('/')} の試合 seed ${overlap.length} 件が、表の調整に関わった seed と重なります。新しい評価 seed を使ってください。`
          : null;
  if (problem !== null) {
    console.error(problem);
    console.error('証跡とゲートを書かずに終了します。');
    process.exitCode = 1;
    return;
  }
  // 評価を始める前に、使う seed を台帳へ追記する（中断しても記録が残る）
  appendLedger(outRoot, EVAL.seeds.map((seed) => ({ use: 'eval' as const, seed, trials: EVAL_TRIALS })));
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
  const hashed = new Set(hashes.files);
  const results = await runPool<EvalResult>(tasks, {
    // worker のバンドルが読んだソースは、すべてハッシュの対象でスナップショットの中（ゲートは評価の出力で、ハーネスは σ を直接渡すので使わない）
    onBundle: (inputs) => {
      const stray = inputs.filter((f) => (f !== GATE_FILE && !hashed.has(f)) || !inside(f));
      if (stray.length > 0) throw new Error(`ハッシュの対象外を読むバンドルは評価しません: ${stray.join(', ')}`);
    },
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
  // Leg ごとの好不調倍率（仮説: 平均 1・変動係数 0.10 の対数正規）。倍率は実力によらず試合 seed から決まり、
  // 全評価点・単独と対戦が同じ評価 seed（共通乱数）を使うので、混ぜると同じ抽選を重複して数える
  // （試行 i の単独の選手と対戦の選手 0 の第 1 Leg は同じ抽選）。重複のない代表として、中級プリセットの節点の
  // 単独（評価 seed 2 つ × 2,000 Leg、各 Leg 別の試合 seed）だけを集計する。
  const mid = pts.find((x) => x.first9 === 70 && x.average === 60 && x.type === 'anchor')!;
  const lf = EVAL.seeds.map((seed) => results.get(`${mid.id}|solo|${seed}`)!.legFactors)
    .reduce((a, m) => ({ n: a.n + m.n, sum: a.sum + m.sum, sumSq: a.sumSq + m.sumSq, min: Math.min(a.min, m.min), max: Math.max(a.max, m.max) }), { n: 0, sum: 0, sumSq: 0, min: Infinity, max: -Infinity });
  const lfMean = lf.sum / lf.n;
  const lfSd = Math.sqrt(lf.sumSq / lf.n - lfMean * lfMean);
  const legFactors = { source: `${mid.id} solo × seeds`, draws: lf.n, mean: +lfMean.toFixed(5), standardError: +(lfSd / Math.sqrt(lf.n)).toFixed(5), cv: +(lfSd / lfMean).toFixed(5), min: +lf.min.toFixed(4), max: +lf.max.toFixed(4) };
  const report = {
    generatedAt: new Date().toISOString(),
    modelVersion: CALLER_CALIBRATION.modelVersion,
    hashes,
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
    legFactors,
    rows,
  };
  writeFileSync(join(outRoot, 'docs/reports/caller-calibration-audit.json'), JSON.stringify(report));
  const passed = presetPass && capped === 0;
  writeCalibrationGate({
    modelVersion: CALLER_CALIBRATION.modelVersion,
    status: passed ? 'verified' : 'unverified',
    modelHash: report.hashes.modelHash,
    tableHash: calibrationTableHash(CALLER_CALIBRATION),
    dependencyHash: report.hashes.dependencyHash,
    evalSeeds: EVAL.seeds,
    uncalibratedCells: report.failedCells,
    note: `独立評価 ${report.generatedAt}: ${report.counts.pass}/${report.counts.conditions} 条件合格、プリセット${presetPass ? '全合格' : '未達'}。`,
  }, outRoot);
  if (failures.length > 0 || !passed) process.exitCode = 1;
  console.log(JSON.stringify({ counts: report.counts, maxAbsError: report.maxAbsError, presetPass, failedCells: report.failedCells, highDouble: highDouble.length, legFactors }, null, 1));
}

/**
 * スナップショットの中で起動されたことを確かめる（作業ツリーから直接評価して、評価したコードと記録するハッシュが
 * 食い違うのを防ぐ）。cwd が公開入口 audit.ts の作った一時ディレクトリで、入口が書いた印と起動時の印が一致し、
 * 出力先（作業ツリー）とは別の場所であり、コピーの中にシンボリックリンクがないこと。
 */
function snapshotOutRoot(): string | null {
  const out = process.env.CALLER_AUDIT_OUT;
  const token = process.env.CALLER_AUDIT_TOKEN;
  if (out === undefined || token === undefined || token.length < 32) return null;
  const cwd = realpathSync(process.cwd());
  const outReal = realpathSync(out);
  const inTmp = cwd.startsWith(join(realpathSync(tmpdir()), SNAPSHOT_PREFIX));
  const marker = join(cwd, SNAPSHOT_MARKER);
  const marked = existsSync(marker) && readFileSync(marker, 'utf8') === token;
  const separate = cwd !== outReal && !cwd.startsWith(outReal + sep) && !outReal.startsWith(cwd + sep);
  // コピーの中にシンボリックリンクがあると、評価中にコピーの外を読みうる
  const noLinks = ['src', 'scripts'].every((d) => findNonRegular(join(cwd, d)).length === 0);
  return inTmp && marked && separate && noLinks ? outReal : null;
}

const outRoot = snapshotOutRoot();
if (outRoot === null) {
  console.error('独立評価は npm run audit:caller（スナップショットを作って評価する入口）から起動してください。何も書かずに終了します。');
  process.exitCode = 1;
} else {
  void main(outRoot);
}
