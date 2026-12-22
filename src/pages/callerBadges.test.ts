import { describe, expect, it } from 'vitest';
import { BADGE_RADIUS, badgeOffsets } from './callerBadges';

const at = (points: { x: number; y: number }[]) =>
  badgeOffsets(points).map((o, i) => ({ x: points[i]!.x + o.x, y: points[i]!.y + o.y }));
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe('badgeOffsets', () => {
  it('どこに 3 本が刺さっても、番号札は着弾点と重ならず、札どうしも重ならず、盤の中に収まる', () => {
    const bad: string[] = [];
    // 密集（同じ場所の近く）を含めて、盤全体を走査する。
    for (let r = 0; r <= 180; r += 6) {
      for (let a = 0; a < 360; a += 10) {
        const p = { x: r * Math.cos((a * Math.PI) / 180), y: r * Math.sin((a * Math.PI) / 180) };
        const points = [p, { x: p.x + 9, y: p.y }, { x: p.x, y: p.y + 9 }];
        const badges = at(points);
        badges.forEach((b, i) => {
          if (Math.hypot(b.x, b.y) > 210 - BADGE_RADIUS) bad.push(`外 r=${r} a=${a} #${i + 1}`);
          if (points.some((q) => dist(b, q) < BADGE_RADIUS + 4)) bad.push(`点と重なる r=${r} a=${a} #${i + 1}`);
          if (badges.some((o, j) => j !== i && dist(b, o) < BADGE_RADIUS * 2)) bad.push(`札と重なる r=${r} a=${a} #${i + 1}`);
        });
      }
    }
    expect(bad).toEqual([]);
  });
});
