/**
 * 外部連携用の基準ルート表（連携プロトコル v1 の `standard-routes`）。
 *
 * League Order の観戦画面の「アガリ候補」は、この表を連携エンジンから受け取って表示する
 * （取得できないときは、同じ関数で生成した同梱の表を使う。LO の scripts/import-standard-routes.ts）。
 * 表を作る規則はここ 1 か所だけに置き、LO 側では作らない。
 *
 * - `three`: 残り 3 本（ラウンド開始時）。2〜170 の基準ルート（Bogey は無い）と、
 *   CHECKOUT ランキングで基準ルートの次の案（推奨度 S・A のときだけ。B・C は出さない）。
 * - `two`: 残り 2 本で基準ルートが変わる残り（51〜70 の導出規則 v2）だけ。
 *
 * ランキング・基準ルートのデータには触れず、既存の公開 API を呼ぶだけ。
 */
import { MAX_CHECKOUT, MIN_CHECKOUT } from '../domain/checkoutRules';
import { rankCheckoutRoutes } from '../engine/ranking/checkoutRanking';
import { getStandardRoute, getStandardRouteFor, type StandardRouteEntry } from '../data/standardCheckoutRoutes';

export interface RouteTableEntryV1 {
  /** 内部 ID の並び（S/D/T + 数字、SB = 25、BULL = 50）。 */
  readonly route: readonly string[];
  readonly source: StandardRouteEntry['source'];
  readonly review: StandardRouteEntry['reviewStatus'];
}

export interface SecondRouteV1 {
  readonly route: readonly string[];
  readonly grade: 'S' | 'A';
}

export interface StandardRouteTableV1 {
  readonly three: Readonly<Record<number, RouteTableEntryV1 & { readonly second: SecondRouteV1 | null }>>;
  readonly two: Readonly<Record<number, RouteTableEntryV1>>;
}

const entryOf = (entry: StandardRouteEntry): RouteTableEntryV1 => ({
  route: entry.darts.map((dart) => dart.id),
  source: entry.source,
  review: entry.reviewStatus,
});

/** 基準ルートの次の案（推奨度 S・A のときだけ）。 */
function secondOf(left: number, standardKey: string): SecondRouteV1 | null {
  const next = rankCheckoutRoutes(left, 3).find((route) => route.darts.map((dart) => dart.id).join('-') !== standardKey);
  if (!next || (next.grade !== 'S' && next.grade !== 'A')) return null;
  return { route: next.darts.map((dart) => dart.id), grade: next.grade };
}

let cached: StandardRouteTableV1 | null = null;

export function buildStandardRouteTable(): StandardRouteTableV1 {
  if (cached) return cached;
  const three: Record<number, RouteTableEntryV1 & { second: SecondRouteV1 | null }> = {};
  const two: Record<number, RouteTableEntryV1> = {};
  for (let left = MIN_CHECKOUT; left <= MAX_CHECKOUT; left += 1) {
    const standard = getStandardRoute(left);
    if (standard) {
      const entry = entryOf(standard);
      three[left] = { ...entry, second: secondOf(left, entry.route.join('-')) };
    }
    const twoDarts = getStandardRouteFor(left, 2);
    if (twoDarts && twoDarts.source !== standard?.source && twoDarts.darts.length <= 2) two[left] = entryOf(twoDarts);
  }
  cached = { three, two };
  return cached;
}
