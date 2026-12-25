/**
 * 実ブラウザの IndexedDB で CALLER の保存を確かめるテスト用の入口（e2e/caller-store.spec.ts が vite で束ねて注入する）。
 * アプリからは import しない（production bundle に入らない）。
 * 障害の注入は、このページの中だけで IDBObjectStore のメソッドを一時的に差し替えて行う（製品コードに試験用の口を作らない）。
 */
import { CALLER_HISTORY_LIMIT, type CallerSession, type CallerStore } from '../engine/caller/contract';
import { CALLER_PRESETS } from '../engine/caller/ability';
import { abort, beginVisit, continueLongLeg, createSession, nextLeg } from '../engine/caller/session';
import { CALLER_DB_NAME, IndexedDbCallerStore } from './callerIndexedDbStore';
import { CALLER_STORE_CONTRACT_CASES, CONTRACT_SETTINGS, confirmNext, game } from './callerStoreContractCases';

function deleteDb(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error(`deleteDatabase blocked: ${name}`));
  });
}

/** 保存先の生の行（検証を通さない）を読む・書く。 */
function raw<T>(db: string, store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(db);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const conn = open.result;
      const tx = conn.transaction(store, mode);
      let request: IDBRequest;
      try {
        request = fn(tx.objectStore(store));
      } catch (error) {
        conn.close();
        reject(error);
        return;
      }
      tx.oncomplete = () => {
        conn.close();
        resolve(request.result as T);
      };
      tx.onabort = () => {
        conn.close();
        reject(tx.error);
      };
    };
  });
}

/** 指定のストアへの method の呼出しを 1 回だけ例外にする（その時点のトランザクションを失敗させる）。 */
function failOnce(method: 'put' | 'delete' | 'add', storeName: string): () => void {
  const proto = IDBObjectStore.prototype as unknown as Record<string, (...args: unknown[]) => IDBRequest>;
  const original = proto[method];
  let armed = true;
  proto[method] = function (this: IDBObjectStore, ...args: unknown[]) {
    if (armed && this.name === storeName) {
      armed = false;
      throw new DOMException('injected', 'UnknownError');
    }
    return original.apply(this, args);
  };
  return () => {
    proto[method] = original;
  };
}

async function withStore<T>(db: string, fn: (store: IndexedDbCallerStore) => Promise<T>): Promise<T> {
  await deleteDb(db);
  const store = new IndexedDbCallerStore(db);
  try {
    return await fn(store);
  } finally {
    await store.close();
    await deleteDb(db);
  }
}

const summaryOf = async (store: CallerStore) => {
  const loaded = await store.loadActive();
  return loaded.kind === 'ok' ? { kind: 'ok', revision: loaded.session.revision, visits: loaded.visits.length } : loaded;
};

