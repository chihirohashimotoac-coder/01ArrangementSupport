import { expect, test } from '@playwright/test';

/** 幅を指定して確かめる配置。端末の種類には左右されないので、デスクトップの 1 回だけで足りる。 */
test.skip(({ isMobile }) => isMobile, '幅はテストの中で指定する');

// 305 は、320px の画面でスクロールバーが 15px を取った幅。
for (const width of [320, 305]) {
  test(`${width}px でも、ヘッダーのモード名は途中で折り返さず、欠けない`, async ({ page }) => {
    await page.setViewportSize({ width, height: 568 });
    await page.goto('./');
    await page.evaluate(() => document.fonts.ready);
    const labels = await page.locator('.app__nav button').evaluateAll((buttons) =>
      buttons.map((button) => {
        const range = document.createRange();
        range.selectNodeContents(button);
        const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
        return { lines: lines.size, fits: button.scrollWidth <= button.clientWidth };
      }),
    );
    expect(labels).toEqual(Array.from({ length: 5 }, () => ({ lines: 1, fits: true })));
  });
}

for (const width of [1024, 1280]) {
  test(`${width}px のホームでは、5 つのモードが 1 段に並び、文字がはみ出さない`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height: 800 });
    await page.goto('./');
    await page.evaluate(() => document.fonts.ready);
    const cards = page.locator('.home__modes button');
    await expect(cards).toHaveCount(5);
    await expect
      .poll(() => cards.evaluateAll((all) => new Set(all.map((card) => Math.round(card.getBoundingClientRect().top))).size))
      .toBe(1);
    expect(await cards.evaluateAll((all) => all.every((card) => card.scrollWidth <= card.clientWidth))).toBe(true);
    // CALLER だけ既定の色のままにしない。
    const colors = await cards.evaluateAll((all) => all.map((card) => getComputedStyle(card).getPropertyValue('--mode-color').trim()));
    expect(new Set(colors).size).toBe(5);
    expect(colors).not.toContain('');
  });
}

// 2 列の幅では 5 枚目だけが残るので、横いっぱいに広げて空白の列を作らない。320・390px は 1 列。
for (const [width, height, columns] of [[768, 1024, 2], [820, 1180, 2], [390, 844, 1], [320, 568, 1]]) {
  test(`${width}×${height} のホームは ${columns} 列で、最後のカードの横に空白の列が残らない`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height });
    await page.goto('./');
    await page.evaluate(() => document.fonts.ready);
    const cards = page.locator('.home__modes button');
    await expect(cards).toHaveCount(5);
    const layout = () =>
      page.locator('.home__modes').evaluate((grid) => {
        const box = grid.getBoundingClientRect();
        const rects = [...grid.querySelectorAll('button')].map((card) => card.getBoundingClientRect());
        const firstRow = rects.filter((rect) => Math.abs(rect.top - rects[0].top) < 1);
        const last = rects[rects.length - 1];
        return {
          columns: firstRow.length,
          gapLeft: Math.round(last.left - box.left),
          gapRight: Math.round(box.right - last.right),
          scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
    await expect.poll(layout).toEqual({ columns, gapLeft: 0, gapRight: 0, scrollX: 0 });
  });
}
