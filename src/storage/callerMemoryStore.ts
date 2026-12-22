/**
 * CALLER 保存アダプタのメモリ実装（テスト用。製品は callerIndexedDbStore.ts）。
 * 契約（contract.ts）どおり、sessionId と expectedRevision の検査と「全部か無しか」の書込みを守り、
 * 読込みは IndexedDB 実装と同じ検証（restore.ts）を通す。
 * fail を設定すると、次の書込みをその理由で失敗させる（何も書かない。テストの障害注入用）。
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
import { isHistorySummary, summarizeForHistory, type CallerHistorySummary } from '../engine/caller/result';
import { MAX_ORDER, sameFinish } from './callerFinish';

interface Finished {
  readonly session: CallerSession;
  readonly summary: CallerHistorySummary;
  /** 完了順（端末の時計が戻っても前の履歴より後になる。整理と一覧の並びに使う。無ければ summary.finishedAt）。 */
  readonly order?: number;
}

const orderOf = (f: Finished): number => f.order ?? f.summary.finishedAt;

export class MemoryCallerStore implements CallerStore {
  active: CallerSession | null = null;
  visits = new Map<string, CallerVisitRecord>();
  history = new Map<string, Finished>();
  fail: SaveFailure | null = null;
  writes = 0;

  private takeFailure(): { ok: false; reason: SaveFailure } | null {
    if (this.fail === null) return null;
    const reason = this.fail;
    this.fail = null;
    return { ok: false, reason };
  }

  /**
   * 新規作成（-1）は進行中が無いときだけ、更新は進行中が「進行中として正常」（同じ sessionId・このアプリのスキーマ版とモデル版）で
   * revision が一致するときだけ通す。有効でない sessionId は受け付けない（IndexedDB 実装と同じ判定）。
   */
  private check(sessionId: string, expected: number): SaveResult | null {
    const failure = this.takeFailure();
    if (failure) return failure;
    const a = this.active;
    const matches =
      isCallerSessionId(sessionId) &&
      (a === null
        ? expected === -1 && !this.history.has(sessionId)
        : a.sessionId === sessionId &&
          a.schemaVersion === CALLER_SESSION_SCHEMA_VERSION &&
          a.modelVersion === CALLER_MODEL_ID &&
          a.revision === expected);
    return matches ? null : { ok: false, reason: 'conflict' };
  }

  private visitsOf(sessionId: string): CallerVisitRecord[] {
    return [...this.visits.values()].filter((v) => v.sessionId === sessionId);
  }

  private dropVisits(sessionId: string): void {
    for (const [k, v] of this.visits) if (v.sessionId === sessionId) this.visits.delete(k);
  }

  async loadActive(): Promise<LoadResult> {
    if (this.active === null) return { kind: 'none' };
    const restored = restoreSession(this.active, this.visitsOf(this.active.sessionId));
    return restored.ok
      ? { kind: 'ok', session: restored.session, visits: restored.visits }
      : { kind: 'unreadable', reason: restored.reason, sessionId: this.active.sessionId, revision: this.active.revision };
  }

  async saveSnapshot(session: CallerSession, expectedRevision: number): Promise<SaveResult> {
    const bad = this.check(session.sessionId, expectedRevision);
    if (bad) return bad;
    const revision = expectedRevision + 1;
    this.active = structuredClone({ ...session, revision });
    this.writes += 1;
    return { ok: true, revision };
  }

  async commitVisit(session: CallerSession, record: CallerVisitRecord, expectedRevision: number): Promise<SaveResult> {
    const bad = this.check(session.sessionId, expectedRevision);
    if (bad) return bad;
    if (this.visits.has(record.visitId)) return { ok: false, reason: 'conflict' };
    const revision = expectedRevision + 1;
    this.visits.set(record.visitId, structuredClone(record));
    this.active = structuredClone({ ...session, revision });
    this.writes += 1;
    return { ok: true, revision };
  }

