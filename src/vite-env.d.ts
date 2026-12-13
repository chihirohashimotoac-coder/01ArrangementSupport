/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

/** 連携エンジンへ評価を要求してよい親ウィンドウのオリジン（vite.config.ts で決める）。 */
declare const __OAS_EMBED_PARENT_ORIGINS__: readonly string[];
/** ビルドした commit SHA（CI の環境変数から。ローカルでは 'dev'）。 */
declare const __OAS_COMMIT__: string;
/** 連携エンジンが名乗る版（バージョン履歴の先頭）。vite.config.ts で埋め込む。 */
declare const __OAS_APP_VERSION__: string;
