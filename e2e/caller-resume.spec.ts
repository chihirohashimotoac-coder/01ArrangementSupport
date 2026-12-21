/**
 * CALLER Phase 3: 実ブラウザ（IndexedDB）での保存・再読み込み・再開。
 * テストダブルを使わず、製品の画面と保存先をそのまま動かす。
 * A5（衝突で止めて選択肢）・A7（未保存の明示）・A8/A9（同じ位置から再開）・A13（オフライン）。
 */
import { expect, test, type Page } from '@playwright/test';
import type { CallerVisit } from '../src/engine/caller/match';
import { expectedVisits, fixRandom, presetSettings } from './callerExpect';

const visits = expectedVisits(presetSettings('elite'));
const input = (page: Page) => page.getByTestId('caller-input');

async function startElite(page: Page) {
  await page.goto('/#/caller');
  await expect(page.getByTestId('caller-start')).toBeEnabled();
  await page.getByTestId('caller-preset-0').selectOption('elite');
  await page.getByTestId('caller-tempo').selectOption('500');
  await page.getByTestId('caller-start').click();
  await expect(page.getByTestId('caller-play')).toBeVisible();
}

/** 開示を待って正しく回答し、確定表示が終わるまで待つ。 */
async function answerCorrectly(page: Page, v: CallerVisit) {
  await expect(input(page)).toBeEnabled({ timeout: 10_000 });
  if (v.result === 'bust') await page.getByTestId('caller-bust').click();
  else if (v.result === 'checkout') await page.getByTestId('caller-game-shot').click();
  else {
    await input(page).fill(String(v.scored));
    await input(page).press('Enter');
    await expect(page.getByTestId('caller-score-fixed')).toBeVisible();
    await input(page).fill(String(v.remainingAfter));
    await input(page).press('Enter');
  }
  await expect(page.getByTestId('caller-left-0')).toHaveText(String(v.remainingAfter));
}

/** 画面に出ている投擲表示（開示済みの各本の読み上げ名）と残り点。 */
async function shown(page: Page) {
  await expect(input(page)).toBeEnabled({ timeout: 10_000 });
  return {
    slots: await page.getByTestId('caller-slots').locator('li').evaluateAll((li) => li.map((x) => x.getAttribute('aria-label'))),
    left: await page.getByTestId('caller-left-0').textContent(),
    start: await page.getByTestId('caller-start-left').textContent(),
  };
}

/** 保存先にある進行中の試合（製品と同じ DB を読むだけ）。 */
async function stored(page: Page) {
  return page.evaluate(
    () =>
      new Promise<{ revision: number; status: string; completedVisits: number; pending: boolean; draft: string | null; updatedAt: number } | null>((resolve, reject) => {
        const req = indexedDB.open('oas-caller', 1);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['meta', 'sessions'], 'readonly');
          const meta = tx.objectStore('meta').get('active');
          meta.onsuccess = () => {
            if (meta.result === undefined) return resolve(null);
            const row = tx.objectStore('sessions').get(meta.result.sessionId);
            row.onsuccess = () => {
              const s = row.result.session;
              resolve({
                revision: s.revision,
                status: s.status,
                completedVisits: s.completedVisits,
                pending: s.pending !== null,
                draft: s.pending?.draft?.text ?? null,
                updatedAt: s.updatedAt,
              });
            };
          };
          tx.oncomplete = () => db.close();
        };
      }),
  );
}

