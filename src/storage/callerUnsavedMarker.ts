/**
 * 「保存せずに続ける」を選んだ試合の印（新しいキー。既存のキーには触れない）。
 * 保存先にはその時点より前の snapshot が残るので、次に開いたときに「最後に保存できた時点からの再開で、
 * その後の進行は失われている」ことを伝えるために使う（古い snapshot を最新と見せない）。
 * 印は sessionId と、そのとき保存先に残っていた revision の組。保存先の進行中と一致するときだけ有効。
 * 別のタブが別の revision で付けた印を上書きしないよう、組ごとに残す（古いものから MAX 件までに整理）。
 */
import { readJson, writeJson } from './localJson';

export const CALLER_UNSAVED_KEY = 'oas.caller.unsaved.v1';

interface Marker {
  readonly sessionId: string;
  readonly revision: number;
}

const MAX = 20;

function read(): Marker[] {
  const list = readJson<unknown>(CALLER_UNSAVED_KEY, []);
  return Array.isArray(list)
    ? list.filter((m): m is Marker => typeof m === 'object' && m !== null && typeof (m as Marker).sessionId === 'string' && typeof (m as Marker).revision === 'number')
    : [];
}

export function markCallerUnsaved(sessionId: string, revision: number): boolean {
  const rest = read().filter((m) => m.sessionId !== sessionId || m.revision !== revision);
  return writeJson(CALLER_UNSAVED_KEY, [...rest, { sessionId, revision }].slice(-MAX));
}

/** 保存先の進行中（sessionId・revision）が、保存せずに続けた試合の残した snapshot そのものか。 */
export function isCallerUnsaved(sessionId: string, revision: number): boolean {
  return read().some((m) => m.sessionId === sessionId && m.revision === revision);
}
