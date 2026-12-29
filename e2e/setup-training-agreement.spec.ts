/**
 * 完了条件: SETUP のおすすめを画面から回答すれば、同じ条件の TRAINING で必ず正解になる。
 * 別ページの SETUP に、出題と同じ開始残り・着弾を入れて NEXT を読み、その番号を TRAINING で答える。
 */
import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_TRAINING_SETTINGS } from '../src/engine/training/questions';
import { generateQuestions } from '../src/engine/training/sampling';

/** 画面の表記（T20・S-BULL など）から盤面の区画。 */
const segmentOf = (dartId: string) =>
  dartId === 'S-BULL' ? 'segment-outer-bull' : dartId === 'D-BULL' ? 'segment-inner-bull' : `segment-${dartId.toLowerCase()}${dartId.startsWith('S') ? '-outer' : ''}`;

/** SETUP 画面が次に狙うと示す的。 */
async function setupNext(page: Page, start: string, throws: readonly string[]): Promise<string> {
  await page.goto('/');
  await page.getByTestId('nav-setup').click();
  await page.getByTestId('score-input').fill(start);
  if (throws.length === 0) {
    return (await page.getByTestId('standard-route').locator('[data-dart]').first().getAttribute('data-dart'))!;
  }
  await page.getByTestId('recovery-toggle').click();
  await throwAll(page, throws);
  return nextOf(page);
}

/** 盤面の下に出る、次に狙う的。残しの候補の一覧で出るときも、先頭が推奨。 */
async function nextOf(page: Page): Promise<string> {
  const route = page.getByTestId('recovery-next-route').locator('li');
  const proposal = page.getByTestId('recovery-next-visit').locator('.next-target__proposal-route');
  return (await route.or(proposal).first().textContent())!;
}

async function throwAll(page: Page, throws: readonly string[]) {
  // S-BULL は輪なので、中心（D-BULL）を避けて上寄りを押す。
  for (const id of throws) {
    const segment = page.getByTestId(segmentOf(id));
    if (id !== 'S-BULL') await segment.click();
    else {
      const box = (await segment.boundingBox())!;
      await segment.click({ position: { x: box.width / 2, y: box.height * 0.15 } });
    }
  }
}

/** 保存された履歴（古い順）。 */
const historyOf = (page: Page) =>
  page.evaluate(
    () =>
      (JSON.parse(window.localStorage.getItem('oas.training.v1')!) as {
        records: { problemKey: string; learningCorrect: boolean }[];
      }).records,
  );

async function startSession(page: Page) {
  await page.goto('/');
  await page.getByTestId('nav-training').click();
  await page.getByTestId('training-mode-setup').click();
  await page.getByTestId('start-training').click();
}

test('SETUP のおすすめを TRAINING（10 問 = 1 投調整 8・1 投目 2）で答えると全問正解になる', async ({ page, context }) => {
  test.setTimeout(120_000);
  const setup = await context.newPage();
  await startSession(page);
  let adjust = 0;
  for (let index = 1; index <= 10; index += 1) {
    await expect(page.getByTestId('training-progress')).toHaveText(`${index} / 10 問目`);
    const isAdjust = (await page.getByTestId('training-context').count()) > 0;
    adjust += Number(isAdjust);
    const start = isAdjust
      ? await page.getByTestId('training-context-start').textContent()
      : await page.getByTestId('status-left').textContent();
    const throws = isAdjust ? (await page.getByTestId('training-context-throws').textContent())!.split(' → ') : [];
    const next = await setupNext(setup, start!, throws);
    const label = `${start} ${throws.join('-')} → ${next}`;

    await page.getByTestId(`wedge-${next.slice(1)}`).click();
    await page.getByTestId('training-submit').click();
    await expect(page.getByTestId('training-verdict'), label).toContainText('正解');
    await expect(page.getByTestId('training-verdict'), label).not.toContainText('不正解');
    await expect(page.getByTestId('training-recommended').locator('.training__compare-route'), label).toHaveText(
      isAdjust ? next.slice(1) : next,
    );
    if (index < 10) await page.getByTestId('training-next').click();
  }
  expect(adjust).toBe(8);
  await expect(page.getByTestId('stat-attempts')).toHaveText('10');
  await expect(page.getByTestId('stat-accuracy')).toHaveText('100%');
});

