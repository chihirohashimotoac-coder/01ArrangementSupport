/**
 * CALLER の進行役（状態機械 session.ts と保存アダプタ CallerStore をつなぐ。React・時計の実装から独立）。
 *
 * - 保存は 1 本の列で順番に行う（revision の順序を崩さない）。失敗したら進行を止め、
 *   「再試行 / 保存せずに続ける / 中止」を選ばせる（conflict は続行させない）。
 * - 開示はそのビジットを含む snapshot の保存成功を確認してから（revealReady）。
 * - 確定（commitVisit）と終了（finishSession）は保存の成功を待ってから画面へ反映する。
 * - 回答・開示・確定は visitId と段階（開示は投の番号）を照合し、古いイベントや連打を無視する。
 *   同じ回答の連続送信（多重タップ）は 1 回として扱う。
 * - 確定の保存に成功したら、結果と更新済みスコアを hold として 0.6 秒見せてから次へ進む（release）。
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
  /** 確定したビジットの結果を見せている（その visitId。release まで次のビジットを始めない）。 */
  readonly hold: string | null;
  /** 失敗したのは破棄の保存（「保存せずに続ける」は選べず、再試行か「やめる」で元の状態に戻す）。 */
  readonly failedDiscard: boolean;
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
  hold: null,
  failedDiscard: false,
};

type Write = (expectedRevision: number) => Promise<SaveResult>;
/** 失敗した保存（cancel があるのは破棄。やめたときに元の状態へ戻す）。 */
interface Failed {
  readonly write: Write;
  readonly onOk: () => void;
  readonly cancel?: () => void;
}

