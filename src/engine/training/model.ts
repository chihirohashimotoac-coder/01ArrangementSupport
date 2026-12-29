/**
 * TRAINING の出題モデル（V2）。
 *
 * v1 では「残り点」と「種別」しか持たず、
 *  - SETUP が「合法に 3 投できたか」でしか採点できない
 *  - 同じ問題が連続しても検知できない
 *  - 復習対象を残り点でしか表現できない
 * という限界があった。
 *
 * V2 では 1 問を
 *  「開始残り」「ここまでの実際の投球」「現在の残り」「使える本数」
 * として表し、さらに教育カテゴリ・難易度・安定キーを持たせる。
 */

export type TrainingKind = 'checkout' | 'setup' | 'recovery';
export type TrainingMode = TrainingKind | 'mixed';

/**
 * 出題の形式。SETUP だけが複数の形式を持つ。
 *
 * `setup-full`（3 投を自由に組み立てる）は v1.3.4 で**新規出題を停止**した。
 * 「とりあえず T20 → T20 → T20」でも正解になる問題が多く、
 * 「なぜ最初から 19 へ振るのか」を学べなかったため。
 * 保存済み履歴を読めるように型と採点はそのまま残してある。
 *
 * 代わりに `setup-first-dart`（1 投目だけを選ぶ）を追加した。
 */
export type TrainingFormat =
  | 'checkout-route'
  | 'setup-adjustment'
  | 'setup-full'
  | 'setup-first-dart'
  | 'recovery-route';

export type TrainingDifficulty = 'easy' | 'medium' | 'hard';

export const TRAINING_DIFFICULTIES: readonly TrainingDifficulty[] = ['easy', 'medium', 'hard'];

/**
 * SETUP の教育カテゴリ（本仕様 19 節 A〜I と、v1.3.4 で足した J）。
 *
 * A: 一般的なノーテン回避 / B: 18・19・20 のずらし / C: 0・1・4・7 /
 * D: 302〜309 / E: とりあえず TON の罠 / F: 95〜105 への着地 /
 * G: S-BULL 25 での調整 / H: 同じ数字を続けると悪化する /
 * I: 基礎確認 / J: 第一ターゲットのシングル落ち耐性
 *
 * J（`setup-first-dart-safety`）だけが `setup-first-dart` 形式に対応する。
 * 履歴から「ラスト 1 投の調整が苦手」と「第一ターゲット選択が苦手」を
 * 区別できるようにするために分けてある。
 */
export const SETUP_CATEGORIES = [
  'setup-bogey-avoid',
  'setup-adjust-18-19-20',
  'setup-digits-0147',
  'setup-302-309',
  'setup-ton-trap',
  'setup-landing-95-105',
  'setup-sbull',
  'setup-same-number-worse',
  'setup-basics',
  'setup-first-dart-safety',
] as const;
export type SetupCategory = (typeof SETUP_CATEGORIES)[number];

/** CHECKOUT のカテゴリは「残り点の帯」。 */
export const CHECKOUT_CATEGORIES = [
  'checkout-under-100',
  'checkout-100-119',
  'checkout-120-149',
  'checkout-150-170',
] as const;
export type CheckoutCategory = (typeof CHECKOUT_CATEGORIES)[number];

/** RECOVERY のカテゴリは「立て直しの型」。 */
export const RECOVERY_CATEGORIES = [
  'recovery-direct',
  'recovery-rebuild',
  'recovery-advanced',
] as const;
export type RecoveryCategory = (typeof RECOVERY_CATEGORIES)[number];

export type TrainingCategory = SetupCategory | CheckoutCategory | RecoveryCategory;

