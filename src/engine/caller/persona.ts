/**
 * CALLER の選手特性（ペルソナ）。試合開始時に実力と seed から抽選し、試合中・Leg 間は固定する。
 *
 * **ここにある比率・分布はすべて仮説の初期値**であり、実測の選手分布ではない（仕様書 3.2）。
 * - 主軸: T19 10% / T20 90%
 * - 打ち分け（遮蔽時の T20⇔T19 切替）: しない 45%、する場合の切替率は一様 0.25〜0.95
 * - アレンジ知識: clamp(0.35 + 0.50 × clamp((F9 − 30) / 90) + 一様[−0.30, 0.30])
 * - 理論準拠傾向（知っている候補のうち推奨ルートを使う度合い）: 知識とは独立に一様 0.20〜0.95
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
  /** アレンジ知識（候補を認識できる度合い） 0〜1。 */
  readonly knowledge: number;
  /** 理論準拠傾向（認識した候補のうち推奨ルートを選ぶ度合い） 0〜1。 */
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
  knowledgeBase: 0.35,
  knowledgeSlope: 0.5,
  knowledgeNoise: 0.3,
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

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** 実力（First9）が高いほど知識が高い傾向。ただし一様ノイズで分布を重ね、例外を許す。 */
export function knowledgeFor(first9: number, noise01: number): number {
  const ability = clamp01((first9 - 30) / 90);
  return clamp01(
    PERSONA_PRIORS.knowledgeBase +
      PERSONA_PRIORS.knowledgeSlope * ability +
      (noise01 - 0.5) * 2 * PERSONA_PRIORS.knowledgeNoise,
  );
}

/** seed と First9 からペルソナを抽選する。同じ入力からは必ず同じペルソナになる。 */
export function drawPersona(first9: number, seed: number): CallerPersona {
  const r = streamFrom(seed);
  const knowledge = knowledgeFor(first9, r.next());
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
    knowledge,
    theoryAdherence,
    preferredDouble,
    bullAffinity,
    tempoMs,
    habitSeed: deriveSeed(seed, 0x4ab1),
  };
}

const isFiniteIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

/** 保存データのペルソナ検証。合わなければ false（勝手に作り直さない）。 */
export function isValidPersona(value: unknown): value is CallerPersona {
  if (typeof value !== 'object' || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    (p.primary === 'T20' || p.primary === 'T19') &&
    isFiniteIn(p.switchProbability, 0, 1) &&
    isFiniteIn(p.knowledge, 0, 1) &&
    isFiniteIn(p.theoryAdherence, 0, 1) &&
    (PERSONA_PRIORS.doubles as readonly unknown[]).includes(p.preferredDouble) &&
    (p.bullAffinity === 0.5 || p.bullAffinity === 1 || p.bullAffinity === 2) &&
    isFiniteIn(p.tempoMs, PERSONA_PRIORS.tempoMinMs, PERSONA_PRIORS.tempoMaxMs) &&
    Number.isInteger(p.habitSeed) &&
    (p.habitSeed as number) >= 0 &&
    (p.habitSeed as number) <= 0xffffffff
  );
}
