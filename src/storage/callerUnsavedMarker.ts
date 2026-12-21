/**
 * 「保存せずに続ける」を選んだ試合の印（新しいキー。既存のキーには触れない）。
 * 保存先にはその時点より前の snapshot が残るので、次に開いたときに「最後に保存できた時点からの再開で、
 * その後の進行は失われている」ことを伝えるために使う（古い snapshot を最新と見せない）。
 * 印は sessionId と、そのとき保存先に残っていた revision の組。保存先の進行中と一致するときだけ有効。
 */
import { readJson, removeKey, writeJson } from './localJson';

export const CALLER_UNSAVED_KEY = 'oas.caller.unsaved.v1';

interface Marker {
  readonly sessionId: string;
  readonly revision: number;
}

export function markCallerUnsaved(sessionId: string, revision: number): boolean {
  return writeJson(CALLER_UNSAVED_KEY, { sessionId, revision } satisfies Marker);
}

/** 保存先の進行中（sessionId・revision）が、保存せずに続けた試合の残した snapshot そのものか。 */
export function isCallerUnsaved(sessionId: string, revision: number): boolean {
  const m = readJson<Partial<Marker> | null>(CALLER_UNSAVED_KEY, null);
  return m !== null && typeof m === 'object' && m.sessionId === sessionId && m.revision === revision;
}

export function clearCallerUnsaved(): void {
  removeKey(CALLER_UNSAVED_KEY);
}
