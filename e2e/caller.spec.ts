/**
 * CALLER（Phase 2: 練習画面・着弾表示・回答判定）。
 * 実エンジン・固定 seed で画面を実際に動かし、正解は同じエンジンで先に求める（callerExpect.ts）。
 * R03（採点）・R04（表示の決定性）・R08（マーカーの実画面サイズ）・R09（時計）・R12（画面部分）。
 */
import { expect, test, type Page } from '@playwright/test';
import { expectedVisits, fixRandom, presetSettings } from './callerExpect';

/** 盤面の外（スコア・回答・投擲の枠）に、区画名や的の名称が出ていないこと。 */
const REGION_TEXT = /\b(?:[STD]\d{1,2}|SI\d{1,2}|SO\d{1,2}|D-?BULL|S-?BULL|BULL|SB|DB)\b/;

async function openCaller(page: Page) {
  await page.goto('/#/caller');
  await expect(page.getByTestId('caller-settings')).toBeVisible();
}

async function startElite(page: Page) {
  await page.getByTestId('caller-preset-0').selectOption('elite');
  await page.getByTestId('caller-tempo').selectOption('500');
  await page.getByTestId('caller-start').click();
  await expect(page.getByTestId('caller-play')).toBeVisible();
}

const input = (page: Page) => page.getByTestId('caller-input');

async function textOutsideBoard(page: Page) {
  return page.evaluate(() =>
    ['caller-scoreboard', 'caller-slots', 'caller-answer']
      .map((id) => {
        const el = document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
        if (el === null) return '';
        const aria = [...el.querySelectorAll('[aria-label]')].map((x) => x.getAttribute('aria-label')).join(' ');
        return `${el.innerText} ${aria}`;
      })
      .join(' '),
  );
}

