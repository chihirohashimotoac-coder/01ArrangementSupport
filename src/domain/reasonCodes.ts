/**
 * ルート評価の理由コード。
 *
 * 評価理由は手書きの文章ではなくコードとして持ち、
 * 表示用の日本語は data/explanations.ts で解決する。
 * これにより「なぜその評価になったか」をテストできる。
 */
export const CHECKOUT_REASON_CODES = [
  /** 基準ルート（Excel 第1候補）と一致する。 */
  'STANDARD_ROUTE',
  /** 1 本で上がれる（残りがそのままダブル/BULL）。 */
  'FINISH_IN_ONE',
  /** 使うダート数が残り本数より少ない（余裕がある）。 */
  'FEWER_DARTS',
  /** 1 投目をシングルへ外しても、残り本数でチェックアウトチャンスが残る。 */
  'SINGLE_MISS_SAFE',
  /** 1 投目がシングル狙いで、上下（トリプル/ダブル）へズレても上がりが残る。 */
  'SAFE_SINGLE_START',
  /** 1 投目をシングルへ外すと、残り本数でチェックアウトできなくなる。 */
  'SINGLE_MISS_LOSES_CHECKOUT',
  /** 1 投目をシングルへ外すと Bogey Number が残る。 */
  'SINGLE_MISS_LEAVES_BOGEY',
  /** 隣ナンバーへ横ズレしても、残り本数でチェックアウトチャンスが残る。 */
  'NEIGHBOR_SAFE',
  /** 隣ナンバーへ横ズレするとチェックアウトできなくなる。 */
  'NEIGHBOR_RISK',
  /** 上がりが扱いやすいダブル。 */
  'GOOD_DOUBLE',
  /** 上がりが扱いにくいダブル（奇数ダブルなど）。 */
  'WEAK_DOUBLE',
  /** ユーザーが得意ダブルとして登録している。 */
  'USER_DOUBLE_PREFERENCE',
  /** BULL を要求する（狙いが 1 点に集中し、外したときの代替が乏しい）。 */
  'BULL_REQUIRED',
  /** 同じナンバーを続けて狙える。 */
  'TARGET_CONTINUITY',
  /** 狙うナンバーの切り替えが多い。 */
  'EXTRA_TARGET_SWITCH',
  /** 同じ本数でより安全な開始ナンバーが存在する。 */
  'SAFER_START_EXISTS',
  /** 同じ結果に対して不要なトリプルを含む。 */
  'UNNECESSARY_TRIPLE',
  /** 最終ダート以外でダブルを狙っている（細いリングを繋ぎに使っている）。 */
  'NON_FINAL_DOUBLE',
  /**
   * BULL を使わずに少ない本数で上がれるのに、1 投目のシングルで 1 本を繋ぎに使う
   * （戦術 v2 / docs/APPROVALS.md A-28）。
   */
  'SPENDS_EXTRA_DART',
  /** 点数の差だけで C になった（否定理由が他に無い）。表示のみ（A-30）。 */
  'BELOW_TOP_ROUTE',
  /** TRAINING の採点で、基準ルートと同等以上の別解（A-31）。表示のみ。 */
  'PEER_OF_STANDARD',
] as const;

export type CheckoutReasonCode = (typeof CHECKOUT_REASON_CODES)[number];

