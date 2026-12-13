/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

/** 連携エンジンへ評価を要求してよい親ウィンドウのオリジン（vite.config.ts で決める）。 */
declare const __OAS_EMBED_PARENT_ORIGINS__: readonly string[];
/** ビルドした commit SHA（CI の環境変数から。ローカルでは 'dev'）。 */
declare const __OAS_COMMIT__: string;
