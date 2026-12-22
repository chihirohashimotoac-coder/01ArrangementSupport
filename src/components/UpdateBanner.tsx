import { useState, useSyncExternalStore } from 'react';
import {
  applyPendingUpdate,
  dismissUpdate,
  getUpdateState,
  subscribeUpdateState,
  type UpdateRisk,
} from '../pwa/updateStore';
import { ConfirmDialog } from './ui/Modal';
import './UpdateBanner.css';

export interface UpdateBannerProps {
  /**
   * TRAINING / SIMULATION が進行中か。進行中に「更新」を押したら確認を出す。
   * 進行中の内容は一時保存してあるので、更新後に再開できることも伝える。
   */
  readonly sessionActive?: boolean;
  /** 進行中の内容に、保存を確認できていない部分がある（確認で、最後に保存できた時点まで戻ることを伝える）。 */
  readonly sessionUnsaved?: boolean;
}

/**
 * 新しいバージョンが待機しているときのお知らせ。
 *
 * 画面いちばん上に出し、押すまで何も起こさない。
 * TRAINING の回答中や SIMULATION のゲーム中でも表示するが、
 * 勝手にリロードしないので進行の邪魔にはならない。
 */
export function UpdateBanner({ sessionActive = false, sessionUnsaved = false }: UpdateBannerProps = {}) {
  const state = useSyncExternalStore(subscribeUpdateState, getUpdateState, getUpdateState);
  const [confirming, setConfirming] = useState(false);
  if (state !== 'available') return null;
  /** 画面に示した（確認した）失うもの。新しい版へ切り替わる時点でこれより増えていたら、確認し直す（updateStore）。 */
  const risk: UpdateRisk = sessionUnsaved ? 2 : sessionActive ? 1 : 0;

  return (
    <div className="update-banner" role="status" data-testid="update-banner">
      <p className="update-banner__text">新しいバージョンがあります。</p>
      <div className="update-banner__actions">
        <button
          type="button"
          className="update-banner__apply"
          data-testid="update-banner-apply"
          onClick={() => (sessionActive ? setConfirming(true) : applyPendingUpdate(risk))}
        >
          更新
        </button>
        <button
          type="button"
          className="update-banner__dismiss"
          data-testid="update-banner-dismiss"
          onClick={dismissUpdate}
        >
          閉じる
        </button>
      </div>
      <ConfirmDialog
        open={confirming}
        title="いま更新しますか？"
        confirmLabel="更新する"
        onConfirm={() => {
          setConfirming(false);
          applyPendingUpdate(risk);
        }}
        onCancel={() => setConfirming(false)}
        testId="update-confirm"
      >
        {sessionUnsaved ? (
          <p data-testid="update-confirm-unsaved">
            更新すると画面を読み込み直します。進行中の内容には保存できていない部分があり、
            更新すると最後に保存できた時点まで戻ります。
          </p>
        ) : (
          <p>
            更新すると画面を読み込み直します。進行中の内容は一時保存してあるので、
            更新したあと同じ画面を開けば続きから再開できます。
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
