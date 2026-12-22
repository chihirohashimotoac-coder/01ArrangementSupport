/**
 * CALLER の進行は画面を移っても保たれる（アプリで 1 つの進行役）。
 * 別の画面にいるときも、更新バナーの確認は CALLER の保存状態に従う（Phase 4 監査 1/3 Major 1）。
 * 保存先は IndexedDB の代わりにメモリ実装を使う（jsdom に IndexedDB は無い）。
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MemoryCallerStore } from './storage/callerMemoryStore';
import { markUpdateAvailable, resetUpdateStore, setUpdateApplier } from './pwa/updateStore';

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

const { default: App } = await import('./App');

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetUpdateStore();
  vi.useRealTimers();
});

it('保存できなかった CALLER の結果を残したまま別の画面へ移っても、更新の前に未保存の確認を出す', async () => {
  const applied = vi.fn();
  setUpdateApplier(applied);
  render(<App />);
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

  fireEvent.click(screen.getByTestId('nav-checkout'));
  await settle();
  act(() => markUpdateAvailable());
  fireEvent.click(screen.getByTestId('update-banner-apply'));
  expect(applied).not.toHaveBeenCalled();
  expect(screen.getByTestId('update-confirm-unsaved')).toBeInTheDocument();

  // CALLER に戻ると、保存できなかった結果はそのまま残っている
  fireEvent.click(screen.getByTestId('update-confirm-cancel'));
  fireEvent.click(screen.getByTestId('nav-caller'));
  await settle();
  expect(screen.getByTestId('caller-result-unsaved')).toBeInTheDocument();
});
