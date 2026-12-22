/**
 * CALLER の着弾に添える番号札（①②③）の置き場所。着弾の点そのものは動かさず、札だけを離して置く。
 * 単位は盤面の座標（mm）。開示済みの点だけから決める（未開示の投の位置を漏らさない）。
 */
export const BADGE_RADIUS = 11;
/** 札の中心が保つ距離: どの着弾点からも／ほかの札から。 */
const FROM_DOT = BADGE_RADIUS + 6;
const FROM_BADGE = BADGE_RADIUS * 2 + 2;
const LIMIT = 198;

type Point = { readonly x: number; readonly y: number };

const near = (a: Point, b: Point, d: number) => Math.hypot(a.x - b.x, a.y - b.y) < d;

/** 投げた順の各点に対する、点から札の中心までのずれ。 */
export function badgeOffsets(points: readonly Point[]): Point[] {
  const badges: Point[] = [];
  return points.map((point, i) => {
    // 盤の外向き（ブルの近くは上）を基準に、1 投目は左、2 投目は正面、3 投目は右から試す。
    const out = Math.hypot(point.x, point.y) < 20 ? -Math.PI / 2 : Math.atan2(point.y, point.x);
    const first = out + (((i % 3) - 1) * Math.PI) / 3;
    let chosen: Point = { x: point.x, y: point.y - 30 };
    search: for (const distance of [30, 46, 62]) {
      for (const turn of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6]) {
        const angle = first + (turn * Math.PI) / 6;
        const c = { x: point.x + distance * Math.cos(angle), y: point.y + distance * Math.sin(angle) };
        if (Math.hypot(c.x, c.y) > LIMIT) continue;
        if (points.some((p) => near(c, p, FROM_DOT)) || badges.some((b) => near(c, b, FROM_BADGE))) continue;
        chosen = c;
        break search;
      }
    }
    badges.push(chosen);
    return { x: chosen.x - point.x, y: chosen.y - point.y };
  });
}
