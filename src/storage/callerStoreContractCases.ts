/**
 * CallerStore の契約の事例（テスト専用。アプリからは import しない）。
 * テストの枠組みに依存しない形にして、vitest（メモリ実装。callerStoreContract.ts）と
 * 実ブラウザ（IndexedDB 実装。e2e/caller-store.spec.ts）の両方で同じ事例を流す。
 * 障害の注入は実装ごとに違うので、ここでは CallerStore の公開メソッドだけで確かめられる約束を扱う。
 */
import { CALLER_PRESETS } from '../engine/caller/ability';
import { CALLER_HISTORY_LIMIT, type CallerSession, type CallerSettings, type CallerStore, type CallerVisitRecord } from '../engine/caller/contract';
import { abort, answer, beginVisit, confirmVisit, createSession, pause, revealNext } from '../engine/caller/session';

const MID = CALLER_PRESETS.find((p) => p.id === 'intermediate')!;
export const CONTRACT_SETTINGS: CallerSettings = {
  players: 1,
  bestOf: 1,
  abilities: [{ first9: MID.first9, average: MID.average }],
  sameAbility: true,
  presetIds: ['intermediate'],
  tempo: { kind: 'fixed', ms: 1200 },
  timeLimitSeconds: null,
};

export const game = (sessionId: string): CallerSession => beginVisit(createSession(CONTRACT_SETTINGS, 7, sessionId, 0));

/** 開示中のビジットを全部開示し、正しく答えて確定する。 */
export function confirmNext(s: CallerSession, now = 1): { session: CallerSession; record: CallerVisitRecord } {
  let x = s.pending ? s : beginVisit(s);
  while (x.pending!.stage === 'revealing') x = revealNext(x);
  const v = x.pending!.visit;
  if (v.result === 'normal') {
    x = answer(x, { kind: 'number', value: v.scored }).session;
    x = answer(x, { kind: 'number', value: v.remainingAfter }).session;
  } else {
    x = answer(x, { kind: v.result === 'bust' ? 'bust' : 'game-shot' }).session;
  }
  return confirmVisit(x, now);
}

/** 確定の明細（開示中のビジットをそのまま確定扱いにしたもの。競合の確認用で、保存先には入らない）。 */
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

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

