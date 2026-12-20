/**
 * CALLER の進行役（状態機械 session.ts と保存アダプタ CallerStore をつなぐ。React・時計の実装から独立）。
 *
 * - 保存は 1 本の列で順番に行う（revision の順序を崩さない）。失敗したら進行を止め、
 *   「再試行 / 保存せずに続ける / 中止」を選ばせる（conflict は続行させない）。
 * - 開示はそのビジットを含む snapshot の保存成功を確認してから（revealReady）。
 * - 確定（commitVisit）と終了（finishSession）は保存の成功を待ってから画面へ反映する。
 * - 回答・開示・確定は visitId と段階を照合し、古いイベントや連打を無視する。
 */
import type {
  CallerSession,
  CallerSettings,
  CallerStore,
  CallerVisitRecord,
  SaveFailure,
  SaveResult,
} from './contract';
import {
  abort,
  addAnswerTime,
  answer,
  beginVisit,
  confirmVisit,
  continueLongLeg,
  createSession,
  nextLeg,
  parseNumberAnswer,
  pause,
  recordInputError,
  resume,
  revealNext,
} from './session';
import { CallerDisplayError } from './displayPlacement';

/** 回答中の時間チェックポイントの間隔（契約: 1 秒以内）。 */
export const CHECKPOINT_MS = 1000;

export type CallerInput = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'bust' } | { readonly kind: 'game-shot' };

export interface ControllerState {
  readonly session: CallerSession | null;
  /** 今の試合で確定したビジットの明細（結果表示用）。 */
  readonly records: readonly CallerVisitRecord[];
  /** 保存の失敗で進行を止めている。 */
  readonly failure: SaveFailure | null;
  /** 「保存せずに続ける」を選んだ（以後は保存しない）。 */
  readonly unsaved: boolean;
  /** 今のビジットを開示してよい（このビジットを含む snapshot の保存を確認済み）。 */
  readonly revealReady: boolean;
  /** 保存の完了を待つ操作（開始・確定・終了・破棄）の途中。 */
  readonly busy: boolean;
  /** 直前の回答が誤答・入力エラーだった（seq は同じ文言の再通知を区別する通し番号）。 */
  readonly feedback: { readonly kind: 'wrong' | 'input-error'; readonly seq: number } | null;
  /** 終了（完了・中止）の保存が済んだ。 */
  readonly finished: boolean;
  /** 着弾の表示位置を安全に割り当てられなかった（描画を止めて中断する。正本は引き直さない）。 */
  readonly displayError: string | null;
}

const INITIAL: ControllerState = {
  session: null,
  records: [],
  failure: null,
  unsaved: false,
  revealReady: false,
  busy: false,
  feedback: null,
  finished: false,
  displayError: null,
};

type Write = (expectedRevision: number) => Promise<SaveResult>;

export class CallerController {
  private state: ControllerState = INITIAL;
  private readonly listeners = new Set<() => void>();
  private savedRevision = -1;
  private chain: Promise<unknown> = Promise.resolve();
  private failed: { write: Write; onOk: () => void } | null = null;
  private seq = 0;
  private checkpointAt = 0;

  private readonly store: CallerStore;
  private readonly now: () => number;

  constructor(store: CallerStore, now: () => number = Date.now) {
    this.store = store;
    this.now = now;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): ControllerState => this.state;

