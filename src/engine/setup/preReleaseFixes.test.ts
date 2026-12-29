/** SETUP の理由・推奨度が、実際の残しと食い違わないこと（公開前点検 H-5 / H-10 / M-12）。 */
import { describe, expect, it } from 'vitest';
import { DARTS_PER_VISIT, isCheckoutable } from '../../domain/checkoutRules';
import { THROWABLE_DARTS, requireDart } from '../../domain/dart';
import { canReachTenpai, evaluateSetupRoute, rankSetupRoutes } from './enumerate';
import { evaluateLeave } from './leaveQuality';

const evaluate = (left: number, key: string, mainTarget?: string) =>
  evaluateSetupRoute(left, key.split('-').length, key.split('-').map(requireDart), { mainTarget })!;

describe('SETUP_LAST_DART_MISS_KEEPS_TENPAI', () => {
  it('171〜350 / 1 本: 狙いどおりの残しがテンパイでない的には付けない（179 の S20 など）', () => {
    const wrong: string[] = [];
    let kept = 0;
    for (let left = 171; left <= 350; left += 1) {
      for (const dart of THROWABLE_DARTS) {
        const route = evaluateSetupRoute(left, 1, [dart]);
        if (!route?.reasons.some((reason) => reason.code === 'SETUP_LAST_DART_MISS_KEEPS_TENPAI')) continue;
        if (isCheckoutable(route.leave, DARTS_PER_VISIT)) kept += 1;
        else wrong.push(`${left} ${dart.id}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(kept).toBeGreaterThan(0);
  });
});

describe('SETUP_WHY_NOT_MAIN_TARGET', () => {
  it.each(['T20', 'T19', 'T18', 'T1', 'BULL'])('主目標 %s・171〜350 / 2〜3 本: 主目標側と比べて残しの質が上のときだけ「上がりやすい残しを優先」と書く', (mainTarget) => {
    const wrong: string[] = [];
    let compared = 0;
    for (let left = 171; left <= 350; left += 1) {
      for (const darts of [2, 3]) {
        const [best] = rankSetupRoutes(left, darts, { mainTarget });
        const why = best.reasons.find((r) => r.code === 'SETUP_WHY_NOT_MAIN_TARGET');
        // 片方だけがテンパイを作れるときの文には、残しの比較が無い。
        if (!why?.detail || why.detail.startsWith('だから')) continue;
        compared += 1;
        // D-BULL のシングル落ちは S-BULL なので、着弾先を書く。
        if (mainTarget === 'BULL' && !why.summary.includes('S-BULL')) wrong.push(`${left}/${darts} ${why.summary}`);
        const mainLeave = why.detail.match(/最良の組み立て（.+?）[はも] (\d+) 残し/)?.[1];
        const better = mainLeave !== undefined && evaluateLeave(best.leave).score > evaluateLeave(Number(mainLeave)).score;
        if (why.detail.includes('上がりやすい残しを優先') !== better) wrong.push(`${left}/${darts} ${why.detail}`);
        // 主目標だけがシングル落ちに耐えるときは、その違いを書くので、要約では残しに触れない。
        const mainOnly = why.summary.includes('に入ってもテンパイを作れますが、');
        if (/違いは狙いどおり|残しも同じ/.test(why.summary) !== (mainLeave !== undefined && !mainOnly)) wrong.push(`${left}/${darts} ${why.summary}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(compared).toBeGreaterThan(0);
  }, 30_000);
});

it('主目標だけがシングル落ちに耐えるときは、両方とも作れないと書かない（252 / 2 本・主目標 D-BULL）', () => {
  const why = rankSetupRoutes(252, 2, { mainTarget: 'BULL' })[0].reasons.find((r) => r.code === 'SETUP_WHY_NOT_MAIN_TARGET')!;
  expect([canReachTenpai(252 - 25, 1), canReachTenpai(252 - 19, 1)]).toEqual([true, false]);
  expect(why.summary).toBe('D-BULL は S-BULL に入ってもテンパイを作れますが、T19 は S19 に入るとこのラウンドでは作れません。');
});

describe('A-38 で 2 投目を変えた残り（主目標が T20 以外）', () => {
  it('299 / 3 本・主目標 T18: 1 投目の理由も、実際の 134 残しで書く', () => {
    const [best] = rankSetupRoutes(299, 3, { mainTarget: 'T18' });
    expect(best.leave).toBe(134);
    const why = best.reasons.find((reason) => reason.code === 'SETUP_WHY_NOT_MAIN_TARGET')!;
    expect(why.detail).toContain('T19 から入ると 134 残しになります');
    expect(why.detail).not.toContain('167');
  });

  it.each(['T18', 'T15', 'T9'])('299 / 3 本・主目標 %s: 主目標側の残しも示し、同じ残しを「違い」と書かない', (mainTarget) => {
    const why = rankSetupRoutes(299, 3, { mainTarget })[0].reasons.find((r) => r.code === 'SETUP_WHY_NOT_MAIN_TARGET')!;
    const mainLeave = why.detail!.match(/から入る最良の組み立て（.+?）[はも] (\d+) 残し/)?.[1];
    expect(mainLeave).toBeDefined();
    expect(why.summary.includes('違いは狙いどおり入ったときの残し')).toBe(mainLeave !== '134');
  });

  it.each(['T19', 'T18'])('主目標 %s: 2 投目のシングル落ちで行き止まりになるルートは、点数が高くても S にしない', (mainTarget) => {
    expect(evaluate(306, 'T19-T20-S19', mainTarget).grade).toBe('A');
    expect(evaluate(299, 'T19-T19-S18', mainTarget).grade).toBe('A');
    expect(evaluate(302, 'T18-T20-S18', mainTarget).grade).toBe('A');
    // 1 投目が第 1 候補と違っても同じ。
    expect(evaluate(299, 'T18-T20-S18', mainTarget).grade).toBe('A');
    // 1 投目のふるいで外れたルートは、A-38 の対象ではないので変えない。
    expect(evaluate(302, 'T14-D20-T20', 'T19').grade).toBe('S');
    // 第 1 候補と、2 投目が行き止まりにならない候補は変えない。
    expect(evaluate(306, 'T19-T19-BULL', mainTarget).grade).toBe('S');
    expect(evaluate(299, 'T19-T18-T18', mainTarget).grade).toBe('S');
    expect(evaluate(302, 'T18-T18-T20', mainTarget).grade).toBe('S');
  });
});
