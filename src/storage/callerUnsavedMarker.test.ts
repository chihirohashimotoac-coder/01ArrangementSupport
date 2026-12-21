import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isCallerUnsaved, markCallerUnsaved } from './callerUnsavedMarker';

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('保存せずに続けた試合の印', () => {
  it('Phase 3 監査 1/3 Major 1: 別のタブが古い revision で印を付けても、先に付いた新しい revision の印を消さない', () => {
    markCallerUnsaved('s', 2); // タブ B（revision 2 まで保存して失敗）
    markCallerUnsaved('s', 1); // タブ A（revision 1 の失敗の画面から）
    expect(isCallerUnsaved('s', 2)).toBe(true);
    expect(isCallerUnsaved('s', 1)).toBe(true);
    expect(isCallerUnsaved('s', 3)).toBe(false);
    expect(isCallerUnsaved('t', 2)).toBe(false);
  });

  it('監査 2/3 Major 3: 古いタブが印を読んだ直後に別のタブが書いても、どちらの印も失わない', () => {
    const real = Storage.prototype.getItem;
    let injected = false;
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      const value = real.call(this, key);
      if (!injected) {
        injected = true;
        markCallerUnsaved('s', 2); // 別のタブ（新しい revision）がこの間に書く
      }
      return value;
    });
    markCallerUnsaved('s', 1);
    vi.restoreAllMocks();
    expect(isCallerUnsaved('s', 2)).toBe(true);
    expect(isCallerUnsaved('s', 1)).toBe(true);
  });
});
