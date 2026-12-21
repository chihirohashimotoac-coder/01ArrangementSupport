/**
 * CALLER の画面: 保存先に残った進行中の再開・保存せずに続けた分の明示・読めない保存・別のタブとの競合・履歴。
 * 保存先はメモリ実装（IndexedDB 実装は e2e/caller-store.spec.ts と e2e/caller.spec.ts の実ブラウザで確かめる）。
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallerController } from '../engine/caller/controller';
import { MemoryCallerStore } from '../storage/callerMemoryStore';
import { CONTRACT_SETTINGS as SETTINGS_FOR_TEST } from '../storage/callerStoreContractCases';
import { CALLER_UNSAVED_KEY_PREFIX } from '../storage/callerUnsavedMarker';
import { CallerPage } from './CallerPage';

const settle = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function open(store: MemoryCallerStore): Promise<CallerController> {
  const controller = new CallerController(store);
  render(<CallerPage controller={controller} />);
  await settle();
  return controller;
}

/** 開始して最初のビジットの開示まで進め、中断して画面を閉じる（保存先に進行中が残る）。 */
async function leaveMidGame(store: MemoryCallerStore): Promise<void> {
  await open(store);
  fireEvent.click(screen.getByTestId('caller-start'));
  await settle();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  fireEvent.click(screen.getByTestId('caller-pause'));
  await settle();
  cleanup();
}

