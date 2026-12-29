/**
 * 保存された CALLER の試合の検証（保存先の実装から独立した純粋関数）。保存値は消さず、判定だけを返す。
 *
 * - 再開（restoreSession）: スキーマ・モデル版を確かめた上で、設定と seed から試合を**最初から再生**し、
 *   確定済みの明細・開示中のビジット・表示位置・コール済みスコア・真の状態が再生結果と一致することを確かめる。
 *   一致しなければ破損（corrupt）。再生はエンジンを呼ぶだけで、乱数を引き直して別の結果にすることはない。
 * - 履歴（restoreHistory）: 終わった試合の振り返り用。モデルが更新されても見られるよう再生はせず、
 *   画面と集計が読む項目の形だけを確かめる。
 */
import {
  CALLER_DRAFT_MAX,
  CALLER_SESSION_SCHEMA_VERSION,
  type AnswerValue,
  type CallerSession,
  type CallerVisitRecord,
  type CalledScoreboard,
  type UnreadableReason,
} from './contract';
import { assignDisplay } from './displayPlacement';
import { BEST_OF_OPTIONS, CALLER_MODEL_ID, START_SCORE, createMatch, playVisit, restoreMatch, sameMatch, startNextLeg, type CallerMatchState } from './match';
import { FIXED_TEMPOS, TIME_LIMIT_MAX, TIME_LIMIT_MIN } from './settingsInput';

export type RestoreResult =
  | { readonly ok: true; readonly session: CallerSession; readonly visits: readonly CallerVisitRecord[] }
  | { readonly ok: false; readonly reason: UnreadableReason };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * 保存先のキー・進行中の印として有効な sessionId（空でない 64 文字以内の文字列）。
 * これに当たらない値は、別の id へ変換せず「安全に識別できない」として扱う（保存先の判定はすべてこれを使う）。
 */
export const isCallerSessionId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;

/** 素のデータか調べる節点数の上限（共有参照で走査が爆発しないように。match.ts の復元と同じ値）。 */
const PLAIN_DATA_NODE_LIMIT = 100_000;

/**
 * 保存値が JSON・構造化複製で作れる素のデータだけか（match.ts の復元と同じ判定）。
 * 値を読む前に、プロパティ記述子だけで調べる（getter を呼ばない）。
 */
