/**
 * 校正・再探索・独立評価の排他と、校正コマンドの引数検査の確認（オフライン専用。実ファイル・複数プロセスで 1〜2 分）。
 *
 *   npx vite-node scripts/caller/concurrencyCheck.ts
 *
 * 作業ツリーの一時コピーで次を確かめる（実際の作業ツリーには何も書かない）:
 * 1. 独立評価 A の実行中に起動した再探索・独立評価・全体の校正 B は、台帳・係数表・ゲート・評価結果・探索ログを変えずに終了コード 1 で終わる
 * 2. A が異常終了（SIGKILL）してもロックは残り、後続は同じく何も変えずに終わる（ロックを自動で外さない）。
 *    評価の本体だけがシグナルで止められた場合も、入口はロックを残す
 * 3. 不正な --seed / --trials は、何も書かず計算も始めずに終了コード 1。正しい引数の再探索は動き、終了後にロックが残らない
 * 4. この確認は他に影響しない: 止めるのは自分が起動したプロセス（とその子孫）だけ、消すのは自分が作った一時ディレクトリだけ。
 *    同じ名前のパターンを持つ無関係なプロセス・一時ディレクトリ（囮）と、実際の作業ツリーが変わらないことも確かめる。
 *
 * 起動する処理には専用の一時ディレクトリを TMPDIR として渡す（スナップショット・worker のバンドルもその中にできる）。
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { LEDGER_FILE, LOCK_FILE, SNAPSHOT_PREFIX } from './auditConfig';
import { GATE_FILE } from './modelHash';

const WATCHED = [LEDGER_FILE, 'src/data/callerCalibration.generated.ts', GATE_FILE,
  'docs/reports/caller-calibration-audit.json', 'docs/reports/caller-calibration-fit.json'];
const REFIT = ['scripts/caller/calibrate.ts', '--refit=8-2-solo', '--trials=10', '--seed=0x5eed0005'];

/** この確認だけが使う一時ディレクトリ。作業ツリーのコピーと、起動した処理の TMPDIR を置き、最後にこれだけを消す。 */
const own = mkdtempSync(join(tmpdir(), 'caller-lock-check-'));
const childTmp = join(own, 'tmp');
mkdirSync(childTmp);

