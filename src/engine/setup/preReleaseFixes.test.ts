/** SETUP の理由・推奨度が、実際の残しと食い違わないこと（公開前点検 H-5 / H-10 / M-12）。 */
import { describe, expect, it } from 'vitest';
import { DARTS_PER_VISIT, isCheckoutable } from '../../domain/checkoutRules';
import { THROWABLE_DARTS, requireDart } from '../../domain/dart';
import { evaluateSetupRoute, rankSetupRoutes } from './enumerate';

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

describe('A-38 で 2 投目を変えた残り（主目標が T20 以外）', () => {
  it('299 / 3 本・主目標 T18: 1 投目の理由も、実際の 134 残しで書く', () => {
    const [best] = rankSetupRoutes(299, 3, { mainTarget: 'T18' });
    expect(best.leave).toBe(134);
    const why = best.reasons.find((reason) => reason.code === 'SETUP_WHY_NOT_MAIN_TARGET')!;
    expect(why.detail).toContain('T19 から入ると 134 残しになります');
    expect(why.detail).not.toContain('167');
  });

  it.each(['T19', 'T18'])('主目標 %s: 2 投目のシングル落ちで行き止まりになるルートは、点数が高くても S にしない', (mainTarget) => {
    expect(evaluate(306, 'T19-T20-S19', mainTarget).grade).toBe('A');
    expect(evaluate(299, 'T19-T19-S18', mainTarget).grade).toBe('A');
    expect(evaluate(302, 'T18-T20-S18', mainTarget).grade).toBe('A');
    // 第 1 候補と、2 投目が行き止まりにならない候補は変えない。
    expect(evaluate(306, 'T19-T19-BULL', mainTarget).grade).toBe('S');
    expect(evaluate(299, 'T19-T18-T18', mainTarget).grade).toBe('S');
    expect(evaluate(302, 'T18-T18-T20', mainTarget).grade).toBe('S');
  });
});
