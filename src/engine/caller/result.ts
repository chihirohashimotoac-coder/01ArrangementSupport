/**
 * CALLER の練習結果・履歴の指標（仕様書 6.1）。確定したビジットの明細（CallerVisitRecord）だけから計算する純粋関数。
 *
 * - 分母は回答を確定したビジット（中止したときの未回答のビジットは数えない）。分母 0 は null（画面では「—」）。
 * - 一発正解: 通常は獲得点・残点とも初回で正解、BUST / GAME SHOT は初回の専用判定で正解（= 誤答 0 件）。時間超過は別の指標。
 * - 段階別: 通常ビジットの獲得点・残点と、BUST / GAME SHOT の特別判定に分ける。試行 = 誤答 + 正解の 1 回（入力エラーは含めない）。
 * - 時間: 確定したビジットの回答時間の平均・中央値（偶数件は中央 2 件の平均）、超過数・率（制限 OFF の率は null）。
 * - 選手別: stats.ts（校正ハーネスと同じ集計）。Leg は GAME SHOT で終わったものだけを締める（中止で途中の Leg は
 *   ビジットとしては 3DA・First9 の加重集計に入るが、Leg 数・完全 First9 には入れない）。
 */
import type { CallerSession, CallerSettings, CallerVisitRecord } from './contract';
import { addVisit, closeLeg, emptyStats, summarize, type PlayerStats, type StatsSummary } from './stats';

export interface StageCount {
  readonly attempts: number;
  readonly wrong: number;
}

export interface CallerPlayerResult {
  readonly stats: PlayerStats;
  readonly summary: StatsSummary;
}

export interface CallerResultSummary {
  readonly visits: number;
  readonly firstTry: number;
  readonly firstTryRate: number | null;
  /** 誤答の総数と、誤答が 1 回以上あったビジット数。 */
  readonly wrong: number;
  readonly wrongVisits: number;
  readonly inputErrors: number;
  readonly stages: { readonly score: StageCount; readonly remaining: StageCount; readonly special: StageCount };
  /** 通常の 0 点を BUST と答えた・BUST を 0 と答えた回数。 */
  readonly zeroBustConfusions: number;
  /** BUST を GAME SHOT と答えた・GAME SHOT を BUST と答えた回数。 */
  readonly bustGameShotConfusions: number;
  readonly time: {
    readonly meanMs: number | null;
    readonly medianMs: number | null;
    readonly overLimit: number;
    /** 制限 OFF・分母 0 は null。 */
    readonly overLimitRate: number | null;
  };
  readonly legWins: readonly number[];
  /** 勝者（過半数の Leg に達した選手）。中止で決まっていなければ null。 */
  readonly winner: number | null;
  readonly players: readonly CallerPlayerResult[];
}

