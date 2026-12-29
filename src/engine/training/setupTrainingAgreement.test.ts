/**
 * SETUP の推奨と TRAINING の模範解答・採点・説明が一致すること（オーナー指示書 §4）。
 *
 * 正解集合は engine を使わず、ダーツの得点の総当たりで計算する。画面が渡す形（1 投目は T、1 投調整は S）で回答する。
 */
import { describe, expect, it } from 'vitest';
import { requireDart } from '../../domain/dart';
import { suggestFor } from '../recovery/suggest';
import { createVisit, recordThrow } from '../recovery/visit';
import { followVisitPlan, recommendedDartIdsOf } from '../recovery/visitPlan';
import { buildFeedback } from './feedback';
import { gradeAnswer } from './grade';
import { setupAdjustmentProblemKey, setupFirstDartProblemKey, type TrainingQuestion } from './model';
import { buildSetupAdjustmentQuestion, buildSetupFirstDartQuestion } from './questions';
import { AIM_NUMBERS, setupAdjustmentCandidates, setupFirstDartCandidates } from './setupQuestions';

const SCORES = [...new Set([0, 25, 50, ...AIM_NUMBERS.flatMap((n) => [n, 2 * n, 3 * n])])];
const tenpai = (left: number) => left >= 2 && left <= 170 && ![159, 162, 163, 165, 166, 168, 169].includes(left);
const reach = (left: number, darts: number): boolean =>
  darts === 0 ? tenpai(left) : SCORES.some((score) => left - score >= 2 && reach(left - score, darts - 1));

const firstDartNumbers = (start: number) => AIM_NUMBERS.filter((n) => reach(start - 3 * n, 2) && reach(start - n, 2));
const adjustNumbers = (current: number) => {
  const both = AIM_NUMBERS.filter((n) => tenpai(current - n) && tenpai(current - 3 * n));
  return both.length > 0 ? both : AIM_NUMBERS.filter((n) => tenpai(current - 3 * n));
};

const RANGE = { min: 171, max: 350 };
const ADJUST = setupAdjustmentCandidates(RANGE).map((candidate) => buildSetupAdjustmentQuestion(candidate, 0));
const FIRST = setupFirstDartCandidates(RANGE).map((candidate) => buildSetupFirstDartQuestion(candidate, 0));

const isFirst = (q: TrainingQuestion) => q.format === 'setup-first-dart';
const inputOf = (q: TrainingQuestion, n: number) => [requireDart(`${isFirst(q) ? 'T' : 'S'}${n}`)];
const correctOf = (q: TrainingQuestion) => (isFirst(q) ? firstDartNumbers : adjustNumbers)(q.currentRemaining);

/** 実戦入力（Practice）が、同じ開始残り・同じ着弾のあとに出す推奨の 1 投。 */
function practiceDartOf(q: TrainingQuestion): string {
  const visit = q.contextualThrows.reduce((state, item) => recordThrow(state, requireDart(item.actualDartId)), createVisit(q.startRemaining));
  return (followVisitPlan(visit)?.remainingDartIds ?? recommendedDartIdsOf(suggestFor(visit.remaining, visit.dartsLeft)))![0];
}

/** 通常は出題されない場面も、採点関数だけで確かめるための問題。 */
function firstDart(start: number): TrainingQuestion {
  const base = FIRST[0];
  return { ...base, id: `t-${start}`, problemKey: setupFirstDartProblemKey(start, 3), startRemaining: start, currentRemaining: start, expectedAnswer: [] };
}
function adjust(start: number, ...thrown: string[]): TrainingQuestion {
  const current = thrown.reduce((left, id) => left - requireDart(id).score, start);
  return {
    ...ADJUST[0], id: `t-${start}`, problemKey: setupAdjustmentProblemKey(start, thrown, current, 1), startRemaining: start, currentRemaining: current,
    contextualThrows: thrown.map((id) => ({ intendedDartId: id, actualDartId: id })), expectedAnswer: [],
  };
}
const correctNumbers = (q: TrainingQuestion) => AIM_NUMBERS.filter((n) => gradeAnswer(q, inputOf(q, n)).learningCorrect);
const modelOf = (q: TrainingQuestion) => {
  const answer = inputOf(q, 1);
  return requireDart(buildFeedback(q, answer, gradeAnswer(q, answer)).recommendedDartIds[0]).baseNumber;
};

