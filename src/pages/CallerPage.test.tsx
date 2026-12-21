/**
 * CALLER の画面（保存の失敗を設定画面でも選ばせる・破棄の保存中の操作・非表示と画面離脱での中断・StrictMode）。
 * 進行役は保存先（メモリ実装）に障害を注入して渡す。
 */
import { StrictMode } from 'react';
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
    expect(screen.getByTestId('caller-cancel-discard')).toBeInTheDocument(); // 破棄の失敗では「保存せずに続ける」を出さない
    expect(screen.queryByTestId('caller-continue-unsaved')).toBeNull();
    expect(store.active).not.toBeNull();
    fireEvent.click(screen.getByTestId('caller-retry'));
    await settle();
    expect(store.active).toBeNull();
    expect(screen.getByTestId('caller-settings')).toBeInTheDocument();
    expect(screen.queryByTestId('caller-suspended')).toBeNull();
  });

  it('開発時の StrictMode（Effect の再実行）でも、開始しただけでは中断しない', async () => {
    vi.useFakeTimers();
    const controller = new CallerController(new MemoryCallerStore());
    render(
      <StrictMode>
        <CallerPage controller={controller} />
      </StrictMode>,
    );
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    expect(controller.getState().session!.status).toBe('active');
    expect(screen.queryByTestId('caller-paused')).toBeNull();
  });

  it('破棄の保存を待つ間は開始・再開を受け付けず、非表示のまま練習画面が開いたら直ちに中断する', async () => {
    vi.useFakeTimers();
    const store = new MemoryCallerStore();
    let gate: (() => void) | null = null;
    const discard = store.discardActive.bind(store);
    store.discardActive = async (...args) => {
      await new Promise<void>((resolve) => (gate = resolve));
      return discard(...args);
    };
    const controller = new CallerController(store);
    render(<CallerPage controller={controller} />);
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    const first = controller.getState().session!.sessionId;
    fireEvent.click(screen.getByTestId('caller-pause'));
    await settle();
    fireEvent.click(screen.getByTestId('caller-to-settings'));
    fireEvent.click(screen.getByTestId('caller-start'));
    fireEvent.click(screen.getByTestId('caller-discard-dialog-confirm'));
    await settle();
    expect(screen.getByTestId('caller-start')).toBeDisabled();
    expect(screen.getByTestId('caller-resume-from-settings')).toBeDisabled();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    gate!();
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    const s = controller.getState().session!;
    expect(s.sessionId).not.toBe(first); // 破棄の後に始めた新しい試合
    expect(s.status).toBe('paused');
    expect(s.pending?.revealed ?? 0).toBe(0);
    expect(screen.getByTestId('caller-paused')).toBeInTheDocument();
    hidden.mockRestore();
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
