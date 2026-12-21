import { beforeEach, describe, expect, it } from 'vitest';
import { isCallerUnsaved, markCallerUnsaved } from './callerUnsavedMarker';

beforeEach(() => localStorage.clear());

describe('保存せずに続けた試合の印', () => {
  it('Phase 3 監査 1/3 Major 1: 別のタブが古い revision で印を付けても、先に付いた新しい revision の印を消さない', () => {
    markCallerUnsaved('s', 2); // タブ B（revision 2 まで保存して失敗）
    markCallerUnsaved('s', 1); // タブ A（revision 1 の失敗の画面から）
    expect(isCallerUnsaved('s', 2)).toBe(true);
    expect(isCallerUnsaved('s', 1)).toBe(true);
    expect(isCallerUnsaved('s', 3)).toBe(false);
    expect(isCallerUnsaved('t', 2)).toBe(false);
  });
});
