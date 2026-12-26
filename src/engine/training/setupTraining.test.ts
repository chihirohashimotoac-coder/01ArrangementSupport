import { describe, expect, it } from 'vitest';
import { TRIPLE_DARTS, parseRoute, requireDart } from '../../domain/dart';
import { DARTS_PER_VISIT, isBogey, isCheckoutable } from '../../domain/checkoutRules';
import { canReachTenpai, isSingleMissTenpaiSafe, rankSetupRoutes } from '../setup/enumerate';
import { THIRD_DART_ADJUST_CASES, THIRD_DART_TRAP } from '../../data/setupReferenceCases';
import {
  DEFAULT_TRAINING_SETTINGS,
  buildPools,
  buildSetupAdjustmentQuestion,
  buildSetupFirstDartQuestion,
  buildSetupFullQuestion,
} from './questions';
import {
  adjustmentOutcomes,
  aimClassOf,
  isDecisionRequiredAdjustment,
  safeAimNumbersOf,
  leaveVerdictOf,
  recommendedAdjustment,
  setupAdjustmentCandidates,
  setupFirstDartCandidates,
  setupFullCandidates,
  type SetupAdjustmentCandidate,
} from './setupQuestions';
import { gradeAnswer } from './grade';
import { buildFeedback, recommendedAnswerOf } from './feedback';
import type { TrainingQuestion } from './model';

const FULL_RANGE = { min: 171, max: 350 };

function findAdjustment(start: number, actualIds: readonly string[]): SetupAdjustmentCandidate {
  const found = setupAdjustmentCandidates(FULL_RANGE).find(
    (candidate) =>
      candidate.startRemaining === start &&
      candidate.contextualThrows.map((item) => item.actualDartId).join(',') === actualIds.join(','),
  );
  if (!found) throw new Error(`SETUP 1 投調整の候補が見つかりません: ${start} / ${actualIds}`);
  return found;
}

function adjustmentQuestion(start: number, actualIds: readonly string[]): TrainingQuestion {
  return buildSetupAdjustmentQuestion(findAdjustment(start, actualIds), 0);
}

function answerOf(dartId: string) {
  return [requireDart(dartId)];
}

describe('SETUP 1 投調整（226 / 必須ケース A）', () => {
  const candidate = findAdjustment(226, ['S20', 'S20']);
  const question = adjustmentQuestion(226, ['S20', 'S20']);

  it('226 から S20 が 2 本で、現在の残りは 186 になる', () => {
    expect(candidate.contextTotal).toBe(40);
    expect(candidate.currentRemaining).toBe(186);
    expect(question.startRemaining).toBe(226);
    expect(question.currentRemaining).toBe(186);
    expect(question.dartsAvailable).toBe(1);
  });

  it('ここまでの 2 投は「実際に入った結果」として保持し、回答には含めない', () => {
    expect(question.contextualThrows.map((item) => item.actualDartId)).toEqual(['S20', 'S20']);
    expect(question.contextualThrows.every((item) => item.intendedDartId !== null)).toBe(true);
  });

  it('20 を続けると、シングル面に入ったとき 166 のノーテンになるので不正解', () => {
    const result = gradeAnswer(question, parseRoute(['S20']));
    expect(result.leave).toBe(166);
    expect(isBogey(166)).toBe(true);
    expect(result.ruleValid).toBe(true);
    expect(result.learningCorrect).toBe(false);
    expect(result.failureCode).toBe('ADJUST_WEDGE_SINGLE_MISS');
    expect(result.failureMessageJa).toContain('166');
  });

  it('T20 に入れば 126 で上がれるが、20 というナンバー選択としては不正解', () => {
    // 答えるのは「どのナンバーを狙うか」なので、トリプルに入った場合だけで正解にしない。
    const result = gradeAnswer(question, parseRoute(['T20']));
    expect(result.leave).toBe(126);
    expect(leaveVerdictOf(126)).toBe('checkoutable');
    expect(result.learningCorrect).toBe(false);
    expect(result.failureCode).toBe('ADJUST_WEDGE_SINGLE_MISS');
  });

  it('S19 へずらすと 167 が残り、正解になる', () => {
    const result = gradeAnswer(question, parseRoute(['S19']));
    expect(result.leave).toBe(167);
    expect(isCheckoutable(167, 3)).toBe(true);
    expect(result.ruleValid).toBe(true);
    expect(result.learningCorrect).toBe(true);
  });

  // 狙いは SETUP の推奨と同じ T19。資料の S19 → 167 は、シングルに落ちたときの残りになる。
  it('推奨解答は 19（T19 → 129、S19 に落ちても 167）', () => {
    // candidate.recommended は出題の分類用（出題列を変えないため、残しの質の順位のまま）。
    expect(candidate.recommended.id).toBe('S19');
    expect(candidate.recommendedLeave).toBe(167);
    expect(question.expectedAnswer).toEqual(['T19']);
  });

  it('feedback が「20 を続けると 166」「19 へずらすと 167」を伝える', () => {
    const answer = parseRoute(['S20']);
    const feedback = buildFeedback(question, answer, gradeAnswer(question, answer));
    expect(feedback.recommendedDartIds).toEqual(['T19']);
    expect(feedback.recommendedLeave).toBe(129);
    expect(feedback.answerOutcomeJa).toContain('166');
    expect(feedback.recommendedOutcomeJa).toContain('トリプルに入った場合: 残り 129');
    expect(feedback.differenceJa).toContain('S19 なら 167');
    expect(feedback.differenceJa).toContain('166');
    expect(feedback.differenceJa).toContain('19');
  });

  it('推奨以外にも成立する回答（S16 → 170）を正解として扱う', () => {
    const result = gradeAnswer(question, parseRoute(['S16']));
    expect(result.leave).toBe(170);
    expect(result.learningCorrect).toBe(true);
    // 二次評価（推奨度）は別軸として残る。
    expect(result.grade).not.toBeNull();
  });

  it('成立する回答が複数あることを feedback が示せる', () => {
    const answer = parseRoute(['S20']);
    const feedback = buildFeedback(question, answer, gradeAnswer(question, answer));
    expect(feedback.alternativeTexts.length).toBeGreaterThan(0);
    // 代替も「ナンバー」で示し、シングル面・トリプル面の両方を書く。
    expect(feedback.alternativeTexts.join(' / ')).toMatch(/S\d+ なら \d+/);
  });
});

