/**
 * 実 Chromium の Service Worker 更新（Phase 4 例外措置 Major 1・2）。
 * build 済みの dist をテスト内の Node 標準 http で配り、sw.js の中身を変えて「新しい版」を作る。
 * 初回訪問から開いたままのタブ（登録時に制御する Service Worker が無い）でも、
 * 「更新」を選べば新しい版で読み込み直し、別のタブで適用された更新では勝手に読み込み直さないことを確かめる。
 */
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const DIST = join(process.cwd(), 'dist');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

/** dist を配るサーバー。swVersion を上げると sw.js の中身が変わり、ブラウザは新しい Service Worker として扱う。 */
async function serveDist(): Promise<{ origin: string; server: Server; bump: () => void }> {
  let swVersion = 1;
  const server = createServer((req, res) => {
    void (async () => {
      const path = normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)).replace(/^([/\\])+/, '');
      const file = join(DIST, path === '' ? 'index.html' : path);
      try {
        let body: Buffer | string = await readFile(file.startsWith(DIST) ? file : join(DIST, 'index.html'));
        if (path === 'sw.js' && swVersion > 1) body = `${body.toString()}\n// e2e update ${swVersion}\n`;
        res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
        res.end(body);
      } catch {
        res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-cache' });
        res.end(await readFile(join(DIST, 'index.html')));
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, server, bump: () => (swVersion += 1) };
}

const controlled = (page: Page) => page.waitForFunction(() => navigator.serviceWorker?.controller != null, undefined, { timeout: 20_000 });
/** 読み込み直したかどうかの目印（読み込み直すと消える）。 */
const mark = (page: Page) => page.evaluate(() => ((window as unknown as { __beforeUpdate?: boolean }).__beforeUpdate = true));
const marked = (page: Page) => page.evaluate(() => (window as unknown as { __beforeUpdate?: boolean }).__beforeUpdate === true);
const checkUpdate = (page: Page) => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())!.update());

test.describe('PWA の更新（実 Service Worker）', () => {
  test('初回訪問から開いたままのタブ: 初回のインストールでは読み込み直さず、「更新」を選ぶと新しい版で読み込み直す', async ({ page }) => {
    const { origin, server, bump } = await serveDist();
    try {
      await page.goto(`${origin}/`);
      await expect(page.getByTestId('app-title')).toBeVisible();
      await controlled(page); // 初回のインストールで制御が始まる（clientsClaim）
      await mark(page);
      await page.waitForTimeout(1_000);
      expect(await marked(page)).toBe(true); // 初回のインストールだけで勝手に読み込み直さない
      await expect(page.getByTestId('update-banner')).toHaveCount(0);

      bump();
      await checkUpdate(page);
      await expect(page.getByTestId('update-banner')).toBeVisible({ timeout: 20_000 });
      await page.getByTestId('update-banner-apply').click(); // 進行中なし → 確認なしで適用
      await expect.poll(() => marked(page).catch(() => false), { timeout: 20_000 }).toBe(false);
      await expect(page.getByTestId('app-title')).toBeVisible();
      await expect(page.getByTestId('update-banner')).toHaveCount(0); // 読み込み直した後に残らない
    } finally {
      server.close();
    }
  });

  test('別のタブで適用された更新: 初回訪問から開いている CALLER のタブは勝手に読み込み直さず、確認のキャンセルも効き、確認すれば読み込み直す', async ({ page, context }) => {
    test.setTimeout(90_000);
    const { origin, server, bump } = await serveDist();
    try {
      await page.goto(`${origin}/#/caller`); // 初回訪問のタブ（A）
      await controlled(page);
      await page.getByTestId('caller-start').click();
      await expect(page.getByTestId('caller-play')).toBeVisible();
      await mark(page);

      const other = await context.newPage(); // 別のタブ（B）
      await other.goto(`${origin}/`);
      await controlled(other);
      await mark(other);

      bump();
      await checkUpdate(other);
      await expect(other.getByTestId('update-banner')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('update-banner')).toBeVisible({ timeout: 20_000 });
      await other.getByTestId('update-banner-apply').click();
      await expect.poll(() => marked(other).catch(() => false), { timeout: 20_000 }).toBe(false); // B は読み込み直す

      // A は CALLER の進行中: 新しい版の制御下に入っても勝手に読み込み直さない
      await page.waitForTimeout(1_500);
      expect(await marked(page)).toBe(true);
      await expect(page.getByTestId('update-banner')).toBeVisible();
      await page.getByTestId('update-banner-apply').click();
      await expect(page.getByTestId('update-confirm')).toBeVisible();
      await page.getByTestId('update-confirm-cancel').click();
      await page.waitForTimeout(500);
      expect(await marked(page)).toBe(true); // キャンセルしたら読み込み直さない
      await expect(page.getByTestId('caller-play')).toBeVisible();

      await page.getByTestId('update-banner-apply').click();
      await page.getByTestId('update-confirm-confirm').click();
      await expect.poll(() => marked(page).catch(() => false), { timeout: 20_000 }).toBe(false);
      await expect(page.getByTestId('caller-saved')).toBeVisible(); // 保存した進行は新しい版で再開できる
      await expect(page.getByTestId('update-banner')).toHaveCount(0);
    } finally {
      server.close();
    }
  });
});
