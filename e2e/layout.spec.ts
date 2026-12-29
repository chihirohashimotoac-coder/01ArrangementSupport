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
