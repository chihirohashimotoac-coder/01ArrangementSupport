/**
 * CALLER の保存ライフサイクル（Phase 2 の Codex 監査 3/3 の残存指摘 Major 1〜4 の再現と、関連する競合）。
 * - 書込みは積んだ時点の試合に束縛し、手放した試合の遅れた保存で新しい試合や保存先を変えない。
 * - 破棄の失敗は成功と扱わず、元の試合と保存情報を残す。
 * - 再試行は列が全部終わるまで進行を止める。
 * - 保存先は sessionId と revision の両方で照合する（同じ保存先を複数の進行役で共有しても上書きしない）。
 * 保存先の応答は手で開閉する保留（Promise）で制御し、実時間の待ちは使わない。
 */
import { describe, expect, it } from 'vitest';
import { CALLER_PRESETS } from './ability';
import type { CallerSettings, CallerStore } from './contract';
import { CallerController, type CallerInput } from './controller';
import { MemoryCallerStore } from '../../storage/callerMemoryStore';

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

/** 保存の列が空になるまで待つ。 */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

type Method = 'saveSnapshot' | 'commitVisit' | 'finishSession' | 'discardActive';

/** 保存先のメソッドの nth 回目（1 始まり）の呼出しを、open するまで保留させる。 */
function holdCall(store: MemoryCallerStore, method: Method, nth = 1) {
  const original = (store[method] as (...args: unknown[]) => ReturnType<CallerStore[Method]>).bind(store);
  let calls = 0;
  let release: (() => void) | null = null;
  (store as unknown as Record<Method, unknown>)[method] = async (...args: unknown[]) => {
    calls += 1;
    if (calls === nth) await new Promise<void>((resolve) => (release = resolve));
    return original(...args);
  };
  return {
    open: () => release!(),
    get calls() {
      return calls;
    },
  };
}

