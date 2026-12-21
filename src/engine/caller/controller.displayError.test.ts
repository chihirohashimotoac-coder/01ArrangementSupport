/**
 * 着弾の表示位置を割り当てられないとき（R08 の安全停止）の進行役。表示位置の割当だけを失敗させる。
 */
import { describe, expect, it, vi } from 'vitest';
import { CALLER_PRESETS } from './ability';
import type { CallerSettings } from './contract';
import { CallerController } from './controller';
import { CallerDisplayError } from './displayPlacement';
import { MemoryCallerStore } from '../../storage/callerMemoryStore';

vi.mock('./displayPlacement', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./displayPlacement')>();
  return {
    ...actual,
    assignDisplay: (darts: ReadonlyArray<{ readonly region: string | null }>) => {
      throw new actual.CallerDisplayError(darts.map((d) => d.region));
    },
  };
});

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

describe('表示位置を割り当てられないとき', () => {
  it('描画を止めて中断し、再開はできない。中止すると表示の停止を解いて結果（履歴への中止）へ進む', async () => {
    expect(new CallerDisplayError(['T6'])).toBeInstanceOf(Error);
    const store = new MemoryCallerStore();
    const c = new CallerController(store, () => 0);
    await c.start(SETTINGS, 7, 's1');
    c.next();
    expect(c.getState().displayError).not.toBeNull();
    expect(c.getState().session!.status).toBe('paused');
    expect(c.getState().session!.pending).toBeNull();
    c.resume();
    expect(c.getState().session!.status).toBe('paused');
    expect(await c.abort()).toBe(true);
    expect(c.getState().displayError).toBeNull();
    expect(c.getState().session!.status).toBe('aborted');
    expect(c.getState().finished).toBe(true);
    expect(store.history.get('s1')!.session.status).toBe('aborted');
    expect(await c.close()).toBe(true);
  });
});
