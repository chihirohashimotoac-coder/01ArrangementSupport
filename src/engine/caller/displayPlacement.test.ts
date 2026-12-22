/**
 * Phase 1 の幾何学スパイク（R08 の基礎）: 現行の盤面寸法で固定スロットが成立すること。
 * 実画面の computed style・乱数配置・描画の検査は Phase 2 で行う。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { VIEWBOX_RADIUS } from '../../geometry/dartboardGeometry';
import {
  ALL_BOARD_REGIONS,
  MARKER_RADIUS,
  MIN_SEPARATION,
  WIRE_CLEARANCE,
  fixedSlots,
  isSafePlacement,
  regionShape,
  wireClearance,
  assignDisplay,
  type DisplayPoint,
} from './displayPlacement';
import type { DisplayPlacement } from './contract';
import { createMatch, playVisit, regionOf, type CallerDart } from './match';
import { CALLER_PRESETS } from './ability';
import { landingAt } from '../simulation/boardGeometry';
import { createRandom } from '../training/random';

describe('固定スロットの幾何学（viewBox 420・現行 RADII）', () => {
  it('盤面の区画は 82（内外シングルを区別）', () => {
    expect(VIEWBOX_RADIUS * 2).toBe(420);
    expect(ALL_BOARD_REGIONS).toHaveLength(82);
    expect(new Set(ALL_BOARD_REGIONS).size).toBe(82);
  });

  it('246 スロットすべてがワイヤー中心から 5.5 以上・区画の内側', () => {
    const violations: string[] = [];
    for (const region of ALL_BOARD_REGIONS) {
      const shape = regionShape(region)!;
      for (const p of fixedSlots(region)) if (wireClearance(p, shape) < WIRE_CLEARANCE) violations.push(region);
    }
    expect(violations).toEqual([]);
  });

  it('全 30135 組の中心間距離が 9 以上（区画をまたいでも重ならない）', () => {
    const all = ALL_BOARD_REGIONS.flatMap((region) => fixedSlots(region).map((p) => ({ region, p })));
    expect(all).toHaveLength(246);
    let pairs = 0;
    let min = Infinity;
    for (let i = 0; i < all.length; i += 1) {
      for (let j = i + 1; j < all.length; j += 1) {
        pairs += 1;
        min = Math.min(min, Math.hypot(all[i].p.x - all[j].p.x, all[i].p.y - all[j].p.y));
      }
    }
    expect(pairs).toBe(30135);
    expect(min).toBeGreaterThanOrEqual(MIN_SEPARATION);
  });

  it('同一区画の 3 スロットは互いに安全（3 投とも同じ区画でも置ける）', () => {
    for (const region of ALL_BOARD_REGIONS) {
      const [a, b, c] = fixedSlots(region);
      expect(isSafePlacement(a, region, [])).toBe(true);
      expect(isSafePlacement(b, region, [a])).toBe(true);
      expect(isSafePlacement(c, region, [a, b])).toBe(true);
    }
  });

  it('盤面のワイヤーの実際の線幅（CSS）は、確保した余白 2 の内側に収まる', () => {
    const css = readFileSync(resolve(__dirname, '../../components/Dartboard.css'), 'utf8');
    const wireWidths = [...css.matchAll(/stroke:\s*var\(--board-wire\);\s*stroke-width:\s*([\d.]+)/g)].map((m) => Number(m[1]));
    expect(wireWidths.length).toBeGreaterThan(0);
    for (const w of wireWidths) expect(w / 2).toBeLessThanOrEqual(WIRE_CLEARANCE - MARKER_RADIUS);
  });
});

describe('表示位置の割当（R08: 実エンジンのビジット・最悪の重なり）', () => {
  /** 割当結果が契約（区画の内側・ワイヤーから 5.5・中心間 9・OUT / BOUNCE OUT は投の順の別枠）を満たすか。 */
  function violationsOf(darts: readonly CallerDart[], display: readonly DisplayPlacement[]): string[] {
    const bad: string[] = [];
    const placed: DisplayPoint[] = [];
    darts.forEach((d, i) => {
      const p = display[i];
      if (d.result !== 'board') {
        if (p.kind !== 'slot' || p.slot !== d.index - 1 || p.label !== (d.result === 'bounce' ? 'BOUNCE OUT' : 'OUT')) bad.push(`slot ${d.dartId}`);
        return;
      }
      if (p.kind !== 'board' || !isSafePlacement(p, d.region!, placed)) bad.push(`${d.region} ${JSON.stringify(p)}`);
      else placed.push(p);
    });
    return bad;
  }

  it('実エンジンの 1 万ビジット超（9 プリセット・単独）で、全投の表示位置が安全', () => {
    const bad: string[] = [];
    let visits = 0;
    let boardDarts = 0;
    for (const [k, preset] of CALLER_PRESETS.entries()) {
      let m = createMatch({ players: [{ ability: preset }], bestOf: 1 }, 7000 + k);
      for (let n = 0; n < 1200; n += 1) {
        if (m.status !== 'in-leg') m = createMatch({ players: [{ ability: preset }], bestOf: 1 }, 7000 + k + 100 * n);
        const r = playVisit(m);
        m = r.state;
        visits += 1;
        boardDarts += r.visit.darts.filter((d) => d.result === 'board').length;
        bad.push(...violationsOf(r.visit.darts, assignDisplay(r.visit.darts)));
      }
    }
    expect(visits).toBeGreaterThanOrEqual(10_000);
    expect(boardDarts).toBeGreaterThan(20_000);
    expect(bad).toEqual([]);
   }, 30_000); // エンジンで 1 万ビジットを作るのに約 5 秒

  it('同じ点に 3 投（全区画・境界ぎわを含む 1 万点）でも、重ならずに置ける（必要なら固定スロット）', () => {
    const random = createRandom(42);
    const bad: string[] = [];
    let fallback = 0;
    for (let i = 0; i < 10_000; i += 1) {
      // 盤面の内側（実寸）を一様に。外周寄り・ブル周りも出る
      const r = Math.sqrt(random.next()) * 170;
      const a = random.next() * 2 * Math.PI;
      const point = { x: r * Math.cos(a), y: r * Math.sin(a) };
      const region = regionOf(landingAt(point));
      if (region === 'OUT') continue;
      const darts = [1, 2, 3].map((index) => ({ index, result: 'board' as const, region, point }));
      const display = assignDisplay(darts);
      const fixed = fixedSlots(region);
      if (display.every((p, j) => p.kind === 'board' && p.x === fixed[j].x && p.y === fixed[j].y)) fallback += 1;
      bad.push(...violationsOf(darts as unknown as CallerDart[], display));
    }
    expect(bad).toEqual([]);
    expect(fallback).toBeGreaterThan(0); // 固定スロットへの切替も実際に通っている
  });

  it('近い順の割当で 3 投目を置けない入力（T6 の細い帯の 1 点に 3 投）では、全投を固定スロットへ切り替える', () => {
    const a = (3 * Math.PI) / 180;
    const point = { x: 102 * Math.cos(a), y: 102 * Math.sin(a) };
    const region = regionOf(landingAt(point));
    expect(region).toBe('T6');
    const darts = [1, 2, 3].map((index) => ({ index, result: 'board' as const, region, point }));
    const display = assignDisplay(darts);
    expect(display).toEqual(fixedSlots('T6').map((p) => ({ kind: 'board', x: p.x, y: p.y })));
    expect(violationsOf(darts as unknown as CallerDart[], display)).toEqual([]);
  });

  it('全 82 区画で 3 投が同じ区画の中心でも置ける。MISS・BOUNCE OUT は盤面に置かない', () => {
    const bad: string[] = [];
    for (const region of ALL_BOARD_REGIONS) {
      const center = fixedSlots(region)[1];
      // 表示の中心に対応する実寸の点（toDisplayPoint の逆は不要: 区画の中心の表示点をそのまま割当の起点にするため、ここでは固定スロットの中心を使う）
      const darts = [1, 2, 3].map((index) => ({ index, result: 'board' as const, region, point: { x: 0, y: 0 } }));
      const display = assignDisplay(darts.map((d) => ({ ...d, point: inverseForTest(center) })));
      bad.push(...violationsOf(darts as unknown as CallerDart[], display));
    }
    expect(bad).toEqual([]);
    const outs = assignDisplay([
      { index: 1, result: 'out', region: 'OUT', point: { x: 300, y: 0 } },
      { index: 2, result: 'bounce', region: null, point: null },
    ]);
    expect(outs).toEqual([
      { kind: 'slot', slot: 0, label: 'OUT' },
      { kind: 'slot', slot: 1, label: 'BOUNCE OUT' },
    ]);
  });
});

/** 表示座標 → 実寸（テスト用。toDisplayPoint の区間線形の逆）。 */
function inverseForTest(p: DisplayPoint): DisplayPoint {
  const pairs = [[0, 0], [16, 6.35], [34, 15.9], [90, 99], [110, 107], [148, 162], [170, 170]] as const;
  const r = Math.hypot(p.x, p.y);
  if (r === 0) return { x: 0, y: 0 };
  for (let i = 1; i < pairs.length; i += 1) {
    if (r <= pairs[i][0]) {
      const t = (r - pairs[i - 1][0]) / (pairs[i][0] - pairs[i - 1][0]);
      const real = pairs[i - 1][1] + t * (pairs[i][1] - pairs[i - 1][1]);
      return { x: (p.x * real) / r, y: (p.y * real) / r };
    }
  }
  return p;
}
