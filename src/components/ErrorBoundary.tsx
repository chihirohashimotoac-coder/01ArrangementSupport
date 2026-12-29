import { Component, type ReactNode } from 'react';
import './ErrorBoundary.css';

/** 描画中の例外で白い画面にせず、再読み込み・ホームへ戻る操作を出す。 */
export class ErrorBoundary extends Component<{ readonly children: ReactNode }, { readonly failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main>
        <div className="error-boundary" role="alert">
          <h1>画面を表示できませんでした</h1>
          <p>予期しない問題が起きました。保存済みの設定や学習履歴は消えていません。</p>
          <div className="error-boundary__actions">
            <button type="button" onClick={() => window.location.reload()}>
              再読み込みする
            </button>
            <button
              type="button"
              onClick={() => {
                window.history.replaceState(null, '', '#/');
                this.setState({ failed: false });
              }}
            >
              ホームへ戻る
            </button>
          </div>
        </div>
      </main>
    );
  }
}
