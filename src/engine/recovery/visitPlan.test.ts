/**
 * 1-6 L-M4: 狙いどおりに入っているあいだは計画を続ける（docs/APPROVALS.md A-32）。
 *
 * 状態の一覧は docs/reports/tactics-v2-diff.md §1-6（CHECKOUT 13 状態）と §2-4（SETUP）。
 */
import { describe, expect, it } from 'vitest';
import { findDart, parseRoute } from '../../domain/dart';
import { MAX_CHECKOUT, MAX_SETUP_REMAINING } from '../../domain/checkoutRules';
import { suggestFor } from './suggest';
import { createReferenceVisit, createVisit, recordThrow, undoThrow, type VisitState } from './visit';
import { followVisitPlan, recommendedDartIdsOf, visitPlanInsuranceNoteJa } from './visitPlan';

const throwAll = (visit: VisitState, ids: readonly string[]) =>
  ids.reduce((state, id) => recordThrow(state, findDart(id)!), visit);

/** 監査で計画と再計算が食い違っていた CHECKOUT の 13 状態（修正前のランキング）。 */
const CHECKOUT_CASES = [107, 110, 119, 121, 122, 123, 124, 126, 127, 130, 139, 142, 150];

describe('計画の続き（CHECKOUT）', () => {
  it.each(CHECKOUT_CASES)('%i / 3 本: 計画どおりに入るたび、計画の残りを推奨にする', (start) => {
    const plan = recommendedDartIdsOf(suggestFor(start, 3))!;
    expect(plan.length).toBeGreaterThanOrEqual(2);
    let visit = createVisit(start);
    for (let step = 1; step < plan.length; step += 1) {
      visit = recordThrow(visit, findDart(plan[step - 1])!);
      const follow = followVisitPlan(visit);
      expect(follow?.remainingDartIds).toEqual(plan.slice(step));
      // 計画の残りは、いまの残り・本数で本当に上がれるルートである。
      const left = parseRoute([...plan.slice(step)]).reduce((sum, dart) => sum - dart.score, visit.remaining);
      expect(left).toBe(0);
    }
  });

  it('107 / 3 本 T19 → S10 → D20: T19 のあとは S10 → D20 を推奨、S18 → D16 は別例', () => {
    expect(recommendedDartIdsOf(suggestFor(107, 3))).toEqual(['T19', 'S10', 'D20']);
    const follow = followVisitPlan(throwAll(createVisit(107), ['T19']));
    expect(follow).toEqual({
      planDartIds: ['T19', 'S10', 'D20'],
      remainingDartIds: ['S10', 'D20'],
      alternativeDartIds: ['S18', 'D16'],
    });
  });

  it('計画と再計算が同じなら別例は出さない（100 / 3 本 T20 → D20 で T20 のあと）', () => {
    const follow = followVisitPlan(throwAll(createVisit(100), ['T20']));
    expect(follow?.remainingDartIds).toEqual(['D20']);
    expect(follow?.alternativeDartIds).toBeNull();
  });

  it('外したら計画をやめる（107 で T19 を狙い S19 に入った）', () => {
    expect(followVisitPlan(throwAll(createVisit(107), ['S19']))).toBeNull();
  });

  it('まだ投げていない・Undo で戻った・上がった・Bust はどれも null', () => {
    expect(followVisitPlan(createVisit(107))).toBeNull();
    expect(followVisitPlan(undoThrow(throwAll(createVisit(107), ['T19'])))).toBeNull();
    expect(followVisitPlan(throwAll(createVisit(40), ['D20']))).toBeNull();
    expect(followVisitPlan(throwAll(createVisit(40), ['T20']))).toBeNull();
    expect(followVisitPlan(null)).toBeNull();
  });

  it('途中参照（2 本から）でも、参照開始時の第 1 候補を計画にする', () => {
    const start = createReferenceVisit(130, 2);
    const plan = recommendedDartIdsOf(suggestFor(130, 2))!;
    const follow = followVisitPlan(recordThrow(start, findDart(plan[0])!));
    expect(follow?.remainingDartIds).toEqual(plan.slice(1));
  });
});

