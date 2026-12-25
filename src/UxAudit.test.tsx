/**
 * 2026-11-01 監査 フェーズ 3（画面の使い勝手）の回帰テスト。
 *
 *   U-H3 「戻る」で前の画面へ戻り、進行中の TRAINING / SIMULATION を一時保存して再開できる
 *   U-H1 「実際の着弾を入力」を開いたら盤面の先頭へ移る（App.test.tsx 側で確認）
 *   3-8  更新バナーは進行中なら確認を出す / ホームの入力欄から帯に合ったモードを開く /
 *        SIMULATION の計算ミスが続いたら答えを見られる
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';
import { tabFromHash } from './navigation';
import { markUpdateAvailable, resetUpdateStore, setUpdateApplier } from './pwa/updateStore';
import {
  advanceRound,
  createGame,
  roundScoreOf,
  submitScore,
  throwAt,
} from './engine/simulation/game';
import {
  SIMULATION_SESSION_KEY,
  saveSimulationSession,
  TRAINING_SESSION_KEY,
  loadSimulationSession,
  loadTrainingSession,
  parseSimulationSession,
  parseTrainingSession,
} from './storage/sessionResume';
import { appendRecord, loadHistory, type TrainingRecord } from './storage/trainingHistory';

afterEach(() => {
  resetUpdateStore();
});

describe('U-H3 画面の切り替えを履歴に積む', () => {
  it('知らない hash はホームとして扱う', () => {
    expect(tabFromHash('')).toBe('home');
    expect(tabFromHash('#/')).toBe('home');
    expect(tabFromHash('#/training')).toBe('training');
    expect(tabFromHash('#/unknown')).toBe('home');
  });

  it('画面を移ると hash が変わり、「戻る」で前の画面へ戻る', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByTestId('nav-checkout'));
    expect(window.location.hash).toBe('#/checkout');
    await user.click(screen.getByTestId('nav-training'));
    expect(window.location.hash).toBe('#/training');

    act(() => window.history.back());
    await waitFor(() =>
      expect(screen.getByTestId('nav-checkout')).toHaveAttribute('aria-pressed', 'true'),
    );
    act(() => window.history.back());
    await waitFor(() => expect(screen.getByTestId('home-quick')).toBeInTheDocument());
  });

  it('ほかのアプリに埋め込まれているときは、画面を移っても履歴を積まない', async () => {
    const top = Object.getOwnPropertyDescriptor(window, 'top');
    Object.defineProperty(window, 'top', { configurable: true, get: () => ({}) });
    try {
      const user = userEvent.setup();
      render(<App />);
      const length = window.history.length;
      await user.click(screen.getByTestId('nav-checkout'));
      expect(window.location.hash).toBe('#/checkout');
      await user.click(screen.getByTestId('nav-training'));
      expect(window.location.hash).toBe('#/training');
      expect(window.history.length).toBe(length);
    } finally {
      if (top) Object.defineProperty(window, 'top', top);
    }
  });

    it('URL の hash の画面から開く（再読み込みで同じ画面に戻る）', () => {
    window.history.replaceState(null, '', '#/simulation');
    render(<App />);
    expect(screen.getByTestId('nav-simulation')).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('U-H3 進行中の TRAINING を一時保存して再開する', () => {
  it('採点済みの問題まで戻り、学習履歴へは二重に記録しない', async () => {
    const user = userEvent.setup();
    const first = render(<App />);
    await user.click(screen.getByTestId('nav-training'));
    await user.click(screen.getByTestId('start-training'));
    const prompt = screen.getByTestId('status-left').textContent;
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('training-submit'));
    expect(screen.getByTestId('stat-attempts')).toHaveTextContent('1');
    expect(loadTrainingSession()?.answered).toBe(true);
    first.unmount();

    render(<App />);
    await user.click(screen.getByTestId('nav-training'));
    expect(screen.getByTestId('training-resume')).toHaveTextContent('1 問目');
    await user.click(screen.getByTestId('training-resume-apply'));

    expect(screen.getByTestId('status-left').textContent).toBe(prompt);
    expect(screen.getByTestId('answer-0')).toHaveTextContent('T20');
    expect(screen.getByTestId('training-result')).toBeInTheDocument();
    // 採点の基準が変わっていなければ、採点し直しの注記は出さない。
    expect(screen.queryByTestId('training-regraded')).toBeNull();
    expect(screen.getByTestId('stat-attempts')).toHaveTextContent('1');
  });

  /*
   * F1（2026-12-25）: 採点の直し方が変わっても、更新前（b3195fd）に保存した途中経過は同じ問題として開く。
   * 期待する開始点・残りは、更新前のコードで同じ seed から出題した結果。
   */
  const savedBeforeUpdate = (answered: boolean) => ({
    version: 1,
    savedAt: 1,
    settings: {
      mode: 'setup',
      checkoutRange: { min: 2, max: 170 },
      setupRange: { min: 311, max: 350 },
      questionCount: 10,
      timeLimitSeconds: null,
      reviewWeakFirst: false,
    },
    chunks: [{ seed: 7, count: 10, reviewTargets: [] }],
    index: 4,
    answer: ['S20'],
    answered,
    remainingSeconds: null,
  });

  async function resume(answered: boolean) {
    window.localStorage.setItem(TRAINING_SESSION_KEY, JSON.stringify(savedBeforeUpdate(answered)));
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByTestId('nav-training'));
    await user.click(screen.getByTestId('training-resume-apply'));
    expect(screen.getByTestId('training-context-start')).toHaveTextContent('324');
    expect(screen.getByTestId('training-context-throws')).toHaveTextContent('T19 → T19');
    expect(screen.getByTestId('training-context-current')).toHaveTextContent('210');
    expect(screen.getByTestId('answer-0')).toHaveTextContent('20');
    return user;
  }

  it('更新前の採点前の途中経過: 同じ問題に戻り、その問題の答えとして 1 件だけ記録する', async () => {
    const user = await resume(false);
    expect(screen.queryByTestId('training-result')).toBeNull();
    await user.click(screen.getByTestId('training-submit'));
    // 210 → T20 で 150。シングルでは 190 なので、トリプルに入った場合の評価だと示す。
    expect(screen.getByTestId('training-verdict')).toHaveTextContent('正解（トリプルに入った場合の推奨度');
    expect(screen.getByTestId('training-your-answer')).toHaveTextContent('20（トリプルに入った場合）');
    expect(screen.getByTestId('training-answer-route')).toHaveTextContent('トリプルに入った場合');
    const { records } = loadHistory();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      problemKey: 'setup|v2|adjust|start=324|ctx=T19,T19|current=210|darts=1',
      answer: ['S20'],
      learningCorrect: true,
    });
  });

  /** 更新前（b3195fd）のコードが、この問題と回答で残す記録。 */
  const recordBeforeUpdate: TrainingRecord = {
    id: 'q-5-1',
    at: 1,
    kind: 'setup',
    format: 'setup-adjustment',
    problemKey: 'setup|v2|adjust|start=324|ctx=T19,T19|current=210|darts=1',
    difficulty: 'medium',
    primaryCategory: null,
    learningTags: [],
    startRemaining: 324,
    currentRemaining: 210,
    contextualThrows: [],
    dartsAvailable: 1,
    answer: ['S20'],
    ruleValid: true,
    learningCorrect: false,
    grade: 'C',
    failureCode: 'LEAVE_ABOVE_CHECKOUT_RANGE',
    finishDouble: null,
    elapsedMs: 1000,
  };

  it('更新前の採点済みの途中経過: 当時の採点を示し、いまの結果は参考表示にする。履歴は変えない', async () => {
    appendRecord(recordBeforeUpdate);
    const before = loadHistory();
    await resume(true);
    expect(screen.getByTestId('training-result')).toBeInTheDocument();
    const note = screen.getByTestId('training-regraded');
    expect(note).toHaveTextContent('回答したときの採点は「不正解（推奨度 C）」');
    expect(note).toHaveTextContent('参考表示');
    expect(loadHistory()).toEqual(before);
    // 読み上げでも、当時の採点と参考表示を区別できる（監査 2 回目）。
    const announced = screen.getByTestId('live-announcer');
    await waitFor(() => expect(announced).toHaveTextContent('回答したときの採点は「不正解（推奨度 C）」'));
    expect(announced).toHaveTextContent('参考表示');
  });

  it('途中経過の保存より後の記録（別のタブの回答）は、再開する回答の採点として扱わない', async () => {
    appendRecord(recordBeforeUpdate);
    appendRecord({ ...recordBeforeUpdate, id: 'q-5-2', at: 2, learningCorrect: true, grade: 'A' });
    await resume(true);
    expect(screen.getByTestId('training-regraded')).toHaveTextContent('回答したときの採点は「不正解（推奨度 C）」');
  });

  it('同じ問題・同じ回答の記録に違う採点が混ざり、特定できなければ、参考表示だと示す', async () => {
    appendRecord({ ...recordBeforeUpdate, at: 0 });
    appendRecord({ ...recordBeforeUpdate, id: 'q-5-2', learningCorrect: true, grade: 'A' });
    await resume(true);
    const note = screen.getByTestId('training-regraded');
    expect(note).toHaveTextContent('特定できない');
    expect(note).toHaveTextContent('参考表示');
  });

  it.each([
    ['当時の記録が残っている', true, '回答したときの採点は「不正解（推奨度 C）」'],
    ['当時の記録が消えている', false, '特定できない'],
  ])('再開を 2 回続けても、間に入った別の受験の記録を混ぜない（%s）', async (_, kept, expected) => {
    if (kept) appendRecord(recordBeforeUpdate);
    // 途中経過の保存（savedAt = 1）より後に、別のタブで同じ問題へ同じ回答をした。
    appendRecord({ ...recordBeforeUpdate, id: 'q-5-2', at: 2, learningCorrect: true, grade: 'A' });
    const user = await resume(true);
    expect(screen.getByTestId('training-regraded')).toHaveTextContent(expected);

    // 次の問題へ進まずに開き直し、もう一度再開する。
    cleanup();
    render(<App />);
    await user.click(screen.getByTestId('training-resume-apply'));
    expect(screen.getByTestId('training-regraded')).toHaveTextContent(expected);
    expect(loadHistory().records).toHaveLength(kept ? 2 : 1);
  });

  it('採点済みの途中経過で、当時の記録が残っていなければ、いまの基準での参考表示だと示す', async () => {
    await resume(true);
    expect(screen.getByTestId('training-regraded')).toHaveTextContent('いまの基準');
    expect(loadHistory().records).toHaveLength(0);
  });

  it('T が Bust する番号の回答カードは、採点と同じ推奨度 C で、シングルの場合だと示す', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(
      TRAINING_SESSION_KEY,
      JSON.stringify({
        ...savedBeforeUpdate(false),
        settings: { ...savedBeforeUpdate(false).settings, setupRange: { min: 171, max: 181 } },
        index: 8,
      }),
    );
    render(<App />);
    await user.click(screen.getByTestId('nav-training'));
    await user.click(screen.getByTestId('training-resume-apply'));
    expect(screen.getByTestId('training-context-current')).toHaveTextContent('59');
    await user.click(screen.getByTestId('training-submit'));
    expect(screen.getByTestId('training-verdict')).toHaveTextContent('T20 に入ると Bust');
    const card = screen.getByTestId('training-answer-route');
    expect(card).toHaveTextContent('シングルに入った場合');
    // 推奨度は番号全体の採点、着弾の条件は得点・残りの側に付ける。
    expect(card.querySelector('.route-card__badge')).toHaveTextContent('20 の推奨度');
    expect(card.querySelector('.route-card__meta')).toHaveTextContent('シングルに入った場合: 取得 20 点');
    expect(card).toHaveAttribute('data-grade', 'C');
  });

  it('「破棄する」で保存を消す', async () => {
    const user = userEvent.setup();
    const first = render(<App />);
    await user.click(screen.getByTestId('nav-training'));
    await user.click(screen.getByTestId('start-training'));
    first.unmount();

    render(<App />);
    await user.click(screen.getByTestId('nav-training'));
    await user.click(screen.getByTestId('training-resume-discard'));
    expect(screen.queryByTestId('training-resume')).toBeNull();
    expect(window.localStorage.getItem(TRAINING_SESSION_KEY)).toBeNull();
  });

  it('壊れた保存データ・知らない版は読まずに捨てる', () => {
    window.localStorage.setItem(TRAINING_SESSION_KEY, '{not json');
    expect(loadTrainingSession()).toBeNull();
    expect(parseTrainingSession({ version: 2 })).toBeNull();
    expect(parseTrainingSession(null)).toBeNull();
    expect(
      parseTrainingSession({
        version: 1,
        settings: { mode: 'checkout' },
        chunks: [],
        index: 0,
        answer: [],
        answered: false,
        remainingSeconds: null,
      }),
    ).toBeNull();
  });
});

