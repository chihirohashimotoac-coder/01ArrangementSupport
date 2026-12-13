import type { LeaveTier } from '../engine/setup/leaveQuality';

/**
 * 残り点の質（LeaveTier）の短いラベル。TRAINING の結果画面と、連携エンジンの応答（tierJa）で共有する。
 */
export const LEAVE_TIER_LABEL: Readonly<Record<LeaveTier, string>> = {
  premium: 'テンパイ（狙って作りたい残り）',
  good: 'テンパイ（2 本でも上がれる）',
  playable: 'テンパイ',
  bogey: 'ノーテン',
  'out-of-range': '170 超え・次のラウンドでは上がれない',
};
