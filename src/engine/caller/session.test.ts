/**
 * CALLER の練習の状態機械（R03・R04・R05 の状態部分・R09 の時計の積算）。
 * 実エンジンの固定 seed で進め、目的の種類のビジットが出るまで正しく回答して確定する。
 */
import { describe, expect, it } from 'vitest';
import { CALLER_PRESETS } from './ability';
import type { AnswerValue, CallerSession, CallerSettings } from './contract';
import { serializeMatch, type CallerVisit } from './match';
import {
  abort,
  addAnswerTime,
  answer,
  beginVisit,
  confirmVisit,
  continueLongLeg,
  createSession,
  nextLeg,
  parseNumberAnswer,
  pause,
  recordInputError,
  resume,
  revealNext,
  revealedDarts,
} from './session';

const MID = CALLER_PRESETS.find((p) => p.id === 'intermediate')!;
const settings = (over: Partial<CallerSettings> = {}): CallerSettings => ({
  players: 1,
  bestOf: 1,
  abilities: [{ first9: MID.first9, average: MID.average }],
  sameAbility: true,
  presetIds: ['intermediate'],
  tempo: { kind: 'fixed', ms: 1200 },
  timeLimitSeconds: null,
  ...over,
});
const DUAL = settings({ players: 2, bestOf: 3, abilities: [MID, MID].map(({ first9, average }) => ({ first9, average })), presetIds: ['intermediate', 'intermediate'] });

const revealAll = (s: CallerSession) => {
  let x = s;
  while (x.pending!.stage === 'revealing') x = revealNext(x);
  return x;
};
const correctAnswers = (v: CallerVisit): AnswerValue[] =>
  v.result === 'bust' ? [{ kind: 'bust' }] : v.result === 'checkout' ? [{ kind: 'game-shot' }] : [{ kind: 'number', value: v.scored }];

/** 正しく回答して確定する。 */
function callCorrectly(s: CallerSession): CallerSession {
  let x = revealAll(s);
  for (const a of correctAnswers(x.pending!.visit)) x = answer(x, a).session;
  return confirmVisit(x, 0).session;
}

/** 条件に合うビジットが開示前の状態になるまで進める（それ以前は正しく回答して確定）。 */
function advanceTo(s0: CallerSession, want: (v: CallerVisit) => boolean): CallerSession {
  let s = s0;
  for (let i = 0; i < 2000; i += 1) {
    if (s.status === 'leg-break') s = nextLeg(s);
    if (s.status === 'long-leg-check') s = continueLongLeg(s);
    if (s.status === 'complete') s = createSession(s.settings, s.match.seed + 1, s.sessionId, 0);
    const opened = beginVisit(s);
    if (want(opened.pending!.visit)) return opened;
    s = callCorrectly(opened);
  }
  throw new Error('見つかりません');
}

