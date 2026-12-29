/** TRAINING の制限時間・表記・保存できない端末での学習履歴。 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TRAINING_SETTINGS, type TrainingSettings } from '../engine/training/questions';
import { generateQuestions } from '../engine/training/sampling';
import { clearHistory } from '../storage/trainingHistory';
import { saveTrainingSession } from '../storage/sessionResume';
import { TrainingPage } from './TrainingPage';

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearHistory();
});

/** 途中経過を保存した状態から再開して、狙った問題を画面へ出す。 */
function resume(settings: TrainingSettings, seed: number, index: number, remainingSeconds: number | null = null) {
  saveTrainingSession({
    settings,
    chunks: [{ seed, count: 10, reviewTargets: [] }],
    index,
    answer: [],
    answered: false,
    remainingSeconds,
  });
  render(<TrainingPage />);
  fireEvent.click(screen.getByTestId('training-resume-apply'));
}

describe('制限時間', () => {
  it('盤面のタップと「1投戻す」を続けても、残り時間は止まらず 0 で自動採点する', () => {
    vi.useFakeTimers();
    resume({ ...DEFAULT_TRAINING_SETTINGS, mode: 'checkout', questionCount: 10, timeLimitSeconds: 15 }, 1, 0, 3);
    // 1 秒の境目が刻みの終わりに来るようにする（擬似時計では、刻みの途中で鳴ると次の 1 秒が刻みの終わりから始まる）。
    for (let elapsed = 0; elapsed < 3000; elapsed += 500) {
      act(() => void vi.advanceTimersByTime(250));
      fireEvent.click(screen.getByTestId('segment-t20'));
      act(() => void vi.advanceTimersByTime(250));
      if (screen.queryByTestId('training-result') === null) fireEvent.click(screen.getByTestId('training-undo'));
    }
    expect(screen.getByTestId('training-timer')).toHaveTextContent('残り 0 秒');
    expect(screen.getByTestId('training-result')).toBeInTheDocument();
  });

  it('時間切れでは、その時点までに入れた回答で採点する', () => {
    vi.useFakeTimers();
    resume({ ...DEFAULT_TRAINING_SETTINGS, mode: 'checkout', questionCount: 10, timeLimitSeconds: 15 }, 1, 0, 1);
    act(() => void vi.advanceTimersByTime(900));
    fireEvent.click(screen.getByTestId('segment-t20'));
    act(() => void vi.advanceTimersByTime(100));
    expect(screen.getByTestId('training-result')).toBeInTheDocument();
    expect(screen.getByTestId('answer-0')).toHaveTextContent('T20');
  });
});

describe('BULL の表記', () => {
  const settings: TrainingSettings = { ...DEFAULT_TRAINING_SETTINGS, mode: 'setup', questionCount: 10 };
  let found: { seed: number; index: number; dartId: string } | null = null;

  // SETUP の出題候補は最初の 1 回だけ作るのに数秒かかる。テストの制限時間に含めない。
  beforeAll(() => {
    for (let seed = 1; seed < 500 && found === null; seed += 1) {
      generateQuestions({ settings, seed, count: 10, reviewTargets: [] }).forEach((q, index) => {
        const bull = q.contextualThrows.find((item) => ['SB', 'BULL'].includes(item.actualDartId));
        if (bull && found === null) found = { seed, index, dartId: bull.actualDartId };
      });
    }
  }, 60_000);

  it('「ここまで」は D-BULL / S-BULL で出す', () => {
    expect(found).not.toBeNull();
    resume(settings, found!.seed, found!.index);
    expect(screen.getByTestId('training-context-throws')).toHaveTextContent(found!.dartId === 'SB' ? 'S-BULL' : 'D-BULL');
  });

  it('回答欄は D-BULL で出す', () => {
    resume({ ...DEFAULT_TRAINING_SETTINGS, mode: 'checkout', questionCount: 10 }, 1, 0);
    fireEvent.click(screen.getByTestId('segment-inner-bull'));
    expect(screen.getByTestId('answer-0')).toHaveTextContent('D-BULL');
  });
});

describe('学習履歴を保存できない端末', () => {
  it('次の問題へ進んでも記録は消えず、保存できていないことを知らせる', () => {
    resume({ ...DEFAULT_TRAINING_SETTINGS, mode: 'checkout', questionCount: 10 }, 1, 0);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    for (let i = 0; i < 2; i += 1) {
      fireEvent.click(screen.getByTestId('segment-t20'));
      fireEvent.click(screen.getByTestId('training-submit'));
      fireEvent.click(screen.getByTestId('training-next'));
    }
    fireEvent.click(screen.getByTestId('clear-history'));
    expect(screen.getByTestId('confirm-clear-history')).toHaveTextContent('回答 2 件の記録');
    expect(screen.getByTestId('training-history-unsaved')).toBeInTheDocument();

    // 端末から消せなかったら知らせ、直ったらもう一度消せる
    const blocked = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    fireEvent.click(screen.getByTestId('confirm-clear-history-confirm'));
    expect(screen.getByTestId('training-history-unsaved')).toBeInTheDocument();
    blocked.mockRestore();
    fireEvent.click(screen.getByTestId('clear-history'));
    fireEvent.click(screen.getByTestId('confirm-clear-history-confirm'));
    expect(screen.queryByTestId('training-history-unsaved')).toBeNull();
  });
});