describe('計画の続き（SETUP）', () => {
  it('248 / 2 本 T18 → T20: T18 のあと（194 / 1 本）は T20 を推奨し、再計算の D17 は別例', () => {
    expect(recommendedDartIdsOf(suggestFor(248, 2))).toEqual(['T18', 'T20']);
    const follow = followVisitPlan(throwAll(createReferenceVisit(248, 2), ['T18']));
    expect(follow?.remainingDartIds).toEqual(['T20']);
    expect(follow?.alternativeDartIds).toEqual(['D17']);
  });

  it('189 / 2 本 T20 → T19: 129 / 1 本（NEXT VISIT）へ入っても計画の T19 を続ける', () => {
    expect(recommendedDartIdsOf(suggestFor(189, 2))).toEqual(['T20', 'T19']);
    const visit = throwAll(createReferenceVisit(189, 2), ['T20']);
    expect(visit.remaining).toBeLessThanOrEqual(MAX_CHECKOUT);
    const follow = followVisitPlan(visit);
    expect(follow?.remainingDartIds).toEqual(['T19']);
    expect(follow?.alternativeDartIds).toEqual(recommendedDartIdsOf(suggestFor(129, 1)));
    expect(follow?.alternativeDartIds).toEqual(['S19']);
  });

  it('302 / 3 本 T18 → T18 → T20（A-38）: 194 / 1 本だけの答えは D17 でも、計画の T20 を続ける', () => {
    const plan = recommendedDartIdsOf(suggestFor(302, 3))!;
    expect(plan).toEqual(['T18', 'T18', 'T20']);
    const follow = followVisitPlan(throwAll(createVisit(302), ['T18', 'T18']));
    expect(follow?.remainingDartIds).toEqual(['T20']);
    expect(follow?.alternativeDartIds).toEqual(['D17']);
  });
});