test('間違えたあとの復習を含むセットでも、SETUP のおすすめで答えれば正解になり、履歴と正答率へ入る', async ({ page }) => {
  test.setTimeout(120_000);
  // 出題の seed は開始時刻から決まるので、時刻を固定して 2 セットの出題を決める。
  const [firstSeed, secondSeed] = [1, 2];
  await page.clock.setFixedTime(firstSeed);
  await startSession(page);
  // 1 は、171 以上から 1 本でテンパイを作れる番号にならない。
  for (let index = 1; index <= 10; index += 1) {
    await page.getByTestId('wedge-1').click();
    await page.getByTestId('training-submit').click();
    await expect(page.getByTestId('training-result')).toBeVisible();
    if (index < 10) await page.getByTestId('training-next').click();
  }
  const before = Number((await page.getByTestId('stat-accuracy').textContent())!.replace('%', ''));
  const missed = (await historyOf(page)).filter((item) => !item.learningCorrect).map((item) => item.problemKey);
  expect(missed.length).toBeGreaterThan(0);

  // 苦手を優先する（既定）2 セット目を、SETUP のおすすめで答え直す。
  await page.clock.setFixedTime(secondSeed);
  await startSession(page);
  for (let index = 1; index <= 10; index += 1) {
    const isAdjust = (await page.getByTestId('training-context').count()) > 0;
    const start = isAdjust
      ? await page.getByTestId('training-context-start').textContent()
      : await page.getByTestId('status-left').textContent();
    const throws = isAdjust ? (await page.getByTestId('training-context-throws').textContent())!.split(' → ') : [];
    const other = await page.context().newPage();
    const next = await setupNext(other, start!, throws);
    await other.close();
    await page.getByTestId(`wedge-${next.slice(1)}`).click();
    await page.getByTestId('training-submit').click();
    const label = `${start} ${throws.join('-')} → ${next}`;
    await expect(page.getByTestId('training-verdict'), label).toContainText('正解');
    await expect(page.getByTestId('training-verdict'), label).not.toContainText('不正解');
    if (index < 10) await page.getByTestId('training-next').click();
  }
  await expect(page.getByTestId('stat-attempts')).toHaveText('20');
  // 1 セット目で間違えた問題が再出題され、その正解が履歴へ入っている。
  const second = (await historyOf(page)).slice(10);
  expect(second).toHaveLength(10);
  expect(second.filter((item) => !item.learningCorrect)).toEqual([]);
  // 同じ seed で復習を切ると出ない問題だけを数える（たまたま重なった問題を復習と数えない）。
  const withoutReview = generateQuestions({
    settings: { ...DEFAULT_TRAINING_SETTINGS, mode: 'setup', reviewWeakFirst: false },
    seed: secondSeed,
    count: 10,
  }).map((question) => question.problemKey);
  const reviewed = second.filter((item) => missed.includes(item.problemKey) && !withoutReview.includes(item.problemKey));
  expect(reviewed.length).toBeGreaterThan(0);
  const after = Number((await page.getByTestId('stat-accuracy').textContent())!.replace('%', ''));
  expect(after).toBeGreaterThan(before);
});

for (const [start, aim, segment, leave] of [
  ['172', 'S20', 'segment-s20-outer', '32'],
  ['181', 'T15', 'segment-t15', '16'],
  ['202', 'D-BULL', 'segment-inner-bull', '32'],
] as const) {
  test(`${start}: T20 が 2 本入ったら NEXT と盤面は ${aim}。S20 に落ちたら計算し直し、Undo で戻る`, async ({ page }) => {
    await setupNext(page, start, ['T20', 'S20']);
    await expect(page.getByTestId('next-remaining')).toHaveText(String(Number(start) - 80));
    await page.getByTestId('undo-button').click();
    await throwAll(page, ['T20']);
    expect(await nextOf(page)).toBe(aim);
    await expect(page.getByTestId(segment)).toHaveAttribute('data-highlighted', 'true');
    await page.getByTestId(segment).click();
    await expect(page.getByTestId('next-remaining')).toHaveText(leave);
  });
}
