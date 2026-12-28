import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { RouteCard } from './RouteCard';

describe('RouteCard の 1 投ごとの表示', () => {
  it('盤面で確認できない場面（onDartFocus なし）では、押せない文字として出す', () => {
    const { container } = render(<RouteCard dartIds={['T20', 'BULL']} reasons={[]} />);
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(container.innerHTML).not.toContain('盤面で位置を確認する');
    expect([...container.querySelectorAll('.route-card__dart')].map((item) => item.textContent)).toEqual(['T20', 'D-BULL']);
  });

  it('onDartFocus があれば、これまでどおり押すと盤面で位置を確認できる', () => {
    const onDartFocus = vi.fn();
    render(<RouteCard dartIds={['T20', 'BULL']} reasons={[]} onDartFocus={onDartFocus} />);
    fireEvent.click(screen.getByRole('button', { name: '2 投目 D-BULL。盤面で位置を確認する' }));
    expect(onDartFocus).toHaveBeenCalledWith('BULL');
  });
});
