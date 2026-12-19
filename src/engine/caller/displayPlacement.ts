/**
 * CALLER の着弾マーカーの表示位置（表示座標＝SVG 単位）。
 *
 * - 物理（実寸）の着弾座標と得点区画は一切補正しない。ここで決めるのは表示位置だけ。
 * - マーカーの実効半径（塗り・線・全効果）は 3.5 以内、ワイヤー中心から 5.5 以上
 *   （線幅の半分と余白に 2 を確保）、マーカー中心間は 9 以上、同じ物理区画の内側（内外シングルを区別）。
 * - 盤面の寸法は既存の `geometry/dartboardGeometry.ts` の RADII（viewBox 420）をそのまま使う。
 *   盤面の寸法が変わったら幾何学テストが失敗するので、マーカー寸法と一緒に見直す。
 */
import { BOARD_NUMBERS, SEGMENT_ANGLE, centerAngleOf, indexOfNumber } from '../../domain/boardNumbers';
import { RADII } from '../../geometry/dartboardGeometry';

export const MARKER_RADIUS = 3.5;
/** ワイヤー中心からの最小距離（マーカー半径 + 線幅の半分と余白 2）。 */
export const WIRE_CLEARANCE = MARKER_RADIUS + 2;
/** マーカー中心どうしの最小距離（直径 + 余白 2）。 */
export const MIN_SEPARATION = 2 * MARKER_RADIUS + 2;

export interface DisplayPoint {
  readonly x: number;
  readonly y: number;
}

export interface RegionShape {
  readonly region: string;
  /** 内周・外周の半径（表示座標）。DB は内周 0。 */
  readonly inner: number;
  readonly outer: number;
  /** ウェッジの中心角（度）。BULL は null（全周）。 */
  readonly angle: number | null;
}

const RING_BOUNDS: Record<'SI' | 'T' | 'SO' | 'D', readonly [number, number]> = {
  SI: [RADII.outerBull, RADII.tripleInner],
  T: [RADII.tripleInner, RADII.tripleOuter],
  SO: [RADII.tripleOuter, RADII.doubleInner],
  D: [RADII.doubleInner, RADII.doubleOuter],
};

/** 物理区画名（SI20 / SO20 / T20 / D20 / SB / DB）→ 形。OUT は盤面外なので null。 */
export function regionShape(region: string): RegionShape | null {
  if (region === 'DB') return { region, inner: 0, outer: RADII.innerBull, angle: null };
  if (region === 'SB') return { region, inner: RADII.innerBull, outer: RADII.outerBull, angle: null };
  const m = /^(SI|SO|T|D)(\d{1,2})$/.exec(region);
  if (m === null) return null;
  const n = Number(m[2]);
  if (!(BOARD_NUMBERS as readonly number[]).includes(n)) return null;
  const [inner, outer] = RING_BOUNDS[m[1] as keyof typeof RING_BOUNDS];
  return { region, inner, outer, angle: centerAngleOf(indexOfNumber(n)) };
}

export const ALL_BOARD_REGIONS: readonly string[] = [
  'DB',
  'SB',
  ...BOARD_NUMBERS.flatMap((n) => [`SI${n}`, `T${n}`, `SO${n}`, `D${n}`]),
];

/** 区画の境界（ワイヤー中心）までの最短距離。区画の外なら負。 */
export function wireClearance(point: DisplayPoint, shape: RegionShape): number {
  const r = Math.hypot(point.x, point.y);
  const radial = shape.inner === 0 ? shape.outer - r : Math.min(r - shape.inner, shape.outer - r);
  if (shape.angle === null) return radial;
  const a = (Math.atan2(point.y, point.x) * 180) / Math.PI;
  const delta = Math.abs(((((a - shape.angle + 180) % 360) + 360) % 360) - 180);
  const half = SEGMENT_ANGLE / 2;
  if (delta >= half) return -1;
  // 放射状のワイヤー（中心角 ± 9 度の直線）までの距離。
  return Math.min(radial, r * Math.sin(((half - delta) * Math.PI) / 180));
}

const polar = (r: number, deg: number): DisplayPoint => ({
  x: r * Math.cos((deg * Math.PI) / 180),
  y: r * Math.sin((deg * Math.PI) / 180),
});

/**
 * 区画ごとの固定 3 スロット（割当に失敗したときの全投一括の代替）。
 * T / D は帯の中央でウェッジ中心 ±5.3 度、シングルは中心角で半径 −12 / 0 / +12、
 * BULL は中心からの半径一定で 120 度おき。
 */
export function fixedSlots(region: string): readonly DisplayPoint[] {
  const shape = regionShape(region);
  if (shape === null) throw new Error(`盤面の区画ではありません: ${region}`);
  if (region === 'DB') return [0, 120, 240].map((a) => polar(6, a - 90));
  if (region === 'SB') return [0, 120, 240].map((a) => polar(25, a - 90));
  const mid = (shape.inner + shape.outer) / 2;
  if (region.startsWith('T') || region.startsWith('D')) return [-5.3, 0, 5.3].map((d) => polar(mid, shape.angle! + d));
  return [-12, 0, 12].map((dr) => polar(mid + dr, shape.angle!));
}

/** その位置にマーカーを置けるか（区画の内側・ワイヤーからの距離・他のマーカーとの距離）。 */
export function isSafePlacement(point: DisplayPoint, region: string, others: readonly DisplayPoint[]): boolean {
  const shape = regionShape(region);
  if (shape === null) return false;
  if (wireClearance(point, shape) < WIRE_CLEARANCE) return false;
  return others.every((o) => Math.hypot(o.x - point.x, o.y - point.y) >= MIN_SEPARATION);
}
