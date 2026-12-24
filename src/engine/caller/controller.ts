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
 *
 * 保存のライフサイクル（Phase 2 の例外措置で一本化。Phase 3 の IndexedDB 実装も同じ前提で呼ばれる）:
 * - 書込みは積んだ時点の試合（epoch）に束縛する。試合を手放した（破棄・中止・新しい試合の開始）後は、
 *   その試合の保存を書かず、結果も新しい試合へ反映しない。
 * - 試合を手放すときに保存先へ残る進行中（保存せずに続けた試合の古い snapshot を含む）は、破棄の成功を
 *   確かめてから手放す。破棄の失敗は成功と扱わず、元の試合と保存情報を残して「再試行 / やめる」を選ばせる。
 * - 再試行は、やり直す列が全部終わるまで busy を保つ（途中の保存の完了では解かない）。途中で失敗したら
 *   まだ書いていない保存を残して失敗の表示に戻る。
 */
import {
  CALLER_DRAFT_MAX,
  type CallerSession,
  type CallerSettings,
  type CallerStore,
  type CallerVisitRecord,
  type SaveFailure,
  type SaveResult,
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

/**
 * 終わった練習の結果の保存の状態（画面・更新の確認で区別する）。
 * none: 練習中（終わっていない）/ saving: 終了の保存中 / failed: 終了の保存に失敗（未解決）/
 * unsaved: 保存せずに終えた（履歴に無く、保存先には最後に保存できた時点が残る）/ saved: 履歴へ保存した。
 */
export type ResultSaveState = 'none' | 'saving' | 'failed' | 'unsaved' | 'saved';

export function resultSaveState(state: ControllerView): ResultSaveState {
  const status = state.session?.status;
  if (status !== 'complete' && status !== 'aborted') return 'none';
  if (state.failure !== null) return 'failed';
  if (state.unsaved) return 'unsaved';
  return state.finished ? 'saved' : 'saving';
}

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
  /** 保存の完了を待つ操作（開始・確定・終了・破棄・明示的な再開）の途中。 */
  readonly busy: boolean;
  /** 保存先への書込みが 1 件以上終わっていない（中断・誤答・チェックポイントを含む。更新の確認で未確認として伝える）。 */
  readonly saving: boolean;
  /** 直前の回答が誤答・入力エラーだった（seq は同じ文言の再通知を区別する通し番号）。 */
  readonly feedback: { readonly kind: 'wrong' | 'input-error'; readonly seq: number } | null;
  /** 終了（完了・中止）の処理が済んだ（結果を手放せる）。保存せずに終えた場合も立つ。履歴へ保存できたかは resultSaveState で見る。 */
  readonly finished: boolean;
  /** 着弾の表示位置を安全に割り当てられなかった（描画を止めて中断する。正本は引き直さない）。 */
  readonly displayError: string | null;
  /** 確定したビジットの結果を見せている（その visitId。release まで次のビジットを始めない）。 */
  readonly hold: string | null;
  /** 失敗したのは破棄の保存（「保存せずに続ける」は選べず、再試行か「やめる」で元の状態に戻す）。 */
  readonly failedDiscard: boolean;
}

/** 練習の画面が使う状態。書込みの有無（saving）だけの変化では参照が変わらず、描き直さない。 */
export type ControllerView = Omit<ControllerState, 'saving'>;