export const SETUP_REASON_CODES = [
  /** 次ラウンドに 3 本チェックアウト可能な残り（テンパイ）を作れる。 */
  'LEAVES_CHECKOUTABLE',
  /** 残りが Bogey Number（ノーテン）になる。 */
  'LEAVES_BOGEY',
  /** 残りが 170 を超え、次ラウンドで上がれない。 */
  'LEAVE_ABOVE_CHECKOUT_RANGE',
  /** 添付資料が重要教材として挙げる好ましい残り（170/167/164/161/160 など）。 */
  'LEAVES_PREMIUM_TENPAI',
  /** 残りが 2 本でも上がれる。 */
  'LEAVES_TWO_DART_CHECKOUT',
  /** 残りの下一桁が 0 / 1 / 4 / 7（159〜170 帯の経験則）。 */
  'LEAVE_LAST_DIGIT_0147',
  /** 残りの基準ルートが BULL エリア（S-BULL / D-BULL）を使う。 */
  'LEAVE_REQUIRES_BULL',
  /** 残りの基準ルートが扱いやすいダブルで終わる。 */
  'LEAVE_GOOD_FINISH_DOUBLE',
  /**
   * 隣り合う 2 投で同じナンバーを続けて狙える（T20 → T20 だけでなく T15 → T15 も）。
   * 判定は「同じ base number か」であり、主目標であるかどうかは見ていない。
   */
  'SETUP_TARGET_CONTINUITY',
  /** 3 投目だけで着地を調整している（最大得点より整えることを優先）。 */
  'SETUP_THIRD_DART_ADJUST',
  /** S-BULL（25点）を調整に使っている。 */
  'SETUP_USES_SBULL',
  /** ちょうど 100 点（とりあえず TON）を取ると Bogey になる残り点である。 */
  'SETUP_TON_TRAP',
  /** 取得点が少なすぎて次ラウンドも上がれない領域に留まる。 */
  'SETUP_LOW_SCORE',
  /** ダブルリングという細い的を、得点・調整のために狙っている。 */
  'SETUP_THIN_TARGET',
  /** 第一ターゲットが同ナンバーのシングルへ落ちても、残り本数でテンパイを作れる。 */
  'SETUP_SINGLE_MISS_TENPAI_SAFE',
  /** 第一ターゲットが同ナンバーのシングルへ落ちると、このビジットでテンパイを作れない。 */
  'SETUP_SINGLE_MISS_DEAD_END',
  /**
   * ビジット最後の 1 投が縦ズレ（T→S、D→S・盤外、BULL→S-BULL、S→T・D）しても
   * テンパイが残る（戦術 v2 / docs/APPROVALS.md A-29）。
   */
  'SETUP_LAST_DART_MISS_KEEPS_TENPAI',
  /**
   * BEST の 1 投目が主目標（既定 T20）でない理由。主目標と BEST の 1 投目のそれぞれが
   * 同じナンバーのシングルへ落ちたとき、テンパイを作れるかを比べる（表示のみ。監査フェーズ 2 / 2-2）。
   */
  'SETUP_WHY_NOT_MAIN_TARGET',
  /** 2 投目のシングル落ちに備えて、2 投目以降を変えた理由（表示のみ。docs/APPROVALS.md A-38）。 */
  'SETUP_SECOND_DART_RECOVERS',
  /** 基本範囲の BEST を、1 投ごとの選び方で決めた理由（表示のみ。engine/setup/scoringPlan.ts）。 */
  'SETUP_MAX_SCORING',
] as const;

export type SetupReasonCode = (typeof SETUP_REASON_CODES)[number];

export type ReasonCode = CheckoutReasonCode | SetupReasonCode;

/**
 * SIMULATION の振り返りで、NEXT VISIT の第 1 案と別の提案を比べる観点（v1.4.6）。
 *
 * - `LEAVE_TIER`: 残しが次ラウンド何本で上がれるか（`nextVisitTierOf`）
 * - `LEAVE_QUALITY`: 残しの質（`evaluateLeave`）
 * - `DIFFICULTY`: いま投げるルートの難易度（`SEGMENT_DIFFICULTY` の合計）
 * - `SINGLE_MISS`: 1 投目が同じナンバーのシングルへ落ちたあと、残りのダーツで作れる残しの Tier
 * - `SAME_TARGET`: 的の切り替え回数
 * - `PREFERRED_DOUBLE`: 残しを上がるダブルの、得意ダブル設定での順位
 */
export const NEXT_VISIT_PROPOSAL_FACETS = [
  'LEAVE_TIER',
  'LEAVE_QUALITY',
  'DIFFICULTY',
  'SINGLE_MISS',
  'SAME_TARGET',
  'PREFERRED_DOUBLE',
] as const;

export type NextVisitProposalFacet = (typeof NEXT_VISIT_PROPOSAL_FACETS)[number];

/** 理由の極性（表示の色分けに使う）。 */
export type ReasonPolarity = 'positive' | 'negative' | 'neutral';
