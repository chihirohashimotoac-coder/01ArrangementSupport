import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from './App';
import { MAX_PPR } from './engine/simulation/accuracy';
import {
  PPR_GUIDE_ROWS,
  SETTINGS_HELP_SUMMARY_JA,
} from './engine/simulation/settingsGuide';
import { SIMULATION_SETTINGS_KEY } from './storage/simulationSettings';

type User = ReturnType<typeof userEvent.setup>;

/** LEFT はちょうどその値であること（部分一致だと 2170 が 170 を通してしまう）。 */
function expectLeft(value: number) {
  expect(screen.getByTestId('status-left').textContent).toBe(String(value));
}

/**
 * 能力を 167 にすると σ = 0 になり、狙った的へ必ず入る。
 * 画面のテストを乱数に左右されないようにするために使う。
 */
function setPerfectAbility() {
  fireEvent.change(screen.getByTestId('sim-first9'), { target: { value: String(MAX_PPR) } });
  fireEvent.change(screen.getByTestId('sim-average'), { target: { value: String(MAX_PPR) } });
}

async function openSimulation(user: User) {
  await user.click(screen.getByTestId('nav-simulation'));
}

/** 任意の開始点数で、狙い通りに入るゲームを始める。 */
async function startPerfectGame(user: User, startScore: number) {
  await openSimulation(user);
  await user.click(screen.getByTestId('sim-start-custom'));
  const input = screen.getByTestId('sim-start-custom-input');
  await user.clear(input);
  await user.type(input, String(startScore));
  setPerfectAbility();
  await user.click(screen.getByTestId('start-simulation'));
}

