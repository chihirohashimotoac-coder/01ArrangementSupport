/**
 * Phase 1 の契約スパイク: 真の状態と確認済み表示の分離、保存の原子性・revision 競合・失敗時の不変。
 * 状態機械は Phase 2、IndexedDB 実装は Phase 3。ここでは契約の形と意味を固定する。
 */
import { describe, expect, it } from 'vitest';
import { MemoryCallerStore } from '../../test/callerMemoryStore';
import { CALLER_SESSION_SCHEMA_VERSION, type CallerSession, type CallerVisitRecord } from './contract';
import { createMatch, playVisit, restoreMatch, serializeMatch } from './match';

function session(): CallerSession {
  const match = createMatch({ players: [{ ability: { first9: 70, average: 60 }, baseSigma: { firstSigma: 16, lateSigma: 18 } }], bestOf: 1 }, 99);
  const r = playVisit(match);
  return {
    schemaVersion: CALLER_SESSION_SCHEMA_VERSION,
    modelVersion: match.modelVersion,
    sessionId: 's1',
    revision: 0,
    createdAt: 0,
    updatedAt: 0,
    settings: { players: 1, bestOf: 1, abilities: [{ first9: 70, average: 60 }], sameAbility: true, presetIds: ['intermediate'], tempo: { kind: 'fixed', ms: 1200 }, timeLimitSeconds: null },
    match: r.state,
    called: { remaining: [501], lastScored: [null], legWins: [0], leg: 1 },
    pending: {
      visitId: 's1:1', sequence: 1, visit: r.visit, display: r.visit.darts.map(() => ({ kind: 'board', x: 0, y: 0 })),
      revealed: 0, stage: 'revealing', scoreFixed: null, wrong: [], inputErrors: 0, elapsedMs: 0, overLimit: false,
    },
    status: 'active',
    completedVisits: 0,
  };
}

const record = (s: CallerSession): CallerVisitRecord => ({
  visitId: s.pending!.visitId, sessionId: s.sessionId, sequence: 1, visit: s.pending!.visit, display: s.pending!.display,
  scoreFixed: s.pending!.visit.scored, wrong: [], inputErrors: 0, elapsedMs: 1500, overLimit: false,
});

describe('工程間契約', () => {
  it('真の状態（match）はビジット確定済みでも、確認済み表示（called）は未回答の結果を含まない', () => {
    const s = session();
    expect(s.match.players[0].remaining).toBe(501 - s.pending!.visit.scored);
    expect(s.called.remaining[0]).toBe(501);
    expect(s.pending!.revealed).toBe(0);
  });

  it('session は JSON に往復でき、match は restoreMatch で同じ状態に戻る', () => {
    const s = session();
    const back = JSON.parse(JSON.stringify(s)) as CallerSession;
    expect(back).toEqual(s);
    const m = restoreMatch(back.match);
    expect(m.ok && serializeMatch(m.state)).toBe(serializeMatch(s.match));
  });

  it('保存は expectedRevision が一致するときだけ成功し、古い revision の上書きは conflict', async () => {
    const store = new MemoryCallerStore();
    const s = session();
    expect(await store.saveSnapshot(s, -1)).toEqual({ ok: true, revision: 0 });
    expect(await store.saveSnapshot({ ...s, revision: 0 }, 0)).toEqual({ ok: true, revision: 1 });
    // 別タブが古い revision 0 のまま保存しようとする。
    expect(await store.saveSnapshot({ ...s, revision: 0 }, 0)).toEqual({ ok: false, reason: 'conflict' });
    expect(store.active!.revision).toBe(1);
  });

  it('ビジット確定の書込みが失敗したら、明細も snapshot も変わらない（全部か無し）', async () => {
    const store = new MemoryCallerStore();
    const s = session();
    await store.saveSnapshot(s, -1);
    const before = structuredClone(store.active);
    store.fail = 'quota';
    expect(await store.commitVisit({ ...s, completedVisits: 1, pending: null }, record(s), 0)).toEqual({ ok: false, reason: 'quota' });
    expect(store.visits.size).toBe(0);
    expect(store.active).toEqual(before);
    expect(await store.commitVisit({ ...s, completedVisits: 1, pending: null }, record(s), 0)).toEqual({ ok: true, revision: 1 });
    expect(store.visits.size).toBe(1);
  });

  it('試合終了の登録は再試行しても二重にならない', async () => {
    const store = new MemoryCallerStore();
    const s = session();
    await store.saveSnapshot(s, -1);
    expect((await store.finishSession({ ...s, status: 'complete' }, 0)).ok).toBe(true);
    expect((await store.finishSession({ ...s, status: 'complete' }, 0)).ok).toBe(true);
    expect(store.history.size).toBe(1);
    expect(store.active).toBeNull();
  });
});
