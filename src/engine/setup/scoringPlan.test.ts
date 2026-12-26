/**
 * SETUP の「シングルに落ちてもテンパイを作れる範囲で、いちばん点を削る」選び方（オーナー指示書 §2・§3）。
 *
 * 期待値は engine を使わず、ダーツの得点の総当たりだけで計算する。
 * 全件走査は違反を配列に集め、最後に 1 回だけ assert する（CLAUDE.md §5）。
 */
import { describe, expect, it } from 'vitest';
import { requireDart } from '../../domain/dart';
import { suggestFor } from '../recovery/suggest';
import { EXCEL_STANDARD_ROWS } from '../../data/standardCheckoutRoutes.generated';
import { createReferenceVisit, createVisit, recordThrow, undoThrow, type VisitState } from '../recovery/visit';
import { followVisitPlan, recommendedDartIdsOf } from '../recovery/visitPlan';
import { evaluateSetupRoute, rankByLeaveQuality, rankSetupRoutes, type RankedSetupRoute } from './enumerate';
import { scoringRoutesOf } from './scoringPlan';

const NUMBERS = Array.from({ length: 20 }, (_, i) => i + 1);
const SCORES = [...new Set([0, 25, 50, ...NUMBERS.flatMap((n) => [n, 2 * n, 3 * n])])];
const BOGEYS = [159, 162, 163, 165, 166, 168, 169];
const tenpai = (left: number) => left >= 2 && left <= 170 && !BOGEYS.includes(left);
const reach = (left: number, darts: number): boolean =>
  darts === 0 ? tenpai(left) : SCORES.some((score) => left - score >= 2 && reach(left - score, darts - 1));

/** 計画の最後の 1 投が 170 以下のとき、T20 ではなくこのトリプルを狙う残り（A-40）。それ以外は T20 のまま。 */
const LAST_DART_BELOW_170 = new Map<number, number>([
  ...Array.from({ length: 18 }, (_, i) => [63 + 2 * i, 19] as const),
  ...([[122, 18], [123, 19], [125, 18], [126, 19], [128, 18], [129, 19]] as const),
]);

/** CHECKOUT（残り 3 本）の基準ルートの初手。基準ルートの一次データ（Excel 由来の行）から直接引く。 */
const standardFirst = (left: number) => EXCEL_STANDARD_ROWS.find((row) => row.left === left)!.standard[0];

/** 指示書 §2 の選び方。T20 → T19 → T18 で両方の着弾が生きる的、無ければ命中で生きる最大打点。 */
function expectedPlan(left: number, darts: number): string[] {
  if (darts === 0) return [];
  // 3 本 171〜220: T20 を 2 本入れたあとは CHECKOUT 基準ルートの初手（オーナー指示 2026-12-26）。
  if (darts === 3 && left <= 220) return ['T20', 'T20', standardFirst(left - 120)];
  const last = darts === 1 ? LAST_DART_BELOW_170.get(left) : undefined;
  if (last !== undefined) return [`T${last}`];
  const hits = NUMBERS.slice().reverse().filter((n) => reach(left - 3 * n, darts - 1));
  const n = [20, 19, 18].find((x) => hits.includes(x) && reach(left - x, darts - 1)) ?? hits[0];
  return [`T${n}`, ...expectedPlan(left - 3 * n, darts - 1)];
}

const RANGE: readonly (readonly [darts: 1 | 2 | 3, min: number, max: number])[] = [
  [3, 182, 310],
  [2, 171, 250],
  [1, 171, 190],
];
const planOf = (left: number, darts: number) => recommendedDartIdsOf(suggestFor(left, darts))!.join('-');
const leaveOf = (left: number, plan: string) =>
  left - plan.split('-').reduce((sum, id) => sum + requireDart(id).score, 0);