describe('SIMULATION の導線', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('既存モードと同じ階層に SIMULATION がある', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(screen.getByTestId('nav-simulation')).toBeInTheDocument();
    expect(screen.getByTestId('home-simulation')).toBeInTheDocument();
    await user.click(screen.getByTestId('home-simulation'));
    expect(screen.getByTestId('start-simulation')).toBeInTheDocument();
  });

  it('301 / 501 / 701 / CUSTOM を選べる', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openSimulation(user);
    for (const score of [301, 501, 701]) {
      await user.click(screen.getByTestId(`sim-start-${score}`));
      expect(screen.getByTestId(`sim-start-${score}`)).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('start-simulation')).toHaveTextContent(`${score} で始める`);
    }
    await user.click(screen.getByTestId('sim-start-custom'));
    const input = screen.getByTestId('sim-start-custom-input');
    await user.clear(input);
    await user.type(input, '407');
    expect(screen.getByTestId('start-simulation')).toHaveTextContent('407 で始める');
  });

  it('設定の意味と選び方を、折りたたみで読める', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openSimulation(user);

    // 設定画面を長くしないため、既定は閉じた状態にする。
    const ppr = screen.getByTestId('sim-help-ppr');
    expect(ppr).not.toHaveAttribute('open');

    // FIRST 9 / AVERAGE の意味と、167 だけが完全一致であること。
    // 着弾モデル v3（案 3'）: FIRST 9 は最初の 9 投、AVERAGE はゲーム全体の平均。
    expect(ppr).toHaveTextContent('開始から 9 投まで');
    expect(ppr).toHaveTextContent('ゲーム全体の平均');
    expect(ppr).toHaveTextContent(`どちらも ${MAX_PPR} にしたときだけ`);
    // 設定目安は「501 が何投で終わるか」。
    const rows = within(screen.getByTestId('sim-help-ppr-rows')).getAllByRole('listitem');
    expect(rows.length).toBe(PPR_GUIDE_ROWS.length);
    expect(rows[0]).toHaveTextContent(String(PPR_GUIDE_ROWS[0].ppr));
    expect(rows[0]).toHaveTextContent(`${PPR_GUIDE_ROWS[0].darts} 投`);

    // ブレ方向は、縦 = 同じナンバー内の上下 / 横 = 隣のナンバー。
    const direction = screen.getByTestId('sim-help-direction');
    expect(direction).toHaveTextContent('同じナンバー');
    expect(direction).toHaveTextContent('隣のナンバー');
    expect(direction).toHaveTextContent('設定目安');

    // 最大ブレは、外れ幅と「ひどく外したときどこまで飛ぶか」。
    const maxMiss = screen.getByTestId('sim-help-maxmiss');
    expect(maxMiss).toHaveTextContent('隣接エリア');
    expect(maxMiss).toHaveTextContent('OUT BOARD');
    expect(maxMiss).toHaveTextContent('ひどく外した');

    // 開けること（折りたたみは summary のクリックで開く）。
    await user.click(within(ppr).getByText(SETTINGS_HELP_SUMMARY_JA));
    expect(ppr).toHaveAttribute('open');
  });

  it('プレイヤー設定は端末へ保存され、次に開いたときも残る', async () => {
    const user = userEvent.setup();
    const first = render(<App />);
    await openSimulation(user);
    await user.click(screen.getByTestId('sim-start-701'));
    fireEvent.change(screen.getByTestId('sim-first9'), { target: { value: '92' } });
    fireEvent.change(screen.getByTestId('sim-average'), { target: { value: '81' } });
    await user.click(screen.getByTestId('sim-direction-horizontal'));
    await user.click(screen.getByTestId('sim-maxmiss-large'));

    const stored = JSON.parse(window.localStorage.getItem(SIMULATION_SETTINGS_KEY) ?? '{}');
    expect(stored).toMatchObject({
      startScore: 701,
      first9Ppr: 92,
      averagePpr: 81,
      missDirection: 'horizontal',
      maxMiss: 'large',
    });

    first.unmount();
    render(<App />);
    await openSimulation(user);
    expect(screen.getByTestId('sim-first9-value')).toHaveTextContent('92');
    expect(screen.getByTestId('sim-average-value')).toHaveTextContent('81');
    expect(screen.getByTestId('sim-direction-horizontal')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('sim-maxmiss-large')).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('SIMULATION のプレイ', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('盤面で狙いを決めると、着弾が盤面に表示されて残りが減る', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 170);

    expectLeft(170);
    expect(screen.getByTestId('sim-progress')).toHaveTextContent('ROUND 1');

    await user.click(screen.getByTestId('segment-t20'));
    // LEFT は投げても動かさない（残りの暗算まで含めて練習のため）。
    expectLeft(170);
    expect(screen.getByTestId('sim-throw-row-1')).toHaveTextContent('狙い T20');
    expect(screen.getByTestId('sim-throw-row-1')).toHaveTextContent('着弾 T20');
    // 着弾は文字だけでなく、盤面上の位置としても出す。
    expect(screen.getByTestId('board-marker-hit-1')).toBeInTheDocument();
    expect(screen.getByTestId('board-marker-aim-1')).toBeInTheDocument();
  });

  it('ゲーム中はアレンジの答えを一切出さない', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 170);
    await user.click(screen.getByTestId('segment-t20'));

    const play = screen.getByLabelText('SIMULATION プレイ中');
    expect(within(play).queryByText(/おすすめ/)).toBeNull();
    expect(within(play).queryByText(/MY ROUTE/)).toBeNull();
    expect(within(play).queryByText(/OTHER ROUTE/)).toBeNull();
    expect(within(play).queryByText(/次に狙う/)).toBeNull();
    // 既存モードで答えを出している要素が、SIMULATION には現れない。
    expect(screen.queryByTestId('recovery-next')).toBeNull();
    expect(screen.queryByTestId('standard-route')).toBeNull();
    expect(screen.queryByTestId('my-route')).toBeNull();
    expect(screen.queryByTestId('other-routes')).toBeNull();
    expect(screen.queryByTestId('next-visit-route')).toBeNull();
  });

  it('3 投そろうまでは、正しい合計を表示しない', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 170);
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-s20-outer'));

    const entry = screen.getByTestId('sim-entry');
    expect(entry).toHaveTextContent('暗算');
    expect(entry).not.toHaveTextContent('140');
  });

  it('合計が合っていれば、そのまま次のラウンドへ進む', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 501);
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t20'));

    await user.type(screen.getByTestId('sim-score-input'), '180');
    await user.click(screen.getByTestId('sim-score-submit'));
    expect(screen.getByTestId('sim-entry-verdict')).toHaveTextContent('正解');

    await user.click(screen.getByTestId('sim-next-round'));
    expectLeft(321);
    expect(screen.getByTestId('sim-progress')).toHaveTextContent('ROUND 2');
  });

  it('暗算を間違えると「計算ミス」を出し、正解するまで次へ進めない', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 501);
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t19'));
    await user.click(screen.getByTestId('segment-s5-outer'));

    await user.type(screen.getByTestId('sim-score-input'), '126');
    await user.click(screen.getByTestId('sim-score-submit'));
    expect(screen.getByTestId('sim-entry-verdict')).toHaveTextContent('計算ミス');
    expect(screen.getByTestId('sim-entry-detail')).toHaveTextContent('計算が間違っています');
    // 正しい合計は教えない（教えたら暗算にならない）。
    expect(screen.getByTestId('sim-entry-detail')).not.toHaveTextContent('122 です');
    // 「次のラウンドへ」は出ない。
    expect(screen.queryByTestId('sim-next-round')).toBeNull();
    expectLeft(501);

    // 入力欄が空に戻り、フォーカスも戻っているので、そのまま打ち直せる。
    const input = screen.getByTestId('sim-score-input');
    expect(input).toHaveValue('');
    expect(input).toHaveFocus();

    // もう一度間違えても進めない。
    await user.keyboard('130{Enter}');
    expect(screen.queryByTestId('sim-next-round')).toBeNull();

    // 正解して初めて進める。
    await user.keyboard('122{Enter}');
    expect(screen.getByTestId('sim-entry-verdict')).toHaveTextContent('正解');
    expect(screen.getByTestId('sim-entry-detail')).toHaveTextContent('計算ミス 2 回');
    await user.click(screen.getByTestId('sim-next-round'));
    expectLeft(379);
  });

  it('「次のラウンドへ」は Enter キーで押せる', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 501);
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t20'));

    // 3 投目 → 数字 → Enter で確定 → ボタンへフォーカスが移る。
    await user.keyboard('180{Enter}');
    const nextButton = screen.getByTestId('sim-next-round');
    expect(nextButton).toHaveFocus();

    // そのまま Enter でもう一度押せる（マウスへ持ち替えなくてよい）。
    await user.keyboard('{Enter}');
    expectLeft(321);
    expect(screen.getByTestId('sim-progress')).toHaveTextContent('ROUND 2');
  });

  it('BUST の「次のラウンドへ」も Enter で押せる', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 40);
    await user.click(screen.getByTestId('segment-t20')); // BUST

    expect(screen.getByTestId('sim-next-round')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('sim-progress')).toHaveTextContent('ROUND 2');
  });

  it('投擲リストに得点を出さない（暗算の手がかりにしない）', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 501);
    await user.click(screen.getByTestId('segment-t20'));

    const row = screen.getByTestId('sim-throw-row-1');
    expect(row).toHaveTextContent('狙い T20');
    expect(row).toHaveTextContent('着弾 T20');
    expect(row).not.toHaveTextContent('60');
    expect(row).not.toHaveTextContent('点');
  });

  it('アウターブルとインナーブルを別の的として扱う', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 501);

    await user.click(screen.getByTestId('segment-outer-bull'));
    // 投げた順番は「1投目」と書く（以前は D1 / D2 / D3。監査フェーズ 2 / 2-7）。
    expect(screen.getByTestId('sim-throw-row-1')).toHaveTextContent('1投目');
    expect(screen.getByTestId('sim-throw-row-1')).not.toHaveTextContent(/^D1/);
    expect(screen.getByTestId('sim-throw-row-1')).toHaveTextContent('狙い S-BULL');
    expect(screen.getByTestId('sim-throw-row-1')).toHaveTextContent('着弾 S-BULL');

    await user.click(screen.getByTestId('segment-inner-bull'));
    expect(screen.getByTestId('sim-throw-row-2')).toHaveTextContent('狙い D-BULL');
    expect(screen.getByTestId('sim-throw-row-2')).toHaveTextContent('着弾 D-BULL');
  });

  it('BUST ではラウンド開始時の残りへ戻る', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 100);
    await user.click(screen.getByTestId('segment-t20')); // 内部 100 → 40
    expectLeft(100);
    await user.click(screen.getByTestId('segment-t20')); // 40 - 60 → BUST

    expect(screen.getByTestId('status-flag')).toHaveTextContent('BUST');
    expect(screen.getByTestId('sim-entry')).toHaveTextContent('BUST');
    await user.click(screen.getByTestId('sim-next-round'));
    expectLeft(100);
    expect(screen.getByTestId('sim-progress')).toHaveTextContent('ROUND 2');
  });

  it('LEFT はビジット中ずっと動かず、得点を確定して次へ進んだときだけ変わる', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 501);
    expectLeft(501);

    await user.click(screen.getByTestId('segment-t20'));
    expectLeft(501); // 1 投目
    await user.click(screen.getByTestId('segment-t20'));
    expectLeft(501); // 2 投目
    await user.click(screen.getByTestId('segment-t20'));
    expectLeft(501); // 3 投目・得点の確定前

    await user.type(screen.getByTestId('sim-score-input'), '180');
    await user.click(screen.getByTestId('sim-score-submit'));
    expectLeft(501); // 正誤を確認している間もまだ変えない

    await user.click(screen.getByTestId('sim-next-round'));
    expectLeft(321); // 次のビジットへ進んだときに初めて変わる
  });

  it('3 投目より前に Checkout しても、LEFT はビジット開始時のまま', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 40);

    await user.click(screen.getByTestId('segment-d20'));
    expect(screen.getByTestId('status-flag')).toHaveTextContent('CHECKOUT!');
    // 途中で LEFT 0 を出さない。
    expectLeft(40);
    // 残りのダーツは投げられない。
    expect(screen.getByTestId('sim-throw-row-1')).toBeInTheDocument();
    await user.click(screen.getByTestId('segment-t20'));
    expect(screen.queryByTestId('sim-throw-row-2')).toBeNull();
  });

  it('3 投目より前に BUST してもビジットが終わり、次は同じ LEFT で始まる', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 40);

    await user.click(screen.getByTestId('segment-t20')); // 40 - 60 → BUST
    expect(screen.getByTestId('status-flag')).toHaveTextContent('BUST');
    expectLeft(40);
    await user.click(screen.getByTestId('segment-d20'));
    expect(screen.queryByTestId('sim-throw-row-2')).toBeNull();

    await user.click(screen.getByTestId('sim-next-round'));
    expectLeft(40);
    expect(screen.getByTestId('sim-progress')).toHaveTextContent('ROUND 2');
  });

  it('3 投目の確定と同時に、得点入力欄へフォーカスが移る', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 501);
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t20'));

    const input = screen.getByTestId('sim-score-input');
    // 欄を押さなくても、そのまま数字を打てる状態になっている。
    expect(input).toHaveFocus();
    // モバイルで数字キーボードが開く属性。
    expect(input).toHaveAttribute('inputmode', 'numeric');

    await user.keyboard('180{Enter}');
    expect(screen.getByTestId('sim-entry-verdict')).toHaveTextContent('正解');
  });

  it('自動フォーカスで画面を大きく動かさない', async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    const focus = vi.spyOn(HTMLInputElement.prototype, 'focus');
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 501);
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t20'));

    // フォーカスによる自動スクロールは抑止する。
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    // 必要なときだけ最小限動かす（block: 'nearest'）。盤面へは寄せない。
    for (const call of scrollIntoView.mock.calls) {
      expect(call[0]).toMatchObject({ block: 'nearest' });
    }
    for (const context of scrollIntoView.mock.contexts as HTMLElement[]) {
      expect(context).toBe(screen.getByTestId('sim-entry'));
    }
  });

  it('Checkout / BUST のビジットでは入力欄を出さないのでフォーカスも移らない', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 40);
    await user.click(screen.getByTestId('segment-t20')); // BUST
    expect(screen.queryByTestId('sim-score-input')).toBeNull();
  });

  it('3 投目のあとでも、得点を確定する前なら UNDO できる', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 501);
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t20'));
    expect(screen.getByTestId('sim-score-input')).toBeInTheDocument();

    await user.click(screen.getByTestId('sim-undo'));
    // 入力状態が解除され、3 投目を狙い直せる。
    expect(screen.queryByTestId('sim-score-input')).toBeNull();
    expect(screen.queryByTestId('sim-throw-row-3')).toBeNull();
    expect(screen.getByTestId('sim-progress')).toHaveTextContent('DART 3 of 3');

    await user.click(screen.getByTestId('segment-t19'));
    expect(screen.getByTestId('sim-throw-row-3')).toHaveTextContent('狙い T19');
    // 入力欄が戻り、再びフォーカスされる。
    expect(screen.getByTestId('sim-score-input')).toHaveFocus();
  });

  it('「1投戻す」は盤面の直後にあり、直前の狙いと着弾をその横に出す', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 501);

    const board = screen.getByTestId('dartboard');
    const undo = screen.getByTestId('sim-undo');
    const quit = screen.getByTestId('sim-quit');
    // 盤面 → 1投戻す → 中断する の順（取り消しは盤面から離さない）。
    expect(board.compareDocumentPosition(undo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(undo.compareDocumentPosition(quit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(undo).toHaveAccessibleName('直前の 1 投を取り消す');

    const last = screen.getByTestId('sim-last-throw');
    expect(last).toHaveTextContent('1 投目の狙いを決めます');
    expect(last).toHaveTextContent('MISS 部分は狙えません');

    await user.click(screen.getByTestId('segment-t20'));
    expect(last).toHaveTextContent('直前 1投目');
    expect(last).toHaveTextContent('狙い T20');
    expect(last).toHaveTextContent('着弾 T20');
    // 得点は出さない（暗算のため）。
    expect(last).not.toHaveTextContent('60');

    await user.click(screen.getByTestId('segment-t19'));
    expect(last).toHaveTextContent('直前 2投目');
    expect(last).toHaveTextContent('狙い T19');

    await user.click(undo);
    expect(last).toHaveTextContent('直前 1投目');
    expect(last).toHaveTextContent('狙い T20');
  });

  it('得点の入力中は、確定前なら「1投戻す」で直せることを案内する', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 501);
    for (let index = 0; index < 3; index += 1) {
      await user.click(screen.getByTestId('segment-t20'));
    }
    expect(screen.getByTestId('sim-entry-undo-hint')).toHaveTextContent('確定する前');
    expect(screen.getByTestId('sim-entry-undo-hint')).toHaveTextContent('確定したあとは戻せません');

    // 確定したあとは案内も取り消しも出さない。
    await user.keyboard('180{Enter}');
    expect(screen.queryByTestId('sim-entry-undo-hint')).toBeNull();
    expect(screen.getByTestId('sim-undo')).toBeDisabled();
  });

  it('直前の 1 投だけ取り消せる', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 501);
    expect(screen.getByTestId('sim-undo')).toBeDisabled();

    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t19'));
    // 2 投しても LEFT はビジット開始時のまま。
    expectLeft(501);

    await user.click(screen.getByTestId('sim-undo'));
    expectLeft(501);
    expect(screen.queryByTestId('sim-throw-row-2')).toBeNull();

    // 同じ DART 番号から狙い直せる。
    await user.click(screen.getByTestId('segment-t18'));
    expect(screen.getByTestId('sim-throw-row-2')).toHaveTextContent('狙い T18');
  });
});