test.describe('CALLER 保存と再開（実ブラウザ）', () => {
  test('回答途中で再読み込み（オフライン）しても、保存した位置の同じ表示から再開できる', async ({ page, context }) => {
    await fixRandom(page);
    await startElite(page);
    await page.waitForFunction(() => navigator.serviceWorker?.controller !== null, undefined, { timeout: 20_000 });
    await answerCorrectly(page, visits[0]);
    await answerCorrectly(page, visits[1]);
    const before = await shown(page);
    await expect.poll(async () => (await stored(page))?.completedVisits).toBe(2);
    await expect.poll(async () => (await stored(page))?.pending).toBe(true);
    // 未送信の入力も、回答中のチェックポイント（1 秒ごと）で保存される
    await input(page).fill('12');
    await expect.poll(async () => (await stored(page))?.draft, { timeout: 5000 }).toBe('12');

    await context.setOffline(true);
    await page.reload();
    await expect(page.getByTestId('caller-saved')).toContainText('回答済み 2 ビジット');
    await expect(page.getByTestId('caller-saved-lost')).toHaveCount(0);
    await page.getByTestId('caller-resume-saved').click();
    await expect(page.getByTestId('caller-paused')).toBeVisible();
    await page.getByTestId('caller-resume').click();
    expect(await shown(page)).toEqual(before);
    await expect(input(page)).toHaveValue('12');
    await answerCorrectly(page, visits[2]);
    await expect.poll(async () => (await stored(page))?.completedVisits).toBe(3);
    await context.setOffline(false);
  });

  test('別タブが先に進めた試合は上書きせず、衝突として止めて設定へ戻れる', async ({ page, context }) => {
    await fixRandom(page);
    await startElite(page);
    await answerCorrectly(page, visits[0]);
    await expect(input(page)).toBeEnabled({ timeout: 10_000 });
    await page.getByTestId('caller-pause').click();
    await expect(page.getByTestId('caller-paused')).toBeVisible();
    await expect.poll(async () => (await stored(page))?.status).toBe('paused');

    const other = await context.newPage();
    await other.goto('/#/caller');
    await other.getByTestId('caller-resume-saved').click();
    await other.getByTestId('caller-resume').click();
    await answerCorrectly(other, visits[1]);
    await expect.poll(async () => (await stored(other))?.completedVisits).toBe(2);

    // 元のタブで再開すると、保存は衝突し、再試行・保存なしの続行は出さない。
    await page.getByTestId('caller-resume').click();
    await expect(page.getByTestId('caller-failure')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('caller-failure-reason')).toContainText('別のタブなどで同じ練習が更新された');
    await expect(page.getByTestId('caller-retry')).toHaveCount(0);
    await expect(page.getByTestId('caller-continue-unsaved')).toHaveCount(0);
    await page.getByTestId('caller-abandon').click();
    await expect(page.getByTestId('caller-saved')).toContainText('回答済み 2 ビジット');

    // 別タブの進行はそのまま残り、続けて保存できる。
    await answerCorrectly(other, visits[2]);
    await expect.poll(async () => (await stored(other))?.completedVisits).toBe(3);
    await expect(other.getByTestId('caller-failure')).toHaveCount(0);
  });

  test('保存せずに続けた進行は、再読み込み後に最新として扱わず、最後に保存できた位置を明示する', async ({ page }) => {
    await fixRandom(page);
    await startElite(page);
    await answerCorrectly(page, visits[0]);
    const savedView = await shown(page);
    await expect.poll(async () => (await stored(page))?.completedVisits).toBe(1);

    // 製品のコードには触れず、このページの IndexedDB の書き込みだけを容量不足で失敗させる。
    await page.evaluate(() => {
      const fail = () => {
        throw new DOMException('quota', 'QuotaExceededError');
      };
      IDBObjectStore.prototype.put = fail;
      IDBObjectStore.prototype.add = fail;
    });
    await expect(page.getByTestId('caller-failure')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('caller-failure-reason')).toContainText('保存容量が足りない');
    await page.getByTestId('caller-continue-unsaved').click();
    await expect(page.getByTestId('caller-unsaved')).toBeVisible();
    await answerCorrectly(page, visits[1]);
    await answerCorrectly(page, visits[2]);

    await page.reload();
    await expect(page.getByTestId('caller-saved')).toContainText('回答済み 1 ビジット');
    await expect(page.getByTestId('caller-saved-lost')).toContainText('最後に保存できた時点（回答済み 1 ビジット）');
    await page.getByTestId('caller-resume-saved').click();
    await page.getByTestId('caller-resume').click();
    expect(await shown(page)).toEqual(savedView);
  });

  test('中止した練習は履歴に残り、再読み込み後も詳細を開ける。全削除しても進行中の試合は消えない', async ({ page }) => {
    await fixRandom(page);
    await startElite(page);
    await answerCorrectly(page, visits[0]);
    await answerCorrectly(page, visits[1]);
    await page.getByTestId('caller-abort').click();
    await page.getByTestId('caller-abort-dialog-confirm').click();
    await expect(page.getByTestId('caller-result-visits')).toHaveText('2');
    await page.getByTestId('caller-result-settings').click();

    // 次の試合を始めて進行中にしておく（固定乱数のままだと試合 ID が前の試合と同じになるので、値を変える）。
    await page.evaluate(() => {
      crypto.getRandomValues = <T extends ArrayBufferView | null>(array: T): T => {
        if (array !== null) new Uint8Array(array.buffer, array.byteOffset, array.byteLength).fill(0x42);
        return array;
      };
    });
    await page.getByTestId('caller-start').click();
    await expect(page.getByTestId('caller-play')).toBeVisible();
    await expect.poll(async () => (await stored(page))?.status).toBe('active');

    await page.reload();
    await page.getByTestId('caller-open-history').click();
    await expect(page.getByTestId('caller-history-item')).toHaveCount(1);
    await page.getByTestId('caller-history-item').click();
    await expect(page.getByTestId('caller-result-visits')).toHaveText('2');
    await page.getByTestId('caller-history-back').click();
    await page.getByTestId('caller-history-clear').click();
    await page.getByTestId('caller-history-confirm-confirm').click();
    await expect(page.getByTestId('caller-history-empty')).toBeVisible();
    await page.getByTestId('caller-history-back').click();
    await expect(page.getByTestId('caller-saved')).toContainText('回答済み 0 ビジット');
    expect((await stored(page))?.status).toBe('active');
  });
});