export class CallerController {
  private state: ControllerState = INITIAL;
  private readonly listeners = new Set<() => void>();
  private savedRevision = -1;
  private chain: Promise<unknown> = Promise.resolve();
  /** 失敗した保存と、失敗中に積まれた保存（順番どおり。再試行ではこの順でやり直す）。 */
  private failed: Failed[] = [];
  private seq = 0;
  private checkpointAt = 0;
  /** 直前に受け付けた回答（visitId・段階・内容）。同じものの連続送信を無視する。 */
  private lastAttempt: string | null = null;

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
  private persist(write: Write, onOk: () => void = () => {}, cancel?: () => void): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      if (this.state.unsaved) {
        onOk();
        return true;
      }
      if (this.state.failure !== null) {
        // 失敗中に積まれた保存は捨てずに残す（再試行で順にやり直す。中止の終了保存などを取りこぼさない）。
        this.failed.push({ write, onOk, cancel });
        if (cancel !== undefined) this.set({ failedDiscard: true });
        return false;
      }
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
      this.failed = [{ write, onOk, cancel }];
      this.set({ failure: result.reason, busy: false, failedDiscard: cancel !== undefined });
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
    // 終了の保存の途中は始めない（古い試合の保存が新しい試合の revision を上書きしないように）。
    if (this.state.busy) return Promise.resolve(false);
    if (this.session !== null && !this.isOver()) throw new Error('進行中の試合があります');
    this.savedRevision = -1;
    this.failed = [];
    this.checkpointAt = 0;
    this.set({ ...INITIAL, session: createSession(settings, seed, sessionId, this.now()), busy: true });
    return this.snapshot(() => this.set({ busy: false }));
  }

  /** 進行中の試合を破棄する（確認は画面側で取る。保存の途中は受け付けない）。 */
  discard(): Promise<boolean> {
    const s = this.session;
    if (s === null) return Promise.resolve(true);
    if (this.state.busy || this.state.failure !== null) return Promise.resolve(false);
    if (this.state.unsaved || this.isOver()) {
      this.dropStale(s.sessionId);
      this.set({ ...INITIAL });
      return Promise.resolve(true);
    }
    this.set({ busy: true });
    return this.persist(
      (rev) => this.store.discardActive(s.sessionId, rev),
      () => this.set({ ...INITIAL }),
      () => {}, // やめたら中断中の試合のまま（保存先も revision もそのまま）
    );
  }

  isOver(): boolean {
    const status = this.session?.status;
    return status === 'complete' || status === 'aborted';
  }

  /** 次のビジットの全投と表示位置を確定し、保存できたら開示を許す。 */
  next(): void {
    const s = this.ready();
    if (
      s === null ||
      s.status !== 'active' ||
      s.pending !== null ||
      s.match.status !== 'in-leg' ||
      this.state.displayError !== null ||
      this.state.hold !== null
    ) {
      return;
    }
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

  /** index 投目（0 始まり）を開示する。同じ投の開示イベントが重なっても 1 投しか進めない。 */
  reveal(visitId: string, index: number): void {
    const s = this.ready();
    const p = s?.pending;
    if (
      s === null ||
      s.status !== 'active' ||
      !this.state.revealReady ||
      p == null ||
      p.visitId !== visitId ||
      p.stage !== 'revealing' ||
      p.revealed !== index
    ) {
      return;
    }
    this.set({ session: revealNext(s) });
    void this.snapshot();
  }

  submit(visitId: string, stage: 'score' | 'remaining', input: CallerInput): void {
    const s = this.ready();
    const p = s?.pending;
    if (s === null || s.status !== 'active' || p == null || p.visitId !== visitId || p.stage !== stage) return;
    const attempt = `${visitId}|${stage}|${input.kind === 'text' ? `text:${input.text.trim()}` : input.kind}`;
    if (attempt === this.lastAttempt) return;
    this.lastAttempt = attempt;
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

  /** 回答時間を進める（1 秒ごと、および超過が確定した瞬間にチェックポイントを保存）。 */
  tick(deltaMs: number): void {
    const s = this.ready();
    if (s === null) return;
    const advanced = addAnswerTime(s, deltaMs);
    if (advanced === s) return;
    this.set({ session: advanced });
    const elapsed = advanced.pending!.elapsedMs;
    if (elapsed - this.checkpointAt >= CHECKPOINT_MS || advanced.pending!.overLimit !== s.pending!.overLimit) {
      this.checkpointAt = elapsed;
      void this.snapshot();
    }
  }

  /** 正解の後、明細の追加と snapshot の更新を保存してからスコアボードを進め、結果を hold で見せる。 */
  confirm(visitId: string): Promise<boolean> {
    const s = this.ready();
    const p = s?.pending;
    if (s === null || s.status !== 'active' || p == null || p.visitId !== visitId || p.stage !== 'confirming') {
      return Promise.resolve(false);
    }
    const { session: confirmed, record } = confirmVisit(s, this.now());
    // 確定までに中断された（保存の失敗中・再試行の前を含む）なら、確定後も中断のまま書いて見せる（背景で次へ進めない）。
    const pausable = confirmed.status === 'active' || confirmed.status === 'long-leg-check';
    const settled = () => (this.session?.status === 'paused' && pausable ? pause(confirmed) : confirmed);
    this.set({ busy: true });
    return this.persist(
      (rev) => this.store.commitVisit(settled(), record, rev),
      () => {
        const next = settled();
        this.set({
          session: next,
          records: [...this.state.records, record],
          busy: false,
          revealReady: false,
          feedback: null,
          hold: record.visitId,
        });
        if (confirmed.status === 'complete') void this.finish();
      },
    );
  }

  /** 確定結果の表示（0.6 秒）を終えて次へ進めるようにする。 */
  release(visitId: string): void {
    if (this.state.hold === visitId) this.set({ hold: null });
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
    // 着弾を表示できずに止めた試合も、中止を受け付けたら結果へ進める。
    this.set({ session: abort(s, this.now()), displayError: null });
    return this.finish();
  }

  /** 失敗した保存（と失敗中に積まれた保存）を順にやり直す。 */
  retry(): Promise<boolean> {
    const queue = this.failed;
    if (queue.length === 0 || this.state.failure === null) return Promise.resolve(false);
    this.failed = [];
    // やり直しが全部終わるまで進行を止める（確定をもう一度積んで同じビジットを二重に確定しないように）。
    this.set({ failure: null, busy: true, failedDiscard: false });
    let last: Promise<boolean> = Promise.resolve(true);
    queue.forEach((f, i) => {
      const onOk =
        i === queue.length - 1
          ? () => {
              this.set({ busy: false });
              f.onOk();
            }
          : f.onOk;
      last = this.persist(f.write, onOk, f.cancel);
    });
    return last;
  }

  /** 保存せずに続ける（conflict と破棄の失敗では選べない。以後は保存しない）。 */
  continueUnsaved(): void {
    const queue = this.failed;
    if (queue.length === 0 || this.state.failure === null || this.state.failure === 'conflict' || this.state.failedDiscard) return;
    this.failed = [];
    this.set({ failure: null, unsaved: true, busy: false });
    for (const f of queue) f.onOk();
  }

  /** 破棄の保存の失敗から「やめる」（破棄しない。破棄を試みる前の状態に戻す。ほかの保存の失敗は残す）。 */
  cancel(): void {
    if (!this.state.failedDiscard || this.state.failure === null) return;
    const discards = this.failed.filter((f) => f.cancel !== undefined);
    this.failed = this.failed.filter((f) => f.cancel === undefined);
    if (this.failed.length === 0) this.set({ failure: null, busy: false, failedDiscard: false });
    else this.set({ failedDiscard: false });
    for (const f of discards) f.cancel!();
  }

  /**
   * 保存の失敗から抜ける（この試合を手放して設定へ戻る）。
   * 自分が保存した進行中の試合（revision が自分の最後の保存と一致）は破棄してから戻る（残すと次の開始が conflict になる）。
   * 破棄に失敗したら失敗の表示に戻す。conflict（他のタブが更新した）では保存先に触れない。
   */
  abandon(): Promise<boolean> {
    const s = this.session;
    const owned = s !== null && this.state.failure !== 'conflict' && this.savedRevision >= 0;
    const previous = { failed: this.failed, failure: this.state.failure };
    this.failed = [];
    if (!owned) {
      this.set({ ...INITIAL });
      return Promise.resolve(true);
    }
    this.set({ failure: null, busy: true });
    return this.persist(
      (rev) => this.store.discardActive(s.sessionId, rev),
      () => this.set({ ...INITIAL }),
      () => {
        // やめたら元の保存の失敗（再試行・保存せずに続ける・中止）に戻す。
        this.failed = previous.failed;
        this.set({ failure: previous.failure });
      },
    );
  }

  /** 結果・中止の画面から設定へ戻る（終了の保存の途中は戻れない）。 */
  close(): boolean {
    if (!this.isOver() || this.state.busy) return false;
    this.dropStale(this.session!.sessionId);
    this.set({ ...INITIAL });
    return true;
  }

  /** 保存なしで続けた試合は保存先に古い snapshot が残るので、手放すときに消しておく（失敗しても進行には影響させない）。 */
  private dropStale(sessionId: string): void {
    if (this.state.unsaved) void this.store.discardActive(sessionId, this.savedRevision).catch(() => undefined);
  }
}
