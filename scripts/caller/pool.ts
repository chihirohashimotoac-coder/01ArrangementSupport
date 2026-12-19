/**
 * 校正ハーネスの並列実行（node:worker_threads）。
 * worker は esbuild で 1 ファイルへまとめて起動する（新しい依存は追加しない）。
 * 各作業は独立した seed を持ち、実行順や並列度で結果は変わらない。
 */
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Task } from './tasks';

export interface PoolOptions<T> {
  workers?: number;
  onDone?: (task: Task, result: T, ms: number, done: number) => void;
  /** バンドルが実際に読んだソース（cwd からの相対パス）。worker を起動する前に呼ぶ。例外を投げれば何も実行しない。 */
  onBundle?: (inputs: readonly string[]) => void;
}

export async function runPool<T = unknown>(tasks: Task[], options: PoolOptions<T> = {}): Promise<Map<string, T>> {
  // バンドルは自分だけが書ける一時ディレクトリ（mkdtemp は 0700）に置き、終わったら消す
  const dir = mkdtempSync(join(tmpdir(), 'caller-harness-'));
  try {
    return await runBundled<T>(tasks, options, join(dir, 'worker.mjs'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runBundled<T>(tasks: Task[], options: PoolOptions<T>, outfile: string): Promise<Map<string, T>> {
  const built = await build({ entryPoints: [resolve('scripts/caller/worker.ts')], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'error', metafile: true });
  options.onBundle?.(Object.keys(built.metafile.inputs));
  const count = Math.min(options.workers ?? availableParallelism(), Math.max(1, tasks.length));
  const results = new Map<string, T>();
  const queue = [...tasks];
  let done = 0;
  await Promise.all(
    Array.from({ length: count }, () =>
      new Promise<void>((resolveWorker, reject) => {
        const worker = new Worker(outfile);
        const next = () => {
          const task = queue.shift();
          if (task === undefined) {
            void worker.terminate().then(() => resolveWorker());
            return;
          }
          worker.postMessage(task);
        };
        worker.on('message', (msg: { id: string; ok: boolean; result?: T; error?: string; ms: number }) => {
          if (!msg.ok) {
            reject(new Error(`${msg.id}: ${msg.error}`));
            return;
          }
          results.set(msg.id, msg.result as T);
          done += 1;
          const task = tasks.find((t) => t.id === msg.id)!;
          options.onDone?.(task, msg.result as T, msg.ms, done);
          next();
        });
        worker.on('error', reject);
        next();
      }),
    ),
  );
  return results;
}