describe('固定テスト（指示書 §4.2）', () => {
  it.each([
    [299, 19, [19, 18], [20]],
    [302, 18, [18], [20]],
    [303, 19, [19], [20]],
    [309, 19, [19], [20]],
    [259, 20, [20], []],
    [279, 20, [20], []],
    [282, 20, [20], []],
  ])('1 投目 %i: 推奨 %i', (start, model, right, wrong) => {
    const q = firstDart(start);
    expect(modelOf(q)).toBe(model);
    const correct = correctNumbers(q);
    expect(correct).toEqual(expect.arrayContaining(right));
    expect(correct.filter((n) => wrong.includes(n))).toEqual([]);
    expect(gradeAnswer(q, inputOf(q, model)).grade).toBe('S');
  });

  it('259・279・282 の 1 投目: S20 に落ちたあとの回復ルートと残しが正しい', () => {
    const hint = (start: number) => {
      const q = firstDart(start);
      return buildFeedback(q, inputOf(q, 20), gradeAnswer(q, inputOf(q, 20))).answerOutcomeJa;
    };
    expect(hint(259)).toContain('239 / 残り 2 本 — T19 → T18 で 128 残し');
    expect(hint(279)).toContain('259 / 残り 2 本');
    expect(hint(282)).toContain('262 / 残り 2 本');
  });

  it.each<{ q: TrainingQuestion; model: number; right: number[]; wrong: number[] }>([
    { q: adjust(226, 'S20', 'S20'), model: 19, right: [19, 16], wrong: [20] },
    { q: adjust(303, 'T19', 'T19'), model: 19, right: [19], wrong: [20] },
    { q: adjust(303, 'T20', 'T20'), model: 19, right: [19], wrong: [20] },
    ...[18, 19, 20, 18, 19, 20, 18, 19].map((n, i) => ({ q: adjust(302 + i, 'T20', 'T20'), model: n, right: [n], wrong: [] })),
  ])('1 投調整 $q.startRemaining → $q.currentRemaining: 推奨 $model', ({ q, model, right, wrong }) => {
    expect(modelOf(q)).toBe(model);
    const correct = correctNumbers(q);
    expect(correct).toEqual(expect.arrayContaining(right));
    expect(correct.filter((n) => wrong.includes(n))).toEqual([]);
    expect(gradeAnswer(q, inputOf(q, model)).grade).toBe('S');
  });

  it('183 と 189 の説明は、それぞれの残りで書く', () => {
    const text = (q: TrainingQuestion) => JSON.stringify(buildFeedback(q, inputOf(q, 19), gradeAnswer(q, inputOf(q, 19))));
    expect(text(adjust(303, 'T20', 'T20'))).toMatch(/164.*126/);
    expect(text(adjust(303, 'T19', 'T19'))).toMatch(/170.*132/);
  });

  it('192: 20 は A-37 で正解。模範解答は番号で答えられ、SETUP の D-BULL と違う理由を書く', () => {
    const q = adjust(312, 'T20', 'T20');
    const result = gradeAnswer(q, inputOf(q, 20));
    expect(result.learningCorrect).toBe(true);
    expect(result.leave).toBe(132);
    expect(modelOf(q)).not.toBeNull();
    const text = JSON.stringify(buildFeedback(q, inputOf(q, 1), gradeAnswer(q, inputOf(q, 1))));
    expect(text).toContain('SETUP のおすすめは D-BULL');
  });

  it('194: SETUP のおすすめが D17 でも、番号 17 が正解なら模範解答も 17。T17 の残りで説明する', () => {
    const q = adjust(215, 'S20', 'S1');
    expect(practiceDartOf(q)).toBe('D17');
    expect(correctNumbers(q)).toContain(17);
    expect(modelOf(q)).toBe(17);
    const text = JSON.stringify(buildFeedback(q, inputOf(q, 20), gradeAnswer(q, inputOf(q, 20))));
    expect(text).not.toContain('SETUP のおすすめは');
    expect(text).toContain('143');
  });

  it.each([
    [181, 61, 15, '残り 46', '残り 16'],
    [182, 62, 10, '残り 52', '残り 32'],
    [183, 63, 13, '残り 50', '残り 24'],
  ])('%i から T20 が 2 本（残り %i）: 模範解答は SETUP と同じ %i で、着弾別の残りを書く', (start, current, n, single, triple) => {
    const q = adjust(start, 'T20', 'T20');
    expect(q.currentRemaining).toBe(current);
    expect(practiceDartOf(q)).toBe(`T${n}`);
    expect(modelOf(q)).toBe(n);
    expect(correctNumbers(q)).toEqual(adjustNumbers(current));
    const result = gradeAnswer(q, inputOf(q, n));
    expect([result.learningCorrect, result.grade]).toEqual([true, 'S']);
    const feedback = buildFeedback(q, inputOf(q, n), result);
    expect(feedback.answerOutcomeJa).toContain(single);
    expect(feedback.answerOutcomeJa).toContain(triple);
    expect(JSON.stringify(feedback)).not.toContain('SETUP のおすすめは');
  });

  it.each([
    [171, 51, 'S19', 'S19', 'T19 に入ると BUST する'],
    [172, 52, 'S20', 'S20', 'T20 に入ると BUST する'],
    [180, 60, 'S20', 'S20', 'T20 に入ると BUST する'],
    [202, 82, 'BULL', 'D-BULL', '番号だけでは答えられない'],
  ])('%i から T20 が 2 本（残り %i）: おすすめ %s は番号で正解にできないので、正解になる番号と理由を示す', (start, current, id, shown, reason) => {
    const q = adjust(start, 'T20', 'T20');
    expect(q.currentRemaining).toBe(current);
    expect(practiceDartOf(q)).toBe(id);
    expect(adjustNumbers(current)).toContain(modelOf(q));
    expect(gradeAnswer(q, inputOf(q, modelOf(q)!)).learningCorrect).toBe(true);
    const text = JSON.stringify(buildFeedback(q, inputOf(q, 1), gradeAnswer(q, inputOf(q, 1))));
    expect(text).toContain(`SETUP のおすすめは ${shown} ですが、${reason}`);
  });

  it('219: 正答番号が無く、新しい問題として出さない', () => {
    expect(correctNumbers(adjust(339, 'T20', 'T20'))).toEqual([]);
    expect(ADJUST.filter((q) => q.currentRemaining === 219)).toEqual([]);
  });
});

