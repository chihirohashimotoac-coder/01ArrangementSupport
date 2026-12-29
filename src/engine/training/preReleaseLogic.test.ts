/** 一般公開前の修正（採点・復習・出題境界）の回帰テスト。 */
import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { requireDart } from '../../domain/dart';
import { alternativeAdjustments, buildFeedback } from './feedback';
import { gradeAnswer } from './grade';
import { SAMPLER_VERSION, reviewTagsOf, type ReviewTarget, type TrainingQuestion } from './model';
import {
  DEFAULT_TRAINING_SETTINGS,
  buildCheckoutQuestion,
  buildPools,
  buildRecoveryQuestion,
  buildSetupAdjustmentQuestion,
  buildSetupFirstDartQuestion,
  canGenerateQuestions,
  checkoutCandidates,
  normalizeTrainingSettings,
  setupCandidates,
  type TrainingSettings,
} from './questions';
import {
  generateQuestions,
  generateQuestionsWithReport,
  modeQuota,
  plannedSetupCategoryQuota,
  recentTailOf,
  reviewScoreOf,
  type GenerateOptions,
} from './sampling';
import {
  AIM_NUMBERS,
  answerableAdjustment,
  setupAdjustmentCandidates,
  setupFirstDartCandidates,
} from './setupQuestions';

const settingsOf = (overrides: Partial<TrainingSettings>): TrainingSettings => ({
  ...DEFAULT_TRAINING_SETTINGS,
  ...overrides,
});
const generate = (options: GenerateOptions) =>
  generateQuestionsWithReport({ sampler: SAMPLER_VERSION, ...options });

let mistakes: TrainingQuestion[] = [];
beforeAll(() => {
  const pools = buildPools(settingsOf({ mode: 'mixed' }));
  mistakes = [
    ...pools.setupAdjustment.map((candidate) => buildSetupAdjustmentQuestion(candidate, 0)),
    ...pools.setupFirstDart.map((candidate) => buildSetupFirstDartQuestion(candidate, 0)),
  ];
}, 60_000);

/** 1 問の誤答から `reviewTargetsOf` が作る対象と同じ形。 */
const mistakeOf = (question: TrainingQuestion): ReviewTarget => ({
  kind: question.kind,
  problemKey: question.problemKey,
  startRemaining: question.startRemaining,
  primaryCategory: question.primaryCategory,
  learningTags: question.learningTags,
  weight: 100,
});

describe('H-8 1 投目の選択: 安全な代替は推奨度 C にしない', () => {
  // 期待値は engine を使わず、ここで独立に計算する。
  const BOGEYS = [159, 162, 163, 165, 166, 168, 169];
  const SCORES = [
    ...new Set([25, 50, ...AIM_NUMBERS.flatMap((n) => [n, n * 2, n * 3])]),
  ];
  const reaches = (left: number, darts: number): boolean =>
    darts === 0
      ? left >= 2 && left <= 170 && !BOGEYS.includes(left)
      : SCORES.some((score) => reaches(left - score, darts - 1));

  it('297〜310 の全 14 件 × T1〜T20 で、安全なら C 以外、危険なら不正解かつ C', () => {
    const candidates = setupFirstDartCandidates({ min: 171, max: 350 });
    const wrong: string[] = [];
    let safeCount = 0;
    for (const candidate of candidates) {
      const start = candidate.startRemaining;
      const question = buildSetupFirstDartQuestion(candidate, 0);
      for (const n of AIM_NUMBERS) {
        const safe = reaches(start - n * 3, 2) && reaches(start - n, 2);
        const result = gradeAnswer(question, [requireDart(`T${n}`)]);
        if (safe) safeCount += 1;
        if (result.learningCorrect !== safe) wrong.push(`${start} T${n}: 正誤 ${result.learningCorrect}`);
        if ((result.grade === 'C') === safe) wrong.push(`${start} T${n}: 推奨度 ${result.grade}`);
        // 結果のカードにも同じ推奨度を出す。
        if (safe && result.setupEvaluation?.grade !== result.grade) wrong.push(`${start} T${n}: カード ${result.setupEvaluation?.grade}`);
      }
    }
    expect(candidates.map((candidate) => candidate.startRemaining)).toEqual(
      Array.from({ length: 14 }, (_, i) => 297 + i),
    );
    expect(safeCount).toBeGreaterThan(14);
    expect(wrong).toEqual([]);
  });
});

