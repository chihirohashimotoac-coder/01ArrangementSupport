/**
 * Service Worker の登録。
 *
 * キャッシュするのはアプリの静的ファイルだけで、学習履歴や設定は
 * Service Worker / Cache API へ保存しない（localStorage が担当）。
 *
 * registerType: 'prompt' なので、新しいビルドは待機したままになる。
 * 検出したことを `updateStore` へ伝え、更新するかどうかは画面（UpdateBanner）で
 * ユーザーへ尋ねる。勝手にリロードしない。
 */
import { getUpdateState, markUpdateAvailable, setUpdateApplier, updateActivated } from './updateStore';

export function registerServiceWorker(): void {
  if (import.meta.env.DEV) return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

  // 新しい版が制御を始めたら、読み込み直すかを updateStore で判断する（このタブで選んだ更新だけ、選んだ後に失うものが増えていなければ）。
  // プラグインの onNeedReload は登録時に制御が無かったタブ（初回訪問から開いたまま）では呼ばれないので、制御の切替を直接見る。
  // 登録時に制御が無く、まだ更新を知らせていなければ、最初の制御開始は初回のインストール（clientsClaim）なので読み込み直さない。
  // 更新を知らせた後なら（強制再読み込みで制御の無いタブなど）、その制御開始は新しい版への切替として扱う。
  const container = navigator.serviceWorker;
  let controlled = container.controller !== null;
  container.addEventListener('controllerchange', () => {
    if (container.controller === null) return;
    if (!controlled) {
      controlled = true;
      if (getUpdateState() === 'idle') return;
    }
    updateActivated(() => window.location.reload());
  });

  void import('virtual:pwa-register')
    .then(({ registerSW }) => {
      const updateServiceWorker = registerSW({
        immediate: true,
        onNeedRefresh() {
          markUpdateAvailable();
        },
        // 既定の無条件の読み込み直しを止める（判断は上の controllerchange で行う）
        onNeedReload() {},
        onRegisterError(error: unknown) {
          console.warn('Service Worker の登録に失敗しました', error);
        },
      });
      // 押されたときに待機中の Service Worker へ skipWaiting を送る。
      setUpdateApplier(() => updateServiceWorker(true));
    })
    .catch((error: unknown) => {
      console.warn('Service Worker モジュールの読み込みに失敗しました', error);
    });
}