describe('U-H3 進行中の SIMULATION を一時保存して再開する', () => {
  it('投げた 1 投まで戻って続けられる', async () => {
    const user = userEvent.setup();
    const first = render(<App />);
    await user.click(screen.getByTestId('nav-simulation'));
    await user.click(screen.getByTestId('start-simulation'));
    await user.click(screen.getByTestId('segment-t20'));
    const lastThrow = screen.getByTestId('sim-last-throw').textContent;
    expect(loadSimulationSession()?.game.current?.throws).toHaveLength(1);
    first.unmount();

    render(<App />);
    await user.click(screen.getByTestId('nav-simulation'));
    expect(screen.getByTestId('sim-resume')).toHaveTextContent('ラウンド 1');
    await user.click(screen.getByTestId('sim-resume-apply'));
    expect(screen.getByTestId('sim-last-throw').textContent).toBe(lastThrow);
  });

  /*
   * Codex レビュー（PR #37）: 確定したラウンド（RoundRecord）は計算ミスを `entry` の中に持ち、
   * 進行中のラウンドとは形が違う。同じ検査を当てるとラウンド 2 以降の保存が捨てられていた。
   */
  it('ラウンドを確定したあとの保存も読める（計算ミスの記録を含む）', () => {
    let game = createGame(
      { startScore: 501, first9Ppr: 60, averagePpr: 55, missDirection: 'even', maxMiss: 'medium' },
      12345,
    );
    for (let i = 0; i < 3; i += 1) game = throwAt(game, 'segment-t20');
    game = submitScore(game, 999);
    game = submitScore(game, roundScoreOf(game.current!));
    game = advanceRound(game);
    game = throwAt(game, 'segment-t20');
    expect(game.rounds).toHaveLength(1);
    saveSimulationSession(game);

    const loaded = loadSimulationSession();
    expect(loaded).not.toBeNull();
    expect(loaded!.game.rounds[0].entry?.wrongEntries).toEqual([999]);
    expect(loaded!.game.current?.round).toBe(2);
    expect(loaded!.game.current?.throws).toHaveLength(1);
  });

  it('BUST で確定したラウンド（entry が null）を含む保存も読める', () => {
    let game = createGame(
      { startScore: 61, first9Ppr: 167, averagePpr: 167, missDirection: 'even', maxMiss: 'medium' },
      1,
    );
    game = throwAt(game, 'segment-t20');
    expect(game.current?.bust).toBe(true);
    game = advanceRound(game);
    expect(game.rounds[0].entry).toBeNull();
    saveSimulationSession(game);
    expect(loadSimulationSession()?.game.rounds).toHaveLength(1);
  });

  it('壊れた保存データは読まずに捨てる', () => {
    window.localStorage.setItem(SIMULATION_SESSION_KEY, JSON.stringify({ version: 1, game: { seed: 'x' } }));
    expect(loadSimulationSession()).toBeNull();
    expect(window.localStorage.getItem(SIMULATION_SESSION_KEY)).toBeNull();
    expect(parseSimulationSession({ version: 9, game: {} })).toBeNull();
  });
});

