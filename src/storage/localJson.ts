/**
 * localStorage への安全な読み書き。
 *
 * プライベートブラウジングや容量超過で例外が出る環境があるため、
 * 失敗しても呼び出し側が壊れないようにする。
 */

/** 端末へ反映できなかった最新の値（アプリを開いている間だけ持つ。null は消したもの）。反映できたら外す。 */
const unsaved = new Map<string, unknown>();

/** 直近の変更を端末へ反映できていないか。 */
export const isUnsaved = (key: string): boolean => unsaved.has(key);

export function readJson<T>(key: string, fallback: T): T {
  if (unsaved.has(key)) return (unsaved.get(key) ?? fallback) as T;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): boolean {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    unsaved.delete(key);
    return true;
  } catch {
    return false;
  }
}

/** 書き込めなくても、アプリを開いている間は値を保つ（設定・学習履歴用）。 */
export function writeOrKeep(key: string, value: unknown): boolean {
  if (writeJson(key, value)) return true;
  unsaved.set(key, value);
  return false;
}

/** 消せなくても、アプリを開いている間は消えたものとして扱う。 */
export function removeKey(key: string): void {
  try {
    window.localStorage.removeItem(key);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, null);
  }
}