test.describe('CALLER', () => {
  test('5 番目のモードとしてナビ・ホーム・メニュー・パンくず・URL から開ける', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.app__nav button')).toHaveCount(5);
    await page.getByTestId('home-caller').click();
    await expect(page).toHaveURL(/#\/caller$/);
    await expect(page.getByTestId('nav-caller')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('crumb-section')).toHaveText('CALLER');
    await page.getByTestId('nav-simulation').click();
    await expect(page).toHaveURL(/#\/simulation$/);
    await page.getByTestId('menu-toggle').click();
    await page.getByTestId('menu-caller').click();
    await expect(page.getByTestId('caller-settings')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/#\/simulation$/);
  });

  test('固定 seed の 1 Leg を最後までコールする（誤答・入力エラー・BUST・GAME SHOT・情報の非開示）', async ({ page }) => {
    // seed 0x7e7e7e7e は、この試合に BUST が入る
    await fixRandom(page, 0x7e7e7e7e);
    await openCaller(page);
    await startElite(page);
    const visits = expectedVisits(presetSettings('elite'), 0x7e7e7e7e);
    expect(visits.some((v) => v.result === 'bust')).toBe(true);
    expect(visits.at(-1)!.result).toBe('checkout');
    let wrongGiven = 0;
    const wrongVisits = new Set<number>();
    // 開示の途中・確定表示の間も、一度描いたマーカー（同じ id）の座標が変わらないことを DOM の変化ごとに確かめる（R08）。
    await page.evaluate(() => {
      const seen = new Map<string, string>();
      const bad: string[] = [];
      let partial = 0;
      new MutationObserver(() => {
        const markers = [...document.querySelectorAll('[data-marker-kind="caller"]')];
        if (markers.length > 0 && markers.length < 3) partial += 1;
        for (const m of markers) {
          const id = m.getAttribute('data-testid')!;
          const t = m.getAttribute('transform')!;
          const prev = seen.get(id);
          if (prev !== undefined && prev !== t) bad.push(`${id}: ${prev} → ${t}`);
          seen.set(id, t);
        }
      }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['transform'] });
      (window as unknown as { callerMarkers: () => unknown }).callerMarkers = () => ({ bad, ids: seen.size, partial });
    });

    for (const [n, v] of visits.entries()) {
      // 開示中: 回答欄は無効、表示は開示済みの分だけ、区画名は出ない。
      await expect(input(page)).toBeDisabled();
      expect(await textOutsideBoard(page)).not.toMatch(REGION_TEXT);
      await expect(input(page)).toBeEnabled({ timeout: 10_000 });
      const shown = await page.getByTestId('caller-slots').locator('li').evaluateAll((items) =>
        items.map((li) => li.getAttribute('aria-label')),
      );
      expect(shown.filter((label) => !label!.endsWith('未表示'))).toHaveLength(v.darts.length);
      const boardDarts = v.darts.filter((d) => d.result === 'board').length;
      await expect(page.locator('[data-marker-kind="caller"]')).toHaveCount(boardDarts);
      expect(await textOutsideBoard(page)).not.toMatch(REGION_TEXT);
      await expect(page.getByTestId(`caller-left-0`)).toHaveText(String(v.start));
      await expect(page.getByTestId('caller-start-left')).toContainText(`開始 LEFT ${v.start}`);

      if (n === 0) {
        await input(page).fill('abc');
        await input(page).press('Enter');
        await expect(page.getByTestId('caller-feedback')).toContainText('0〜180 の整数');
        await input(page).fill(String((v.scored + 1) % 181));
        await page.getByTestId('caller-submit').click();
        await expect(page.getByTestId('caller-feedback')).toHaveText('不正解、もう一度');
        wrongGiven += 1;
        wrongVisits.add(n);
      }

      if (v.result === 'bust') {
        await input(page).fill('0'); // BUST に数値 0 は誤答
        await input(page).press('Enter');
        await expect(page.getByTestId('caller-feedback')).toHaveText('不正解、もう一度');
        wrongGiven += 1;
        wrongVisits.add(n);
        await page.getByTestId('caller-bust').click();
      } else if (v.result === 'checkout') {
        await page.getByTestId('caller-game-shot').click();
      } else {
        await input(page).fill(String(v.scored));
        await page.getByTestId('caller-submit').click();
      }
      // 確定表示（0.6 秒）の間に、結果と更新済みのスコアを見せる。
      await expect(page.getByTestId('caller-correct-result')).toHaveText(
        v.result === 'bust' ? 'BUST' : v.result === 'checkout' ? 'GAME SHOT' : `${v.scored} 点 → 残り ${v.remainingAfter}`,
      );
      await expect(page.getByTestId('caller-left-0')).toHaveText(String(v.remainingAfter));
      await expect(page.getByTestId('caller-last-0')).toHaveText(`直前 ${v.scored}`);
      await expect(page.locator('[data-marker-kind="caller"]')).toHaveCount(boardDarts);
    }

    const tracked = await page.evaluate(() => (window as unknown as { callerMarkers: () => { bad: string[]; ids: number; partial: number } }).callerMarkers());
    expect(tracked.bad).toEqual([]);
    expect(tracked.ids).toBe(visits.reduce((n, v) => n + v.darts.filter((d) => d.result === 'board').length, 0));
    expect(tracked.partial).toBeGreaterThan(0);

    await expect(page.getByTestId('caller-result')).toBeVisible();
    await expect(page.getByTestId('caller-result-visits')).toHaveText(String(visits.length));
    await expect(page.getByTestId('caller-result-wrong')).toHaveText(`${wrongGiven} / ${wrongVisits.size}`);
  });

  test('着弾の印は表示座標に置いた番号入りの丸で、数字は丸より手前、影・ハロー・アニメーションを持たない', async ({ page }) => {
    await fixRandom(page);
    await openCaller(page);
    await startElite(page);
    await expect(input(page)).toBeEnabled({ timeout: 10_000 });
    const found = await page.locator('.dartboard__markers').evaluate((layer) => {
      const groups = [...layer.querySelectorAll('[data-marker-kind="caller"]')];
      const numbers = [...layer.querySelectorAll('[data-testid="board-number"]')];
      return groups.map((g, i) => {
        const circle = g.querySelector('.dartboard__marker-caller') as SVGCircleElement;
        const cs = getComputedStyle(circle);
        const gs = getComputedStyle(g);
        const n = numbers[i]!;
        return {
          radius: parseFloat(cs.r),
          filter: cs.filter + gs.filter,
          animation: cs.animationName + gs.animationName,
          opacity: parseFloat(cs.opacity) * parseFloat(gs.opacity),
          centred: g.getAttribute('transform') === `translate(${n.getAttribute('x')} ${n.getAttribute('y')})`,
          // 番号の層は、どの丸よりも後（手前）に描く。
          onTop: groups.every((other) => (other.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0),
        };
      });
    });
    expect(found.length).toBeGreaterThan(0);
    for (const m of found) {
      expect(m).toEqual({ radius: 9, filter: 'nonenone', animation: 'nonenone', opacity: 1, centred: true, onTop: true });
    }
  });

  test('回答時間: 制限ちょうどまでは超過にせず、超えたら超過を表示しても正解まで進まない', async ({ page }) => {
    await fixRandom(page);
    await openCaller(page);
    await page.getByTestId('caller-limit-on').check();
    await page.getByTestId('caller-limit-seconds').selectOption('custom');
    await page.getByTestId('caller-limit-custom').fill('1');
    await startElite(page);
    const v = expectedVisits(presetSettings('elite'))[0];
    await expect(input(page)).toBeEnabled({ timeout: 10_000 });
    await expect(page.getByTestId('caller-clock')).toHaveText('残り 1 秒');
    await expect(page.getByTestId('caller-clock')).toHaveText('残り 0 秒・時間超過', { timeout: 5_000 });
    await expect(input(page)).toBeEnabled();
    await input(page).fill(String(v.scored));
    await input(page).press('Enter');
    // 回答はこれだけ。残り点は聞かず、超過の表示を保ったまま確定する。
    await expect(page.getByTestId('caller-correct')).toBeVisible();
    await expect(page.getByTestId('caller-clock')).toHaveText('残り 0 秒・時間超過');
  });

  test('非表示になると中断し、明示的に再開するまで時間も開示も止まる', async ({ page }) => {
    await fixRandom(page);
    await openCaller(page);
    await startElite(page);
    await expect(input(page)).toBeEnabled({ timeout: 10_000 });
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByTestId('caller-paused')).toBeVisible();
    await expect(input(page)).toBeDisabled();
    const clock = await page.getByTestId('caller-clock').textContent();
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('caller-clock')).toHaveText(clock!);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.getByTestId('caller-paused')).toBeVisible();
    // 設定へ戻っても試合は残り、続きから再開できる。
    await page.getByTestId('caller-to-settings').click();
    await expect(page.getByTestId('caller-suspended')).toBeVisible();
    await page.getByTestId('caller-resume-from-settings').click();
    await page.getByTestId('caller-resume').click();
    await expect(input(page)).toBeEnabled();
  });

  test('直接入力の範囲外は開始できず、現在のモデルの対応範囲を示す', async ({ page }) => {
    await openCaller(page);
    await page.getByTestId('caller-preset-0').selectOption('custom');
    await page.getByTestId('caller-first9-0').fill('70');
    await page.getByTestId('caller-average-0').fill('80');
    await page.getByTestId('caller-start').click();
    await expect(page.getByTestId('caller-issue-ability-0')).toContainText('45.0〜75.0');
    await expect(page.getByTestId('caller-play')).toHaveCount(0);
  });

  test('2 人対戦: 両選手のスコアと投擲中の選手を文字でも示す', async ({ page }) => {
    await fixRandom(page);
    await openCaller(page);
    await page.getByTestId('caller-players-2').check();
    await page.getByTestId('caller-best-of').selectOption('3');
    await page.getByTestId('caller-start').click();
    const first = expectedVisits(presetSettings('intermediate', { players: 2, bestOf: 3 }), undefined, 1)[0];
    await expect(page.getByTestId('caller-leg')).toContainText('Best of 3');
    await expect(page.getByTestId(`caller-player-${first.player}`)).toHaveAttribute('aria-current', 'true');
    await expect(page.getByTestId(`caller-player-${first.player}`)).toContainText('投擲中');
    await expect(page.getByTestId(`caller-player-${1 - first.player}`)).not.toContainText('投擲中');
  });
});

