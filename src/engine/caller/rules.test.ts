/**
 * R01 / R02 / R07: 得点区分・ルール・BOUNCE OUT（CALLER エンジン）。
 */
import { describe, expect, it } from 'vitest';
import { ALL_DARTS, isFinishingDart } from '../../domain/dart';
import { applyDart } from '../../domain/checkoutRules';
import { getSegmentById } from '../../domain/segments';
import { aimPointOf, aimSegmentForDart, fromPolar, landingAt, REAL_RADII } from '../simulation/boardGeometry';
import { applyThrow, regionOf, type CallerDart, type VisitInProgress } from './match';

type Meta = Parameters<typeof applyThrow>[1];

const META: Meta = {
  legDart: 1,
  planKind: 'scoring',
  planReason: 'scoring',
  planKey: 'T20',
  planStep: 0,
  planGrade: null,
  planRank: null,
  planned: 'T20',
  aim: 'T20',
  obstructed: false,
  switched: false,
  blockedAtAim: false,
  sigma: 0,
};

const visitAt = (start: number): VisitInProgress => ({ player: 0, start, remaining: start, darts: [], plan: null, finished: null });

function landingOf(id: string) {
  if (id === 'MISS') return landingAt(fromPolar(200, 0));
  const segment = aimSegmentForDart(id);
  if (!segment) throw new Error(id);
  return landingAt(aimPointOf(segment));
}

function play(start: number, ids: readonly (string | 'BOUNCE')[]): VisitInProgress {
  let v = visitAt(start);
  for (const id of ids) {
    v = applyThrow(v, META, id === 'BOUNCE' ? { landing: null, bounce: true } : { landing: landingOf(id), bounce: false });
  }
  return v;
}

