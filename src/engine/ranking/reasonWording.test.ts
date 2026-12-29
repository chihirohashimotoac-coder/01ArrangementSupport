/**
 * CHECKOUT の理由文が、実際のルートと BUST の規則に食い違わないこと（公開前点検 H-2 / H-3 / H-4）。
 * 全件走査は違反を配列に集め、最後に 1 回だけ assert する（CLAUDE.md §5）。
 */
import { describe, expect, it } from 'vitest';
import { MAX_CHECKOUT } from '../../domain/checkoutRules';
import { rankCheckoutRoutes, type RankedCheckoutRoute } from './checkoutRanking';

const textOf = (route: RankedCheckoutRoute) =>
  route.reasons.map((reason) => `${reason.label}／${reason.summary}／${reason.detail ?? ''}`).join('\n');
const bullReasonOf = (route: RankedCheckoutRoute) =>
  route.reasons.find((reason) => reason.code === 'BULL_REQUIRED');

function violationsOf(check: (route: RankedCheckoutRoute) => boolean): string[] {
  const found: string[] = [];
  for (let left = 2; left <= MAX_CHECKOUT; left += 1) {
    for (const darts of [1, 2, 3]) {
      for (const route of rankCheckoutRoutes(left, darts)) if (check(route)) found.push(`${left}/${darts} ${route.key}`);
    }
  }
  return found;
}

describe('BULL_REQUIRED の表示', () => {
  it('125 の基準ルート S-BULL → T20 → D20 は S-BULL と書き、重みは変えない', () => {
    const route = rankCheckoutRoutes(125, 3).find((item) => item.isStandard)!;
    expect(route.routeText).toBe('S-BULL → T20 → D20');
    expect(bullReasonOf(route)).toMatchObject({
      label: 'S-BULL を使う',
      summary: 'S-BULL を使うルートです。D-BULL は要りません。',
      polarity: 'negative',
      weight: -14,
    });
  });

  it('2〜170 × 1〜3 本: 「D-BULL が必要」は D-BULL を使うルートだけに出す', () => {
    let sbullOnly = 0;
    const wrong = violationsOf((route) => {
      const dbull = route.darts.some((dart) => dart.id === 'BULL');
      const sbull = route.darts.some((dart) => dart.id === 'SB');
      if (sbull && !dbull) sbullOnly += 1;
      const expected = dbull ? 'D-BULL が必要' : sbull ? 'S-BULL を使う' : undefined;
      return bullReasonOf(route)?.label !== expected;
    });
    expect(wrong).toEqual([]);
    expect(sbullOnly).toBe(2460);
  });
});

describe('外れて BUST になるとき', () => {
  it.each([
    [2, 'D1', 'D20 だと BUST になります／D18 だと BUST になります'], // 超過
    [13, 'S5-D4', 'S12 だと BUST になります／S20 だと BUST になります'], // 残り 1 と超過
    [17, 'S1-D8', 'S20 だと BUST になります／S18 だと BUST になります'],
  ])('%i / 3 本の %s: 横ズレの説明', (left, key, detail) => {
    const route = rankCheckoutRoutes(left, 3).find((item) => item.key === key)!;
    expect(route.reasons.find((reason) => reason.code === 'NEIGHBOR_RISK')!.detail).toBe(detail);
  });

  it('2〜170 × 1〜3 本: BUST になる着弾を「0 残り」「1 残り」と書かない', () => {
    expect(violationsOf((route) => /(?<!\d)[01] 残り/.test(textOf(route)))).toEqual([]);
  });

  it.each([2, 3])('2 / %i 本の D1: S1 は残り 1 の BUST で、ノーテンの帯とは書かない', (darts) => {
    const [route] = rankCheckoutRoutes(2, darts);
    expect(route.key).toBe('D1');
    expect(route.reasons.map((reason) => reason.code)).not.toContain('SINGLE_MISS_LEAVES_BOGEY');
    expect(route.reasons.find((reason) => reason.code === 'SINGLE_MISS_LOSES_CHECKOUT')).toMatchObject({
      summary: 'D1 を狙って S1 に落ちると残り 1 となり、BUST になります。',
      detail: 'このラウンドはそこで終わり、残りはラウンドの最初に戻ります。',
    });
  });
});
