import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callerUnsavedMarks, dropStaleCallerUnsaved, isCallerUnsaved, markCallerUnsaved } from './callerUnsavedMarker';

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

  it('監査 2/3 Major 3: 印を書いている途中に別のタブが別の印を書いても、どちらの印も失わない', () => {
    // 印は組ごとの別キーへの書込みだけで、読んで書き戻さない（このタブの書込みの直前に別のタブが書く）
    const real = Storage.prototype.setItem;
    let injected = false;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (!injected) {
        injected = true;
        markCallerUnsaved('s', 2); // 別のタブ（新しい revision）がこの間に書く
      }
      return real.call(this, key, value);
    });
    markCallerUnsaved('s', 1);
    vi.restoreAllMocks();
    expect(isCallerUnsaved('s', 2)).toBe(true);
    expect(isCallerUnsaved('s', 1)).toBe(true);
  });

  it('監査 3/3 Major 3: 整理で古い印を消す直前に、別のタブが同じ印を付け直しても消さない', () => {
    let t = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => (t += 1));
    markCallerUnsaved('S', 1); // いちばん古い印（保存先の進行中の地点）
    for (let i = 0; i < 19; i += 1) markCallerUnsaved(`o${i}`, 0);
    const real = Storage.prototype.removeItem;
    let injected = false;
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key: string) {
      if (!injected && key.includes('S:1')) {
        injected = true;
        markCallerUnsaved('S', 1); // 別のタブが同じ地点の印を付け直す（その整理は別の古い印を消す）
      }
      return real.call(this, key);
    });
    markCallerUnsaved('n', 0); // このタブの印（21 件目で整理が走る）
    vi.restoreAllMocks();
    expect(isCallerUnsaved('S', 1)).toBe(true);
    expect(isCallerUnsaved('n', 0)).toBe(true);
  });

  it('印を書けない（localStorage の書込み失敗）ときは false を返し、印があるとは扱わない', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(markCallerUnsaved('s', 4)).toBe(false);
    vi.restoreAllMocks();
    expect(isCallerUnsaved('s', 4)).toBe(false);
  });

  it('監査 3/3 Major 3（整理）: 印の一覧を取った後に読んだ保存先の進行中と一致する印だけを残し、その間に付け直された印も一致すれば残す', () => {
    markCallerUnsaved('S', 1);
    markCallerUnsaved('S', 0); // 古くなった地点
    markCallerUnsaved('T', 3); // 終わった・破棄された試合
    const marks = callerUnsavedMarks();
    markCallerUnsaved('S', 1); // 一覧を取った後で、保存先を読む前に別のタブが同じ印を付け直す
    markCallerUnsaved('U', 0); // 一覧を取った後に別のタブが付けた別の印（一覧に無いので消さない）
    dropStaleCallerUnsaved(marks, { sessionId: 'S', revision: 1 });
    expect(isCallerUnsaved('S', 1)).toBe(true);
    expect(isCallerUnsaved('U', 0)).toBe(true);
    expect(isCallerUnsaved('S', 0)).toBe(false);
    expect(isCallerUnsaved('T', 3)).toBe(false);
    dropStaleCallerUnsaved(callerUnsavedMarks(), null); // 保存先に進行中が無い: どの印も以後は有効にならない
    expect(callerUnsavedMarks()).toEqual([]);
  });

  it('印を付けるだけでは、ほかの印を消さない（数による整理をしない）', () => {
    for (let i = 0; i < 30; i += 1) markCallerUnsaved(`s${i}`, i);
    expect(callerUnsavedMarks()).toHaveLength(30);
  });
});

