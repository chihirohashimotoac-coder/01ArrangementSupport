/**
 * GitHub Pages のサブパス（/01ArrangementSupport/）向けビルドの検証。
 *
 * E2E は base = / のビルドに対して走るため、サブパス配信でだけ壊れる不具合
 * （絶対パスで書かれた asset、base を含まない manifest など）を拾えない。
 * ここではビルド成果物を静的に検査して、次を確認する。
 *
 *   - index.html / 404.html が参照する asset がすべて base 配下であること
 *   - webmanifest の start_url / scope / id が base 配下であること
 *   - Service Worker と precache manifest が base 配下を指していること
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const base = process.env.VITE_BASE_PATH ?? '/01ArrangementSupport/';
const outDir = resolve(root, 'dist-base-check');

const problems = [];
const check = (condition, message) => {
  if (!condition) problems.push(message);
};

rmSync(outDir, { recursive: true, force: true });
// Node's execFileSync does not resolve npx.cmd on Windows; invoke the locked local Vite directly.
execFileSync(process.execPath, [resolve(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', outDir, '--emptyOutDir'], {
  cwd: root,
  env: { ...process.env, VITE_BASE_PATH: base },
  stdio: 'inherit',
});
// デプロイと同じ成果物を作る。`npm run build` はこの手順で 404.html を用意する。
execFileSync('node', ['scripts/copy-spa-fallback.mjs', outDir], { cwd: root, stdio: 'inherit' });

try {
  // index.html と、GitHub Pages の SPA フォールバックである 404.html、連携エンジンの engine.html を見る。
  // 404.html は深いパスで配信されるため、base を含まない参照があると壊れる。
  for (const page of ['index.html', '404.html', 'engine.html']) {
    const file = join(outDir, page);
    check(existsSync(file), `${page} が出力されていません。`);
    if (!existsSync(file)) continue;
    const html = readFileSync(file, 'utf8');

    // 参照するローカル資源はすべて base 配下でなければならない。
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
    check(refs.length > 0, `${page} が asset を参照していません。`);
    for (const ref of refs) {
      if (/^(https?:|data:|#|mailto:)/.test(ref)) continue;
      // 文書相対（./…）は index.html なら解決できるが、深いパスで返る 404.html では壊れる。
      check(
        ref.startsWith(base),
        `${page} の参照 "${ref}" が base (${base}) 配下ではありません。`,
      );
    }
    check(
      html.includes(`${base}manifest.webmanifest`),
      `${page} の manifest link が base を含みません。`,
    );
    // engine.html は画面を持たない（連携エンジンの窓口だけ）。
    if (page !== 'engine.html') check(html.includes('<div id="root">'), `${page} にアプリのマウント先がありません。`);

    // アプリの起動に必要な JS が実際に出力されているか。
    const scripts = refs.filter((ref) => ref.startsWith(base) && ref.endsWith('.js'));
    check(scripts.length > 0, `${page} から読み込む JS がありません。`);
    for (const script of scripts) {
      check(
        existsSync(join(outDir, script.slice(base.length))),
        `${script} に対応するファイルが出力されていません。`,
      );
    }
  }

  const manifestName = readdirSync(outDir).find((name) => name.endsWith('.webmanifest'));
  check(manifestName !== undefined, 'webmanifest が出力されていません。');
  if (manifestName) {
    const manifest = JSON.parse(readFileSync(join(outDir, manifestName), 'utf8'));
    for (const key of ['start_url', 'scope', 'id']) {
      check(
        typeof manifest[key] === 'string' && manifest[key].startsWith(base),
        `manifest.${key} が base (${base}) 配下ではありません: ${manifest[key]}`,
      );
    }
    for (const icon of manifest.icons ?? []) {
      const path = icon.src.startsWith(base) ? icon.src.slice(base.length) : icon.src;
      check(existsSync(join(outDir, path)), `manifest のアイコン ${icon.src} が見つかりません。`);
    }
  }

  const versionFile = join(outDir, 'engine-version.json');
  check(existsSync(versionFile), 'engine-version.json が出力されていません。');
  // 同梱フォント Archivo は SIL OFL 1.1 の条件で、著作権表記とライセンス全文も一緒に配布する。
  check(existsSync(join(outDir, 'licenses/OFL-Archivo.txt')), 'licenses/OFL-Archivo.txt が出力されていません。');
  if (existsSync(versionFile)) {
    const version = JSON.parse(readFileSync(versionFile, 'utf8'));
    check(
      typeof version.commit === 'string' && typeof version.appVersion === 'string' && Array.isArray(version.supportedVersions),
      `engine-version.json の形が正しくありません: ${JSON.stringify(version)}`,
    );
  }

  const sw = join(outDir, 'sw.js');
  check(existsSync(sw), 'sw.js が出力されていません。');
  if (existsSync(sw)) {
    const swSource = readFileSync(sw, 'utf8');
    // precache のエントリは SW スコープからの相対 URL でなければならない。
    // ルート絶対パスが混ざると、サブパス配信でキャッシュが 404 になる。
    const entries = [...swSource.matchAll(/url:"([^"]+)"/g)].map((m) => m[1]);
    check(entries.length > 0, 'sw.js に precache のエントリがありません。');
    check(entries.includes('index.html'), 'sw.js が index.html を precache していません。');
    // 連携エンジンはアプリ本体の更新待ちに縛られないよう、precache せずネットワーク優先で取る（docs/INTEGRATION.md §6）。
    check(!entries.includes('engine.html'), 'sw.js が engine.html を precache しています（01AS の更新が LO の評価に届かなくなります）。');
    check(swSource.includes('oas-engine'), 'sw.js に engine.html のネットワーク優先のルートがありません。');
    for (const entry of entries) {
      check(
        !entry.startsWith('/'),
        `sw.js の precache エントリ "${entry}" がルート絶対パスです（サブパスで 404 になります）。`,
      );
    }

    /*
     * 更新は「新しいバージョンがあります。」のお知らせでユーザーへ尋ねる。
     * そのためには新しい Service Worker が待機したままでなければならない。
     * workbox の skipWaiting: true を戻すと sw.js が無条件で self.skipWaiting()
     * を呼び、お知らせを出す間もなく差し替わる（更新ボタンが無意味になる）。
     * ここでは「SKIP_WAITING メッセージを受けたときだけ呼ぶ」形を固定する。
     */
    check(
      swSource.includes('SKIP_WAITING'),
      'sw.js が SKIP_WAITING メッセージを受け付けません（更新ボタンが効かなくなります）。',
    );
    const skipWaitingCalls = (swSource.match(/skipWaiting\(\)/g) ?? []).length;
    check(
      skipWaitingCalls === 1,
      `sw.js の skipWaiting() が ${skipWaitingCalls} 回あります（メッセージ受信時の 1 回だけにしてください）。`,
    );
    check(
      swSource.includes('clientsClaim()'),
      'sw.js が clientsClaim() を呼びません（初回訪問がオフラインで動かなくなります）。',
    );
  }

  // Service Worker の登録先も base 配下でなければならない。
  const bundles = readdirSync(join(outDir, 'assets'))
    .filter((name) => name.endsWith('.js'))
    .map((name) => readFileSync(join(outDir, 'assets', name), 'utf8'));
  check(
    bundles.some((source) => source.includes(`${base}sw.js`)),
    `Service Worker の登録先が base (${base}) 配下ではありません。`,
  );
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (problems.length > 0) {
  console.error(`GitHub Pages base path (${base}) のビルド検証に失敗しました:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log(`GitHub Pages base path (${base}) のビルド検証に成功しました。`);
