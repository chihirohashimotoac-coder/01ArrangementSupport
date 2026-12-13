/**
 * `engine.html` の入口。画面を持たず、連携エンジンの postMessage 窓口だけを開く。
 * Service Worker は登録しない（更新の確認はアプリ本体の画面が担う。engine.html 自体はネットワーク優先で取られる）。
 */
import { startEngineHost } from './host';
import { PROTOCOL_VERSION } from './protocol';

startEngineHost({
  allowedOrigins: __OAS_EMBED_PARENT_ORIGINS__,
  engine: {
    name: '01ArrangementSupport',
    appVersion: __OAS_APP_VERSION__,
    commit: __OAS_COMMIT__,
    protocolVersion: PROTOCOL_VERSION,
  },
});
