/**
 * CALLER Phase 4（全体統合）: 実エンジン・固定 seed の 1 試合を、画面で最後までコールする。
 * 2 人・異なる実力（最上位 対 上級）・Bo3 の 1 試合に、BOUNCE OUT・遮蔽による狙いの切替・好みによる A 評価の選択・
 * BUST・通常の 0 点が入る seed を選び、誤答・時間超過・中断・再読み込みからの再開・結果・履歴の明細までを通す。
 * 正解と期待値は、同じ seed のエンジンで先に求めた投擲列から、画面とは独立に数える（callerExpect.ts）。
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Page } from '@playwright/test';
import { CALLER_PRESETS } from '../src/engine/caller/ability';
import { expectedVisits, fixRandom, presetSettings } from './callerExpect';

/** 全バイト 0x55 の乱数（seed 0x55555555）。下の fixture の前提をテストの冒頭で確かめる。 */
const SEED_BYTE = 0x55;
const SEED = 0x55555555;
const ability = (id: string) => {
  const p = CALLER_PRESETS.find((x) => x.id === id)!;
  return { first9: p.first9, average: p.average };
};
const SETTINGS = presetSettings('elite', {
  players: 2,
  bestOf: 3,
  sameAbility: false,
  abilities: [ability('elite'), ability('advanced')],
  presetIds: ['elite', 'advanced'],
  timeLimitSeconds: 3,
});
const visits = expectedVisits(SETTINGS, SEED);
const darts = visits.flatMap((v) => v.darts);

const input = (page: Page) => page.getByTestId('caller-input');

/** 選手別の表から、指定した行の各選手の値を読む。 */
async function playerRow(page: Page, label: string): Promise<string[]> {
  const row = page.getByTestId('caller-result-players').locator('tbody tr').filter({ has: page.locator('th', { hasText: label }) });
  return row.locator('td').allTextContents();
}

/** 期待される選手別の値（画面の集計とは別に、投擲列から数える）。 */
function expectedPlayer(p: number) {
  const own = visits.filter((v) => v.player === p);
  const legsWon = visits.filter((v) => v.player === p && v.result === 'checkout').length;
  const recorded = own.reduce((n, v) => n + v.recordedDarts, 0);
  const points = own.reduce((n, v) => n + v.scored, 0);
  return {
    average: ((3 * points) / recorded).toFixed(2),
    legs: `${legsWon} / ${new Set(visits.map((v) => v.leg)).size}`,
    darts: `${own.reduce((n, v) => n + v.actualDarts, 0)} / ${recorded}`,
    busts: String(own.filter((v) => v.result === 'bust').length),
    bounces: own.flatMap((v) => v.darts).filter((d) => d.result === 'bounce').length,
  };
}

/** 明細の着弾の表記（画面の実装とは別に書く: OUT・BOUNCE OUT・区画。シングルの内側・外側は S にまとめる）。 */
function dartText(d: (typeof darts)[number]): string {
  if (d.result === 'out') return 'OUT';
  if (d.result === 'bounce') return 'BOUNCE OUT';
  const r = d.region ?? d.dartId;
  return /^S[IO]\d+$/.test(r) ? `S${r.slice(2)}` : r;
}

/** 正しく回答する（BUST・GAME SHOT はボタン、通常は獲得点 → 残り）。 */
async function answerRight(page: Page, v: (typeof visits)[number]) {
  if (v.result === 'bust') await page.getByTestId('caller-bust').click();
  else if (v.result === 'checkout') await page.getByTestId('caller-game-shot').click();
  else {
    await input(page).fill(String(v.scored));
    await input(page).press('Enter');
    await expect(page.getByTestId('caller-score-fixed')).toBeVisible();
    await input(page).fill(String(v.remainingAfter));
    await input(page).press('Enter');
  }
}

