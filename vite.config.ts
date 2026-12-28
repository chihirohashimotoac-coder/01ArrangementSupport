/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { VERSION_HISTORY } from './src/data/versionHistory';
import { PROTOCOL, SUPPORTED_PROTOCOL_VERSIONS } from './src/integration/protocol';

/**
 * GitHub Pages ではリポジトリ配下パス（例: /01ArrangementSupport/）で公開されるため、
 * base をビルド時の環境変数から差し替えられるようにしている。
 */
const base = process.env.VITE_BASE_PATH ?? '/';

/**
 * 連携エンジン（engine.html）へ評価を要求してよい親ウィンドウのオリジン（docs/INTEGRATION.md）。
 * 本番の League Order（GitHub Pages）は常に許可し、ローカルの連携確認などで足したいオリジンは
 * `OAS_EMBED_PARENT_ORIGINS`（カンマ区切り、オリジンそのものだけ）で渡す。ワイルドカードは受け付けない。
 */
const PRODUCTION_PARENT_ORIGIN = 'https://chihirohashimotoac-coder.github.io';
const extraParentOrigins = (process.env.OAS_EMBED_PARENT_ORIGINS ?? '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
for (const origin of extraParentOrigins) {
  if (URL.canParse(origin) && new URL(origin).origin === origin) continue;
  throw new Error(`OAS_EMBED_PARENT_ORIGINS にオリジンでない値があります: ${origin}`);
}
const parentOrigins = [...new Set([PRODUCTION_PARENT_ORIGIN, ...extraParentOrigins])];
/** 評価結果に添える commit SHA（GitHub Actions / Vercel のビルドで入る）。 */
const commit = process.env.GITHUB_SHA ?? process.env.VERCEL_GIT_COMMIT_SHA ?? 'dev';
/** 連携エンジンが名乗る版（バージョン履歴の先頭、例: v1.8.0）。 */
const appVersion = /^v[\d.]+/u.exec(VERSION_HISTORY[0].label)?.[0] ?? VERSION_HISTORY[0].label;

export default defineConfig({
  base,
  define: {
    __OAS_EMBED_PARENT_ORIGINS__: JSON.stringify(parentOrigins),
    __OAS_COMMIT__: JSON.stringify(commit),
    __OAS_APP_VERSION__: JSON.stringify(appVersion),
  },
  build: {
    rollupOptions: {
      input: { main: 'index.html', engine: 'engine.html' },
    },
  },
  plugins: [
    react(),
    {
      /*
       * 公開中の連携エンジンの版（docs/INTEGRATION.md §6）。LO は評価の前にこれを再検証付きで読み、
       * 使っているエンジンが最新かを確かめる。precache の対象（globPatterns）に json は入らない。
       */
      name: 'oas-engine-version',
      generateBundle() {
        const source = JSON.stringify({ protocol: PROTOCOL, appVersion, commit, supportedVersions: SUPPORTED_PROTOCOL_VERSIONS });
        this.emitFile({ type: 'asset', fileName: 'engine-version.json', source });
      },
    },
    VitePWA({
      /*
       * 'autoUpdate' では新しいビルドを検出した時点で window.location.reload() が
       * 走り、TRAINING の回答途中や SIMULATION のゲーム中でも問答無用で
       * 読み込み直されていた。'prompt' にして、更新するかどうかをユーザーへ渡す。
       * 画面側の実装は src/components/UpdateBanner.tsx。
       */
      registerType: 'prompt',
      injectRegister: null,
      includeAssets: [
        'icons/favicon-32.png',
        'icons/favicon-48.png',
        'icons/apple-touch-icon-180.png',
        // globPatterns に txt は入らない。オフラインでも読めるよう、ここで precache する。
        'licenses/OFL-Archivo.txt',
      ],
      manifest: {
        id: base,
        name: '01 Arrangement Support',
        short_name: '01アレンジ',
        description:
          'スティールダーツ01のチェックアウト／セットアップの「判断規則」を学ぶためのアプリ。完全オフラインで動作します。',
        lang: 'ja',
        dir: 'ltr',
        start_url: base,
        scope: base,
        display: 'standalone',
        orientation: 'any',
        background_color: '#0c1017',
        theme_color: '#0c1017',
        categories: ['sports', 'education', 'utilities'],
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          {
            src: 'icons/icon-maskable-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'maskable',
          },
          {
            src: 'icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest,woff2}'],
        cleanupOutdatedCaches: true,
        /*
         * clientsClaim は true のまま。これは「初回にインストールされた
         * Service Worker が、すでに開いているページの制御を引き取るか」であって、
         * 更新の待機とは別の話。false にすると初回訪問がリロードまで
         * 制御されず、オフライン動作が 1 回遅れる。
         *
         * skipWaiting は false にする。true だと新しい Service Worker が
         * 即座に有効化されてしまい、「更新しますか」と尋ねる余地が無くなる。
         * 待機させておき、ユーザーが更新ボタンを押した時点で
         * messageSkipWaiting() を送る（virtual:pwa-register が行う）。
         */
        clientsClaim: true,
        skipWaiting: false,
        navigateFallback: 'index.html',
        /*
         * 連携エンジン（engine.html）は precache しない。precache はアプリ本体の更新（利用者が
         * 「更新」を押すまで待つ）に縛られるので、01AS だけを更新しても LO の評価が古いままになる。
         * engine.html はネットワーク優先（HTTP キャッシュも再検証）で取り、オフラインのときだけ
         * 最後に取れた 1 件を返す。新しい engine.html が読むハッシュ付きの JS は、待機中の
         * Service Worker の precache に無いので、別のキャッシュに保存してオフラインでも動かす。
         * アプリ本体の更新の仕方（prompt・skipWaiting: false）は変えない。
         */
        globIgnores: ['engine.html'],
        // クエリ付き（engine.html?v=<commit>）でもアプリ本体（index.html）に差し替えない。
        navigateFallbackDenylist: [/\/engine\.html(?:\?.*)?$/],
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && url.pathname.endsWith('/engine.html'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'oas-engine',
              networkTimeoutSeconds: 5,
              // GitHub Pages の max-age=600 を待たず、条件付きリクエストで再検証する。
              // （設定ファイルの型は DOM を含まず RequestInit に cache が無いため、型だけ合わせる）
              fetchOptions: { cache: 'no-cache' } as unknown as RequestInit,
              matchOptions: { ignoreSearch: true },
              expiration: { maxEntries: 1 },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /\/assets\/[^/]+\.(?:js|css)$/u.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'oas-engine-assets',
              expiration: { maxEntries: 60, maxAgeSeconds: 60 * 60 * 24 * 90 },
            },
          },
        ],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['e2e/**', 'node_modules/**'],
    restoreMocks: true,
  },
});
