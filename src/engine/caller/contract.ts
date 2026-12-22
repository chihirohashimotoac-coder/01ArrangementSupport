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
 * - `revision` は保存のたびに 1 増える。保存は「保存先の進行中の sessionId と revision が、書こうとする試合の
 *   sessionId と expectedRevision の両方に一致するときだけ」成功し、それ以外は conflict（相手を変えない）。
 *   新規作成（expectedRevision = -1）は進行中が無いときだけ成功する。sessionId を見ないと、破棄された試合の
 *   遅れた保存や別タブの保存が、同じ revision から始まった別の試合を上書きする（複数タブ・複数の進行役で共有するため）。
 * - 破棄（discardActive）も sessionId と revision が一致するときだけ成功する。失敗（conflict を含む）は破棄済みと扱わない。
 * - 通常の保存・確定・終了・破棄は、保存先の行が「進行中として正常」なときだけ書く: キー・進行中の印・行の中の sessionId が一致し、
 *   スキーマ版・モデル版がこのアプリのもので、行の状態が進行中。読めない進行中を消すのは、利用者が確認した明示的な削除（discardUnreadable）だけ。
 * - 保存は空の id など有効でない sessionId を受け付けない（保存先の印の破損と区別できなくなる）。
 * - 新しいビジットの開示は、そのビジットを含む snapshot の保存成功を確認してから始める。
 * - ビジット確定は「visit 明細の追加 + snapshot 更新」を 1 トランザクションで行う。
 * - 試合の終了は「履歴への登録（要約つき）+ 進行中の解除 + 保持件数への整理」を 1 トランザクションで行い、再試行しても二重登録しない
 *   （履歴のキーは sessionId）。登録済みの sessionId の再試行は成功を返し、その後に始まった別の試合の進行中には触れない。
 * - 呼び出し側（controller.ts）は、書込みを積んだ時点の試合に束縛し、手放した試合の保存は書かず、その結果も新しい試合へ反映しない。
 *
 * ## 時間
 * - 回答時間は単調時刻（performance.now 相当）の差分を `elapsedMs` に積算する。壁時計は使わない。
 * - 回答中は、最後に回答時間を保存要求した時点から回答時間で 1 秒の期限でチェックポイントの保存を要求する
 *   （画面の時計の更新間隔に依存させず、期限ちょうどに時計を進める）。段階の切替・誤答などのイベント時にも保存する。
 *   これは「保存の要求」の期限で、保存の完了は保存の列と保存先の速さに依存し、1 秒以内を保証しない。
 *   強制終了では未保存の最大約 1 秒（と保存中の分）が失われうる（確定済みの誤答・超過フラグは失われない）。
 */
import type { CallerAbility } from './ability';
import type { BestOf, CallerMatchState, CallerVisit } from './match';
import type { CallerHistorySummary } from './result';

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

export type AnswerStage = 'revealing' | 'score' | 'confirming';

export type AnswerValue = { readonly kind: 'number'; readonly value: number } | { readonly kind: 'bust' } | { readonly kind: 'game-shot' };

export interface WrongAnswer {
  /** 'remaining' は残り点も答えていた版の記録（読むだけ。今は書かない）。 */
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
  /** 回答欄に入力中で未送信の文字列（その段階のときだけ再開時に戻す。判定・乱数には使わない。旧データは無し = 空欄）。 */
  readonly draft?: { readonly stage: 'score' | 'remaining'; readonly text: string };
}

/** 保存する未送信の入力の長さの上限。 */
export const CALLER_DRAFT_MAX = 16;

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

export type UnreadableReason = 'unknown-schema' | 'model-mismatch' | 'corrupt';

