/**
 * 独立評価の設定と、入口 audit.ts・本体 auditRun.ts・校正 calibrate.ts・unit test が共有する検査。
 * （audit.ts / auditRun.ts は import すると実行されるので、共有するものはここに置く）
 */
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deriveSeed } from '../../src/engine/caller/rng';

/** 評価 seed と試行数。表を作り直したら、前回と違う新しい評価 seed で表全体を評価し直す。 */
export const EVAL = { seeds: [0xe7a60001, 0xe7a60002], soloTrials: 2000, dualTrials: 1000, tolerance: 2 };
/** 1 つの評価 seed から作る試合 seed の数（単独・対戦・異実力対戦のうち最大）。 */
export const EVAL_TRIALS = Math.max(EVAL.soloTrials, EVAL.dualTrials);

export const SNAPSHOT_PREFIX = 'caller-audit-';
/** 入口がスナップショットの直下に書く印のファイル名（中身は起動ごとの乱数）。 */
export const SNAPSHOT_MARKER = '.caller-audit-snapshot';

/** dir 以下のシンボリックリンクと、通常のファイル・ディレクトリ以外（dir 自身も調べる）。 */
export function findNonRegular(dir: string): string[] {
  const self = lstatSync(dir);
  if (!self.isDirectory()) return [dir];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return findNonRegular(path);
    return e.isFile() ? [] : [path];
  });
}

/**
 * from（ディレクトリ）を to へ通常のファイルとして写す。シンボリックリンク・特殊ファイルがあれば（from 自身も）例外。
 * 写したものだけを評価するので、評価中に作業ツリーが変わってもコピーは変わらない。
 */
export function copyRegularTree(from: string, to: string): void {
  if (!lstatSync(from).isDirectory()) throw new Error(`通常のディレクトリではありません: ${from}`);
  mkdirSync(to);
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const [src, dst] = [join(from, e.name), join(to, e.name)];
    if (e.isDirectory()) copyRegularTree(src, dst);
    else if (e.isFile()) copyFileSync(src, dst);
    else throw new Error(`通常のファイル・ディレクトリ以外は評価に含めません: ${src}`);
  }
}

/**
 * seed の台帳（追記だけ）。探索・再探索・独立評価は、実行を始める前に使う seed をここへ追記する。
 * 校正表やゲートとは別のファイルなので、ゲートの無効化や途中の中断で記録が消えない。
 */
export const LEDGER_FILE = 'docs/reports/caller-seed-ledger.json';

/** 校正・再探索・独立評価の排他ロック（作業ツリーの直下）。 */
export const LOCK_FILE = '.caller-calibration.lock';

/**
 * 校正・再探索・独立評価を、同じ作業ツリーで同時に 1 本だけにする。係数表・台帳を読む前、スナップショットを作る前に取る。
 * 取れなければ null を返す（呼び出し側は何も書かずに終了コード 1）。異常終了で残ったロックは自動では外さない:
 * 実行中のプロセスがないことを確かめてから、手で削除する。
 */
export function acquireLock(root: string, what: string): (() => void) | null {
  const path = resolve(root, LOCK_FILE);
  const token = randomBytes(16).toString('hex');
  try {
    writeFileSync(path, `${JSON.stringify({ what, pid: process.pid, at: new Date().toISOString(), token })}\n`, { flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    let holder = '';
    try { holder = readFileSync(path, 'utf8').trim(); } catch { /* 読む間に消えた */ }
    console.error(`${LOCK_FILE} があります（${holder}）。校正・再探索・独立評価は同時に 1 本だけ実行できます。`);
    console.error('実行中のプロセスがないことを確かめてから、このファイルを削除してください。何も書かずに終了します。');
    return null;
  }
  // 自分のロックだけを外す（手で消された後に別の処理が取ったロックは外さない）
  return () => {
    if (existsSync(path) && readFileSync(path, 'utf8').includes(token)) rmSync(path);
  };
}

export interface LedgerEntry {
  readonly use: 'fit' | 'refit' | 'eval';
  readonly seed: number;
  readonly trials: number;
  /** 追記した時刻（ISO 8601）。台帳を作る前の履歴を再構成した項目は null。 */
  readonly at: string | null;
  readonly note?: string;
}

function isLedgerEntry(e: unknown): e is LedgerEntry {
  if (typeof e !== 'object' || e === null) return false;
  const x = e as Record<string, unknown>;
  return (
    (x.use === 'fit' || x.use === 'refit' || x.use === 'eval') &&
    Number.isInteger(x.seed) && (x.seed as number) >= 0 && (x.seed as number) <= 0xffffffff &&
    Number.isSafeInteger(x.trials) && (x.trials as number) > 0 &&
    (x.at === null || typeof x.at === 'string') &&
    (x.note === undefined || typeof x.note === 'string')
  );
}

export function readLedger(root: string): LedgerEntry[] {
  const path = resolve(root, LEDGER_FILE);
  if (!existsSync(path)) return [];
  const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(data) || !data.every(isLedgerEntry)) throw new Error(`${LEDGER_FILE} の形式が不正です。`);
  return data;
}

/** 追記する。呼び出し側は acquireLock を持っていること。一時ファイルへ書いてから置き換える（途中で止まっても台帳は旧版のまま）。 */
export function appendLedger(root: string, entries: ReadonlyArray<Omit<LedgerEntry, 'at'>>): void {
  const at = new Date().toISOString();
  const added = entries.map((e) => ({ ...e, at }));
  if (!added.every(isLedgerEntry)) throw new Error(`台帳へ書けない値です: ${JSON.stringify(added)}`);
  const path = resolve(root, LEDGER_FILE);
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify([...readLedger(root), ...added], null, 1)}\n`);
  renameSync(tmp, path);
}

/**
 * 表の調整に関わった seed: すべての探索・再探索と、最後の探索・再探索より前の評価
 * （その結果を見て再探索したか、作り直す前の表を評価したもの）。最後の探索・再探索より後の評価は、いまの表の評価。
 */
export function tuningEntries(ledger: readonly LedgerEntry[]): LedgerEntry[] {
  const lastFit = ledger.reduce((last, e, i) => (e.use === 'eval' ? last : i), -1);
  return ledger.filter((e, i) => e.use !== 'eval' || i < lastFit);
}

/** 試合 seed は measure と同じく deriveSeed(基準 seed, 試行番号)。 */
function matchSeeds(seed: number, trials: number): number[] {
  return Array.from({ length: trials }, (_, i) => deriveSeed(seed, i));
}

/** 調整に関わった seed とこれからの評価 seed が重なる試合 seed。空でなければ、その評価は探索から独立していない。 */
export function seedOverlap(tuning: ReadonlyArray<{ seed: number; trials: number }>, evalSeeds: readonly number[], evalTrials: number): number[] {
  const used = new Set(tuning.flatMap((s) => matchSeeds(s.seed, s.trials)));
  return evalSeeds.flatMap((s) => matchSeeds(s, evalTrials)).filter((m) => used.has(m));
}
