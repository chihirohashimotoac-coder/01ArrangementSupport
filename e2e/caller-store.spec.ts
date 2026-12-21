import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { build } from 'vite';

/**
 * CALLER の IndexedDB 保存アダプタを実 Chromium で確かめる（テストダブルではなく本物の IndexedDB）。
 * src/storage/callerStoreBrowserHarness.ts を vite（既存の開発依存）で 1 ファイルに束ね、アプリと同じオリジンのページへ注入する。
 * - 共通の契約（メモリ実装と同じ事例）
 * - IndexedDB 固有: 原子性（途中の失敗で何も残らない）・読めない保存を消さない・2 接続の競合・容量超過・利用不可・版の更新
 * - 計測: snapshot の大きさ・確定の書込み時間・履歴 100 件
 */
let bundle = '';

test.beforeAll(async () => {
  const entry = fileURLToPath(new URL('../src/storage/callerStoreBrowserHarness.ts', import.meta.url));
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    build: { write: false, minify: false, lib: { entry, formats: ['iife'], name: 'CallerStoreHarness', fileName: 'harness' } },
  });
  const output = Array.isArray(out) ? out[0] : out;
  if (!('output' in output)) throw new Error('harness build did not return output');
  bundle = output.output[0].code;
});

async function harnessPage(page: Page): Promise<void> {
  await page.goto('/');
  await page.addScriptTag({ content: bundle });
  await page.waitForFunction(() => window.callerStoreHarness !== undefined);
}

