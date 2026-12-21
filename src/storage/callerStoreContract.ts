/**
 * CallerStore の契約テスト（保存先の実装ごとに同じものを流す。Phase 2 はメモリ実装、Phase 3 は IndexedDB 実装）。
 * 障害の注入は実装ごとに違うので、ここでは CallerStore の公開メソッドだけで確かめられる約束を扱う。
 * テスト専用（アプリからは import しない）。
 */
import { describe, expect, it } from 'vitest';
import { CALLER_PRESETS } from '../engine/caller/ability';
import type { CallerSession, CallerSettings, CallerStore, CallerVisitRecord } from '../engine/caller/contract';
import { beginVisit, createSession, pause } from '../engine/caller/session';

const MID = CALLER_PRESETS.find((p) => p.id === 'intermediate')!;
const SETTINGS: CallerSettings = {
  players: 1,
  bestOf: 1,
  abilities: [{ first9: MID.first9, average: MID.average }],
  sameAbility: true,
  presetIds: ['intermediate'],
  tempo: { kind: 'fixed', ms: 1200 },
  timeLimitSeconds: null,
};

const game = (sessionId: string): CallerSession => beginVisit(createSession(SETTINGS, 7, sessionId, 0));

const record = (s: CallerSession): CallerVisitRecord => ({
  visitId: s.pending!.visitId,
  sessionId: s.sessionId,
  sequence: s.pending!.sequence,
  visit: s.pending!.visit,
  display: s.pending!.display,
  scoreFixed: s.pending!.visit.scored,
  wrong: [],
  inputErrors: 0,
  elapsedMs: 0,
  overLimit: false,
});

async function activeOf(store: CallerStore): Promise<{ sessionId: string; revision: number; status: string } | null> {
  const loaded = await store.loadActive();
  if (loaded.kind === 'none') return null;
  if (loaded.kind !== 'ok') throw new Error(`loadActive: ${loaded.kind}`);
  return { sessionId: loaded.session.sessionId, revision: loaded.session.revision, status: loaded.session.status };
}

export function describeCallerStoreContract(name: string, makeStore: () => CallerStore | Promise<CallerStore>): void {
  describe(`CallerStore の契約（${name}）`, () => {
    it('新規作成（expectedRevision = -1）は進行中が無いときだけ成功し、あれば conflict で相手を変えない', async () => {
      const store = await makeStore();
      expect(await store.saveSnapshot(game('a'), -1)).toEqual({ ok: true, revision: 0 });
      expect(await store.saveSnapshot(game('b'), -1)).toEqual({ ok: false, reason: 'conflict' });
      expect(await activeOf(store)).toEqual({ sessionId: 'a', revision: 0, status: 'active' });
    });

    it('更新は sessionId と revision の両方が一致するときだけ成功する（古い revision は conflict）', async () => {
      const store = await makeStore();
      const a = game('a');
      await store.saveSnapshot(a, -1);
      expect(await store.saveSnapshot(pause(a), 0)).toEqual({ ok: true, revision: 1 });
      expect(await store.saveSnapshot(a, 0)).toEqual({ ok: false, reason: 'conflict' });
      expect(await store.commitVisit(a, record(a), 0)).toEqual({ ok: false, reason: 'conflict' });
      expect(await activeOf(store)).toEqual({ sessionId: 'a', revision: 1, status: 'paused' });
    });

    it('同じ revision でも sessionId が違う書込み（更新・確定・終了・破棄）は conflict で、相手の進行中を変えない', async () => {
      const store = await makeStore();
      const a = game('a');
      const b = game('b');
      await store.saveSnapshot(a, -1);
      expect(await store.discardActive('a', 0)).toEqual({ ok: true, revision: 1 });
      expect(await store.saveSnapshot(b, -1)).toEqual({ ok: true, revision: 0 });
      // 破棄済みの a を、b と同じ revision 0 のまま書こうとする（別のタブ・遅れて届いた保存）。
      expect(await store.saveSnapshot(pause(a), 0)).toEqual({ ok: false, reason: 'conflict' });
      expect(await store.commitVisit(a, record(a), 0)).toEqual({ ok: false, reason: 'conflict' });
      expect(await store.finishSession({ ...a, status: 'aborted' }, 0)).toEqual({ ok: false, reason: 'conflict' });
      expect(await store.discardActive('a', 0)).toEqual({ ok: false, reason: 'conflict' });
      expect(await activeOf(store)).toEqual({ sessionId: 'b', revision: 0, status: 'active' });
    });

    it('確定は sessionId と revision が一致すれば revision を 1 進め、進行中を更新する', async () => {
      const store = await makeStore();
      const a = game('a');
      await store.saveSnapshot(a, -1);
      expect(await store.commitVisit({ ...a, pending: null, completedVisits: 1 }, record(a), 0)).toEqual({ ok: true, revision: 1 });
      expect(await activeOf(store)).toEqual({ sessionId: 'a', revision: 1, status: 'active' });
    });

    it('終了は sessionId で冪等（再試行で二重登録せず、次に始まった別の試合の進行中も消さない）', async () => {
      const store = await makeStore();
      const a = game('a');
      await store.saveSnapshot(a, -1);
      expect((await store.finishSession({ ...a, status: 'aborted' }, 0)).ok).toBe(true);
      expect(await activeOf(store)).toBeNull();
      expect((await store.finishSession({ ...a, status: 'aborted' }, 0)).ok).toBe(true);
      await store.saveSnapshot(game('b'), -1);
      expect((await store.finishSession({ ...a, status: 'aborted' }, 0)).ok).toBe(true);
      expect(await activeOf(store)).toEqual({ sessionId: 'b', revision: 0, status: 'active' });
    });

    it('破棄は sessionId と revision が一致するときだけ成功し、古い revision では消さない', async () => {
      const store = await makeStore();
      const a = game('a');
      await store.saveSnapshot(a, -1);
      await store.saveSnapshot(pause(a), 0);
      expect(await store.discardActive('a', 0)).toEqual({ ok: false, reason: 'conflict' });
      expect(await activeOf(store)).toEqual({ sessionId: 'a', revision: 1, status: 'paused' });
      expect(await store.discardActive('a', 1)).toEqual({ ok: true, revision: 2 });
      expect(await activeOf(store)).toBeNull();
    });
  });
}