describe('ゲームの振り返り（GAME REVIEW）', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('ダブルアウトで終わると「ゲームの振り返り」を表示する', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 170);

    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-inner-bull'));
    expect(screen.getByTestId('status-flag')).toHaveTextContent('CHECKOUT!');

    await user.type(screen.getByTestId('sim-score-input'), '170');
    await user.click(screen.getByTestId('sim-score-submit'));
    await user.click(screen.getByTestId('sim-next-round'));

    const review = screen.getByTestId('sim-review');
    expect(review).toBeInTheDocument();
    expect(screen.getByTestId('sim-summary-start')).toHaveTextContent('170');
    expect(screen.getByTestId('sim-summary-darts')).toHaveTextContent('3');
    expect(screen.getByTestId('sim-summary-ppr')).toHaveTextContent('170.00');
    expect(screen.getByTestId('sim-summary-miss')).toHaveTextContent('0 回');
    expect(screen.getByTestId('sim-summary-checkout-darts')).toHaveTextContent('3');
    expect(screen.getByTestId('sim-summary-checkout-score')).toHaveTextContent('170');

    // 1 投ごとの判断が、狙いに対する評価として出る。
    expect(screen.getByTestId('sim-verdict-1')).toHaveTextContent('良い判断');
    expect(screen.getByTestId('sim-throw-1')).toHaveTextContent('狙い T20');
  });

  it('振り返りの見出し・判断・記録名は日本語で出し、用語の意味を折りたたみで読める', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 40);
    await user.click(screen.getByTestId('segment-d20'));
    await user.keyboard('40{Enter}');
    await user.click(screen.getByTestId('sim-next-round'));

    const review = screen.getByTestId('sim-review');
    expect(within(review).getByRole('heading', { level: 2, name: 'ゲームの振り返り' })).toBeVisible();
    expect(screen.getByTestId('sim-summary-status')).toHaveTextContent('上がりました');
    expect(screen.getByTestId('sim-verdict-1')).toHaveTextContent('良い判断');
    expect(screen.getByTestId('sim-round-1')).toHaveTextContent('1 ビジット目');
    expect(screen.getByTestId('sim-round-1')).toHaveTextContent('開始 40 点');
    for (const english of ['GAME REVIEW', 'GOOD DECISION', 'CALCULATION MISS', 'CHECKOUT DARTS', 'CHECKOUT SCORE', 'FIRST 9 PPR']) {
      expect(review).not.toHaveTextContent(english);
    }

    const glossary = screen.getByTestId('sim-review-glossary');
    expect(glossary).not.toHaveAttribute('open');
    for (const label of ['良い判断', 'もっと良い狙いあり', '上がり方を見直す', '残し方を見直す', 'ボギーを残した', '得点を伸ばす場面', '判定対象外']) {
      expect(glossary).toHaveTextContent(label);
    }
    expect(glossary).toHaveTextContent('BUST');
    expect(glossary).toHaveTextContent('3 投あたりの平均得点');
  });

  it('結果・良かった判断・改善ポイント・次に意識することと全投を読める', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 40);
    await user.click(screen.getByTestId('segment-d20'));
    await user.keyboard('40{Enter}');
    await user.click(screen.getByTestId('sim-next-round'));

    expect(screen.getByTestId('sim-summary-status')).toHaveTextContent('40 から開始し、上がりました');
    expect(screen.getByTestId('sim-summary-checkout')).toHaveTextContent('開始 40 点から 1 投');
    expect(screen.getByTestId('sim-summary-darts')).toHaveTextContent('1');
    expect(screen.getByTestId('sim-summary-ppr')).toHaveTextContent('120.00');

    const good = screen.getByTestId('sim-highlight-good');
    expect(good).toHaveTextContent('残り 40');
    expect(good).toHaveTextContent('狙い D20');
    expect(good).toHaveTextContent('良い判断');
    expect(screen.getByTestId('sim-highlight-improve')).toHaveTextContent('なし');
    expect(screen.getByTestId('sim-highlight-improve')).toHaveTextContent('採点できた狙いの範囲');
    expect(screen.getByTestId('sim-next-focus')).toHaveTextContent('次のゲームで意識すること');

    // 振り返りを開いた直後から内訳と全投を読める。
    const all = screen.getByTestId('sim-all-throws');
    expect(all).toHaveTextContent('全投（1 投）');
    expect(within(all).getByText(/狙い D20 ／ 着弾 D20/)).toBeVisible();
    expect(screen.getByTestId('sim-throw-1')).toHaveTextContent('狙い D20');
    expect(screen.getByTestId('sim-verdict-breakdown')).toHaveTextContent('採点した狙い 1 投のうち、良い判断 1 投');
    // 改善候補が無ければ「見直し候補」の折りたたみは出さない。
    expect(screen.queryByTestId('sim-improvements')).toBeNull();
  });

  it('「同じ条件でもう一度」は同じ設定で新しいゲームを始める', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 40);
    await user.click(screen.getByTestId('segment-d20'));
    await user.keyboard('40{Enter}');
    await user.click(screen.getByTestId('sim-next-round'));

    await user.click(screen.getByTestId('sim-retry'));
    expect(screen.queryByTestId('sim-review')).toBeNull();
    expectLeft(40);
    expect(screen.getByTestId('sim-progress')).toHaveTextContent('ROUND 1');
    expect(screen.queryByTestId('sim-throw-row-1')).toBeNull();
    // 能力の設定も引き継ぐ（167 なので狙い通りに入る）。
    await user.click(screen.getByTestId('segment-d20'));
    expect(screen.getByTestId('sim-throw-row-1')).toHaveTextContent('着弾 D20');
  });

  it('振り返りには計算ミスも残る', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 40);
    await user.click(screen.getByTestId('segment-d20'));
    // 一度間違えてから正解する。
    await user.type(screen.getByTestId('sim-score-input'), '20');
    await user.click(screen.getByTestId('sim-score-submit'));
    expect(screen.getByTestId('sim-entry-verdict')).toHaveTextContent('計算ミス');
    await user.keyboard('40{Enter}');
    await user.click(screen.getByTestId('sim-next-round'));

    expect(screen.getByTestId('sim-summary-miss')).toHaveTextContent('1 回');
    expect(screen.getByTestId('sim-round-miss-1')).toHaveTextContent('正しくは 40');
  });

  it('設定へ戻ると、次のゲームを始められる', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 40);
    await user.click(screen.getByTestId('segment-d20'));
    await user.type(screen.getByTestId('sim-score-input'), '40');
    await user.click(screen.getByTestId('sim-score-submit'));
    await user.click(screen.getByTestId('sim-next-round'));

    await user.click(screen.getByTestId('sim-restart'));
    expect(screen.getByTestId('start-simulation')).toBeInTheDocument();
  });
});