  private set(patch: Partial<ControllerState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private get session(): CallerSession | null {
    return this.state.session;
  }

  /** 保存を列に積む。成功（または保存なしで続行中）なら onOk を呼ぶ。 */
  private persist(write: Write, onOk: () => void = () => {}): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      if (this.state.unsaved) {
        onOk();
        return true;
      }
      if (this.state.failure !== null) return false;
      let result: SaveResult;
      try {
        result = await write(this.savedRevision);
      } catch {
        result = { ok: false, reason: 'error' };
      }
      if (result.ok) {
        this.savedRevision = result.revision;
        onOk();
        return true;
      }
      this.failed = { write, onOk };
      this.set({ failure: result.reason, busy: false });
      return false;
    };
    const promise = this.chain.then(run);
    this.chain = promise;
    return promise;
  }

  /** 今の状態を snapshot として保存する（書く内容は実行時点の最新）。 */
  private snapshot(onOk?: () => void): Promise<boolean> {
    return this.persist((rev) => this.store.saveSnapshot(this.session!, rev), onOk);
  }

  private ready(): CallerSession | null {
    const s = this.session;
    return s !== null && this.state.failure === null && !this.state.busy ? s : null;
  }

  /** 新しい試合を始める（進行中があれば先に discard すること）。 */
  start(settings: CallerSettings, seed: number, sessionId: string): Promise<boolean> {
    if (this.session !== null && !this.isOver()) throw new Error('進行中の試合があります');
    this.savedRevision = -1;
    this.failed = null;
    this.checkpointAt = 0;
    this.set({ ...INITIAL, session: createSession(settings, seed, sessionId, this.now()), busy: true });
    return this.snapshot(() => this.set({ busy: false }));
  }

  /** 進行中の試合を破棄する（確認は画面側で取る）。 */
  discard(): Promise<boolean> {
    const s = this.session;
    if (s === null) return Promise.resolve(true);
    if (this.state.unsaved || this.isOver()) {
      this.dropStale(s.sessionId);
      this.set({ ...INITIAL });
      return Promise.resolve(true);
    }
    this.set({ busy: true });
    return this.persist(
      (rev) => this.store.discardActive(s.sessionId, rev),
      () => this.set({ ...INITIAL }),
    );
  }

  isOver(): boolean {
    const status = this.session?.status;
    return status === 'complete' || status === 'aborted';
  }

  /** 次のビジットの全投と表示位置を確定し、保存できたら開示を許す。 */
  next(): void {
    const s = this.ready();
    if (s === null || s.status !== 'active' || s.pending !== null || s.match.status !== 'in-leg' || this.state.displayError !== null) return;
    let started: CallerSession;
    try {
      started = beginVisit(s);
    } catch (error) {
      if (!(error instanceof CallerDisplayError)) throw error;
      this.set({ displayError: error.message, session: pause(s) });
      return;
    }
    const visitId = started.pending!.visitId;
    this.checkpointAt = 0;
    this.set({ session: started, revealReady: false, feedback: null });
    void this.snapshot(() => {
      if (this.session?.pending?.visitId === visitId) this.set({ revealReady: true });
    });
  }

  reveal(visitId: string): void {
    const s = this.ready();
    const p = s?.pending;
    if (s === null || s.status !== 'active' || !this.state.revealReady || p == null || p.visitId !== visitId || p.stage !== 'revealing') return;
    this.set({ session: revealNext(s) });
    void this.snapshot();
  }

  submit(visitId: string, stage: 'score' | 'remaining', input: CallerInput): void {
    const s = this.ready();
    const p = s?.pending;
    if (s === null || s.status !== 'active' || p == null || p.visitId !== visitId || p.stage !== stage) return;
    const value = input.kind === 'text' ? parseNumberAnswer(input.text, stage) : input;
    if (value.kind === 'input-error') {
      this.set({ session: recordInputError(s), feedback: { kind: 'input-error', seq: ++this.seq } });
    } else {
      const graded = answer(s, value);
      this.set({
        session: graded.session,
        feedback: graded.outcome === 'wrong' ? { kind: 'wrong', seq: ++this.seq } : null,
      });
    }
    void this.snapshot();
  }

  /** 回答時間を進める（1 秒ごとにチェックポイントを保存）。 */
  tick(deltaMs: number): void {
    const s = this.ready();
    if (s === null) return;
    const advanced = addAnswerTime(s, deltaMs);
    if (advanced === s) return;
    this.set({ session: advanced });
    const elapsed = advanced.pending!.elapsedMs;
    if (elapsed - this.checkpointAt >= CHECKPOINT_MS) {
      this.checkpointAt = elapsed;
      void this.snapshot();
    }
  }

  /** 確定表示の後、明細の追加と snapshot の更新を保存してからスコアボードを進める。 */
  confirm(visitId: string): Promise<boolean> {
    const s = this.ready();
    const p = s?.pending;
    if (s === null || s.status !== 'active' || p == null || p.visitId !== visitId || p.stage !== 'confirming') {
      return Promise.resolve(false);
    }
    const { session: confirmed, record } = confirmVisit(s, this.now());
    this.set({ busy: true });
    return this.persist(
      (rev) => this.store.commitVisit(confirmed, record, rev),
      () => {
        // 保存中に中断された（タブの非表示など）なら、確定後も中断のまま（背景で次のビジットを始めない）。
        const next = this.session?.status === 'paused' && confirmed.status === 'active' ? pause(confirmed) : confirmed;
        this.set({ session: next, records: [...this.state.records, record], busy: false, revealReady: false, feedback: null });
        if (confirmed.status === 'complete') void this.finish();
      },
    );
  }

  private finish(): Promise<boolean> {
    this.set({ busy: true });
    return this.persist(
      (rev) => this.store.finishSession(this.session!, rev),
      () => this.set({ busy: false, finished: true }),
    );
  }

  nextLeg(): void {
    const s = this.ready();
    if (s === null || s.status !== 'leg-break') return;
    this.set({ session: nextLeg(s) });
    void this.snapshot();
  }

  continueLongLeg(): void {
    const s = this.ready();
    if (s === null || s.status !== 'long-leg-check') return;
    this.set({ session: continueLongLeg(s) });
    void this.snapshot();
  }

  /** 中断（画面の非表示・離脱・ボタン）。保存失敗中でも止めることはできる。 */
  pause(): void {
    const s = this.session;
    if (s === null || (s.status !== 'active' && s.status !== 'long-leg-check')) return;
    this.set({ session: pause(s) });
    void this.snapshot();
  }

  resume(): void {
    const s = this.ready();
    if (s === null || s.status !== 'paused' || this.state.displayError !== null) return;
    this.set({ session: resume(s) });
    void this.snapshot();
  }

  /** 中止（GS・完走として数えない）。履歴へ中止として登録する。 */
  abort(): Promise<boolean> {
    const s = this.ready();
    if (s === null || this.isOver()) return Promise.resolve(false);
    this.set({ session: abort(s, this.now()) });
    return this.finish();
  }

  /** 失敗した保存をやり直す。 */
  retry(): Promise<boolean> {
    const failed = this.failed;
    if (failed === null || this.state.failure === null) return Promise.resolve(false);
    this.failed = null;
    this.set({ failure: null });
    return this.persist(failed.write, failed.onOk);
  }

  /** 保存せずに続ける（conflict では選べない。以後は保存しない）。 */
  continueUnsaved(): void {
    const failed = this.failed;
    if (failed === null || this.state.failure === null || this.state.failure === 'conflict') return;
    this.failed = null;
    this.set({ failure: null, unsaved: true, busy: false });
    failed.onOk();
  }

  /** 保存の失敗から抜ける（この試合を手放して設定へ戻る。保存先は書き換えない）。 */
  abandon(): void {
    this.failed = null;
    this.set({ ...INITIAL });
  }

  /** 結果・中止の画面から設定へ戻る。 */
  close(): void {
    if (!this.isOver()) return;
    this.dropStale(this.session!.sessionId);
    this.set({ ...INITIAL });
  }

  /** 保存なしで続けた試合は保存先に古い snapshot が残るので、手放すときに消しておく（失敗しても進行には影響させない）。 */
  private dropStale(sessionId: string): void {
    if (this.state.unsaved) void this.store.discardActive(sessionId, this.savedRevision).catch(() => undefined);
  }
}
