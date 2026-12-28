/**
 * F1（2026-12-25 監査）: 1 投調整は、画面の番号入力だけで必ず正解できること。
 *
 * 画面は番号を S 面の Dart（S20 など）へ変換して渡すので、テストも必ずその形で回答する。
 * 正誤の期待値は engine を使わず、ここで独立に計算する。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { displayDartId, requireDart } from '../../domain/dart';
import { buildFeedback, recommendedAnswerOf } from './feedback';
import { gradeAnswer } from './grade';
import { buildSetupAdjustmentQuestion, DEFAULT_TRAINING_SETTINGS } from './questions';
import { generateQuestions } from './sampling';
import { AIM_NUMBERS, setupAdjustmentCandidates, type SetupAdjustmentCandidate } from './setupQuestions';

const BOGEYS = [159, 162, 163, 165, 166, 168, 169];
/** 次のラウンドで上がれる残りか（独立計算）。 */
const good = (leave: number) => leave >= 2 && leave <= 170 && !BOGEYS.includes(leave);
/** 正解になる番号（独立計算）。S・T とも良い番号があればそれだけ、無ければ T が良い番号。 */
function expectedNumbers(current: number): number[] {
  const both = AIM_NUMBERS.filter((n) => good(current - n) && good(current - n * 3));
  return both.length > 0 ? both : AIM_NUMBERS.filter((n) => good(current - n * 3));
}

const ALL = setupAdjustmentCandidates({ min: 171, max: 350 });
const question = (candidate: SetupAdjustmentCandidate) => buildSetupAdjustmentQuestion(candidate, 0);
const single = (n: number) => requireDart(`S${n}`);
function find(current: number): SetupAdjustmentCandidate {
  const found = ALL.find((candidate) => candidate.currentRemaining === current);
  if (found === undefined) throw new Error(`残り ${current} の候補がありません`);
  return found;
}
function answer(current: number, n: number) {
  const q = question(find(current));
  const result = gradeAnswer(q, [single(n)]);
  return { q, result, feedback: buildFeedback(q, [single(n)], result) };
}

describe('F1 最小再現', () => {
  it('残り 230（350 から T20 → T20）で 20 は正解。T20 に入った場合の評価だと分かる', () => {
    const { q, result, feedback } = answer(230, 20);
    expect(result.learningCorrect).toBe(true);
    expect(result.assumesTriple).toBe(true);
    expect(result.leave).toBe(170);
    expect(result.grade).not.toBeNull();
    expect(q.promptJa).toContain('トリプルに入ったとき');
    expect(feedback.verdictJa).toContain('トリプルに入った場合');
    expect(feedback.answerText).toBe('20（トリプルに入った場合）');
    expect(feedback.answerOutcomeJa).toBe('S20 → 残り 210（170 超え） / T20 → 残り 170（上がれる）');
    expect(feedback.differenceJa).not.toContain('どちらに入っても');
  });

  it('残り 192 の模範解答は、画面で選べる番号（D-BULL ではない）', () => {
    const { q, result } = answer(192, 1);
    expect(result.learningCorrect).toBe(false);
    expect(recommendedAnswerOf(q)[0].id).toBe('T18');
    expect(result.bestSetup?.darts[0].id).toBe('T18');
    expect(q.expectedAnswer).toEqual(['T18']);
  });

  it('残り 51 で 20 は、T20 が Bust なので不正解。負の残りも「どちらでも上がれる」も出さない', () => {
    const { result, feedback } = answer(51, 20);
    expect(result.learningCorrect).toBe(false);
    expect(result.assumesTriple).toBe(false);
    const text = JSON.stringify(feedback);
    expect(text).toContain('T20 なら Bust');
    expect(text).not.toContain('-9');
    expect(feedback.differenceJa).not.toMatch(/20 は .*どちらに入っても上がれます。.*なら/);
  });
});

describe('F1 トリプルの仮定と番号以外の入力（監査 1 回目）', () => {
  it('通常問題でも、おすすめが T なら残りに「トリプルに入った場合」と添える', () => {
    const { feedback } = answer(91, 20);
    // 91 / 1 本の SETUP のおすすめと同じ T17（T17 なら 40）。
    expect(feedback.recommendedDartIds).toEqual(['T17']);
    // 答えるのは番号なので、見出しも番号で示す。
    expect(feedback.recommendedText).toBe('17');
    expect(feedback.recommendedOutcomeJa).toMatch(/^トリプルに入った場合/);
  });

  it('番号を持たない回答（MISS / SB / D-BULL）は採点の対象にしない', () => {
    for (const id of ['MISS', 'SB', 'BULL']) {
      const q = question(find(193));
      const result = gradeAnswer(q, [requireDart(id)]);
      expect([id, result.ruleValid, result.learningCorrect]).toEqual([id, false, false]);
      // 比較の説明も、回答が無いときと同じ（おすすめだけ）にする。
      expect(buildFeedback(q, [requireDart(id)], result).differenceJa).toBe(
        buildFeedback(q, [], gradeAnswer(q, [])).differenceJa,
      );
    }
  });
});

