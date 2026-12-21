/**
 * 終了の再試行の判定（IndexedDB・メモリの両実装で共通）。
 * 登録済みの終了が、いま書こうとしている終了（保存先が付ける revision = expectedRevision + 1 にそろえる）と
 * 同じ内容のときだけ「同じ終了の再試行」とみなす。別のタブが同じ revision から別に終えたもの（時刻や状態が違う）は違う。
 * 保存値は同じ試合の値の構造化複製なので、JSON の文字列で比べる（違えば conflict にするだけで、何も消さない）。
 */
import type { CallerSession } from '../engine/caller/contract';

/** 完了順（索引 finishedAt）の上限: Date の最大値。両実装で同じ値を使う。 */
export const MAX_ORDER = 8.64e15;

export function sameFinish(saved: unknown, session: CallerSession, expectedRevision: number): boolean {
  return JSON.stringify(saved) === JSON.stringify({ ...session, revision: expectedRevision + 1 });
}
