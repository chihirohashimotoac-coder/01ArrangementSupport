/**
 * CALLER の画面（保存の失敗を設定画面でも選ばせる・破棄の保存中の操作・非表示と画面離脱での中断・StrictMode）。
 * 進行役は保存先（メモリ実装）に障害を注入して渡す。
 */
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CallerController } from '../engine/caller/controller';
import { MemoryCallerStore } from '../storage/callerMemoryStore';
import { CallerPage } from './CallerPage';

/** openAnswer の試合の seed。最初に答えるビジットは 45 点。 */
const CALLER_SEED = 1;

const settle = () => act(async () => {
  await vi.advanceTimersByTimeAsync(0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('CallerPage', () => {
  it('中断中の試合の破棄に失敗したら、設定画面から失敗の表示に移り、再試行で破棄できたら設定へ戻る', async () => {
    vi.useFakeTimers();
    const store = new MemoryCallerStore();
    const controller = new CallerController(store);
    render(<CallerPage controller={controller} />);
    await settle(); // 保存先の進行中の確認を待つ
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

  it('設定でも練習中でも、画面の見出し（h1）が 1 つある', async () => {
    vi.useFakeTimers();
    render(<CallerPage controller={new CallerController(new MemoryCallerStore())} />);
    await settle();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    expect(screen.getByTestId('caller-play')).toContainElement(screen.getByRole('heading', { level: 1, name: 'CALLER の練習' }));
  });

  it('Phase 4 監査 1/3 Minor 1: 最後の GAME SHOT の確定表示（0.6 秒）の間も、結果の保存中を表示する', async () => {
    vi.useFakeTimers();
    const store = new MemoryCallerStore();
    let release: () => void = () => {};
    const finish = store.finishSession.bind(store);
    store.finishSession = async (...args) => {
      await new Promise<void>((resolve) => (release = resolve));
      return finish(...args);
    };
    const controller = new CallerController(store);
    render(<CallerPage controller={controller} />);
    await settle(); // 保存先の進行中の確認を待つ
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    // 進行役を直接動かして最後まで正しく答える（最後のビジットの確定表示は解かない）
    await act(async () => {
      for (let guard = 0; guard < 2000 && controller.getState().session!.status !== 'complete'; guard += 1) {
        const s = controller.getState().session!;
        if (s.status === 'leg-break') controller.nextLeg();
        else if (s.status === 'long-leg-check') controller.continueLongLeg();
        if (controller.getState().session!.pending === null) controller.next();
        await vi.advanceTimersByTimeAsync(0);
        const id = controller.getState().session!.pending!.visitId;
        while (controller.getState().session!.pending!.stage === 'revealing') controller.reveal(id, controller.getState().session!.pending!.revealed);
        const v = controller.getState().session!.pending!.visit;
        if (v.result === 'bust') controller.submit(id, 'score', { kind: 'bust' });
        else if (v.result === 'checkout') controller.submit(id, 'score', { kind: 'game-shot' });
        else controller.submit(id, 'score', { kind: 'text', text: String(v.scored) });
        await controller.confirm(id);
        if (controller.getState().session!.status !== 'complete') controller.release(id);
        await vi.advanceTimersByTimeAsync(0);
      }
    });
    expect(controller.getState().hold).not.toBeNull();
    expect(screen.queryByTestId('caller-result')).toBeNull();
    expect(screen.getByTestId('caller-result-saving')).toHaveTextContent('結果を保存しています');
    release();
    await settle();
    expect(screen.queryByTestId('caller-result-saving')).toBeNull();
  });

  it('Phase 4 例外措置 Minor 1: BUST ボタンで誤答した後にもう一度 BUST を押すと、別の試行として誤答に数え、結果の明細も同じ回数', async () => {
    vi.useFakeTimers();
    const store = new MemoryCallerStore();
    const controller = new CallerController(store);
    render(<CallerPage controller={controller} />);
    await settle();
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    // 通常のビジットの得点の段階まで進める（BUST・GAME SHOT のビジットは正しく答えて飛ばす）
    await act(async () => {
      for (let guard = 0; guard < 50; guard += 1) {
        if (controller.getState().session!.pending === null) controller.next();
        await vi.advanceTimersByTimeAsync(0);
        const id = controller.getState().session!.pending!.visitId;
        while (controller.getState().session!.pending!.stage === 'revealing') controller.reveal(id, controller.getState().session!.pending!.revealed);
        const v = controller.getState().session!.pending!.visit;
        if (v.result === 'normal') break;
        controller.submit(id, 'score', { kind: v.result === 'bust' ? 'bust' : 'game-shot' });
        await controller.confirm(id);
        controller.release(id);
        await vi.advanceTimersByTimeAsync(0);
      }
    });
    const p = controller.getState().session!.pending!;
    expect(p.stage).toBe('score');
    fireEvent.click(screen.getByTestId('caller-bust'));
    await settle();
    fireEvent.click(screen.getByTestId('caller-bust')); // 誤答の表示を見てから、もう一度押した
    await settle();
    expect(controller.getState().session!.pending!.wrong.map((w) => w.answer.kind)).toEqual(['bust', 'bust']);
    await act(async () => {
      controller.submit(p.visitId, 'score', { kind: 'text', text: String(p.visit.scored) });
      await controller.confirm(p.visitId);
    });
    expect(store.visits.get(p.visitId)!.wrong).toHaveLength(2);
  });

  it('投擲中は「投擲中 n/3」を出し、盤に刺さった最新の印だけに波紋を出す。全投の開示後は表示を消す', async () => {
    vi.useFakeTimers();
    const controller = new CallerController(new MemoryCallerStore());
    render(<CallerPage controller={controller} />);
    await settle();
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    expect(screen.getByTestId('caller-throwing').textContent).toBe('投擲中 1/3');
    expect(screen.queryByTestId('board-ripple')).toBeNull();
    const id = controller.getState().session!.pending!.visitId;
    await act(async () => {
      controller.reveal(id, 0);
      await vi.advanceTimersByTimeAsync(0);
    });
    const onBoard = controller.getState().session!.pending!.display[0]!.kind === 'board';
    expect(screen.queryAllByTestId('board-ripple')).toHaveLength(onBoard ? 1 : 0);
    await act(async () => {
      while (controller.getState().session!.pending!.stage === 'revealing') controller.reveal(id, controller.getState().session!.pending!.revealed);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByTestId('caller-throwing')).toBeNull();
  });

  it('中止・完了した試合では、盤面側の「中止」を押せない', async () => {
    vi.useFakeTimers();
    const controller = new CallerController(new MemoryCallerStore());
    render(<CallerPage controller={controller} />);
    await settle();
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    expect(screen.getByTestId('caller-abort')).toBeEnabled();
    fireEvent.click(screen.getByTestId('caller-abort'));
    fireEvent.click(screen.getByTestId('caller-abort-dialog-confirm'));
    await settle();
    expect(screen.getByTestId('caller-result')).toBeInTheDocument();
    expect(screen.getByTestId('caller-abort')).toBeDisabled();

    const state = controller.getView();
    const complete = { ...state, session: { ...state.session!, status: 'complete' as const } };
    vi.spyOn(controller, 'getView').mockReturnValue(complete);
    cleanup();
    render(<CallerPage controller={controller} />);
    await settle();
    expect(screen.getByTestId('caller-abort')).toBeDisabled();
  });

  it('長い Leg の確認では、実際のビジット数（2 回目の確認なら 200）を出す', async () => {
    vi.useFakeTimers();
    const controller = new CallerController(new MemoryCallerStore());
    render(<CallerPage controller={controller} />);
    await settle();
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    const state = controller.getView();
    const session = state.session!;
    const long = {
      ...state,
      session: { ...session, status: 'long-leg-check' as const, pending: null, match: { ...session.match, players: session.match.players.map((p) => ({ ...p, legVisits: 200 })) } },
    };
    vi.spyOn(controller, 'getView').mockReturnValue(long);
    cleanup();
    render(<CallerPage controller={controller} />);
    await settle();
    expect(screen.getByTestId('caller-long-leg')).toHaveTextContent('この Leg は 200 ビジットに達しました');
  });

  it('開発時の StrictMode（Effect の再実行）でも、開始しただけでは中断しない', async () => {
    vi.useFakeTimers();
    const controller = new CallerController(new MemoryCallerStore());
    render(
      <StrictMode>
        <CallerPage controller={controller} />
      </StrictMode>,
    );
    await settle(); // 保存先の進行中の確認を待つ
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
    await settle(); // 保存先の進行中の確認を待つ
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
    await settle(); // 保存先の進行中の確認を待つ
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
  it('保存せずに続けて中止した試合から「同じ設定で新しく始める」とき、古い snapshot の破棄に失敗したら新しく始めず失敗を表示する', async () => {
    vi.useFakeTimers();
    const store = new MemoryCallerStore();
    const controller = new CallerController(store);
    render(<CallerPage controller={controller} />);
    await settle(); // 保存先の進行中の確認を待つ
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    store.fail = 'quota';
    fireEvent.click(screen.getByTestId('caller-pause'));
    await settle();
    fireEvent.click(screen.getByTestId('caller-continue-unsaved'));
    fireEvent.click(screen.getByTestId('caller-abort'));
    fireEvent.click(screen.getByTestId('caller-abort-dialog-confirm'));
    await settle();
    const first = controller.getState().session!.sessionId;
    store.fail = 'denied';
    fireEvent.click(screen.getByTestId('caller-restart'));
    await settle();
    expect(controller.getState().session!.sessionId).toBe(first);
    expect(screen.getByTestId('caller-failure-reason')).toBeInTheDocument();
    expect(screen.getByTestId('caller-cancel-discard')).toBeInTheDocument();
    expect(store.active!.sessionId).toBe(first);
    fireEvent.click(screen.getByTestId('caller-retry'));
    await settle();
    expect(store.active).toBeNull();
  });

  it('回答時間のチェックポイントは、時計の更新が不均等（249/250/250 ms）でも最後のチェックポイントから 1 秒で保存を要求する', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    let skew = 0;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => Date.now() + skew);
    const store = new MemoryCallerStore();
    const controller = new CallerController(store);
    render(<CallerPage controller={controller} />);
    await settle(); // 保存先の進行中の確認を待つ
    fireEvent.click(screen.getByTestId('caller-start'));
    for (let i = 0; i < 10 && controller.getState().session?.pending?.stage !== 'score'; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1200);
      });
    }
    expect(controller.getState().session!.pending!.stage).toBe('score');
    expect(store.active!.pending!.elapsedMs).toBe(0);
    skew = -1; // 以後の時計の更新は 249, 250, 250, 250 ms と不均等に届く
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1001);
    });
    const saved = store.active!.pending!.elapsedMs;
    expect(saved).toBeGreaterThanOrEqual(1000);
    expect(saved).toBeLessThanOrEqual(1001);
    expect(vi.getTimerCount()).toBe(1); // 時計の予約は常に 1 本（二重に登録しない）
    // 中断すると時計を止め、中断の保存が最後のチェックポイントになる。再開後はそこから 1 秒の期限。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    fireEvent.click(screen.getByTestId('caller-pause'));
    await settle();
    const paused = store.active!.pending!.elapsedMs;
    expect(store.active!.status).toBe('paused');
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(controller.getState().session!.pending!.elapsedMs).toBe(paused);
    fireEvent.click(screen.getByTestId('caller-resume'));
    await settle();
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(store.active!.pending!.elapsedMs).toBeGreaterThanOrEqual(paused + 1000);
    expect(store.active!.pending!.elapsedMs).toBeLessThanOrEqual(paused + 1001);
    // タブを隠すと精算して中断し、時計の予約は残らない。
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await settle();
    expect(store.active!.status).toBe('paused');
    expect(vi.getTimerCount()).toBe(0);
    hidden.mockRestore();
    now.mockRestore();
  });

  /** 最初の「得点が 2 桁以上の普通のビジット」の回答まで進める（それ以外は正しく答えて飛ばす）。 */
  async function openAnswer(store: MemoryCallerStore) {
    vi.useFakeTimers();
    // 試合の乱数を固定する。最初が 180 点だと、⌫ のテストの打ち間違いが 184 になり、不正解ではなく入力範囲外になる。
    vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
      (array as unknown as Uint32Array).fill(CALLER_SEED);
      return array;
    });
    const controller = new CallerController(store);
    render(<CallerPage controller={controller} />);
    await settle();
    fireEvent.click(screen.getByTestId('caller-start'));
    await settle();
    await act(async () => {
      for (let guard = 0; guard < 50; guard += 1) {
        if (controller.getState().session!.pending === null) controller.next();
        await vi.advanceTimersByTimeAsync(0);
        const id = controller.getState().session!.pending!.visitId;
        while (controller.getState().session!.pending!.stage === 'revealing') controller.reveal(id, controller.getState().session!.pending!.revealed);
        const v = controller.getState().session!.pending!.visit;
        if (v.result === 'normal' && v.scored >= 10) break;
        if (v.result === 'normal') controller.submit(id, 'score', { kind: 'text', text: String(v.scored) });
        else controller.submit(id, 'score', { kind: v.result === 'bust' ? 'bust' : 'game-shot' });
        await controller.confirm(id);
        controller.release(id);
        await vi.advanceTimersByTimeAsync(0);
      }
    });
    return { controller, scored: String(controller.getState().session!.pending!.visit.scored) };
  }
  const field = () => screen.getByTestId<HTMLInputElement>('caller-input');
  const tap = (...keys: string[]) => keys.forEach((key) => fireEvent.click(screen.getByTestId(`caller-key-${key}`)));

  it('誤答のあとの ⌫ は末尾の 1 文字だけを消し、続けて打って確定できる（全消去しない）', async () => {
    const { controller, scored } = await openAnswer(new MemoryCallerStore());
    const last = scored.at(-1)!;
    const slip = last === '4' ? '7' : '4'; // 47 を打ちたいのに 44 になる
    tap(...scored.slice(0, -1), slip);
    fireEvent.click(screen.getByTestId('caller-submit'));
    await settle();
    expect(screen.getByTestId('caller-feedback')).toHaveTextContent('不正解、もう一度');
    // 入力欄は全選択せず、カーソルを末尾に置く（物理キーボードの Backspace も 1 文字削除になる）
    expect(field()).toHaveFocus();
    expect([field().selectionStart, field().selectionEnd]).toEqual([scored.length, scored.length]);
    tap('back');
    expect(field().value).toBe(scored.slice(0, -1));
    tap(last);
    expect(field().value).toBe(scored);
    fireEvent.click(screen.getByTestId('caller-submit'));
    await settle();
    expect(screen.getByTestId('caller-correct')).toBeInTheDocument();
    expect(controller.getState().records.at(-1)!.wrong).toHaveLength(1);
  });

  it('C は入力欄をすべて消し、回答できない間は押せない', async () => {
    await openAnswer(new MemoryCallerStore());
    tap('1', '2', '3');
    const clear = screen.getByTestId('caller-key-clear');
    expect(clear).toHaveAccessibleName('すべて消す');
    expect(clear).toHaveAttribute('type', 'button');
    fireEvent.click(clear);
    expect(field().value).toBe('');
    fireEvent.click(screen.getByTestId('caller-pause'));
    await settle();
    expect(clear).toBeDisabled();
  });
});
