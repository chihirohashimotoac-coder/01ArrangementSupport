/**
 * CALLER の練習の状態機械（純粋関数。UI・時計・保存から独立）。契約は contract.ts。
 *
 * - ビジットの開始（beginVisit）で真の結果（1〜3 投）と表示位置をすべて確定し、開示数 0 の pending を作る。
 *   呼び出し側はこれを保存してから revealNext で 1 投ずつ開示する。
 * - 回答（answer）は真の状態・乱数を一切変えない。誤答は記録するだけで、正解まで同じ段階に留まる。
 * - コール済みスコア（called）は確定（confirmVisit）のときだけ進む。
 */
import { CALLER_MODEL_ID, START_SCORE, createMatch, playVisit, startNextLeg } from './match';
import { assignDisplay } from './displayPlacement';
import {
  CALLER_SESSION_SCHEMA_VERSION,
  type AnswerValue,
  type CallerSession,
  type CallerSettings,
  type CallerVisitRecord,
  type PendingVisit,
} from './contract';

/** 獲得点・残点の入力範囲（範囲外・空欄・非数・小数は入力エラーで、誤答に数えない）。 */
export const ANSWER_RANGE = { score: 180, remaining: START_SCORE } as const;
/** 正解後に確定表示する時間。 */
export const CONFIRM_MS = 600;
/** Leg のビジット数（2 人戦は両者の合計）がこの倍数に達したら「続ける／中断／中止」を尋ねる（自動では終わらせない）。 */
export const LONG_LEG_VISITS = 100;

export function createSession(settings: CallerSettings, seed: number, sessionId: string, now: number): CallerSession {
  const match = createMatch({ players: settings.abilities.map((ability) => ({ ability })), bestOf: settings.bestOf }, seed);
  return {
    schemaVersion: CALLER_SESSION_SCHEMA_VERSION,
    modelVersion: CALLER_MODEL_ID,
    sessionId,
    revision: -1,
    createdAt: now,
    updatedAt: now,
    settings,
    match,
    called: {
      remaining: match.players.map(() => START_SCORE),
      lastScored: match.players.map(() => null),
      legWins: match.players.map(() => 0),
      leg: match.leg,
    },
    pending: null,
    status: 'active',
    completedVisits: 0,
  };
}

function assertState(ok: boolean, what: string): void {
  if (!ok) throw new Error(`CALLER の状態遷移が不正です: ${what}`);
}

/** 次のビジットの全投と表示位置を確定する（開示数 0）。 */
export function beginVisit(session: CallerSession): CallerSession {
  assertState(session.status === 'active' && session.pending === null && session.match.status === 'in-leg', 'beginVisit');
  const { state, visit } = playVisit(session.match);
  const sequence = session.completedVisits + 1;
  const pending: PendingVisit = {
    visitId: `${session.sessionId}:${sequence}`,
    sequence,
    visit,
    display: assignDisplay(visit.darts),
    revealed: 0,
    stage: 'revealing',
    scoreFixed: null,
    wrong: [],
    inputErrors: 0,
    elapsedMs: 0,
    overLimit: false,
  };
  return { ...session, match: state, pending };
}

/** 1 投を開示する。最後の投を開示したら獲得点の回答へ移る。 */
export function revealNext(session: CallerSession): CallerSession {
  const p = session.pending;
  assertState(session.status === 'active' && p !== null && p.stage === 'revealing' && p.revealed < p.visit.darts.length, 'revealNext');
  const revealed = p!.revealed + 1;
  return { ...session, pending: { ...p!, revealed, stage: revealed === p!.visit.darts.length ? 'score' : 'revealing' } };
}

export type ParsedAnswer = AnswerValue | { readonly kind: 'input-error' };

/** 数値欄の文字列を解釈する（0 以上の整数で範囲内のみ）。 */
export function parseNumberAnswer(text: string, stage: 'score' | 'remaining'): ParsedAnswer {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return { kind: 'input-error' };
  const value = Number(t);
  return value <= ANSWER_RANGE[stage] ? { kind: 'number', value } : { kind: 'input-error' };
}

/** 入力エラー（空欄・範囲外・非数・小数）を数える。誤答・状態は変えない。 */
export function recordInputError(session: CallerSession): CallerSession {
  const p = session.pending;
  assertState(p !== null && (p.stage === 'score' || p.stage === 'remaining'), 'recordInputError');
  return { ...session, pending: { ...p!, inputErrors: p!.inputErrors + 1 } };
}

/** 回答時間を進める（回答中だけ。超過は elapsed > limit で 1 回だけ立てる）。 */
export function addAnswerTime(session: CallerSession, deltaMs: number): CallerSession {
  const p = session.pending;
  if (session.status !== 'active' || p === null || (p.stage !== 'score' && p.stage !== 'remaining') || !(deltaMs > 0)) return session;
  const elapsedMs = p.elapsedMs + deltaMs;
  const limit = session.settings.timeLimitSeconds;
  const overLimit = p.overLimit || (limit !== null && elapsedMs > limit * 1000);
  return { ...session, pending: { ...p, elapsedMs, overLimit } };
}

export type AnswerOutcome = 'correct' | 'wrong';

