/**
 * CALLER 保存アダプタの IndexedDB 実装（標準 API のみ。新規依存なし）。契約は engine/caller/contract.ts。
 *
 * DB `oas-caller`（CALLER 専用。既存の TRAINING / SIMULATION の保存には触れない）:
 * - `sessions`（keyPath sessionId）: { sessionId, state: 'active' | 'finished', session, finishedAt?, summary? }。
 *   index `finishedAt`（終わった試合だけが持つ。履歴の並びと整理に使う）。
 * - `visits`（keyPath visitId）: 確定したビジットの明細。index `sessionId`。
 * - `meta`（keyPath key）: { key: 'active', sessionId } 進行中の試合（同時に 1 件）。
 *
 * 行の判定（保存先を操作する処理はすべてこの 3 つで判断する）:
 * - 識別できる: キーが有効な sessionId（isCallerSessionId）。そうでない行は別の id へ変換せず、開く・削除の対象にしない。
 * - 進行中として正常（liveRow）: 印・キー・行の中の sessionId が一致し、スキーマ版・モデル版がこのアプリのもので state が active。
 *   通常の保存・確定・終了・破棄はこれと revision が一致するときだけ書く。
 * - 履歴として正常（readableHistory）: 識別でき、state が finished、要約が正しく、restoreHistory（形と明細の件数）を通る。
 *   自動整理はこれだけを数え、これだけを消す。
 *
 * 原子性: 1 回の保存は 1 つの readwrite トランザクションで、検査（sessionId と revision）から書込みまでを中で行う。
 * 検査に通らなければ abort して何も残さない。成功はトランザクションの complete の後にだけ返し、
 * abort・error（容量・拒否・利用不可を含む）は失敗として返す。結果は complete / abort のどちらかで必ず決まり、
 * 不明なまま返すことはない（再試行は revision の比較つきなので、先の試行が成功していれば conflict か冪等の成功になる）。
 * 読込みは検証（restore.ts）を通し、読めない値は消さずに unreadable として返す。
 */
import {
  CALLER_HISTORY_LIMIT,
  CALLER_SESSION_SCHEMA_VERSION,
  type CallerHistoryEntry,
  type CallerSession,
  type CallerStore,
  type CallerVisitRecord,
  type DeleteResult,
  type HistoryDetailResult,
  type HistoryListResult,
  type LoadResult,
  type SaveFailure,
  type SaveResult,
} from '../engine/caller/contract';
import { CALLER_MODEL_ID } from '../engine/caller/match';
import { isCallerSessionId, restoreHistory, restoreSession } from '../engine/caller/restore';
import { isHistorySummary, summarizeForHistory } from '../engine/caller/result';
import { MAX_ORDER, sameFinish } from './callerFinish';

export const CALLER_DB_NAME = 'oas-caller';
const DB_VERSION = 1;
const SESSIONS = 'sessions';
const VISITS = 'visits';
const META = 'meta';
const ACTIVE = 'active';

interface SessionRow {
  /** キー（keyPath）。保存先の値なので、有効な sessionId とは限らない。 */
  readonly sessionId: unknown;
  readonly state: 'active' | 'finished';
  readonly session: unknown;
  readonly finishedAt?: number;
  readonly summary?: unknown;
}

/** 検査に通らなかった（相手を変えずに abort する）。 */
class Conflict extends Error {}

type Outcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: SaveFailure };

/** DOMException の名前から保存の失敗の種類へ。 */
export function failureOf(error: unknown): SaveFailure {
  if (error instanceof Conflict) return 'conflict';
  const name = typeof error === 'object' && error !== null && 'name' in error ? String((error as { name: unknown }).name) : '';
  if (name === 'QuotaExceededError') return 'quota';
  if (name === 'SecurityError' || name === 'NotAllowedError') return 'denied';
  if (['InvalidStateError', 'UnknownError', 'VersionError', 'NotFoundError', 'TransactionInactiveError', 'AbortError'].includes(name)) return 'unavailable';
  return 'error';
}