  async finishSession(session: CallerSession, expectedRevision: number): Promise<SaveResult> {
    // 登録済みなら、同じ終了（同じ revision から同じ内容で終えた）の再試行だけを成功として何もしない
    // （その後に始まった別の試合の進行中には触れない）。別のタブが終えた終了は conflict。
    const done = this.history.get(session.sessionId);
    if (done !== undefined && this.active?.sessionId !== session.sessionId) {
      return sameFinish(done.session, session, expectedRevision) ? { ok: true, revision: expectedRevision + 1 } : { ok: false, reason: 'conflict' };
    }
    const bad = this.check(session.sessionId, expectedRevision);
    if (bad) return bad;
    const revision = expectedRevision + 1;
    const finished = structuredClone({ ...session, revision });
    const last = Math.max(-Infinity, ...[...this.history.values()].map(orderOf).filter((o) => o <= MAX_ORDER));
    let order = Math.max(finished.updatedAt, last + 1);
    // 上限を超える鍵は付けない（IndexedDB 実装の makeRoom と同じ）: 読める履歴だけを完了順のまま今の終了の前へ詰め直す
    if (order > MAX_ORDER) {
      order = finished.updatedAt;
      let next = order;
      for (const [sid, f] of this.readable().reverse()) {
        next = Math.min(orderOf(f), next - 1);
        this.history.set(sid, { ...f, order: next });
      }
    }
    this.history.set(session.sessionId, {
      session: finished,
      summary: summarizeForHistory(finished, this.visitsOf(session.sessionId)),
      order,
    });
    this.active = null;
    // 完了順（order、同じなら sessionId）で、履歴として読める記録の古いものから保持件数まで整理する（読めない記録は数えず消さない）
    const readable = this.readable();
    // いま終えた試合は消さない
    for (const [sid] of readable.filter(([sid]) => sid !== session.sessionId).slice(0, Math.max(0, readable.length - CALLER_HISTORY_LIMIT))) {
      this.history.delete(sid);
      this.dropVisits(sid);
    }
    this.writes += 1;
    return { ok: true, revision };
  }

  /** 履歴として正常な記録（IndexedDB 実装の readableHistory と同じ条件）を完了順（order、同じなら sessionId）で。 */
  private readable(): [string, Finished][] {
    return [...this.history.entries()]
      .filter(([sid, f]) => orderOf(f) <= MAX_ORDER && isHistorySummary(f.summary) && restoreHistory(f.session, this.visitsOf(sid), sid).ok)
      .sort(([a, x], [b, y]) => orderOf(x) - orderOf(y) || (a < b ? -1 : 1));
  }

  async discardActive(sessionId: string, expectedRevision: number): Promise<SaveResult> {
    if (this.active?.sessionId !== sessionId) return { ok: false, reason: 'conflict' };
    const bad = this.check(sessionId, expectedRevision);
    if (bad) return bad;
    this.active = null;
    this.dropVisits(sessionId);
    return { ok: true, revision: expectedRevision + 1 };
  }

  async discardUnreadable(sessionId: string, revision: number | null): Promise<DeleteResult> {
    const failure = this.takeFailure();
    if (failure) return failure;
    const raw = this.active?.revision;
    if (this.active?.sessionId !== sessionId || (Number.isInteger(raw) ? raw : null) !== revision) return { ok: false, reason: 'conflict' };
    this.active = null;
    this.dropVisits(sessionId);
    return { ok: true };
  }

  async listHistory(): Promise<HistoryListResult> {
    const failure = this.takeFailure();
    if (failure) return { kind: 'error', reason: failure.reason };
    const entries: CallerHistoryEntry[] = [...this.history.entries()]
      .sort(([a, x], [b, y]) => orderOf(y) - orderOf(x) || (a < b ? 1 : -1))
      .map(([sessionId, f]) => ({ sessionId, summary: isHistorySummary(f.summary) && orderOf(f) <= MAX_ORDER ? structuredClone(f.summary) : null }));
    return { kind: 'ok', entries };
  }

  async loadHistory(sessionId: string): Promise<HistoryDetailResult> {
    const failure = this.takeFailure();
    if (failure) return { kind: 'error', reason: failure.reason };
    const f = this.history.get(sessionId);
    if (f === undefined) return { kind: 'none' };
    const restored = restoreHistory(f.session, this.visitsOf(sessionId), sessionId);
    return restored.ok ? { kind: 'ok', session: restored.session, visits: restored.visits } : { kind: 'unreadable', reason: restored.reason };
  }

  async deleteHistory(sessionId: string): Promise<DeleteResult> {
    const failure = this.takeFailure();
    if (failure) return failure;
    if (!isCallerSessionId(sessionId) || this.active?.sessionId === sessionId) return { ok: false, reason: 'conflict' };
    this.history.delete(sessionId);
    this.dropVisits(sessionId);
    return { ok: true };
  }

  async clearHistory(): Promise<DeleteResult> {
    const failure = this.takeFailure();
    if (failure) return failure;
    for (const sid of this.history.keys()) this.dropVisits(sid);
    this.history.clear();
    return { ok: true };
  }
}