describe('F1 全候補', () => {
  it('1,318 候補 × 20 番号: 正誤が独立計算と一致し、正解が必ず 1 つ以上ある', () => {
    const wrong: string[] = [];
    for (const candidate of ALL) {
      const q = question(candidate);
      const expected = expectedNumbers(candidate.currentRemaining);
      if (expected.length === 0) wrong.push(`${q.id}: 正解なし`);
      for (const n of AIM_NUMBERS) {
        if (gradeAnswer(q, [single(n)]).learningCorrect !== expected.includes(n)) wrong.push(`${q.id}: ${n}`);
      }
    }
    expect(ALL).toHaveLength(1318);
    expect(wrong).toEqual([]);
  });

  it('模範解答・別解は番号で答えられて正解になり、説明が実際の着弾と一致する', () => {
    const wrong: string[] = [];
    for (const candidate of ALL) {
      const q = question(candidate);
      const current = candidate.currentRemaining;
      const expected = expectedNumbers(current);
      const both = expected.some((n) => good(current - n));
      const recommended = recommendedAnswerOf(q);
      const n = recommended[0]?.baseNumber ?? null;
      if (recommended.length !== 1 || n === null || !expected.includes(n)) wrong.push(`${q.id}: 模範解答`);
      if (q.expectedAnswer[0] !== recommended[0]?.id) wrong.push(`${q.id}: expectedAnswer`);
      if (!good(current - recommended[0].score)) wrong.push(`${q.id}: 模範解答の残り`);
      if (q.promptJa.includes('トリプルに入ったとき') === both) wrong.push(`${q.id}: 問題文`);

      const miss = AIM_NUMBERS.find((item) => !expected.includes(item));
      for (const item of [n, miss]) {
        if (item === null || item === undefined) continue;
        const result = gradeAnswer(q, [single(item)]);
        const feedback = buildFeedback(q, [single(item)], result);
        const text = JSON.stringify(feedback);
        if (result.bestSetup?.darts[0].id !== recommended[0].id) wrong.push(`${q.id}/${item}: 理由の対象`);
        if (text.includes('どちらに入っても') !== both) wrong.push(`${q.id}/${item}: どちらでも`);
        if (/(残り |なら |入ると )-\d/.test(text)) wrong.push(`${q.id}/${item}: 負の残り`);
        for (const alternative of feedback.alternativeTexts) {
          if (!expected.includes(Number(alternative.split(' ')[0]))) wrong.push(`${q.id}: 別解 ${alternative}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('F1 出題は変えない（更新前の中断データが別の問題にならない）', () => {
  /** 更新前（b3195fd）の出題列から作った値。変わると、保存済みの seed から別の問題が復元される。 */
  const RANGES = [
    [171, 350],
    [171, 182],
    [212, 230],
    [230, 260],
    [311, 350],
    [350, 350],
  ] as const;

  it('範囲 × モード × seed × 復習の有無で、出題列（問題・カテゴリ・タグ・難易度）が更新前と同じ', () => {
    const hash = createHash('sha256');
    for (const [min, max] of RANGES) {
      for (const mode of ['setup', 'mixed'] as const) {
        for (let seed = 1; seed <= 6; seed += 1) {
          // 件数は settings.questionCount が優先される。10 問と 30 問の両方を通す。
          const questionCount = seed % 3 === 0 ? 30 : 10;
          const settings = {
            ...DEFAULT_TRAINING_SETTINGS,
            mode,
            setupRange: { min, max },
            questionCount,
            reviewWeakFirst: seed % 2 === 0,
          };
          const questions = generateQuestions({
            settings,
            seed,
            reviewTargets: seed % 2 === 0 ? [min, max, 121] : [],
          });
          expect(questions).toHaveLength(questionCount);
          for (const q of questions) {
            hash.update(
              `${q.id}|${q.problemKey}|${q.difficulty}|${q.primaryCategory}|${q.learningTags.join(',')}|${q.trivial}\n`,
            );
          }
        }
      }
    }
    expect(hash.digest('hex')).toBe('6dc4838a2c4902e1dee192b88436bd3c8c05d6315462755d794081545a0b0501');
  });

  // 模範解答と推奨度は SETUP の推奨に合わせて変わる（setupTrainingAgreement.test.ts で全候補を確かめる）。
  it('全 1,318 候補 × 20 番号 = 26,360 回答の問題文・正誤・不正解の理由・残りが更新前と同じ', () => {
    const hash = createHash('sha256');
    for (const candidate of ALL) {
      const q = question(candidate);
      // 値を作った後に「ここまで T20 → SB」の表記だけを S-BULL / D-BULL へ揃えた（A-35）。その差だけを戻して比べる。
      const context = q.contextualThrows.map((item) => item.actualDartId).join(' → ');
      const shown = q.contextualThrows.map((item) => displayDartId(item.actualDartId)).join(' → ');
      hash.update(`${q.id}|${shown === '' ? q.promptJa : q.promptJa.replace(shown, context)}\n`);
      for (const n of AIM_NUMBERS) {
        const result = gradeAnswer(q, [single(n)]);
        hash.update([n, result.learningCorrect, result.failureCode, result.leave, result.assumesTriple].join('|') + '\n');
      }
    }
    // 更新前（ecca2db）で作った値。
    expect(ALL.filter((candidate) => candidate.decisionRequired)).toHaveLength(58);
    expect(hash.digest('hex')).toBe('f7a096b199a7528c3935f773d76abce672d790783bdda157d66f81b50aa1ff1c');
  });
});