describe('CALLER 状態機械: 採点（R03）', () => {
  const start = createSession(settings(), 20261220, 'sid', 0);

  it('通常ビジット: 回答は獲得点だけ。誤答は記録して同じまま、正解で確定へ進み、残りは確定で更新する', () => {
    const s = revealAll(advanceTo(start, (v) => v.result === 'normal' && v.scored === 60));
    const v = s.pending!.visit;
    expect(s.pending!.stage).toBe('score');
    let r = answer(s, { kind: 'number', value: 59 });
    expect(r.outcome).toBe('wrong');
    r = answer(r.session, { kind: 'bust' });
    r = answer(r.session, { kind: 'game-shot' });
    expect(r.session.pending!.stage).toBe('score');
    expect(r.session.pending!.wrong.map((w) => w.answer.kind)).toEqual(['number', 'bust', 'game-shot']);
    r = answer(r.session, { kind: 'number', value: 60 });
    expect(r.outcome).toBe('correct');
    expect(r.session.pending!.stage).toBe('confirming');
    expect(r.session.pending!.scoreFixed).toBe(60);
    const done = confirmVisit(r.session, 5);
    expect(done.session.called.remaining[v.player]).toBe(v.start - 60);
    expect(done.session.called.lastScored[v.player]).toBe(60);
    expect(done.record.wrong).toHaveLength(3);
    expect(done.session.pending).toBeNull();
    expect(done.session.completedVisits).toBe(s.completedVisits + 1);
  });

  it('0 点の通常ビジットは数値 0 が正解で、BUST ボタンは誤答（通常 0 と BUST を区別）', () => {
    const s = revealAll(advanceTo(start, (v) => v.result === 'normal' && v.scored === 0));
    expect(answer(s, { kind: 'bust' }).outcome).toBe('wrong');
    const r = answer(s, { kind: 'number', value: 0 });
    expect(r.outcome).toBe('correct');
    expect(r.session.pending!.stage).toBe('confirming');
  });

  it('BUST: 数値（0 を含む）・GAME SHOT は誤答、BUST だけが正解。コール済みの残りは開始 LEFT のまま', () => {
    const s = revealAll(advanceTo(start, (v) => v.result === 'bust'));
    const v = s.pending!.visit;
    expect(answer(s, { kind: 'number', value: 0 }).outcome).toBe('wrong');
    expect(answer(s, { kind: 'game-shot' }).outcome).toBe('wrong');
    const r = answer(s, { kind: 'bust' });
    expect(r.session.pending!.stage).toBe('confirming');
    expect(confirmVisit(r.session, 0).session.called.remaining[v.player]).toBe(v.start);
  });

  it('GAME SHOT: 数値 0・BUST は誤答、GAME SHOT だけが正解。単独は試合終了', () => {
    const s = revealAll(advanceTo(start, (v) => v.result === 'checkout'));
    expect(answer(s, { kind: 'number', value: 0 }).outcome).toBe('wrong');
    expect(answer(s, { kind: 'bust' }).outcome).toBe('wrong');
    const done = confirmVisit(answer(s, { kind: 'game-shot' }).session, 0).session;
    expect(done.status).toBe('complete');
    expect(done.called.legWins).toEqual([1]);
  });

  it('早期終了（1・2 投の BUST / GS）は未投のダーツを作らない', () => {
    const s = advanceTo(start, (v) => v.result !== 'normal' && v.actualDarts < 3);
    expect(s.pending!.visit.darts).toHaveLength(s.pending!.visit.actualDarts);
    expect(s.pending!.display).toHaveLength(s.pending!.visit.actualDarts);
  });

  it('入力の解釈: 空欄・空白・非数・小数・負数・範囲外は入力エラー（誤答に数えない）', () => {
    for (const t of ['', ' ', 'abc', '1.5', '-1', '181', '1e2', '６０']) expect(parseNumberAnswer(t)).toEqual({ kind: 'input-error' });
    expect(parseNumberAnswer('0')).toEqual({ kind: 'number', value: 0 });
    expect(parseNumberAnswer(' 180 ')).toEqual({ kind: 'number', value: 180 });
    const s = revealAll(beginVisit(start));
    const e = recordInputError(s);
    expect(e.pending!.inputErrors).toBe(1);
    expect(e.pending!.wrong).toHaveLength(0);
    expect(e.pending!.stage).toBe('score');
  });

  it('開示前の投は画面へ出せない（revealedDarts は開示数だけ）', () => {
    let s = beginVisit(start);
    expect(revealedDarts(s)).toHaveLength(0);
    s = revealNext(s);
    expect(revealedDarts(s)).toHaveLength(1);
    expect(() => answer(s, { kind: 'number', value: 0 })).toThrow();
  });
});

describe('CALLER 状態機械: 回答時間（R09 の積算）', () => {
  const limited = createSession(settings({ timeLimitSeconds: 10 }), 7, 'sid', 0);

  it('期限ちょうどは超過でなく、1 ms でも超えたら 1 回だけ超過。誤答・正解でリセットしない', () => {
    let s = revealAll(advanceTo(limited, (v) => v.result === 'normal'));
    s = addAnswerTime(s, 6000);
    s = answer(s, { kind: 'number', value: 999 }).session; // 入力範囲は UI で検査する。ここでは誤答として記録
    s = addAnswerTime(s, 4000);
    expect(s.pending!.elapsedMs).toBe(10000);
    expect(s.pending!.overLimit).toBe(false);
    s = addAnswerTime(s, 1);
    expect(s.pending!.overLimit).toBe(true);
    s = addAnswerTime(s, 5000);
    s = answer(s, { kind: 'number', value: s.pending!.visit.scored }).session;
    expect(s.pending!.overLimit).toBe(true);
    expect(s.pending!.elapsedMs).toBe(15001);
    expect(s.pending!.wrong[0].atMs).toBe(6000);
  });

  it('開示中・確定中・中断中は時間を進めない。制限 OFF でも時間は測る', () => {
    const off = createSession(settings(), 7, 'sid', 0);
    let s = beginVisit(off);
    expect(addAnswerTime(s, 1000).pending!.elapsedMs).toBe(0);
    s = revealAll(s);
    s = addAnswerTime(s, 1500);
    expect(s.pending!.elapsedMs).toBe(1500);
    expect(s.pending!.overLimit).toBe(false);
    const paused = pause(s);
    expect(addAnswerTime(paused, 1000).pending!.elapsedMs).toBe(1500);
    expect(() => revealNext(pause(beginVisit(off)))).toThrow();
    expect(resume(paused).status).toBe('active');
  });
});