describe('既存モードへの影響', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('SIMULATION を触ったあとでも CHECKOUT は同じように動く', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 501);
    await user.click(screen.getByTestId('segment-t20'));

    await user.click(screen.getByTestId('nav-checkout'));
    const input = screen.getByTestId('score-input');
    await user.clear(input);
    await user.type(input, '170');
    // CHECKOUT では従来どおり答えが出る。
    expect(await screen.findByTestId('standard-route')).toBeInTheDocument();
  });
});

describe('着弾モデル v3（案 3\'）の AVERAGE', () => {
  it('FIRST 9 60 / AVERAGE 60 のような設定でも、丸めのお知らせを出さない', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByTestId('nav-simulation'));
    fireEvent.change(screen.getByTestId('sim-first9'), { target: { value: '60' } });
    fireEvent.change(screen.getByTestId('sim-average'), { target: { value: '60' } });
    expect(screen.queryByTestId('sim-average-capped')).toBeNull();
    expect(screen.getByTestId('sim-average-value')).toHaveTextContent('60');
  });
});

describe('F4 / F5: 振り返りの基準と PPR の数え方', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('設定・結果・First9・用語の説明が、実投数ベース・3投換算でそろう', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 40);
    await user.click(screen.getByTestId('segment-d20'));
    await user.type(screen.getByTestId('sim-score-input'), '40');
    await user.click(screen.getByTestId('sim-score-submit'));
    await user.click(screen.getByTestId('sim-next-round'));
    const basis = '実投数ベース・3投換算';
    const summary = screen.getByTestId('sim-review');
    expect(within(summary).getByText(`PPR（${basis}）`)).toBeInTheDocument();
    expect(screen.getByTestId('sim-summary-first9').parentElement).toHaveTextContent(basis);
    expect(screen.getByTestId('sim-review-glossary')).toHaveTextContent('CALLER の 3DA');

    await user.click(screen.getByTestId('sim-restart'));
    expect(screen.getByRole('group', { name: new RegExp(basis) })).toBeInTheDocument();
    const help = screen.getByTestId('sim-help-ppr');
    expect(help).toHaveTextContent('実際に投げた本数');
    // 501 の投数で選ぶのは AVERAGE だけ。FIRST 9 は最初の 9 投の得点で選ぶ。
    expect(help).toHaveTextContent('FIRST 9 の設定目安: 最初に投げた 9 本の得点の合計');
    expect(help).toHaveTextContent('AVERAGE の設定目安: ふだん 501 が何投で終わるか');
  });

  it('112 で T20 → S20 → D16 と計画どおりに上がったら、2 投目に計画の続きだと添える', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 112);
    for (const id of ['t20', 's20-outer', 'd16']) await user.click(screen.getByTestId(`segment-${id}`));
    await user.type(screen.getByTestId('sim-score-input'), '112');
    await user.click(screen.getByTestId('sim-score-submit'));
    await user.click(screen.getByTestId('sim-next-round'));
    expect(screen.getByTestId('sim-plan-2')).toHaveTextContent('計画（T20 → S20 → D16）の続き');
    expect(screen.getByTestId('sim-verdict-2')).toHaveTextContent('もっと良い狙いあり');
    expect(screen.queryByTestId('sim-plan-1')).toBeNull();
  });

  // 計画の 3 投目が「良い判断」にならないのは 202 の D-BULL だけ（82 の候補一覧に無いので、評価の対象外になる）。
  it('202 で T20 → T20 → D-BULL と計画どおりに投げたら、3 投目に計画の続きだと添える', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 202);
    for (const id of ['t20', 't20', 'inner-bull']) await user.click(screen.getByTestId(`segment-${id}`));
    await user.type(screen.getByTestId('sim-score-input'), '170');
    await user.click(screen.getByTestId('sim-score-submit'));
    await user.click(screen.getByTestId('sim-next-round'));
    for (const id of ['d16']) await user.click(screen.getByTestId(`segment-${id}`));
    await user.type(screen.getByTestId('sim-score-input'), '32');
    await user.click(screen.getByTestId('sim-score-submit'));
    await user.click(screen.getByTestId('sim-next-round'));
    expect(screen.getByTestId('sim-plan-3')).toHaveTextContent('計画（T20 → T20 → D-BULL）の続き');
    expect(screen.getByTestId('sim-verdict-3')).not.toHaveTextContent('もっと良い狙いあり');
    expect(screen.queryByTestId('sim-plan-2')).toBeNull();
  });
});

