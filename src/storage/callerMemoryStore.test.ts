import { MemoryCallerStore } from './callerMemoryStore';
import { describeCallerStoreContract } from './callerStoreContract';

describeCallerStoreContract('メモリ実装', () => new MemoryCallerStore());

import { describe, expect, it } from 'vitest';
import { CALLER_HISTORY_LIMIT } from '../engine/caller/contract';
import { abort } from '../engine/caller/session';
import { game } from './callerStoreContractCases';

describe('メモリ実装: 完了順の上限と要約の検証（Phase 4 例外措置 Major 4・5。IndexedDB 実装は e2e/caller-store.spec.ts）', () => {
  it('完了順の上限ちょうどの壊れた記録があっても、正常な履歴は完了順を保ち、整理で新しい方を消さない。要約に空き要素のある記録は数えず消さない', async () => {
    const store = new MemoryCallerStore();
    const finish = async (id: string, at: number) => {
      const g = game(id);
      await store.saveSnapshot(g, -1);
      return store.finishSession(abort(g, at), 0);
    };
    await finish('x', 1);
    const x = store.history.get('x')!;
    store.history.set('x', { ...x, session: { ...x.session, schemaVersion: 99 } as unknown as typeof x.session, order: 8.64e15 });
    await finish('h', 2);
    const h = store.history.get('h')!;
    const holed: { first9: number; average: number }[] = [];
    holed.length = 1;
    store.history.set('h', { ...h, summary: { ...h.summary, abilities: holed } });
    // x は要約が正常なので一覧には要約つきで出る（開くと読めない記録。Phase 3 からの挙動）。比べるのは正常な履歴だけ
    const readableIds = async () => {
      const list = await store.listHistory();
      return list.kind === 'ok' ? list.entries.filter((e) => e.summary !== null && e.sessionId !== 'x').map((e) => e.sessionId) : [];
    };
    await finish('z00', 10);
    await finish('a01', 11);
    expect(await readableIds()).toEqual(['a01', 'z00']);
    for (let i = 0; i < CALLER_HISTORY_LIMIT - 2; i += 1) await finish(`b${String(i).padStart(3, '0')}`, 20 + i);
    expect(await finish('c-back', 5)).toEqual({ ok: true, revision: 1 });
    expect([...store.history.keys()].filter((k) => ['z00', 'a01', 'b000', 'c-back', 'x', 'h'].includes(k)).sort()).toEqual(['a01', 'b000', 'c-back', 'h', 'x']);
    const ids = await readableIds();
    expect({ count: ids.length, first: ids.slice(0, 2), last: ids[ids.length - 1] }).toEqual({ count: 100, first: ['c-back', 'b097'], last: 'a01' });
    const list = await store.listHistory();
    expect(list.kind === 'ok' && list.entries.find((e) => e.sessionId === 'h')).toEqual({ sessionId: 'h', summary: null });
    expect(store.history.get('x')!.order).toBe(8.64e15);
  });
});
