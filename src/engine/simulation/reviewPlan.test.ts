/**
 * F4（2026-12-25 監査）: 振り返りで、計画（PLAN / A-32）どおりの投に「判断基準が違う」ことを添える。
 * 分類・推奨度・説明文そのものは変えない。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { applyDart } from '../../domain/checkoutRules';
import { displayDartId, requireDart } from '../../domain/dart';
import { suggestFor } from '../recovery/suggest';
import { recommendedDartIdsOf } from '../recovery/visitPlan';
import { isScoringPlanState } from '../setup/scoringPlan';
import { createGame, type RoundRecord, type ThrowRecord } from './game';
import { buildGameReview, type ReviewOptions, type ThrowReview } from './review';

const GAME = createGame(
  { startScore: 501, first9Ppr: 167, averagePpr: 167, missDirection: 'even', maxMiss: 'medium' },
  1,
);

/** 狙いと着弾の並びから 1 ビジットぶんの振り返りを作る（darts は、そのビジットで使える本数）。 */
function reviewVisit(
  start: number,
  aims: readonly string[],
  hits: readonly string[] = aims,
  darts = 3,
  options: ReviewOptions = {},
): readonly ThrowReview[] {
  let left = start;
  const throws = aims.map((intendedDartId, index): ThrowRecord => {
    const dart = requireDart(hits[index]);
    const leftBefore = left;
    const result = applyDart(leftBefore, dart);
    left = result.remainingAfter;
    return {
      round: 1,
      dartNumber: 3 - darts + index + 1,
      dartIndex: index + 1,
      leftBefore,
      intendedSegmentId: '',
      intendedDartId,
      intendedPoint: { x: 0, y: 0 },
      actualPoint: { x: 0, y: 0 },
      actualDartId: hits[index],
      score: dart.score,
      leftAfter: left,
      bust: result.outcome === 'bust',
      bustReason: result.bustReason,
      checkout: left === 0,
      drawsBefore: 0,
    };
  });
  const { bust, bustReason } = throws[throws.length - 1];
  // BUST したビジットの得点は 0。残りはビジット開始時へ戻る。
  if (bust) left = start;
  const round: RoundRecord = {
    round: 1,
    leftBefore: start,
    throws,
    scored: start - left,
    leftAfter: left,
    bust,
    bustReason,
    checkout: left === 0,
    entry: null,
  };
  return buildGameReview({ ...GAME, rounds: [round] }, options).rounds[0].throws;
}

