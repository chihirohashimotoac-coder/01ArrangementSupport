/**
 * CALLER 保存アダプタのメモリ実装。Phase 2 の画面とテストが使う（タブを閉じると消える。永続化は Phase 3 の IndexedDB）。
 * 契約（contract.ts）どおり、expectedRevision の検査と「全部か無しか」の書込みを守る。
 * fail を設定すると、次の書込みをその理由で失敗させる（何も書かない。テストの障害注入用）。
 */
import type { CallerSession, CallerStore, CallerVisitRecord, LoadResult, SaveFailure, SaveResult } from '../engine/caller/contract';

export class MemoryCallerStore implements CallerStore {
  active: CallerSession | null = null;
  visits = new Map<string, CallerVisitRecord>();
  history = new Map<string, CallerSession>();
  fail: SaveFailure | null = null;
  writes = 0;

  private check(expected: number): SaveResult | null {
    if (this.fail !== null) {
      const reason = this.fail;
      this.fail = null;
      return { ok: false, reason };
    }
    const current = this.active === null ? -1 : this.active.revision;
    if (current !== expected) return { ok: false, reason: 'conflict' };
    return null;
  }

  async loadActive(): Promise<LoadResult> {
    return this.active === null ? { kind: 'none' } : { kind: 'ok', session: structuredClone(this.active) };
  }

  async saveSnapshot(session: CallerSession, expectedRevision: number): Promise<SaveResult> {
    const bad = this.check(expectedRevision);
    if (bad) return bad;
    const revision = expectedRevision + 1;
    this.active = structuredClone({ ...session, revision });
    this.writes += 1;
    return { ok: true, revision };
  }

  async commitVisit(session: CallerSession, record: CallerVisitRecord, expectedRevision: number): Promise<SaveResult> {
    const bad = this.check(expectedRevision);
    if (bad) return bad;
    const revision = expectedRevision + 1;
    this.visits.set(record.visitId, structuredClone(record));
    this.active = structuredClone({ ...session, revision });
    this.writes += 1;
    return { ok: true, revision };
  }

  async finishSession(session: CallerSession, expectedRevision: number): Promise<SaveResult> {
    if (this.history.has(session.sessionId) && this.active === null) return { ok: true, revision: expectedRevision + 1 };
    const bad = this.check(expectedRevision);
    if (bad) return bad;
    const revision = expectedRevision + 1;
    this.history.set(session.sessionId, structuredClone({ ...session, revision }));
    this.active = null;
    this.writes += 1;
    return { ok: true, revision };
  }

  async discardActive(sessionId: string, expectedRevision: number): Promise<SaveResult> {
    if (this.active?.sessionId !== sessionId) return { ok: false, reason: 'conflict' };
    const bad = this.check(expectedRevision);
    if (bad) return bad;
    this.active = null;
    for (const [k, v] of this.visits) if (v.sessionId === sessionId) this.visits.delete(k);
    return { ok: true, revision: expectedRevision + 1 };
  }
}
