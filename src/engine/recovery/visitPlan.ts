/**
 * 狙いどおりに入っているあいだは、ビジット開始時の計画を推奨として続ける
 * （戦術 v2 / 2026-11-01 オーナー承認 / docs/APPROVALS.md A-32）。
 *
 * 1 投ごとに「いまの残り・本数」だけで再計算すると、狙いどおりに入っているのに
 * 次の推奨が計画と変わることがある（例: 107 / 3 本 T19 → S10 → D20 で T19 に入ると、
 * 50 / 2 本の第 1 候補は S18 → D16）。投げている本人から見ると、計画どおりなのに
 * 狙いが変わるのは混乱のもとなので、計画の残りを推奨とし、再計算の第 1 候補は
 * 「別例」として並べる。外れたら（Dart ID が 1 つでも違ったら）従来どおり再計算に戻る。
 *
 * - 計画は「ビジット開始時の残り・本数に対する第 1 候補」で、状態として持たずに毎回導く。
 *   そのため Undo・Bust・別ビジット・残り点の書き換えのあとに古い計画が残らない。
 * - CHECKOUT / SETUP / NEXT VISIT の順位そのものは変えない。ここは表示の選び方だけ。
 * - SETUP の計画は、残りが 170 以下（NEXT VISIT）へ入っても続く。開始残りが 171 以上なら
 *   3 本以内で上がることはないので、計画の途中で CHECKOUT が成立して食い違うことはない。
 */
import { applyDart, DARTS_PER_VISIT, isCheckoutable } from '../../domain/checkoutRules';
import { displayDartId, requireDart, type Dart } from '../../domain/dart';
import { canReachTenpai, lastDartMissKeepsTenpai, singleMissDartOf } from '../setup/tenpai';
import { suggestFor, type SuggestOptions, type Suggestion } from './suggest';
import type { VisitState } from './visit';

/**
 * その提案で、盤面・NEXT に出す推奨の並び（Dart ID）。
 *
 * 画面（PracticePage）の既定の答えと同じ優先順にする:
 *   SETUP: 最後の 1 本の実戦推奨 → BEST
 *   CHECKOUT: 基準ルート（無ければ第 1 候補）→ 最後の 1 本の実戦推奨 → NEXT VISIT
 */
export function recommendedDartIdsOf(suggestion: Suggestion): readonly string[] | null {
  if (suggestion.mode === 'setup') {
    if (suggestion.practicalLastDart !== null) return [suggestion.practicalLastDart.dartId];
    return suggestion.setupRoutes[0]?.darts.map((dart) => dart.id) ?? null;
  }
  if (suggestion.mode !== 'checkout') return null;
  const standard =
    suggestion.checkoutRoutes.find((route) => route.isStandard) ?? suggestion.checkoutRoutes[0];
  if (standard !== undefined) return standard.darts.map((dart) => dart.id);
  if (suggestion.practicalLastDart !== null) return [suggestion.practicalLastDart.dartId];
  return suggestion.nextVisitRoute?.darts.map((dart) => dart.id) ?? null;
}

export interface VisitPlanFollow {
  /** ビジット開始時の第 1 候補（計画）全体。 */
  readonly planDartIds: readonly string[];
  /** 計画の残り。狙いどおりに入っているあいだの推奨。 */
  readonly remainingDartIds: readonly string[];
  /**
   * いまの残り・本数で再計算した推奨。計画の残りと同じなら null。
   * 違うときは「別例（推奨ではありません）」として表示する。
   */
  readonly alternativeDartIds: readonly string[] | null;
}

const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/**
 * 計画どおりに進んでいれば、計画の残りと再計算の結果を返す。
 * まだ 1 投も投げていない・外した・ビジットが終わった場合は null（従来どおりの表示）。
 *
 * @param current いまの残り・本数に対する提案（画面がすでに持っているもの）。
 *   省略すると、ここで計算し直す。
 */
export function followVisitPlan(
  visit: VisitState | null,
  options: SuggestOptions = {},
  current?: Suggestion | null,
): VisitPlanFollow | null {
  if (visit === null || visit.status !== 'in-progress' || visit.dartsLeft <= 0) return null;
  const thrownCount = visit.thrown.length;
  if (thrownCount === 0) return null;

  const plan = recommendedDartIdsOf(
    suggestFor(visit.visitStartRemaining, visit.initialDartsLeft, options),
  );
  if (plan === null || thrownCount >= plan.length) return null;
  for (let index = 0; index < thrownCount; index += 1) {
    if (visit.thrown[index].dart.id !== plan[index]) return null;
  }

  const remainingDartIds = plan.slice(thrownCount);
  const recomputed = recommendedDartIdsOf(
    current ?? suggestFor(visit.remaining, visit.dartsLeft, options),
  );
  return {
    planDartIds: plan,
    remainingDartIds,
    alternativeDartIds:
      recomputed === null || sameIds(recomputed, remainingDartIds) ? null : recomputed,
  };
}

