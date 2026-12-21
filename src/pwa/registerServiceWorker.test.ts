/**
 * Service Worker の登録（Phase 4 監査 2/3 Major 1・例外措置 Major 1）。
 * 別のタブで更新が適用された（このタブを新しい Service Worker が制御し始めた）ときは、勝手に読み込み直さない。
 * このタブで「更新」を押して適用したときだけ読み込み直す。別のタブ由来なら、更新のお知らせを出して確認を経る。
 * 制御の切替は controllerchange で見る（プラグインの onNeedReload は、登録時に制御が無かったタブでは呼ばれない）。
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
/** navigator.serviceWorker の代わり。controller を変えて change() を呼ぶと controllerchange を送る。 */
function container(controller: object | null) {
  const listeners: Array<() => void> = [];
  const c = {
    controller,
    addEventListener: (type: string, fn: () => void) => {
      if (type === 'controllerchange') listeners.push(fn);
    },
    change(next: object) {
      c.controller = next;
      for (const fn of listeners) fn();
    },
  };
  Object.defineProperty(navigator, 'serviceWorker', { value: c, configurable: true });
  return c;
}
beforeEach(() => {
  vi.stubEnv('DEV', false);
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
  const sw = container({});
  const options = await register();
  (options.onNeedRefresh as () => void)();
  (options.onNeedReload as () => void)(); // プラグインの既定の読み込み直しは止めてある
  sw.change({}); // 別のタブが skipWaiting した → このタブも新しい Service Worker の制御下に入った
  expect(reload).not.toHaveBeenCalled();
  expect(getUpdateState()).toBe('available');
  applyPendingUpdate(); // このタブで「更新」を押した（確認は UpdateBanner が出す）
  expect(reload).toHaveBeenCalledTimes(1);
  expect(captured.update).not.toHaveBeenCalled(); // 既に有効なので skipWaiting は送らない
});

it('このタブで「更新」を押して適用したときは、制御が移ったら読み込み直す', async () => {
  const sw = container({});
  const options = await register();
  (options.onNeedRefresh as () => void)();
  applyPendingUpdate();
  expect(captured.update).toHaveBeenCalledWith(true);
  expect(reload).not.toHaveBeenCalled();
  sw.change({});
  expect(reload).toHaveBeenCalledTimes(1);
});

it('Phase 4 例外措置 Major 1: 初回訪問から開いたままのタブ（登録時に制御する Service Worker が無い）でも、初回のインストールでは読み込み直さず、「更新」を選べば新しい版の制御開始で読み込み直す', async () => {
  const sw = container(null);
  const options = await register();
  sw.change({}); // 初回のインストールで制御が始まった（clientsClaim）
  expect(reload).not.toHaveBeenCalled();
  expect(getUpdateState()).toBe('idle');
  (options.onNeedRefresh as () => void)();
  applyPendingUpdate();
  expect(captured.update).toHaveBeenCalledWith(true);
  sw.change({}); // 新しい版が制御を始めた（このタブは登録時に制御が無かったので、プラグインは onNeedReload を呼ばない）
  expect(reload).toHaveBeenCalledTimes(1);
});

it('Phase 4 例外措置 Major 1（Ponytail 1）: Service Worker は動いているのに制御の無いタブ（強制再読み込み）でも、更新を知らせた後の制御開始では「更新」を選べば読み込み直す', async () => {
  const sw = container(null);
  const options = await register();
  (options.onNeedRefresh as () => void)(); // 待機中の新しい版が見つかった（初回のインストールでは待機しない）
  applyPendingUpdate();
  expect(captured.update).toHaveBeenCalledWith(true);
  sw.change({}); // 新しい版が clientsClaim でこのタブを初めて制御した
  expect(reload).toHaveBeenCalledTimes(1);
});