describe('全出題候補 × 1〜20（指示書 §4.3）', () => {
  it('正解集合・模範解答・別解・SETUP との一致に、食い違いが 1 件もない', () => {
    const wrong: string[] = [];
    let graded = 0;
    const replaced: Record<string, number> = {};
    for (const q of [...ADJUST, ...FIRST]) {
      const correct = correctOf(q);
      if (correct.length === 0) wrong.push(`${q.problemKey}: 正解なし`);
      const practice = requireDart(practiceDartOf(q));
      const answerable = practice.baseNumber !== null && correct.includes(practice.baseNumber);
      if (!answerable) {
        const key = `${q.currentRemaining} ${practice.id}`;
        replaced[key] = (replaced[key] ?? 0) + 1;
      }
      const model = requireDart(q.expectedAnswer[0]).baseNumber;
      if (model === null || !correct.includes(model)) wrong.push(`${q.problemKey}: 模範解答 ${q.expectedAnswer[0]}`);
      if (answerable && model !== practice.baseNumber) wrong.push(`${q.problemKey}: SETUP ${practice.id} / 模範解答 ${q.expectedAnswer[0]}`);
      for (const n of AIM_NUMBERS) {
        graded += 1;
        const answer = inputOf(q, n);
        const result = gradeAnswer(q, answer);
        const feedback = buildFeedback(q, answer, result);
        if (result.learningCorrect !== correct.includes(n)) wrong.push(`${q.problemKey}: ${n} の正誤`);
        if (feedback.learningCorrect !== result.learningCorrect) wrong.push(`${q.problemKey}: ${n} の表示`);
        if (requireDart(feedback.recommendedDartIds[0]).baseNumber !== model) wrong.push(`${q.problemKey}: ${n} の模範解答`);
        // 答えるのは番号なので、シングルの推奨（180 → 60 の S19 など）も番号で示す。
        if (!isFirst(q) && feedback.recommendedText !== String(model)) wrong.push(`${q.problemKey}: ${n} のおすすめの表示 ${feedback.recommendedText}`);
        if (n === model && result.grade !== 'S') wrong.push(`${q.problemKey}: 模範解答の推奨度 ${result.grade}`);
        for (const text of feedback.alternativeTexts) {
          const other = Number(/^T?(\d+)/.exec(text)?.[1]);
          if (!correct.includes(other) || !gradeAnswer(q, inputOf(q, other)).learningCorrect) wrong.push(`${q.problemKey}: 別解 ${text}`);
          const single = isFirst(q) ? `でも ${q.currentRemaining - other}` : `S${other} なら ${q.currentRemaining - other}`;
          if (!text.includes(single)) wrong.push(`${q.problemKey}: 別解の残り ${text}`);
        }
        const single = q.currentRemaining - n;
        const outcome = feedback.answerOutcomeJa;
        if (result.ruleValid && !isFirst(q) && single >= 2 && !outcome.includes(`残り ${single}（`)) wrong.push(`${q.problemKey}: ${n} の説明 ${outcome}`);
      }
    }
    expect(ADJUST).toHaveLength(1318);
    expect(FIRST).toHaveLength(14);
    expect(graded).toBe(26_640);
    // おすすめの番号が正解にならない例外。D-BULL は番号を持たず、51 の 19・52 と 60 の 20 はトリプルが BUST する。
    expect(replaced).toEqual({ '51 S19': 1, '52 S20': 1, '60 S20': 2, '82 BULL': 1, '192 BULL': 9, '195 BULL': 10, '210 BULL': 10 });
    expect(wrong).toEqual([]);
  });
});