describe('CallerPage（再開・履歴）', () => {
  it('保存先の進行中を「続きから再開」で中断の状態から再開し、最後に保存した時点のまま続ける', async () => {
    const store = new MemoryCallerStore();
    await leaveMidGame(store);
    const saved = structuredClone(store.active!);

    const controller = await open(store);
    expect(screen.getByTestId('caller-saved')).toHaveTextContent('最後に保存した時点から再開します');
    expect(screen.queryByTestId('caller-saved-lost')).toBeNull();
    fireEvent.click(screen.getByTestId('caller-resume-saved'));
    await settle();
    expect(screen.getByTestId('caller-paused')).toBeInTheDocument();
    expect(controller.getState().session!.pending).toEqual(saved.pending);
    fireEvent.click(screen.getByTestId('caller-resume'));
    await settle();
    expect(controller.getState().session!.status).toBe('active');
    expect(store.active!.revision).toBe(saved.revision + 1);
  });

  it('回答欄の未送信の入力は保存され、再開すると同じ段階の入力欄に戻る（Phase 3 監査 1/3 Major 4）', async () => {
    const store = new MemoryCallerStore();
    await open(store);
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    fireEvent.change(screen.getByTestId('caller-input'), { target: { value: '4' } });
    fireEvent.click(screen.getByTestId('caller-pause'));
    await settle();
    cleanup();

    await open(store);
    fireEvent.click(screen.getByTestId('caller-resume-saved'));
    await settle();
    fireEvent.click(screen.getByTestId('caller-resume'));
    await settle();
    expect(screen.getByTestId('caller-input')).toHaveValue('4');
  });

  it('「保存せずに続ける」の後に開き直すと、その後の進行が失われていることと再開地点を明示する', async () => {
    const store = new MemoryCallerStore();
    await open(store);
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    store.fail = 'quota';
    fireEvent.click(screen.getByTestId('caller-pause'));
    await settle();
    fireEvent.click(screen.getByTestId('caller-continue-unsaved'));
    await settle();
    expect(screen.getByTestId('caller-unsaved')).toHaveTextContent('最後に保存できた時点まで戻ります');
    expect(Object.keys(localStorage).some((k) => k.startsWith(CALLER_UNSAVED_KEY_PREFIX))).toBe(true);
    cleanup();

    await open(store);
    expect(screen.getByTestId('caller-saved-lost')).toHaveTextContent('その後の進行は保存されていません');
  });

  it('「保存せずに続ける」の印を書けなかったときは、開き直しても失われた分を示せないことをその場で伝える', async () => {
    const store = new MemoryCallerStore();
    await open(store);
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    store.fail = 'quota';
    fireEvent.click(screen.getByTestId('caller-pause'));
    await settle();
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    fireEvent.click(screen.getByTestId('caller-continue-unsaved'));
    await settle();
    setItem.mockRestore();
    expect(screen.getByTestId('caller-unsaved')).toHaveTextContent('印を残せなかった');
  });

  it('監査 2/3 Major 1: 新しく始めるための破棄を待つ間は、同じ保存の再開を受け付けない', async () => {
    const store = new MemoryCallerStore();
    await leaveMidGame(store);
    await open(store);
    const original = store.discardActive.bind(store);
    let release: () => void = () => {};
    store.discardActive = async (...args) => {
      await new Promise<void>((resolve) => (release = resolve));
      return original(...args);
    };
    fireEvent.click(screen.getByTestId('caller-start'));
    fireEvent.click(screen.getByTestId('caller-discard-dialog-confirm'));
    await settle();
    expect(screen.queryByTestId('caller-resume-saved')).toBeNull();
    release();
    await settle();
    expect(screen.getByTestId('caller-play')).toBeInTheDocument();
  });

  it('監査 2/3 Major 2: 終了の保存が済むまでは、更新の確認で未保存として伝える', async () => {
    const store = new MemoryCallerStore();
    const active = vi.fn();
    const unsaved = vi.fn();
    const controller = new CallerController(store);
    render(<CallerPage controller={controller} onSessionActiveChange={active} onSessionUnsavedChange={unsaved} />);
    await settle();
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    const original = store.finishSession.bind(store);
    let release: () => void = () => {};
    store.finishSession = async (...args) => {
      await new Promise<void>((resolve) => (release = resolve));
      return original(...args);
    };
    fireEvent.click(screen.getByTestId('caller-abort'));
    fireEvent.click(screen.getByTestId('caller-abort-dialog-confirm'));
    await settle();
    expect(active).toHaveBeenLastCalledWith(true);
    expect(unsaved).toHaveBeenLastCalledWith(true);
    release();
    await settle();
    expect(active).toHaveBeenLastCalledWith(false);
    expect(unsaved).toHaveBeenLastCalledWith(false);
  });

  it('監査 3/3 Major 2: 終了の保存に失敗して保存せずに終えた結果は、更新の確認で未保存として伝え、失われることを画面で示す', async () => {
    const store = new MemoryCallerStore();
    const active = vi.fn();
    const unsaved = vi.fn();
    const controller = new CallerController(store);
    render(<CallerPage controller={controller} onSessionActiveChange={active} onSessionUnsavedChange={unsaved} />);
    await settle();
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    store.fail = 'quota';
    fireEvent.click(screen.getByTestId('caller-abort'));
    fireEvent.click(screen.getByTestId('caller-abort-dialog-confirm'));
    await settle();
    fireEvent.click(screen.getByTestId('caller-continue-unsaved'));
    await settle();
    expect(screen.getByTestId('caller-result')).toBeInTheDocument();
    expect(store.history.size).toBe(0);
    expect(active).toHaveBeenLastCalledWith(true);
    expect(unsaved).toHaveBeenLastCalledWith(true);
    expect(screen.getByTestId('caller-result-unsaved')).toHaveTextContent('最後に保存できた時点');
  });

  it('監査 3/3 Blocker 1: 保存先のキーが有効な id でない記録は、一覧に出すが開く・削除はできず、全削除の確認で範囲を伝える', async () => {
    const store = new MemoryCallerStore();
    const controller = new CallerController(store, () => 1000);
    await controller.start(SETTINGS_FOR_TEST, 7, 'B');
    await controller.abort();
    await controller.close();
    const list = await store.listHistory();
    if (list.kind !== 'ok') throw new Error('list');
    // 保存先のキーが配列だった記録（IndexedDB 実装はこれを sessionId: null で返す）
    store.listHistory = async () => ({ kind: 'ok', entries: [...list.entries, { sessionId: null, summary: list.entries[0].summary }] });
    render(<CallerPage controller={controller} />);
    await settle();
    fireEvent.click(screen.getByTestId('caller-open-history'));
    await settle();
    expect(screen.getAllByTestId('caller-history-item')).toHaveLength(1);
    const unidentified = screen.getByTestId('caller-history-unidentified');
    expect(unidentified.tagName).not.toBe('BUTTON');
    expect(unidentified).toHaveTextContent('開く・削除はできません');
    fireEvent.click(screen.getByTestId('caller-history-clear'));
    expect(screen.getByTestId('caller-history-confirm')).toHaveTextContent('読めない記録も含めて');
    expect(screen.getByTestId('caller-history-confirm')).toHaveTextContent('識別できない記録は削除しません');
  });

  it('監査 3/3 Major 3: 開いたときに、保存先の進行中と一致しない「保存せずに続ける」の印だけを消す', async () => {
    const store = new MemoryCallerStore();
    await leaveMidGame(store);
    const s = store.active!;
    localStorage.setItem(`${CALLER_UNSAVED_KEY_PREFIX}${s.sessionId}:${s.revision}`, '1');
    localStorage.setItem(`${CALLER_UNSAVED_KEY_PREFIX}${s.sessionId}:${s.revision - 1}`, '1');
    localStorage.setItem(`${CALLER_UNSAVED_KEY_PREFIX}gone:3`, '1');
    await open(store);
    expect(screen.getByTestId('caller-saved-lost')).toBeInTheDocument();
    expect(Object.keys(localStorage).filter((k) => k.startsWith(CALLER_UNSAVED_KEY_PREFIX))).toEqual([
      `${CALLER_UNSAVED_KEY_PREFIX}${s.sessionId}:${s.revision}`,
    ]);
  });

  it('監査 2/3 Blocker 1: 行のキーと中身の sessionId が食い違う履歴は表示せず、削除は一覧で選んだ記録だけを消す', async () => {
    const store = new MemoryCallerStore();
    let now = 1000;
    const controller = new CallerController(store, () => now);
    for (const id of ['A', 'B']) {
      await controller.start(SETTINGS_FOR_TEST, 7, id);
      await controller.abort();
      await controller.close();
      now += 1000;
    }
    const a = store.history.get('A')!;
    store.history.set('A', { ...a, session: { ...a.session, sessionId: 'B' } });
    render(<CallerPage controller={controller} />);
    await settle();
    fireEvent.click(screen.getByTestId('caller-open-history'));
    await settle();
    fireEvent.click(screen.getAllByTestId('caller-history-item')[1]); // 古い方（A）
    await settle();
    expect(screen.getByTestId('caller-history-detail-message')).toHaveTextContent('壊れている');
    fireEvent.click(screen.getByTestId('caller-history-delete'));
    fireEvent.click(screen.getByTestId('caller-history-confirm-confirm'));
    await settle();
    expect(store.history.has('A')).toBe(false);
    expect(store.history.has('B')).toBe(true);
  });

  it('読めない保存は消さずに再開できないと示し、確認の後にだけ削除する（それまで新しく始められない）', async () => {
    const store = new MemoryCallerStore();
    await leaveMidGame(store);
    store.active = { ...store.active!, called: { ...store.active!.called, remaining: [1] } };

    await open(store);
    expect(screen.getByTestId('caller-saved-unreadable')).toHaveTextContent('保存データが壊れているため再開できません');
    expect(screen.getByTestId('caller-start')).toBeDisabled();
    expect(store.active).not.toBeNull();
    fireEvent.click(screen.getByTestId('caller-saved-delete'));
    fireEvent.click(screen.getByTestId('caller-delete-saved-dialog-cancel'));
    expect(store.active).not.toBeNull();
    fireEvent.click(screen.getByTestId('caller-saved-delete'));
    fireEvent.click(screen.getByTestId('caller-delete-saved-dialog-confirm'));
    await settle();
    expect(store.active).toBeNull();
    expect(screen.getByTestId('caller-start')).toBeEnabled();
  });

  it('新しく始めるときの破棄は読んだときの revision のまま。別のタブが更新していたら消さずに最新を読み直す', async () => {
    const store = new MemoryCallerStore();
    await leaveMidGame(store);
    await open(store);
    // 読んだ後に別のタブが同じ試合を更新した
    store.active = { ...store.active!, revision: store.active!.revision + 1 };
    const other = structuredClone(store.active);
    fireEvent.click(screen.getByTestId('caller-start'));
    fireEvent.click(screen.getByTestId('caller-discard-dialog-confirm'));
    await settle();
    expect(screen.getByTestId('caller-saved-note')).toHaveTextContent('破棄しませんでした');
    expect(store.active).toEqual(other);
    expect(screen.getByTestId('caller-settings')).toBeInTheDocument();
  });

  it('中止した練習は履歴に入り、詳細の表示と確認つきの削除ができる（進行中は一覧に出ない）', async () => {
    const store = new MemoryCallerStore();
    await open(store);
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    fireEvent.click(screen.getByTestId('caller-abort'));
    fireEvent.click(screen.getByTestId('caller-abort-dialog-confirm'));
    await settle();
    expect(screen.getByTestId('caller-result-details')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('caller-result-settings'));
    await settle();
    fireEvent.click(screen.getByTestId('caller-open-history'));
    await settle();
    expect(screen.getAllByTestId('caller-history-item')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('caller-history-item'));
    await settle();
    expect(screen.getByTestId('caller-history-detail')).toHaveTextContent('中止');
    fireEvent.click(screen.getByTestId('caller-history-delete'));
    fireEvent.click(screen.getByTestId('caller-history-confirm-confirm'));
    await settle();
    expect(screen.getByTestId('caller-history-empty')).toBeInTheDocument();
    expect(store.history.size).toBe(0);
  });
});