/** 進行中の読込み。ok は検証済み（restore.ts の再生で一致）で、確定済みの明細を sequence 順に持つ。 */
export type LoadResult =
  | { readonly kind: 'none' }
  | { readonly kind: 'ok'; readonly session: CallerSession; readonly visits: readonly CallerVisitRecord[] }
  /** 読めない進行中（消さない）。revision は保存値に整数があればその値（明示的な削除の照合に使う）。 */
  | { readonly kind: 'unreadable'; readonly reason: UnreadableReason; readonly sessionId: string; readonly revision: number | null }
  | { readonly kind: 'error'; readonly reason: SaveFailure };

/**
 * 完了・中止の履歴の保持件数。終了と同じトランザクションで、履歴として読める記録だけを完了順に数え、
 * 超えた古いものから消す。読めない・識別できない記録は数えず、自動では消さない（行の総数はこれを超えうる）。
 */
export const CALLER_HISTORY_LIMIT = 100;

/**
 * 履歴の一覧の 1 件。summary が null は形の壊れた記録（削除だけできる）。
 * sessionId が null は保存先のキーが有効な sessionId でない記録（安全に識別できないので、開く・削除する対象にしない）。
 */
export interface CallerHistoryEntry {
  readonly sessionId: string | null;
  readonly summary: CallerHistorySummary | null;
}

export type HistoryListResult = { readonly kind: 'ok'; readonly entries: readonly CallerHistoryEntry[] } | { readonly kind: 'error'; readonly reason: SaveFailure };

export type HistoryDetailResult =
  | { readonly kind: 'ok'; readonly session: CallerSession; readonly visits: readonly CallerVisitRecord[] }
  | { readonly kind: 'none' }
  | { readonly kind: 'unreadable'; readonly reason: UnreadableReason }
  | { readonly kind: 'error'; readonly reason: SaveFailure };

export type DeleteResult = { readonly ok: true } | { readonly ok: false; readonly reason: SaveFailure };

/**
 * 保存アダプタ。製品は IndexedDB の実装（callerIndexedDbStore.ts）、テストはメモリ実装も使う。
 * 成功はトランザクションの完了の後にだけ返す（結果が不明なまま成功・失敗を決めない）。
 * すべての書込みは sessionId と expectedRevision を検査し、成功時は新しい revision を返す。
 * 契約テストは src/storage/callerStoreContract.ts（実装ごとに describeCallerStoreContract を流す）。
 */
export interface CallerStore {
  loadActive(): Promise<LoadResult>;
  /** 進行中の snapshot を保存（新規作成は expectedRevision = -1）。 */
  saveSnapshot(session: CallerSession, expectedRevision: number): Promise<SaveResult>;
  /** visit 明細の追加と snapshot の更新を 1 トランザクションで行う。 */
  commitVisit(session: CallerSession, record: CallerVisitRecord, expectedRevision: number): Promise<SaveResult>;
  /** 履歴への登録と進行中の解除を 1 トランザクションで行う（sessionId で冪等）。 */
  finishSession(session: CallerSession, expectedRevision: number): Promise<SaveResult>;
  /** 進行中を破棄する（確認後の新規開始・中止・保存せずに続けた試合の手放し）。sessionId と revision が一致するときだけ。 */
  discardActive(sessionId: string, expectedRevision: number): Promise<SaveResult>;
  /**
   * 読めない進行中（破損・未知版・モデル不一致）を、利用者の確認の後に削除する。
   * 保存先の進行中がその sessionId で、保存値の revision が読んだときのまま（整数でなければ null どうし）のときだけ。
   */
  discardUnreadable(sessionId: string, revision: number | null): Promise<DeleteResult>;
  /** 履歴（完了・中止）を新しい順に。 */
  listHistory(): Promise<HistoryListResult>;
  loadHistory(sessionId: string): Promise<HistoryDetailResult>;
  /** 履歴の 1 件を明細ごと削除する（読めない記録も対象。進行中・無効な id は conflict で消さない。無ければ成功）。 */
  deleteHistory(sessionId: string): Promise<DeleteResult>;
  /** 識別できる終わった記録（読めないものを含む）をすべて削除する。進行中と、識別できない記録には触れない。 */
  clearHistory(): Promise<DeleteResult>;
}