describe('全件', () => {
  it('2〜350 × 2〜3 本: 計画どおりに入っているあいだ、推奨は常に計画の残りで、Bust も 1 残しも作らない', { timeout: 30_000 }, () => {
    const violations: string[] = [];
    for (let start = 2; start <= MAX_SETUP_REMAINING; start += 1) {
      for (const darts of [2, 3] as const) {
        const plan = recommendedDartIdsOf(suggestFor(start, darts));
        if (plan === null || plan.length < 2) continue;
        let visit = createReferenceVisit(start, darts);
        for (let step = 1; step < plan.length; step += 1) {
          visit = recordThrow(visit, findDart(plan[step - 1])!);
          if (visit.status !== 'in-progress') {
            violations.push(`${start}/${darts} ${plan.join('-')}: ${step} 投目で ${visit.status}`);
            break;
          }
          const follow = followVisitPlan(visit);
          if (follow === null || follow.remainingDartIds.join() !== plan.slice(step).join()) {
            violations.push(`${start}/${darts} ${plan.join('-')}: ${step} 投目のあと ${follow?.remainingDartIds.join('-')}`);
            break;
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });
});

describe('計画と別例の、シングルへ落ちたときの差（F4 / 2026-12-25 監査）', () => {
  const NOTE_192 =
    '別例が違う理由: T20 は、S20 に入ると残り 172 で、次のラウンドに上がれる残りになりません。別例の D-BULL は、S-BULL に入っても残り 167 で、次のラウンドに上がれる残りになります。推奨は計画の続きのままです。';

  /** 計画どおりに進めたとき、差の説明が出る場面をすべて集める。 */
  function insuranceNotes(options: Parameters<typeof followVisitPlan>[1]) {
    const notes = new Map<string, string>();
    for (let start = 2; start <= MAX_SETUP_REMAINING; start += 1) {
      for (const darts of [3, 2] as const) {
        const plan = recommendedDartIdsOf(suggestFor(start, darts, options)) ?? [];
        let visit = createReferenceVisit(start, darts);
        for (const id of plan.slice(0, -1)) {
          visit = recordThrow(visit, findDart(id)!);
          const note = visitPlanInsuranceNoteJa(visit, followVisitPlan(visit, options));
          if (note !== null) notes.set(`${start}/${darts}→${visit.remaining}/${visit.dartsLeft}`, note);
        }
      }
    }
    return notes;
  }

  it('全開始点で、差があるのは最終投の 7 件だけ（2 投目の差は A-38 で解消）。残りと可否が計算と一致する', () => {
    expect(Object.fromEntries(insuranceNotes({}))).toEqual({
      // 最終投は、縦にずれたとき（T → S、D → S・盤外、S → T・D）の残りで比べる。
      '171/3→51/1':
        '別例との違い: S16 は、T16 に入っても残り 3、D16 に入っても残り 19 で、次のラウンドに上がれる残りになります。別例の S19 は、T19 に入ると BUST します。推奨は計画の続きのままです。',
      '172/3→52/1':
        '別例との違い: S16 は、T16 に入っても残り 4、D16 に入っても残り 20 で、次のラウンドに上がれる残りになります。別例の S20 は、T20 に入ると BUST します。推奨は計画の続きのままです。',
      '180/3→60/1':
        '別例との違い: S19 は、T19 に入っても残り 3、D19 に入っても残り 22 で、次のラウンドに上がれる残りになります。別例の S20 は、T20 に入ると BUST します。推奨は計画の続きのままです。',
      // 192 は、最大限に削る計画（T20）と、単独の再計算（D-BULL）が分かれる残り。249・306・309 の計画が通る。
      '249/2→192/1': NOTE_192,
      '306/3→192/1': NOTE_192,
      '309/3→192/1': NOTE_192,
      '252/2→195/1':
        '別例が違う理由: T19 は、S19 に入ると残り 176 で、次のラウンドに上がれる残りになりません。別例の D-BULL は、S-BULL に入っても残り 170 で、次のラウンドに上がれる残りになります。推奨は計画の続きのままです。',
    });
  }, 30_000);

  it('得意ダブル・主目標の設定を変えても、同じ条件で動的に決まる', () => {
    expect([...insuranceNotes({ fallbackPreferredDoubles: ['D16'] }).keys()]).toEqual([
      '171/3→51/1',
      '172/3→52/1',
      '180/3→60/1',
      '249/2→192/1',
      '252/2→195/1',
      '306/3→192/1',
      '309/3→192/1',
    ]);
    // 主目標 T19 では計画そのものが変わるので、最終投の対象も変わる。
    expect([...insuranceNotes({ mainTarget: 'T19' }).keys()]).toEqual([
      '174/3→60/1',
      '252/2→195/1',
    ]);
  }, 30_000);

  it('残り 2 本で、計画の 2 投目だけがシングル落ちに耐えないなら理由を出す', () => {
    // A-38 のあと、いまの推奨には出てこない形なので、変更前の 302 の計画を直接渡して確かめる。
    const visit = throwAll(createVisit(302), ['T18']);
    const follow = (rest: string[], alternative: string[]) => ({
      planDartIds: ['T18', ...rest],
      remainingDartIds: rest,
      alternativeDartIds: alternative,
    });
    expect(visitPlanInsuranceNoteJa(visit, follow(['T20', 'S18'], ['T18', 'T18']))).toBe(
      '別例が違う理由: T20 は、S20 に落ちると残り 228・1 本になり、このラウンドではテンパイ（次のラウンドに 3 本以内で上がれる残り）を作れません。T18 なら、S18 に落ちても残り 230・1 本で作れます。推奨は計画の続きのままです。',
    );
    // 計画の側が耐えるなら出さない。
    expect(visitPlanInsuranceNoteJa(visit, follow(['T18', 'T18'], ['T20', 'S18']))).toBeNull();
  });

  it('計画の続きが無ければ出さない', () => {
    expect(visitPlanInsuranceNoteJa(createVisit(302), null)).toBeNull();
  });
});