describe('SETUP 1 投調整（302〜309）', () => {
  it.each(THIRD_DART_ADJUST_CASES.map((item) => [item.remaining, item.documentedThirdDart, item.documentedLeave] as const))(
    '%i は T20 が 2 本のあと S%i へ振り、%i を残す',
    (start, thirdDart, leave) => {
      const candidate = findAdjustment(start, ['T20', 'T20']);
      expect(candidate.currentRemaining).toBe(start - 120);
      expect(candidate.recommended.id).toBe(`S${thirdDart}`);
      expect(candidate.recommendedLeave).toBe(leave);
      expect(leaveVerdictOf(leave)).toBe('checkoutable');
    },
  );

  it('302 で 3 投目を 20 にすると 162 のノーテンになる', () => {
    const question = adjustmentQuestion(THIRD_DART_TRAP.remaining, ['T20', 'T20']);
    const result = gradeAnswer(question, parseRoute([`S${THIRD_DART_TRAP.badThirdDart}`]));
    expect(result.leave).toBe(THIRD_DART_TRAP.badLeave);
    expect(result.learningCorrect).toBe(false);
    expect(result.failureCode).toBe('ADJUST_WEDGE_SINGLE_MISS');
  });

  it('305 → S18 → 167 / 308 → S18 → 170', () => {
    expect(findAdjustment(305, ['T20', 'T20']).recommendedLeave).toBe(167);
    expect(findAdjustment(305, ['T20', 'T20']).recommended.id).toBe('S18');
    expect(findAdjustment(308, ['T20', 'T20']).recommendedLeave).toBe(170);
    expect(findAdjustment(308, ['T20', 'T20']).recommended.id).toBe('S18');
  });
});