test.describe('CALLER 全体統合（実プレイ）', () => {
  test('fixture: 1 試合に BOUNCE OUT・遮蔽の切替・好みの A 評価・BUST・通常の 0 点・複数 Leg が入る', () => {
    expect(darts.some((d) => d.result === 'bounce')).toBe(true);
    expect(darts.some((d) => d.switched)).toBe(true);
    expect(darts.some((d) => d.planReason === 'preference' && d.planGrade === 'A')).toBe(true);
    expect(visits.some((v) => v.result === 'bust')).toBe(true);
    expect(visits.some((v) => v.result === 'normal' && v.scored === 0)).toBe(true);
    expect(new Set(visits.map((v) => v.leg)).size).toBe(3);
    expect(new Set(visits.filter((v) => v.result === 'checkout').map((v) => v.player)).size).toBe(2);
  });

  test('2 人・異なる実力の Bo3 を最後までコールし、結果と履歴の明細が投擲列からの独立集計と一致する', async ({ page }) => {
    test.setTimeout(240_000);
    await fixRandom(page, SEED_BYTE);
    await page.goto('/#/caller');
    await expect(page.getByTestId('caller-start')).toBeEnabled();
    await page.getByTestId('caller-players-2').check();
    await page.getByTestId('caller-best-of').selectOption('3');
    await page.getByTestId('caller-split-ability').check();
    await page.getByTestId('caller-preset-0').selectOption('elite');
    await page.getByTestId('caller-preset-1').selectOption('advanced');
    await page.getByTestId('caller-tempo').selectOption('500');
    await page.getByTestId('caller-limit-on').check();
    await page.getByTestId('caller-limit-seconds').selectOption('3');
    await page.getByTestId('caller-start').click();
    await expect(page.getByTestId('caller-play')).toBeVisible();

    const zeroVisit = visits.findIndex((v) => v.result === 'normal' && v.scored === 0);
    const bustVisit = visits.findIndex((v) => v.result === 'bust');
    const bounceVisit = visits.findIndex((v) => v.darts.some((d) => d.result === 'bounce'));
    const OVER = 1;
    const RELOAD = 5;
    const PAUSE = 8;
    let wrong = 0;
    const wrongVisits = new Set<number>();
    const miss = async (n: number, act: () => Promise<void>) => {
      await act();
      await expect(page.getByTestId('caller-feedback')).toHaveText('不正解、もう一度');
      wrong += 1;
      wrongVisits.add(n);
    };

    for (const [n, v] of visits.entries()) {
      if (n > 0 && visits[n - 1].leg !== v.leg) {
        await expect(page.getByTestId('caller-leg-break')).toBeVisible();
        await page.getByTestId('caller-next-leg').click();
      }
      await expect(input(page)).toBeEnabled({ timeout: 15_000 });
      await expect(page.getByTestId(`caller-left-${v.player}`)).toHaveText(String(v.start));
      if (n === 0) {
        // スマートフォンでは数字キーボードを出し、確定は明示（Enter・「完了」・確定ボタン）だけ
        await expect(input(page)).toHaveAttribute('inputmode', 'numeric');
        await expect(input(page)).toHaveAttribute('pattern', '[0-9]*');
        await expect(input(page)).toHaveAttribute('enterkeyhint', 'done');
      }
      if (n === bounceVisit) {
        const labels = await page.getByTestId('caller-slots').locator('li').evaluateAll((li) => li.map((x) => x.getAttribute('aria-label')));
        expect(labels.some((l) => l!.includes('BOUNCE OUT'))).toBe(true);
      }
      if (n === RELOAD) {
        // 回答中に再読み込みしても、同じビジットの同じ表示から続く
        await page.reload();
        await page.getByTestId('caller-resume-saved').click();
        await expect(page.getByTestId('caller-paused')).toBeVisible();
        await page.getByTestId('caller-resume').click();
        await expect(input(page)).toBeEnabled({ timeout: 15_000 });
        await expect(page.getByTestId(`caller-left-${v.player}`)).toHaveText(String(v.start));
      }
      if (n === PAUSE) {
        await page.getByTestId('caller-pause').click();
        await expect(page.getByTestId('caller-paused')).toBeVisible();
        await page.waitForTimeout(3500); // 中断中は時間に数えない（超過にならない）
        await page.getByTestId('caller-resume').click();
        await expect(input(page)).toBeEnabled();
      }
      if (n === OVER) await page.waitForTimeout(3300);
      if (n === 2) await miss(n, async () => {
        await input(page).fill(String((v.scored + 1) % 181));
        await input(page).press('Enter');
      });
      if (n === bustVisit) await miss(n, async () => {
        await input(page).fill('0');
        await input(page).press('Enter');
      });
      if (n === zeroVisit) await miss(n, async () => page.getByTestId('caller-bust').click());

      await answerRight(page, v);
      await expect(page.getByTestId('caller-correct-result')).toHaveText(
        v.result === 'bust' ? 'BUST' : v.result === 'checkout' ? 'GAME SHOT' : `${v.scored} 点 → 残り ${v.remainingAfter}`,
      );
    }

    const winner = visits.at(-1)!.player;
    const check = async () => {
      await expect(page.getByTestId('caller-result-visits')).toHaveText(String(visits.length));
      await expect(page.getByTestId('caller-result-first-try')).toContainText(`${visits.length - wrongVisits.size}（`);
      await expect(page.getByTestId('caller-result-wrong')).toHaveText(`${wrong} / ${wrongVisits.size}`);
      await expect(page.getByTestId('caller-result-over')).toContainText('1（');
      const zeroBust = page.getByTestId('caller-result-stages').locator('tr', { hasText: '通常の 0 点と BUST の取り違え' }).locator('td');
      await expect(zeroBust).toHaveText('2');
      const exp = [0, 1].map(expectedPlayer);
      expect(await playerRow(page, '3DA')).toEqual(exp.map((e) => e.average));
      expect(await playerRow(page, 'Leg（勝ち')).toEqual(exp.map((e) => e.legs));
      expect(await playerRow(page, '実投数 / 記録投数')).toEqual(exp.map((e) => e.darts));
      expect(await playerRow(page, 'BUST')).toEqual(exp.map((e) => e.busts));
      expect((await playerRow(page, 'MISS / BOUNCE OUT')).map((t) => Number(t.split(' / ')[1]))).toEqual(exp.map((e) => e.bounces));
      // ビジットの明細: 代表の行（誤答した通常・BUST・通常の 0 点・GAME SHOT）の開始・着弾順・結果・誤答・残りを、期待列と照合する
      const rows = page.getByTestId('caller-result-visit-table').locator('tbody tr');
      await expect(rows).toHaveCount(visits.length);
      const wrongOf = new Map<number, string>([
        [2, String((visits[2].scored + 1) % 181)],
        [bustVisit, '0'],
        [zeroVisit, 'BUST'],
      ]);
      for (const n of [2, bustVisit, zeroVisit, visits.length - 1]) {
        const v = visits[n];
        const cells = await rows.nth(n).locator('td').allTextContents();
        expect([cells[3], cells[4], cells[5], cells[6], cells[8]], `visit ${n}`).toEqual([
          String(v.start),
          v.darts.map(dartText).join(' · '),
          v.result === 'bust' ? 'BUST' : v.result === 'checkout' ? 'GAME SHOT' : `${v.scored} 点`,
          wrongOf.get(n) ?? '—',
          String(v.remainingAfter),
        ]);
      }
    };
    await expect(page.getByTestId('caller-result')).toBeVisible();
    await expect(page.getByTestId('caller-result')).toContainText(`Player ${winner + 1} の勝ち`);
    await expect(page.getByTestId('caller-result-saving')).toHaveCount(0);
    await check();

    // 履歴に 1 件だけ残り、再読み込み後の詳細も同じ集計になる（完了の二重登録なし）
    await page.getByTestId('caller-result-settings').click();
    await page.reload();
    await page.getByTestId('caller-open-history').click();
    await expect(page.getByTestId('caller-history-item')).toHaveCount(1);
    await page.getByTestId('caller-history-item').click();
    await check();
  });

  test('2 人・同じ実力（直接入力）の長い Leg: 100 ビジットの確認・中断・再読み込みから再開して上がりまでコールする', async ({ page }, info) => {
    // 実時間で 144 ビジット（約 6 分）かかるため、desktop だけで流す（画面の配置は他のテストで両方を確かめている）
    test.skip(info.project.name !== 'desktop-chromium', '長時間の通しは desktop のみ');
    test.setTimeout(900_000);
    // 入門相当（First9 20 / 3DA 18）を直接入力した同じ実力の 2 人・Bo1。seed 0x02020202 で 1 Leg が 144 ビジット続く
    const settings = presetSettings('intro', { players: 2, presetIds: [null, null] });
    const long = expectedVisits(settings, 0x02020202, 600);
    expect(long.length).toBeGreaterThan(100);
    expect(long.at(-1)!.result).toBe('checkout');
    expect(new Set(long.map((v) => v.leg)).size).toBe(1);

    await fixRandom(page, 0x02);
    await page.goto('/#/caller');
    await expect(page.getByTestId('caller-start')).toBeEnabled();
    await page.getByTestId('caller-players-2').check();
    await page.getByTestId('caller-best-of').selectOption('1');
    await page.getByTestId('caller-preset-0').selectOption('custom');
    await page.getByTestId('caller-first9-0').fill('20');
    await page.getByTestId('caller-average-0').fill('18');
    await page.getByTestId('caller-tempo').selectOption('500');
    await page.getByTestId('caller-start').click();
    await expect(page.getByTestId('caller-play')).toBeVisible();

    for (const [n, v] of long.entries()) {
      if (n === 100) {
        // 100 ビジットで確認に戻る。そこで中断して再読み込みしても、再開すると同じ確認から続く
        await expect(page.getByTestId('caller-long-leg')).toBeVisible({ timeout: 15_000 });
        await page.getByTestId('caller-long-pause').click();
        await expect(page.getByTestId('caller-paused')).toBeVisible();
        await page.reload();
        await expect(page.getByTestId('caller-saved')).toContainText('回答済み 100 ビジット');
        await page.getByTestId('caller-resume-saved').click();
        await page.getByTestId('caller-resume').click();
        await expect(page.getByTestId('caller-long-leg')).toBeVisible();
        await page.getByTestId('caller-long-continue').click();
      }
      await expect(input(page)).toBeEnabled({ timeout: 15_000 });
      await expect(page.getByTestId(`caller-left-${v.player}`)).toHaveText(String(v.start));
      await answerRight(page, v);
      await expect(page.getByTestId('caller-correct-result')).toHaveText(
        v.result === 'bust' ? 'BUST' : v.result === 'checkout' ? 'GAME SHOT' : `${v.scored} 点 → 残り ${v.remainingAfter}`,
      );
    }

    await expect(page.getByTestId('caller-result')).toContainText(`Player ${long.at(-1)!.player + 1} の勝ち`);
    await expect(page.getByTestId('caller-result-saving')).toHaveCount(0);
    await expect(page.getByTestId('caller-result-visits')).toHaveText(String(long.length));
    await expect(page.getByTestId('caller-result-visit-table').locator('tbody tr')).toHaveCount(long.length);
    const busts = [0, 1].map((p) => String(long.filter((v) => v.player === p && v.result === 'bust').length));
    expect(await playerRow(page, 'BUST')).toEqual(busts);
  });

  test('別オリジンのページに iframe で埋め込んでも、保存と再読み込み後の再開ができ、親の履歴を増やさない', async ({ page, baseURL }) => {
    // 親ページは別オリジン・別サイト（localhost。アプリは 127.0.0.1。League Order などの埋め込み元を想定）。
    // Chromium のローカルネットワーク保護で、差し替えたページからは埋め込めないため、テストの中で小さなサーバーを立てて配る。
    const host = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><title>host</title><iframe id="app" src="${baseURL}/#/caller" style="width:390px;height:740px"></iframe>`);
    });
    await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));
    const port = (host.address() as AddressInfo).port;
    try {
      await fixRandom(page);
      await page.goto(`http://localhost:${port}/`);
      const historyBefore = await page.evaluate(() => history.length);
      const app = page.frameLocator('#app');
      await app.getByTestId('caller-preset-0').selectOption('elite');
      await app.getByTestId('caller-tempo').selectOption('500');
      await app.getByTestId('caller-start').click();
      const one = expectedVisits(presetSettings('elite'))[0];
      await expect(app.getByTestId('caller-input')).toBeEnabled({ timeout: 15_000 });
      await app.getByTestId('caller-input').fill(String(one.scored));
      await app.getByTestId('caller-input').press('Enter');
      await app.getByTestId('caller-input').fill(String(one.remainingAfter));
      await app.getByTestId('caller-input').press('Enter');
      await expect(app.getByTestId('caller-left-0')).toHaveText(String(one.remainingAfter));
      expect(await page.evaluate(() => history.length)).toBe(historyBefore);

      await page.reload();
      await expect(app.getByTestId('caller-saved')).toContainText('回答済み 1 ビジット');
      await app.getByTestId('caller-resume-saved').click();
      await app.getByTestId('caller-resume').click();
      await expect(app.getByTestId('caller-left-0')).toHaveText(String(one.remainingAfter));
    } finally {
      host.close();
    }
  });
});