const harness = {
  dbName: CALLER_DB_NAME,
  caseNames: (): string[] => CALLER_STORE_CONTRACT_CASES.map((c) => c.name),

  runCase: (index: number, db: string): Promise<void> => withStore(db, (store) => CALLER_STORE_CONTRACT_CASES[index].run(store)),

  /** A1: 確定の 2 つ目の書込み（snapshot）を失敗させると、先に書いた明細も残らない。 */
  atomicCommit: (db: string) =>
    withStore(db, async (store) => {
      const a = game('a');
      await store.saveSnapshot(a, -1);
      const c = confirmNext(a);
      const restore = failOnce('put', 'sessions');
      const result = await store.commitVisit(c.session, c.record, 0).finally(restore);
      const visit = await raw<unknown>(db, 'visits', 'readonly', (s) => s.get('a:1'));
      return { result, visit: visit ?? null, after: await summaryOf(store), retry: await store.commitVisit(c.session, c.record, 0) };
    }),

  /** A2: 終了で履歴を書いた後の「進行中の解除」を失敗させると、履歴に無く進行中が残る。 */
  atomicFinish: (db: string) =>
    withStore(db, async (store) => {
      const a = game('a');
      await store.saveSnapshot(a, -1);
      const restore = failOnce('delete', 'meta');
      const result = await store.finishSession(abort(a, 5), 0).finally(restore);
      const list = await store.listHistory();
      return { result, history: list.kind === 'ok' ? list.entries.length : list, after: await summaryOf(store), retry: await store.finishSession(abort(a, 5), 0) };
    }),

  /** A10: 壊れた・未知の版・モデル不一致の保存は unreadable で、消さない。明示的な削除は revision を照合する。 */
  unreadable: (db: string) =>
    withStore(db, async (store) => {
      const a = game('a');
      await store.saveSnapshot(a, -1);
      type Row = { sessionId: string; state: string; session: Record<string, unknown> };
      const row = await raw<Row>(db, 'sessions', 'readonly', (s) => s.get('a'));
      const write = (session: Record<string, unknown>) => raw(db, 'sessions', 'readwrite', (s) => s.put({ ...row, session }));
      const seen: unknown[] = [];
      await write({ ...row.session, schemaVersion: 99 });
      seen.push(await store.loadActive());
      await write({ ...row.session, modelVersion: 'old-model' });
      seen.push(await store.loadActive());
      await write({ ...row.session, called: { ...(row.session.called as object), remaining: [1] } });
      seen.push(await store.loadActive());
      // 行のキー（と進行中の印）と、中の試合の sessionId が食い違う（Phase 3 監査 1/3 Major 3）
      await write({ ...createSession(CONTRACT_SETTINGS, 7, 'x', 0), revision: 0 } as unknown as Record<string, unknown>);
      seen.push(await store.loadActive());
      const stillThere = (await raw<Row | undefined>(db, 'sessions', 'readonly', (s) => s.get('a'))) !== undefined;
      const create = await store.saveSnapshot(game('b'), -1);
      const wrongRevision = await store.discardUnreadable('a', 5);
      const discarded = await store.discardUnreadable('a', 0);
      return { seen, stillThere, create, wrongRevision, discarded, after: await store.loadActive() };
    }),

  /** Phase 3 監査 1/3 Blocker: 履歴の削除・全削除は、終わった試合だけを消す（進行中の行に finishedAt が混じっていても消さない）。 */
  historyDeleteKeepsActive: (db: string) =>
    withStore(db, async (store) => {
      const h = game('h');
      await store.saveSnapshot(h, -1);
      await store.finishSession(abort(h, 5), 0);
      await store.saveSnapshot(game('a'), -1);
      const row = await raw<Record<string, unknown>>(db, 'sessions', 'readonly', (s) => s.get('a'));
      await raw(db, 'sessions', 'readwrite', (s) => s.put({ ...row, finishedAt: 1 }));
      const deleteOne = await store.deleteHistory('a');
      const cleared = await store.clearHistory();
      const kept = (await raw<unknown>(db, 'sessions', 'readonly', (s) => s.get('a'))) !== undefined;
      const history = await store.listHistory();
      return { deleteOne, cleared, kept, history: history.kind === 'ok' ? history.entries.length : history, after: await summaryOf(store) };
    }),

  /**
   * 監査 2/3 Blocker 2・Major 4: 進行中の印や行が壊れていても、履歴の操作で進行中を消さず、確認した削除で解除できる。
   * (1) 印の sessionId が文字列でない → 読めない進行中。履歴の全削除は止める。削除は印だけを外す（行は残す）。
   * (2) 印は正しいが行の state が finished → 読めない進行中。削除は印だけを外し、終わった行は残す。
   */
  corruptActive: (db: string) =>
    withStore(db, async (store) => {
      const a = game('a');
      await store.saveSnapshot(a, -1);
      const row = await raw<Record<string, unknown>>(db, 'sessions', 'readonly', (s) => s.get('a'));
      await raw(db, 'sessions', 'readwrite', (s) => s.put({ ...row, state: 'finished', finishedAt: 1 }));
      await raw(db, 'meta', 'readwrite', (s) => s.put({ key: 'active', sessionId: ['a'] }));
      const badMeta = await store.loadActive();
      const clearWithBadMeta = await store.clearHistory();
      const keptAfterClear = (await raw<unknown>(db, 'sessions', 'readonly', (s) => s.get('a'))) !== undefined;
      const discardBadMeta = badMeta.kind === 'unreadable' ? await store.discardUnreadable(badMeta.sessionId, badMeta.revision) : null;
      const afterBadMeta = await store.loadActive();

      const b = game('b');
      await store.saveSnapshot(b, -1);
      const rowB = await raw<Record<string, unknown>>(db, 'sessions', 'readonly', (s) => s.get('b'));
      await raw(db, 'sessions', 'readwrite', (s) => s.put({ ...rowB, state: 'finished' }));
      const finishedRow = await store.loadActive();
      const discardFinishedRow = await store.discardUnreadable('b', 0);
      const keptB = (await raw<unknown>(db, 'sessions', 'readonly', (s) => s.get('b'))) !== undefined;
      return { badMeta, clearWithBadMeta, keptAfterClear, discardBadMeta, afterBadMeta, finishedRow, discardFinishedRow, keptB, after: await store.loadActive() };
    }),

  /**
   * 監査 3/3 Blocker 1: 主キーが配列 ["B"] の壊れた履歴と、正常な履歴 "B" が共存する。
   * 壊れた行を一覧で選んで操作しても正常な "B" を開かない・消さない。全削除は識別できない行を残す。
   */
  invalidKey: (db: string) =>
    withStore(db, async (store) => {
      const b = game('B');
      await store.saveSnapshot(b, -1);
      await store.finishSession(abort(b, 50), 0);
      const row = await raw<Record<string, unknown>>(db, 'sessions', 'readonly', (s) => s.get('B'));
      await raw(db, 'sessions', 'readwrite', (s) => s.put({ ...row, sessionId: ['B'], finishedAt: 1 }));
      const list = await store.listHistory();
      const entries = list.kind === 'ok' ? list.entries.map((e) => ({ sessionId: e.sessionId, summary: e.summary !== null })) : [];
      // 古い方（壊れた行）を一覧で選んだつもりで、その記録の id で詳細を開き削除する（識別できない記録は操作できない）
      const broken = list.kind === 'ok' ? list.entries[list.entries.length - 1] : null;
      const opened = broken?.sessionId != null ? (await store.loadHistory(broken.sessionId)).kind : 'disabled';
      const deleted = broken?.sessionId != null ? await store.deleteHistory(broken.sessionId) : 'disabled';
      const normalAfterDelete = (await raw<unknown>(db, 'sessions', 'readonly', (s) => s.get('B'))) !== undefined;
      const cleared = await store.clearHistory();
      const normalAfterClear = (await raw<unknown>(db, 'sessions', 'readonly', (s) => s.get('B'))) !== undefined;
      const brokenAfterClear = (await raw<unknown>(db, 'sessions', 'readonly', (s) => s.get(['B']))) !== undefined;
      return { entries, opened, deleted, normalAfterDelete, cleared, normalAfterClear, brokenAfterClear };
    }),

  /**
   * 監査 3/3 Blocker 2・Major 4: 読めない履歴（未知のスキーマ・不正なキー・明細の末尾の欠損）が最古にある状態で 100 件を超えても、
   * 自動整理は読める履歴だけを数えて古いものを消し、読めない行は残す。末尾の明細が欠けた履歴の詳細は読めない記録。
   */
  pruneKeepsUnreadable: (db: string) =>
    withStore(db, async (store) => {
      const exists = async (key: IDBValidKey) => (await raw<unknown>(db, 'sessions', 'readonly', (s) => s.get(key))) !== undefined;
      // 明細 2 件の中止の履歴 m（finishedAt 3）から、末尾の明細だけを消す
      let m = game('m');
      await store.saveSnapshot(m, -1);
      let revision = 0;
      for (let i = 0; i < 2; i += 1) {
        const c = confirmNext(m);
        const r = await store.commitVisit(c.session, c.record, revision);
        if (!r.ok) throw new Error(`commit ${i}: ${r.reason}`);
        revision = r.revision;
        m = c.session.status === 'leg-break' ? nextLeg(c.session) : c.session;
      }
      await store.finishSession(abort(m, 3), revision);
      await raw(db, 'visits', 'readwrite', (s) => s.delete('m:2'));
      const missingTail = (await store.loadHistory('m')).kind;
      // 未知のスキーマの履歴 u（finishedAt 1）と、不正なキー ["z"] の履歴（finishedAt 2）
      const u = game('u');
      await store.saveSnapshot(u, -1);
      await store.finishSession(abort(u, 1), 0);
      const rowU = await raw<Record<string, unknown>>(db, 'sessions', 'readonly', (s) => s.get('u'));
      await raw(db, 'sessions', 'readwrite', (s) => s.put({ ...rowU, session: { ...(rowU.session as object), schemaVersion: 99 } }));
      await raw(db, 'sessions', 'readwrite', (s) => s.put({ ...rowU, sessionId: ['z'], finishedAt: 2 }));
      for (let i = 0; i < CALLER_HISTORY_LIMIT; i += 1) {
        const h = game(`h${i}`);
        await store.saveSnapshot(h, -1);
        await store.finishSession(abort(h, 10 + i), 0);
      }
      const before = { m: await exists('m'), u: await exists('u'), z: await exists(['z']), h0: await exists('h0') };
      const n = game('n');
      await store.saveSnapshot(n, -1);
      const t0 = performance.now();
      const finished = await store.finishSession(abort(n, 500), 0);
      const pruneMs = performance.now() - t0;
      const after = { m: await exists('m'), u: await exists('u'), z: await exists(['z']), h0: await exists('h0'), h1: await exists('h1'), n: await exists('n') };
      const list = await store.listHistory();
      const t1 = performance.now();
      const cleared = await store.clearHistory();
      const clearMs = performance.now() - t1;
      const afterClear = { m: await exists('m'), u: await exists('u'), z: await exists(['z']), h1: await exists('h1') };
      return { missingTail, before, finished, after, listed: list.kind === 'ok' ? list.entries.length : -1, cleared, afterClear, pruneMs, clearMs };
    }),

  /**
   * Phase 4 監査 2/3 Major 3・Minor 1: 読めない履歴の索引値が極端に大きい（MAX_SAFE_INTEGER）状態で 101 件目を終えても、
   * いま終えた結果は残り、完了順で並ぶ。索引の値が無い終わった行（識別できる）は、一覧に読めない記録として出て全削除で消える。
   */
  orderKeyAndUnindexed: (db: string) =>
    withStore(db, async (store) => {
      const exists = async (key: IDBValidKey) => (await raw<unknown>(db, 'sessions', 'readonly', (s) => s.get(key))) !== undefined;
      const x = game('x');
      await store.saveSnapshot(x, -1);
      await store.finishSession(abort(x, 1), 0);
      const rowX = await raw<Record<string, unknown>>(db, 'sessions', 'readonly', (s) => s.get('x'));
      await raw(db, 'sessions', 'readwrite', (s) =>
        s.put({ ...rowX, session: { ...(rowX.session as object), schemaVersion: 99 }, finishedAt: Number.MAX_SAFE_INTEGER }),
      );
      for (let i = 0; i < CALLER_HISTORY_LIMIT; i += 1) {
        const id = `b${String(i).padStart(3, '0')}`;
        const b = game(id);
        await store.saveSnapshot(b, -1);
        await store.finishSession(abort(b, 10 + i), 0);
      }
      const n = game('a-new');
      await store.saveSnapshot(n, -1);
      const finished = await store.finishSession(abort(n, 500), 0);
      const kept = { new: await exists('a-new'), b000: await exists('b000'), b001: await exists('b001'), x: await exists('x') };
      const list = await store.listHistory();
      const firstIds = list.kind === 'ok' ? list.entries.slice(0, 2).map((e) => e.sessionId) : [];
      // 索引の値（finishedAt）を外した、識別できる終わった行
      const rowB = await raw<Record<string, unknown>>(db, 'sessions', 'readonly', (s) => s.get('b050'));
      const { finishedAt: _drop, ...unindexed } = rowB;
      void _drop;
      await raw(db, 'sessions', 'readwrite', (s) => s.put(unindexed));
      const listed = await store.listHistory();
      const unindexedEntry = listed.kind === 'ok' ? listed.entries.find((e) => e.sessionId === 'b050') ?? null : null;
      const cleared = await store.clearHistory();
      const afterClear = { b050: await exists('b050'), new: await exists('a-new'), x: await exists('x') };
      return { finished, kept, firstIds, unindexedEntry, cleared, afterClear };
    }),

  /**
   * Phase 4 例外措置 Major 4・5: 壊れた行の索引値が完了順の上限ちょうどでも、その後に終えた正常な履歴は完了順を保ち、
   * 直近 100 件の整理で新しい方を消さない（時計を戻した終了も含む）。要約の配列に空き要素がある行は読めない記録として数えず消さない。
   */
  orderSaturation: (db: string) =>
    withStore(db, async (store) => {
      const exists = async (key: IDBValidKey) => (await raw<unknown>(db, 'sessions', 'readonly', (s) => s.get(key))) !== undefined;
      const finish = async (id: string, at: number) => {
        const g = game(id);
        await store.saveSnapshot(g, -1);
        return store.finishSession(abort(g, at), 0);
      };
      await finish('x', 1);
      const rowX = await raw<Record<string, unknown>>(db, 'sessions', 'readonly', (s) => s.get('x'));
      const corruptX = { ...rowX, session: { ...(rowX.session as object), schemaVersion: 99 }, finishedAt: 8.64e15 };
      await raw(db, 'sessions', 'readwrite', (s) => s.put(corruptX));
      await finish('h', 2);
      const rowH = await raw<Record<string, unknown>>(db, 'sessions', 'readonly', (s) => s.get('h'));
      const holed: unknown[] = [];
      holed.length = 1; // 長さを保って要素だけが無い
      await raw(db, 'sessions', 'readwrite', (s) => s.put({ ...rowH, summary: { ...(rowH.summary as object), abilities: holed } }));
      // x は要約が正常なので一覧には要約つきで出る（開くと読めない記録。Phase 3 からの挙動）。比べるのは正常な履歴だけ
      const readableIds = async () => {
        const list = await store.listHistory();
        return list.kind === 'ok' ? list.entries.filter((e) => e.summary !== null && e.sessionId !== 'x').map((e) => e.sessionId) : [];
      };
      await finish('z00', 10);
      await finish('a01', 11);
      const early = await readableIds();
      for (let i = 0; i < CALLER_HISTORY_LIMIT - 2; i += 1) await finish(`b${String(i).padStart(3, '0')}`, 20 + i);
      const back = await finish('c-back', 5); // 端末の時計を戻して終えた
      const kept = { z00: await exists('z00'), a01: await exists('a01'), b000: await exists('b000'), back: await exists('c-back'), x: await exists('x'), h: await exists('h') };
      const ids = await readableIds();
      const list = await store.listHistory();
      const entries = list.kind === 'ok' ? list.entries : [];
      const xAfter = await raw<Record<string, unknown>>(db, 'sessions', 'readonly', (s) => s.get('x'));
      return {
        back,
        early,
        kept,
        readable: { count: ids.length, first: ids.slice(0, 2), last: ids[ids.length - 1] },
        h: entries.find((e) => e.sessionId === 'h') ?? null,
        backShownAt: entries.find((e) => e.sessionId === 'c-back')?.summary?.finishedAt ?? null,
        xUntouched: JSON.stringify(xAfter) === JSON.stringify(corruptX),
      };
    }),

  /** 監査 3/3 Major 1・Minor 3: 開いた後に中身が変わった進行中を、通常の保存・確定・終了・破棄で書き換えない。"corrupt" も普通の id。 */
  tamperedActive: (db: string) =>
    withStore(db, async (store) => {
      const a = game('a');
      await store.saveSnapshot(a, -1); // このタブが revision 0 を開いている
      const row = await raw<Record<string, unknown>>(db, 'sessions', 'readonly', (s) => s.get('a'));
      const session = row.session as Record<string, unknown>;
      const results: Record<string, unknown> = {};
      for (const [name, changed] of [
        ['sessionId', { ...session, sessionId: 'y' }],
        ['schemaVersion', { ...session, schemaVersion: 99 }],
        ['modelVersion', { ...session, modelVersion: 'old-model' }],
      ] as const) {
        await raw(db, 'sessions', 'readwrite', (s) => s.put({ ...row, session: changed }));
        const c = confirmNext(a);
        results[name] = {
          snapshot: await store.saveSnapshot(a, 0),
          commit: await store.commitVisit(c.session, c.record, 0),
          finish: await store.finishSession(abort(a, 5), 0),
          discard: await store.discardActive('a', 0),
          unchanged: JSON.stringify((await raw<Record<string, unknown>>(db, 'sessions', 'readonly', (s) => s.get('a'))).session) === JSON.stringify(changed),
          visit: (await raw<unknown>(db, 'visits', 'readonly', (s) => s.get('a:1'))) !== undefined,
        };
      }
      await raw(db, 'sessions', 'readwrite', (s) => s.delete('a'));
      await raw(db, 'meta', 'readwrite', (s) => s.delete('active'));
      const createCorrupt = await store.saveSnapshot(game('corrupt'), -1);
      const loaded = await store.loadActive();
      const discardCorrupt = await store.discardActive('corrupt', 0);
      const corruptRowLeft = (await raw<unknown>(db, 'sessions', 'readonly', (s) => s.get('corrupt'))) !== undefined;
      await raw(db, 'sessions', 'readwrite', (s) => s.delete('corrupt'));
      await raw(db, 'meta', 'readwrite', (s) => s.delete('active'));
      const emptyId = await store.saveSnapshot(game(''), -1);
      return {
        results,
        createCorrupt,
        loaded: loaded.kind === 'ok' ? { kind: 'ok', sessionId: loaded.session.sessionId } : loaded,
        discardCorrupt,
        corruptRowLeft,
        emptyId,
      };
    }),

  /** A4・A5: 2 つの接続（別のタブと同じ）から同じ revision で書くと、後の方は conflict。同時に書いても 1 つだけ通る。 */
  twoConnections: (db: string) =>
    withStore(db, async (first) => {
      const second = new IndexedDbCallerStore(db);
      try {
        const a = game('a');
        await first.saveSnapshot(a, -1);
        const both = await Promise.all([first.saveSnapshot(a, 0), second.saveSnapshot(a, 0)]);
        const loaded = await second.loadActive();
        const stale = await first.discardActive('a', 0);
        const finishStale = await second.finishSession(abort(a, 1), 0);
        return { both, revision: loaded.kind === 'ok' ? loaded.session.revision : loaded, stale, finishStale, after: await summaryOf(first) };
      } finally {
        await second.close();
      }
    }),

  /** A3: 容量超過は quota として返し、何も書かない（呼び出し側が CDP で上限を下げてから呼ぶ）。 */
  quota: (db: string) =>
    withStore(db, async (store) => {
      const a = game('a');
      const big = { ...a, padding: 'x'.repeat(4 * 1024 * 1024) } as CallerSession;
      const result = await store.saveSnapshot(big, -1);
      return { result, after: await store.loadActive() };
    }),

  /** A3: IndexedDB が無い環境では unavailable（保存済みと扱わない）。 */
  unavailable: async () => {
    const store = new IndexedDbCallerStore('caller-none', () => undefined);
    return { save: await store.saveSnapshot(game('a'), -1), load: await store.loadActive() };
  },

  /** 別のタブが版を上げようとしたとき、こちらの接続が邪魔をしない（閉じて譲る）。 */
  versionChange: (db: string) =>
    withStore(db, async (store) => {
      await store.saveSnapshot(game('a'), -1);
      const upgraded = await new Promise<string>((resolve) => {
        const r = indexedDB.open(db, 2);
        r.onsuccess = () => {
          r.result.close();
          resolve('opened');
        };
        r.onblocked = () => resolve('blocked');
        r.onerror = () => resolve('error');
      });
      return { upgraded, after: await store.loadActive() };
    }),

  /** A14: 長い試合の snapshot の大きさ・確定の書込み時間・履歴 100 件の一覧の時間と保存量。 */
  measure: (db: string, visits: number) =>
    withStore(db, async (store) => {
      // 長い試合: いちばん低い実力の 2 人・Bo9（完了まで、または visits 件まで）
      const low = CALLER_PRESETS[0];
      const ability = { first9: low.first9, average: low.average };
      const settings = { ...CONTRACT_SETTINGS, players: 2 as const, bestOf: 9 as const, abilities: [ability, ability], presetIds: [low.id, low.id] };
      let s = beginVisit(createSession(settings, 11, 'm', 0));
      await store.saveSnapshot(s, -1);
      let revision = 0;
      const commitMs: number[] = [];
      for (let i = 0; i < visits && s.status !== 'complete'; i += 1) {
        if (s.status === 'leg-break') s = nextLeg(s);
        if (s.status === 'long-leg-check') s = continueLongLeg(s);
        const c = confirmNext(s.pending ? s : beginVisit(s));
        const t0 = performance.now();
        const r = await store.commitVisit(c.session, c.record, revision);
        commitMs.push(performance.now() - t0);
        if (!r.ok) throw new Error(`commit ${i}: ${r.reason}`);
        revision = r.revision;
        s = c.session;
      }
      const snapshotBytes = new Blob([JSON.stringify(s)]).size;
      const finished = await store.finishSession(s.status === 'complete' ? s : abort(s, 1), revision);
      if (!finished.ok) throw new Error(`finish: ${finished.reason}`);
      const t1 = performance.now();
      for (let i = 0; i < CALLER_HISTORY_LIMIT; i += 1) {
        const h = game(`h${i}`);
        await store.saveSnapshot(h, -1);
        await store.finishSession(abort(h, 10 + i), 0);
      }
      const finishAllMs = performance.now() - t1;
      const t2 = performance.now();
      const list = await store.listHistory();
      const listMs = performance.now() - t2;
      const estimate = await navigator.storage?.estimate?.();
      commitMs.sort((x, y) => x - y);
      return {
        visits: commitMs.length,
        snapshotBytes,
        commitMedianMs: commitMs[commitMs.length >> 1],
        commitMaxMs: commitMs[commitMs.length - 1],
        finishMeanMs: finishAllMs / CALLER_HISTORY_LIMIT,
        listMs,
        listed: list.kind === 'ok' ? list.entries.length : -1,
        usageBytes: estimate?.usage ?? null,
      };
    }),

  /**
   * Phase 4: アプリの保存先（CALLER_DB_NAME）へ、長い試合の終わった履歴を count 件入れる（消さずに足す）。
   * 1 件はいちばん低い実力の 2 人・Bo9 を visits 件まで実際に確定して作り（その件数まで決着しない乱数の種を使う）、残りはその行と明細を別の id で複製する。
   */
  seedLongHistories: async (count: number, visits: number) => {
    const store = new IndexedDbCallerStore(CALLER_DB_NAME);
    const low = CALLER_PRESETS[0];
    const ability = { first9: low.first9, average: low.average };
    const settings = { ...CONTRACT_SETTINGS, players: 2 as const, bestOf: 9 as const, abilities: [ability, ability], presetIds: [low.id, low.id] };
    let s = beginVisit(createSession(settings, 23, 'seed', 0));
    let made = 0;
    try {
      await store.saveSnapshot(s, -1);
      let revision = 0;
      while (made < visits && s.status !== 'complete') {
        if (s.status === 'leg-break') s = nextLeg(s);
        if (s.status === 'long-leg-check') s = continueLongLeg(s);
        const c = confirmNext(s.pending ? s : beginVisit(s));
        const r = await store.commitVisit(c.session, c.record, revision);
        if (!r.ok) throw new Error(`commit ${made}: ${r.reason}`);
        revision = r.revision;
        made += 1;
        s = c.session;
      }
      const f = await store.finishSession(s.status === 'complete' ? s : abort(s, 1), revision);
      if (!f.ok) throw new Error(`finish: ${f.reason}`);
    } finally {
      await store.close();
    }
    const row = await raw<Record<string, unknown>>(CALLER_DB_NAME, 'sessions', 'readonly', (st) => st.get('seed'));
    const vs = await raw<Record<string, unknown>[]>(CALLER_DB_NAME, 'visits', 'readonly', (st) => st.index('sessionId').getAll('seed'));
    const conn = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(CALLER_DB_NAME);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      for (let i = 1; i < count; i += 1) {
        const id = `seed${i}`;
        // 値だけを付け替える（キー名、たとえば試合の乱数の種 `seed` には触れない）
        const swap = (o: unknown) =>
          JSON.parse(JSON.stringify(o), (_key, v: unknown) => (v === 'seed' ? id : typeof v === 'string' && v.startsWith('seed:') ? id + v.slice(4) : v)) as Record<string, unknown>;
        await new Promise<void>((resolve, reject) => {
          const tx = conn.transaction(['sessions', 'visits'], 'readwrite');
          tx.objectStore('sessions').put({ ...swap(row), finishedAt: 100 + i });
          for (const v of vs) tx.objectStore('visits').put(swap(v));
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
        });
      }
    } finally {
      conn.close();
    }
    // 複製が元と同じく読める履歴であること
    const check = new IndexedDbCallerStore(CALLER_DB_NAME);
    let cloneReadable: string;
    try {
      cloneReadable = (await check.loadHistory('seed1')).kind;
    } finally {
      await check.close();
    }
    return { visits: made, histories: count, visitRows: made * count, cloneReadable };
  },
};

declare global {
  interface Window {
    callerStoreHarness: typeof harness;
  }
}

window.callerStoreHarness = harness;
