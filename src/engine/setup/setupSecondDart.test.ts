/**
 * A-38（2026-12-25 オーナー承認）: 3 本持ちの計画は、2 投目もシングル落ちに耐える入り方を選ぶ。
 * 変わるのは 299・302・306 の 3 本持ちだけで、シングルに落ちたあとの提案も含めて他は変わらない。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { suggestFor } from '../recovery/suggest';
import { recommendedDartIdsOf } from '../recovery/visitPlan';

const CHANGED = [299, 302, 306];
const MAIN_TARGETS = ['BULL', ...Array.from({ length: 20 }, (_, i) => `T${i + 1}`)];
const planOf = (remaining: number, darts: number, mainTarget?: string) =>
  recommendedDartIdsOf(suggestFor(remaining, darts, { mainTarget }))?.join('-');

describe('A-38: 2 投目のシングル落ち', () => {
  it.each([
    [299, 'T19-T18-T18'],
    [302, 'T18-T18-T20'],
    [306, 'T19-T19-BULL'],
  ])('%i / 3 本の計画は、どの主目標でも %s', (remaining, plan) => {
    expect(MAIN_TARGETS.filter((target) => planOf(remaining, 3, target) !== plan)).toEqual([]);
  }, 30_000);

  it('候補は、条件を満たす全組み合わせから点数順に出す（上位件数で絞る前に選ぶ）', () => {
    const keys = suggestFor(299, 3, { mainTarget: 'T19' }).setupRoutes.map((route) => route.key);
    expect(keys).toHaveLength(39);
    expect(keys).toContain('T19-T12-T15');
    // シングル直接狙い・BULL 以外のダブルは入らない。
    expect(keys.filter((key) => key === 'T19-T18-S18' || /-D\d+$/.test(key))).toEqual([]);
  });

  it('1 投目の理由は絞り込む前の候補で比べ、2 投目以降を変えた理由も添える', () => {
    const reasonOf = (mainTarget: string) =>
      suggestFor(299, 3, { mainTarget }).setupRoutes[0].reasons.find((r) => r.code === 'SETUP_WHY_NOT_MAIN_TARGET');
    expect(reasonOf('T20')?.summary).toContain('S20 に入ると、残り 279・あと 2 本ではテンパイを作れません');
    // T15 も S15 からテンパイを作れるので、残しで比べる。1 投目を決めた T19 → T19 → S18 は 167 残し。
    const detail = reasonOf('T15')?.detail;
    expect(detail).toContain('は 134 残しで、T19 から入ると 167 残しになります');
    expect(detail).toContain('ただし T19 → T19 → S18 は、2 投目が S19 に落ちると残り 223・あと 1 本でテンパイを作れません');
    expect(detail).toContain('T19 → T18 → T18（134 残し）にしています');
  });

  it.each([
    [280, 2, 'T20-T20'], // 299 で S19
    [284, 2, 'T20-T20'], // 302 で S18
    [287, 2, 'T20-T20'], // 306 で S19
    [224, 1, 'T20'], // 299 で T19 → S18
    [230, 1, 'T20'], // 302 で T18 → S18、306 で T19 → S19
  ])('シングルに落ちたあとの %i / %i 本は、これまでどおり %s', (remaining, darts, plan) => {
    expect(planOf(remaining, darts)).toBe(plan);
  });

  it.each([
    ['T20', 'e4b26e1e83e57dd8553f450c7f8ca5bdb07e9cb6eb915315d2685ed1138a28e4'],
    ['T19', '24906441df1649d5c8e3038082e84dbceb3ce59b7237d326467441e48ff27a37'],
  ])('主目標 %s: 3 件を除く全 1,044 状態の候補・順位・推奨度は変更前と同じ', (mainTarget, expected) => {
    const hash = createHash('sha256');
    for (let remaining = 2; remaining <= 350; remaining += 1) {
      for (const darts of [1, 2, 3]) {
        if (darts === 3 && CHANGED.includes(remaining)) continue;
        const s = suggestFor(remaining, darts, { mainTarget });
        const routes = [...s.checkoutRoutes, ...s.setupRoutes, ...s.nextVisitProposals.map((p) => p.route)];
        hash.update(`${remaining}/${darts}|${routes.map((r) => `${r.key}:${r.grade}:${r.score}`).join()}|${s.practicalLastDart?.dartId}\n`);
      }
    }
    expect(hash.digest('hex')).toBe(expected);
  }, 30_000);
});
