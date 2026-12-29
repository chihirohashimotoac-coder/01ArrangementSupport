/** 途中保存（SIMULATION）の検証: 形の壊れたデータを読み込まず、画面を落とさない。 */
import { describe, expect, it } from 'vitest';
import { advanceRound, createGame, needsScoreEntry, roundScoreOf, submitScore, throwAt, undoLastThrow } from '../engine/simulation/game';
import { parseSimulationSession } from './sessionResume';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 保存値を自由に改変するテスト用
type Loose = Record<string, any>;

/** 1 ラウンド確定し（計算ミス 1 回）、2 ラウンド目に 1 投して、もう 1 投を戻した状態。 */
function saved(): Loose {
  let game = createGame({ startScore: 501, first9Ppr: 167, averagePpr: 167, missDirection: 'even', maxMiss: 'medium' }, 7);
  for (let i = 0; i < 3; i += 1) game = throwAt(game, 'segment-t20');
  game = advanceRound(submitScore(submitScore(game, 1), 180));
  game = undoLastThrow(throwAt(throwAt(game, 'segment-t20'), 'segment-inner-bull'));
  return structuredClone({ version: 1, savedAt: 1, game }) as unknown as Loose;
}

const accepts = (mutate: (game: Loose) => void) => {
  const raw = saved();
  mutate(raw.game as Loose);
  return parseSimulationSession(raw) !== null;
};

describe('parseSimulationSession', () => {
  it('実際に進めたゲームの途中経過は、上がり・BUST・UNDO・計算ミス・打ち切りを含めてすべて読める', () => {
    const aims = ['segment-t20', 'segment-s1-outer', 'segment-d20', 'segment-inner-bull', 'segment-d1'];
    const rejected: string[] = [];
    const seen = { bust: 0, checkout: 0, abandoned: 0 };
    for (let seed = 1; seed <= 12; seed += 1) {
      let game = createGame({ startScore: [2, 40, 170, 501][seed % 4], first9Ppr: 60, averagePpr: 60, missDirection: 'even', maxMiss: 'large' }, seed);
      for (let step = 0; step < 900 && game.phase !== 'finished'; step += 1) {
        const round = game.current!;
        if (game.phase === 'aiming') {
          game = throwAt(game, aims[(seed + step) % aims.length]);
          if (step % 7 === 0) game = undoLastThrow(game);
        } else {
          if (round.bust) seen.bust += 1;
          if (needsScoreEntry(round) && step % 5 === 0) game = submitScore(game, 999);
          else if (needsScoreEntry(round)) game = submitScore(game, roundScoreOf(round));
          else game = advanceRound(game);
        }
        // 長いゲームは、序盤と終了時と 23 手ごとに照合する
        if (step > 40 && step % 23 !== 0 && game.phase !== 'finished') continue;
        const raw = JSON.parse(JSON.stringify({ version: 1, savedAt: 1, game }));
        if (parseSimulationSession(raw) === null) rejected.push(`${seed}/${step} ${game.phase}`);
      }
      if (game.abandoned) seen.abandoned += 1;
      else if (game.phase === 'finished') seen.checkout += 1;
    }
    expect(rejected).toEqual([]);
    expect(Math.min(seen.bust, seen.checkout, seen.abandoned)).toBeGreaterThan(0);
  });

  it('捨てる: BUST したラウンドを、BUST でなかったことにした保存（残りがマイナスになる）', () => {
    let game = createGame({ startScore: 40, first9Ppr: 167, averagePpr: 167, missDirection: 'even', maxMiss: 'medium' }, 7);
    game = throwAt(game, 'segment-t20');
    expect(game.current!.bust).toBe(true);
    const raw = structuredClone({ version: 1, savedAt: 1, game }) as unknown as Loose;
    expect(parseSimulationSession(raw)).not.toBeNull();
    raw.game.current.bust = false;
    expect(parseSimulationSession(raw)).toBeNull();
  });

  it('正しい保存と、以前の形（replay が無い・1 投ぶんだけ）の保存は読める', () => {
    expect(accepts(() => {})).toBe(true);
    expect(accepts((g) => delete g.replay)).toBe(true);
    expect(accepts((g) => (g.replay = null))).toBe(true);
    expect(accepts((g) => (g.replay = { segmentId: 'segment-t20', drawsBefore: 0 }))).toBe(true);
  });

  it.each<[string, (g: Loose) => void]>([
    ['first9Ppr が無い', (g) => delete g.settings.first9Ppr],
    ['first9Ppr が NaN', (g) => (g.settings.first9Ppr = NaN)],
    ['averagePpr が範囲外', (g) => (g.settings.averagePpr = 1000)],
    ['missDirection が不明', (g) => (g.settings.missDirection = 'diagonal')],
    ['maxMiss が不明', (g) => (g.settings.maxMiss = null)],
    ['startScore が範囲外', (g) => (g.settings.startScore = 1)],
    ['狙った区画が存在しない', (g) => (g.current.throws[0].intendedSegmentId = 'segment-t21')],
    ['狙った区画が外周の MISS', (g) => (g.current.throws[0].intendedSegmentId = 'segment-miss')],
    ['狙いの ID が不明', (g) => (g.current.throws[0].intendedDartId = 'X1')],
    ['着弾の ID が不明', (g) => (g.current.throws[0].actualDartId = 'X1')],
    ['着弾の座標が無い', (g) => (g.current.throws[0].actualPoint = {})],
    ['狙いの座標が null（NaN の JSON 保存）', (g) => (g.rounds[0].throws[1].intendedPoint.x = null)],
    ['得点が無限大', (g) => (g.rounds[0].throws[0].score = Infinity)],
    ['得点が着弾と合わない', (g) => (g.rounds[0].throws[0].score = 1000)],
    ['確定したラウンドの得点が投と合わない', (g) => (g.rounds[0].scored = 60)],
    ['投の残りが前の投とつながらない', (g) => (g.rounds[0].throws[1].leftBefore = 500)],
    ['いまの残りがラウンドの開始点と合わない', (g) => (g.left = 100)],
    ['着弾の座標が、記録した着弾と違う区画にある', (g) => (g.rounds[0].throws[0].actualPoint = { x: 0, y: 200 })],
    ['UNDO の乱数の位置が、消費した数より先', (g) => (g.replay.drawsBefore = g.draws + 1)],
    ['投の乱数の位置が、消費した数より先', (g) => (g.rounds[0].throws[0].drawsBefore = g.draws + 1)],
    ['残りが無い', (g) => delete g.rounds[0].throws[0].leftBefore],
    ['bust が無い', (g) => delete g.current.throws[0].bust],
    ['乱数の位置が負', (g) => (g.current.throws[0].drawsBefore = -1)],
    ['暗算の記録が壊れている', (g) => (g.rounds[0].entry = {})],
    ['間違えた入力が数でない', (g) => (g.current.wrongEntries = ['1'])],
    ['進行中のラウンドが無いのに終わっていない', (g) => (g.current = null)],
    ['入力待ちなのにラウンドが途中', (g) => (g.phase = 'score-entry')],
    ['乱数の消費数が大きすぎる（読み込むと固まる）', (g) => (g.draws = 1e12)],
    ['replay の区画が不明', (g) => (g.replay.segmentId = 'x')],
    ['replay の続きが壊れている', (g) => (g.replay.next = { segmentId: 'segment-t20' })],
  ])('捨てる: %s', (_, mutate) => {
    expect(accepts(mutate)).toBe(false);
  });
});
