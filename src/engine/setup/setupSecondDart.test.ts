/**
 * A-38（2026-12-25 オーナー承認）: 3 本持ちの計画は、2 投目もシングル落ちに耐える入り方を選ぶ。
 * 変わるのは 299・302・306 の 3 本持ちだけで、シングルに落ちたあとの提案も含めて他は変わらない。
 *
 * 作業指示 2026-12-26 §2・§3（docs/SETUP_THEORY.md §12）: 主目標 T20 の基本範囲では、この条件も毎投の選び方に含まれる。
 * 306 の 3 投目は T20 になり、BEST の理由も選び方の説明（SETUP_MAX_SCORING）に替わる。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { suggestFor } from '../recovery/suggest';
import { recommendedDartIdsOf } from '../recovery/visitPlan';
import { isScoringPlanState } from './scoringPlan';

const CHANGED = [299, 302, 306];
const MAIN_TARGETS = ['BULL', ...Array.from({ length: 20 }, (_, i) => `T${i + 1}`)];
const planOf = (remaining: number, darts: number, mainTarget?: string) =>
  recommendedDartIdsOf(suggestFor(remaining, darts, { mainTarget }))?.join('-');

describe('A-38: 2 投目のシングル落ち', () => {
  it.each([
    [299, 'T19-T18-T18'],
    [302, 'T18-T18-T20'],
    [306, 'T19-T19-BULL'],
  ])('%i / 3 本の計画は、T20 以外のどの主目標でも %s', (remaining, plan) => {
    const others = MAIN_TARGETS.filter((target) => target !== 'T20');
    expect(others.filter((target) => planOf(remaining, 3, target) !== plan)).toEqual([]);
    expect(planOf(remaining, 3, 'T20')).toBe(remaining === 306 ? 'T19-T19-T20' : plan);
  }, 30_000);

  it('候補は、条件を満たす全組み合わせから点数順に出す（上位件数で絞る前に選ぶ）', () => {
    const keys = suggestFor(299, 3, { mainTarget: 'T19' }).setupRoutes.map((route) => route.key);
    expect(keys).toHaveLength(39);
    expect(keys).toContain('T19-T12-T15');
    // シングル直接狙い・BULL 以外のダブルは入らない。
    expect(keys.filter((key) => key === 'T19-T18-S18' || /-D\d+$/.test(key))).toEqual([]);
  });

  it('T20 以外の主目標の BEST に、2 投目を変えた理由を出す（1 投目が主目標と同じでも）', () => {
    const reasonsOf = (remaining: number, mainTarget: string) =>
      suggestFor(remaining, 3, { mainTarget }).setupRoutes[0].reasons;
    const second = (remaining: number, mainTarget = 'T18') =>
      reasonsOf(remaining, mainTarget).find((r) => r.code === 'SETUP_SECOND_DART_RECOVERS');
    expect(second(299)?.summary).toBe(
      '2 投目に T19 を狙うと、S19 に落ちたとき残り 223・あと 1 本でテンパイを作れません。T18 なら、S18 に落ちても残り 224・あと 1 本で作れます。',
    );
    expect(second(302)?.summary).toBe(
      '2 投目に T20 を狙うと、S20 に落ちたとき残り 228・あと 1 本でテンパイを作れません。T18 なら、S18 に落ちても残り 230・あと 1 本で作れます。',
    );
    expect(second(302)?.detail).toBe(
      'だから、T18 → T20 → S18（170 残し）ではなく、T18 → T18 → T20（134 残し）を計画にしています。',
    );
    expect(second(306)?.summary).toBe(
      '2 投目に T20 を狙うと、S20 に落ちたとき残り 229・あと 1 本でテンパイを作れません。T19 なら、S19 に落ちても残り 230・あと 1 本で作れます。',
    );
    // 1 投目が主目標と同じなら、1 投目の理由は無く、2 投目の理由だけが先頭に来る。
    expect(reasonsOf(299, 'T19')[0].code).toBe('SETUP_SECOND_DART_RECOVERS');
    // 1 投目の理由は、差し替えたあとの計画（T19 → T18 → T18）の実際の残しで書く（公開前点検 H-10）。
    expect(reasonsOf(299, 'T15')[0].detail).toContain('T19 から入ると 134 残しになります');
    expect(reasonsOf(299, 'T15')[0].detail).not.toContain('167');
    // 2 投目以降を変えていない残りには出さない。
    expect(second(303)).toBeUndefined();
    // 主目標 T20 の基本範囲は、毎投の選び方の説明が 2 投目も兼ねる。
    expect(CHANGED.map((remaining) => second(remaining, 'T20'))).toEqual([undefined, undefined, undefined]);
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
    // 基本範囲の 229 状態（299・302・306 を含む）と 171〜181 / 3 本の 11 状態と、
    // 残り 2 / 2〜3 本（S1 落ちをノーテンと数えていた誤りを直し、唯一のルート D1 の点数だけが変わった。公開前点検 H-4）を除く。
    // 値は変更前（c809f57）のエンジンで作った。
    ['T20', 805, '6e0e4b522e711d76cc31e3b9826e0d8b72e48f4c19181c9dde5706eeed295458'],
    ['T19', 1042, '737b13dc134e5dba2acb4a8cb4ce75826b52eee48bfd7fdd7c11d45e08c3cbb1'],
  ])('主目標 %s: 対象外の全 %i 状態の候補・順位・推奨度は変更前と同じ', (mainTarget, count, expected) => {
    let states = 0;
    const hash = createHash('sha256');
    for (let remaining = 2; remaining <= 350; remaining += 1) {
      for (const darts of [1, 2, 3]) {
        if (darts === 3 && CHANGED.includes(remaining)) continue;
        if (isScoringPlanState(remaining, darts, mainTarget)) continue;
        if (remaining === 2 && darts >= 2) continue;
        // 171〜181 / 3 本は第 1 候補だけを基準ルートに揃えた（scoringPlan.test.ts が確かめる）。
        if (mainTarget === 'T20' && darts === 3 && remaining > 170 && remaining <= 181) continue;
        states += 1;
        const s = suggestFor(remaining, darts, { mainTarget });
        const routes = [...s.checkoutRoutes, ...s.setupRoutes, ...s.nextVisitProposals.map((p) => p.route)];
        hash.update(`${remaining}/${darts}|${routes.map((r) => `${r.key}:${r.grade}:${r.score}`).join()}|${s.practicalLastDart?.dartId}\n`);
      }
    }
    expect(states).toBe(count);
    expect(hash.digest('hex')).toBe(expected);
  }, 30_000);
});
