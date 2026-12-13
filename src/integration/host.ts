/**
 * 連携エンジンの postMessage 窓口（`engine.html` で動く）。
 *
 * - 受け付けるのは、親ウィンドウ（`window.parent`）から、許可したオリジンのメッセージだけ。
 *   `event.source` と `event.origin` の両方を照合し、ワイルドカード（'*'）では送らない。
 * - 起動したら、許可した各オリジンへ `ready` を送る。postMessage は宛先オリジンが
 *   親の実際のオリジンと一致したときだけ届くので、届くのは親が許可リストに居るときだけ。
 * - 同じ requestId の再送には、計算し直さず前回の応答を返す。
 * - `standard-routes` には基準ルート表（`standardRouteTable.ts`）を返す。
 */
import { evaluateRounds } from './evaluateRounds';
import { buildStandardRouteTable } from './standardRouteTable';
import {
  PROTOCOL,
  PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  parseIncoming,
  type EngineInfo,
  type ErrorCode,
} from './protocol';

/** 同じ requestId の応答を覚えておく件数。 */
const ANSWERED_LIMIT = 50;

export interface EngineHostOptions {
  readonly allowedOrigins: readonly string[];
  readonly engine: EngineInfo;
  /** テスト用。既定は `window` / `window.parent`。 */
  readonly self?: Window;
  readonly parent?: Window;
}

export function startEngineHost(options: EngineHostOptions): () => void {
  const self = options.self ?? window;
  const parent = options.parent ?? window.parent;
  const { allowedOrigins, engine } = options;
  // iframe の中でなければ、話す相手が居ない。
  if (parent === self) return () => {};

  const base = { protocol: PROTOCOL, version: PROTOCOL_VERSION } as const;
  const ready = { ...base, type: 'ready', engine, supportedVersions: SUPPORTED_PROTOCOL_VERSIONS };
  /** 答えた要求: 同じ requestId でも、ラウンドが同じときだけ前の答えを返す。 */
  const answered = new Map<string, { rounds: string; response: unknown }>();
  const errorOf = (requestId: string | null, code: ErrorCode, message: string) => ({
    ...base,
    type: 'error',
    requestId,
    code,
    message,
    engine,
    supportedVersions: SUPPORTED_PROTOCOL_VERSIONS,
  });

  const onMessage = (event: MessageEvent): void => {
    if (event.source !== parent || !allowedOrigins.includes(event.origin)) return;
    const incoming = parseIncoming(event.data);
    const reply = (message: unknown): void => parent.postMessage(message, event.origin);
    switch (incoming.kind) {
      case 'ignore':
        return;
      case 'ping':
        reply(ready);
        return;
      case 'error':
        reply(errorOf(incoming.requestId, incoming.code, incoming.message));
        return;
      case 'standard-routes':
        try {
          reply({ ...base, type: 'standard-routes', requestId: incoming.requestId, engine, table: buildStandardRouteTable() });
        } catch (error) {
          console.error('連携エンジンの基準ルート表の作成に失敗しました', error);
          reply(errorOf(incoming.requestId, 'INTERNAL', '基準ルート表を作れませんでした。'));
        }
        return;
      case 'evaluate': {
        const { request } = incoming;
        const rounds = JSON.stringify(request.rounds);
        const previous = answered.get(request.requestId);
        if (previous?.rounds === rounds) {
          reply(previous.response);
          return;
        }
        let response: unknown;
        try {
          response = { ...base, type: 'result', requestId: request.requestId, engine, rounds: evaluateRounds(request.rounds) };
        } catch (error) {
          console.error('連携エンジンの評価に失敗しました', error);
          reply(errorOf(request.requestId, 'INTERNAL', '評価中にエラーが発生しました。'));
          return;
        }
        if (answered.size >= ANSWERED_LIMIT) answered.delete(answered.keys().next().value as string);
        answered.set(request.requestId, { rounds, response });
        reply(response);
        return;
      }
    }
  };

  self.addEventListener('message', onMessage);
  for (const origin of allowedOrigins) parent.postMessage(ready, origin);
  return () => self.removeEventListener('message', onMessage);
}