/** 縦向きの各幅に加え、スマートフォンの横向き 2 種と、幅 390px の端末で 200% に拡大した相当（195px）。 */
const VIEWPORTS = [
  ...[320, 360, 390, 768, 1024, 1440].map((width) => ({ width, height: width < 768 ? 740 : 900, name: `画面幅 ${width}px` })),
  { width: 667, height: 375, name: '横向き 667×375' },
  { width: 844, height: 390, name: '横向き 844×390' },
  { width: 195, height: 422, name: '200% 拡大相当 195px' },
];

// オーナーの実機確認（2026-12-22）: 盤面と残り点が画面の外、OS のキーボードが覆う、どの投か分からない。
// 標準幅と狭い端末幅。テンキーは画面の高さに合わせて大きくする（2026-12-24）。
for (const { width, height, minKey } of [{ width: 390, height: 664, minKey: 52 }, { width: 360, height: 640, minKey: 50 }])
for (const players of [1, 2] as const) test(`CALLER のスマホ（${width}×${height}・${players}人）: 残り点・盤面・テンキーが 1 画面に収まり、印は投げた順の番号で、前の投擲は残らない`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await fixRandom(page);
  await openCaller(page);
  if (players === 2) await page.getByTestId('caller-players-2').click();
  await startElite(page);
  // テンキーの並びは端末の数字キーボードと同じ（1-2-3 / 4-5-6 / 7-8-9 / C-0-⌫）。
  const key = async (name: string) => (await page.getByTestId(`caller-key-${name}`).boundingBox())!;
  const rows = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9']];
  const boxes = await Promise.all(rows.map((row) => Promise.all(row.map(key))));
  for (const [r, row] of boxes.entries()) {
    for (const [c, box] of row.entries()) {
      expect(box.y).toBeCloseTo(row[0]!.y, 0);
      expect(box.x).toBeCloseTo(boxes[0]![c]!.x, 0);
      if (c > 0) expect(box.x).toBeGreaterThan(row[c - 1]!.x);
      if (r > 0) expect(box.y).toBeGreaterThan(boxes[r - 1]![c]!.y);
    }
  }
  const [clear, zero, back] = [await key('clear'), await key('0'), await key('back')];
  expect(clear.x).toBeCloseTo(boxes[0]![0]!.x, 0);
  expect(clear.y).toBeCloseTo(zero.y, 0);
  expect(back.y).toBeCloseTo(zero.y, 0);
  for (const box of [...boxes.flat(), clear, zero, back]) expect(box.height).toBeGreaterThanOrEqual(minKey);
  expect(zero.x).toBeCloseTo(boxes[0]![1]!.x, 0);
  expect(back.x).toBeCloseTo(boxes[0]![2]!.x, 0);
  expect(zero.y).toBeGreaterThan(boxes[2]![1]!.y);
  for (const v of expectedVisits(presetSettings('elite', { players })).slice(0, 3)) {
    await expect(input(page)).toBeEnabled({ timeout: 10_000 });
    for (const target of [
      page.getByTestId(`caller-left-${v.player}`),
      page.locator('.caller__board .dartboard__svg'),
      page.getByTestId('caller-keypad'),
      page.getByTestId('caller-submit'),
      page.getByTestId('caller-pause'),
      page.getByTestId('caller-abort'),
    ]) {
      await expect(target).toBeInViewport({ ratio: 1 });
    }
    // 中断・中止はテンキーの枠に入れない。
    await expect(page.getByTestId('caller-answer').getByTestId('caller-pause')).toHaveCount(0);
    // OS のキーボードは出さない。
    await expect(input(page)).toHaveAttribute('inputmode', 'none');
    // 盤面の印は、このビジットの盤面に刺さった投だけを、投げた順の番号で示す。
    const onBoard = await page
      .locator('[data-testid^="caller-slot-"]')
      .evaluateAll((items) => items.flatMap((li, i) => (li.getAttribute('aria-label')!.endsWith('盤面') ? [String(i + 1)] : [])));
    await expect(page.getByTestId('board-number')).toHaveText(onBoard);
    const type = async (value: number) => {
      for (const ch of String(value)) await page.getByTestId(`caller-key-${ch}`).click();
      await page.getByTestId('caller-submit').click();
    };
    // 誤答の知らせも、同じ画面の中に出る。
    await type(v.scored === 0 ? 1 : 0);
    await expect(page.getByTestId('caller-feedback')).toHaveText('不正解、もう一度');
    await expect(page.getByTestId('caller-feedback')).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('caller-keypad')).toBeInViewport({ ratio: 1 });
    // C で全部消し、1 文字消すも効く。テンキーを押した後の Enter でもそのまま確定する（数字が増えない）。
    await page.getByTestId('caller-key-clear').click();
    await expect(input(page)).toHaveValue('');
    await page.getByTestId('caller-key-9').click();
    await page.getByTestId('caller-key-back').click();
    for (const ch of String(v.scored)) await page.getByTestId(`caller-key-${ch}`).click();
    const before = await page.evaluate(() => Math.round(window.scrollY));
    await page.keyboard.press('Enter');
    // 「正解」の表示の間も、画面は上下に動かない。
    await expect(page.getByTestId('caller-correct')).toBeVisible();
    expect(await page.evaluate(() => Math.round(window.scrollY))).toBe(before);
    await expect(page.getByTestId('caller-correct')).toBeHidden({ timeout: 5_000 });
  }
});

