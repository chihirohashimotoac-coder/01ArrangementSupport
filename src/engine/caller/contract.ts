/**
 * CALLER の工程間契約（Phase 1 で固定し、Phase 2 の状態機械・Phase 3 の保存がこれに従う）。
 *
 * ## 2 つの状態
 * - **真の状態**（`match`）: エンジンが計算した残り点・投擲・勝敗・乱数状態。
 *   ビジットは開始時に 1〜3 投をすべて確定し、`pending.visit` に入れる。
 * - **確認済みの表示状態**（`called`）: ユーザーが正しくコールして確定したスコアだけ。
 *   画面・ARIA・履歴に出してよいのはこちらと、`pending.revealed` までの投だけ。
 *
 * ## 物理座標と表示座標
 * - 物理（実寸 mm）の着弾と得点区画は `CallerDart.point` / `region` / `dartId` が正本。
 * - 表示座標（SVG 単位）は `pending.display` に別に持ち、正本を上書きしない。
 *   OUT / BOUNCE OUT は盤面外の別枠（`slot`）に置く。
 *
 * ## 保存（原子性）
 * - `revision` は保存のたびに 1 増える。保存は「保存先の revision が expectedRevision と一致するとき
 *   だけ」成功する（複数タブで古い revision を上書きしない）。
 * - 新しいビジットの開示は、そのビジットを含む snapshot の保存成功を確認してから始める。
 * - ビジット確定は「visit 明細の追加 + snapshot 更新」を 1 トランザクションで行う。
 * - 試合の終了は「履歴への登録 + 進行中の解除」を 1 トランザクションで行い、再試行しても二重登録しない
 *   （履歴のキーは sessionId）。
 *
 * ## 時間
 * - 回答時間は単調時刻（performance.now 相当）の差分を `elapsedMs` に積算する。壁時計は使わない。
 * - 回答中は 1 秒以内の周期でチェックポイントを保存し、段階の切替・誤答などのイベント時にも保存する。
 *   強制終了では未保存の最大約 1 秒が失われうる（確定済みの誤答・超過フラグは失われない）。
 */
import type { CallerAbility } from './ability';
import type { BestOf, CallerMatchState, CallerVisit } from './match';

export const CALLER_SESSION_SCHEMA_VERSION = 1;

export type TempoSetting = { readonly kind: 'fixed'; readonly ms: 500 | 800 | 1200 | 2000 | 3000 } | { readonly kind: 'persona' };

export interface CallerSettings {
  readonly players: 1 | 2;
  readonly bestOf: BestOf;
  /** 選手ごとの実力（players の数だけ）。同じ実力のときも 2 件持つ。 */
  readonly abilities: readonly CallerAbility[];
  /** 「同じ実力」か「選手別」か（表示用）。 */
  readonly sameAbility: boolean;
  /** プリセット ID（直接入力は null）。選手ごと。 */
  readonly presetIds: readonly (string | null)[];
  readonly tempo: TempoSetting;
  /** 回答時間制限（秒）。null は OFF（時間は測る）。 */
  readonly timeLimitSeconds: number | null;
}

/** 表示上の位置（SVG 単位）。盤面外の別枠は slot で表す。 */
export type DisplayPlacement =
  | { readonly kind: 'board'; readonly x: number; readonly y: number }
  | { readonly kind: 'slot'; readonly slot: 0 | 1 | 2; readonly label: 'OUT' | 'BOUNCE OUT' };

export type AnswerStage = 'revealing' | 'score' | 'remaining' | 'confirming';

export type AnswerValue = { readonly kind: 'number'; readonly value: number } | { readonly kind: 'bust' } | { readonly kind: 'game-shot' };

export interface WrongAnswer {
  readonly stage: 'score' | 'remaining';
  readonly answer: AnswerValue;
  /** その誤答までの回答時間（ms）。 */
  readonly atMs: number;
}