describe('H-9 復習の一致を、全問共通のタグで広げない', () => {
  /** 全問（またはほぼ全問）に付くので、1 問の誤答からは一致に使わないタグ。 */
  const SHARED = [
    'bogey-avoidance', 'above-170', 'third-dart-adjust', 'last-dart-adjustment', 'avoid-bogey-on-last-dart',
    'decision-required', 'first-dart-safety', 'single-miss-tenpai-safe', 'avoid-single-miss-dead-end',
    'digits-0147', 'same-number-worse',
  ];
  const related = (mistake: TrainingQuestion, question: TrainingQuestion): boolean =>
    question.problemKey === mistake.problemKey ||
    question.primaryCategory === mistake.primaryCategory ||
    question.startRemaining === mistake.startRemaining ||
    mistake.learningTags.some((tag) => !SHARED.includes(tag) && question.learningTags.includes(tag));

  it('SETUP の 1 問の誤答では、復習として数えるのは関連する問題だけ（全 72 問）', () => {
    const spread: string[] = [];
    for (const [index, mistake] of mistakes.entries()) {
      const { questions, report } = generate({
        settings: settingsOf({ mode: 'setup', questionCount: 30 }),
        seed: index + 1,
        reviewTargets: [mistakeOf(mistake)],
      });
      const relatedCount = questions.filter((question) => related(mistake, question)).length;
      if (report.reviewPlaced > relatedCount) spread.push(`${mistake.problemKey}: 復習 ${report.reviewPlaced} / 関連 ${relatedCount}`);
      if (report.reviewPlaced === 0) spread.push(`${mistake.problemKey}: 復習が出ない`);
    }
    expect(mistakes).toHaveLength(72);
    expect(spread).toEqual([]);
  });

  it('SETUP の 1 問の誤答に一致する候補は、独立に数えた関連問題と同じで、全候補へは広がらない', () => {
    const problems: string[] = [];
    for (const mistake of mistakes) {
      const target = { ...mistakeOf(mistake), learningTags: reviewTagsOf(mistakeOf(mistake)) };
      const matched = mistakes.filter(
        (question) => reviewScoreOf({ ...question, category: question.primaryCategory, tags: question.learningTags }, [target]) > 0,
      );
      const expected = mistakes.filter((question) => related(mistake, question));
      if (matched.map((q) => q.problemKey).join() !== expected.map((q) => q.problemKey).join()) problems.push(`${mistake.problemKey}: ${matched.length} / ${expected.length}`);
      if (matched.length > mistakes.length * 0.8) problems.push(`${mistake.problemKey}: ${matched.length} 件に広がる`);
    }
    expect(problems).toEqual([]);
  });

  it('苦手な技術タグ（digits-0147）として集計した対象は、復習に使える', () => {
    const target: ReviewTarget = {
      kind: null, problemKey: null, startRemaining: null, primaryCategory: null,
      learningTags: ['digits-0147'], weight: 30,
    };
    const { report } = generate({
      settings: settingsOf({ mode: 'setup', questionCount: 10 }), seed: 1, reviewTargets: [target],
    });
    expect(report.reviewPlaced).toBe(3);
  });
});

describe('M-7 / M-8 1 投調整のフィードバック', () => {
  const questionAt = (current: number) => {
    const found = setupAdjustmentCandidates({ min: 171, max: 350 }).find((candidate) => candidate.currentRemaining === current)!;
    return buildSetupAdjustmentQuestion(found, 0);
  };

  it('「あなたの回答」も「おすすめ」と同じ番号で書く', () => {
    const question = questionAt(182);
    const answer = [requireDart('S18')];
    const feedback = buildFeedback(question, answer, gradeAnswer(question, answer));
    expect(feedback.recommendedText).toBe('18');
    expect(feedback.answerText).toBe('18');
  });

  it.each([
    [179, 19, [18, 15, 12]],
    [192, 18, [20, 19, 17]],
  ])('残り %i（おすすめ %i）の別解は、得点の高い番号から出す', (current, recommended, expected) => {
    const question = questionAt(current);
    const dart = answerableAdjustment(question)!;
    expect(dart.baseNumber).toBe(recommended);
    expect(alternativeAdjustments(question, dart.id).map((text) => Number(text.split(' ')[0]))).toEqual(expected);
  });
});

describe('M-9 末尾の HARD を復習枠の予測に頼らない', () => {
  const category = (kind: 'checkout' | 'recovery', problemKey: string, startRemaining: number, primaryCategory: ReviewTarget['primaryCategory']): ReviewTarget => ({
    kind, problemKey, startRemaining, primaryCategory, learningTags: [], weight: 100,
  });

  it.each([
    [4732, [['checkout', 99], ['recovery', 74, 'T14', 'S14', 60]]],
    [5069, [['checkout', 48], ['checkout', 145], ['recovery', 121, 'T20', 'S20', 101]]],
  ] as const)('MIXED 10 問 seed %i は、復習を入れても SETUP のカテゴリ配分を保つ', (seed, specs) => {
    const settings = settingsOf({ mode: 'mixed', questionCount: 10 });
    const pools = buildPools(settings);
    const targets = specs.map((spec) => {
      const question =
        spec[0] === 'checkout'
          ? buildCheckoutQuestion(pools.checkout.find((item) => item.left === spec[1])!, 0)
          : pools.recovery
              .map((item) => buildRecoveryQuestion(item, 0))
              .find((item) => item.problemKey === `recovery|v2|start=${spec[1]}|intended=${spec[2]}|actual=${spec[3]}|current=${spec[4]}|darts=2`)!;
      return category(spec[0], question.problemKey, question.startRemaining, question.primaryCategory);
    });
    const { questions } = generate({ settings, seed, reviewTargets: targets });
    const count: Record<string, number> = {};
    for (const question of questions) if (question.kind === 'setup') count[question.primaryCategory] = (count[question.primaryCategory] ?? 0) + 1;
    const capacity: Record<string, number> = {};
    for (const item of pools.setupAdjustment) capacity[item.primaryCategory] = (capacity[item.primaryCategory] ?? 0) + 1;
    const planned = plannedSetupCategoryQuota({
      count: modeQuota(10).setup,
      availableAdjustmentCategories: [...new Set(pools.setupAdjustment.map((item) => item.primaryCategory))],
      firstDartCandidateCount: pools.setupFirstDart.length,
      adjustmentCapacity: capacity,
    });
    expect(count).toEqual(Object.fromEntries(Object.entries(planned).filter(([, value]) => value > 0)));
  });
});

