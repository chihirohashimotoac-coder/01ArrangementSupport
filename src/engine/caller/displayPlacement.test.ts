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
} from './displayPlacement';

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