export interface PendingVisit {
  /** `${sessionId}:${通し番号}`。visit 明細のキー。 */
  readonly visitId: string;
  readonly sequence: number;
  /** 真の結果（全投確定済み）。revealed を超える投は表示しない。 */
  readonly visit: CallerVisit;
  readonly display: readonly DisplayPlacement[];
  /** 開示済みの投数（0〜visit.darts.length）。 */
  readonly revealed: number;
  readonly stage: AnswerStage;
  /** 正解して固定した獲得点（通常ビジットの得点段階の正解後）。 */
  readonly scoreFixed: number | null;
  readonly wrong: readonly WrongAnswer[];
  /** 空欄・範囲外・非数・小数（誤答に数えない）。 */
  readonly inputErrors: number;
  /** 最終投の開示後からの回答時間の積算（ms）。 */
  readonly elapsedMs: number;
  /** elapsed > limit になった時点で 1 回だけ true にする。 */
  readonly overLimit: boolean;
}

/** 確認済みの表示状態（正しくコールして確定したものだけ）。 */
export interface CalledScoreboard {
  readonly remaining: readonly number[];
  readonly lastScored: readonly (number | null)[];
  readonly legWins: readonly number[];
  readonly leg: number;
}

export type SessionStatus = 'active' | 'paused' | 'leg-break' | 'long-leg-check' | 'complete' | 'aborted';

export interface CallerSession {
  readonly schemaVersion: typeof CALLER_SESSION_SCHEMA_VERSION;
  readonly modelVersion: string;
  readonly sessionId: string;
  readonly revision: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly settings: CallerSettings;
  readonly match: CallerMatchState;
  readonly called: CalledScoreboard;
  readonly pending: PendingVisit | null;
  readonly status: SessionStatus;
  /** 回答を確定したビジット数（結果の分母）。 */
  readonly completedVisits: number;
}

/** 確定したビジット 1 件の明細（visits ストア）。 */
export interface CallerVisitRecord {
  readonly visitId: string;
  readonly sessionId: string;
  readonly sequence: number;
  readonly visit: CallerVisit;
  readonly display: readonly DisplayPlacement[];
  readonly scoreFixed: number | null;
  readonly wrong: readonly WrongAnswer[];
  readonly inputErrors: number;
  readonly elapsedMs: number;
  readonly overLimit: boolean;
}

export type SaveFailure = 'conflict' | 'quota' | 'denied' | 'unavailable' | 'error';

export type SaveResult = { readonly ok: true; readonly revision: number } | { readonly ok: false; readonly reason: SaveFailure };

export type LoadResult =
  | { readonly kind: 'none' }
  | { readonly kind: 'ok'; readonly session: CallerSession }
  | { readonly kind: 'unreadable'; readonly reason: 'unknown-schema' | 'model-mismatch' | 'corrupt' }
  | { readonly kind: 'error'; readonly reason: SaveFailure };

/**
 * 保存アダプタ。Phase 2 はテスト用の実装、Phase 3 は IndexedDB の実装を使う。
 * すべての書込みは expectedRevision を検査し、成功時は新しい revision を返す。
 */
export interface CallerStore {
  loadActive(): Promise<LoadResult>;
  /** 進行中の snapshot を保存（新規作成は expectedRevision = -1）。 */
  saveSnapshot(session: CallerSession, expectedRevision: number): Promise<SaveResult>;
  /** visit 明細の追加と snapshot の更新を 1 トランザクションで行う。 */
  commitVisit(session: CallerSession, record: CallerVisitRecord, expectedRevision: number): Promise<SaveResult>;
  /** 履歴への登録と進行中の解除を 1 トランザクションで行う（sessionId で冪等）。 */
  finishSession(session: CallerSession, expectedRevision: number): Promise<SaveResult>;
  /** 進行中を破棄する（確認後の新規開始・中止）。 */
  discardActive(sessionId: string, expectedRevision: number): Promise<SaveResult>;
}
