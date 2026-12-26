/**
 * 2026-11-01 監査 フェーズ 3（画面の使い勝手）の E2E。
 *
 * U-H1 「実際の着弾を入力」を開いたら盤面の先頭へ移る
 * U-H2 着弾入力中は「ラウンド開始」を控えめにし、いまの残りと NEXT を画面下に固定する
 * U-H3 「戻る」で前の画面へ戻る / 再読み込み後に TRAINING・SIMULATION を再開できる
 * U-H4 TRAINING を 360 × 780 の 1 画面で回せる
 * U-M1 範囲外の残り点を、もう一方のモードへ案内する
 */
import { expect, test, type Page } from '@playwright/test';
import { waitForScrollEnd } from './helpers';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

async function rectOf(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, height: window.innerHeight };
  });
}

test('U-H3: 「戻る」で前の画面へ戻り、ホームまで戻れる', async ({ page }) => {
  await page.getByTestId('nav-checkout').click();
  await page.getByTestId('nav-training').click();
  await expect(page).toHaveURL(/#\/training$/);

  await page.goBack();
  await expect(page.getByTestId('nav-checkout')).toHaveAttribute('aria-pressed', 'true');
  await page.goBack();
  await expect(page.getByTestId('home-quick')).toBeVisible();
});

test('U-H3: 再読み込みしても SIMULATION の途中から再開できる', async ({ page }) => {
  await page.getByTestId('nav-simulation').click();
  await page.getByTestId('start-simulation').click();
  await page.getByTestId('segment-t20').click();
  const lastThrow = await page.getByTestId('sim-last-throw').textContent();

  await page.reload();
  await expect(page.getByTestId('nav-simulation')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('sim-resume')).toBeVisible();
  await page.getByTestId('sim-resume-apply').click();
  await expect(page.getByTestId('sim-last-throw')).toHaveText(lastThrow ?? '');
});

test('U-H3: 再読み込みしても TRAINING の同じ問題から再開できる', async ({ page }) => {
  await page.getByTestId('nav-training').click();
  await page.getByTestId('start-training').click();
  const left = await page.getByTestId('status-left').textContent();
  await page.getByTestId('segment-t20').click();

  await page.reload();
  await expect(page.getByTestId('training-resume')).toBeVisible();
  await page.getByTestId('training-resume-apply').click();
  await expect(page.getByTestId('status-left')).toHaveText(left ?? '');
  await expect(page.getByTestId('answer-0')).toHaveText('T20');
});

test.describe('U-H4: TRAINING を 1 画面で回す（360 × 780）', () => {
  test.use({ viewport: { width: 360, height: 780 } });

  // SETUP の 53（302 → T20 → T20）と 154（229 → S20 → S20）は、問題文がいちばん長い 1 投調整から始まる seed。
  // 出題は開始時刻で決まるので、時刻を固定して毎回同じ問題で確かめる。
  for (const [mode, seed] of [['checkout', 1], ['setup', 53], ['setup', 154]] as const) {
    test(`${mode}（seed ${seed}）: 問題・盤面・回答欄が 1 画面に収まり、回答と次の問題で自動で移動する`, async ({ page }) => {
      await page.clock.setFixedTime(seed);
      await page.getByTestId('nav-training').click();
      await page.getByTestId(`training-mode-${mode}`).click();
      await page.getByTestId('start-training').click();
      await expect(page.getByTestId('training-settings-summary')).toBeVisible();
      await expect(page.getByTestId('start-training')).toHaveCount(0);

      if (mode === 'setup') await expect(page.getByTestId('training-adjustment-note')).toBeVisible();
      // 開始時のスクロールが終わった同じ瞬間の、上端と下端を見る。
      await expect(async () => {
        const [top, bottom] = await page.locator('.training__stage').evaluate((stage) => [
          stage.querySelector('.status-bar')!.getBoundingClientRect().top,
          stage.querySelector('.training__answer')!.getBoundingClientRect().bottom,
        ]);
        expect(top).toBeGreaterThanOrEqual(-1);
        expect(bottom).toBeLessThanOrEqual(780);
      }).toPass({ timeout: 5000 });

      // SETUP は盤面のウェッジ、CHECKOUT は区画をタップする。
      await page.getByTestId(mode === 'setup' ? 'wedge-20' : 'segment-t20').first().click();
      await page.getByTestId('training-submit').click();
      await expect
        .poll(async () => (await rectOf(page, 'training-result')).top)
        .toBeLessThan(200);

      await page.getByTestId('training-next').click();
      await expect
        .poll(async () => page.locator('.training__stage .status-bar').evaluate((e) => e.getBoundingClientRect().top))
        .toBeLessThan(40);
    });
  }

  test('出題中の「設定を変えてやり直す」は確認を出す', async ({ page }) => {
    await page.getByTestId('nav-training').click();
    await page.getByTestId('start-training').click();
    await page.getByTestId('training-restart').click();
    await expect(page.getByTestId('training-restart-confirm')).toBeVisible();
    await page.getByTestId('training-restart-confirm-cancel').click();
    await expect(page.getByTestId('training-progress')).toHaveText('1 / 10 問目');
  });
});

test.describe('U-H1 / U-H2: 着弾の入力（390 × 844）', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('開いたら盤面の先頭へ移り、入力中はいまの残りと NEXT を画面下に固定する', async ({ page }) => {
    await page.getByTestId('nav-checkout').click();
    await page.getByTestId('score-input').fill('103');
    await expect(page.getByTestId('standard-route')).toBeVisible();
    await page.getByTestId('recovery-toggle').click();
    await expect
      .poll(async () => page.locator('#practice-recovery').evaluate((e) => e.getBoundingClientRect().top))
      .toBeLessThan(80);

    await page.getByTestId('segment-s19-outer').click();
    // 上部は「ラウンド開始」の控えめな表示。答えの見出しに「残り 84」と書く。
    await expect(page.locator('.score-input--compact')).toBeVisible();
    await expect(page.getByText('ラウンド開始', { exact: true })).toBeVisible();
    await expect(page.getByTestId('standard-heading')).toHaveText('残り 84 の基準ルート');

    // 画面のどこにいても、いまの残り・NEXT・1投戻すが画面下に見えている。
    await page.locator('#practice-recovery').evaluate((e) => e.scrollIntoView({ block: 'start' }));
    const bar = await rectOf(page, 'entry-bar');
    expect(bar.bottom).toBeLessThanOrEqual(bar.height + 1);
    expect(bar.top).toBeGreaterThan(0);
    await expect(page.getByTestId('next-remaining')).toHaveText('84');
    await expect(page.getByTestId('recovery-next-route')).toBeVisible();

    // 「残り点を変える」で上の入力欄へ戻る。
    await page.getByTestId('change-left').click();
    await expect(page.getByTestId('score-input')).toBeFocused();
  });
});