describe('3-8 更新バナー', () => {
  it('TRAINING の出題中に「更新」を押したら確認を出し、確定したときだけ更新する', async () => {
    const applier = vi.fn();
    setUpdateApplier(applier);
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByTestId('nav-training'));
    await user.click(screen.getByTestId('start-training'));
    act(() => markUpdateAvailable());

    await user.click(screen.getByTestId('update-banner-apply'));
    expect(screen.getByTestId('update-confirm')).toHaveTextContent('続きから再開');
    expect(applier).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('update-confirm-confirm'));
    expect(applier).toHaveBeenCalledTimes(1);
  });

  it('進行中でなければ、これまでどおりすぐ更新する', async () => {
    const applier = vi.fn();
    setUpdateApplier(applier);
    const user = userEvent.setup();
    render(<App />);
    act(() => markUpdateAvailable());
    await user.click(screen.getByTestId('update-banner-apply'));
    expect(screen.queryByTestId('update-confirm')).toBeNull();
    expect(applier).toHaveBeenCalledTimes(1);
  });
});

describe('3-8 ホームの残り点入力', () => {
  it('2〜170 は CHECKOUT、171〜350 は SETUP をその値で開く', async () => {
    const user = userEvent.setup();
    const first = render(<App />);
    await user.type(screen.getByTestId('score-input'), '302{Enter}');
    expect(screen.getByTestId('nav-setup')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('score-input')).toHaveValue('302');
    first.unmount();
    window.history.replaceState(null, '', '/');

    render(<App />);
    await user.type(screen.getByTestId('score-input'), '103{Enter}');
    expect(screen.getByTestId('nav-checkout')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('standard-route')).toBeInTheDocument();
  });
});

describe('3-8 SIMULATION の計算ミス', () => {
  it('3 回間違えたら答えを見られる。ミスの記録は残る', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByTestId('nav-simulation'));
    await user.click(screen.getByTestId('start-simulation'));
    for (let i = 0; i < 3; i += 1) await user.click(screen.getByTestId('segment-t20'));

    for (let i = 0; i < 2; i += 1) {
      await user.type(screen.getByTestId('sim-score-input'), '999{Enter}');
    }
    expect(screen.queryByTestId('sim-entry-reveal')).toBeNull();
    await user.type(screen.getByTestId('sim-score-input'), '999{Enter}');
    await user.click(screen.getByTestId('sim-entry-reveal'));
    const answer = screen.getByTestId('sim-entry-answer').textContent ?? '';
    const actual = /正しい合計は (\d+) 点/.exec(answer)?.[1];
    expect(actual).toBeDefined();

    await user.type(screen.getByTestId('sim-score-input'), `${actual}{Enter}`);
    expect(screen.getByTestId('sim-next-round')).toBeInTheDocument();
    expect(loadSimulationSession()?.game.current?.entry?.wrongEntries).toEqual([999, 999, 999]);
  });
});
