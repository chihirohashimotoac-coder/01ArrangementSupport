/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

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

export default defineConfig({
  base,
  define: {
    __OAS_EMBED_PARENT_ORIGINS__: JSON.stringify(parentOrigins),
    __OAS_COMMIT__: JSON.stringify(commit),
  },
  build: {
    rollupOptions: {
      input: { main: 'index.html', engine: 'engine.html' },
    },
  },
  plugins: [
    react(),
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
        background_color: '#15181b',
        theme_color: '#15181b',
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
        // engine.html は precache から自分自身を返す。アプリ本体（index.html）に差し替えない。
        navigateFallbackDenylist: [/\/engine\.html$/],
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