// 利用者の声（2026-12-24）: 誤答のあと ⌫ で全部消え、直したつもりの答えがまた誤答になる。
test('CALLER: 誤答のあとの ⌫ と物理キーボードの Backspace は 1 文字だけ消し、続けて直して確定できる', async ({ page }) => {
  await fixRandom(page);
  await openCaller(page);
  await startElite(page);
  const v = expectedVisits(presetSettings('elite'))[0]!;
  expect(v.result).toBe('normal');
  const answer = String(v.scored);
  const last = answer.at(-1)!;
  const slip = last === '4' ? '7' : '4';
  await expect(input(page)).toBeEnabled({ timeout: 10_000 });
  for (const ch of answer.slice(0, -1) + slip) await page.getByTestId(`caller-key-${ch}`).click();
  await page.getByTestId('caller-submit').click();
  await expect(page.getByTestId('caller-feedback')).toHaveText('不正解、もう一度');
  await page.getByTestId('caller-key-back').click();
  await expect(input(page)).toHaveValue(answer.slice(0, -1));
  // もう一度まちがえ、今度は物理キーボードで直す。
  await page.keyboard.type(slip);
  await page.getByTestId('caller-submit').click();
  await expect(input(page)).toBeFocused();
  await page.keyboard.press('Backspace');
  await expect(input(page)).toHaveValue(answer.slice(0, -1));
  await page.keyboard.type(last);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('caller-correct')).toBeVisible();
});

