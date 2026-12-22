/** CALLER の画面で共有する文言。 */
import type { SaveFailure } from '../engine/caller/contract';

export const FAILURE_JA: Readonly<Record<SaveFailure, string>> = {
  conflict: '別のタブなどで同じ練習が更新されたため、この画面からは続けられません。',
  quota: '保存容量が足りないため、保存できませんでした。',
  denied: '保存が許可されていないため、保存できませんでした。',
  unavailable: '保存先を利用できないため、保存できませんでした。',
  error: '保存に失敗しました。',
};

export const playerName = (players: number, index: number) => (players === 1 ? 'Player' : `Player ${index + 1}`);