function isPlainData(root: unknown): boolean {
  let budget = PLAIN_DATA_NODE_LIMIT;
  const ancestors = new Set<object>();
  const visit = (v: unknown): boolean => {
    if (v === null || v === undefined || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return true;
    if (typeof v !== 'object') return false;
    if ((budget -= 1) < 0 || ancestors.has(v)) return false;
    const isArray = Array.isArray(v);
    if (Object.getPrototypeOf(v) !== (isArray ? Array.prototype : Object.prototype)) return false;
    if (Object.getOwnPropertySymbols(v).length > 0) return false;
    ancestors.add(v);
    const ok = Object.entries(Object.getOwnPropertyDescriptors(v)).every(
      ([k, d]) => (isArray && k === 'length') || (d.enumerable === true && 'value' in d && visit(d.value)),
    );
    ancestors.delete(v);
    return ok;
  };
  return visit(root);
}

/**
 * 再生した値（expected）と保存値（saved、素のデータであることは確認済み）が同じか。JSON 文字列化は NaN・Infinity・
 * undefined を null や「無い」と区別しないので使わない。保存値の余分なキーは拒否し、再生した値が undefined のキーだけは、
 * JSON 保存で消えるので保存値に無くてよい（match.ts の復元と同じ規則）。
 */
function same(expected: unknown, saved: unknown): boolean {
  if (typeof expected !== 'object' || expected === null || typeof saved !== 'object' || saved === null) return expected === saved;
  if (Array.isArray(expected) !== Array.isArray(saved)) return false;
  // 配列の空き要素は、長さとキーの照合で拒否する
  if (Array.isArray(expected) && expected.length !== (saved as unknown[]).length) return false;
  const x = expected as Obj;
  const y = saved as Obj;
  const has = (o: Obj, k: string) => Object.prototype.hasOwnProperty.call(o, k);
  return (
    Object.keys(y).every((k) => has(x, k) && same(x[k], y[k])) &&
    Object.keys(x).every((k) => has(y, k) || (x[k] === undefined && !Array.isArray(x)))
  );
}

// 配列の検査は Array.from を通す（every は空き要素を飛ばすので、長さを保って消された要素を見逃す）
const STATUSES = ['active', 'paused', 'leg-break', 'long-leg-check', 'complete', 'aborted'];

function isAnswer(v: unknown): v is AnswerValue {
  if (!isObj(v)) return false;
  return v.kind === 'bust' || v.kind === 'game-shot' || (v.kind === 'number' && isInt(v.value, 0, START_SCORE));
}

function isWrongList(v: unknown): boolean {
  return Array.isArray(v) && Array.from(v).every((w) => isObj(w) && (w.stage === 'score' || w.stage === 'remaining') && isAnswer(w.answer) && isTime(w.atMs));
}

function isSettings(v: unknown): boolean {
  if (!isObj(v)) return false;
  const n = v.players;
  const tempo = v.tempo;
  return (
    (n === 1 || n === 2) &&
    (BEST_OF_OPTIONS as readonly unknown[]).includes(v.bestOf) &&
    Array.isArray(v.abilities) &&
    v.abilities.length === n &&
    Array.from(v.abilities).every((a) => isObj(a) && typeof a.first9 === 'number' && Number.isFinite(a.first9) && typeof a.average === 'number' && Number.isFinite(a.average)) &&
    typeof v.sameAbility === 'boolean' &&
    Array.isArray(v.presetIds) &&
    v.presetIds.length === n &&
    Array.from(v.presetIds).every((p) => p === null || typeof p === 'string') &&
    isObj(tempo) &&
    (tempo.kind === 'persona' || (tempo.kind === 'fixed' && (FIXED_TEMPOS as readonly unknown[]).includes(tempo.ms))) &&
    (v.timeLimitSeconds === null || isInt(v.timeLimitSeconds, TIME_LIMIT_MIN, TIME_LIMIT_MAX))
  );
}

/** 明細のうち、再生では決まらない回答側の項目（誤答・入力エラー・時間・超過）。 */
function isAnswerSide(r: Obj, limit: number | null): boolean {
  return (
    isWrongList(r.wrong) &&
    isInt(r.inputErrors) &&
    isTime(r.elapsedMs) &&
    typeof r.overLimit === 'boolean' &&
    // 超過は elapsed > limit になった時点で立ち、時間は減らないので、同じ保存の中では常にこの関係になる
    r.overLimit === (limit !== null && (r.elapsedMs as number) > limit * 1000)
  );
}

/**
 * 明細を複製して連番の順に並べる（素のデータでなければ null）。配列の添字も、値を読む前に記述子で調べる
 * （空き要素と getter を拒否し、調べた値だけを使う）。
 */
function cloneVisits(savedVisits: readonly unknown[]): unknown[] | null {
  const checked: unknown[] = [];
  for (let i = 0; i < savedVisits.length; i += 1) {
    const d = Object.getOwnPropertyDescriptor(savedVisits, i);
    if (d === undefined || !('value' in d) || !isPlainData(d.value)) return null;
    checked.push(d.value);
  }
  return structuredClone(checked).sort((a, b) => (isObj(a) && isObj(b) ? Number(a.sequence) - Number(b.sequence) : 0));
}

/** 進行中の試合を検証する（rawVisits は保存先の明細。順不同でよい）。 */
export function restoreSession(raw: unknown, rawVisits: readonly unknown[]): RestoreResult {
  try {
    return restoreChecked(raw, rawVisits);
  } catch {
    return { ok: false, reason: 'corrupt' };
  }
}

function restoreChecked(savedSession: unknown, savedVisits: readonly unknown[]): RestoreResult {
  if (!isObj(savedSession) || !isPlainData(savedSession)) return { ok: false, reason: 'corrupt' };
  // 以後は複製だけを読み、複製だけを返す（渡された保存値を書き換えても、返した値は変わらない）
  const raw = structuredClone(savedSession);
  if (raw.schemaVersion !== CALLER_SESSION_SCHEMA_VERSION) return { ok: false, reason: 'unknown-schema' };
  if (raw.modelVersion !== CALLER_MODEL_ID) return { ok: false, reason: 'model-mismatch' };
  const restored = restoreMatch(raw.match);
  if (!restored.ok) {
    const reason = restored.error === 'UNKNOWN_SCHEMA' ? 'unknown-schema' : restored.error === 'MODEL_MISMATCH' ? 'model-mismatch' : 'corrupt';
    return { ok: false, reason };
  }
  const sessionId = raw.sessionId;
  if (
    !isCallerSessionId(sessionId) ||
    !isInt(raw.revision) ||
    !isTime(raw.createdAt) ||
    !isTime(raw.updatedAt) ||
    !isSettings(raw.settings) ||
    !STATUSES.includes(raw.status as string) ||
    !isInt(raw.completedVisits) ||
    !isObj(raw.called)
  ) {
    return { ok: false, reason: 'corrupt' };
  }
  const session = raw as unknown as CallerSession;
  const limit = session.settings.timeLimitSeconds;
  const saved = restored.state;

  const visits = cloneVisits(savedVisits);
  if (visits === null || visits.length !== session.completedVisits) return { ok: false, reason: 'corrupt' };

  // 設定と seed から再生する（設定と真の状態の食い違い・明細の改変・表示位置の改変を検出する）
  let match: CallerMatchState = createMatch({ players: session.settings.abilities.map((ability) => ({ ability })), bestOf: session.settings.bestOf }, saved.seed);
  let called: CalledScoreboard = scoreboardFor(match);
  for (let i = 0; i < visits.length; i += 1) {
    const r = visits[i];
    if (!isObj(r) || r.visitId !== `${sessionId}:${i + 1}` || r.sessionId !== sessionId || r.sequence !== i + 1) return { ok: false, reason: 'corrupt' };
    if (match.status === 'leg-complete') {
      match = startNextLeg(match);
      called = scoreboardFor(match, called.legWins);
    } else if (match.status === 'match-complete') {
      return { ok: false, reason: 'corrupt' };
    }
    const played = playVisit(match);
    match = played.state;
    const v = played.visit;
    if (!same(v, r.visit) || !same(assignDisplay(v.darts), r.display) || !isAnswerSide(r, limit)) return { ok: false, reason: 'corrupt' };
    if (r.scoreFixed !== (v.result === 'normal' ? v.scored : null)) return { ok: false, reason: 'corrupt' };
    const remaining = [...called.remaining];
    const lastScored = [...called.lastScored];
    const legWins = [...called.legWins];
    remaining[v.player] = v.remainingAfter;
    lastScored[v.player] = v.scored;
    if (v.result === 'checkout') legWins[v.player] += 1;
    called = { ...called, remaining, lastScored, legWins };
  }

  const p = raw.pending;
  if (p !== null) {
    if (!isObj(p) || !['active', 'paused', 'aborted'].includes(session.status)) return { ok: false, reason: 'corrupt' };
    if (match.status === 'leg-complete') {
      match = startNextLeg(match);
      called = scoreboardFor(match, called.legWins);
    } else if (match.status === 'match-complete') {
      return { ok: false, reason: 'corrupt' };
    }
    const played = playVisit(match);
    match = played.state;
    const v = played.visit;
    const n = v.darts.length;
    const stage = p.stage;
    const scoreFixedOk =
      stage === 'remaining' ? v.result === 'normal' && p.scoreFixed === v.scored
      : stage === 'confirming' ? p.scoreFixed === (v.result === 'normal' ? v.scored : null)
      : p.scoreFixed === null;
    const shaped =
      p.visitId === `${sessionId}:${visits.length + 1}` &&
      p.sequence === visits.length + 1 &&
      same(v, p.visit) &&
      same(assignDisplay(v.darts), p.display) &&
      isInt(p.revealed, 0, n) &&
      (stage === 'revealing' ? (p.revealed as number) < n : ['score', 'remaining', 'confirming'].includes(stage as string) && p.revealed === n) &&
      scoreFixedOk &&
      isAnswerSide(p, limit) &&
      (p.draft === undefined ||
        (isObj(p.draft) && (p.draft.stage === 'score' || p.draft.stage === 'remaining') && typeof p.draft.text === 'string' && p.draft.text.length <= CALLER_DRAFT_MAX));
    if (!shaped) return { ok: false, reason: 'corrupt' };
  }
  // Leg の結果の後に「次の Leg」を押していれば、次の Leg が始まっている
  if (p === null && match.status === 'leg-complete' && saved.status === 'in-leg') {
    match = startNextLeg(match);
    called = scoreboardFor(match, called.legWins);
  }
  if (!sameMatch(match, saved) || !same(called, session.called)) return { ok: false, reason: 'corrupt' };
  const status = session.status;
  if (p === null) {
    if (status === 'complete' && match.status !== 'match-complete') return { ok: false, reason: 'corrupt' };
    if (status === 'leg-break' && match.status !== 'leg-complete') return { ok: false, reason: 'corrupt' };
    if ((status === 'active' || status === 'paused' || status === 'long-leg-check') && match.status !== 'in-leg') return { ok: false, reason: 'corrupt' };
  }
  // 残り点の入力待ちで保存した練習は、獲得点が正解済みなので確定へ進める（残り点はもう答えさせない）。
  const pending = (session.pending?.stage as string) === 'remaining' ? { ...session.pending!, stage: 'confirming' as const } : session.pending;
  return { ok: true, session: { ...session, pending, match: saved }, visits: visits as CallerVisitRecord[] };
}

function scoreboardFor(match: CallerMatchState, legWins?: readonly number[]): CalledScoreboard {
  return {
    remaining: match.players.map(() => START_SCORE),
    lastScored: match.players.map(() => null),
    legWins: legWins ? [...legWins] : match.players.map(() => 0),
    leg: match.leg,
  };
}

const DART_RESULTS = ['board', 'out', 'bounce'];

function isVisitShape(v: unknown, players: number): boolean {
  if (!isObj(v)) return false;
  return (
    isInt(v.player, 0, players - 1) &&
    isInt(v.leg, 1) &&
    isInt(v.visitNumber, 1) &&
    isInt(v.start, 2, START_SCORE) &&
    ['normal', 'bust', 'checkout'].includes(v.result as string) &&
    isInt(v.scored, 0, 180) &&
    isInt(v.remainingAfter, 0, START_SCORE) &&
    isInt(v.actualDarts, 1, 3) &&
    isInt(v.recordedDarts, 1, 3) &&
    Array.isArray(v.darts) &&
    v.darts.length === v.actualDarts &&
    Array.from(v.darts).every(
      (d) =>
        isObj(d) &&
        DART_RESULTS.includes(d.result as string) &&
        (d.region === null || typeof d.region === 'string') &&
        typeof d.aim === 'string' &&
        typeof d.dartId === 'string' &&
        isInt(d.score, 0, 60) &&
        isInt(d.planStep, 0),
    )
  );
}

/**
 * 終わった試合（履歴）の検証。再生はせず、画面と集計が読む項目の形だけを確かめる。
 * sessionId は保存先で引いたキー。中の試合の sessionId と食い違う記録は壊れている（別の記録を指してしまう）。
 * 明細は 1 からの連番で、件数が保存した completedVisits と一致すること（末尾だけの欠損も読めない記録にする）。
 */
export function restoreHistory(savedSession: unknown, savedVisits: readonly unknown[], sessionId: string): RestoreResult {
  try {
    if (!isObj(savedSession) || !isPlainData(savedSession)) return { ok: false, reason: 'corrupt' };
    const raw = structuredClone(savedSession);
    if (raw.schemaVersion !== CALLER_SESSION_SCHEMA_VERSION) return { ok: false, reason: 'unknown-schema' };
    if (
      !isCallerSessionId(sessionId) ||
      raw.sessionId !== sessionId ||
      !isSettings(raw.settings) ||
      (raw.status !== 'complete' && raw.status !== 'aborted') ||
      !isTime(raw.updatedAt) ||
      !isInt(raw.completedVisits) ||
      savedVisits.length !== raw.completedVisits
    ) {
      return { ok: false, reason: 'corrupt' };
    }
    const settings = raw.settings as unknown as CallerSession['settings'];
    const visits = cloneVisits(savedVisits);
    const ok = visits?.every(
      (r, i) =>
        isObj(r) &&
        r.sessionId === raw.sessionId &&
        r.sequence === i + 1 &&
        isVisitShape(r.visit, settings.players) &&
        Array.isArray(r.display) &&
        isAnswerSide(r, settings.timeLimitSeconds),
    );
    if (!ok) return { ok: false, reason: 'corrupt' };
    return { ok: true, session: raw as unknown as CallerSession, visits: visits as CallerVisitRecord[] };
  } catch {
    return { ok: false, reason: 'corrupt' };
  }
}
