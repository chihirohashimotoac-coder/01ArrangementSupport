/**
 * 独立評価の設定と、入口 audit.ts・本体 auditRun.ts・校正 calibrate.ts・unit test が共有する検査。
 * （audit.ts / auditRun.ts は import すると実行されるので、共有するものはここに置く）
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { deriveSeed } from '../../src/engine/caller/rng';

/** 評価 seed と試行数。表を作り直したら、前回と違う新しい評価 seed で表全体を評価し直す。 */
export const EVAL = { seeds: [0xe7a40001, 0xe7a40002], soloTrials: 2000, dualTrials: 1000, tolerance: 2 };

export const SNAPSHOT_PREFIX = 'caller-audit-';
/** 入口がスナップショットの直下に書く印のファイル名（中身は起動ごとの乱数）。 */
export const SNAPSHOT_MARKER = '.caller-audit-snapshot';

/** dir 以下のシンボリックリンク（スナップショットの外を読みうる）。 */
export function findLinks(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isSymbolicLink()) return [path];
    return e.isDirectory() ? findLinks(path) : [];
  });
}

export interface SearchRecord {
  readonly use: 'fit' | 'refit' | 'consulted-eval';
  readonly seed: number;
  readonly trials: number;
}

/** 試合 seed は measure と同じく deriveSeed(基準 seed, 試行番号)。 */
function matchSeeds(seed: number, trials: number): number[] {
  return Array.from({ length: trials }, (_, i) => deriveSeed(seed, i));
}

/**
 * 表の調整に関わった seed（探索・再探索・再探索の判断に使った評価）と、これからの評価 seed が重なる試合 seed。
 * 空でなければ、その評価は探索から独立していない。
 */
export function seedOverlap(search: readonly SearchRecord[], evalSeeds: readonly number[], evalTrials: number): number[] {
  const used = new Set(search.flatMap((s) => matchSeeds(s.seed, s.trials)));
  return evalSeeds.flatMap((s) => matchSeeds(s, evalTrials)).filter((m) => used.has(m));
}
