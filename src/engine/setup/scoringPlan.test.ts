/**
 * SETUP の「シングルに落ちてもテンパイを作れる範囲で、いちばん点を削る」選び方（オーナー指示書 §2・§3）。
 *
 * 期待値は engine を使わず、ダーツの得点の総当たりだけで計算する。
 * 全件走査は違反を配列に集め、最後に 1 回だけ assert する（CLAUDE.md §5）。
 */
import { describe, expect, it } from 'vitest';
import { requireDart } from '../../domain/dart';
import { suggestFor } from '../recovery/suggest';
import { createReferenceVisit, recordThrow, undoThrow } from '../recovery/visit';
import { followVisitPlan, recommendedDartIdsOf } from '../recovery/visitPlan';
import { rankSetupRoutes } from './enumerate';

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

/** 指示書 §2 の選び方。T20 → T19 → T18 で両方の着弾が生きる的、無ければ命中で生きる最大打点。 */
function expectedPlan(left: number, darts: number): string[] {
  if (darts === 0) return [];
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

  it('基本範囲の 229 状態は、独立計算の本線と一致し、全投 T20 でないのは表の 51 状態', () => {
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
      ...[...LAST_DART_BELOW_170.keys()].map((n) => n + 120).sort((x, y) => x - y).map((n) => `${n}/3`),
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

describe('計画の最後の 1 投（残り 170 以下。A-40）', () => {
  it.each([
    [217, 3, 'T20-T20-T19', 40],
    [209, 3, 'T20-T20-T19', 32],
    [183, 3, 'T20-T20-T19', 6],
    [242, 3, 'T20-T20-T18', 68],
    [189, 2, 'T20-T19', 72],
    [219, 3, 'T20-T20-T20', 39],
  ] as const)('%i / %i 本は %s で %i 残し', (left, darts, plan, leave) => {
    expect(planOf(left, darts)).toBe(plan);
    expect(leaveOf(left, plan)).toBe(leave);
  });

  it('変えたときだけ、変える前の的と残しを BEST の理由に書く', () => {
    const detail = (left: number) =>
      rankSetupRoutes(left, 3)[0].reasons.find(({ code }) => code === 'SETUP_MAX_SCORING')!.detail;
    expect(detail(217)).toContain('最後の 1 投は、T20（37 残し）より次のラウンドで上がりやすい T19（40 残し）を選びます。');
    expect(detail(219)).not.toContain('最後の 1 投');
  });

  it('どちらの着弾でもテンパイを作れる的が無いときの選び方も書く（309 の 2・3 投目）', () => {
    const detail = rankSetupRoutes(309, 3)[0].reasons.find(({ code }) => code === 'SETUP_MAX_SCORING')!.detail;
    expect(detail).toContain('そういう的が無いときは、入ればテンパイを作れる、いちばん点の高い的を選びます。');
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
