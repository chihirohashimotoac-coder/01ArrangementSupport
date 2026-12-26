/**
 * R06: 狙い選択（理論準拠 / 好み優先 / 3DA 60 未満の B・C、ルート継続と再計画、遮蔽と T20⇔T19 切替）。
 */
import { describe, expect, it } from 'vitest';
import { rankCheckoutRoutes } from '../ranking/checkoutRanking';
import { aimPointOf, aimSegmentForDart, fromPolar, REAL_RADII } from '../simulation/boardGeometry';
import type { RandomSource } from '../training/random';
import {
  AIM_POLICY,
  bounceProbability,
  buildCandidates,
  candidatesFor,
  chooseRoute,
  clearCandidateCache,
  continuePlan,
  decideAim,
  isObstructed,
  looseWeight,
  preferenceWeight,
  type RoutePlan,
} from './aimPolicy';
import { drawPersona, type CallerPersona } from './persona';

/** 決めた値を順に返す乱数（テスト専用）。 */
function fixed(...values: number[]): RandomSource {
  let i = 0;
  const next = () => {
    if (i >= values.length) throw new Error('乱数の用意が足りません');
    return values[i++];
  };
  return { next, nextInt: (a, b) => a + Math.floor(next() * (b - a + 1)), pick: (xs) => xs[Math.floor(next() * xs.length)] ?? null };
}

const base: CallerPersona = {
  primary: 'T20',
  switchProbability: 0.6,
  looseRate: 0,
  theoryAdherence: 1,
  preferredDouble: 'D20',
  bullAffinity: 1,
  tempoMs: 1200,
  habitSeed: 12345,
};
const theory: CallerPersona = { ...base };
const preference: CallerPersona = { ...base, theoryAdherence: 0, preferredDouble: 'D18' };
const loose: CallerPersona = { ...base, looseRate: 0.1 };

const point = (id: string) => aimPointOf(aimSegmentForDart(id)!);