/*
 * 画面下に固定した帯が、盤面の下端に重ならないこと（2026-11-02）。
 * 縦の短い画面（iPhone SE の Safari 相当 375 × 553、iPhone の Safari 相当 390 × 664）で、
 * 開いた直後と、入力して帯が伸びたあと（NEXT VISIT の候補が 2 つ）の両方を確かめる。
 * 押すのは画面上の座標（Playwright の click は要素を画面内へ動かしてしまうため使わない）。
 */
for (const viewport of [
  { width: 375, height: 553 },
  { width: 390, height: 664 },
]) {
  test.describe(`着弾の入力：帯と盤面が重ならない（${viewport.width} × ${viewport.height}）`, () => {
    test.use({ viewport, reducedMotion: 'reduce' });

    test('開いた直後も、帯が伸びたあとも、盤面の下端の区画を押せる', async ({ page }) => {
      const overlap = () =>
        page.evaluate(() => {
          const board = document.querySelector('.dartboard__svg')!.getBoundingClientRect();
          const bar = document.querySelector('[data-testid="entry-bar"]')!.getBoundingClientRect();
          return Math.max(0, board.bottom - bar.top);
        });
      /** 区画の中心がいちばん上に見えていれば（帯に隠れていなければ）その座標を返す。 */
      const visibleCenter = (testId: string) =>
        page.evaluate((id) => {
          const target = document.querySelector(`.dartboard__svg [data-testid="${id}"]`)!;
          const rect = target.getBoundingClientRect();
          const x = rect.left + rect.width / 2;
          const y = rect.top + rect.height / 2;
          const top = document.elementFromPoint(x, y);
          return top !== null && top.closest('[data-testid^="segment-"]') === target ? { x, y } : null;
        }, testId);

      await page.getByTestId('nav-checkout').click();
      await page.getByTestId('score-input').fill('121');
      await page.getByTestId('recovery-toggle').click();
      await waitForScrollEnd(page);
      expect(await overlap()).toBe(0);

      // S5 → 残り 116・2 本。NEXT VISIT の候補が 2 つ出て、帯が伸びる。
      const s5 = await visibleCenter('segment-s5-outer');
      expect(s5).not.toBeNull();
      await page.mouse.click(s5!.x, s5!.y);
      await expect(page.getByTestId('next-remaining')).toHaveText('116');
      expect(await overlap()).toBe(0);

      // 盤面のいちばん下（D3）も、帯に隠れず押せる。
      const d3 = await visibleCenter('segment-d3');
      expect(d3).not.toBeNull();
      await page.mouse.click(d3!.x, d3!.y);
      await expect(page.getByTestId('next-remaining')).toHaveText('110');

      // 盤面が外枠より小さくなっても、タッチの拡大鏡は指の真上に出る。
      const fingerX = await page.evaluate(() => {
        const rect = document
          .querySelector('.dartboard__svg [data-testid="segment-s20-outer"]')!
          .getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        document.querySelector('.dartboard__svg')!.dispatchEvent(
          new PointerEvent('pointerdown', {
            pointerType: 'touch',
            pointerId: 7,
            isPrimary: true,
            clientX: x,
            clientY: rect.top + rect.height / 2,
            bubbles: true,
          }),
        );
        return x;
      });
      const loupe = (await page.getByTestId('board-loupe').boundingBox())!;
      expect(Math.abs(loupe.x + loupe.width / 2 - fingerX)).toBeLessThan(2);
    });
  });
}

