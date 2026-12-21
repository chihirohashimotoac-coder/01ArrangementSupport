/**
 * CALLER 保存アダプタの IndexedDB 実装（標準 API のみ。新規依存なし）。契約は engine/caller/contract.ts。
 *
 * DB `oas-caller`（CALLER 専用。既存の TRAINING / SIMULATION の保存には触れない）:
 * - `sessions`（keyPath sessionId）: { sessionId, state: 'active' | 'finished', session, finishedAt?, summary? }。
 *   index `finishedAt`（終わった試合だけが持つ。履歴の並びと整理に使う）。
 * - `visits`（keyPath visitId）: 確定したビジットの明細。index `sessionId`。
 * - `meta`（keyPath key）: { key: 'active', sessionId } 進行中の試合（同時に 1 件）。
 *
 * 原子性: 1 回の保存は 1 つの readwrite トランザクションで、検査（sessionId と revision）から書込みまでを中で行う。
 * 検査に通らなければ abort して何も残さない。成功はトランザクションの complete の後にだけ返し、
 * abort・error（容量・拒否・利用不可を含む）は失敗として返す。結果は complete / abort のどちらかで必ず決まり、
 * 不明なまま返すことはない（再試行は revision の比較つきなので、先の試行が成功していれば conflict か冪等の成功になる）。
 * 読込みは検証（restore.ts）を通し、読めない値は消さずに unreadable として返す。
 */
