import { describe, expect, it } from 'vitest';
import type { CallerSession, CallerVisitRecord } from './contract';
import { restoreHistory, restoreSession } from './restore';
import { addAnswerTime, answer, beginVisit, confirmVisit, createSession, nextLeg, pause, revealNext } from './session';
import { CONTRACT_SETTINGS, confirmNext } from '../../storage/callerStoreContractCases';
import { CALLER_PRESETS } from './ability';

/** n ビジット確定した後、次のビジットを開示して獲得点の段階で 1 回誤答した状態。 */
function played(n: number, settings = CONTRACT_SETTINGS): { session: CallerSession; visits: CallerVisitRecord[] } {
  let s = beginVisit(createSession(settings, 7, 'r', 0));
  const visits: CallerVisitRecord[] = [];
  for (let i = 0; i < n; i += 1) {
    const c = confirmNext(s, i + 1);
    visits.push(c.record);
    s = c.session.status === 'leg-break' ? nextLeg(c.session) : c.session;
    s = beginVisit(s);
  }
  while (s.pending!.stage === 'revealing') s = revealNext(s);
  // 獲得点の段階で 1 回誤答する（BUST のビジットには 0、それ以外には BUST と答える）
  s = answer(s, s.pending!.visit.result === 'bust' ? { kind: 'number', value: 0 } : { kind: 'bust' }).session;
  s = addAnswerTime(s, 1500);
  return { session: { ...s, revision: 3 }, visits };
}

const clone = <T,>(v: T): T => structuredClone(v);
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 保存値を自由に改変するテスト用
type Loose = Record<string, any>;

describe('restoreSession（再開の検証）', () => {
  it('保存した試合は再生と一致し、そのまま再開できる（明細の順は問わない）', () => {
    const { session, visits } = played(4);
    const r = restoreSession(clone(session), clone([...visits].reverse()));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.session).toEqual(session);
    expect(r.visits.map((v) => v.sequence)).toEqual([1, 2, 3, 4]);
  });

  it('Leg の結果の前後（次の Leg を押す前・押した後）とも一致する', () => {
    const pro = CALLER_PRESETS.find((p) => p.id === 'pro')!;
    const settings = { ...CONTRACT_SETTINGS, players: 2 as const, bestOf: 3 as const, abilities: [pro, pro].map((p) => ({ first9: p.first9, average: p.average })), presetIds: ['pro', 'pro'] };
    let s = beginVisit(createSession(settings, 3, 'r', 0));
    const visits: CallerVisitRecord[] = [];
    while (true) {
      const c = confirmNext(s);
      visits.push(c.record);
      s = c.session;
      if (s.status === 'leg-break') break;
      s = beginVisit(s);
    }
    const saved = (x: CallerSession) => clone({ ...x, revision: 5 });
    expect(restoreSession(saved(s), clone(visits)).ok).toBe(true);
    expect(restoreSession(saved(nextLeg(s)), clone(visits)).ok).toBe(true);
    expect(restoreSession(saved(pause(beginVisit(nextLeg(s)))), clone(visits)).ok).toBe(true);
    expect(restoreSession(saved({ ...nextLeg(s), status: 'leg-break' }), clone(visits)).ok).toBe(false);
  });

  it('残り点の入力待ちで保存した練習（旧 2 段回答）は、獲得点を正解済みとして確定へ進める', () => {
    const { session, visits } = played(1);
    expect(session.pending!.visit.result).toBe('normal');
    const saved = clone(session) as unknown as Loose;
    saved.pending.stage = 'remaining';
    saved.pending.scoreFixed = session.pending!.visit.scored;
    saved.pending.wrong = [{ stage: 'remaining', answer: { kind: 'number', value: 1 }, atMs: 0 }];
    const r = restoreSession(saved, clone(visits));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.session.pending!.stage).toBe('confirming');
    expect(confirmVisit(r.session, 9).session.completedVisits).toBe(session.completedVisits + 1);
  });

  it('改変・欠落・食い違いは corrupt、版の違いは unknown-schema / model-mismatch（例外を投げない）', () => {
    const { session, visits } = played(3);
    const bad = (mutate: (s: Loose, v: Loose[]) => void) => {
      const s = clone(session) as unknown as Loose;
      const v = clone(visits) as unknown as Loose[];
      mutate(s, v);
      const r = restoreSession(s, v);
      return r.ok ? 'ok' : r.reason;
    };
    expect([
      bad((_, v) => (v[1].visit.scored += 1)),
      bad((_, v) => (v[0].display = [...v[0].display].reverse())),
      bad((_, v) => v.pop()),
      bad((_, v) => (v[2].overLimit = true)),
      bad((_, v) => (v[2].wrong = [{ stage: 'score', answer: { kind: 'number', value: 999 }, atMs: 0 }])),
      bad((s) => (s.called.remaining = [100])),
      bad((s) => (s.pending.display[0] = { kind: 'board', x: 0, y: 0 })),
      bad((s) => (s.pending.revealed = 0)),
      bad((s) => (s.pending.elapsedMs = -1)),
      bad((s) => (s.settings.abilities = [{ first9: 120, average: 105 }])),
      bad((s) => (s.settings.timeLimitSeconds = 0)),
      bad((s) => (s.status = 'complete')),
      bad((s) => (s.completedVisits = 2)),
      bad((s) => (s.match = null)),
    ]).toEqual(Array(14).fill('corrupt'));
    expect(bad((s) => (s.schemaVersion = 2))).toBe('unknown-schema');
    expect(bad((s) => (s.modelVersion = 'old'))).toBe('model-mismatch');
    expect(restoreSession(null, []).ok).toBe(false);
    expect(restoreSession('x', [null]).ok).toBe(false);
  });
});