describe('CALLER の保存ライフサイクル', () => {
  describe('Major 1: 保存せずに続けた試合の破棄', () => {
    it('破棄の保存に失敗したら成功と扱わず、元の試合と保存情報を残す（再試行かやめるを選べ、未解決の間は新しく始めない）', async () => {
      const store = new MemoryCallerStore();
      const c = new CallerController(store, () => 0);
      await c.start(SETTINGS, 7, 's1');
      store.fail = 'quota';
      c.pause();
      await flush();
      c.continueUnsaved();
      expect(c.getState().unsaved).toBe(true);
      store.fail = 'denied';
      expect(await c.discard()).toBe(false);
      expect(c.getState().session!.sessionId).toBe('s1');
      expect(c.getState().failure).toBe('denied');
      expect(c.getState().failedDiscard).toBe(true);
      expect(store.active!.sessionId).toBe('s1');
      c.continueUnsaved(); // 破棄の失敗では選べない
      expect(c.getState().failure).toBe('denied');
      // やめると、保存せずに続けている元の試合に戻る（保存先の古い snapshot もそのまま）。
      c.cancel();
      expect(c.getState().failure).toBeNull();
      expect(c.getState().unsaved).toBe(true);
      expect(c.getState().session!.status).toBe('paused');
      expect(store.active!.sessionId).toBe('s1');
      // もう一度破棄して失敗 → 再試行で破棄できたら、同じタブで新しく始められる。
      store.fail = 'denied';
      expect(await c.discard()).toBe(false);
      expect(await c.retry()).toBe(true);
      expect(c.getState().session).toBeNull();
      expect(store.active).toBeNull();
      expect(await c.start(SETTINGS, 8, 's2')).toBe(true);
      expect(store.active!.sessionId).toBe('s2');
    });

    it('保存せずに終えた試合から設定へ戻るときも、古い snapshot の破棄を待ち、失敗したら戻らず新しく始めない', async () => {
      const store = new MemoryCallerStore();
      const c = new CallerController(store, () => 0);
      await c.start(SETTINGS, 7, 's1');
      store.fail = 'quota';
      c.pause();
      await flush();
      c.continueUnsaved();
      expect(await c.abort()).toBe(true);
      expect(c.getState().finished).toBe(true);
      store.fail = 'denied';
      expect(await c.close()).toBe(false);
      expect(c.getState().session!.sessionId).toBe('s1');
      expect(c.getState().session!.status).toBe('aborted');
      expect(c.getState().failure).toBe('denied');
      expect(c.getState().failedDiscard).toBe(true);
      expect(store.active!.sessionId).toBe('s1');
      expect(await c.start(SETTINGS, 8, 's2')).toBe(false);
      expect(c.getState().session!.sessionId).toBe('s1');
      expect(await c.retry()).toBe(true);
      expect(c.getState().session).toBeNull();
      expect(store.active).toBeNull();
      expect(await c.start(SETTINGS, 8, 's2')).toBe(true);
    });

    it('保存せずに続けたが一度も保存していない試合（開始の保存から失敗）は、保存先に触れずに手放す', async () => {
      const store = new MemoryCallerStore();
      const c = new CallerController(store, () => 0);
      store.fail = 'quota';
      expect(await c.start(SETTINGS, 7, 's1')).toBe(false);
      c.continueUnsaved();
      const writes = store.writes;
      expect(await c.discard()).toBe(true);
      expect(store.writes).toBe(writes);
      expect(await c.start(SETTINGS, 8, 's2')).toBe(true);
    });
  });

  describe('Major 2: 書込みを積んだ時点の試合に束縛する', () => {
    it('中止（破棄）の保存を待つ間にタブを隠しても、破棄した試合の snapshot を書き戻さない', async () => {
      const store = new MemoryCallerStore();
      const discard = holdCall(store, 'discardActive');
      const c = new CallerController(store, () => 0);
      await c.start(SETTINGS, 7, 's1');
      store.fail = 'quota';
      c.next();
      await flush();
      expect(c.getState().failure).toBe('quota');
      const abandoning = c.abandon();
      await flush();
      c.pause(); // 破棄の保存を待つ間にタブを隠した
      discard.open();
      expect(await abandoning).toBe(true);
      await flush();
      expect(c.getState().session).toBeNull();
      expect(c.getState().failure).toBeNull();
      expect(store.active).toBeNull();
    });

    it('試合 A の破棄の直後に試合 B を始めても、A の遅れた保存は B にも保存先にも作用しない', async () => {
      const store = new MemoryCallerStore();
      const discard = holdCall(store, 'discardActive');
      const c = new CallerController(store, () => 0);
      await c.start(SETTINGS, 7, 's1');
      const discarding = c.discard();
      const startedB = discarding.then(() => c.start(SETTINGS, 8, 's2'));
      c.pause(); // A の破棄の保存を待つ間に積まれた A の保存
      await flush();
      discard.open();
      expect(await startedB).toBe(true);
      await flush();
      expect(c.getState().session!.sessionId).toBe('s2');
      expect(c.getState().session!.status).toBe('active');
      expect(c.getState().failure).toBeNull();
      expect(store.active!.sessionId).toBe('s2');
      expect(store.active!.status).toBe('active');
      expect(store.active!.revision).toBe(0); // B の開始の保存だけ
    });

    it('試合 A の破棄の保存が失敗したら、破棄を待つ間に積まれた A の保存は失わずに残る', async () => {
      const store = new MemoryCallerStore();
      const c = new CallerController(store, () => 0);
      await c.start(SETTINGS, 7, 's1');
      store.fail = 'quota';
      const discarding = c.discard();
      c.pause();
      expect(await discarding).toBe(false);
      await flush();
      expect(c.getState().failedDiscard).toBe(true);
      c.cancel(); // やめる: 破棄しない。積まれていた中断の保存は再試行で書く
      expect(c.getState().failure).toBe('quota');
      expect(await c.retry()).toBe(true);
      expect(c.getState().session!.status).toBe('paused');
      expect(store.active!.status).toBe('paused');
    });
  });

  describe('Major 3: 再試行は列が全部終わるまで進行を止める', () => {
    it('複数の保存の失敗を再試行して最初の 1 件だけ成功した時点では、busy を解かず再開も受け付けない', async () => {
      const store = new MemoryCallerStore();
      const c = new CallerController(store, () => 0);
      store.fail = 'quota';
      expect(await c.start(SETTINGS, 7, 's1')).toBe(false);
      c.pause(); // 失敗中に積まれた中断の保存
      await flush();
      const second = holdCall(store, 'saveSnapshot', 2); // 再試行の 2 件目（中断の保存）を保留
      const retrying = c.retry();
      await flush();
      expect(second.calls).toBe(2);
      expect(c.getState().busy).toBe(true);
      c.resume(); // 再試行の途中の再開は受け付けない
      expect(c.getState().session!.status).toBe('paused');
      second.open();
      expect(await retrying).toBe(true);
      expect(c.getState().busy).toBe(false);
      expect(store.active!.status).toBe('paused');
      c.resume();
      expect(c.getState().session!.status).toBe('active');
    });

    it('再試行の途中で失敗したら、失敗の表示に戻り、まだ書いていない保存を残して再試行できる', async () => {
      const store = new MemoryCallerStore();
      const c = new CallerController(store, () => 0);
      store.fail = 'quota';
      expect(await c.start(SETTINGS, 7, 's1')).toBe(false);
      c.pause();
      await flush();
      const save = store.saveSnapshot.bind(store);
      let calls = 0;
      store.saveSnapshot = async (...args) => {
        calls += 1;
        if (calls === 2) store.fail = 'unavailable'; // 再試行の 2 件目だけ失敗させる
        return save(...args);
      };
      expect(await c.retry()).toBe(false);
      expect(c.getState().failure).toBe('unavailable');
      expect(c.getState().busy).toBe(false);
      expect(store.active!.revision).toBe(0); // 1 件目（開始。書くのはその時点の最新）だけ書けている
      c.resume(); // 失敗の表示中は再開しない
      expect(c.getState().session!.status).toBe('paused');
      expect(await c.retry()).toBe(true);
      expect(c.getState().busy).toBe(false);
      expect(store.active!.revision).toBe(1);
      expect(store.active!.status).toBe('paused');
    });
    it('再試行の途中の失敗で持ち越した保存が、次の再試行の途中で完了しても busy を解かない（再々試行）', async () => {
      const store = new MemoryCallerStore();
      const c = new CallerController(store, () => 0);
      await c.start(SETTINGS, 7, 's1');
      c.next();
      await flush();
      const id = c.getState().session!.pending!.visitId;
      while (c.getState().session!.pending!.stage === 'revealing') c.reveal(id, c.getState().session!.pending!.revealed);
      await flush();
      // 回答中の保存を 3 件続けて積み、先頭を失敗させる（2・3 件目は失敗中として列に残る）。
      store.fail = 'quota';
      c.submit(id, 'score', { kind: 'text', text: '' });
      c.submit(id, 'score', { kind: 'text', text: 'x' });
      c.submit(id, 'score', { kind: 'text', text: '' });
      await flush();
      expect(c.getState().failure).toBe('quota');
      // 再試行: 1 件目は成功、2 件目は失敗 → 3 件目（この再試行の末尾）は失敗中として持ち越す。
      const save = store.saveSnapshot.bind(store);
      let calls = 0;
      store.saveSnapshot = async (...args) => {
        calls += 1;
        if (calls === 2) store.fail = 'unavailable';
        return save(...args);
      };
      expect(await c.retry()).toBe(false);
      expect(c.getState().failure).toBe('unavailable');
      c.pause(); // 追加の中断の保存（失敗中なので列の末尾へ）
      await flush();
      // 再々試行: 持ち越した前回の末尾が成功した時点で、後ろの中断の保存はまだ保留中。
      store.saveSnapshot = save;
      const pauseSave = holdCall(store, 'saveSnapshot', 3);
      const again = c.retry();
      await flush();
      expect(pauseSave.calls).toBe(3);
      expect(c.getState().busy).toBe(true);
      c.resume();
      expect(c.getState().session!.status).toBe('paused');
      pauseSave.open();
      expect(await again).toBe(true);
      expect(c.getState().busy).toBe(false);
      expect(store.active!.status).toBe('paused');
    });
  });

  describe('Major 4: 保存先は sessionId と revision の両方で照合する', () => {
    it('同じ保存先を共有する別の進行役が始めた試合（同じ revision）を、古い試合の保存で上書きしない', async () => {
      const store = new MemoryCallerStore();
      const a = new CallerController(store, () => 0);
      await a.start(SETTINGS, 7, 's1');
      expect((await store.discardActive('s1', 0)).ok).toBe(true); // 別のタブが s1 を破棄した
      const b = new CallerController(store, () => 0);
      expect(await b.start(SETTINGS, 8, 's2')).toBe(true);
      expect(store.active!.revision).toBe(0);
      a.pause();
      await flush();
      expect(a.getState().failure).toBe('conflict');
      expect(store.active!.sessionId).toBe('s2');
      expect(store.active!.status).toBe('active');
      b.pause();
      await flush();
      expect(b.getState().failure).toBeNull();
      expect(store.active!.status).toBe('paused');
      expect(store.active!.revision).toBe(1);
    });

    it('別の試合が進行中の保存先へ、古い試合の終了を書いても相手の進行中を消さない', async () => {
      const store = new MemoryCallerStore();
      const a = new CallerController(store, () => 0);
      await a.start(SETTINGS, 7, 's1');
      expect((await store.discardActive('s1', 0)).ok).toBe(true);
      const b = new CallerController(store, () => 0);
      await b.start(SETTINGS, 8, 's2');
      expect(await a.abort()).toBe(false);
      expect(a.getState().failure).toBe('conflict');
      expect(store.active!.sessionId).toBe('s2');
      expect(store.history.has('s1')).toBe(false);
    });
  });
  describe('Minor 1: チェックポイントは最後の保存要求から 1 秒の期限', () => {
    it('不均等な tick でも期限までの残りを返し、期限ちょうどの tick で保存を要求する。中断・終了・破棄では期限を持たない', async () => {
      const store = new MemoryCallerStore();
      const c = new CallerController(store, () => 0);
      await c.start(SETTINGS, 7, 's1');
      expect(c.checkpointDueIn()).toBeNull(); // ビジットの開始前
      c.next();
      await flush();
      const id = c.getState().session!.pending!.visitId;
      while (c.getState().session!.pending!.stage === 'revealing') c.reveal(id, c.getState().session!.pending!.revealed);
      await flush();
      const writes = store.writes;
      for (const ms of [249, 250, 250, 250]) c.tick(ms);
      expect(c.checkpointDueIn()).toBe(1);
      expect(store.writes).toBe(writes);
      c.tick(1);
      await flush();
      expect(store.writes).toBe(writes + 1);
      expect(store.active!.pending!.elapsedMs).toBe(1000);
      expect(c.checkpointDueIn()).toBe(1000);
      c.tick(300);
      c.pause();
      expect(c.checkpointDueIn()).toBeNull();
      await flush();
      c.resume();
      expect(c.checkpointDueIn()).toBeNull(); // 再開の保存（照合）が通るまでは時計を止める
      await flush();
      expect(c.checkpointDueIn()).toBe(1000); // 再開の保存が最後のチェックポイント
      await c.abort();
      expect(c.checkpointDueIn()).toBeNull();
      expect(await c.close()).toBe(true);
      expect(c.checkpointDueIn()).toBeNull();
    });
  });
  describe('Ponytail レビュー指摘 1: 再試行の後ろに積まれた終了の保存', () => {
    it('最後のビジットの確定を再試行した直後、終了の保存が終わるまで結果から設定へ戻れない', async () => {
      const store = new MemoryCallerStore();
      const c = new CallerController(store, () => 0);
      await c.start(SETTINGS, 7, 's1');
      const answers = (): Array<['score' | 'remaining', CallerInput]> => {
        const v = c.getState().session!.pending!.visit;
        if (v.result === 'bust') return [['score', { kind: 'bust' }]];
        if (v.result === 'checkout') return [['score', { kind: 'game-shot' }]];
        return [['score', { kind: 'text', text: String(v.scored) }], ['remaining', { kind: 'text', text: String(v.remainingAfter) }]];
      };
      for (let i = 0; i < 400; i += 1) {
        if (c.getState().session!.status === 'long-leg-check') c.continueLongLeg();
        c.next();
        await flush();
        const id = c.getState().session!.pending!.visitId;
        while (c.getState().session!.pending!.stage === 'revealing') c.reveal(id, c.getState().session!.pending!.revealed);
        const last = c.getState().session!.pending!.visit.result === 'checkout';
        for (const [stage, input] of answers()) c.submit(id, stage, input);
        await flush();
        if (last) {
          store.fail = 'quota';
          expect(await c.confirm(id)).toBe(false);
          break;
        }
        await c.confirm(id);
        c.release(id);
      }
      c.pause(); // 確定の失敗の表示中にタブを隠した（中断の保存が確定の後ろに積まれる）
      await flush();
      const finish = holdCall(store, 'finishSession');
      const retrying = c.retry();
      let settled = false;
      void retrying.then(() => (settled = true));
      await flush();
      expect(c.isOver()).toBe(true);
      expect(c.getState().finished).toBe(false);
      // Phase 3 監査 1/3 Minor 1: 列の末尾（中断の保存）が先に終わっても、終了の保存まで busy を保ち、再試行も完了としない
      expect(c.getState().busy).toBe(true);
      expect(settled).toBe(false);
      expect(await c.close()).toBe(false); // 終了の保存の途中は戻れない
      finish.open();
      await retrying;
      await flush();
      expect(c.getState().finished).toBe(true);
      expect(store.history.has('s1')).toBe(true);
      expect(store.active).toBeNull();
      expect(await c.close()).toBe(true);
    });
  });
});