/** 要求 1 件の完了を待つ（トランザクションの中では、この待ちだけを挟む。ほかの待ちを挟むと自動で確定してしまう）。 */
function req<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** 進行中の印: 無い・壊れている（有効な sessionId でない）・有効な id。文字列の値と破損の印は型で区別する。 */
type Active = { readonly kind: 'none' } | { readonly kind: 'corrupt' } | { readonly kind: 'id'; readonly id: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** 進行中として正常な行か（キー sessionId で引いた行について、中身が同じ試合のこのアプリの進行中であること）。 */
function liveRow(row: SessionRow | undefined, sessionId: string): boolean {
  const session = row?.session;
  return (
    row?.state === 'active' &&
    isObj(session) &&
    session.sessionId === sessionId &&
    session.schemaVersion === CALLER_SESSION_SCHEMA_VERSION &&
    session.modelVersion === CALLER_MODEL_ID
  );
}

/** 履歴として正常な行か（自動整理で数えて消してよいもの）。visits はその試合の明細。 */
function readableHistory(row: SessionRow, visits: readonly unknown[]): boolean {
  return (
    orderKey(row) !== null &&
    isCallerSessionId(row.sessionId) &&
    row.state === 'finished' &&
    isHistorySummary(row.summary) &&
    restoreHistory(row.session, visits, row.sessionId).ok
  );
}

// 完了順の鍵は MAX_ORDER 以内だけを有効とする（超える値は壊れた行）。採番はこの範囲だけを見て、超えるときは読める履歴を詰め直す（makeRoom）
/** 完了順の鍵。数でない・範囲外の索引値の行は null（自動整理では数えず、一覧では読めない記録）。 */
const orderKey = (row: SessionRow): number | null =>
  typeof row.finishedAt === 'number' && Number.isFinite(row.finishedAt) && row.finishedAt <= MAX_ORDER ? row.finishedAt : null;
/** 完了順（古い順。鍵の無い行は先頭、同じなら主キー順。索引と同じ並び）。 */
const byOrder = (a: SessionRow & { readonly sessionId: string }, b: SessionRow & { readonly sessionId: string }) =>
  (orderKey(a) ?? -Infinity) - (orderKey(b) ?? -Infinity) || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0);

const revisionOf = (row: SessionRow | undefined): number | null => {
  const r = (row?.session as { revision?: unknown } | undefined)?.revision;
  return typeof r === 'number' && Number.isInteger(r) ? r : null;
};

export class IndexedDbCallerStore implements CallerStore {
  private db: Promise<IDBDatabase> | null = null;
  private readonly name: string;
  private readonly factory: () => IDBFactory | undefined;

  constructor(name: string = CALLER_DB_NAME, factory: () => IDBFactory | undefined = () => globalThis.indexedDB) {
    this.name = name;
    this.factory = factory;
  }

