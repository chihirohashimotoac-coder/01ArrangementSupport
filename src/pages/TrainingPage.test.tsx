/** TRAINING の制限時間・表記・保存できない端末での学習履歴。 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TRAINING_SETTINGS, type TrainingSettings } from '../engine/training/questions';
import { SAMPLER_VERSION } from '../engine/training/model';
import { generateQuestions } from '../engine/training/sampling';
import { clearHistory } from '../storage/trainingHistory';
import { loadTrainingSession, parseTrainingSession, saveTrainingSession } from '../storage/sessionResume';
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

describe('出題範囲の入力', () => {
  const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
  const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });
  function openSettings() {
    const view = render(<TrainingPage />);
    fireEvent.click(screen.getByRole('button', { name: '詳細設定' }));
    return view;
  }

  it.each(['CHECKOUT 最小値', 'CHECKOUT 最大値', 'SETUP 最小値', 'SETUP 最大値'])(
    '%s を消しても 0 にならず、空欄のまま打ち直せる。空のまま離れると元の値へ戻る',
    (name) => {
      openSettings();
      const before = field(name).value;
      type(name, '');
      expect(field(name).value).toBe('');
      expect(screen.queryByTestId('training-unusable')).toBeNull();
      fireEvent.blur(field(name));
      expect(field(name).value).toBe(before);
      type(name, '200');
      fireEvent.blur(field(name));
      expect(field(name).value).toBe('200');
    },
  );

  it('最小値 > 最大値で始めても、min <= max の整数に直して保存し、再開できる', () => {
    const first = openSettings();
    type('CHECKOUT 最小値', '120');
    type('CHECKOUT 最大値', '60');
    fireEvent.click(screen.getByTestId('start-training'));
    const saved = loadTrainingSession();
    expect(saved?.settings.checkoutRange).toEqual({ min: 60, max: 120 });
    const left = screen.getByTestId('status-left').textContent;
    first.unmount();

    render(<TrainingPage />);
    fireEvent.click(screen.getByTestId('training-resume-apply'));
    expect(screen.getByTestId('status-left').textContent).toBe(left);
  });

  it('小数を打っても、整数の範囲で始めて再開できる', () => {
    const first = openSettings();
    type('CHECKOUT 最小値', '60');
    type('CHECKOUT 最小値', '60.5');
    fireEvent.click(screen.getByTestId('start-training'));
    expect(loadTrainingSession()?.settings.checkoutRange).toEqual({ min: 61, max: 170 });
    first.unmount();
    render(<TrainingPage />);
    expect(screen.getByTestId('training-resume')).toBeInTheDocument();
  });

  it('1 文字ずつ消して空のまま離れても、消す途中の値ではなく元の値へ戻る', () => {
    openSettings();
    for (const text of ['17', '1', '']) type('CHECKOUT 最大値', text);
    fireEvent.blur(field('CHECKOUT 最大値'));
    expect(field('CHECKOUT 最大値').value).toBe('170');
    // 空欄のまま始めても同じ。
    for (const text of ['17', '1', '']) type('CHECKOUT 最大値', text);
    fireEvent.click(screen.getByTestId('start-training'));
    expect(loadTrainingSession()?.settings.checkoutRange).toEqual({ min: 2, max: 170 });
  });

  it('小数を貼り付けて置き換えても捨てず、範囲に出題できる整数があれば始められる', () => {
    openSettings();
    type('CHECKOUT 最小値', '159');
    type('CHECKOUT 最大値', '159');
    expect(screen.getByTestId('training-unusable')).toBeInTheDocument();
    type('CHECKOUT 最大値', '160.5');
    fireEvent.blur(field('CHECKOUT 最大値'));
    expect(screen.queryByTestId('training-unusable')).toBeNull();
    fireEvent.click(screen.getByTestId('start-training'));
    expect(loadTrainingSession()?.settings.checkoutRange).toEqual({ min: 159, max: 160 });
  });
});

describe('1 投調整の結果', () => {
  const settings: TrainingSettings = { ...DEFAULT_TRAINING_SETTINGS, mode: 'setup', questionCount: 10 };

  it('おすすめと同じ番号で正解したら、番号だけで書き、カードは 1 枚にする。違う番号なら 2 枚', () => {
    const questions = generateQuestions({ settings, seed: 1, count: 10, reviewTargets: [] });
    // S・T のどちらに入っても上がれる問題（答えは S 面の Dart、おすすめは T 面の Dart）。
    const index = questions.findIndex(
      (q) => q.format === 'setup-adjustment' && q.expectedAnswer[0].startsWith('T') && !q.promptJa.includes('トリプルに入ったとき'),
    );
    expect(index).toBeGreaterThanOrEqual(0);
    const best = Number(questions[index].expectedAnswer[0].slice(1));
    const answer = (n: number) => {
      resume(settings, 1, index);
      fireEvent.click(screen.getByTestId(`wedge-${n}`));
      fireEvent.click(screen.getByTestId('training-submit'));
    };
    answer(best);
    const headingOf = (testId: string) => screen.getByTestId(testId).querySelector('.training__compare-route')?.textContent;
    expect(headingOf('training-your-answer')).toBe(`${best}`);
    expect(headingOf('training-recommended')).toBe(`${best}`);
    expect(screen.getByTestId('training-answer-route')).toBeInTheDocument();
    expect(screen.queryByTestId('training-best-route')).toBeNull();
    cleanup();
    answer(best === 1 ? 2 : 1);
    expect(screen.getByTestId('training-best-route')).toBeInTheDocument();
  });
});

describe('途中経過に残す出題の版', () => {
  it('新しい出題は版を付けて保存する。無限モードで次のまとまりへ進んでも、同じ並びで再開できる', () => {
    resume({ ...DEFAULT_TRAINING_SETTINGS, mode: 'mixed', questionCount: null }, 1, 9);
    fireEvent.click(screen.getByTestId('wedge-20'));
    fireEvent.click(screen.getByTestId('training-submit'));
    fireEvent.click(screen.getByTestId('training-next'));
    const chunks = loadTrainingSession()!.chunks;
    // 更新前に始めたまとまりには印が無いまま、追加したまとまりにだけ付く。
    expect(chunks.map((chunk) => chunk.sampler)).toEqual([undefined, SAMPLER_VERSION]);
    const shown = screen.getByTestId('status-left').textContent;
    cleanup();
    render(<TrainingPage />);
    fireEvent.click(screen.getByTestId('training-resume-apply'));
    expect(screen.getByTestId('status-left').textContent).toBe(shown);
    expect(screen.getByTestId('training-progress')).toHaveTextContent('11 問目');
  });

  it('知らない版の途中経過は、別の問題で再開しないように捨てる', () => {
    const settings: TrainingSettings = { ...DEFAULT_TRAINING_SETTINGS, questionCount: 10 };
    const saved = (sampler: unknown) => ({
      version: 1, savedAt: 1, settings, chunks: [{ seed: 1, count: 10, reviewTargets: [], sampler }],
      index: 0, answer: [], answered: false, remainingSeconds: null,
    });
    expect([undefined, 1, SAMPLER_VERSION].map((v) => parseTrainingSession(saved(v)) !== null)).toEqual([true, true, true]);
    expect([SAMPLER_VERSION + 1, 0, 1.5, '2', null].map((v) => parseTrainingSession(saved(v)))).toEqual([null, null, null, null, null]);
  });
});
