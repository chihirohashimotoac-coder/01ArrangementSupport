/**
 * 外部アプリ（League Order）から戦術評価を受け付ける連携プロトコル（v1）。
 *
 * 仕様は docs/INTEGRATION.md。ここは**メッセージの形と検証だけ**を持つ純粋なモジュールで、
 * DOM にも戦術エンジンにも依存しない。評価そのものは `evaluateRounds.ts`、
 * postMessage の送受信とオリジン検証は `host.ts`。
 *
 * - 入力はラウンド（1 ビジット）単位の結果だけ。狙い・着弾・選手名は受け取らない。
 * - 形が崩れたメッセージは評価せず、エラー応答を返す（推測で補わない）。
 */

export const PROTOCOL = 'oas-engine';
export const PROTOCOL_VERSION = 1;
export const SUPPORTED_PROTOCOL_VERSIONS: readonly number[] = [PROTOCOL_VERSION];
/** 1 回の要求で受け付けるラウンド数の上限（1 試合ぶんを十分に超える値）。 */
export const MAX_ROUNDS_PER_REQUEST = 600;
/** ラウンド ID・要求 ID の最大長。 */
const MAX_ID_LENGTH = 64;
/** 受け付ける開始点数の上限（n01 の開始点数の範囲を十分に含む）。 */
const MAX_START = 9999;

/** 評価の前提とするルール。v1 は Double Out・セパレートブルだけを受け付ける。 */
export interface RulesV1 {
  readonly out: 'double';
  readonly bull: 'separate';
}

/** 1 ラウンド（1 ビジット）の結果。 */
export interface RoundInputV1 {
  /** 呼び出し側が付ける ID（結果の対応付けに使うだけ）。 */
  readonly id: string;
  /** ビジット開始時の残り点。 */
  readonly start: number;
  /** このビジットの得点（BUST・無得点は 0）。 */
  readonly scored: number;
  /** ビジット終了時の残り点。 */
  readonly left: number;
  /** このビジットで投げた本数（上がり以外は 3）。 */
  readonly darts: number;
  /** このビジットで上がった（チェックアウトした）か。 */
  readonly finished: boolean;
}

export interface EvaluateRequestV1 {
  readonly requestId: string;
  readonly rules: RulesV1;
  readonly rounds: readonly RoundInputV1[];
}

export type ErrorCode =
  | 'INVALID_MESSAGE'
  | 'UNSUPPORTED_VERSION'
  | 'UNSUPPORTED_RULES'
  | 'TOO_MANY_ROUNDS'
  | 'INTERNAL';

export interface EngineInfo {
  readonly name: '01ArrangementSupport';
  /** バージョン履歴の先頭の版（例: v1.8.0）。 */
  readonly appVersion: string;
  /** ビルドした commit SHA。ローカルビルドでは 'dev'。 */
  readonly commit: string;
  readonly protocolVersion: number;
}

export type Incoming =
  /** このプロトコルのメッセージではない（他のライブラリ等）。黙って無視する。 */
  | { readonly kind: 'ignore' }
  | { readonly kind: 'ping' }
  | { readonly kind: 'evaluate'; readonly request: EvaluateRequestV1 }
  /** 基準ルート表（観戦画面のアガリ候補）の要求。 */
  | { readonly kind: 'standard-routes'; readonly requestId: string }
  | {
      readonly kind: 'error';
      readonly requestId: string | null;
      readonly code: ErrorCode;
      readonly message: string;
    };

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH;
const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

function invalid(requestId: string | null, message: string): Incoming {
  return { kind: 'error', requestId, code: 'INVALID_MESSAGE', message };
}

function parseRound(value: unknown): RoundInputV1 | null {
  if (!isRec(value)) return null;
  const { id, start, scored, left, darts, finished } = value;
  if (!isId(id)) return null;
  if (!isInt(start, 0, MAX_START) || !isInt(scored, 0, MAX_START) || !isInt(left, 0, MAX_START)) return null;
  if (!isInt(darts, 1, 3) || typeof finished !== 'boolean') return null;
  return { id, start, scored, left, darts, finished };
}

/** postMessage で届いた `data` を読む。 */
export function parseIncoming(data: unknown): Incoming {
  if (!isRec(data) || data.protocol !== PROTOCOL) return { kind: 'ignore' };
  const requestId = isId(data.requestId) ? data.requestId : null;
  if (data.type === 'ping') return { kind: 'ping' };
  if (data.type !== 'evaluate-rounds' && data.type !== 'standard-routes') {
    return invalid(requestId, `未知の type です: ${String(data.type)}`);
  }
  if (!SUPPORTED_PROTOCOL_VERSIONS.includes(data.version as number)) {
    return {
      kind: 'error',
      requestId,
      code: 'UNSUPPORTED_VERSION',
      message: `プロトコル v${String(data.version)} には対応していません（対応: v${SUPPORTED_PROTOCOL_VERSIONS.join(', v')}）。`,
    };
  }
  if (requestId === null) return invalid(null, 'requestId がありません。');
  if (data.type === 'standard-routes') return { kind: 'standard-routes', requestId };
  const rules = data.rules;
  if (!isRec(rules) || rules.out !== 'double' || rules.bull !== 'separate') {
    return {
      kind: 'error',
      requestId,
      code: 'UNSUPPORTED_RULES',
      message: 'Double Out・セパレートブル以外のルールは評価できません。',
    };
  }
  if (!Array.isArray(data.rounds)) return invalid(requestId, 'rounds がありません。');
  if (data.rounds.length > MAX_ROUNDS_PER_REQUEST) {
    return {
      kind: 'error',
      requestId,
      code: 'TOO_MANY_ROUNDS',
      message: `1 回に送れるラウンドは ${MAX_ROUNDS_PER_REQUEST} までです。`,
    };
  }
  const rounds: RoundInputV1[] = [];
  const ids = new Set<string>();
  for (const [index, raw] of data.rounds.entries()) {
    const round = parseRound(raw);
    if (round === null) return invalid(requestId, `rounds[${index}] の形が正しくありません。`);
    if (ids.has(round.id)) return invalid(requestId, `ラウンド ID が重複しています: ${round.id}`);
    ids.add(round.id);
    rounds.push(round);
  }
  return {
    kind: 'evaluate',
    request: { requestId, rules: { out: 'double', bull: 'separate' }, rounds },
  };
}
