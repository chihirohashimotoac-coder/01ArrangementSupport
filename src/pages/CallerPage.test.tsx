/**
 * CALLER の画面（保存の失敗を設定画面でも選ばせる・画面を離れる直前の回答時間を保存する）。
 * 進行役は保存先（メモリ実装）に障害を注入して渡す。
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CallerController } from '../engine/caller/controller';
import { MemoryCallerStore } from '../storage/callerMemoryStore';
import { CallerPage } from './CallerPage';

const settle = () => act(async () => {
  await vi.advanceTimersByTimeAsync(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('CallerPage', () => {
  it('中断中の試合の破棄に失敗したら、設定画面から失敗の表示に移り、再試行で破棄できたら設定へ戻る', async () => {
    vi.useFakeTimers();
    const store = new MemoryCallerStore();
    const controller = new CallerController(store);
    render(<CallerPage controller={controller} />);
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    fireEvent.click(screen.getByTestId('caller-pause'));
    await settle();
    fireEvent.click(screen.getByTestId('caller-to-settings'));
    fireEvent.click(screen.getByTestId('caller-start')); // 新しく始める
    store.fail = 'quota';
    fireEvent.click(screen.getByTestId('caller-discard-dialog-confirm'));
    await settle();
    expect(screen.getByTestId('caller-failure-reason')).toHaveTextContent('保存容量が足りない');
    expect(screen.getByTestId('caller-retry')).toBeInTheDocument();
    expect(store.active).not.toBeNull();
    fireEvent.click(screen.getByTestId('caller-retry'));
    await settle();
    expect(store.active).toBeNull();
    expect(screen.getByTestId('caller-settings')).toBeInTheDocument();
    expect(screen.queryByTestId('caller-suspended')).toBeNull();
  });

  it('回答中に画面を離れたら、直前までの回答時間を精算してから中断を保存する', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    const store = new MemoryCallerStore();
    const controller = new CallerController(store);
    const view = render(<CallerPage controller={controller} />);
    fireEvent.click(screen.getByTestId('caller-start'));
    for (let i = 0; i < 10 && controller.getState().session?.pending?.stage !== 'score'; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1200);
      });
    }
    expect(controller.getState().session!.pending!.stage).toBe('score');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200); // 250 ms の時計の更新より前に離れる
    });
    view.unmount();
    await settle();
    expect(store.active!.status).toBe('paused');
    expect(store.active!.pending!.elapsedMs).toBe(200);
  });
});