const INITIAL: ControllerState = {
  session: null,
  records: [],
  failure: null,
  unsaved: false,
  revealReady: false,
  busy: false,
  saving: false,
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
  private view: ControllerView = INITIAL;
  private readonly listeners = new Set<() => void>();
  private savedRevision = -1;
  private chain: Promise<unknown> = Promise.resolve();
  /** 失敗した保存と、失敗中に積まれた保存（順番どおり。再試行ではこの順でやり直す）。 */
  private failed: Failed[] = [];
  private seq = 0;
  /** 最後に回答時間を保存要求したときの elapsedMs（次のチェックポイントの期限はここから CHECKPOINT_MS）。 */
  private checkpointAt = 0;
  /** 今の試合の世代。試合を手放す・始めるたびに進め、古い世代の保存は書かない。 */
  private epoch = 0;
  /** 再試行の列をやり直している（全部終わるまで busy を解かない）。 */
  private retrying = false;
  /** 終了の保存が終わるまで busy を保つ（再試行の列の末尾が先に終わっても解かない）。 */
  private finishing = false;
  /** 終わっていない書込みの数（saving の元）。 */
  private writes = 0;
  /** 最後に積んだ終了の保存（再試行の列から起きた終了の保存を、再試行の結果に含めるため）。 */
  private finishWrite: Promise<boolean> = Promise.resolve(true);
  /** 再試行の通し番号。列の末尾で busy を解くのは、その再試行の番号が今も最新のときだけ。 */
  private retryRound = 0;
  /** 書き始める前の入力の保存がある世代（その保存は実行時点の最新を書くので、続く打鍵の保存を重ねて積まない）。 */
  private draftQueued: number | null = null;
  /** 直前に受け付けた回答（visitId・段階・内容）。同じものの連続送信を無視する。 */
  private lastAttempt: string | null = null;

  /** 保存先（再開の読込み・履歴の画面も同じものを使う）。 */
  readonly store: CallerStore;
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

  getView = (): ControllerView => this.view;

  private set(patch: Partial<ControllerState>): void {
    // 再試行の列の途中の保存の完了（開始・確定の onOk）では busy を解かない。
    this.state = { ...this.state, ...patch, ...(this.retrying || this.finishing ? { busy: true } : {}) };
    this.view = this.state;
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  private get session(): CallerSession | null {
    return this.state.session;
  }

  /** 保存を列に積む（積んだ時点の試合に束縛）。成功（または保存なしで続行中）なら onOk を呼ぶ。 */
  private persist(write: Write, onOk: () => void = () => {}, cancel?: () => void): Promise<boolean> {
    const epoch = this.epoch;
    const run = async (): Promise<boolean> => {
      // 手放した試合の保存は書かず、結果も今の試合へ反映しない。
      if (epoch !== this.epoch) return false;
      // 保存せずに続けている間は書かない。破棄（cancel あり）だけは保存先に残る古い snapshot を消すので書く。
      if (this.state.unsaved && cancel === undefined) {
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
      if (epoch !== this.epoch) return false;
      if (result.ok) {
        this.savedRevision = result.revision;
        onOk();
        return true;
      }
      // 再試行の途中の失敗でも、後ろに積まれた保存は失敗中として列に残る（run が failed へ積む）。
      this.retrying = false;
      this.finishing = false;
      this.failed = [{ write, onOk, cancel }];
      this.set({ failure: result.reason, busy: false, failedDiscard: cancel !== undefined });
      return false;
    };
    this.track(1);
    const promise = this.chain.then(run).finally(() => this.track(-1));
    this.chain = promise;
    return promise;
  }

  private track(delta: number): void {
    this.writes += delta;
    if ((this.writes > 0) === this.state.saving) return;
    // 画面の状態（view）は替えない（1 打鍵・1 チェックポイントごとの余分な描き直しを避ける）
    this.state = { ...this.state, saving: this.writes > 0 };
    this.notify();
  }

  /** 今の状態を snapshot として保存する（書く内容は実行時点の最新。回答時間のチェックポイントも兼ねる）。 */
  private snapshot(onOk?: () => void): Promise<boolean> {
    this.checkpointAt = this.session?.pending?.elapsedMs ?? 0;
    // 保存した時刻を残す（再開の画面で「最終保存」として見せる）
    return this.persist((rev) => this.store.saveSnapshot({ ...this.session!, updatedAt: this.now() }, rev), onOk);
  }

  private ready(): CallerSession | null {
    const s = this.session;
    return s !== null && this.state.failure === null && !this.state.busy ? s : null;
  }

  /** 試合を手放して初期状態に戻る（世代を進め、この試合の積み残しの保存を無効にする）。 */
  private reset(): void {
    this.epoch += 1;
    this.failed = [];
    this.retrying = false;
    this.finishing = false;
    this.set({ ...INITIAL, saving: this.writes > 0 });
  }

  /**
   * 保存先から読んだ試合（loadActive の ok。検証済み）を再開する。保存は書かず、最後に保存に成功した時点
   * （session.revision）から続ける。回答中・開示中・長い Leg の確認中だった試合は中断の状態で持ち、明示的な再開を待つ。
   * 終わったのに終了の保存が済んでいなかった試合は、ここで終了を保存する。
   */
  restore(session: CallerSession, visits: readonly CallerVisitRecord[]): boolean {
    if (this.session !== null || this.state.busy || this.state.failure !== null) return false;
    this.epoch += 1;
    this.savedRevision = session.revision;
    this.lastAttempt = null;
    this.checkpointAt = session.pending?.elapsedMs ?? 0;
    const pausable = session.status === 'active' || session.status === 'long-leg-check';
    this.set({ ...INITIAL, session: pausable ? pause(session) : session, records: [...visits], revealReady: session.pending !== null });
    if (this.isOver()) void this.finish();
    return true;
  }

  /** 最後に保存に成功した revision（一度も保存できていなければ -1）。 */
  lastSavedRevision(): number {
    return this.savedRevision;
  }

  /** 新しい試合を始める（進行中・結果表示中の試合があれば先に discard / close すること）。 */
  start(settings: CallerSettings, seed: number, sessionId: string): Promise<boolean> {
    // 保存の途中と、保存の失敗（破棄の失敗を含む）が未解決の間は始めない。
    if (this.state.busy || this.state.failure !== null) return Promise.resolve(false);
    if (this.session !== null && !this.isOver()) throw new Error('進行中の試合があります');
    this.epoch += 1;
    this.savedRevision = -1;
    this.set({ ...INITIAL, session: createSession(settings, seed, sessionId, this.now()), busy: true });
    return this.snapshot(() => this.set({ busy: false }));
  }

  /**
   * 試合を手放す（進行中の破棄。確認は画面側で取る。保存の途中・失敗の未解決の間は受け付けない）。
   * 保存先に残る進行中（保存せずに続けた試合の古い snapshot を含む）は、破棄の成功を確かめてから手放す。
   */
  discard(): Promise<boolean> {
    const s = this.session;
    if (s === null) return Promise.resolve(true);
    if (this.state.busy || this.state.failure !== null) return Promise.resolve(false);
    // 終わった試合の終了の保存がまだ（再試行の列の後ろに積まれた等）なら手放さない（結果を捨てないように）。
    if (this.isOver() && !this.state.unsaved && !this.state.finished) return Promise.resolve(false);
    // 終了の保存が済んだ試合と、一度も保存できていない試合は、保存先に何も残っていない。
    if ((this.isOver() && !this.state.unsaved) || this.savedRevision < 0) {
      this.reset();
      return Promise.resolve(true);
    }
    this.set({ busy: true });
    return this.persist(
      (rev) => this.store.discardActive(s.sessionId, rev),
      () => this.reset(),
      () => {}, // やめたら元の試合のまま（保存先も revision もそのまま）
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

  /**
   * 回答する。basis は画面がその操作を表示した時点の回答の数（誤答 + 入力エラー）。専用ボタン（BUST・GAME SHOT）は
   * 同じ表示からの同じ答えだけを二重の処理として除き、誤答を見た後（表示し直した後）に押し直した答えは別の試行として数える。
   * 数字の入力は、編集していない同じ送信を除く（setDraft で解く）。basis を渡さない呼び出しは、同じ種類の連続を除く（従来どおり）。
   */
  submit(visitId: string, stage: 'score', input: CallerInput, basis?: number): void {
    const s = this.ready();
    const p = s?.pending;
    if (s === null || s.status !== 'active' || p == null || p.visitId !== visitId || p.stage !== stage) return;
    const button = basis === undefined ? input.kind : `${input.kind}@${basis}`; // basis が無ければ従来どおり同じ種類の連続を除く
    const attempt = `${visitId}|${stage}|${input.kind === 'text' ? `text:${input.text.trim()}` : button}`;
    if (attempt === this.lastAttempt) return;
    this.lastAttempt = attempt;
    const value = input.kind === 'text' ? parseNumberAnswer(input.text) : input;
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
      void this.snapshot();
    }
  }

  /**
   * 次のチェックポイントの期限までの回答時間（ms）。回答時間が進まないときは null。
   * 画面の時計はこの時間で次の tick を予約し、更新間隔の端数で期限を過ぎないようにする。
   */
  checkpointDueIn(): number | null {
    const s = this.ready();
    if (s === null || s.status !== 'active' || s.pending === null) return null;
    return Math.max(0, CHECKPOINT_MS - (s.pending.elapsedMs - this.checkpointAt));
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
    // 書いた時刻（列で待たされたら、積んだ時刻より後）。成功後の試合にも同じ時刻を持たせ、終了の finishedAt を古くしない
    let writtenAt = confirmed.updatedAt;
    const settled = () => {
      const s = this.session?.status === 'paused' && pausable ? pause(confirmed) : confirmed;
      return { ...s, updatedAt: writtenAt };
    };
    this.set({ busy: true });
    return this.persist(
      (rev) => {
        writtenAt = this.now();
        return this.store.commitVisit(settled(), record, rev);
      },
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
    this.finishing = true;
    this.set({ busy: true });
    return (this.finishWrite = this.persist(
      (rev) => this.store.finishSession(this.session!, rev),
      () => {
        this.finishing = false;
        this.set({ busy: false, finished: true });
      },
    ));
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
    // 再開の保存（保存先の sessionId・revision の照合）が通るまで、回答・開示・時計を止める（別のタブが先に進めていたら競合で止まる）
    this.set({ session: resume(s), busy: true });
    void this.snapshot(() => this.set({ busy: false }));
  }

  /** 回答欄の未送信の入力（今のビジット・段階のときだけ）。その場で保存を積む（書込みが終わるまで saving。書き始める前の入力の保存があれば、それが最新を書く）。 */
  setDraft(visitId: string, stage: 'score', text: string): void {
    const s = this.session;
    const p = s?.pending;
    if (s == null || p == null || p.visitId !== visitId || p.stage !== stage || text.length > CALLER_DRAFT_MAX) return;
    if (p.draft?.stage === stage && p.draft.text === text) return;
    // 入力を直したら、次の確定は同じ値でも別の試行（多重送信の除外は、編集していない同じ送信だけ）
    this.lastAttempt = null;
    this.set({ session: { ...s, pending: { ...p, draft: { stage, text } } } });
    if (this.draftQueued === this.epoch) return;
    this.draftQueued = this.epoch;
    this.checkpointAt = p.elapsedMs;
    void this.persist((rev) => {
      this.draftQueued = null;
      const s = this.session!;
      this.checkpointAt = s.pending?.elapsedMs ?? 0; // 書く時点の回答時間まで保存される
      return this.store.saveSnapshot({ ...s, updatedAt: this.now() }, rev);
    });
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
    // 途中の保存の完了（開始・確定の onOk の busy: false）では解かない（set が retrying の間は busy を保つ）。
    // 末尾の完了処理は、途中の失敗で次の再試行へ持ち越されても、その再試行の列の途中では busy を解かない（通し番号で照合）。
    const round = ++this.retryRound;
    const epoch = this.epoch;
    this.retrying = true;
    this.set({ failure: null, busy: true, failedDiscard: false });
    const results: Promise<boolean>[] = [];
    queue.forEach((f, i) => {
      const onOk =
        i === queue.length - 1
          ? () => {
              if (round === this.retryRound) {
                this.retrying = false;
                this.set({ busy: false });
              }
              f.onOk();
            }
          : f.onOk;
      results.push(this.persist(f.write, onOk, f.cancel));
    });
    return Promise.all(results).then(async (oks) => {
      // 列の書込みがすべて通った: 列の途中の確定から終了の保存が積まれていたら、それが終わるまでを再試行とする
      if (oks.every(Boolean)) return !this.finishing || (await this.finishWrite);
      // 通らなかった書込みがある: 列の途中の破棄が成功して試合を手放し（世代が進み）、その後ろが無効になっただけなら成功。
      // 実際の失敗（failure が立つ）は失敗のまま返す
      return this.epoch !== epoch && this.state.failure === null && this.failed.length === 0;
    });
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
      this.reset();
      return Promise.resolve(true);
    }
    this.set({ failure: null, busy: true });
    return this.persist(
      (rev) => this.store.discardActive(s.sessionId, rev),
      () => this.reset(),
      () => {
        // やめたら元の保存の失敗（再試行・保存せずに続ける・中止）に戻す。破棄を待つ間に積まれた保存も後ろに残す。
        this.failed = [...previous.failed, ...this.failed];
        this.set({ failure: previous.failure });
      },
    );
  }

  /** 結果・中止の画面から設定へ戻る・新しく始める前に試合を手放す（終了の保存の途中・失敗の未解決の間は戻れない）。 */
  close(): Promise<boolean> {
    return this.isOver() ? this.discard() : Promise.resolve(false);
  }
}
