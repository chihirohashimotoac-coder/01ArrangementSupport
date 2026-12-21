/**
 * 「保存せずに続ける」を選んだ試合の印（新しいキー。既存のキーには触れない）。
 * 保存先にはその時点より前の snapshot が残るので、次に開いたときに「最後に保存できた時点からの再開で、
 * その後の進行は失われている」ことを伝えるために使う（古い snapshot を最新と見せない）。
 * 印は sessionId と、そのとき保存先に残っていた revision の組。保存先の進行中と一致するときだけ有効。
 * 別のタブと同時に付けても互いを消さないよう、組ごとに別のキーへ書く（読んで書き戻すことはしない）。
 * 古いものから MAX 件を超えた分だけ整理する。
 */
import { readJson, removeKey, writeJson } from './localJson';

export const CALLER_UNSAVED_KEY_PREFIX = 'oas.caller.unsaved.v1:';
const MAX = 20;

const keyOf = (sessionId: string, revision: number) => `${CALLER_UNSAVED_KEY_PREFIX}${sessionId}:${revision}`;

export function markCallerUnsaved(sessionId: string, revision: number): boolean {
  if (!writeJson(keyOf(sessionId, revision), Date.now())) return false;
  prune();
  return true;
}

/** 保存先の進行中（sessionId・revision）が、保存せずに続けた試合の残した snapshot そのものか。 */
export function isCallerUnsaved(sessionId: string, revision: number): boolean {
  return readJson<unknown>(keyOf(sessionId, revision), null) !== null;
}

function prune(): void {
  try {
    const marks: Array<[string, number]> = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(CALLER_UNSAVED_KEY_PREFIX)) marks.push([key, Number(readJson<unknown>(key, 0)) || 0]);
    }
    marks.sort((a, b) => a[1] - b[1]);
    for (const [key] of marks.slice(0, Math.max(0, marks.length - MAX))) removeKey(key);
  } catch {
    // 整理できなくても印そのものは残っている
  }
}