test('U-M1: CHECKOUT に 250 を入れたら SETUP へ案内し、その値で開く', async ({ page }) => {
  await page.getByTestId('nav-checkout').click();
  const input = page.getByTestId('score-input');
  await input.fill('250');
  await input.press('Enter');
  await expect(page.getByTestId('score-redirect')).toContainText('250 は SETUP');
  await page.getByTestId('score-redirect-action').click();
  await expect(page.getByTestId('nav-setup')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('score-input')).toHaveValue('250');
  await expect(page.getByTestId('standard-route')).toBeVisible();
});

test('3-8: ホームの入力欄に入れた残り点で、帯に合ったモードを開く', async ({ page }) => {
  const input = page.getByTestId('score-input');
  await input.fill('302');
  await input.press('Enter');
  await expect(page.getByTestId('nav-setup')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('standard-route')).toBeVisible();
});

for (const width of [195, 320, 390]) {
  test(`残り点の ▲ / ▼（幅 ${width}px）: 44px 以上で、続けて押しても入力欄へ移らず、画面も動かない`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await page.getByTestId('nav-checkout').click();
    const input = page.getByTestId('score-input');
    const [up, down] = [page.getByTestId('score-step-up'), page.getByTestId('score-step-down')];
    await expect(up).toBeDisabled();
    await expect(down).toBeDisabled();

    // 打ち込んだ直後（キーボードが開いたまま）に押しても、答えへは移動しない。
    // locator.click() は、押下の縮みから戻る途中のボタンを再試行するときに自分で画面を動かすので、座標で押す。
    await input.fill('101');
    const press = async (locator: typeof up) => {
      const box = (await locator.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    };
    const scrollY = await page.evaluate(() => window.scrollY);
    for (const expected of ['102', '103', '104']) {
      await press(up);
      await expect(input).toHaveValue(expected);
      await expect(input).not.toBeFocused();
    }
    await press(down);
    await expect(input).toHaveValue('103');
    await expect(page.getByTestId('standard-route').locator('.route-card__dart').first()).toHaveAttribute('data-dart', 'T19');
    await page.waitForTimeout(600); // 入力の完了なら 250ms 後に動き出す
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);

    const [upBox, downBox, field, number] = await Promise.all(
      [up, down, page.locator('.score-input__field'), input].map(async (locator) => (await locator.boundingBox())!),
    );
    for (const box of [upBox!, downBox!]) {
      expect(box.width).toBeGreaterThanOrEqual(48);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    expect(upBox!.y + upBox!.height).toBeLessThanOrEqual(downBox!.y + 0.5);
    // 3 桁が欠けず、数字は枠の中央のまま（ごく狭い幅は、欠けないことを優先して左へ寄せる）。
    expect(await input.evaluate((el: HTMLInputElement) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    if (width >= 320) expect(Math.abs(number!.x + number!.width / 2 - (field!.x + field!.width / 2))).toBeLessThan(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('残り点の ▲ / ▼: キーボードだけでも、答えへ飛ばされずに続けて動かせる', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 740 });
  await page.getByTestId('nav-checkout').click();
  const input = page.getByTestId('score-input');
  await input.click();
  await page.keyboard.type('103');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('score-step-up')).toBeFocused();
  const scrollY = await page.evaluate(() => window.scrollY);
  await page.waitForTimeout(600); // 入力の完了なら 250ms 後に動き出す
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await expect(input).toHaveValue('105');
  expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
});
