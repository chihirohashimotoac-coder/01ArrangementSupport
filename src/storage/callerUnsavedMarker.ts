/**
 * 「保存せずに続ける」を選んだ試合の印（新しいキー。既存のキーには触れない）。
 * 保存先にはその時点より前の snapshot が残るので、次に開いたときに「最後に保存できた時点からの再開で、
 * その後の進行は失われている」ことを伝えるために使う（古い snapshot を最新と見せない）。
 * 印は sessionId と、そのとき保存先に残っていた revision の組。保存先の進行中と一致するときだけ有効。
 *
 * 複数タブ: 組ごとに別のキーへ書き、読んで書き戻すことはしない（同時に付けても互いを消さない）。
 * 整理は数では行わない（古い印を選んで消す間に、別のタブが同じ印を付け直すと消してしまうため）。
 * 消すのは「保存先で古くなったと確かめた印」だけ: 印 (S, r) は保存先が (S, r) を保存した後にしか付かず、
 * 保存先の (S, r) は revision が進むか試合が終わる・破棄されると二度と戻らない。そこで、印の一覧を先に取り、
 * その後に読んだ保存先の進行中が (S, r) でなければ、その印は以後も有効にならないので消してよい
 * （その間に別のタブが同じ印を付け直していても、それも古い印である）。
 */
import { readJson, removeKey, writeJson } from './localJson';

export const CALLER_UNSAVED_KEY_PREFIX = 'oas.caller.unsaved.v1:';

const keyOf = (sessionId: string, revision: number) => `${CALLER_UNSAVED_KEY_PREFIX}${sessionId}:${revision}`;

/** 印を付ける（書けなければ false。呼び出し側がその場で伝える）。 */
export function markCallerUnsaved(sessionId: string, revision: number): boolean {
  return writeJson(keyOf(sessionId, revision), Date.now());
}

/** 保存先の進行中（sessionId・revision）が、保存せずに続けた試合の残した snapshot そのものか。 */
export function isCallerUnsaved(sessionId: string, revision: number): boolean {
  return readJson<unknown>(keyOf(sessionId, revision), null) !== null;
}

/** いまある印のキー（保存先を読む前に取る）。 */
export function callerUnsavedMarks(): string[] {
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(CALLER_UNSAVED_KEY_PREFIX)) keys.push(key);
    }
  } catch {
    // 読めなければ整理しない
  }
  return keys;
}

/**
 * marks（保存先を読む前に callerUnsavedMarks で取ったもの）のうち、その後に読んだ保存先の進行中 current と一致しない印を消す。
 * current は保存先の進行中（無ければ null）。保存先の状態が分からないとき（読込みの失敗・壊れた印）は呼ばない。
 */
export function dropStaleCallerUnsaved(marks: readonly string[], current: { readonly sessionId: string; readonly revision: number } | null): void {
  const keep = current === null ? null : keyOf(current.sessionId, current.revision);
  for (const key of marks) if (key !== keep) removeKey(key);
}