describe('restoreHistory（履歴の検証）', () => {
  it('モデルが更新されても終わった試合は読め、形の壊れた明細は corrupt', () => {
    const { session, visits } = played(2);
    const finished = { ...clone(session), status: 'aborted', modelVersion: 'old-model' };
    expect(restoreHistory(finished, clone(visits), finished.sessionId).ok).toBe(true);
    expect(restoreHistory(finished, clone(visits), 'other')).toEqual({ ok: false, reason: 'corrupt' }); // キーと中身の id の食い違い
    const broken = clone(visits) as unknown as Loose[];
    broken[0].visit.darts = 'x';
    expect(restoreHistory(finished, broken, finished.sessionId)).toEqual({ ok: false, reason: 'corrupt' });
    expect(restoreHistory({ ...finished, schemaVersion: 9 }, [], finished.sessionId)).toEqual({ ok: false, reason: 'unknown-schema' });
    expect(restoreHistory({ ...finished, status: 'active' }, [], finished.sessionId)).toEqual({ ok: false, reason: 'corrupt' });
  });

  it('監査 3/3 Major 4: 明細の末尾だけが欠けた履歴は、連番が続いていても読めない（completedVisits と件数の一致）', () => {
    const { session, visits } = played(2);
    const finished = { ...clone(session), status: 'aborted' };
    expect(finished.completedVisits).toBe(2);
    expect(restoreHistory(finished, clone(visits), finished.sessionId).ok).toBe(true);
    expect(restoreHistory(finished, clone(visits).slice(0, 1), finished.sessionId)).toEqual({ ok: false, reason: 'corrupt' });
    expect(restoreHistory(finished, [], finished.sessionId)).toEqual({ ok: false, reason: 'corrupt' });
    expect(restoreHistory({ ...finished, completedVisits: 'x' }, clone(visits), finished.sessionId)).toEqual({ ok: false, reason: 'corrupt' });
  });

  it('Phase 4 監査 2/3 Major 4: 長さを保ったまま要素を消した配列（着弾・誤答・実力・プリセット）は読めない記録', () => {
    const { session, visits } = played(2);
    const finished = { ...clone(session), status: 'aborted' };
    const corrupt = { ok: false, reason: 'corrupt' };
    const darts = clone(visits) as unknown as Loose[];
    expect(darts[0].visit.darts.length).toBeGreaterThan(1);
    delete darts[0].visit.darts[1];
    expect(restoreHistory(finished, darts, finished.sessionId)).toEqual(corrupt);
    const wrong = clone(visits) as unknown as Loose[];
    wrong[0].wrong = [wrong[0].wrong[0] ?? { stage: 'score', answer: { kind: 'bust' }, atMs: 0 }, { stage: 'score', answer: { kind: 'bust' }, atMs: 0 }];
    delete wrong[0].wrong[0];
    expect(restoreHistory(finished, wrong, finished.sessionId)).toEqual(corrupt);
    for (const key of ['abilities', 'presetIds'] as const) {
      const settings = clone(finished.settings) as unknown as Loose;
      delete settings[key][0];
      expect(restoreHistory({ ...finished, settings }, clone(visits), finished.sessionId), key).toEqual(corrupt);
    }
  });
});