describe('SETUP 本線（指示書 §3）', () => {
  it.each([
    [299, 3, 'T19-T18-T18', 134, 280, 160],
    [302, 3, 'T18-T18-T20', 134, 284, 164],
    [303, 3, 'T19-T19-T19', 132, 284, 164],
    [305, 3, 'T18-T20-T20', 131, 287, 167],
    [306, 3, 'T19-T19-T20', 132, 287, 167],
    [308, 3, 'T18-T20-T20', 134, 290, 170],
    [309, 3, 'T19-T20-T20', 132, 290, 170],
    [239, 2, 'T19-T18', 128, 220, 160],
    [242, 2, 'T18-T18', 134, 224, 164],
    [243, 2, 'T19-T19', 129, 224, 164],
    [245, 2, 'T18-T20', 131, 227, 167],
    [246, 2, 'T19-T19', 132, 227, 167],
    [248, 2, 'T18-T20', 134, 230, 170],
    [249, 2, 'T19-T20', 132, 230, 170],
  ] as const)('%i / %i 本は %s で %i 残し。初投がシングルなら %i から T20 で %i', (left, darts, plan, leave, miss, missLeave) => {
    expect(planOf(left, darts)).toBe(plan);
    expect(leaveOf(left, plan)).toBe(leave);
    expect(left - requireDart(plan.split('-')[0].replace('T', 'S')).score).toBe(miss);
    const next = planOf(miss, darts - 1);
    expect(next).toBe(Array(darts - 1).fill('T20').join('-'));
    expect(leaveOf(miss, next)).toBe(missLeave);
  });

  it('基本範囲の 229 状態は、独立計算の本線と一致し、全投 T20 でない状態も表のとおり', () => {
    const exceptions: string[] = [];
    const wrong: string[] = [];
    let count = 0;
    for (const [darts, min, max] of RANGE) {
      for (let left = min; left <= max; left += 1) {
        count += 1;
        const expected = expectedPlan(left, darts).join('-');
        const top = rankSetupRoutes(left, darts)[0];
        if (planOf(left, darts) !== expected) wrong.push(`${left}/${darts} ${planOf(left, darts)} ≠ ${expected}`);
        // 1 本でも、順位の先頭と実戦推奨を食い違わせない。
        if (top.key !== expected || top.grade !== 'S') wrong.push(`${left}/${darts} 先頭 ${top.key}（${top.grade}）`);
        if (!/^T20(-T20)*$/.test(expected)) exceptions.push(`${left}/${darts}`);
      }
    }
    expect(count).toBe(229);
    expect(wrong).toEqual([]);
    expect(exceptions).toEqual([
      ...Array.from({ length: 39 }, (_, i) => 182 + i).filter((n) => standardFirst(n - 120) !== 'T20').map((n) => `${n}/3`),
      ...[242, 243, 245, 246, 248, 249].map((n) => `${n}/3`),
      ...[299, 302, 303, 305, 306, 308, 309].map((n) => `${n}/3`),
      ...[182, 183, 185, 186, 188, 189].map((n) => `${n}/2`),
      ...[239, 242, 243, 245, 246, 248, 249].map((n) => `${n}/2`),
      ...[179, 182, 183, 185, 186, 188, 189].map((n) => `${n}/1`),
    ]);
  });

  it('推奨度 S は本線だけ。原則に沿わないルート（282 の S2 始動など）を S・A にしない', () => {
    const wrong: string[] = [];
    for (const [darts, min, max] of RANGE) {
      for (let left = min; left <= max; left += 1) {
        const [best, ...others] = rankSetupRoutes(left, darts);
        for (const route of others) {
          const onlyTriples = route.darts.every((dart) => dart.kind === 'triple');
          if (route.grade === 'S' || (route.grade === 'A' && !onlyTriples)) wrong.push(`${left}/${darts} ${route.key} ${route.grade}`);
        }
        if (!best.reasons.some((reason) => reason.code === 'SETUP_MAX_SCORING')) wrong.push(`${left}/${darts} 理由なし`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('整数でない残り点', () => {
  it.each([171.5, 230.5, Number.NaN])('%d は例外にせず、候補なしにする', (left) => {
    expect(rankSetupRoutes(left, 3)).toEqual([]);
    expect(() => evaluateSetupRoute(left, 3, ['T20', 'T20', 'T20'].map(requireDart))).not.toThrow();
  });
});

describe('既定の一覧の件数', () => {
  it('計画のルートを先頭に足しても、残しの質で選ぶ従来の 40 件を 1 件も落とさない', () => {
    const lost: string[] = [];
    for (const [darts, min, max] of RANGE) {
      for (let left = min; left <= max; left += 1) {
        const keys = new Set(rankSetupRoutes(left, darts).map(({ key }) => key));
        for (const { key } of rankByLeaveQuality(left, darts)) if (!keys.has(key)) lost.push(`${left}/${darts} ${key}`);
      }
    }
    expect(lost).toEqual([]);
  });
});

describe('計画の最後の 1 投（残り 170 以下。A-40）', () => {
  it.each([
    [217, 3, 'T20-T20-T19', 40],
    [209, 3, 'T20-T20-T19', 32],
    [243, 3, 'T20-T20-T19', 66],
    [242, 3, 'T20-T20-T18', 68],
    [189, 2, 'T20-T19', 72],
    [221, 3, 'T20-T20-T20', 41],
  ] as const)('%i / %i 本は %s で %i 残し', (left, darts, plan, leave) => {
    expect(planOf(left, darts)).toBe(plan);
    expect(leaveOf(left, plan)).toBe(leave);
  });

  it('変えたときだけ、変える前の的と残しを BEST の理由に書く', () => {
    const detail = (left: number) =>
      rankSetupRoutes(left, 3)[0].reasons.find(({ code }) => code === 'SETUP_MAX_SCORING')!.detail;
    expect(detail(243)).toContain('最後の 1 投は、T20（63 残し）より次のラウンドで上がりやすい T19（66 残し）を選びます。');
    expect(detail(221)).not.toContain('最後の 1 投');
  });

  it('どちらの着弾でもテンパイを作れる的が無いときの選び方も書く（309 の 2・3 投目）', () => {
    const detail = rankSetupRoutes(309, 3)[0].reasons.find(({ code }) => code === 'SETUP_MAX_SCORING')!.detail;
    expect(detail).toContain('そういう的が無いときは、入ればテンパイを作れる、いちばん点の高い的を選びます。');
  });
});

describe('171〜220 / 3 本: 第 3 投は CHECKOUT 基準ルートの初手（オーナー指示 2026-12-26）', () => {
  const afterTwoT20 = (left: number) => recordThrow(recordThrow(createVisit(left), requireDart('T20')), requireDart('T20'));
  const nextOf = (visit: VisitState) =>
    followVisitPlan(visit)?.remainingDartIds ?? recommendedDartIdsOf(suggestFor(visit.remaining, visit.dartsLeft))!;

  it('全 50 件で、開始時の本線・T20 が 2 本入った後の推奨・命中後の残しが基準ルートどおり', () => {
    const wrong: string[] = [];
    for (let left = 171; left <= 220; left += 1) {
      const aim = standardFirst(left - 120);
      const plan = `T20-T20-${aim}`;
      const [best] = rankSetupRoutes(left, 3);
      if (planOf(left, 3) !== plan || best.key !== plan || best.grade !== 'S') wrong.push(`${left}: 本線 ${best.key}（${best.grade}）`);
      if (best.leave !== left - 120 - requireDart(aim).score) wrong.push(`${left}: 残し ${best.leave}`);
      const visit = afterTwoT20(left);
      if (nextOf(visit).join() !== aim) wrong.push(`${left}: 第 3 投 ${nextOf(visit).join()}`);
      const leave = recordThrow(visit, requireDart(aim)).remaining;
      if (leave !== best.leave || !tenpai(leave)) wrong.push(`${left}: 命中後 ${leave}`);
    }
    expect(wrong).toEqual([]);
  });

  it('182〜220 も先頭だけを替え、原則に沿う続きのルートは順位も推奨度 A も保つ（188 の T20 → T20 → T19 など）', () => {
    const wrong: string[] = [];
    for (let left = 182; left <= 220; left += 1) {
      const [best, ...others] = rankSetupRoutes(left, 3);
      const expected = scoringRoutesOf(left, 3).map((route) => route.map((dart) => dart.id).join('-')).filter((key) => key !== best.key);
      const actual = others.slice(0, expected.length);
      if (actual.map(({ key }) => key).join() !== expected.join() || actual.some(({ grade }) => grade !== 'A')) wrong.push(`${left}`);
    }
    expect(wrong).toEqual([]);
    expect(rankSetupRoutes(188, 3)[1]).toMatchObject({ key: 'T20-T20-T19', grade: 'A' });
  });

  it('171〜181 は先頭だけを替え、続く候補の順位・推奨度は残しの質のまま', () => {
    const wrong: number[] = [];
    for (let left = 171; left <= 181; left += 1) {
      const [best, ...others] = rankSetupRoutes(left, 3);
      const pairs = (routes: readonly RankedSetupRoute[]) =>
        routes.filter(({ key }) => key !== best.key).map(({ key, grade, score }) => `${key} ${grade} ${score}`).join();
      if (pairs(others) !== pairs(rankByLeaveQuality(left, 3))) wrong.push(left);
    }
    expect(wrong).toEqual([]);
  });

  it.each([
    [171, 'S19', 32], [172, 'S20', 32],
    ...[13, 14, 15, 16, 17, 18, 19].map((n, i) => [173 + i, `S${n}`, 40] as const),
    [180, 'S20', 40], [181, 'T15', 16], [182, 'T10', 32], [183, 'T13', 24],
    [202, 'BULL', 32], [219, 'T19', 42], [220, 'T20', 40],
  ] as const)('指示書の例 %i → %s で %i 残し', (left, aim, leave) => {
    expect(nextOf(afterTwoT20(left))).toEqual([aim]);
    expect(rankSetupRoutes(left, 3)[0].leave).toBe(leave);
  });

  it('S20 に落ちたら実際の残りと本数で計算し直し、Undo で計画へ戻る', () => {
    const recomputed = (visit: VisitState) => recommendedDartIdsOf(suggestFor(visit.remaining, visit.dartsLeft));
    for (const left of [171, 183, 202, 219]) {
      const start = createVisit(left);
      const firstMiss = recordThrow(start, requireDart('S20'));
      expect([firstMiss.remaining, firstMiss.dartsLeft, followVisitPlan(firstMiss)]).toEqual([left - 20, 2, null]);
      expect(nextOf(firstMiss)).toEqual(recomputed(firstMiss));
      const one = recordThrow(undoThrow(firstMiss), requireDart('T20'));
      const secondMiss = recordThrow(one, requireDart('S20'));
      expect([secondMiss.remaining, secondMiss.dartsLeft, followVisitPlan(secondMiss)]).toEqual([left - 80, 1, null]);
      expect(nextOf(secondMiss)).toEqual(recomputed(secondMiss));
      expect(nextOf(recordThrow(undoThrow(secondMiss), requireDart('T20')))).toEqual([standardFirst(left - 120)]);
    }
  });

  it('BEST の理由に、どの基準ルートに合わせたかを書く', () => {
    const detail = (left: number) =>
      rankSetupRoutes(left, 3)[0].reasons.find(({ code }) => code === 'SETUP_MAX_SCORING')!.detail;
    expect(detail(202)).toContain('最後の 1 投は、残り 82 の CHECKOUT 基準ルート（D-BULL → D16）と同じ D-BULL を狙います（入れば 32 残し）。');
    expect(detail(221)).not.toContain('CHECKOUT 基準ルート');
  });
});

describe('命中後・シングル落ち後', () => {
  const play = (left: number, darts: 1 | 2 | 3, ...ids: string[]) =>
    ids.reduce((visit, id) => recordThrow(visit, requireDart(id)), createReferenceVisit(left, darts));
  const nextOf = (visit: ReturnType<typeof play>) =>
    followVisitPlan(visit)?.remainingDartIds.join('-') ?? planOf(visit.remaining, visit.dartsLeft);

  it.each([
    [259, ['S20'], 'T19-T18'],
    [259, ['S20', 'T19'], 'T18'],
    [259, ['S20', 'S19'], 'T20'],
    [259, ['T20', 'S20'], 'T19'],
    [303, ['T19', 'S19'], 'T20'],
    [303, ['T19', 'T19'], 'T19'],
    [309, ['T19'], 'T20-T20'],
    [309, ['T19', 'T20'], 'T20'],
    [309, ['S19'], 'T20-T20'],
  ] as const)('%i → %j のあとは %s', (left, thrown, next) => {
    expect(nextOf(play(left, 3, ...thrown))).toBe(next);
  });

  it('259 → S20 のあと、もう一度 S20 だと 219 / 1 本で到達できない', () => {
    expect(suggestFor(219, 1).canReachTenpai).toBe(false);
  });

  it('Undo すると本線へ戻り、別のビジットには計画を持ち越さない', () => {
    const missed = play(309, 3, 'T19', 'S20');
    expect(followVisitPlan(missed)).toBeNull();
    expect(nextOf(undoThrow(missed))).toBe('T20-T20');
    expect(followVisitPlan(createReferenceVisit(252, 2))).toBeNull();
  });
});
