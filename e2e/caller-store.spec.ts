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

  test('監査 3/3 Blocker 1: 主キーが ["B"] の壊れた履歴から、正常な履歴 "B" を開けず・消せない。全削除も識別できない行は残す', async ({ page }) => {
    await harnessPage(page);
    const r = await page.evaluate(() => window.callerStoreHarness.invalidKey('caller-invalid-key'));
    expect(r.entries).toEqual([
      { sessionId: 'B', summary: true },
      { sessionId: null, summary: true },
    ]);
    expect(r.opened).toBe('disabled');
    expect(r.deleted).toBe('disabled');
    expect(r.normalAfterDelete).toBe(true);
    expect(r.cleared).toEqual({ ok: true });
    expect(r.normalAfterClear).toBe(false);
    expect(r.brokenAfterClear).toBe(true);
  });

  test('監査 3/3 Blocker 2・Major 4: 読めない履歴は自動整理で消さず、読める履歴を直近 100 件残す（明細の末尾の欠損は読めない記録）', async ({ page }, info) => {
    test.setTimeout(120_000);
    await harnessPage(page);
    const r = await page.evaluate(() => window.callerStoreHarness.pruneKeepsUnreadable('caller-prune-unreadable'));
    console.log(`[caller-prune-measure] ${info.project.name} prune=${r.pruneMs.toFixed(1)}ms clear=${r.clearMs.toFixed(1)}ms`);
    expect(r.missingTail).toBe('unreadable');
    expect(r.before).toEqual({ m: true, u: true, z: true, h0: true });
    expect(r.finished).toEqual({ ok: true, revision: 1 });
    expect(r.after).toEqual({ m: true, u: true, z: true, h0: false, h1: true, n: true });
    expect(r.listed).toBe(103); // 読める 100 件 + 読めない 3 件
    expect(r.cleared).toEqual({ ok: true });
    expect(r.afterClear).toEqual({ m: false, u: false, z: true, h1: false });
  });

  test('Phase 4 監査 2/3 Major 3・Minor 1: 壊れた行の極端な索引値があっても今終えた結果は整理で消えず、索引の無い終わった行は一覧・全削除の対象', async ({ page }) => {
    test.setTimeout(120_000);
    await harnessPage(page);
    const r = await page.evaluate(() => window.callerStoreHarness.orderKeyAndUnindexed('caller-order-key'));
    expect(r.finished).toEqual({ ok: true, revision: 1 });
    expect(r.kept).toEqual({ new: true, b000: false, b001: true, x: true });
    expect(r.firstIds).toEqual(['x', 'a-new']); // 読めない x は索引値のまま先頭。読める中では今終えた a-new が最新
    expect(r.unindexedEntry).toEqual({ sessionId: 'b050', summary: null });
    expect(r.cleared).toEqual({ ok: true });
    expect(r.afterClear).toEqual({ b050: false, new: false, x: false });
  });

  test('Phase 4 例外措置 Major 4・5: 完了順の上限ちょうどの壊れた行があっても正常な履歴は完了順を保ち新しい方を消さず、要約に空き要素のある行は数えず消さない', async ({ page }) => {
    test.setTimeout(180_000);
    await harnessPage(page);
    const r = await page.evaluate(() => window.callerStoreHarness.orderSaturation('caller-order-saturation'));
    expect(r.back).toEqual({ ok: true, revision: 1 });
    expect(r.early).toEqual(['a01', 'z00']); // 後に終えた a01 が新しい
    expect(r.kept).toEqual({ z00: false, a01: true, b000: true, back: true, x: true, h: true });
    expect(r.readable).toEqual({ count: 100, first: ['c-back', 'b097'], last: 'a01' });
    expect(r.h).toEqual({ sessionId: 'h', summary: null });
    expect(r.backShownAt).toBe(5); // 表示の日時は終了時刻のまま
    expect(r.xUntouched).toBe(true); // 壊れた行は書き換えない
  });

  test('監査 3/3 Major 1・Minor 3: 開いた後に中身が変わった進行中は、通常の保存・確定・終了・破棄で書き換えない。"corrupt" も普通の id', async ({ page }) => {
    await harnessPage(page);
    const r = await page.evaluate(() => window.callerStoreHarness.tamperedActive('caller-tampered-active'));
    const conflict = { ok: false, reason: 'conflict' };
    const refused = { snapshot: conflict, commit: conflict, finish: conflict, discard: conflict, unchanged: true, visit: false };
    expect(r.results).toEqual({ sessionId: refused, schemaVersion: refused, modelVersion: refused });
    expect(r.createCorrupt).toEqual({ ok: true, revision: 0 });
    expect(r.loaded).toEqual({ kind: 'ok', sessionId: 'corrupt' });
    expect(r.discardCorrupt).toEqual({ ok: true, revision: 1 });
    expect(r.corruptRowLeft).toBe(false);
    expect(r.emptyId).toEqual(conflict);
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

  test('Phase 4: 長い履歴（377 ビジット × 101 件）がある状態で中止すると、整理の間は保存中を示して操作を止め、終わると直近 100 件が残る', async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop-chromium', '同じ保存先の計測なので desktop だけで行う');
    test.setTimeout(300_000);
    await harnessPage(page);
    const seeded = await page.evaluate(() => window.callerStoreHarness.seedLongHistories(101, 377));
    expect(seeded.visits).toBe(377);
    expect(seeded.cloneReadable).toBe('ok');

    await page.goto('/#/caller');
    await page.getByTestId('caller-preset-0').selectOption('elite');
    await page.getByTestId('caller-tempo').selectOption('500');
    await page.getByTestId('caller-start').click();
    await expect(page.getByTestId('caller-input')).toBeEnabled({ timeout: 15_000 });
    // メインスレッドを 50 ms 以上ふさいだ処理（long task）を、中止の確定から保存の完了まで集める
    await page.evaluate(() => {
      const tasks: number[] = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) tasks.push(e.duration);
      }).observe({ type: 'longtask', buffered: false });
      (window as unknown as { longTasks: () => number[] }).longTasks = () => tasks;
    });
    await page.getByTestId('caller-abort').click();
    const t0 = Date.now();
    await page.getByTestId('caller-abort-dialog-confirm').click();
    await expect(page.getByTestId('caller-result-saving')).toBeVisible();
    await expect(page.getByTestId('caller-restart')).toBeDisabled();
    await expect(page.getByTestId('caller-result-settings')).toBeDisabled();
    await expect(page.getByTestId('caller-result-saving')).toHaveCount(0, { timeout: 60_000 });
    const savingMs = Date.now() - t0;
    await expect(page.getByTestId('caller-restart')).toBeEnabled();
    await expect(page.getByTestId('caller-result-unsaved')).toHaveCount(0);
    const tasks = await page.evaluate(() => (window as unknown as { longTasks: () => number[] }).longTasks());
    const m = { ...seeded, savingMs, longTasks: tasks.length, longestTaskMs: Math.max(0, ...tasks), longTaskTotalMs: tasks.reduce((a, b) => a + b, 0) };
    await info.attach('caller-long-history-prune.json', { body: JSON.stringify(m, null, 2), contentType: 'application/json' });
    console.log(`[caller-long-history-prune] ${JSON.stringify(m)}`);

    await page.getByTestId('caller-result-settings').click();
    await page.getByTestId('caller-open-history').click();
    await expect(page.getByTestId('caller-history-item')).toHaveCount(100, { timeout: 30_000 });
  });
});