describe('計画どおりの投に添える説明', () => {
  // 計画の 3 投目が「良い判断」にならないのは 202 の D-BULL だけ（82 の候補一覧に無いので、評価の対象外になる）。
  it('202 の計画 T20 → T20 → D-BULL: 3 投目は評価の対象外でも、計画の続きだと示す', () => {
    const [first, second, third] = reviewVisit(202, ['T20', 'T20', 'BULL']);
    expect(first.planNoteJa).toBeUndefined();
    expect(second.planNoteJa).toBeUndefined();
    expect(third.verdict).toBe('NOT_EVALUATED');
    // 振り返りは、開いたときの設定で計画を求める。当時の計画だったとは言い切らない。
    expect(third.planNoteJa).toContain('いまの設定（得意ダブル・SETUP の主目標）');
    expect(third.planNoteJa).toContain('計画（T20 → T20 → D-BULL）の続き');
    expect(third.planNoteJa).toContain('判断の基準が違います');
  });

  it('前の投が計画から外れていたら添えない（着弾・狙いのどちらでも）', () => {
    // 202 の計画 T20 → T20 → D-BULL で、2 投目が S1 に落ちた。3 投目の評価は下がるが、計画の続きではない。
    const plan = ['T20', 'T20', 'BULL'];
    const missed = reviewVisit(202, plan, ['T20', 'S1', 'BULL'])[2];
    expect(missed.verdict).not.toBe('GOOD_DECISION');
    expect(missed.planNoteJa).toBeUndefined();
    expect(reviewVisit(202, plan)[2].planNoteJa).toBeDefined();
    // T19 を狙って、たまたま計画の T20 に入った。
    expect(reviewVisit(202, ['T19', 'T20', 'BULL'], plan)[2].planNoteJa).toBeUndefined();
    // 3 投目の狙いが計画と違う。
    expect(reviewVisit(202, ['T20', 'T20', 'S17'])[2].planNoteJa).toBeUndefined();
  });

  it('その投の着弾が外れても、狙いが計画どおりなら添える（評価するのは狙いだけ）', () => {
    expect(reviewVisit(202, ['T20', 'T20', 'BULL'], ['T20', 'T20', 'S1'])[2].planNoteJa).toBeDefined();
    // 112 の計画 T20 → S20 → D16 で、S20 を狙った投が T20 に入って BUST した。
    const busted = reviewVisit(112, ['T20', 'S20'], ['T20', 'T20'])[1];
    expect(busted.record.bust).toBe(true);
    expect(busted.planNoteJa).toBeDefined();
  });

  it('計画の無い残り 351 以上から始めたビジットには添えない', () => {
    const second = reviewVisit(380, ['T20', 'S1'])[1];
    expect(second.verdict).toBe('NOT_EVALUATED');
    expect(second.planNoteJa).toBeUndefined();
  });

  it('得意ダブルの設定で計画が変われば、注記もその計画に合わせる（159 の D20）', () => {
    const aims = ['T20', 'S20', 'T13'];
    const [plain, preferred] = [{}, { preferredDoubles: ['D20'] }].map(
      (options) => reviewVisit(159, aims, aims, 3, options)[1],
    );
    expect(plain.verdict).toBe(preferred.verdict);
    expect(plain.planNoteJa).toBeUndefined();
    expect(preferred.planNoteJa).toContain('計画（T20 → S20 → T13）の続き');
  });

  it('計画は、実戦入力と同じ主目標の設定で求める', () => {
    // 主目標 T20 と T19 で計画の 1 投目が変わり、2 投目の評価が下がる開始残り。
    const options = { mainTarget: 'T19' };
    const starts = Array.from({ length: 180 }, (_, i) => 171 + i).filter((start) => {
      const plan = recommendedDartIdsOf(suggestFor(start, 3, options))!;
      if (plan[0] === recommendedDartIdsOf(suggestFor(start, 3))![0]) return false;
      return reviewVisit(start, plan, plan, 3, options).some(
        (item) => item.planNoteJa?.includes(`計画（${plan.map(displayDartId).join(' → ')}）`),
      );
    });
    expect(starts.length).toBeGreaterThan(0);
  }, 30_000);

  it('全 1,047 開始状態・909 継続投: SETUP の基本範囲と 171〜181・299・302・306 の 3 本持ちを除き、分類は更新前と完全に同じで、評価が下がる計画の投すべてに添える', () => {
    const hash = createHash('sha256');
    const counts: Record<string, number> = {};
    const missing: string[] = [];
    let starts = 0;
    let continued = 0;
    for (let start = 2; start <= 350; start += 1) {
      for (const darts of [1, 2, 3]) {
        starts += 1;
        const plan = recommendedDartIdsOf(suggestFor(start, darts));
        if (plan === null) continue;
        reviewVisit(start, plan, plan, darts).forEach((item, index) => {
          const { planNoteJa, ...before } = item;
          const changed = isScoringPlanState(start, darts, 'T20') || (darts === 3 && ([299, 302, 306].includes(start) || (start > 170 && start <= 181)));
          if (!changed) hash.update(`${start}/${darts}/${index}|${JSON.stringify(before)}\n`);
          if (index === 0) return;
          continued += 1;
          const good = item.verdict === 'GOOD_DECISION';
          if (!good) counts[item.verdict] = (counts[item.verdict] ?? 0) + 1;
          if (good !== (planNoteJa === undefined)) missing.push(`${start}/${darts}/${index}`);
        });
      }
    }
    expect([starts, continued]).toEqual([1047, 909]);
    // 更新前は BETTER_OPTION_AVAILABLE 128・NOT_EVALUATED 3。ハッシュは対象外の状態を更新前（ecca2db）で作った値。
    expect(counts).toEqual({ BETTER_OPTION_AVAILABLE: 12, NOT_EVALUATED: 1 });
    expect(hash.digest('hex')).toBe('f5caee8511760dd0972c474c3b732346b919f90e5de14445920cbcc87ca0a9bf');
    expect(missing).toEqual([]);
  }, 30_000);
});