test.describe('CALLER の保存（実 IndexedDB）', () => {
  test('共通の契約（メモリ実装と同じ事例）をすべて満たす', async ({ page }, info) => {
    test.setTimeout(120_000);
    await harnessPage(page);
    const names = await page.evaluate(() => window.callerStoreHarness.caseNames());
    expect(names.length).toBeGreaterThanOrEqual(9);
    const failures: string[] = [];
    for (let i = 0; i < names.length; i += 1) {
      const error = await page.evaluate(
        async ([index, db]) => window.callerStoreHarness.runCase(index, db).then(() => null, (e: unknown) => String(e)),
        [i, `caller-contract-${info.project.name}-${i}`] as const,
      );
      if (error !== null) failures.push(`${names[i]}: ${error}`);
    }
    expect(failures).toEqual([]);
  });

  test('確定の途中の失敗では明細も snapshot も残らず、同じ revision で再試行できる', async ({ page }) => {
    await harnessPage(page);
    const r = await page.evaluate(() => window.callerStoreHarness.atomicCommit('caller-atomic-commit'));
    expect(r.result).toEqual({ ok: false, reason: 'unavailable' });
    expect(r.visit).toBeNull();
    expect(r.after).toEqual({ kind: 'ok', revision: 0, visits: 0 });
    expect(r.retry).toEqual({ ok: true, revision: 1 });
  });

  test('終了の途中の失敗では履歴に無く進行中が残り、再試行で 1 件だけ登録する', async ({ page }) => {
    await harnessPage(page);
    const r = await page.evaluate(() => window.callerStoreHarness.atomicFinish('caller-atomic-finish'));
    expect(r.result).toEqual({ ok: false, reason: 'unavailable' });
    expect(r.history).toBe(0);
    expect(r.after).toEqual({ kind: 'ok', revision: 0, visits: 0 });
    expect(r.retry).toEqual({ ok: true, revision: 1 });
  });

  test('破損・未知の版・モデル不一致は消さずに unreadable を返し、削除は revision が一致したときだけ', async ({ page }) => {
    await harnessPage(page);
    const r = await page.evaluate(() => window.callerStoreHarness.unreadable('caller-unreadable'));
    expect(r.seen).toEqual([
      { kind: 'unreadable', reason: 'unknown-schema', sessionId: 'a', revision: 0 },
      { kind: 'unreadable', reason: 'model-mismatch', sessionId: 'a', revision: 0 },
      { kind: 'unreadable', reason: 'corrupt', sessionId: 'a', revision: 0 },
      { kind: 'unreadable', reason: 'corrupt', sessionId: 'a', revision: 0 },
    ]);
    expect(r.stillThere).toBe(true);
    expect(r.create).toEqual({ ok: false, reason: 'conflict' });
    expect(r.wrongRevision).toEqual({ ok: false, reason: 'conflict' });
    expect(r.discarded).toEqual({ ok: true });
    expect(r.after).toEqual({ kind: 'none' });
  });

  test('履歴の削除・全削除は終わった試合だけを消し、進行中は消さない（行に finishedAt が混じっていても）', async ({ page }) => {
    await harnessPage(page);
    const r = await page.evaluate(() => window.callerStoreHarness.historyDeleteKeepsActive('caller-history-delete'));
    expect(r.deleteOne).toEqual({ ok: false, reason: 'conflict' });
    expect(r.cleared).toEqual({ ok: true });
    expect(r.kept).toBe(true);
    expect(r.history).toBe(0);
    expect(r.after).toEqual({ kind: 'ok', revision: 0, visits: 0 });
  });

  test('進行中の印や行が壊れていても、履歴の全削除で消さず、確認した削除では印だけを外す', async ({ page }) => {
    await harnessPage(page);
    const r = await page.evaluate(() => window.callerStoreHarness.corruptActive('caller-corrupt-active'));
    expect(r.badMeta).toEqual({ kind: 'unreadable', reason: 'corrupt', sessionId: '', revision: null });
    expect(r.clearWithBadMeta).toEqual({ ok: false, reason: 'conflict' });
    expect(r.keptAfterClear).toBe(true);
    expect(r.discardBadMeta).toEqual({ ok: true });
    expect(r.afterBadMeta).toEqual({ kind: 'none' });
    expect(r.finishedRow).toEqual({ kind: 'unreadable', reason: 'corrupt', sessionId: 'b', revision: 0 });
    expect(r.discardFinishedRow).toEqual({ ok: true });
    expect(r.keptB).toBe(true);
    expect(r.after).toEqual({ kind: 'none' });
  });

  test('2 つの接続から同じ revision で書くと 1 つだけ通り、古い revision の破棄・終了は相手を変えない', async ({ page }) => {
    await harnessPage(page);
    const r = await page.evaluate(() => window.callerStoreHarness.twoConnections('caller-two-connections'));
    expect(r.both.filter((x) => x.ok)).toEqual([{ ok: true, revision: 1 }]);
    expect(r.both.filter((x) => !x.ok)).toEqual([{ ok: false, reason: 'conflict' }]);
    expect(r.revision).toBe(1);
    expect(r.stale).toEqual({ ok: false, reason: 'conflict' });
    expect(r.finishStale).toEqual({ ok: false, reason: 'conflict' });
    expect(r.after).toEqual({ kind: 'ok', revision: 1, visits: 0 });
  });

  test('容量超過は quota として返し、何も書かない', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'CDP で容量の上限を下げる');
    await harnessPage(page);
    const cdp = await page.context().newCDPSession(page);
    const origin = new URL(page.url()).origin;
    await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1024 * 1024 });
    try {
      const r = await page.evaluate(() => window.callerStoreHarness.quota('caller-quota'));
      expect(r.result).toEqual({ ok: false, reason: 'quota' });
      expect(r.after).toEqual({ kind: 'none' });
    } finally {
      await cdp.send('Storage.overrideQuotaForOrigin', { origin });
    }
  });

  test('IndexedDB が無いときは unavailable（保存済みと扱わない）', async ({ page }) => {
    await harnessPage(page);
    const r = await page.evaluate(() => window.callerStoreHarness.unavailable());
    expect(r.save).toEqual({ ok: false, reason: 'unavailable' });
    expect(r.load).toEqual({ kind: 'error', reason: 'unavailable' });
  });

  test('別のタブが版を上げるとき、接続を閉じて邪魔をしない', async ({ page }) => {
    await harnessPage(page);
    const r = await page.evaluate(() => window.callerStoreHarness.versionChange('caller-version'));
    expect(r.upgraded).toBe('opened');
    expect(r.after).toEqual({ kind: 'error', reason: 'unavailable' });
  });

  test('計測: snapshot の大きさ・確定の書込み時間・履歴 100 件', async ({ page }, info) => {
    test.setTimeout(120_000);
    await harnessPage(page);
    const m = await page.evaluate(() => window.callerStoreHarness.measure('caller-measure', 500));
    await info.attach('caller-store-measure.json', { body: JSON.stringify(m, null, 2), contentType: 'application/json' });
    console.log(`[caller-store-measure] ${info.project.name} ${JSON.stringify(m)}`);
    expect(m.listed).toBe(100);
    expect(m.snapshotBytes).toBeLessThan(64 * 1024);
  });
});
