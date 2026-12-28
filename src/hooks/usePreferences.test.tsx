import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import App from '../App';
import { DEFAULT_PREFERENCES, PREFERENCES_KEY, savePreferences } from '../storage/preferences';

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, '', '/#/settings');
});

describe('設定の共有', () => {
  it('保存できない端末でも、画面を移って戻ったときに設定が消えず、保存できていないことを知らせる', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    render(<App />);
    expect(screen.queryByTestId('preferences-unsaved')).toBeNull();
    fireEvent.click(screen.getByTestId('select-D16'));
    expect(screen.getByTestId('preferences-unsaved')).toHaveTextContent('保存できませんでした');
    fireEvent.click(screen.getByTestId('nav-checkout'));
    fireEvent.click(screen.getByTestId('menu-toggle'));
    fireEvent.click(screen.getByTestId('nav-settings'));
    expect(screen.getByTestId('select-D16')).toHaveAttribute('aria-pressed', 'true');
    vi.restoreAllMocks();
    savePreferences(DEFAULT_PREFERENCES);
  });

  it('別のタブで変えた設定を、開いている画面にも反映する', () => {
    render(<App />);
    const next = JSON.stringify({ ...DEFAULT_PREFERENCES, theme: 'light' });
    window.localStorage.setItem(PREFERENCES_KEY, next);
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: PREFERENCES_KEY, newValue: next })));
    expect(document.documentElement.dataset.theme).toBe('light');
  });
});
