/**
 * Service Worker の登録（Phase 4 監査 2/3 Major 1）。
 * 別のタブで更新が適用された（このタブを新しい Service Worker が制御し始めた）ときは、勝手に読み込み直さない。
 * このタブで「更新」を押して適用したときだけ読み込み直す。別のタブ由来なら、更新のお知らせを出して確認を経る。
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyPendingUpdate, getUpdateState, resetUpdateStore } from './updateStore';

const captured = vi.hoisted(() => ({ options: null as null | Record<string, (() => void) | boolean | undefined>, update: vi.fn() }));
vi.mock('virtual:pwa-register', () => ({
  registerSW: (options: Record<string, (() => void) | boolean | undefined>) => {
    captured.options = options;
    return captured.update;
  },
}));

const reload = vi.fn();
beforeEach(() => {
  vi.stubEnv('DEV', false);
  Object.defineProperty(navigator, 'serviceWorker', { value: {}, configurable: true });
  vi.stubGlobal('location', { ...window.location, reload });
  captured.options = null;
  captured.update.mockReset();
  reload.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetUpdateStore();
});

async function register() {
  const { registerServiceWorker } = await import('./registerServiceWorker');
  registerServiceWorker();
  await vi.waitFor(() => expect(captured.options).not.toBeNull());
  return captured.options!;
}

it('別のタブで適用された更新では読み込み直さず、このタブのお知らせから確認を経て読み込み直す', async () => {
  const options = await register();
  (options.onNeedRefresh as () => void)();
  expect(typeof options.onNeedReload).toBe('function');
  (options.onNeedReload as () => void)(); // 別のタブが skipWaiting した → このタブも新しい Service Worker の制御下に入った
  expect(reload).not.toHaveBeenCalled();
  expect(getUpdateState()).toBe('available');
  applyPendingUpdate(); // このタブで「更新」を押した（確認は UpdateBanner が出す）
  expect(reload).toHaveBeenCalledTimes(1);
  expect(captured.update).not.toHaveBeenCalled(); // 既に有効なので skipWaiting は送らない
});

it('このタブで「更新」を押して適用したときは、制御が移ったら読み込み直す', async () => {
  const options = await register();
  (options.onNeedRefresh as () => void)();
  applyPendingUpdate();
  expect(captured.update).toHaveBeenCalledWith(true);
  (options.onNeedReload as () => void)();
  expect(reload).toHaveBeenCalledTimes(1);
});