describe('M-10 出題範囲の正規化', () => {
  it('小数の範囲でも候補が 0 件にならず、範囲内の整数だけを使う', () => {
    expect(checkoutCandidates({ min: 40.5, max: 60.5 })).toEqual(checkoutCandidates({ min: 41, max: 60 }));
    expect(setupCandidates({ min: 200.5, max: 260.5 })).toEqual(setupCandidates({ min: 201, max: 260 }));
    expect(setupAdjustmentCandidates({ min: 200.5, max: 260.5 })).toEqual(setupAdjustmentCandidates({ min: 201, max: 260 }));
    // 整数を 1 つも挟まない範囲は、両隣の整数で出す。
    expect(checkoutCandidates({ min: 100.2, max: 100.8 })).toEqual([100, 101]);
    for (const mode of ['checkout', 'setup', 'recovery', 'mixed'] as const) {
      expect(canGenerateQuestions(settingsOf({ mode, checkoutRange: { min: 61.5, max: 80.5 }, setupRange: { min: 200.5, max: 260.5 } })), mode).toBe(true);
    }
  });

  it('min > max・小数・範囲外を、保存できる整数の範囲へ直す', () => {
    const normalized = normalizeTrainingSettings(
      settingsOf({ checkoutRange: { min: 120.5, max: 40 }, setupRange: { min: 999, max: 5 } }),
    );
    expect(normalized.checkoutRange).toEqual({ min: 40, max: 120 });
    expect(normalized.setupRange).toEqual({ min: 171, max: 350 });
  });
});

describe('M-11 無限モードの追加生成', () => {
  it('まとまりの境目で id が重ならず、MIXED の同じ種別が 3 問続かない（60 seeds × 4 まとまり）', () => {
    const problems: string[] = [];
    for (const mode of ['checkout', 'setup', 'mixed'] as const) {
      const settings = settingsOf({ mode, questionCount: null });
      for (let seed = 1; seed <= 60; seed += 1) {
        let questions: TrainingQuestion[] = [];
        for (let chunk = 0; chunk < 4; chunk += 1) {
          questions = [
            ...questions,
            ...generate({
              settings, seed: seed * 10 + chunk, count: 10,
              indexOffset: questions.length, recentHistory: recentTailOf(questions, 5),
            }).questions,
          ];
        }
        if (new Set(questions.map((question) => question.id)).size !== 40) problems.push(`${mode} ${seed}: id の重複`);
        if (mode === 'mixed' && questions.some((q, i) => i >= 2 && q.kind === questions[i - 1].kind && q.kind === questions[i - 2].kind)) problems.push(`${seed}: 種別 3 連続`);
      }
    }
    expect(problems).toEqual([]);
  });
});

describe('更新前の途中経過', () => {
  it('版の印が無ければ、タグ付きの復習対象・追加のまとまりを含めて、更新前と同じ問題を作り直す', () => {
    const hash = createHash('sha256');
    for (const mode of ['setup', 'mixed'] as const) {
      const settings = settingsOf({ mode, questionCount: null });
      for (let seed = 1; seed <= 12; seed += 1) {
        let questions: TrainingQuestion[] = [];
        for (let chunk = 0; chunk < 3; chunk += 1) {
          questions = [
            ...questions,
            ...generateQuestions({
              settings, seed: seed * 10 + chunk, count: 10, indexOffset: questions.length,
              reviewTargets: questions.slice(-3).map(mistakeOf), recentHistory: recentTailOf(questions, 5),
            }),
          ];
        }
        hash.update(questions.map((question) => question.problemKey).join('\n'));
      }
    }
    // 更新前（e4dd4ce）のコードで作った値。
    expect(hash.digest('hex')).toBe('31c030fbf49a45e190d1660943ff78d091d362a764dfcdf77b0fb41759be6a25');
  });
});
