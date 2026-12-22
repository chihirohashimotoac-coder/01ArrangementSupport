/**
 * 更新の確認と、新しい版へ切り替わる時点での保存状態の確認（Phase 4 例外措置 Major 2）。
 * 「更新」を押した時点の確認だけで読み込み直さず、切り替わる時点で CALLER の保存状態をもう一度見る。
 * テストごとにモジュールを読み直し、アプリで 1 つの進行役と更新の状態を初期化する。
 * 保存先は IndexedDB の代わりにメモリ実装を使う（jsdom に IndexedDB は無い）。
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MemoryCallerStore } from './storage/callerMemoryStore';

const stores = vi.hoisted(() => [] as MemoryCallerStore[]);
vi.mock('./storage/callerIndexedDbStore', async () => {
  const { MemoryCallerStore } = await import('./storage/callerMemoryStore');
  class CapturedStore extends MemoryCallerStore {
    constructor() {
      super();
      stores.push(this);
    }
  }
  return { IndexedDbCallerStore: CapturedStore };
});

async function setup() {
  vi.resetModules();
  stores.length = 0;
  const update = await import('./pwa/updateStore');
  const { default: App } = await import('./App');
  const applied = vi.fn();
  const reload = vi.fn();
  update.setUpdateApplier(applied);
  render(<App />);
  return { update, applied, reload };
}

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });

/** CALLER で練習を始め、中止の保存に失敗して「保存せずに続ける」（保存できていない結果が残る）。 */
async function unsavedCallerResult() {
  fireEvent.click(screen.getByTestId('nav-caller'));
  await settle();
  fireEvent.click(screen.getByTestId('caller-start'));
  await settle();
  stores[0].fail = 'quota';
  fireEvent.click(screen.getByTestId('caller-abort'));
  fireEvent.click(screen.getByTestId('caller-abort-dialog-confirm'));
  await settle();
  fireEvent.click(screen.getByTestId('caller-continue-unsaved'));
  await settle();
  expect(screen.getByTestId('caller-result-unsaved')).toBeInTheDocument();
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('Phase 4 例外措置 Major 2: 「更新」を押した後に CALLER で保存できていない進行が生じたら、切替の時点で読み込み直さず、改めて確認を求める', async () => {
  const { update, applied, reload } = await setup();
  act(() => update.markUpdateAvailable());
  fireEvent.click(screen.getByTestId('update-banner-apply')); // 進行中なし: 確認なしで適用を求める
  expect(applied).toHaveBeenCalledTimes(1);

  await unsavedCallerResult(); // 新しい版へ切り替わる前に、保存できていない結果が生じた
  fireEvent.click(screen.getByTestId('nav-checkout')); // 別の画面へ移っても CALLER の状態は残る
  await settle();

  act(() => update.updateActivated(reload)); // 新しい版が制御を始めた
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('update-banner-apply'));
  expect(screen.getByTestId('update-confirm-unsaved')).toBeInTheDocument();
  fireEvent.click(screen.getByTestId('update-confirm-cancel'));
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('update-banner-apply'));
  fireEvent.click(screen.getByTestId('update-confirm-confirm'));
  expect(reload).toHaveBeenCalledTimes(1);
  expect(applied).toHaveBeenCalledTimes(1); // 既に切り替わっているので、もう一度は送らない
});

it('Phase 4 例外措置 Major 2: 確認した後に保存状態が変わらなければ、切替の時点で確認を繰り返さずに読み込み直し、切替の通知が重なっても一度だけ', async () => {
  const { update, reload } = await setup();
  fireEvent.click(screen.getByTestId('nav-caller'));
  await settle();
  fireEvent.click(screen.getByTestId('caller-start'));
  await settle();
  act(() => update.markUpdateAvailable());
  fireEvent.click(screen.getByTestId('update-banner-apply'));
  fireEvent.click(screen.getByTestId('update-confirm-confirm')); // 進行中（保存済み）を確認して更新
  act(() => update.updateActivated(reload));
  expect(reload).toHaveBeenCalledTimes(1);
  act(() => update.updateActivated(reload));
  expect(reload).toHaveBeenCalledTimes(1);
});

it('Phase 4 例外措置 Major 2: 進行中（保存済み）を確認して更新を押した後に保存できていない状態へ変わったら、切替の時点で未保存の確認を改めて求める', async () => {
  const { update, reload } = await setup();
  fireEvent.click(screen.getByTestId('nav-caller'));
  await settle();
  fireEvent.click(screen.getByTestId('caller-start'));
  await settle();
  act(() => update.markUpdateAvailable());
  fireEvent.click(screen.getByTestId('update-banner-apply'));
  expect(screen.queryByTestId('update-confirm-unsaved')).toBeNull(); // 保存済みの案内
  fireEvent.click(screen.getByTestId('update-confirm-confirm'));
  stores[0].fail = 'quota';
  fireEvent.click(screen.getByTestId('caller-abort'));
  fireEvent.click(screen.getByTestId('caller-abort-dialog-confirm'));
  await settle(); // 保存に失敗した（再試行・保存せずに続ける・中止の選択待ち）
  act(() => update.updateActivated(reload));
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByTestId('update-banner-apply'));
  expect(screen.getByTestId('update-confirm-unsaved')).toBeInTheDocument();
});