/** 縦にずれたときの着弾。`lastDartMissKeepsTenpai` と同じ範囲（tenpai.ts は CALLER の校正対象なので、関数を公開しない）。 */
function verticalMissesOf(dart: Dart): readonly Dart[] {
  if (dart.id === 'BULL') return [requireDart('SB')];
  const n = dart.baseNumber;
  if (n === null) return [];
  if (dart.kind === 'triple') return [requireDart(`S${n}`)];
  if (dart.kind === 'double') return [requireDart(`S${n}`), requireDart('MISS')];
  return [requireDart(`T${n}`), requireDart(`D${n}`)];
}

/** 最終投で、縦にずれたときに次のラウンドのテンパイが残るかどうかが、計画と別例で違うときの説明。 */
function lastDartInsuranceNoteJa(
  remaining: number,
  planId: string,
  alternativeId: string,
): string | null {
  const planSafe = lastDartMissKeepsTenpai(remaining, requireDart(planId));
  if (planSafe === lastDartMissKeepsTenpai(remaining, requireDart(alternativeId))) return null;

  const landingsOf = (dartId: string) =>
    verticalMissesOf(requireDart(dartId)).map((miss) => {
      const { outcome, remainingAfter } = applyDart(remaining, miss);
      const off = miss.id === 'MISS';
      const id = displayDartId(miss.id);
      return {
        hit: off ? '盤外へ外れると' : `${id} に入ると`,
        even: off ? '盤外へ外れても' : `${id} に入っても`,
        outcome,
        left: remainingAfter,
      };
    });
  const [safeId, riskyId] = planSafe ? [planId, alternativeId] : [alternativeId, planId];
  // S-BULL のように縦のずれを扱わない狙いは比べられないので、説明しない。
  const bad = landingsOf(riskyId).find(
    ({ outcome, left }) =>
      outcome === 'bust' || (outcome === 'continue' && !isCheckoutable(left, DARTS_PER_VISIT)),
  );
  if (bad === undefined) return null;

  const safeText = `${landingsOf(safeId)
    .map(({ even, left }) => `${even}残り ${left}`)
    .join('、')} で、次のラウンドに上がれる残りになります。`;
  const riskyText =
    bad.outcome === 'bust'
      ? `${bad.hit} BUST します。`
      : `${bad.hit}残り ${bad.left} で、次のラウンドに上がれる残りになりません。`;
  return (
    (planSafe ? '別例との違い: ' : '別例が違う理由: ') +
    `${displayDartId(planId)} は、${planSafe ? safeText : riskyText}` +
    `別例の ${displayDartId(alternativeId)} は、${planSafe ? riskyText : safeText}` +
    '推奨は計画の続きのままです。'
  );
}

/**
 * 計画と別例で、シングルへ落ちたときの保険に実質的な差があるときだけ、別例が違う理由を返す。
 *
 * 差があるのは「計画の次の 1 投は、同じナンバーのシングルへ落ちるとこのラウンドでテンパイを作れず、
 * 別例の 1 投目なら落ちても作れる」とき。最終投はそのあとの投が無いので、縦にずれた着弾の残りで比べる。
 * 推奨・順位は変えない（A-32）。
 */
export function visitPlanInsuranceNoteJa(
  visit: VisitState | null,
  follow: VisitPlanFollow | null,
): string | null {
  if (visit === null || follow === null || follow.alternativeDartIds === null) return null;
  const dartsAfter = visit.dartsLeft - 1;
  const singleMissOf = (dartId: string) => {
    const miss = singleMissDartOf(requireDart(dartId));
    if (miss === null) return null;
    const left = visit.remaining - miss.score;
    return { id: miss.id, left, safe: canReachTenpai(left, dartsAfter) };
  };
  const planId = follow.remainingDartIds[0];
  const alternativeId = follow.alternativeDartIds[0];
  if (dartsAfter === 0) return lastDartInsuranceNoteJa(visit.remaining, planId, alternativeId);
  const plan = singleMissOf(planId);
  const alternative = singleMissOf(alternativeId);
  if (plan === null || alternative === null || plan.safe || !alternative.safe) return null;
  return (
    `別例が違う理由: ${displayDartId(planId)} は、${plan.id} に落ちると残り ${plan.left}・${dartsAfter} 本になり、` +
    'このラウンドではテンパイ（次のラウンドに 3 本以内で上がれる残り）を作れません。' +
    `${displayDartId(alternativeId)} なら、${alternative.id} に落ちても残り ${alternative.left}・${dartsAfter} 本で作れます。` +
    '推奨は計画の続きのままです。'
  );
}
