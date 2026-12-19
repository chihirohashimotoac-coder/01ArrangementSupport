/**
 * CALLER 校正表の独立評価の入口（オフライン専用）。
 *
 *   npm run audit:caller
 *
 * src/ と scripts/ を一時ディレクトリへ写したスナップショットを必ず作り、その中で本体 auditRun.ts を起動する。
 * 親プロセス・worker のバンドル・ハッシュがすべて同じコピーを読むので、評価中に作業ツリーが変わっても、証跡のハッシュは
 * 実際に評価したコードのものになる。本体はスナップショットの外では何も書かずに終了する。評価の中身は auditRun.ts を参照。
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, lstatSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SNAPSHOT_MARKER, SNAPSHOT_PREFIX, copyRegularTree } from './auditConfig';

const snap = mkdtempSync(join(tmpdir(), SNAPSHOT_PREFIX));
try {
  // 通常のファイルとしてだけ写す（src/・scripts/ 自身を含め、シンボリックリンクや特殊ファイルがあれば評価しない）
  for (const d of ['src', 'scripts']) copyRegularTree(d, join(snap, d));
  for (const f of ['package.json', 'tsconfig.json', 'tsconfig.app.json', 'tsconfig.node.json']) {
    if (!lstatSync(f).isFile()) throw new Error(`通常のファイルではありません: ${f}`);
    copyFileSync(f, join(snap, f));
  }
  // node_modules はリンクで共有する（評価するエンジンと worker は Node 組込み以外の package を import しない）
  symlinkSync(resolve('node_modules'), join(snap, 'node_modules'), 'dir');
  const token = randomBytes(32).toString('hex');
  writeFileSync(join(snap, SNAPSHOT_MARKER), token);
  const r = spawnSync('npx', ['vite-node', 'scripts/caller/auditRun.ts'], {
    cwd: snap,
    stdio: 'inherit',
    env: { ...process.env, CALLER_AUDIT_OUT: process.cwd(), CALLER_AUDIT_TOKEN: token },
  });
  process.exitCode = r.status ?? 1;
} finally {
  rmSync(snap, { recursive: true, force: true });
}
