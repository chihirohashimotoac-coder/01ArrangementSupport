/** CHECKOUT / SETUP の残り点の ▲ / ▼ と、それを出さない場面。 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PreferencesContext, usePreferencesState } from '../hooks/usePreferences';
import { HomePage } from './HomePage';
import { PracticePage, type PracticeMode } from './PracticePage';

const up = () => screen.getByTestId('score-step-up');
const down = () => screen.getByTestId('score-step-down');
const value = () => screen.getByTestId<HTMLInputElement>('score-input').value;
const Preferences = ({ children }: { readonly children: ReactNode }) => (
  <PreferencesContext.Provider value={usePreferencesState()}>{children}</PreferencesContext.Provider>
);
const open = (mode: PracticeMode, initialRemaining: number | null = null) =>
  render(<PracticePage mode={mode} onModeChange={() => {}} initialRemaining={initialRemaining} />, { wrapper: Preferences });
const openBoard = () => fireEvent.click(screen.getByTestId('recovery-toggle'));
const hit = (segment: string) => fireEvent.click(screen.getByTestId(`segment-${segment}`));
const noStepper = () => {
  expect(screen.queryByTestId('score-step-up')).toBeNull();
  expect(screen.queryByTestId('score-step-down')).toBeNull();
};

afterEach(() => {
  vi.useRealTimers();
});

describe('残り点の ▲ / ▼', () => {
  it('未入力では押せず、CHECKOUT は 2〜170、SETUP は 171〜350 の端で止まる', () => {
    const cases: [PracticeMode, number | null, boolean, boolean][] = [
      ['checkout', null, false, false],
      ['checkout', 2, true, false],
      ['checkout', 170, false, true],
      ['setup', null, false, false],
      ['setup', 171, true, false],
      ['setup', 350, false, true],
    ];
    for (const [mode, start, canUp, canDown] of cases) {
      const view = open(mode, start);
      expect([mode, start, !up().hasAttribute('disabled'), !down().hasAttribute('disabled')]).toEqual([mode, start, canUp, canDown]);
      view.unmount();
    }
  });

  it('ボーギーナンバーを飛ばさず 1 刻みで進み、候補も切り替わる', () => {
    open('checkout', 170);
    expect(screen.getByTestId('standard-route')).toBeInTheDocument();
    const seen: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      fireEvent.click(down());
      seen.push(`${value()}${screen.queryByTestId('standard-route') === null ? '×' : ''}`);
    }
    expect(seen).toEqual(['169×', '168×', '167', '166×', '165×', '164', '163×', '162×', '161', '160', '159×', '158']);
  });

  it('予約済みの「答えへの移動」は、▲ を押したら取り消す', () => {
    vi.useFakeTimers();
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      open('checkout');
      const input = screen.getByTestId('score-input');
      fireEvent.change(input, { target: { value: '103' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      fireEvent.click(up());
      act(() => void vi.advanceTimersByTime(1000));
      expect(value()).toBe('104');
      expect(scroll).not.toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('着弾の入力中は出さず、SETUP から「次の3投へ」で 170 以下に降りたら 2〜170 で動く', () => {
    open('setup', 180);
    openBoard();
    hit('s10-outer');
    noStepper();
    hit('miss');
    hit('miss');
    fireEvent.click(screen.getByTestId('next-visit-button'));
    expect(value()).toBe('170');
    expect(up()).toBeDisabled();
    fireEvent.click(down());
    expect(value()).toBe('169');
    fireEvent.click(up());
    expect(value()).toBe('170');
  });

  it('不明な BUST の開始点を入力する間は出さない', () => {
    open('checkout', 2);
    fireEvent.click(screen.getByRole('button', { name: '2本' }));
    openBoard();
    hit('t20');
    expect(screen.getAllByText(/ラウンド開始時の残りを入力/).length).toBeGreaterThan(0);
    noStepper();
  });

  it('ホームの「残り点から開く」には出さない', () => {
    render(<HomePage modes={[]} onSelect={() => {}} onOpenCheckout={() => {}} onOpenRemaining={() => {}} />);
    expect(screen.getByTestId('score-input')).toBeInTheDocument();
    noStepper();
  });
});