function makeTree(): string {
  const root = mkdtempSync(join(own, 'tree-'));
  for (const d of ['src', 'scripts']) cpSync(d, join(root, d), { recursive: true });
  mkdirSync(join(root, 'docs'));
  cpSync('docs/reports', join(root, 'docs/reports'), { recursive: true });
  for (const f of ['package.json', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json']) copyFileSync(f, join(root, f));
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir');
  return root;
}

const digest = (root: string) =>
  WATCHED.map((f) => (existsSync(join(root, f)) ? createHash('sha256').update(readFileSync(join(root, f))).digest('hex') : '-')).join(',');

/** 起動した処理のうち、まだ終わっていないもの（途中で例外になったら finally で止める）。 */
const running = new Set<() => void>();

function start(root: string, args: string[]) {
  const child = spawn('npx', ['vite-node', ...args], { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: childTmp } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  // 自分が起動したプロセスグループだけを止める
  const kill = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* 終了済み */ } };
  running.add(kill);
  const done = new Promise<number | null>((ok) => child.on('exit', (code) => { running.delete(kill); ok(code); }));
  return { pid: child.pid!, done, kill, output: () => out };
}

/** 起動して limitMs 以内の終了を待つ。間に合わなければプロセスグループごと止めて timedOut。 */
async function run(root: string, args: string[], limitMs = 20_000) {
  const p = start(root, args);
  const timer = new Promise<'timeout'>((ok) => setTimeout(() => ok('timeout'), limitMs));
  const r = await Promise.race([p.done, timer]);
  if (r === 'timeout') { p.kill(); await p.done; }
  return { code: r === 'timeout' ? null : r, timedOut: r === 'timeout', out: p.output() };
}

/** pid の子孫のうち、args が pattern に合うもの（ps の全プロセス表から親子関係をたどる）。 */
function descendants(pid: number, pattern: RegExp): number[] {
  const rows = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,args='], { encoding: 'utf8' }).stdout.trim().split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => m !== null).map((m) => ({ pid: Number(m![1]), ppid: Number(m![2]), args: m![3] }));
  const found: number[] = [];
  const walk = (p: number) => rows.filter((r) => r.ppid === p).forEach((r) => { if (pattern.test(r.args)) found.push(r.pid); walk(r.pid); });
  walk(pid);
  return found;
}

const results: Array<{ name: string; pass: boolean; detail: string }> = [];
async function expectRefused(root: string, name: string, args: string[]) {
  const before = digest(root);
  const r = await run(root, args);
  const unchanged = digest(root) === before;
  const pass = !r.timedOut && r.code === 1 && unchanged;
  const last = r.out.trim().split('\n').filter(Boolean).slice(-1)[0] ?? '';
  results.push({ name, pass, detail: `${r.timedOut ? '20 秒で終わらず停止' : `終了コード ${r.code}`}・対象ファイル${unchanged ? '変更なし' : 'が変更された'}・${last.slice(0, 120)}` });
}

// 4 の囮: 以前の確認が使っていた名前のパターン（pkill の対象・一時ディレクトリの接頭辞）に合う、無関係なプロセスと一時ディレクトリ
const decoy = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', 'vite-node', 'scripts/caller/auditRun.ts'], { stdio: 'ignore' });
const decoyDirs = [SNAPSHOT_PREFIX, 'caller-harness-'].map((prefix) => mkdtempSync(join(tmpdir(), `${prefix}decoy-`)));
const realBefore = digest('.');
const realLockBefore = existsSync(LOCK_FILE);
try {
  /** 独立評価を起動し、評価 seed を台帳へ書いた（評価の計算に入った）ところで返す。 */
  async function startAudit(root: string) {
    const ledgerLength = () => JSON.parse(readFileSync(join(root, LEDGER_FILE), 'utf8')).length as number;
    const base = ledgerLength();
    const p = start(root, ['scripts/caller/audit.ts']);
    const deadline = Date.now() + 120_000;
    while (ledgerLength() < base + 2) {
      if (Date.now() > deadline) throw new Error(`独立評価が評価を始めませんでした:\n${p.output()}`);
      await new Promise((ok) => setTimeout(ok, 200));
    }
    return p;
  }

  // 1・2: 独立評価 A の実行中・異常終了後
  const tree = makeTree();
  const a = await startAudit(tree);
  // 変更を伴いうる順に並べると前のケースの影響を受けるので、変更が少ない順に起動する
  await expectRefused(tree, 'A の実行中に独立評価', ['scripts/caller/audit.ts']);
  await expectRefused(tree, 'A の実行中に全体の校正', ['scripts/caller/calibrate.ts']);
  await expectRefused(tree, 'A の実行中に再探索', REFIT);
  a.kill();
  await a.done;
  results.push({ name: 'A の異常終了後もロックが残る', pass: existsSync(join(tree, LOCK_FILE)), detail: existsSync(join(tree, LOCK_FILE)) ? 'あり' : 'なし' });
  await expectRefused(tree, 'A の異常終了後に再探索', REFIT);

  // 2': 評価の本体（auditRun）だけをシグナルで止める。入口は終了するが、ロックを残す
  const bodyTree = makeTree();
  const b = await startAudit(bodyTree);
  // 自分が起動した入口の子孫のうち、本体を実行している node プロセスだけを止める（npm exec・sh は残す）
  const body = descendants(b.pid, /^\S*node\s.*vite-node scripts\/caller\/auditRun\.ts/);
  if (body.length !== 1) throw new Error(`評価の本体のプロセスを特定できません: ${body.join(',')}`);
  process.kill(body[0], 'SIGKILL');
  const bCode = await Promise.race([b.done, new Promise<'timeout'>((ok) => setTimeout(() => ok('timeout'), 30_000))]);
  if (bCode === 'timeout') b.kill();
  const bLock = existsSync(join(bodyTree, LOCK_FILE));
  results.push({ name: '評価の本体だけが止められてもロックが残る', pass: bCode !== 'timeout' && bCode !== 0 && bLock,
    detail: `入口の終了コード ${bCode}・ロック${bLock ? 'あり' : 'なし'}` });

  // 3: 引数の検査（ケースごとにロックのない新しいコピー。前のケースが台帳を壊しても影響しない）
  const bad: Array<[string, string]> = [['seed', 'typo'], ['seed', ''], ['seed', '-1'], ['seed', '1.5'], ['seed', '0x100000000'],
    ['trials', '0'], ['trials', '1.5'], ['trials', 'abc'], ['trials', '9007199254740992']];
  for (const [name, value] of bad) {
    const args = REFIT.map((x) => (x.startsWith(`--${name}=`) ? `--${name}=${value}` : x));
    await expectRefused(makeTree(), `不正な --${name}=${value}`, args);
  }
  const fresh = makeTree();
  const before = digest(fresh);
  const ok = await run(fresh, REFIT, 120_000);
  const tmpLeft = readdirSync(join(fresh, 'docs/reports')).filter((f) => f.includes('.tmp'));
  results.push({ name: '正しい引数の再探索（対照）', pass: ok.code === 0 && digest(fresh) !== before && !existsSync(join(fresh, LOCK_FILE)) && tmpLeft.length === 0,
    detail: `終了コード ${ok.code}・対象ファイル${digest(fresh) !== before ? '更新' : '変更なし'}・ロック${existsSync(join(fresh, LOCK_FILE)) ? '残存' : 'なし'}・一時ファイル${tmpLeft.length}` });

  // 4: 他への影響がないこと（自分が起動したプロセスは止めた後に調べる）
  const decoyAlive = decoy.exitCode === null && decoy.signalCode === null;
  const decoyDirsKept = decoyDirs.every((d) => existsSync(d));
  const realUnchanged = digest('.') === realBefore && existsSync(LOCK_FILE) === realLockBefore;
  results.push({ name: '無関係なプロセス・一時ディレクトリ・作業ツリーに影響しない', pass: decoyAlive && decoyDirsKept && realUnchanged,
    detail: `囮プロセス${decoyAlive ? '生存' : '停止'}・囮ディレクトリ${decoyDirsKept ? '残存' : '削除'}・作業ツリー${realUnchanged ? '変更なし' : '変更あり'}` });
} finally {
  for (const kill of running) kill();
  rmSync(own, { recursive: true, force: true });
  // 囮は自分で作ったものだけを片付ける
  decoy.kill('SIGKILL');
  for (const d of decoyDirs) rmSync(d, { recursive: true, force: true });
}

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}  … ${r.detail}`);
const failed = results.filter((r) => !r.pass).length;
console.log(failed === 0 ? `すべて合格（${results.length} 件）` : `不合格 ${failed} / ${results.length} 件`);
process.exitCode = failed === 0 ? 0 : 1;