describe('SETUP 1 投調整の候補 invariant', () => {
  it('全候補で推奨解答が「次のラウンドで上がれる残り」を作る', () => {
    const candidates = setupAdjustmentCandidates(FULL_RANGE);
    const violations: string[] = [];
    for (const candidate of candidates) {
      const label = `${candidate.startRemaining}/${candidate.contextualThrows
        .map((item) => item.actualDartId)
        .join(',')}`;
      const leave = candidate.currentRemaining - candidate.recommended.score;
      if (leave !== candidate.recommendedLeave) violations.push(`${label}: leave`);
      if (leaveVerdictOf(leave) !== 'checkoutable') violations.push(`${label}: verdict`);
      if (candidate.currentRemaining !== candidate.startRemaining - candidate.contextTotal) {
        violations.push(`${label}: arithmetic`);
      }
      const question = buildSetupAdjustmentQuestion(candidate, 0);
      // candidate.recommended は出題の分類用。採点は、画面に出す模範解答で確かめる。
      const graded = gradeAnswer(question, recommendedAnswerOf(question));
      if (!graded.ruleValid || !graded.learningCorrect) violations.push(`${label}: grader`);
    }
    expect(candidates.length).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it('9 つの教育カテゴリすべてに候補がある', () => {
    const categories = new Set(
      setupAdjustmentCandidates(FULL_RANGE).map((candidate) => candidate.primaryCategory),
    );
    for (const category of [
      'setup-bogey-avoid',
      'setup-adjust-18-19-20',
      'setup-digits-0147',
      'setup-302-309',
      'setup-ton-trap',
      'setup-landing-95-105',
      'setup-sbull',
      'setup-same-number-worse',
      'setup-basics',
    ] as const) {
      expect(categories).toContain(category);
    }
  });

  it('とりあえず TON を取ると 269 は 169 のノーテンになる', () => {
    const candidate = findAdjustment(269, ['T20', 'S20']);
    expect(candidate.primaryCategory).toBe('setup-ton-trap');
    expect(candidate.currentRemaining).toBe(189);
    const question = buildSetupAdjustmentQuestion(candidate, 0);
    // 3 投目に S20 を入れると、このラウンドでちょうど 100 点になる。
    const result = gradeAnswer(question, parseRoute(['S20']));
    expect(result.leave).toBe(169);
    expect(result.learningCorrect).toBe(false);
  });

  it('S-BULL を調整に使ったあとの問題を出せる', () => {
    const sbull = setupAdjustmentCandidates(FULL_RANGE).filter((candidate) =>
      candidate.contextualThrows.some((item) => item.actualDartId === 'SB'),
    );
    expect(sbull.length).toBeGreaterThan(0);
    // より具体的なカテゴリ（302〜309 / TON トラップ）が優先されるものを除き、S-BULL 教材になる。
    expect(
      sbull.every((candidate) =>
        ['setup-sbull', 'setup-302-309', 'setup-ton-trap'].includes(candidate.primaryCategory),
      ),
    ).toBe(true);
    expect(sbull.some((candidate) => candidate.primaryCategory === 'setup-sbull')).toBe(true);
  });
});

/**
 * ラスト 1 投の「現在残りから逆算する」判断。
 *
 * 302 だから S18、という開始残り依存の暗記にしないため、
 * ここでは現在残りを主語にして固定する。
 */
describe('ラスト 1 投の 3 投目調整（現在残りからの逆算）', () => {
  /** その現在残りを作る出題候補（context は問わない）。 */
  function questionAt(current: number): TrainingQuestion {
    const candidate = setupAdjustmentCandidates(FULL_RANGE).find(
      (item) => item.currentRemaining === current,
    );
    if (!candidate) throw new Error(`現在残り ${current} の 1 投調整候補がありません`);
    return buildSetupAdjustmentQuestion(candidate, 0);
  }

  const SHIFT_CASES = [
    { current: 182, keepLeave: 162, shift: 'S18', shiftLeave: 164 },
    { current: 183, keepLeave: 163, shift: 'S19', shiftLeave: 164 },
    { current: 185, keepLeave: 165, shift: 'S18', shiftLeave: 167 },
    { current: 186, keepLeave: 166, shift: 'S19', shiftLeave: 167 },
    { current: 188, keepLeave: 168, shift: 'S18', shiftLeave: 170 },
    { current: 189, keepLeave: 169, shift: 'S19', shiftLeave: 170 },
  ] as const;

  it.each(SHIFT_CASES.map((c) => [c.current, c.keepLeave, c.shift, c.shiftLeave] as const))(
    '%i は 20 を続けると %i のノーテン、%s へずらすと %i',
    (current, keepLeave, shift, shiftLeave) => {
      const question = questionAt(current);

      const kept = gradeAnswer(question, parseRoute(['S20']));
      expect(kept.leave).toBe(keepLeave);
      expect(isBogey(keepLeave)).toBe(true);
      expect(kept.ruleValid).toBe(true);
      expect(kept.learningCorrect).toBe(false);
      // 20 はトリプルに入れば上がれるが、シングル面に入るとノーテン。
      expect(kept.failureCode).toBe('ADJUST_WEDGE_SINGLE_MISS');

      const shifted = gradeAnswer(question, parseRoute([shift]));
      expect(shifted.leave).toBe(shiftLeave);
      expect(isCheckoutable(shiftLeave, 3)).toBe(true);
      expect(shifted.ruleValid).toBe(true);
      expect(shifted.learningCorrect).toBe(true);

      // 推奨解答そのものが「ずらす側」であること。狙いは同じナンバーのトリプル。
      expect(recommendedAdjustment(current)?.id).toBe(shift);
      expect(question.expectedAnswer).toEqual([shift.replace('S', 'T')]);
    },
  );

  it.each([
    [184, 164],
    [187, 167],
  ])('%i は 20 のままで %i を作れるので、18 / 19 へずらさせない', (current, leave) => {
    const question = questionAt(current);
    const kept = gradeAnswer(question, parseRoute(['S20']));
    expect(kept.leave).toBe(leave);
    expect(kept.learningCorrect).toBe(true);
    expect(recommendedAdjustment(current)?.id).toBe('S20');
    expect(question.expectedAnswer).toEqual(['T20']);
  });

  it('302〜309 と現在残りの対応が一致する', () => {
    const expected = [
      [302, 182, 'S18'],
      [303, 183, 'S19'],
      [304, 184, 'S20'],
      [305, 185, 'S18'],
      [306, 186, 'S19'],
      [307, 187, 'S20'],
      [308, 188, 'S18'],
      [309, 189, 'S19'],
    ] as const;
    const violations: string[] = [];
    for (const [start, current, target] of expected) {
      const candidate = findAdjustment(start, ['T20', 'T20']);
      if (candidate.currentRemaining !== current) violations.push(`${start}: current`);
      if (candidate.recommended.id !== target) violations.push(`${start}: target`);
      if (recommendedAdjustment(current)?.id !== target) violations.push(`${start}: by-current`);
    }
    expect(violations).toEqual([]);
  });

  it('同じ判断を複数の context で反復できる', () => {
    // 「302 だから S18」ではなく「182 だから S18」を学べること。
    for (const { current, shift } of SHIFT_CASES) {
      const contexts = setupAdjustmentCandidates(FULL_RANGE).filter(
        (item) => item.currentRemaining === current,
      );
      expect(contexts.length).toBeGreaterThan(1);
      expect(new Set(contexts.map((item) => item.startRemaining)).size).toBeGreaterThan(1);
      expect(contexts.every((item) => item.recommended.id === shift)).toBe(true);
      // 現在残りを学習単位にするタグが、context をまたいで共通であること。
      const concept = `setup-last-dart|current=${current}|target=${shift}`;
      expect(contexts.every((item) => item.learningTags.includes(concept))).toBe(true);
    }
  });

  it('20 からずらす技術としてタグが付く', () => {
    for (const { current, shift } of SHIFT_CASES) {
      const candidate = setupAdjustmentCandidates(FULL_RANGE).find(
        (item) => item.currentRemaining === current,
      )!;
      expect(candidate.learningTags).toContain('last-dart-adjustment');
      expect(candidate.learningTags).toContain('avoid-bogey-on-last-dart');
      expect(candidate.learningTags).toContain(
        shift === 'S18' ? 'shift-20-to-18' : 'shift-20-to-19',
      );
    }
    // 184 / 187 は「ずらす」教材ではないのでタグを付けない。
    for (const current of [184, 187]) {
      const candidate = setupAdjustmentCandidates(FULL_RANGE).find(
        (item) => item.currentRemaining === current,
      )!;
      expect(candidate.learningTags).not.toContain('avoid-bogey-on-last-dart');
      expect(candidate.learningTags).not.toContain('shift-20-to-18');
      expect(candidate.learningTags).not.toContain('shift-20-to-19');
    }
  });

  it.each(SHIFT_CASES.map((c) => [c.current, c.keepLeave, c.shift, c.shiftLeave] as const))(
    '%i で S20 を選ぶと「%i が残るため %s へずらす」と示す',
    (current, keepLeave, shift, shiftLeave) => {
      const question = questionAt(current);
      const answer = parseRoute(['S20']);
      const feedback = buildFeedback(question, answer, gradeAnswer(question, answer));

      expect(feedback.answerOutcomeJa).toContain(String(keepLeave));
      expect(feedback.recommendedDartIds).toEqual([shift.replace('S', 'T')]);
      expect(feedback.recommendedOutcomeJa).toContain('トリプルに入った場合');
      expect(feedback.differenceJa).toContain('20 は');
      expect(feedback.differenceJa).toContain(String(keepLeave));
      expect(feedback.differenceJa).toContain(shift.replace('S', ''));
      expect(feedback.differenceJa).toContain(String(shiftLeave));
    },
  );

  it('推奨以外でも、上がれる残りを作れば正解になる', () => {
    // 182 は S15 → 167 でも次のラウンドで上がれる。
    const question = questionAt(182);
    const result = gradeAnswer(question, parseRoute(['S15']));
    expect(result.leave).toBe(167);
    expect(result.learningCorrect).toBe(true);

    // ただし推奨として提示するのはシングルのずらしを優先する。
    const answer = parseRoute(['S20']);
    const feedback = buildFeedback(question, answer, gradeAnswer(question, answer));
    expect(feedback.alternativeTexts[0]).toBe('12 → S12 なら 170 / T12 なら 146');
  });
});

describe('SETUP 3 投フル', () => {
  const full = setupFullCandidates(FULL_RANGE);

  it('候補が存在し、推奨解答が良い残りを作る', () => {
    expect(full.length).toBeGreaterThan(0);
    const violations = full
      .filter((candidate) => leaveVerdictOf(candidate.recommendedLeave) !== 'checkoutable')
      .map((candidate) => candidate.startRemaining);
    expect(violations).toEqual([]);
  });

  it('合法に 3 投できても、ノーテンなら learningCorrect にならない', () => {
    const candidate = full.find((item) => item.startRemaining === 302);
    expect(candidate).toBeDefined();
    const question = buildSetupFullQuestion(candidate!, 0);
    const result = gradeAnswer(question, parseRoute(['T20', 'T20', 'S20']));
    expect(result.ruleValid).toBe(true);
    expect(result.learningCorrect).toBe(false);
    expect(result.leave).toBe(162);
  });

  it('170 超えを残しても learningCorrect にならない', () => {
    const candidate = full.find((item) => item.startRemaining === 350);
    expect(candidate).toBeDefined();
    const question = buildSetupFullQuestion(candidate!, 0);
    const result = gradeAnswer(question, parseRoute(['S1', 'S1', 'S1']));
    expect(result.ruleValid).toBe(true);
    expect(result.learningCorrect).toBe(false);
    expect(result.failureCode).toBe('LEAVE_ABOVE_CHECKOUT_RANGE');
    expect(result.leave).toBe(347);
  });

  it('全 173 候補へ S20 を 3 本入れても、正解になるのは一部だけ', () => {
    const s20 = requireDart('S20');
    let learningCorrect = 0;
    for (const candidate of full) {
      const question = buildSetupFullQuestion(candidate, 0);
      const result = gradeAnswer(question, [s20, s20, s20]);
      if (result.learningCorrect) learningCorrect += 1;
    }
    // v1 は「合法に 3 投できた」だけで全件正解になっていた。
    expect(learningCorrect).toBeLessThan(full.length);
    expect(learningCorrect).toBeGreaterThan(0);
  });
});

describe('1 投の結果一覧', () => {
  it('186 からの選択肢に、ノーテンと上がれる残りの両方がある', () => {
    const outcomes = adjustmentOutcomes(186);
    expect(outcomes.some((item) => item.verdict === 'bogey')).toBe(true);
    expect(outcomes.some((item) => item.verdict === 'checkoutable')).toBe(true);
    expect(outcomes.find((item) => item.dart.id === 'S20')?.leave).toBe(166);
    expect(outcomes.find((item) => item.dart.id === 'S19')?.leave).toBe(167);
  });

  it('推奨解答は残りが上がれるものだけを返す', () => {
    const dart = recommendedAdjustment(186);
    expect(dart?.id).toBe('S19');
    expect(leaveVerdictOf(186 - (dart?.score ?? 0))).toBe('checkoutable');
  });
});

/**
 * v1.3.4: SETUP / FIRST DART（1 投目だけを選ぶ）。
 *
 * 3 投フル形式は「とりあえず T20 → T20 → T20」でも正解になる問題が多く、
 * 「なぜ最初から 19 へ振るのか」を学べなかった。
 * 1 投目だけを問い、シングル落ち耐性で採点する形式へ置き換えた。
 */
describe('SETUP / FIRST DART', () => {
  const candidates = setupFirstDartCandidates(FULL_RANGE);

  function firstDartQuestion(start: number): TrainingQuestion {
    const candidate = candidates.find((item) => item.startRemaining === start);
    if (!candidate) throw new Error(`1 投目問題の候補が見つかりません: ${start}`);
    return buildSetupFirstDartQuestion(candidate, 0);
  }

  it('候補はすべて「安全な的と危険な的の両方がある」残りになる', () => {
    expect(candidates.length).toBeGreaterThan(0);
    const violations: string[] = [];
    for (const candidate of candidates) {
      if (candidate.safeOptions.length === 0) violations.push(`${candidate.startRemaining}: 安全な的が無い`);
      if (candidate.unsafeOptions.length === 0) {
        violations.push(`${candidate.startRemaining}: 危険な的が無い（考えなくても正解できる）`);
      }
      if (candidate.recommended.singleMissSafe !== true) {
        violations.push(`${candidate.startRemaining}: おすすめが安全でない`);
      }
      // 候補は得点用トリプルだけ。
      if (candidate.options.some((option) => option.dart.kind !== 'triple')) {
        violations.push(`${candidate.startRemaining}: トリプル以外が候補に入っている`);
      }
    }
    expect(violations).toEqual([]);
  });

  it.each([
    { start: 299, expected: 'T19' },
    { start: 302, expected: 'T18' },
    { start: 303, expected: 'T19' },
    { start: 305, expected: 'T18' },
    { start: 306, expected: 'T19' },
    { start: 308, expected: 'T18' },
    { start: 309, expected: 'T19' },
  ])('$start は $expected を推奨する', ({ start, expected }) => {
    const candidate = candidates.find((item) => item.startRemaining === start);
    expect(candidate, `${start} が候補に無い`).toBeDefined();
    expect(candidate!.recommended.dart.id).toBe(expected);
  });

  it.each([300, 301, 304, 307])('%i は T20 のままを推奨する', (start) => {
    const candidate = candidates.find((item) => item.startRemaining === start);
    expect(candidate, `${start} が候補に無い`).toBeDefined();
    expect(candidate!.recommended.dart.id).toBe('T20');
  });

  it('299 で T20 と答えると、シングル落ちで失敗する理由を feedback できる', () => {
    const question = firstDartQuestion(299);
    expect(question.dartsAvailable).toBe(1);
    expect(question.visitDartsAvailable).toBe(3);
    expect(question.promptJa).toContain('1 投目');

    const answer = parseRoute(['T20']);
    const result = gradeAnswer(question, answer);
    // ルール上は合法だが、学習目的では不正解。
    expect(result.ruleValid).toBe(true);
    expect(result.learningCorrect).toBe(false);
    expect(result.failureCode).toBe('FIRST_DART_SINGLE_MISS_DEAD_END');

    const feedback = buildFeedback(question, answer, result);
    // S20 へ落ちた場合の残りと、テンパイ不能であることを伝える。
    expect(feedback.answerOutcomeJa).toContain('S20');
    expect(feedback.answerOutcomeJa).toContain('279');
    expect(feedback.answerOutcomeJa).toContain('テンパイを作れません');
    // おすすめ側は「シングルへ落ちても道が残る」ことを伝える。
    expect(feedback.recommendedDartIds).toEqual(['T19']);
    expect(feedback.recommendedOutcomeJa).toContain('S19');
    expect(feedback.recommendedOutcomeJa).toContain('280');
    expect(feedback.differenceJa).toContain('19');
  });

  it('299 で T19 と答えれば正解になる', () => {
    const question = firstDartQuestion(299);
    const result = gradeAnswer(question, parseRoute(['T19']));
    expect(result.ruleValid).toBe(true);
    expect(result.learningCorrect).toBe(true);
    expect(result.grade).toBe('S');
  });

  it('唯一の正解を固定せず、安全な代替も正解にする（推奨度で差を付ける）', () => {
    const question = firstDartQuestion(299);
    const result = gradeAnswer(question, parseRoute(['T18']));
    expect(result.learningCorrect).toBe(true);
    const feedback = buildFeedback(question, answerOf('T18'), result);
    expect(feedback.alternativeTexts.length).toBeGreaterThan(0);
  });

  it('候補一覧の件数に関係なく、規則どおり安全なトリプルは正解になる（Codex P2 回帰）', () => {
    // 299 / T9 は 272 で狙いどおり、S9 へ落ちても 290 でテンパイを作れる。
    // 以前は「ランキング上位 60 件の 1 投目」だけを候補にしていたため、
    // 規則を満たしているのに「得点ターゲットではない」と採点していた。
    const question = firstDartQuestion(299);
    const t9 = requireDart('T9');
    expect(canReachTenpai(299 - t9.score, DARTS_PER_VISIT - 1)).toBe(true);
    expect(isSingleMissTenpaiSafe(299, t9, DARTS_PER_VISIT)).toBe(true);

    const result = gradeAnswer(question, [t9]);
    expect(result.learningCorrect).toBe(true);
    // ただし取得点が低いので、推奨度では差が付く。
    expect(result.grade).not.toBe('S');
  });

  it('盤面のすべてのトリプルについて、採点と安全性判定が一致する', () => {
    const violations: string[] = [];
    for (const candidate of candidates) {
      const question = buildSetupFirstDartQuestion(candidate, 0);
      for (const dart of TRIPLE_DARTS) {
        const ideal = candidate.startRemaining - dart.score;
        if (ideal < 2) continue;
        const viable = canReachTenpai(ideal, DARTS_PER_VISIT - 1);
        const safe = isSingleMissTenpaiSafe(candidate.startRemaining, dart, DARTS_PER_VISIT);
        const result = gradeAnswer(question, [dart]);
        const expected = viable && safe;
        if (result.learningCorrect !== expected) {
          violations.push(`${candidate.startRemaining}/${dart.id}: ${result.learningCorrect} != ${expected}`);
        }
      }
    }
    expect(violations.slice(0, 10)).toEqual([]);
  });

  it('判定の推奨度と、回答ルートカードの推奨度が食い違わない（Codex P2 回帰）', () => {
    const question = firstDartQuestion(299);
    for (const dartId of ['T19', 'T18', 'T20', 'T9']) {
      const result = gradeAnswer(question, [requireDart(dartId)]);
      expect(result.setupEvaluation?.grade, dartId).toBe(result.grade);
    }
    // おすすめ側も第一ターゲットの推奨度で表示する。
    const best = gradeAnswer(question, [requireDart('T20')]).bestSetup;
    expect(best?.grade).toBe('S');
  });

  it('広いシングルを狙うのは「安全だから正解」にしない', () => {
    const question = firstDartQuestion(299);
    const result = gradeAnswer(question, parseRoute(['S18']));
    expect(result.ruleValid).toBe(true);
    expect(result.learningCorrect).toBe(false);
    expect(result.failureCode).toBe('FIRST_DART_NOT_SCORING_TARGET');
  });

  it('1 投で 170 以下にならなくても不正解にしない', () => {
    // 299 - 57 = 242。3 投フルの採点（回答後 leave が checkoutable）を流用しない。
    const question = firstDartQuestion(299);
    const result = gradeAnswer(question, parseRoute(['T19']));
    expect(result.leave).toBe(242);
    expect(isCheckoutable(242, 3)).toBe(false);
    expect(result.learningCorrect).toBe(true);
  });

  it('主目標がそのまま安全かどうかで難易度を分ける', () => {
    const hard = candidates.filter((item) => item.difficulty === 'hard');
    const medium = candidates.filter((item) => item.difficulty === 'medium');
    expect(hard.length).toBeGreaterThan(0);
    expect(medium.length).toBeGreaterThan(0);
    expect(hard.map((item) => item.startRemaining)).toEqual(
      expect.arrayContaining([299, 302, 303, 305, 306, 308, 309]),
    );
  });
});

/**
 * v1.3.4: 1 投調整は「本当に調整判断が要る」問題だけを出す。
 */
describe('ラスト 1 投の decisionRequired', () => {
  it.each([179, 182, 183, 185, 186, 188, 189])(
    '現在 %i（ここまで T20）は調整判断が要る',
    (current) => {
      expect(isDecisionRequiredAdjustment(current, 'T20')).toBe(true);
    },
  );

  it.each([184, 187])('現在 %i は 20 を続けても上がれるので出題しない', (current) => {
    expect(isDecisionRequiredAdjustment(current, 'T20')).toBe(false);
  });

  it('現在 176 は、18 を続けても 20 へ戻しても上がれるので出題しない', () => {
    // T18 → 122 / S18 → 158 / T20 → 116 / S20 → 156。どれも次ラウンドで上がれる。
    expect(isDecisionRequiredAdjustment(176, 'T18')).toBe(false);
    expect(isDecisionRequiredAdjustment(176, 'T20')).toBe(false);
  });

  it('出題 pool は decisionRequired だけになる', () => {
    const pools = buildPools({ ...DEFAULT_TRAINING_SETTINGS, mode: 'setup' });
    expect(pools.setupAdjustment.length).toBeGreaterThan(0);
    expect(pools.setupAdjustment.every((candidate) => candidate.decisionRequired)).toBe(true);
    // 新規出題では 3 投フルを使わない。
    expect(pools.setupFull).toEqual([]);
    expect(pools.setupFirstDart.length).toBeGreaterThan(0);
  });

  it('176 の問題は出題 pool に入らない', () => {
    const pools = buildPools({ ...DEFAULT_TRAINING_SETTINGS, mode: 'setup' });
    expect(
      pools.setupAdjustment.some((candidate) => candidate.currentRemaining === 176),
    ).toBe(false);
  });

  it.each([182, 183, 185, 186, 188, 189])('現在 %i の問題は出題 pool に入る', (current) => {
    const pools = buildPools({ ...DEFAULT_TRAINING_SETTINGS, mode: 'setup' });
    expect(
      pools.setupAdjustment.some((candidate) => candidate.currentRemaining === current),
    ).toBe(true);
  });

  it('推奨解答そのものは変えていない（182 → S18 / 183 → S19 …）', () => {
    const expected: Readonly<Record<number, string>> = {
      182: 'S18',
      183: 'S19',
      184: 'S20',
      185: 'S18',
      186: 'S19',
      187: 'S20',
      188: 'S18',
      189: 'S19',
    };
    for (const [current, dartId] of Object.entries(expected)) {
      expect(recommendedAdjustment(Number(current))?.id, current).toBe(dartId);
    }
  });
});

/**
 * v1.3.5: 1 投調整は「狙うナンバーを変えると結果が変わる」問題だけを出し、
 * 採点もナンバー単位（シングル面・トリプル面の両方）で行う。
 */
describe('v1.3.5 ナンバーで答える 1 投調整', () => {
  it('現在 192 は、どのナンバーを狙っても同じなので出題しない', () => {
    // 312 開始・T20 → T20 の場面。T20 なら 132 で普通にテンパイ、
    // S20 に落ちれば 172。ほかのどのナンバーでもシングル面は 170 を超えるので、
    // 「20 以外を選ぶ理由」が無い。
    expect(aimClassOf(192, 20)).toBe('partial');
    expect(safeAimNumbersOf(192)).toEqual([]);
    expect(isDecisionRequiredAdjustment(192, 'T20')).toBe(false);
  });

  it('現在 194 も、どのシングル面でも上がれないので出題しない', () => {
    // 215 開始・S20 → S1 の場面。T20 の 134 が唯一の道で、判断の余地が無い。
    expect(safeAimNumbersOf(194)).toEqual([]);
    expect(isDecisionRequiredAdjustment(194, 'S1')).toBe(false);
  });

  it('出題されるのは 179 / 182 / 183 / 185 / 186 / 188 / 189 の 7 つだけ', () => {
    const pools = buildPools({ ...DEFAULT_TRAINING_SETTINGS, mode: 'setup' });
    const currents = [
      ...new Set(pools.setupAdjustment.map((candidate) => candidate.currentRemaining)),
    ].sort((a, b) => a - b);
    // Bogey Number（159 / 162 / 163 / 165 / 166 / 168 / 169）+ 20。
    // 固定表ではなく、シングル面に落ちたときの残りから計算して決まる。
    expect(currents).toEqual([179, 182, 183, 185, 186, 188, 189]);
  });

  it('出題されるすべての問題に、シングル面でも上がれるナンバーがある', () => {
    const pools = buildPools({ ...DEFAULT_TRAINING_SETTINGS, mode: 'setup' });
    const violations: string[] = [];
    for (const candidate of pools.setupAdjustment) {
      const safe = safeAimNumbersOf(candidate.currentRemaining);
      if (safe.length === 0) violations.push(`${candidate.currentRemaining}: safe なし`);
      if (candidate.recommended.baseNumber === null) {
        violations.push(`${candidate.currentRemaining}: 推奨が BULL`);
        continue;
      }
      if (!safe.includes(candidate.recommended.baseNumber)) {
        violations.push(`${candidate.currentRemaining}: 推奨 ${candidate.recommended.id} が safe でない`);
      }
      const question = buildSetupAdjustmentQuestion(candidate, 0);
      for (const aimNumber of safe) {
        const graded = gradeAnswer(question, [requireDart(`S${aimNumber}`)]);
        if (!graded.learningCorrect) violations.push(`${candidate.currentRemaining}: ${aimNumber} が不正解`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('182 では、T20 に入れば上がれても 20 という選択は不正解', () => {
    const question = adjustmentQuestion(302, ['T20', 'T20']);
    expect(question.currentRemaining).toBe(182);
    expect(question.promptJa).toContain('どのナンバー');
    expect(question.promptJa).toContain('シングルに外れる場合');

    const twenty = gradeAnswer(question, [requireDart('T20')]);
    expect(twenty.learningCorrect).toBe(false);
    expect(twenty.failureCode).toBe('ADJUST_WEDGE_SINGLE_MISS');
    expect(twenty.failureMessageJa).toContain('162');

    const eighteen = gradeAnswer(question, [requireDart('S18')]);
    expect(eighteen.learningCorrect).toBe(true);
    const eighteenTriple = gradeAnswer(question, [requireDart('T18')]);
    expect(eighteenTriple.learningCorrect).toBe(true);
  });

  it('判定と推奨度が食い違わない（不正解なら推奨度も C）', () => {
    const question = adjustmentQuestion(302, ['T20', 'T20']);
    const wrong = gradeAnswer(question, [requireDart('S20')]);
    expect(wrong.learningCorrect).toBe(false);
    expect(wrong.grade).toBe('C');
    expect(wrong.setupEvaluation?.grade).toBeDefined();
  });

  it('安全なナンバーが存在しない残りでは、トリプルに入った場合で採点する（2026-12-25 承認 A-37）', () => {
    // 191 以上は、どのシングル面でも 170 を超える。存在しない安全さは要求しない。
    const question = {
      ...adjustmentQuestion(302, ['T20', 'T20']),
      currentRemaining: 192,
      startRemaining: 312,
    };
    expect(safeAimNumbersOf(192)).toEqual([]);
    const triple = gradeAnswer(question, [requireDart('T20')]);
    expect(triple.leave).toBe(132);
    expect(triple.learningCorrect).toBe(true);

    // 画面は番号 20 を S20 として渡す。答えは「ナンバー」なので、T20 と同じ判定になる。
    const single = gradeAnswer(question, [requireDart('S20')]);
    expect(single.leave).toBe(132);
    expect(single.learningCorrect).toBe(true);

    // S1 → 191 / T1 → 189。どちらに入っても 170 を超える。
    const dead = gradeAnswer(question, [requireDart('S1')]);
    expect(dead.learningCorrect).toBe(false);
    expect(dead.failureCode).toBe('ADJUST_WEDGE_DEAD');
  });
});

/*
 * v1.3.7: 通常 SETUP と TRAINING が同じ戦術概念であること。
 *
 * TRAINING / FIRST DART は「得点用トリプルのうち、シングルへ落ちても
 * 立て直せるもの。その中でいちばん点が高いもの」を正解として教える。
 * 通常 SETUP の第一ターゲットがそれと食い違うと、同じ場面で
 * 別のことを教えることになる。
 */
describe('v1.3.7 通常 SETUP と TRAINING FIRST DART の一致', () => {
  const candidates = setupFirstDartCandidates({ min: 171, max: 350 });

  it('出題が実在する', () => {
    expect(candidates.length).toBeGreaterThan(0);
  });

  it('すべての出題で、通常 SETUP の第一ターゲットが TRAINING の推奨と一致する', () => {
    const mismatches: string[] = [];
    for (const candidate of candidates) {
      const best = rankSetupRoutes(candidate.startRemaining, DARTS_PER_VISIT, {
        maxRoutes: 1,
      })[0];
      if (best === undefined) {
        mismatches.push(`${candidate.startRemaining}: 通常 SETUP に候補が無い`);
        continue;
      }
      if (best.darts[0].id !== candidate.recommended.dart.id) {
        mismatches.push(
          `${candidate.startRemaining}: SETUP=${best.darts[0].id} / TRAINING=${candidate.recommended.dart.id}`,
        );
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('299 は、通常 SETUP も TRAINING も 19 系を狙う', () => {
    const question = candidates.find((item) => item.startRemaining === 299);
    expect(question).toBeDefined();
    expect(question!.recommended.dart.id).toBe('T19');
    expect(rankSetupRoutes(299, DARTS_PER_VISIT, { maxRoutes: 1 })[0].darts[0].id).toBe('T19');
  });

  it('TRAINING の第一ターゲット候補は、これまでどおり得点用トリプルだけ', () => {
    for (const candidate of candidates) {
      for (const option of candidate.options) {
        expect(option.dart.kind).toBe('triple');
      }
    }
  });
});