import {
  CALLER_HISTORY_LIMIT,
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
import { restoreHistory, restoreSession } from '../engine/caller/restore';
import { isHistorySummary, summarizeForHistory } from '../engine/caller/result';

export const CALLER_DB_NAME = 'oas-caller';
const DB_VERSION = 1;
const SESSIONS = 'sessions';
const VISITS = 'visits';
const META = 'meta';
const ACTIVE = 'active';

interface SessionRow {
  readonly sessionId: string;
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
   * 進行中の印（meta）。無ければ null。sessionId が空でない文字列でない印は壊れている（'corrupt'）:
   * どの行が進行中か安全に決められないので、書込み・履歴の削除と整理は止め、確認した削除では印だけを外す。
   */
  private async activeId(tx: IDBTransaction): Promise<string | null | 'corrupt'> {
    const meta = (await req(tx.objectStore(META).get(ACTIVE))) as { sessionId?: unknown } | undefined;
    if (meta === undefined) return null;
    return typeof meta.sessionId === 'string' && meta.sessionId.length > 0 ? meta.sessionId : 'corrupt';
  }

  /** 書込みの検査: 新規作成（-1）は進行中も同じ sessionId の記録も無いとき、更新は進行中の sessionId と revision が一致するとき。 */
  private async check(tx: IDBTransaction, sessionId: string, expected: number): Promise<void> {
    const active = await this.activeId(tx);
    const row = (await req(tx.objectStore(SESSIONS).get(sessionId))) as SessionRow | undefined;
    const ok =
      active === null
        ? expected === -1 && row === undefined
        : active === sessionId && row?.state === 'active' && revisionOf(row) === expected;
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

  /** 履歴として消してよい試合の id（完了順）。索引に載っていても、終わっていない行・進行中の行は含めない。 */
  private async finishedIds(tx: IDBTransaction): Promise<string[]> {
    const active = await this.activeId(tx);
    if (active === 'corrupt') throw new Conflict();
    const rows = (await req(tx.objectStore(SESSIONS).index('finishedAt').getAll())) as SessionRow[];
    return rows.filter((row) => row.state === 'finished' && row.sessionId !== active).map((row) => row.sessionId);
  }

  private static saved(outcome: Outcome<number>): SaveResult {
    return outcome.ok ? { ok: true, revision: outcome.value } : outcome;
  }

  private static deleted(outcome: Outcome<unknown>): DeleteResult {
    return outcome.ok ? { ok: true } : outcome;
  }

  async loadActive(): Promise<LoadResult> {
    const outcome = await this.run([SESSIONS, VISITS, META], 'readonly', async (tx): Promise<LoadResult> => {
      const sessionId = await this.activeId(tx);
      if (sessionId === null) return { kind: 'none' };
      if (sessionId === 'corrupt') return { kind: 'unreadable', reason: 'corrupt', sessionId: '', revision: null };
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
        const active = await this.activeId(tx);
        const existing = (await req(sessions.get(session.sessionId))) as SessionRow | undefined;
        // 登録済みなら再試行は成功として何もしない（その後に始まった別の試合の進行中には触れない）。
        if (existing?.state === 'finished' && active !== session.sessionId) return expectedRevision + 1;
        await this.check(tx, session.sessionId, expectedRevision);
        const revision = expectedRevision + 1;
        const final: CallerSession = { ...session, revision };
        const visits = (await req(tx.objectStore(VISITS).index('sessionId').getAll(session.sessionId))) as CallerVisitRecord[];
        visits.sort((a, b) => a.sequence - b.sequence);
        const row: SessionRow = {
          sessionId: session.sessionId,
          state: 'finished',
          session: final,
          finishedAt: final.updatedAt,
          summary: summarizeForHistory(final, visits),
        };
        await req(sessions.put(row));
        await req(tx.objectStore(META).delete(ACTIVE));
        // 完了順（finishedAt、同じなら sessionId）で古いものから保持件数まで整理する
        const order = await this.finishedIds(tx);
        for (const sid of order.slice(0, Math.max(0, order.length - CALLER_HISTORY_LIMIT))) await this.deleteSession(tx, sid);
        return revision;
      }),
    );
  }

  async discardActive(sessionId: string, expectedRevision: number): Promise<SaveResult> {
    return IndexedDbCallerStore.saved(
      await this.run([SESSIONS, VISITS, META], 'readwrite', async (tx) => {
        if ((await this.activeId(tx)) !== sessionId) throw new Conflict();
        await this.check(tx, sessionId, expectedRevision);
        await this.deleteSession(tx, sessionId);
        await req(tx.objectStore(META).delete(ACTIVE));
        return expectedRevision + 1;
      }),
    );
  }

  async discardUnreadable(sessionId: string, revision: number | null): Promise<DeleteResult> {
    return IndexedDbCallerStore.deleted(
      await this.run([SESSIONS, VISITS, META], 'readwrite', async (tx) => {
        const active = await this.activeId(tx);
        // 印が壊れている: 読んだときと同じ（id '' と revision null）なら印だけを外す（どの行も消さない）
        if (active === 'corrupt') {
          if (sessionId !== '' || revision !== null) throw new Conflict();
          await req(tx.objectStore(META).delete(ACTIVE));
          return;
        }
        const row = (await req(tx.objectStore(SESSIONS).get(sessionId))) as SessionRow | undefined;
        if (active !== sessionId || revisionOf(row) !== revision) throw new Conflict();
        // 終わった行を指している印は、印だけを外す（その行は履歴として残す）
        if (row?.state !== 'finished') await this.deleteSession(tx, sessionId);
        await req(tx.objectStore(META).delete(ACTIVE));
      }),
    );
  }

  async listHistory(): Promise<HistoryListResult> {
    const outcome = await this.run([SESSIONS], 'readonly', async (tx) => {
      const rows = (await req(tx.objectStore(SESSIONS).index('finishedAt').getAll())) as SessionRow[];
      return rows
        .filter((row) => row.state === 'finished')
        .reverse()
        .map((row): CallerHistoryEntry => ({ sessionId: String(row.sessionId), summary: isHistorySummary(row.summary) ? row.summary : null }));
    });
    return outcome.ok ? { kind: 'ok', entries: outcome.value } : { kind: 'error', reason: outcome.reason };
  }

  async loadHistory(sessionId: string): Promise<HistoryDetailResult> {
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
        const active = await this.activeId(tx);
        if (active === 'corrupt' || active === sessionId) throw new Conflict();
        const row = (await req(tx.objectStore(SESSIONS).get(sessionId))) as SessionRow | undefined;
        if (row?.state === 'finished') await this.deleteSession(tx, sessionId);
      }),
    );
  }

  async clearHistory(): Promise<DeleteResult> {
    return IndexedDbCallerStore.deleted(
      await this.run([SESSIONS, VISITS, META], 'readwrite', async (tx) => {
        for (const sid of await this.finishedIds(tx)) await this.deleteSession(tx, sid);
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
