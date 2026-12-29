/** CALLER の履歴: 遅れて届いた読込みで画面を上書きしない・明細の表記。 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallerHistoryEntry, CallerSettings, CallerVisitRecord, HistoryDetailResult } from '../engine/caller/contract';
import { CallerController } from '../engine/caller/controller';
import { MemoryCallerStore } from '../storage/callerMemoryStore';
import { CallerHistoryView, CallerResultDetails } from './CallerHistory';

const settle = () => act(async () => {
  await vi.advanceTimersByTimeAsync(0);
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SETTINGS: CallerSettings = {
  players: 1,
  bestOf: 1,
  abilities: [{ first9: 60, average: 60 }],
  sameAbility: false,
  presetIds: [null],
  tempo: { kind: 'persona' },
  timeLimitSeconds: null,
};

/** 中止した試合 1 件。 */
async function finished() {
  const store = new MemoryCallerStore();
  const controller = new CallerController(store, () => 1000);
  await controller.start(SETTINGS, 7, 'A');
  await controller.abort();
  await controller.close();
  const list = await store.listHistory();
  const detail = await store.loadHistory('A');
  if (list.kind !== 'ok' || detail.kind !== 'ok') throw new Error('setup');
  return { entry: list.entries[0], detail };
}

describe('CallerHistoryView', () => {
  it('続けて別の記録を開いたら、先に開いた記録の遅れた読込みでは上書きしない', async () => {
    const { entry, detail } = await finished();
    const store = new MemoryCallerStore();
    const entries: CallerHistoryEntry[] = [entry, { ...entry, sessionId: 'B' }];
    store.listHistory = async () => ({ kind: 'ok', entries });
    const waiting = new Map<string, (r: HistoryDetailResult) => void>();
    store.loadHistory = (id) => new Promise((resolve) => waiting.set(id, resolve));
    render(<CallerHistoryView store={store} onBack={() => {}} />);
    await settle();

    // 一覧へ戻ったあとに届いた読込みで、詳細を開き直さない
    fireEvent.click(screen.getAllByTestId('caller-history-item')[0]);
    fireEvent.click(screen.getByTestId('caller-history-back'));
    waiting.get('A')!(detail);
    await settle();
    expect(screen.getByTestId('caller-history-list')).toBeInTheDocument();

    // A（遅い）→ 戻る → B（速い）の順に開いても、表示は B のまま
    fireEvent.click(screen.getAllByTestId('caller-history-item')[0]);
    const slow = waiting.get('A')!;
    fireEvent.click(screen.getByTestId('caller-history-back'));
    fireEvent.click(screen.getAllByTestId('caller-history-item')[1]);
    waiting.get('B')!({ kind: 'none' });
    await settle();
    slow(detail);
    await settle();
    expect(screen.getByTestId('caller-history-detail-message')).toHaveTextContent('見つかりません');
    expect(screen.queryByTestId('caller-history-detail')).toBeNull();
  });

  it('削除が終わる前に別の記録を開いたら、その詳細を閉じない', async () => {
    const { entry } = await finished();
    const store = new MemoryCallerStore();
    store.listHistory = async () => ({ kind: 'ok', entries: [entry, { ...entry, sessionId: 'B' }] });
    store.loadHistory = async () => ({ kind: 'none' });
    let done = (_: { ok: true }) => {};
    store.deleteHistory = () => new Promise((resolve) => (done = resolve));
    render(<CallerHistoryView store={store} onBack={() => {}} />);
    await settle();
    fireEvent.click(screen.getAllByTestId('caller-history-item')[0]);
    await settle();
    fireEvent.click(screen.getByTestId('caller-history-delete'));
    fireEvent.click(screen.getByTestId('caller-history-confirm-confirm'));
    fireEvent.click(screen.getByTestId('caller-history-back'));
    fireEvent.click(screen.getAllByTestId('caller-history-item')[1]);
    await settle();
    done({ ok: true });
    await settle();
    expect(screen.getByTestId('caller-history-detail-message')).toBeInTheDocument();
  });

  it('削除が終わる前に同じ記録を開き直しても、削除したら詳細を閉じる', async () => {
    const { entry } = await finished();
    const store = new MemoryCallerStore();
    store.listHistory = async () => ({ kind: 'ok', entries: [entry] });
    store.loadHistory = async () => ({ kind: 'none' });
    let done = (_: { ok: true }) => {};
    store.deleteHistory = () => new Promise((resolve) => (done = resolve));
    render(<CallerHistoryView store={store} onBack={() => {}} />);
    await settle();
    fireEvent.click(screen.getByTestId('caller-history-item'));
    await settle();
    fireEvent.click(screen.getByTestId('caller-history-delete'));
    fireEvent.click(screen.getByTestId('caller-history-confirm-confirm'));
    fireEvent.click(screen.getByTestId('caller-history-back'));
    fireEvent.click(screen.getByTestId('caller-history-item'));
    await settle();
    done({ ok: true });
    await settle();
    expect(screen.queryByTestId('caller-history-detail-message')).toBeNull();
    expect(screen.getByTestId('caller-history-list')).toBeInTheDocument();
  });

  it('明細の着弾は D-BULL / S-BULL と書く', () => {
    const dart = { result: 'board', aim: 'BULL', dartId: 'BULL' };
    const visit = { visitId: 'A:1', sequence: 1, wrong: [], inputErrors: 0, elapsedMs: 0, overLimit: false };
    const record = {
      ...visit,
      visit: { leg: 1, player: 0, start: 125, scored: 125, result: 'checkout', remainingAfter: 0, darts: [{ ...dart, region: 'SB', dartId: 'SB' }, { ...dart, region: 'DB' }, { ...dart, region: null }] },
    } as unknown as CallerVisitRecord;
    render(<CallerResultDetails settings={SETTINGS} records={[record]} />);
    expect(screen.getByTestId('caller-result-visit-table')).toHaveTextContent('S-BULL · D-BULL · D-BULL');
  });
});