/** 学習タグ（統計・復習の切り口）。 */
export const LEARNING_TAGS = {
  bogeyAvoidance: 'bogey-avoidance',
  aboveCheckoutRange: 'above-170',
  thirdDartAdjust: 'third-dart-adjust',
  tonTrap: 'ton-trap',
  landing95to105: 'landing-95-105',
  sbullAdjust: 'sbull-adjust',
  digits0147: 'digits-0147',
  sameNumberWorse: 'same-number-worse',
  twoDartCheckout: 'two-dart-checkout',
  bullFinish: 'bull-finish',
  tripleRequired: 'triple-required',
  directFinish: 'direct-finish',
  trivial: 'trivial',
  /** 残り 1 投の調整問題であること。 */
  lastDartAdjustment: 'last-dart-adjustment',
  /** そのまま 20 を続けるとノーテン / 170 超えになる。 */
  avoidBogeyOnLastDart: 'avoid-bogey-on-last-dart',
  /** 20 から 18 へずらすのが正解。 */
  shift20To18: 'shift-20-to-18',
  /** 20 から 19 へずらすのが正解。 */
  shift20To19: 'shift-20-to-19',
  /** ラウンドの 1 投目（第一ターゲット）を選ぶ問題であること。 */
  firstDartSafety: 'first-dart-safety',
  /** 第一ターゲットがシングルへ落ちてもテンパイへの道が残る。 */
  singleMissTenpaiSafe: 'single-miss-tenpai-safe',
  /** 第一ターゲットがシングルへ落ちるとテンパイ不能になる的が混ざっている。 */
  avoidSingleMissDeadEnd: 'avoid-single-miss-dead-end',
  /** そのまま自然な継続ターゲットを狙うと悪い残りになる（調整判断が要る）。 */
  decisionRequired: 'decision-required',
} as const;

/**
 * 「ラスト 1 投の現在残りから、どこへずらすか」を表す学習単位。
 *
 * 開始残り（302 だから S18）ではなく **現在残り**（182 だから S18）で
 * 苦手を認識できるようにするためのキー。problemKey が問題 instance の識別子なのに対し、
 * こちらは複数の context にまたがる「技術」の識別子になる。
 */
export function lastDartConceptKeyOf(currentRemaining: number, targetDartId: string): string {
  return `setup-last-dart|current=${currentRemaining}|target=${targetDartId}`;
}

/**
 * 「ここまでに実際に入った 1 投」。
 *
 * ユーザーの回答ではなく、読み取り専用の事実として提示する（本仕様 10 節）。
 * 狙いと実際が違うことがあるので、両方を持つ。
 */
export interface ContextualThrow {
  readonly intendedDartId: string | null;
  readonly actualDartId: string;
}

/** RECOVERY の出題文脈（PR #7 の成立条件をそのまま保持する）。 */
export interface RecoveryContext {
  /** ラウンド開始時の残り。 */
  readonly visitStartRemaining: number;
  readonly intendedDartId: string;
  readonly actualDartId: string;
  /** 出題時に存在確認した、grader へ入力できる合法な正答。 */
  readonly expectedRoute: readonly string[];
}

export interface TrainingQuestion {
  /** セッション内で一意（index を含む）。重複判定には使わない。 */
  readonly id: string;
  /** 意味的に同じ問題を表す安定キー（本仕様 29 節）。期待解答は含めない。 */
  readonly problemKey: string;
  readonly kind: TrainingKind;
  readonly format: TrainingFormat;
  readonly difficulty: TrainingDifficulty;
  readonly primaryCategory: TrainingCategory;
  readonly learningTags: readonly string[];
  /** ラウンド開始時の残り。 */
  readonly startRemaining: number;
  /** 回答時点の残り。 */
  readonly currentRemaining: number;
  /** 回答として選ぶ本数。 */
  readonly dartsAvailable: number;
  /**
   * このラウンドで投げられる本数（表示用）。
   *
   * ほとんどの形式では `dartsAvailable` と同じだが、`setup-first-dart` だけは
   * 「3 投あるラウンドの 1 投目だけを答える」ので 3 と 1 に分かれる。
   */
  readonly visitDartsAvailable: number;
  /** ここまでに実際に入った投球（読み取り専用）。 */
  readonly contextualThrows: readonly ContextualThrow[];
  readonly promptJa: string;
  readonly recovery: RecoveryContext | null;
  /** 出題時に確認した推奨解答（セグメント表記）。 */
  readonly expectedAnswer: readonly string[];
  /** 判断を要しない易しい問題か（出題数を制限する）。 */
  readonly trivial: boolean;
}

/**
 * 同じ状況を指すキー（近接出題を避けるために使う）。
 *
 * 開始残りは含めない。302 → T20 → T20 → 現在 182 と
 * 222 → S20 → S20 → 現在 182 は、**残り 1 投の判断としては同じ問題**なので、
 * 続けて出しても新しい練習にならない。
 */