test('CALLER: テンキーと右の列のボタンは、押している間の見た目が変わる', async ({ page }) => {
  await fixRandom(page);
  await openCaller(page);
  await startElite(page);
  await expect(input(page)).toBeEnabled({ timeout: 10_000 });
  for (const id of ['caller-key-7', 'caller-bust', 'caller-submit']) {
    const button = page.getByTestId(id);
    await button.hover();
    const look = () => button.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).transform]);
    await page.waitForTimeout(300); // ホバーの色に変わり切ってから、押した色と比べる
    const before = await look();
    await page.mouse.down();
    await expect.poll(async () => (await look())[0]).not.toBe(before[0]); // 背景色は短い transition で変わる
    const pressed = await look();
    // 指をずらして離せば、押したことにならない。
    await page.mouse.move(0, 0);
    await page.mouse.up();
    expect(pressed[1]).not.toBe(before[1]);
  }
  await expect(input(page)).toHaveValue('');
  await expect(page.getByTestId('caller-feedback')).toHaveText('');
});

// オーナー指示（2026-12-22）: PC 幅ではテンキーを右下に置く。高さの低い画面でも画面の中に収める。
for (const height of [800, 650]) {
  test(`CALLER の PC 幅（1280×${height}）: テンキーは右下で、盤面の下端とそろい、画面に収まる`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height });
    await fixRandom(page);
    await openCaller(page);
    await startElite(page);
    await expect(input(page)).toBeEnabled({ timeout: 10_000 });
    await expect(page.getByTestId('caller-keypad')).toBeInViewport({ ratio: 1 });
    const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
    const [board, answer] = [await box('.caller__board'), await box('[data-testid="caller-answer"]')];
    expect(answer.x).toBeGreaterThan(board.x + board.width);
    expect(answer.y + answer.height).toBeCloseTo(board.y + board.height, 0);
  });
}

for (const theme of ['dark', 'light'] as const) {
  for (const { width, height, name } of VIEWPORTS) {
    test(`CALLER の${name}（${theme}）: 横スクロール・重なり・隠れがない`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((t) => localStorage.setItem('oas.preferences.v1', JSON.stringify({ version: 1, preferredDoubles: [], setupMainTarget: 'T20', theme: t })), theme);
      await fixRandom(page);
      await openCaller(page);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await startElite(page);
      await expect(input(page)).toBeEnabled({ timeout: 10_000 });
      const layout = await page.evaluate(() => {
        const rect = (id: string) => document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
        const boxes = ['caller-scoreboard', 'caller-slots', 'caller-answer'].map(rect);
        const board = document.querySelector('.caller__board .dartboard__svg')!.getBoundingClientRect();
        const all = [...boxes, board];
        const overlaps = all.flatMap((a, i) =>
          all.slice(i + 1).filter((b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1),
        ).length;
        const controls = ['caller-input', 'caller-submit', 'caller-bust', 'caller-game-shot'].map(rect);
        return {
          scrollWidth: document.documentElement.scrollWidth,
          overlaps,
          outside: controls.filter((r) => r.left < 0 || r.right > window.innerWidth + 0.5 || r.width < 1).length,
        };
      });
      expect(layout.scrollWidth).toBeLessThanOrEqual(width);
      expect(layout.overlaps).toBe(0);
      expect(layout.outside).toBe(0);
    });
  }
}