describe('SIMULATION の表示の取り違え', () => {
  beforeEach(() => window.localStorage.clear());

  it('1 投で上がった・BUST したときは、進捗と盤面の案内が実際の投数に合う', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 40);
    await user.click(screen.getByTestId('segment-t20')); // 1 投目で BUST
    expect(screen.getByTestId('sim-progress')).toHaveTextContent('DART 1 of 3');
  });

  it('2 投で上がったビジットは、進捗・盤面の案内・入力欄の名前を 2 投にそろえる', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 100);
    await user.click(screen.getByTestId('segment-t20'));
    await user.click(screen.getByTestId('segment-d20'));
    expect(screen.getByTestId('sim-progress')).toHaveTextContent('DART 2 of 3');
    expect(screen.getByTestId('sim-score-input')).toHaveAccessibleName('この 2 投の合計得点');
    expect(screen.getByTestId('board-disabled-reason')).toHaveTextContent('2 投の合計を入力してください');
  });

  it('「答えを見る」で開いた答えは、1投戻す・中断のあとの同じ番号のラウンドへ持ち越さない', async () => {
    const user = userEvent.setup();
    render(<App />);
    const mistakes = async () => {
      for (let i = 0; i < 3; i += 1) {
        await user.clear(screen.getByTestId('sim-score-input'));
        await user.type(screen.getByTestId('sim-score-input'), '1{Enter}');
      }
    };
    const throwThree = async () => {
      for (let i = 0; i < 3; i += 1) await user.click(screen.getByTestId('segment-t20'));
    };
    await startPerfectGame(user, 501);
    await throwThree();
    await mistakes();
    await user.click(screen.getByTestId('sim-entry-reveal'));
    expect(screen.getByTestId('sim-entry-answer')).toBeInTheDocument();

    await user.click(screen.getByTestId('sim-undo'));
    await user.click(screen.getByTestId('segment-t20'));
    await mistakes();
    expect(screen.queryByTestId('sim-entry-answer')).toBeNull();
    await user.click(screen.getByTestId('sim-entry-reveal'));

    await user.click(screen.getByTestId('sim-quit'));
    await user.click(screen.getByTestId('confirm-quit-confirm'));
    await user.click(screen.getByTestId('start-simulation'));
    await throwThree();
    await mistakes();
    expect(screen.queryByTestId('sim-entry-answer')).toBeNull();
  }, 30_000);

  it('振り返りの全投リストは、見出しの階層を 1 段下げて入れ子にしない', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startPerfectGame(user, 40);
    await user.click(screen.getByTestId('segment-d20'));
    await user.type(screen.getByTestId('sim-score-input'), '40{Enter}');
    await user.click(screen.getByTestId('sim-next-round'));
    const rounds = screen.getByTestId('sim-all-throws').querySelector('.simulation__rounds') as HTMLElement;
    expect(within(rounds).getAllByRole('heading', { level: 4 }).length).toBeGreaterThan(0);
    expect(rounds.querySelectorAll('h3')).toHaveLength(0);
  });
});