export function contextKeyOf(question: TrainingQuestion): string {
  return `${question.kind}|${question.currentRemaining}|${question.dartsAvailable}`;
}

export function checkoutProblemKey(left: number, darts: number): string {
  return `checkout|v2|left=${left}|darts=${darts}`;
}

export function setupAdjustmentProblemKey(
  start: number,
  contextualActualIds: readonly string[],
  current: number,
  darts: number,
): string {
  return `setup|v2|adjust|start=${start}|ctx=${contextualActualIds.join(',')}|current=${current}|darts=${darts}`;
}

export function setupFullProblemKey(start: number, darts: number): string {
  return `setup|v2|full|start=${start}|darts=${darts}`;
}

export function setupFirstDartProblemKey(start: number, visitDarts: number): string {
  return `setup|v2|first-dart|start=${start}|visitDarts=${visitDarts}`;
}

/**
 * 「この残りからの第一ターゲット選択」を表す学習単位。
 *
 * problemKey が問題 instance の識別子なのに対し、こちらは
 * 「299 からの入り方」という技術そのものの識別子になる。
 */
export function firstDartConceptKeyOf(startRemaining: number, targetDartId: string): string {
  return `setup-first-dart|start=${startRemaining}|target=${targetDartId}`;
}

export function recoveryProblemKey(
  start: number,
  intendedDartId: string,
  actualDartId: string,
  current: number,
  darts: number,
): string {
  return `recovery|v2|start=${start}|intended=${intendedDartId}|actual=${actualDartId}|current=${current}|darts=${darts}`;
}

/** 復習対象。残り点だけでは SETUP の文脈を表現できないため構造化する（本仕様 32 節）。 */
export interface ReviewTarget {
  readonly kind: TrainingKind | null;
  readonly problemKey: string | null;
  readonly startRemaining: number | null;
  readonly primaryCategory: TrainingCategory | null;
  readonly learningTags: readonly string[];
  /** 大きいほど優先。 */
  readonly weight: number;
}

/** その形式の全問に付く目印。「何が苦手か」を表さないので、復習の一致には使わない。 */
const MARKER_TAGS: readonly string[] = [
  LEARNING_TAGS.bogeyAvoidance,
  LEARNING_TAGS.aboveCheckoutRange,
  LEARNING_TAGS.thirdDartAdjust,
  LEARNING_TAGS.lastDartAdjustment,
  LEARNING_TAGS.avoidBogeyOnLastDart,
  LEARNING_TAGS.decisionRequired,
  LEARNING_TAGS.firstDartSafety,
  LEARNING_TAGS.singleMissTenpaiSafe,
  LEARNING_TAGS.avoidSingleMissDeadEnd,
];

/**
 * 技術を表すが、1 投調整のほぼ全問（58 問中 58 問・52 問）に付くタグ。
 * 正答率から苦手と分かったときは復習に使い、1 問の誤答だけからは広げない。
 */
const BROAD_TAGS: readonly string[] = [LEARNING_TAGS.digits0147, LEARNING_TAGS.sameNumberWorse];

/** 復習の一致に使えるタグだけを残す。 */
export function reviewTagsOf(target: Pick<ReviewTarget, 'problemKey' | 'learningTags'>): string[] {
  return target.learningTags.filter(
    (tag) => !MARKER_TAGS.includes(tag) && (target.problemKey === null || !BROAD_TAGS.includes(tag)),
  );
}

/** 残り点だけの legacy 復習対象を ReviewTarget へ変換する。 */
export function reviewTargetFromScore(remaining: number, weight = 1): ReviewTarget {
  return {
    kind: null,
    problemKey: null,
    startRemaining: remaining,
    primaryCategory: null,
    learningTags: [],
    weight,
  };
}

/**
 * 出題の作り方の版。途中経過は出題そのものではなく生成条件だけを保存するので、
 * 並びが変わる直しを入れたら版を上げ、保存した版のまま作り直せるようにする。
 *
 *   1: 版を保存していなかったころ（省略時）
 *   2: 復習を全問共通のタグで広げない / 末尾の HARD を復習枠に頼らない /
 *      無限モードの境目でも同じ種別を 3 問続けない
 */
export const SAMPLER_VERSION = 2;
