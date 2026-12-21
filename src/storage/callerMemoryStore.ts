/**
 * CALLER 保存アダプタのメモリ実装。Phase 2 の画面とテストが使う（タブを閉じると消える。永続化は Phase 3 の IndexedDB）。
 * 契約（contract.ts）どおり、sessionId と expectedRevision の検査と「全部か無しか」の書込みを守る。
 * fail を設定すると、次の書込みをその理由で失敗させる（何も書かない。テストの障害注入用）。
 */
import type { CallerSession, CallerStore, CallerVisitRecord, LoadResult, SaveFailure, SaveResult } from '../engine/caller/contract';

export class MemoryCallerStore implements CallerStore {
  active: CallerSession | null = null;
  visits = new Map<string, CallerVisitRecord>();
  history = new Map<string, CallerSession>();
  fail: SaveFailure | null = null;
  writes = 0;

  /** 新規作成（-1）は進行中が無いときだけ、更新は進行中の sessionId と revision が両方一致するときだけ通す。 */
  private check(sessionId: string, expected: number): SaveResult | null {
    if (this.fail !== null) {
      const reason = this.fail;
      this.fail = null;
      return { ok: false, reason };
    }
    const matches =
      this.active === null ? expected === -1 : this.active.sessionId === sessionId && this.active.revision === expected;
    return matches ? null : { ok: false, reason: 'conflict' };
  }

  async loadActive(): Promise<LoadResult> {
    return this.active === null ? { kind: 'none' } : { kind: 'ok', session: structuredClone(this.active) };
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
    const revision = expectedRevision + 1;
    this.visits.set(record.visitId, structuredClone(record));
    this.active = structuredClone({ ...session, revision });
    this.writes += 1;
    return { ok: true, revision };
  }

  async finishSession(session: CallerSession, expectedRevision: number): Promise<SaveResult> {
    // 登録済みなら再試行は成功として何もしない（その後に始まった別の試合の進行中には触れない）。
    if (this.history.has(session.sessionId) && this.active?.sessionId !== session.sessionId) {
      return { ok: true, revision: expectedRevision + 1 };
    }
    const bad = this.check(session.sessionId, expectedRevision);
    if (bad) return bad;
    const revision = expectedRevision + 1;
    this.history.set(session.sessionId, structuredClone({ ...session, revision }));
    this.active = null;
    this.writes += 1;
    return { ok: true, revision };
  }

  async discardActive(sessionId: string, expectedRevision: number): Promise<SaveResult> {
    if (this.active?.sessionId !== sessionId) return { ok: false, reason: 'conflict' };
    const bad = this.check(sessionId, expectedRevision);
    if (bad) return bad;
    this.active = null;
    for (const [k, v] of this.visits) if (v.sessionId === sessionId) this.visits.delete(k);
    return { ok: true, revision: expectedRevision + 1 };
  }
}
