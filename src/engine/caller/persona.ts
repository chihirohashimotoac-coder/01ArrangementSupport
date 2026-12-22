/**
 * CALLER の選手特性（ペルソナ）。試合開始時に実力と seed から抽選し、試合中・Leg 間は固定する。
 *
 * **ここにある比率・分布はすべて仮説の初期値**であり、実測の選手分布ではない（仕様書 3.2）。
 * - 主軸: T19 10% / T20 90%
 * - 打ち分け（遮蔽時の T20⇔T19 切替）: しない 45%、する場合の切替率は一様 0.25〜0.95
 * - B / C を選ぶ確率: 3DA 60 から 2 下がるごとに 1%（60 以上は 0）。抽選ではなく 3DA で決まる
 * - 理論準拠傾向（S / A のうち先頭の推奨ルートを使う度合い）: 一様 0.20〜0.95
 * - 好むダブル: D20 / D16 / D18 を等確率
 * - BULL の好み: 苦手 25% / 普通 50% / 好き 25%（ルート選好の倍率 0.5 / 1 / 2）
 * - テンポ: 一様 0.7〜1.8 秒（試合中固定）
 * - 慣れたルート: ペルソナ固有の seed から決まる決定論的な好み（同じ場面では同じ好みになる）
 */
import { deriveSeed, streamFrom } from './rng';

export type PrimaryTarget = 'T20' | 'T19';
export type PreferredDouble = 'D20' | 'D16' | 'D18';

export interface CallerPersona {
  readonly primary: PrimaryTarget;
  /** 遮蔽時に T20⇔T19 を切り替える確率。0 は「打ち分けない」選手。 */
  readonly switchProbability: number;
  /** S / A ではなく B（ごくまれに C）を選ぶ確率 0〜1。 */
  readonly looseRate: number;
  /** 理論準拠傾向（S / A のうち推奨ルートを選ぶ度合い） 0〜1。 */
  readonly theoryAdherence: number;
  readonly preferredDouble: PreferredDouble;
  /** BULL / S-BULL を含むルートへの選好倍率（0.5 / 1 / 2）。 */
  readonly bullAffinity: number;
  /** 投擲間隔（ミリ秒）。「ペルソナ別テンポ」を選んだときだけ使う。 */
  readonly tempoMs: number;
  /** 慣れたルートの好みを決める固有値。 */
  readonly habitSeed: number;
}

/** 仮説の初期値（テスト・文書から参照する）。 */
export const PERSONA_PRIORS = {
  t19PrimaryRate: 0.1,
  noSwitchRate: 0.45,
  switchMin: 0.25,
  switchMax: 0.95,
  adherenceMin: 0.2,
  adherenceMax: 0.95,
  doubles: ['D20', 'D16', 'D18'] as const,
  bullAffinities: [
    { value: 0.5, rate: 0.25 },
    { value: 1, rate: 0.5 },
    { value: 2, rate: 0.25 },
  ],
  tempoMinMs: 700,
  tempoMaxMs: 1800,
} as const;

/** 3DA 60 から 2 下がるごとに 1%（オーナー指定 2026-12-22）。 */
export function looseRateFor(average: number): number {
  return Math.max(0, (60 - average) / 2) / 100;
}

/** seed と 3DA からペルソナを抽選する。同じ入力からは必ず同じペルソナになる。 */
export function drawPersona(average: number, seed: number): CallerPersona {
  const r = streamFrom(seed);
  const switchProbability =
    r.next() < PERSONA_PRIORS.noSwitchRate
      ? 0
      : PERSONA_PRIORS.switchMin + (PERSONA_PRIORS.switchMax - PERSONA_PRIORS.switchMin) * r.next();
  const primary: PrimaryTarget = r.next() < PERSONA_PRIORS.t19PrimaryRate ? 'T19' : 'T20';
  const preferredDouble = PERSONA_PRIORS.doubles[Math.floor(r.next() * PERSONA_PRIORS.doubles.length)];
  const theoryAdherence =
    PERSONA_PRIORS.adherenceMin + (PERSONA_PRIORS.adherenceMax - PERSONA_PRIORS.adherenceMin) * r.next();
  const u = r.next();
  let acc = 0;
  let bullAffinity = 1;
  for (const option of PERSONA_PRIORS.bullAffinities) {
    acc += option.rate;
    if (u < acc) {
      bullAffinity = option.value;
      break;
    }
  }
  const tempoMs = Math.round(
    PERSONA_PRIORS.tempoMinMs + (PERSONA_PRIORS.tempoMaxMs - PERSONA_PRIORS.tempoMinMs) * r.next(),
  );
  return {
    primary,
    switchProbability,
    looseRate: looseRateFor(average),
    theoryAdherence,
    preferredDouble,
    bullAffinity,
    tempoMs,
    habitSeed: deriveSeed(seed, 0x4ab1),
  };
}