  /** 接続を開く（閉じられた・別のタブが版を上げたときは次の操作で開き直す）。 */
  private open(): Promise<IDBDatabase> {
    if (this.db !== null) return this.db;
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const factory = this.factory();
      if (factory === undefined) throw new DOMException('IndexedDB is not available', 'InvalidStateError');
      const request = factory.open(this.name, DB_VERSION);
      let settled = false;
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(SESSIONS)) db.createObjectStore(SESSIONS, { keyPath: 'sessionId' }).createIndex('finishedAt', 'finishedAt');
        if (!db.objectStoreNames.contains(VISITS)) db.createObjectStore(VISITS, { keyPath: 'visitId' }).createIndex('sessionId', 'sessionId');
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'key' });
      };
      request.onsuccess = () => {
        const db = request.result;
        if (settled) {
          db.close(); // 待ちきれずに失敗を返した後に開けた接続は使わない
          return;
        }
        settled = true;
        const forget = () => {
          if (this.db === opening) this.db = null;
        };
        db.onversionchange = () => {
          db.close();
          forget();
        };
        db.onclose = forget;
        resolve(db);
      };
      request.onerror = () => {
        settled = true;
        reject(request.error);
      };
      // 古い版の接続が残っていて開けない（別のタブ）。待ち続けて保存を止めないよう、利用不可として返す。
      request.onblocked = () => {
        settled = true;
        reject(new DOMException('blocked', 'InvalidStateError'));
      };
    });
    this.db = opening;
    opening.catch(() => {
      if (this.db === opening) this.db = null;
    });
    return opening;
  }

  /** 1 つのトランザクションで body を行い、complete を確かめてから結果を返す。 */
  private async run<T>(stores: string[], mode: IDBTransactionMode, body: (tx: IDBTransaction) => Promise<T>): Promise<Outcome<T>> {
    let tx: IDBTransaction;
    try {
      const db = await this.open();
      tx = mode === 'readwrite' ? db.transaction(stores, mode, { durability: 'strict' }) : db.transaction(stores, mode);
    } catch (error) {
      this.db = null;
      return { ok: false, reason: failureOf(error) };
    }
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new DOMException('aborted', 'AbortError'));
    });
    let value: T;
    try {
      value = await body(tx);
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // すでに abort 済み（要求の失敗による自動の abort）
      }
      await done.catch(() => {});
      return { ok: false, reason: failureOf(error) };
    }
    try {
      await done;
    } catch (error) {
      return { ok: false, reason: failureOf(error) };
    }
    return { ok: true, value };
  }

  /**
   * 進行中の印（meta）。印の sessionId が有効な sessionId でなければ壊れている（corrupt）:
   * どの行が進行中か安全に決められないので、書込み・履歴の削除と整理は止め、確認した削除では印だけを外す。
   */
  private async active(tx: IDBTransaction): Promise<Active> {
    const meta = (await req(tx.objectStore(META).get(ACTIVE))) as { sessionId?: unknown } | undefined;
    if (meta === undefined) return { kind: 'none' };
    return isCallerSessionId(meta.sessionId) ? { kind: 'id', id: meta.sessionId } : { kind: 'corrupt' };
  }

  /**
   * 通常の書込み・破棄の検査: 新規作成（-1）は進行中も同じ sessionId の記録も無いとき、
   * 更新は進行中の印・行が「進行中として正常」で revision が一致するとき。有効でない sessionId は受け付けない。
   */
  private async check(tx: IDBTransaction, sessionId: string, expected: number): Promise<void> {
    if (!isCallerSessionId(sessionId)) throw new Conflict();
    const active = await this.active(tx);
    const row = (await req(tx.objectStore(SESSIONS).get(sessionId))) as SessionRow | undefined;
    const ok =
      active.kind === 'none'
        ? expected === -1 && row === undefined
        : active.kind === 'id' && active.id === sessionId && liveRow(row, sessionId) && revisionOf(row) === expected;
    if (!ok) throw new Conflict();
  }

  private async putActive(tx: IDBTransaction, session: CallerSession, revision: number): Promise<void> {
    const row: SessionRow = { sessionId: session.sessionId, state: 'active', session: { ...session, revision } };
    await req(tx.objectStore(SESSIONS).put(row));
    await req(tx.objectStore(META).put({ key: ACTIVE, sessionId: session.sessionId }));
  }

  private async deleteSession(tx: IDBTransaction, sessionId: string): Promise<void> {
    const visits = tx.objectStore(VISITS);
    const keys = await req(visits.index('sessionId').getAllKeys(sessionId));
    for (const key of keys) await req(visits.delete(key));
    await req(tx.objectStore(SESSIONS).delete(sessionId));
  }

  /**
   * 終わった試合の行（完了順）。識別できない行・終わっていない行・進行中の行は含めない。
   * 索引に載らない（finishedAt が無い・キーにならない）終わった行も拾うため、索引ではなく本体を読む。
   */
  private async finishedRows(tx: IDBTransaction): Promise<(SessionRow & { readonly sessionId: string })[]> {
    const active = await this.active(tx);
    if (active.kind === 'corrupt') throw new Conflict();
    const rows = (await req(tx.objectStore(SESSIONS).getAll())) as SessionRow[];
    return rows
      .filter(
        (row): row is SessionRow & { readonly sessionId: string } =>
          isCallerSessionId(row.sessionId) && row.state === 'finished' && !(active.kind === 'id' && row.sessionId === active.id),
      )
      .sort(byOrder);
  }

  /**
   * 自動整理: 履歴として正常な行だけを完了順に数え、保持件数を超えた古いものから消す。読めない行は数えず、消さない。
   * 行が保持件数以下なら何も読まない。超えたときだけ明細を 1 回でまとめて読み、形と件数を確かめる（再生はしない）。
   */
  private async prune(tx: IDBTransaction, keep: string): Promise<void> {
    const rows = await this.finishedRows(tx);
    if (rows.length <= CALLER_HISTORY_LIMIT) return;
    const readable = await this.readableOf(tx, rows);
    // いま終えた試合は消さない（索引値が壊れた行と同じ値になっても、保存に成功した結果を同じトランザクションで消さない）
    const candidates = readable.filter((row) => row.sessionId !== keep);
    for (const row of candidates.slice(0, Math.max(0, readable.length - CALLER_HISTORY_LIMIT))) await this.deleteSession(tx, row.sessionId);
  }

  /** 行のうち履歴として正常なもの（並びはそのまま）。明細を 1 回でまとめて読み、形と件数を確かめる。 */
  private async readableOf<T extends SessionRow & { readonly sessionId: string }>(tx: IDBTransaction, rows: readonly T[]): Promise<T[]> {
    const visitsOf = new Map<string, unknown[]>();
    for (const v of (await req(tx.objectStore(VISITS).getAll())) as unknown[]) {
      const sid = isObj(v) ? v.sessionId : undefined;
      if (typeof sid !== 'string') continue;
      const list = visitsOf.get(sid);
      if (list) list.push(v);
      else visitsOf.set(sid, [v]);
    }
    return rows.filter((row) => readableHistory(row, visitsOf.get(row.sessionId) ?? []));
  }

  /**
   * 完了順の鍵が上限に達したとき（範囲内の最大値が上限ちょうどの行があるときだけ起きる）、今の終了（鍵 top）の前へ
   * 読める履歴だけを完了順のまま詰め直す。後ろから見て、top より小さく、後の行より小さい鍵になるよう下げる（足りている行は書かない）。
   * 読めない行・壊れた行は書き換えない（数えず、消さない）。表示の日時（要約の finishedAt）は変えない。
   */
  private async makeRoom(tx: IDBTransaction, top: number): Promise<void> {
    const readable = await this.readableOf(tx, await this.finishedRows(tx));
    let next = top;
    for (const row of readable.reverse()) {
      const key = Math.min(row.finishedAt as number, next - 1);
      if (key !== row.finishedAt) await req(tx.objectStore(SESSIONS).put({ ...row, finishedAt: key }));
      next = key;
    }
  }

  private static saved(outcome: Outcome<number>): SaveResult {
    return outcome.ok ? { ok: true, revision: outcome.value } : outcome;
  }

  private static deleted(outcome: Outcome<unknown>): DeleteResult {
    return outcome.ok ? { ok: true } : outcome;
  }

  async loadActive(): Promise<LoadResult> {
    const outcome = await this.run([SESSIONS, VISITS, META], 'readonly', async (tx): Promise<LoadResult> => {
      const active = await this.active(tx);
      if (active.kind === 'none') return { kind: 'none' };
      // 壊れた印は、有効な sessionId にならない '' と revision null で返す（確認した削除で印だけを外す）
      if (active.kind === 'corrupt') return { kind: 'unreadable', reason: 'corrupt', sessionId: '', revision: null };
      const sessionId = active.id;
      const row = (await req(tx.objectStore(SESSIONS).get(sessionId))) as SessionRow | undefined;
      const visits = await req(tx.objectStore(VISITS).index('sessionId').getAll(sessionId));
      const checked = row?.state === 'active' ? restoreSession(row.session, visits) : ({ ok: false, reason: 'corrupt' } as const);
      // 行のキー・進行中の印と、中の試合の sessionId が食い違う保存は再開しない（再開・破棄が別の id を指してしまう）
      const restored = checked.ok && checked.session.sessionId !== sessionId ? ({ ok: false, reason: 'corrupt' } as const) : checked;
      return restored.ok
        ? { kind: 'ok', session: restored.session, visits: restored.visits }
        : { kind: 'unreadable', reason: restored.reason, sessionId, revision: revisionOf(row) };
    });
    return outcome.ok ? outcome.value : { kind: 'error', reason: outcome.reason };
  }

  async saveSnapshot(session: CallerSession, expectedRevision: number): Promise<SaveResult> {
    return IndexedDbCallerStore.saved(
      await this.run([SESSIONS, META], 'readwrite', async (tx) => {
        await this.check(tx, session.sessionId, expectedRevision);
        await this.putActive(tx, session, expectedRevision + 1);
        return expectedRevision + 1;
      }),
    );
  }

  async commitVisit(session: CallerSession, record: CallerVisitRecord, expectedRevision: number): Promise<SaveResult> {
    return IndexedDbCallerStore.saved(
      await this.run([SESSIONS, VISITS, META], 'readwrite', async (tx) => {
        await this.check(tx, session.sessionId, expectedRevision);
        // add: 同じ visitId が既にあれば失敗（二重に確定しない）
        await req(tx.objectStore(VISITS).add(record)).catch((error: unknown) => {
          throw (error as { name?: string } | null)?.name === 'ConstraintError' ? new Conflict() : error;
        });
        await this.putActive(tx, session, expectedRevision + 1);
        return expectedRevision + 1;
      }),
    );
  }

  async finishSession(session: CallerSession, expectedRevision: number): Promise<SaveResult> {
    return IndexedDbCallerStore.saved(
      await this.run([SESSIONS, VISITS, META], 'readwrite', async (tx) => {
        const sessions = tx.objectStore(SESSIONS);
        const active = await this.active(tx);
        const existing = isCallerSessionId(session.sessionId) ? ((await req(sessions.get(session.sessionId))) as SessionRow | undefined) : undefined;
        // 登録済みなら、同じ終了（同じ revision から同じ内容で終えた）の再試行だけを成功として何もしない
        // （何も書かない。その後に始まった別の試合の進行中には触れない）。別のタブが終えた終了は conflict。
        if (existing?.state === 'finished' && !(active.kind === 'id' && active.id === session.sessionId)) {
          if (sameFinish(existing.session, session, expectedRevision)) return expectedRevision + 1;
          throw new Conflict();
        }
        await this.check(tx, session.sessionId, expectedRevision);
        const revision = expectedRevision + 1;
        const final: CallerSession = { ...session, revision };
        const visits = (await req(tx.objectStore(VISITS).index('sessionId').getAll(session.sessionId))) as CallerVisitRecord[];
        visits.sort((a, b) => a.sequence - b.sequence);
        // 索引の finishedAt は完了順の鍵: 端末の時計が戻っても、登録済みの履歴より後にする（表示の日時は要約の finishedAt のまま）
        const last = (await req(sessions.index('finishedAt').openCursor(IDBKeyRange.upperBound(MAX_ORDER), 'prev')))?.key;
        let finishedAt = typeof last === 'number' ? Math.max(final.updatedAt, last + 1) : final.updatedAt;
        // 上限を超える鍵は付けない（頭打ちにすると同じ鍵が続き、完了順が失われる）。読める履歴を今の終了の前へ詰め直す
        if (finishedAt > MAX_ORDER) {
          finishedAt = final.updatedAt;
          await this.makeRoom(tx, finishedAt);
        }
        const row: SessionRow = {
          sessionId: session.sessionId,
          state: 'finished',
          session: final,
          finishedAt,
          summary: summarizeForHistory(final, visits),
        };
        await req(sessions.put(row));
        await req(tx.objectStore(META).delete(ACTIVE));
        // 完了順（finishedAt、同じならキー）で、読める履歴の古いものから保持件数まで整理する
        await this.prune(tx, session.sessionId);
        return revision;
      }),
    );
  }

  async discardActive(sessionId: string, expectedRevision: number): Promise<SaveResult> {
    return IndexedDbCallerStore.saved(
      await this.run([SESSIONS, VISITS, META], 'readwrite', async (tx) => {
        await this.check(tx, sessionId, expectedRevision); // 印・行が進行中として正常で revision が一致するときだけ
        await this.deleteSession(tx, sessionId);
        await req(tx.objectStore(META).delete(ACTIVE));
        return expectedRevision + 1;
      }),
    );
  }

  async discardUnreadable(sessionId: string, revision: number | null): Promise<DeleteResult> {
    return IndexedDbCallerStore.deleted(
      await this.run([SESSIONS, VISITS, META], 'readwrite', async (tx) => {
        const active = await this.active(tx);
        // 印が壊れている: 読んだときと同じ（id '' と revision null）なら印だけを外す（どの行も消さない）
        if (active.kind === 'corrupt') {
          if (sessionId !== '' || revision !== null) throw new Conflict();
          await req(tx.objectStore(META).delete(ACTIVE));
          return;
        }
        if (active.kind !== 'id' || active.id !== sessionId) throw new Conflict();
        const row = (await req(tx.objectStore(SESSIONS).get(sessionId))) as SessionRow | undefined;
        if (revisionOf(row) !== revision) throw new Conflict();
        // 終わった行を指している印は、印だけを外す（その行は履歴として残す）
        if (row?.state !== 'finished') await this.deleteSession(tx, sessionId);
        await req(tx.objectStore(META).delete(ACTIVE));
      }),
    );
  }

  async listHistory(): Promise<HistoryListResult> {
    const outcome = await this.run([SESSIONS], 'readonly', async (tx) => {
      // 索引に載らない終わった行も出す（本体を読み、完了順に並べる。鍵の無い行は読めない記録として最後）
      const rows = ((await req(tx.objectStore(SESSIONS).getAll())) as SessionRow[]).filter((row) => row.state === 'finished');
      const key = (row: SessionRow) => (row.finishedAt === undefined ? -Infinity : (orderKey(row) ?? Infinity));
      return rows
        .sort((a, b) => key(a) - key(b) || this.factory()!.cmp(a.sessionId as IDBValidKey, b.sessionId as IDBValidKey))
        .reverse()
        // キーは変換しない（["B"] を "B" として扱うと、別の正常な記録を開いて消してしまう）
        .map((row): CallerHistoryEntry => ({
          sessionId: isCallerSessionId(row.sessionId) ? row.sessionId : null,
          summary: isHistorySummary(row.summary) && orderKey(row) !== null ? row.summary : null,
        }));
    });
    return outcome.ok ? { kind: 'ok', entries: outcome.value } : { kind: 'error', reason: outcome.reason };
  }

  async loadHistory(sessionId: string): Promise<HistoryDetailResult> {
    if (!isCallerSessionId(sessionId)) return { kind: 'none' };
    const outcome = await this.run([SESSIONS, VISITS], 'readonly', async (tx): Promise<HistoryDetailResult> => {
      const row = (await req(tx.objectStore(SESSIONS).get(sessionId))) as SessionRow | undefined;
      if (row?.state !== 'finished') return { kind: 'none' };
      const visits = await req(tx.objectStore(VISITS).index('sessionId').getAll(sessionId));
      const restored = restoreHistory(row.session, visits, sessionId);
      return restored.ok ? { kind: 'ok', session: restored.session, visits: restored.visits } : { kind: 'unreadable', reason: restored.reason };
    });
    return outcome.ok ? outcome.value : { kind: 'error', reason: outcome.reason };
  }

  async deleteHistory(sessionId: string): Promise<DeleteResult> {
    return IndexedDbCallerStore.deleted(
      await this.run([SESSIONS, VISITS, META], 'readwrite', async (tx) => {
        const active = await this.active(tx);
        if (!isCallerSessionId(sessionId) || active.kind === 'corrupt' || (active.kind === 'id' && active.id === sessionId)) throw new Conflict();
        const row = (await req(tx.objectStore(SESSIONS).get(sessionId))) as SessionRow | undefined;
        if (row?.state === 'finished') await this.deleteSession(tx, sessionId);
      }),
    );
  }

  async clearHistory(): Promise<DeleteResult> {
    return IndexedDbCallerStore.deleted(
      await this.run([SESSIONS, VISITS, META], 'readwrite', async (tx) => {
        // 識別できる終わった行（読めないものを含む）だけ。識別できない行と進行中には触れない
        for (const row of await this.finishedRows(tx)) await this.deleteSession(tx, row.sessionId);
      }),
    );
  }

  /** テスト・計測用: 接続を閉じる（次の操作で開き直す）。 */
  async close(): Promise<void> {
    const db = this.db;
    this.db = null;
    if (db !== null) (await db.catch(() => null))?.close();
  }
}
