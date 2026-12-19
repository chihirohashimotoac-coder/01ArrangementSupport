/**
 * CALLER の直列化できる乱数ストリーム。
 *
 * 既存の `engine/training/random.ts`（mulberry32）と同じ数列を返すが、内部状態を
 * uint32 1 つとして外へ出せるようにしてある。保存・復元した状態からは、
 * 中断しなかった場合と同じ数列が続く（`createRandom` との一致はテストで確認する）。
 *
 * ストリームは用途ごとに分ける（狙い・投擲・バウンス・Leg 倍率・先攻抽選・ペルソナ）。
 * 演出や回答の操作では乱数を一切消費しない。
 */
import type { RandomSource } from '../training/random';

/** mulberry32 の 1 ステップ。新しい状態と 0 以上 1 未満の値を返す。 */
export function mulberryStep(state: number): { state: number; value: number } {
  const next = (state + 0x6d2b79f5) >>> 0;
  let t = next;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { state: next, value: ((t ^ (t >>> 14)) >>> 0) / 4294967296 };
}

/** 保存できる乱数ストリーム。`state` を読み出して保存し、同じ値から作り直せば続きが出る。 */
export interface StreamRandom extends RandomSource {
  readonly state: number;
}

export function streamFrom(seed: number): StreamRandom {
  let state = seed >>> 0;
  const next = (): number => {
    const step = mulberryStep(state);
    state = step.state;
    return step.value;
  };
  return {
    next,
    nextInt: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: <T,>(items: readonly T[]): T | null =>
      items.length === 0 ? null : items[Math.floor(next() * items.length)],
    get state() {
      return state;
    },
  };
}

/**
 * seed と用途タグから独立したストリームの初期状態を作る（murmur3 の fmix32）。
 * 同じ試合 seed からでも、用途・選手ごとに相関しない数列になる。
 */
export function deriveSeed(seed: number, tag: number): number {
  let h = (seed ^ Math.imul(tag + 1, 0x9e3779b9)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** 標準正規分布（Box-Muller）。0 を引いたときだけ引き直す。 */
export function gaussian(random: RandomSource): number {
  let u = random.next();
  while (u <= Number.EPSILON) u = random.next();
  const v = random.next();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** 32bit 整数の妥当性（保存データの検証用）。 */
export function isUint32(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}
