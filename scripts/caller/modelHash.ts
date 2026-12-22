/**
 * 校正・評価結果の再利用判定に使うハッシュ。
 *
 * - modelHash: CALLER エンジン本体と校正表（結果を直接決めるもの）
 * - dependencyHash: エンジンが import する既存モジュール（ルール・評価・散布など）の推移閉包
 * - harnessHash: 校正・評価ハーネス
 * いずれかが変わったら、過去の評価結果を流用しない。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

export const MODEL_FILES = [
  'src/engine/caller/ability.ts',
  'src/engine/caller/aimPolicy.ts',
  'src/engine/caller/match.ts',
  'src/engine/caller/persona.ts',
  'src/engine/caller/rng.ts',
  'src/engine/caller/stats.ts',
  'src/data/callerCalibration.generated.ts',
];

/** 独立評価の出力（合否）。評価の入力ではないので、どのハッシュにも含めない。 */
export const GATE_FILE = 'src/data/callerCalibrationGate.generated.ts';

function sha(files: readonly string[], root: string): string {
  const h = createHash('sha256');
  for (const f of [...files].sort()) {
    h.update(f);
    h.update('\0');
    h.update(readFileSync(resolve(root, f)));
    h.update('\0');
  }
  return h.digest('hex');
}

function resolveImport(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(from), spec);
  for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base]) {
    if (existsSync(candidate) && candidate.match(/\.tsx?$/)) return candidate;
  }
  return null;
}

/** 静的 import の推移閉包（型だけの import も含める＝保守的）。 */
export function importClosure(entries: readonly string[], root: string): string[] {
  const seen = new Set<string>();
  const stack = entries.map((e) => resolve(root, e));
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/g)) {
      const next = resolveImport(file, m[1]);
      if (next) stack.push(next);
    }
  }
  return [...seen].map((f) => relative(root, f)).sort();
}

export function modelHashes(root = process.cwd()) {
  const closure = importClosure(['src/engine/caller/match.ts', 'src/engine/caller/stats.ts'], root);
  const deps = closure.filter((f) => !MODEL_FILES.includes(f) && f !== GATE_FILE);
  const harness = readdirSync(resolve(root, 'scripts/caller')).filter((f) => f.endsWith('.ts')).map((f) => `scripts/caller/${f}`);
  return {
    modelHash: sha(MODEL_FILES, root),
    dependencyHash: sha(deps, root),
    harnessHash: sha(harness, root),
    dependencyFiles: deps,
    /** 3 つのハッシュの対象すべて（独立評価は、worker のバンドルが読むソースがこの中にあることを確かめる）。 */
    files: [...MODEL_FILES, ...deps, ...harness].sort(),
  };
}