describe('R06 ルート選択', () => {
  it('104/3 の固定版 fixture は最新の評価でも S=T16→S16→D20、A=S14→T18→D18', () => {
    const routes = rankCheckoutRoutes(104, 3);
    expect(routes[0].key).toBe('T16-S16-D20');
    expect(routes[0].grade).toBe('S');
    expect(routes.find((r) => r.key === 'S14-T18-D18')?.grade).toBe('A');
  });

  it('理論重視型は同じ場面で S（第 1 候補）を選ぶ', () => {
    const plan = chooseRoute(104, 3, theory, fixed(0.0, 0.0));
    expect(plan.key).toBe('T16-S16-D20');
    expect(plan.reason).toBe('theory');
    expect(plan.grade).toBe('S');
  });

  it('知識が高くても好み優先型は A 評価のルートを意図的に選べる（S14→T18→D18 を強制）', () => {
    const set = candidatesFor(104, 3, 'T20');
    const weights = set.candidates.map((c) => preferenceWeight(c, set.kind, preference));
    const index = set.candidates.findIndex((c) => c.key === 'S14-T18-D18');
    expect(index).toBeGreaterThan(0);
    expect(weights[index]).toBeGreaterThan(0);
    // B / C には好みの重みを与えない（知識不足とは区別する）。
    set.candidates.forEach((c, i) => {
      if (c.grade !== 'S' && c.grade !== 'A') expect(weights[i]).toBe(0);
    });
    const total = weights.reduce((s, w) => s + w, 0);
    const before = weights.slice(0, index).reduce((s, w) => s + w, 0);
    const u = (before + weights[index] / 2) / total;
    const plan = chooseRoute(104, 3, preference, fixed(0.0, 0.99, u));
    expect(plan.key).toBe('S14-T18-D18');
    expect(plan.reason).toBe('preference');
    expect(plan.grade).toBe('A');
  });

  it('好み優先型は得意ダブルで終わるルートの重みが大きい', () => {
    const set = candidatesFor(104, 3, 'T20');
    const d18 = set.candidates.find((c) => c.key === 'S14-T18-D18')!;
    const d20 = set.candidates.find((c) => c.key === 'S16-T16-D20')!;
    expect(preferenceWeight(d18, set.kind, preference) / preferenceWeight(d20, set.kind, preference)).toBeGreaterThan(1.5);
  });

  it('B / C を選ぶ確率は 3DA 60 から 2 下がるごとに 1%（60 以上は 0）', () => {
    expect([80, 60, 50, 40, 20].map((average) => drawPersona(average, 1).looseRate)).toEqual([0, 0, 0.05, 0.1, 0.2]);
  });

  it('3DA 60 以上（looseRate 0）は、S / A があれば必ず S / A から選ぶ', () => {
    const violations: string[] = [];
    for (let remaining = 2; remaining <= 350; remaining += 1) {
      for (let darts = 1; darts <= 3; darts += 1) {
        if (remaining - 60 * darts > 170) continue;
        const set = candidatesFor(remaining, darts, 'T20');
        if (!set.candidates.some((c) => c.grade === 'S' || c.grade === 'A')) continue;
        for (const values of [[0, 0], [0.999, 0.999, 0.999]]) {
          const plan = chooseRoute(remaining, darts, base, fixed(...values));
          if (plan.grade !== 'S' && plan.grade !== 'A') violations.push(`${remaining}/${darts}:${plan.key}(${plan.grade})`);
        }
      }
    }
    expect(violations).toEqual([]);
  }, 30_000);

  it('looseRate の内側なら B、そのうち 20 回に 1 回は C（上位ほど選びやすい）', () => {
    expect(looseWeight(0)).toBeGreaterThan(looseWeight(1));
    expect(looseWeight(AIM_POLICY.looseTop)).toBe(0);
    const b = chooseRoute(104, 3, loose, fixed(0.05, 0));
    expect([b.reason, b.grade]).toEqual(['loose', 'B']);
    const c = chooseRoute(104, 3, loose, fixed(0.004, 0));
    expect([c.reason, c.grade]).toEqual(['loose', 'C']);
    expect(chooseRoute(104, 3, loose, fixed(0.1, 0)).grade).toBe('S');
  });

  it('BULL 以外のダブルは、上がりの最後の 1 投でしか使わない', () => {
    const violations: string[] = [];
    for (const primary of ['T20', 'T19'] as const) {
      for (let remaining = 2; remaining <= 350; remaining += 1) {
        for (let darts = 1; darts <= 3; darts += 1) {
          const set = candidatesFor(remaining, darts, primary);
          for (const c of set.candidates) {
            const arranging = set.kind === 'checkout' ? c.darts.slice(0, -1) : c.darts;
            if (arranging.some((id) => /^D\d/.test(id))) violations.push(`${remaining}/${darts}:${c.key}`);
          }
        }
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  }, 30_000);

  it('302 は T18、303 は T19 から始める（理論）', () => {
    expect(chooseRoute(302, 3, theory, fixed(0, 0)).darts[0]).toBe('T18');
    expect(chooseRoute(303, 3, theory, fixed(0, 0)).darts[0]).toBe('T19');
  });

  it('残りの本数でテンパイを作れないうちは、全員が主軸を狙う', () => {
    expect(chooseRoute(300, 2, theory, fixed()).darts).toEqual(['T20', 'T20']);
    expect(chooseRoute(231, 1, loose, fixed()).darts).toEqual(['T20']);
    expect(chooseRoute(300, 2, { ...theory, primary: 'T19' }, fixed()).darts).toEqual(['T19', 'T19']);
    expect(chooseRoute(230, 1, theory, fixed(0, 0)).reason).toBe('theory');
  });

  it('351 以上は主軸のスコアリング（T19 主軸は T19）', () => {
    expect(chooseRoute(501, 3, theory, fixed()).darts).toEqual(['T20', 'T20', 'T20']);
    expect(chooseRoute(501, 3, { ...theory, primary: 'T19' }, fixed()).darts[0]).toBe('T19');
  });

  it('狙い通りなら選択済みの手順を続け、外れたら選び直す', () => {
    const plan = chooseRoute(104, 3, theory, fixed(0.0, 0.0));
    expect(plan.key).toBe('T16-S16-D20');
    const after = continuePlan(plan, 'T16', 56);
    expect(after?.step).toBe(1);
    expect(after?.darts[after.step]).toBe('S16');
    expect(continuePlan(plan, 'S16', 88)).toBeNull();
  });

  it('SETUP の手順は命中していれば 170 以下へ入っても続ける（171 / 2 本 T20 → T20、承認 A-32）', () => {
    const plan = chooseRoute(171, 2, theory, fixed(0.0, 0.0));
    expect(plan.darts).toEqual(['T20', 'T20']);
    const after = continuePlan(plan, 'T20', 111);
    expect(after?.darts[after.step]).toBe('T20');
    expect(continuePlan(plan, 'S20', 151)).toBeNull();
  });

  it('上がりの候補は、つなぎにダブルを使うもの以外の既存評価の全件（性能のために切り詰めない）', () => {
    const expected = rankCheckoutRoutes(104, 3).filter((r) => !r.darts.slice(0, -1).some((d) => /^D\d/.test(d.id)));
    expect(buildCandidates(104, 3, 'T20').candidates.map((c) => c.key)).toEqual(expected.map((r) => r.key));
  });

  it('スコアリングは帯が同じなら続け、SETUP 帯へ入ったら選び直す', () => {
    const plan = chooseRoute(501, 3, theory, fixed());
    expect(continuePlan(plan, 'S5', 496)?.step).toBe(1);
    expect(continuePlan(plan, 'T20', 350)).toBeNull();
  });

  it('候補はキャッシュの有無で同じ（純粋関数の結果のキャッシュ）', () => {
    clearCandidateCache();
    const cached = candidatesFor(77, 2, 'T20');
    expect(buildCandidates(77, 2, 'T20')).toEqual(cached);
    expect(candidatesFor(77, 2, 'T20')).toBe(cached);
  });
});

describe('R06 遮蔽と T20⇔T19 切替', () => {
  const scoring: RoutePlan = chooseRoute(501, 3, theory, fixed());
  // T20 の狙い点のすぐ内側（インナーシングル 20）。狙い点まで 6 mm。
  const nearT20 = fromPolar(REAL_RADII.tripleInner - 2, -90);
  const t19Angle = Math.atan2(point('T19').y, point('T19').x) * (180 / Math.PI);
  const nearT19 = fromPolar(REAL_RADII.tripleInner - 2, t19Angle);

  it('T20 近接の S20 → 切替型は T19、打ち分けない選手は T20 のまま（遮蔽でバウンス確率が上がる）', () => {
    expect(isObstructed('T20', [nearT20])).toBe(true);
    const switcher = decideAim(scoring, [nearT20], { ...theory, switchProbability: 1 }, fixed(0.5));
    expect(switcher).toMatchObject({ aim: 'T19', switched: true, obstructed: true, blockedAtAim: false });
    const stayer = decideAim(scoring, [nearT20], { ...theory, switchProbability: 0 }, fixed());
    expect(stayer).toMatchObject({ aim: 'T20', switched: false, blockedAtAim: true });
    expect(bounceProbability(true)).toBeCloseTo(0.01297, 6);
    expect(bounceProbability(false)).toBeCloseTo(0.003, 6);
  });

  it('逆方向: T19 主軸で T19 近接なら T20 へ切り替える', () => {
    const t19 = chooseRoute(501, 3, { ...theory, primary: 'T19' }, fixed());
    const d = decideAim(t19, [nearT19], { ...theory, primary: 'T19', switchProbability: 1 }, fixed(0.1));
    expect(d.aim).toBe('T20');
  });

  it('遠い先行着弾では切り替えない（乱数も引かない）', () => {
    const far = fromPolar(60, -90);
    expect(isObstructed('T20', [far])).toBe(false);
    expect(decideAim(scoring, [far], { ...theory, switchProbability: 1 }, fixed())).toMatchObject({ aim: 'T20', switched: false });
  });

  it('アレンジ / 上がりの計画は遮蔽だけで上書きしない', () => {
    const co = chooseRoute(100, 3, theory, fixed(0, 0));
    const first = co.darts[0];
    const d = decideAim(co, [point(first)], { ...theory, switchProbability: 1 }, fixed());
    expect(d.aim).toBe(first);
    expect(d.blockedAtAim).toBe(true);
  });
});
