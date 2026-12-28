import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ErrorBoundary } from './ErrorBoundary';

afterEach(() => window.history.replaceState(null, '', '/'));

describe('ErrorBoundary', () => {
  it('描画中の例外では白い画面にせず、再読み込みとホームへ戻る操作を出す', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let broken = true;
    const Page = () => {
      if (broken) throw new Error('壊れた保存データ');
      return <p>ホーム画面</p>;
    };
    window.history.replaceState(null, '', '/#/simulation');
    render(
      <ErrorBoundary>
        <Page />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('画面を表示できませんでした');
    expect(screen.getByRole('button', { name: '再読み込みする' })).toBeInTheDocument();

    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'ホームへ戻る' }));
    expect(screen.getByText('ホーム画面')).toBeInTheDocument();
    expect(window.location.hash).toBe('#/');
  });
});
