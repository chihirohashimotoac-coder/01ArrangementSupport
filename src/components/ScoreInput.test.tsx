/** 残り点の ▲ / ▼（1 刻みの増減）。 */
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ScoreInput, type ScoreInputProps } from './ScoreInput';

const up = () => screen.getByTestId('score-step-up');
const down = () => screen.getByTestId('score-step-down');
const input = () => screen.getByTestId<HTMLInputElement>('score-input');

function setup(initial: number | null, props: Partial<ScoreInputProps> = {}) {
  const onCommit = vi.fn();
  const onChange = vi.fn();
  function Host() {
    const [value, setValue] = useState(initial);
    return (
      <ScoreInput
        label="残り点"
        min={2}
        max={170}
        value={value}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
        onCommit={onCommit}
        showStepper
        {...props}
      />
    );
  }
  render(<Host />);
  return { onChange, onCommit };
}

describe('ScoreInput の ▲ / ▼', () => {
  it('既定では出さない', () => {
    setup(103, { showStepper: undefined });
    expect(screen.queryByTestId('score-step-up')).toBeNull();
    expect(screen.queryByTestId('score-step-down')).toBeNull();
  });

  it('1 ずつ増減し、onCommit を呼ばず、入力欄へフォーカスを移さない', () => {
    const { onChange, onCommit } = setup(103);
    expect(up()).toHaveAccessibleName('1 増やす');
    expect(down()).toHaveAccessibleName('1 減らす');
    fireEvent.click(up());
    fireEvent.click(up());
    fireEvent.click(down());
    expect(onChange.mock.calls).toEqual([[104], [105], [104]]);
    expect(input()).toHaveValue('104');
    expect(input()).not.toHaveFocus();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('打ち込んだ直後に押しても、入力の完了（onCommit）として扱わない', () => {
    const { onCommit } = setup(null);
    input().focus();
    fireEvent.change(input(), { target: { value: '103' } });
    // 押下で入力欄の blur を起こさない（既定の動作を止める）
    expect(fireEvent.mouseDown(up())).toBe(false);
    fireEvent.click(up());
    expect(input()).toHaveValue('104');
    expect(input()).not.toHaveFocus();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('打ち込んでから Tab で ▲ / ▼ へ移るだけでは完了とせず、ほかへ移ったら完了とする', () => {
    const { onCommit } = setup(null);
    input().focus();
    fireEvent.change(input(), { target: { value: '103' } });
    fireEvent.blur(input(), { relatedTarget: up() });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.blur(input(), { relatedTarget: document.body });
    expect(onCommit).toHaveBeenCalledWith(103);
  });

  it('未入力・範囲外の入力では両方、範囲の端では外側だけを押せなくする', () => {
    setup(null);
    expect(up()).toBeDisabled();
    expect(down()).toBeDisabled();
    fireEvent.change(input(), { target: { value: '171' } });
    expect(up()).toBeDisabled();
    expect(down()).toBeDisabled();
    fireEvent.change(input(), { target: { value: '170' } });
    expect(up()).toBeDisabled();
    expect(down()).toBeEnabled();
    fireEvent.change(input(), { target: { value: '2' } });
    expect(up()).toBeEnabled();
    expect(down()).toBeDisabled();
  });

  it('stepRange を渡すと、入力の範囲とは別の範囲で動く', () => {
    const { onChange } = setup(100, { min: 171, max: 350, stepRange: { min: 2, max: 170 } });
    fireEvent.click(down());
    expect(onChange).toHaveBeenLastCalledWith(99);
    expect(input()).toHaveValue('99');
  });

  it('フォーカスしたときの全選択は変えない', () => {
    setup(103);
    input().focus();
    expect([input().selectionStart, input().selectionEnd]).toEqual([0, 3]);
  });
});