function eq(actual: unknown, expected: unknown, label: string): void {
  if (!deepEqual(actual, expected)) throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

async function activeOf(store: CallerStore): Promise<{ sessionId: string; revision: number; status: string; visits: number } | null> {
  const loaded = await store.loadActive();
  if (loaded.kind === 'none') return null;
  if (loaded.kind !== 'ok') throw new Error(`loadActive: ${JSON.stringify(loaded)}`);
  return { sessionId: loaded.session.sessionId, revision: loaded.session.revision, status: loaded.session.status, visits: loaded.visits.length };
}

const ids = async (store: CallerStore): Promise<(string | null)[]> => {
  const list = await store.listHistory();
  if (list.kind !== 'ok') throw new Error(`listHistory: ${list.reason}`);
  return list.entries.map((e) => e.sessionId);
};

/** 進行中を作って中止として終える（finishedAt = at）。 */
async function finished(store: CallerStore, sessionId: string, at: number): Promise<void> {
  const s = game(sessionId);
  eq(await store.saveSnapshot(s, -1), { ok: true, revision: 0 }, `create ${sessionId}`);
  eq(await store.finishSession(abort(s, at), 0), { ok: true, revision: 1 }, `finish ${sessionId}`);
}

export interface ContractCase {
  readonly name: string;
  readonly run: (store: CallerStore) => Promise<void>;
}

export const CALLER_STORE_CONTRACT_CASES: readonly ContractCase[] = [
  {
    name: '新規作成（expectedRevision = -1）は進行中が無いときだけ成功し、あれば conflict で相手を変えない',
    run: async (store) => {
      eq(await store.saveSnapshot(game('a'), -1), { ok: true, revision: 0 }, 'create a');
      eq(await store.saveSnapshot(game('b'), -1), { ok: false, reason: 'conflict' }, 'create b');
      eq(await activeOf(store), { sessionId: 'a', revision: 0, status: 'active', visits: 0 }, 'active');
    },
  },
  {
    name: '更新は sessionId と revision の両方が一致するときだけ成功する（古い revision は conflict）',
    run: async (store) => {
      const a = game('a');
      await store.saveSnapshot(a, -1);
      eq(await store.saveSnapshot(pause(a), 0), { ok: true, revision: 1 }, 'update');
      eq(await store.saveSnapshot(a, 0), { ok: false, reason: 'conflict' }, 'stale update');
      eq(await store.commitVisit(a, record(a), 0), { ok: false, reason: 'conflict' }, 'stale commit');
      eq(await activeOf(store), { sessionId: 'a', revision: 1, status: 'paused', visits: 0 }, 'active');
    },
  },
  {
    name: '同じ revision でも sessionId が違う書込み（更新・確定・終了・破棄）は conflict で、相手の進行中を変えない',
    run: async (store) => {
      const a = game('a');
      const b = game('b');
      await store.saveSnapshot(a, -1);
      eq(await store.discardActive('a', 0), { ok: true, revision: 1 }, 'discard a');
      eq(await store.saveSnapshot(b, -1), { ok: true, revision: 0 }, 'create b');
      // 破棄済みの a を、b と同じ revision 0 のまま書こうとする（別のタブ・遅れて届いた保存）。
      eq(await store.saveSnapshot(pause(a), 0), { ok: false, reason: 'conflict' }, 'save a');
      eq(await store.commitVisit(a, record(a), 0), { ok: false, reason: 'conflict' }, 'commit a');
      eq(await store.finishSession({ ...a, status: 'aborted' }, 0), { ok: false, reason: 'conflict' }, 'finish a');
      eq(await store.discardActive('a', 0), { ok: false, reason: 'conflict' }, 'discard a again');
      eq(await activeOf(store), { sessionId: 'b', revision: 0, status: 'active', visits: 0 }, 'active');
    },
  },
  {
    name: '確定は明細の追加と snapshot の更新を一緒に行い、読込みは確定済みの明細を順に返す',
    run: async (store) => {
      const a = game('a');
      await store.saveSnapshot(a, -1);
      const first = confirmNext(a);
      eq(await store.commitVisit(first.session, first.record, 0), { ok: true, revision: 1 }, 'commit 1');
      const second = confirmNext(beginVisit(first.session));
      eq(await store.saveSnapshot(beginVisit(first.session), 1), { ok: true, revision: 2 }, 'begin 2');
      eq(await store.commitVisit(second.session, second.record, 2), { ok: true, revision: 3 }, 'commit 2');
      eq(await store.commitVisit(second.session, second.record, 2), { ok: false, reason: 'conflict' }, 'retry with stale revision');
      const loaded = await store.loadActive();
      if (loaded.kind !== 'ok') throw new Error(`loadActive: ${loaded.kind}`);
      eq(loaded.visits.map((v) => v.visitId), ['a:1', 'a:2'], 'visits');
      eq(loaded.session.completedVisits, 2, 'completedVisits');
      eq(loaded.session.revision, 3, 'revision');
    },
  },
  {
    name: '終了は sessionId で冪等（再試行で二重登録せず、次に始まった別の試合の進行中も消さない）',
    run: async (store) => {
      const a = game('a');
      await store.saveSnapshot(a, -1);
      eq((await store.finishSession(abort(a, 5), 0)).ok, true, 'finish');
      eq(await activeOf(store), null, 'active after finish');
      eq((await store.finishSession(abort(a, 5), 0)).ok, true, 'retry finish');
      await store.saveSnapshot(game('b'), -1);
      eq((await store.finishSession(abort(a, 5), 0)).ok, true, 'retry finish after b');
      eq(await activeOf(store), { sessionId: 'b', revision: 0, status: 'active', visits: 0 }, 'b intact');
      eq(await ids(store), ['a'], 'history once');
      // 終わった試合と同じ sessionId で新しく作ることはできない（履歴を上書きしない）
      eq(await store.discardActive('b', 0), { ok: true, revision: 1 }, 'discard b');
      eq(await store.saveSnapshot(game('a'), -1), { ok: false, reason: 'conflict' }, 'reuse finished id');
    },
  },
  {
    name: 'Phase 4 監査 1/3 Major 2: 別のタブで先に終えた試合への古い終了（revision が違う）は conflict で、登録済みの履歴を成功扱いにしない',
    run: async (store) => {
      const a = game('a');
      await store.saveSnapshot(a, -1);
      // タブ A: 1 ビジット確定してから中止（revision 0 → 1 → 2）
      const first = confirmNext(a);
      await store.commitVisit(first.session, first.record, 0);
      eq((await store.finishSession(abort(first.session, 10), 1)).ok, true, 'finish in tab A');
      // タブ B: revision 0 の古い状態のまま中止を確定する
      eq(await store.finishSession(abort(a, 11), 0), { ok: false, reason: 'conflict' }, 'stale finish in tab B');
      const detail = await store.loadHistory('a');
      if (detail.kind !== 'ok') throw new Error(`loadHistory: ${detail.kind}`);
      eq(detail.visits.length, 1, 'history keeps tab A');
      // 同じ終了の再試行（同じ revision・同じ状態）は従来どおり成功
      eq(await store.finishSession(abort(first.session, 10), 1), { ok: true, revision: 2 }, 'retry same finish');
    },
  },
  {
    name: 'Phase 4 監査 2/3 Major 2: 同じ revision から別々に終えた 2 つのタブは、後のタブを conflict にし、先の結果を変えない',
    run: async (store) => {
      const a = game('a');
      await store.saveSnapshot(a, -1);
      eq((await store.finishSession(abort(a, 10), 0)).ok, true, 'finish in tab A');
      eq(await store.finishSession(abort(a, 20), 0), { ok: false, reason: 'conflict' }, 'other finish in tab B');
      const detail = await store.loadHistory('a');
      if (detail.kind !== 'ok') throw new Error(`loadHistory: ${detail.kind}`);
      eq(detail.session.updatedAt, 10, 'tab A result kept');
      eq(await store.finishSession(abort(a, 10), 0), { ok: true, revision: 1 }, 'retry of tab A');
    },
  },
  {
    name: '破棄は sessionId と revision が一致するときだけ成功し、古い revision では消さない',
    run: async (store) => {
      const a = game('a');
      await store.saveSnapshot(a, -1);
      await store.saveSnapshot(pause(a), 0);
      eq(await store.discardActive('a', 0), { ok: false, reason: 'conflict' }, 'stale discard');
      eq(await activeOf(store), { sessionId: 'a', revision: 1, status: 'paused', visits: 0 }, 'kept');
      eq(await store.discardActive('a', 1), { ok: true, revision: 2 }, 'discard');
      eq(await activeOf(store), null, 'gone');
      eq(await store.discardUnreadable('a', 1), { ok: false, reason: 'conflict' }, 'discardUnreadable without active');
    },
  },
  {
    name: '終了で履歴に要約つきで登録し、詳細は確定済みの明細と一緒に読める（新しい順）',
    run: async (store) => {
      const a = game('a');
      await store.saveSnapshot(a, -1);
      const first = confirmNext(a);
      await store.commitVisit(first.session, first.record, 0);
      eq((await store.finishSession(abort(first.session, 10), 1)).ok, true, 'finish a');
      await finished(store, 'b', 20);
      const list = await store.listHistory();
      if (list.kind !== 'ok') throw new Error('listHistory');
      eq(list.entries.map((e) => e.sessionId), ['b', 'a'], 'newest first');
      const summary = list.entries[1].summary!;
      eq([summary.finishedAt, summary.status, summary.visits, summary.firstTryRate], [10, 'aborted', 1, 1], 'summary');
      const detail = await store.loadHistory('a');
      if (detail.kind !== 'ok') throw new Error(`loadHistory: ${detail.kind}`);
      eq(detail.visits.map((v) => v.visitId), ['a:1'], 'detail visits');
      eq(detail.session.status, 'aborted', 'detail status');
      eq((await store.loadHistory('zzz')).kind, 'none', 'missing');
    },
  },
  {
    name: `履歴は完了順で直近 ${CALLER_HISTORY_LIMIT} 件だけ残し、古いものを明細ごと整理する（進行中は残す）`,
    run: async (store) => {
      for (let i = 0; i <= CALLER_HISTORY_LIMIT; i += 1) await finished(store, `h${String(i).padStart(3, '0')}`, 1000 + i);
      const keep = game('live');
      await store.saveSnapshot(keep, -1);
      const list = await ids(store);
      eq(list.length, CALLER_HISTORY_LIMIT, 'count');
      eq([list[0], list[list.length - 1]], [`h${CALLER_HISTORY_LIMIT}`, 'h001'], 'oldest removed');
      eq((await store.loadHistory('h000')).kind, 'none', 'pruned detail');
      eq(await activeOf(store), { sessionId: 'live', revision: 0, status: 'active', visits: 0 }, 'active kept');
    },
  },
  {
    name: 'Phase 4 監査 1/3 Major 3: 端末の時計が戻っても、いま終えた試合は整理で消えず、終えた順に並ぶ',
    run: async (store) => {
      for (let i = 0; i < CALLER_HISTORY_LIMIT; i += 1) await finished(store, `h${String(i).padStart(3, '0')}`, 1000 + i);
      // 時計を最古の履歴より前へ戻して 2 試合を終える
      await finished(store, 'late1', 5);
      await finished(store, 'late2', 6);
      const list = await ids(store);
      eq(list.length, CALLER_HISTORY_LIMIT, 'count');
      eq(list.slice(0, 3), ['late2', 'late1', `h${String(CALLER_HISTORY_LIMIT - 1).padStart(3, '0')}`], 'newest by finish order');
      eq([(await store.loadHistory('h000')).kind, (await store.loadHistory('h001')).kind], ['none', 'none'], 'oldest pruned');
      const late1 = await store.loadHistory('late1');
      if (late1.kind !== 'ok') throw new Error(`loadHistory late1: ${late1.kind}`);
      eq(late1.session.updatedAt, 5, 'shown time unchanged');
    },
  },
  {
    name: '履歴の個別削除・全削除は進行中に触れない（進行中の sessionId の削除は conflict）',
    run: async (store) => {
      await finished(store, 'a', 1);
      await finished(store, 'b', 2);
      const live = game('live');
      await store.saveSnapshot(live, -1);
      const c = confirmNext(live);
      await store.commitVisit(c.session, c.record, 0);
      eq(await store.deleteHistory('a'), { ok: true }, 'delete a');
      eq(await store.deleteHistory('a'), { ok: true }, 'delete a again');
      eq(await store.deleteHistory('live'), { ok: false, reason: 'conflict' }, 'delete active');
      eq(await ids(store), ['b'], 'b left');
      eq(await store.clearHistory(), { ok: true }, 'clear');
      eq(await ids(store), [], 'empty');
      eq(await activeOf(store), { sessionId: 'live', revision: 1, status: 'active', visits: 1 }, 'active with its visit');
    },
  },
];