/** 回答を採点する。正解なら次の段階へ、誤答なら記録して同じ段階のまま。 */
export function answer(session: CallerSession, value: AnswerValue): { session: CallerSession; outcome: AnswerOutcome } {
  const p = session.pending;
  assertState(session.status === 'active' && p !== null && (p.stage === 'score' || p.stage === 'remaining'), 'answer');
  const { visit } = p!;
  let correct: boolean;
  if (p!.stage === 'score') {
    correct =
      visit.result === 'bust'
        ? value.kind === 'bust'
        : visit.result === 'checkout'
          ? value.kind === 'game-shot'
          : value.kind === 'number' && value.value === visit.scored;
  } else {
    correct = value.kind === 'number' && value.value === visit.remainingAfter;
  }
  if (!correct) {
    const wrong = [...p!.wrong, { stage: p!.stage as 'score' | 'remaining', answer: value, atMs: p!.elapsedMs }];
    return { session: { ...session, pending: { ...p!, wrong } }, outcome: 'wrong' };
  }
  const next: PendingVisit =
    p!.stage === 'score' && visit.result === 'normal'
      ? { ...p!, stage: 'remaining', scoreFixed: visit.scored }
      : { ...p!, stage: 'confirming' };
  return { session: { ...session, pending: next }, outcome: 'correct' };
}

/** 確定表示の後、コール済みスコアを進め、visit 明細を作る（保存は呼び出し側が 1 トランザクションで行う）。 */
export function confirmVisit(session: CallerSession, now: number): { session: CallerSession; record: CallerVisitRecord } {
  const p = session.pending;
  assertState(session.status === 'active' && p !== null && p.stage === 'confirming', 'confirmVisit');
  const { visit } = p!;
  const remaining = [...session.called.remaining];
  const lastScored = [...session.called.lastScored];
  const legWins = [...session.called.legWins];
  remaining[visit.player] = visit.remainingAfter;
  lastScored[visit.player] = visit.scored;
  if (visit.result === 'checkout') legWins[visit.player] += 1;
  const record: CallerVisitRecord = {
    visitId: p!.visitId,
    sessionId: session.sessionId,
    sequence: p!.sequence,
    visit,
    display: p!.display,
    scoreFixed: p!.scoreFixed,
    wrong: p!.wrong,
    inputErrors: p!.inputErrors,
    elapsedMs: p!.elapsedMs,
    overLimit: p!.overLimit,
  };
  const status =
    session.match.status === 'match-complete'
      ? 'complete'
      : session.match.status === 'leg-complete'
        ? 'leg-break'
        : session.match.players.reduce((n, pl) => n + pl.legVisits, 0) % LONG_LEG_VISITS === 0
          ? 'long-leg-check'
          : 'active';
  return {
    session: {
      ...session,
      updatedAt: now,
      pending: null,
      called: { ...session.called, remaining, lastScored, legWins },
      completedVisits: session.completedVisits + 1,
      status,
    },
    record,
  };
}

/** Leg の結果の後、次の Leg を始める（両者 501・先攻交代・ペルソナ不変）。 */
export function nextLeg(session: CallerSession): CallerSession {
  assertState(session.status === 'leg-break', 'nextLeg');
  const match = startNextLeg(session.match);
  return {
    ...session,
    match,
    status: 'active',
    called: { ...session.called, remaining: match.players.map(() => START_SCORE), lastScored: match.players.map(() => null), leg: match.leg },
  };
}

/** 長い Leg の確認から続ける。 */
export function continueLongLeg(session: CallerSession): CallerSession {
  assertState(session.status === 'long-leg-check', 'continueLongLeg');
  return { ...session, status: 'active' };
}

/** 中断（全タイマー・開示を止める）。回答中・開示中・長い Leg の確認中のどこからでも。 */
export function pause(session: CallerSession): CallerSession {
  assertState(session.status === 'active' || session.status === 'long-leg-check', 'pause');
  return { ...session, status: 'paused' };
}

/**
 * 明示的な再開（中断した段階のまま）。長い Leg の確認の前後で中断しても確認を飛ばさないよう、
 * 次のビジットの前で Leg のビジット数が 100 の倍数なら確認に戻す（保存された状態だけから決まる）。
 */
export function resume(session: CallerSession): CallerSession {
  assertState(session.status === 'paused', 'resume');
  const legVisits = session.match.players.reduce((n, p) => n + p.legVisits, 0);
  const ask = session.pending === null && session.match.status === 'in-leg' && legVisits > 0 && legVisits % LONG_LEG_VISITS === 0;
  return { ...session, status: ask ? 'long-leg-check' : 'active' };
}

/** 中止（GS・完走としては数えない）。 */
export function abort(session: CallerSession, now: number): CallerSession {
  assertState(session.status !== 'complete' && session.status !== 'aborted', 'abort');
  return { ...session, status: 'aborted', updatedAt: now };
}

/** 画面に出してよい投（開示済みの分だけ）。 */
export function revealedDarts(session: CallerSession) {
  const p = session.pending;
  return p === null ? [] : p.visit.darts.slice(0, p.revealed).map((dart, i) => ({ dart, display: p.display[i] }));
}