const ratio = (num: number, den: number): number | null => (den > 0 ? num / den : null);

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function buildCallerResult(settings: CallerSettings, records: readonly CallerVisitRecord[]): CallerResultSummary {
  const n = records.length;
  const stages = { score: { attempts: 0, wrong: 0 }, remaining: { attempts: 0, wrong: 0 }, special: { attempts: 0, wrong: 0 } };
  let zeroBust = 0;
  let bustGs = 0;
  for (const r of records) {
    const { result, scored } = r.visit;
    const wrongScore = r.wrong.filter((w) => w.stage === 'score');
    if (result === 'normal') {
      stages.score.attempts += 1 + wrongScore.length;
      stages.score.wrong += wrongScore.length;
      const wrongRemaining = r.wrong.length - wrongScore.length;
      stages.remaining.attempts += 1 + wrongRemaining;
      stages.remaining.wrong += wrongRemaining;
      if (scored === 0) zeroBust += wrongScore.filter((w) => w.answer.kind === 'bust').length;
    } else {
      stages.special.attempts += 1 + r.wrong.length;
      stages.special.wrong += r.wrong.length;
      if (result === 'bust') {
        zeroBust += r.wrong.filter((w) => w.answer.kind === 'number' && w.answer.value === 0).length;
        bustGs += r.wrong.filter((w) => w.answer.kind === 'game-shot').length;
      } else {
        bustGs += r.wrong.filter((w) => w.answer.kind === 'bust').length;
      }
    }
  }
  const times = records.map((r) => r.elapsedMs);
  const overLimit = records.filter((r) => r.overLimit).length;
  const firstTry = records.filter((r) => r.wrong.length === 0).length;

  const players = Array.from({ length: settings.players }, () => emptyStats());
  const legWins = players.map(() => 0);
  const legs = new Map<number, CallerVisitRecord[]>();
  for (const r of records) {
    addVisit(players[r.visit.player], r.visit);
    legs.set(r.visit.leg, [...(legs.get(r.visit.leg) ?? []), r]);
  }
  for (const legRecords of legs.values()) {
    const winner = legRecords.find((r) => r.visit.result === 'checkout')?.visit.player;
    if (winner === undefined) continue; // 中止で途中の Leg は締めない
    legWins[winner] += 1;
    players.forEach((stats, p) => closeLeg(stats, legRecords.filter((r) => r.visit.player === p).map((r) => r.visit), p === winner));
  }
  const needed = (settings.bestOf + 1) / 2;
  const winnerIndex = legWins.findIndex((w) => w >= needed);

  return {
    visits: n,
    firstTry,
    firstTryRate: ratio(firstTry, n),
    wrong: records.reduce((sum, r) => sum + r.wrong.length, 0),
    wrongVisits: records.filter((r) => r.wrong.length > 0).length,
    inputErrors: records.reduce((sum, r) => sum + r.inputErrors, 0),
    stages,
    zeroBustConfusions: zeroBust,
    bustGameShotConfusions: bustGs,
    time: {
      meanMs: n > 0 ? times.reduce((a, b) => a + b, 0) / n : null,
      medianMs: median(times),
      overLimit,
      overLimitRate: settings.timeLimitSeconds === null ? null : ratio(overLimit, n),
    },
    legWins,
    winner: winnerIndex >= 0 ? winnerIndex : null,
    players: players.map((stats) => ({ stats, summary: summarize(stats) })),
  };
}

/** 履歴の一覧に出す要約（終了の保存と同じトランザクションで作って保存する）。 */
export interface CallerHistorySummary {
  readonly finishedAt: number;
  readonly status: 'complete' | 'aborted';
  readonly players: 1 | 2;
  readonly bestOf: number;
  readonly abilities: readonly { readonly first9: number; readonly average: number }[];
  readonly presetIds: readonly (string | null)[];
  readonly visits: number;
  readonly firstTryRate: number | null;
  readonly meanAnswerMs: number | null;
  readonly legWins: readonly number[];
  readonly winner: number | null;
}

export function summarizeForHistory(session: CallerSession, records: readonly CallerVisitRecord[]): CallerHistorySummary {
  const result = buildCallerResult(session.settings, records);
  return {
    finishedAt: session.updatedAt,
    status: session.status === 'complete' ? 'complete' : 'aborted',
    players: session.settings.players,
    bestOf: session.settings.bestOf,
    abilities: session.settings.abilities.map((a) => ({ first9: a.first9, average: a.average })),
    presetIds: [...session.settings.presetIds],
    visits: result.visits,
    firstTryRate: result.firstTryRate,
    meanAnswerMs: result.time.meanMs,
    legWins: result.legWins,
    winner: result.winner,
  };
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isNumOrNull = (v: unknown) => v === null || isNum(v);

/** 保存された要約が一覧に出せる形か（壊れた記録は「読めない記録」として一覧に出し、削除だけできるようにする）。 */
export function isHistorySummary(v: unknown): v is CallerHistorySummary {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    isNum(o.finishedAt) &&
    (o.status === 'complete' || o.status === 'aborted') &&
    (o.players === 1 || o.players === 2) &&
    isNum(o.bestOf) &&
    // 選手ごとの配列は選手数の長さで、空き要素も調べる（every は空き要素を飛ばすので Array.from を通す）
    Array.isArray(o.abilities) &&
    o.abilities.length === o.players &&
    Array.from(o.abilities).every((a) => typeof a === 'object' && a !== null && isNum((a as Record<string, unknown>).first9) && isNum((a as Record<string, unknown>).average)) &&
    Array.isArray(o.presetIds) &&
    o.presetIds.length === o.players &&
    Array.from(o.presetIds).every((p) => p === null || typeof p === 'string') &&
    isNum(o.visits) &&
    isNumOrNull(o.firstTryRate) &&
    isNumOrNull(o.meanAnswerMs) &&
    Array.isArray(o.legWins) &&
    o.legWins.length === o.players &&
    Array.from(o.legWins).every(isNum) &&
    isNumOrNull(o.winner)
  );
}