describe('CALLER 状態機械: 決定性と試合の進行（R04・R05 の状態部分）', () => {
  it('誤答の数・回答時間・中断の有無が違っても、真の状態（投擲・乱数・勝敗）は同じ', () => {
    const run = (noisy: boolean) => {
      let s = createSession(DUAL, 99, 'sid', 0);
      const seen: string[] = [];
      for (let i = 0; i < 60 && s.status !== 'complete'; i += 1) {
        if (s.status === 'leg-break') s = nextLeg(s);
        s = beginVisit(s);
        if (noisy) s = resume(pause(s));
        s = revealAll(s);
        if (noisy) {
          s = addAnswerTime(s, 12345);
          // どのビジットでも誤答になる回答（179 点は 3 投で作れない。BUST のビジットには GAME SHOT）。
          s = answer(s, { kind: 'number', value: 179 }).session;
          s = answer(s, { kind: s.pending!.visit.result === 'bust' ? 'game-shot' : 'bust' }).session;
          s = recordInputError(s);
        }
        for (const a of correctAnswers(s.pending!.visit)) s = answer(s, a).session;
        s = confirmVisit(s, 0).session;
        seen.push(serializeMatch(s.match));
      }
      return seen;
    };
    expect(run(true)).toEqual(run(false));
  });

  it('2 人 Bo3: Leg の勝者が決まると Leg 結果で止まり、次の Leg は両者 501・先攻交代。過半数で試合結果', () => {
    let s = createSession(DUAL, 5, 'sid', 0);
    const legStarters: number[] = [s.match.legStarter];
    for (let i = 0; i < 400 && s.status !== 'complete'; i += 1) {
      if (s.status === 'leg-break') {
        expect(s.called.legWins.reduce((a, b) => a + b, 0)).toBe(s.match.leg);
        s = nextLeg(s);
        legStarters.push(s.match.legStarter);
        expect(s.called.remaining).toEqual([501, 501]);
        expect(s.called.leg).toBe(s.match.leg);
      }
      s = callCorrectly(beginVisit(s));
    }
    expect(s.status).toBe('complete');
    expect(Math.max(...s.called.legWins)).toBe(2);
    expect(s.called.legWins).toEqual(s.match.legWins);
    for (let i = 1; i < legStarters.length; i += 1) expect(legStarters[i]).not.toBe(legStarters[i - 1]);
  });

  it('100 の倍数のビジットに達したら自動で終わらせず確認する。続ける・中止を選べる（中止は完了扱いしない）', () => {
    let s = revealAll(beginVisit(createSession(settings(), 3, 'sid', 0)));
    const players = s.match.players.map((p) => ({ ...p, legVisits: 100 }));
    s = { ...s, match: { ...s.match, players }, pending: { ...s.pending!, visit: { ...s.pending!.visit, result: 'normal' } } };
    for (const a of correctAnswers(s.pending!.visit)) s = answer(s, a).session;
    const checked = confirmVisit(s, 0).session;
    expect(checked.status).toBe('long-leg-check');
    expect(continueLongLeg(checked).status).toBe('active');
    expect(abort(checked, 1).status).toBe('aborted');
  });

  it('長い Leg の確認の前後で中断・再開しても、次のビジットの前なら確認に戻る（飛ばさない）', () => {
    let s = createSession(settings(), 3, 'sid', 0);
    s = { ...s, match: { ...s.match, players: s.match.players.map((p) => ({ ...p, legVisits: 100 })) } };
    expect(resume(pause({ ...s, status: 'long-leg-check' })).status).toBe('long-leg-check');
    expect(resume(pause(s)).status).toBe('long-leg-check');
    const midVisit = beginVisit({ ...s, match: { ...s.match, players: s.match.players.map((p) => ({ ...p, legVisits: 99 })) } });
    expect(resume(pause(midVisit)).status).toBe('active');
  });

  it('2 人戦は両者の合計で Leg 100 ビジット目に確認する（選手別の 50 回では見逃さない）', () => {
    const INTRO = CALLER_PRESETS.find((p) => p.id === 'intro')!;
    const intro = { first9: INTRO.first9, average: INTRO.average };
    let s = createSession(settings({ players: 2, bestOf: 1, abilities: [intro, intro], presetIds: ['intro', 'intro'] }), 108, 'sid', 0);
    while (s.status === 'active' && s.completedVisits < 100) s = callCorrectly(beginVisit(s));
    expect(s.completedVisits).toBe(100); // seed 108 の入門同士は（SETUP の狙いが変わり、seed 2 は 35 ビジットで終わるようになった）この Leg を 100 ビジットでは終えない
    expect(s.match.players.map((p) => p.legVisits)).toEqual([50, 50]);
    expect(s.status).toBe('long-leg-check');
  });
});
