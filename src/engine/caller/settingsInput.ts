/**
 * CALLER の設定画面の入力と、試合の設定（CallerSettings）への変換・検証。
 *
 * 直接入力は文字列のまま受け取り、整数か小数 1 桁だけを数値にする。丸め・範囲への寄せはしない。
 * 範囲外・未校正の組み合わせは開始できない理由と、現在のモデルが対応する範囲を返す。
 */
import {
  AVERAGE_MAX,
  AVERAGE_MIN,
  CALLER_PRESETS,
  DEFAULT_CALLER_PRESET_ID,
  FIRST9_MAX,
  FIRST9_MIN,
  averageBoundsFor,
  validateAbility,
  type CallerAbility,
} from './ability';
import type { CallerSettings, TempoSetting } from './contract';
import type { BestOf } from './match';

export const FIXED_TEMPOS = [500, 800, 1200, 2000, 3000] as const;
export const TIME_LIMIT_PRESETS = [3, 5, 10, 15, 30, 60] as const;
/** 制限時間を ON にしたときの初期値（秒）。 */
export const DEFAULT_TIME_LIMIT = 10;
export const TIME_LIMIT_MIN = 1;
export const TIME_LIMIT_MAX = 300;

export interface CallerAbilityChoice {
  /** プリセット ID。null は直接入力。 */
  readonly presetId: string | null;
  readonly first9: string;
  readonly average: string;
}

export interface CallerPreferences {
  readonly version: 1;
  readonly players: 1 | 2;
  readonly bestOf: BestOf;
  readonly sameAbility: boolean;
  readonly abilities: readonly [CallerAbilityChoice, CallerAbilityChoice];
  readonly tempo: TempoSetting;
  readonly timeLimitOn: boolean;
  /** プリセット秒数（文字列）か 'custom'。 */
  readonly timeLimitChoice: string;
  readonly timeLimitCustom: string;
}

const DEFAULT_ABILITY: CallerAbilityChoice = { presetId: DEFAULT_CALLER_PRESET_ID, first9: '', average: '' };

export const DEFAULT_CALLER_PREFERENCES: CallerPreferences = {
  version: 1,
  players: 1,
  bestOf: 1,
  sameAbility: true,
  abilities: [DEFAULT_ABILITY, DEFAULT_ABILITY],
  tempo: { kind: 'fixed', ms: 1200 },
  timeLimitOn: false,
  timeLimitChoice: String(DEFAULT_TIME_LIMIT),
  timeLimitCustom: '',
};

export type SettingsIssueField = 'ability-0' | 'ability-1' | 'time-limit';

export interface SettingsIssue {
  readonly field: SettingsIssueField;
  readonly message: string;
}

const fmt = (n: number) => n.toFixed(1);

/** 整数か小数 1 桁だけを数値にする（それ以外は null）。 */
function parseOneDecimal(text: string): number | null {
  const t = text.trim();
  return /^\d{1,3}(\.\d)?$/.test(t) ? Number(t) : null;
}

/** 直接入力を検証する。合格なら実力、不合格なら理由（現在のモデルの対応範囲つき）。 */
export function parseAbility(choice: CallerAbilityChoice): CallerAbility | string {
  if (choice.presetId !== null) {
    const preset = CALLER_PRESETS.find((p) => p.id === choice.presetId);
    return preset === undefined ? 'プリセットを選んでください。' : { first9: preset.first9, average: preset.average };
  }
  const first9 = parseOneDecimal(choice.first9);
  const average = parseOneDecimal(choice.average);
  if (first9 === null || average === null) return 'First9 と 3DA は、整数か小数第 1 位までの数で入力してください。';
  const ability = { first9, average };
  const error = validateAbility(ability);
  if (error === null) return ability;
  if (error === 'FIRST9_OUT_OF_RANGE') return `First9 は ${fmt(FIRST9_MIN)}〜${fmt(FIRST9_MAX)} の範囲で入力してください。`;
  const bounds = averageBoundsFor(first9);
  const range = bounds === null ? `${fmt(AVERAGE_MIN)}〜${fmt(AVERAGE_MAX)}` : `${fmt(bounds.low)}〜${fmt(bounds.high)}`;
  if (error === 'AVERAGE_OUT_OF_RANGE') return `First9 ${fmt(first9)} のとき、現在のモデルが対応する 3DA は ${range} です。`;
  if (error === 'CELL_NOT_CALIBRATED') return `この組み合わせは、現在のモデルの校正が済んでいないため選べません（First9 ${fmt(first9)} の 3DA の候補範囲 ${range}）。`;
  return 'First9 と 3DA は、整数か小数第 1 位までの数で入力してください。';
}

export function timeLimitOf(p: CallerPreferences): number | null | string {
  if (!p.timeLimitOn) return null;
  const text = p.timeLimitChoice === 'custom' ? p.timeLimitCustom.trim() : p.timeLimitChoice;
  const value = /^\d{1,3}$/.test(text) ? Number(text) : NaN;
  return value >= TIME_LIMIT_MIN && value <= TIME_LIMIT_MAX ? value : `制限時間は ${TIME_LIMIT_MIN}〜${TIME_LIMIT_MAX} 秒の整数で入力してください。`;
}

/** 設定画面の入力から試合の設定を作る。問題があれば理由の一覧を返す。 */
export function buildSettings(p: CallerPreferences): { readonly settings: CallerSettings } | { readonly issues: readonly SettingsIssue[] } {
  const issues: SettingsIssue[] = [];
  const choices = p.players === 1 || p.sameAbility ? [p.abilities[0]] : [p.abilities[0], p.abilities[1]];
  const abilities: CallerAbility[] = [];
  choices.forEach((choice, i) => {
    const parsed = parseAbility(choice);
    if (typeof parsed === 'string') issues.push({ field: i === 0 ? 'ability-0' : 'ability-1', message: parsed });
    else abilities.push(parsed);
  });
  const limit = timeLimitOf(p);
  if (typeof limit === 'string') issues.push({ field: 'time-limit', message: limit });
  if (issues.length > 0) return { issues };
  const presetIds = choices.map((c) => c.presetId);
  const both = p.players === 2 && p.sameAbility;
  return {
    settings: {
      players: p.players,
      bestOf: p.players === 1 ? 1 : p.bestOf,
      abilities: both ? [abilities[0], abilities[0]] : abilities,
      sameAbility: p.players === 1 || p.sameAbility,
      presetIds: both ? [presetIds[0], presetIds[0]] : presetIds,
      tempo: p.tempo,
      timeLimitSeconds: limit as number | null,
    },
  };
}
