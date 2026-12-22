/**
 * CALLER の校正の入口（オフライン専用）。
 *
 *   npm run calibrate:caller            … 全節点を校正し、校正表を書き出す
 *   npm run calibrate:caller -- --refit=15-0-solo,15-1-solo --trials=8000 --seed=0x5eed0003
 *     … 独立評価で未達だったセルの節点だけを、新しい探索 seed と多い試行数で探索し直す（他の節点は今の表のまま）。
 *
 * 引数を検査してから排他ロック（acquireLock）を取り、そのあとで本体 calibrateRun.ts を import する（係数表をロックより前に読まない）。
 * 不正な引数・ロックが取れないときは、何も書かず計算も始めずに終了コード 1。
 */
import { acquireLock } from './auditConfig';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const isUint32 = (s: string) => /^(0x[0-9a-f]{1,8}|\d+)$/i.test(s) && Number(s) <= 0xffffffff;
const isPositiveInt = (s: string) => /^\d+$/.test(s) && Number.isSafeInteger(Number(s)) && Number(s) > 0;

async function main() {
  const spec = arg('refit');
  const [seed, trials] = [arg('seed') ?? '0x5eed0003', arg('trials') ?? '8000'];
  if (spec !== undefined && (!isUint32(seed) || !isPositiveInt(trials))) {
    console.error(`--seed は 0〜0xffffffff の整数、--trials は正の整数で指定してください（--seed=${seed} --trials=${trials}）。何も書かずに終了します。`);
    process.exitCode = 1;
    return;
  }
  const release = acquireLock(process.cwd(), spec === undefined ? '校正' : `再探索 ${spec}`);
  if (release === null) {
    process.exitCode = 1;
    return;
  }
  try {
    const run = await import('./calibrateRun');
    await (spec === undefined ? run.fitAll() : run.refit(spec, Number(trials), Number(seed)));
  } finally {
    release();
  }
}

void main();