describe('R01 得点区分と全数検算', () => {
  it('論理区分は S/D/T 各 20・SB・DB・OUT の 63', () => {
    expect(ALL_DARTS).toHaveLength(63);
    expect(new Set(ALL_DARTS.map((d) => d.id)).size).toBe(63);
  });

  it('物理区画は内外シングルを区別した 82 区画 + OUT（座標の全走査で確認）', () => {
    const regions = new Set<string>();
    for (let r = 0.25; r < REAL_RADII.boardEdge + 10; r += 0.5) {
      for (let a = -180; a < 180; a += 0.5) regions.add(regionOf(landingAt(fromPolar(r, a))));
    }
    expect(regions.size).toBe(83);
    expect(regions.has('OUT')).toBe(true);
    expect(regions.has('SI20') && regions.has('SO20')).toBe(true);
  });

  it('境界: リングの境界ちょうどは内側の区画、角度の境界は時計回り側へ一意に決まる', () => {
    expect(regionOf(landingAt(fromPolar(REAL_RADII.innerBull, -90)))).toBe('DB');
    expect(regionOf(landingAt(fromPolar(REAL_RADII.outerBull, -90)))).toBe('SB');
    expect(regionOf(landingAt(fromPolar(REAL_RADII.tripleInner, -90)))).toBe('SI20');
    expect(regionOf(landingAt(fromPolar(REAL_RADII.tripleOuter, -90)))).toBe('T20');
    expect(regionOf(landingAt(fromPolar(REAL_RADII.doubleOuter, -90)))).toBe('D20');
    expect(regionOf(landingAt(fromPolar(REAL_RADII.doubleOuter + 0.001, -90)))).toBe('OUT');
    const a = regionOf(landingAt(fromPolar(130, -81)));
    expect(['SO20', 'SO1']).toContain(a);
  });

  it('1〜3 投の全順序列 63 + 3969 + 250047 = 254079、得点は整数で 3 投合計の不可能値と一致', () => {
    const scores = ALL_DARTS.map((d) => d.score);
    let count = 0;
    const totals3 = new Set<number>();
    let zero3 = 0;
    let s180 = 0;
    for (const a of scores) {
      count += 1;
      for (const b of scores) {
        count += 1;
        for (const c of scores) {
          count += 1;
          const t = a + b + c;
          if (!Number.isInteger(t)) throw new Error('非整数');
          totals3.add(t);
          if (t === 0) zero3 += 1;
          if (t === 180) s180 += 1;
        }
      }
    }
    expect(count).toBe(254079);
    expect(zero3).toBe(1);
    expect(s180).toBe(1);
    const impossible = Array.from({ length: 181 }, (_, i) => i).filter((t) => !totals3.has(t));
    expect(impossible).toEqual([163, 166, 169, 172, 173, 175, 176, 178, 179]);
  });

  it('ちょうど n 投で上がる順序列（残り＝合計）はエンジンの判定で 21 / 1323 / 83349 件', () => {
    const finishing = ALL_DARTS.filter(isFinishingDart);
    const counts = [0, 0, 0];
    const violations: string[] = [];
    const check = (seq: typeof ALL_DARTS) => {
      const total = seq.reduce((s, d) => s + d.score, 0);
      let v = visitAt(total);
      for (const d of seq) v = applyThrow(v, META, { landing: landingOf(d.id), bounce: false });
      if (v.finished !== 'checkout' || v.darts.length !== seq.length) violations.push(seq.map((d) => d.id).join('-'));
      else counts[seq.length - 1] += 1;
    };
    for (const f of finishing) check([f]);
    for (const a of ALL_DARTS) for (const f of finishing) check([a, f]);
    for (const a of ALL_DARTS) for (const b of ALL_DARTS) for (const f of finishing) check([a, b, f]);
    expect(violations).toEqual([]);
    expect(counts).toEqual([21, 1323, 83349]);
  });

  it('1〜3 投の全順序列 254,079 件 × 開始残点（合計−1・合計・合計+1・合計+2）で、得点・終端・残点・実投数が独立判定と一致する', () => {
    // 独立判定（applyDart も isFinishingDart も使わない）: 負数・残り 1・ダブル / D-BULL 以外で 0 は BUST（開始へ戻す）、
    // ダブル / D-BULL で 0 は上がり。どちらもその投で終わり、残りの投は投げない。
    const finishing = (id: string) => /^D\d+$/.test(id) || id === 'BULL';
    const reference = (start: number, seq: typeof ALL_DARTS) => {
      let rem = start;
      for (const [i, d] of seq.entries()) {
        rem -= d.score;
        if (rem < 0 || rem === 1 || (rem === 0 && !finishing(d.id))) return { end: 'bust', remaining: start, thrown: i + 1 };
        if (rem === 0) return { end: 'checkout', remaining: 0, thrown: i + 1 };
      }
      return { end: seq.length === 3 ? 'normal' : 'open', remaining: rem, thrown: seq.length };
    };
    const landings = new Map(ALL_DARTS.map((d) => [d.id, landingOf(d.id)]));
    const violations: string[] = [];
    let checked = 0;
    const check = (seq: typeof ALL_DARTS) => {
      const total = seq.reduce((sum, d) => sum + d.score, 0);
      for (const start of [total - 1, total, total + 1, total + 2]) {
        if (start < 2 || start > 501) continue;
        const ref = reference(start, seq);
        let v = visitAt(start);
        for (const d of seq) {
          if (v.finished !== null) break;
          v = applyThrow(v, META, { landing: landings.get(d.id)!, bounce: false });
        }
        const end = v.finished ?? 'open';
        const scored = v.darts.reduce((sum, d) => sum + d.score, 0);
        const refScored = seq.slice(0, ref.thrown).reduce((sum, d) => sum + d.score, 0);
        if (end !== ref.end || v.remaining !== ref.remaining || v.darts.length !== ref.thrown || scored !== refScored) {
          violations.push(`${start}:${seq.map((d) => d.id).join('-')}`);
        }
        checked += 1;
      }
    };
    for (const a of ALL_DARTS) {
      check([a]);
      for (const b of ALL_DARTS) {
        check([a, b]);
        for (const c of ALL_DARTS) check([a, b, c]);
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
    expect(checked).toBeGreaterThan(900000);
  }, 60000);

  it('全ての 1 投について、エンジンの結果は applyDart の独立判定と一致する（残り 2〜501）', () => {
    const violations: string[] = [];
    for (let start = 2; start <= 501; start += 1) {
      for (const d of ALL_DARTS) {
        const v = applyThrow(visitAt(start), META, { landing: landingOf(d.id), bounce: false });
        const ref = applyDart(start, d);
        const expectedRemaining = ref.outcome === 'bust' ? start : ref.remainingAfter;
        if (v.darts[0].outcome !== ref.outcome || v.remaining !== expectedRemaining) violations.push(`${start}/${d.id}`);
      }
    }
    expect(violations).toEqual([]);
  });
});

describe('R02 ルール', () => {
  it('残り 40 で D20 → GAME SHOT / 1 投', () => {
    const v = play(40, ['D20']);
    expect(v.finished).toBe('checkout');
    expect(v.darts).toHaveLength(1);
    expect(v.remaining).toBe(0);
  });

  it('残り 40 で S20 S20 → BUST / 2 投、開始残点へ戻し未投は作らない', () => {
    const v = play(40, ['S20', 'S20']);
    expect(v.finished).toBe('bust');
    expect(v.darts).toHaveLength(2);
    expect(v.remaining).toBe(40);
    expect(() => applyThrow(v, META, { landing: landingOf('S1'), bounce: false })).toThrow();
  });

  it('残り 40 で S19 S20 → 残り 1 の BUST / 2 投', () => {
    const v = play(40, ['S19', 'S20']);
    expect(v.finished).toBe('bust');
    expect(v.darts[1].outcome).toBe('bust');
    expect(v.remaining).toBe(40);
  });

  it('残り 10 で T20 → 負数 BUST / 1 投', () => {
    const v = play(10, ['T20']);
    expect(v.finished).toBe('bust');
    expect(v.darts).toHaveLength(1);
    expect(v.remaining).toBe(10);
  });

  it('残り 50 で DB → GAME SHOT（SB では上がれない）', () => {
    expect(play(50, ['BULL']).finished).toBe('checkout');
    const sb = play(50, ['SB', 'SB']);
    expect(sb.finished).toBe('bust');
  });

  it('S20 × 3 は通常の 60、MISS / BOUNCE OUT だけの 3 投は通常の 0', () => {
    const v = play(501, ['S20', 'S20', 'S20']);
    expect(v.finished).toBe('normal');
    expect(v.start - v.remaining).toBe(60);
    const zero = play(501, ['MISS', 'BOUNCE', 'MISS']);
    expect(zero.finished).toBe('normal');
    expect(zero.start - zero.remaining).toBe(0);
  });
});

describe('R07 BOUNCE OUT', () => {
  it('0 点・1 投消費・着弾なし（座標 null・区画 null）で、盤外 MISS と区別される', () => {
    const v = play(501, ['BOUNCE']);
    const d: CallerDart = v.darts[0];
    expect(d.result).toBe('bounce');
    expect(d.score).toBe(0);
    expect(d.point).toBeNull();
    expect(d.region).toBeNull();
    expect(v.darts).toHaveLength(1);
    const miss = play(501, ['MISS']).darts[0];
    expect(miss.result).toBe('out');
    expect(miss.region).toBe('OUT');
    expect(miss.point).not.toBeNull();
  });

  it('0 点だけでは BUST にならない（残り 2 でも継続）', () => {
    const v = play(2, ['BOUNCE', 'BOUNCE', 'BOUNCE']);
    expect(v.finished).toBe('normal');
    expect(v.remaining).toBe(2);
  });

  it('得点は区画の点数だけで決まり、座標の表示補正は関与しない', () => {
    const s = getSegmentById('segment-t20');
    expect(s).toBeDefined();
    const landing = landingAt(aimPointOf(s!));
    expect(play(501, ['T20']).darts[0].score).toBe(60);
    expect(landing.dart.id).toBe('T20');
  });
});
