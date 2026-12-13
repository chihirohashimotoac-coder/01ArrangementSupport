/**
 * `engine.html` の入口。画面を持たず、連携エンジンの postMessage 窓口だけを開く。
 * Service Worker は登録しない（更新の確認はアプリ本体の画面が担う）。
 */
import { VERSION_HISTORY } from '../data/versionHistory';
import { startEngineHost } from './host';
import { PROTOCOL_VERSION } from './protocol';

startEngineHost({
  allowedOrigins: __OAS_EMBED_PARENT_ORIGINS__,
  engine: {
    name: '01ArrangementSupport',
    appVersion: /^v[\d.]+/u.exec(VERSION_HISTORY[0].label)?.[0] ?? VERSION_HISTORY[0].label,
    commit: __OAS_COMMIT__,
    protocolVersion: PROTOCOL_VERSION,
  },
});
