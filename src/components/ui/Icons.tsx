import type { SVGProps } from 'react';

export interface IconProps extends SVGProps<SVGSVGElement> {
  readonly size?: number;
}

function BaseIcon({ size = 20, children, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

/** CHECKOUT — 同心ターゲット（フィニッシュを狙う） */
export function TargetIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
    </BaseIcon>
  );
}

/** SETUP — コンパス／戦略的な組み立て */
export function CompassIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="12" cy="12" r="9" />
      <polygon points="15.8 8.2 13.7 13.7 8.2 15.8 10.3 10.3 15.8 8.2" />
    </BaseIcon>
  );
}

/** TRAINING — 反復練習・パフォーマンス波形 */
export function ActivityIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <polyline points="3 12 7 12 10 5 14 19 17 12 21 12" />
    </BaseIcon>
  );
}

/** SIMULATION / 着弾入力 — 照準クロスヘア */
export function CrosshairIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="12" cy="12" r="7.5" />
      <line x1="12" y1="2.5" x2="12" y2="6" />
      <line x1="12" y1="18" x2="12" y2="21.5" />
      <line x1="2.5" y1="12" x2="6" y2="12" />
      <line x1="18" y1="12" x2="21.5" y2="12" />
    </BaseIcon>
  );
}

/** CALLER — 得点を読み上げる（スコアの吹き出し） */
export function CallerIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M4 5h16v11H9l-5 4z" />
      <line x1="8" y1="9.5" x2="16" y2="9.5" />
      <line x1="8" y1="12.5" x2="13" y2="12.5" />
    </BaseIcon>
  );
}

/** ホーム */
export function HomeIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M3.5 10.5 12 3.5l8.5 7" />
      <path d="M5.5 9.5v9.5a1 1 0 0 0 1 1h4v-5.5h3V20h4a1 1 0 0 0 1-1V9.5" />
    </BaseIcon>
  );
}

/** 設定 */
export function SlidersIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <line x1="4" y1="7" x2="20" y2="7" />
      <circle cx="9" cy="7" r="2.2" fill="var(--surface, #141a24)" />
      <line x1="4" y1="17" x2="20" y2="17" />
      <circle cx="15" cy="17" r="2.2" fill="var(--surface, #141a24)" />
    </BaseIcon>
  );
}

/** バージョン履歴 */
export function HistoryIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6.05L3.5 8.5" />
      <polyline points="3.5 4 3.5 8.5 8 8.5" />
      <polyline points="12 7.5 12 12 15 14" />
    </BaseIcon>
  );
}

/** 参考資料・出典 */
export function BookOpenIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M3.5 5.5A2.5 2.5 0 0 1 6 3h4.5a2 2 0 0 1 1.5.7A2 2 0 0 1 13.5 3H18a2.5 2.5 0 0 1 2.5 2.5v13a1.5 1.5 0 0 1-1.5 1.5h-5.5a2 2 0 0 0-1.5.7 2 2 0 0 0-1.5-.7H5a1.5 1.5 0 0 1-1.5-1.5v-13Z" />
      <line x1="12" y1="5" x2="12" y2="20" />
    </BaseIcon>
  );
}

/** 用語集 */
export function BookmarkIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M6.5 4h11a1.5 1.5 0 0 1 1.5 1.5V20l-7-4-7 4V5.5A1.5 1.5 0 0 1 6.5 4Z" />
    </BaseIcon>
  );
}

/** Light テーマ */
export function SunIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <circle cx="12" cy="12" r="4" />
      <line x1="12" y1="2.5" x2="12" y2="5" />
      <line x1="12" y1="19" x2="12" y2="21.5" />
      <line x1="4.9" y1="4.9" x2="6.7" y2="6.7" />
      <line x1="17.3" y1="17.3" x2="19.1" y2="19.1" />
      <line x1="2.5" y1="12" x2="5" y2="12" />
      <line x1="19" y1="12" x2="21.5" y2="12" />
      <line x1="4.9" y1="19.1" x2="6.7" y2="17.3" />
      <line x1="17.3" y1="6.7" x2="19.1" y2="4.9" />
    </BaseIcon>
  );
}

/** Dark テーマ */
export function MoonIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10Z" />
    </BaseIcon>
  );
}

/** オフライン / 決定論エンジン */
export function ShieldCheckIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <path d="M12 3 5 6v5.5c0 4.5 3 8.1 7 9.5 4-1.4 7-5 7-9.5V6l-7-3Z" />
      <polyline points="9 12 11.2 14.2 15.5 9.8" />
    </BaseIcon>
  );
}

/** 推奨度・階層 */
export function LayersIcon(props: IconProps) {
  return (
    <BaseIcon {...props}>
      <polygon points="12 3.5 3.5 8 12 12.5 20.5 8 12 3.5" />
      <polyline points="3.5 12.5 12 17 20.5 12.5" />
      <polyline points="3.5 16.5 12 21 20.5 16.5" />
    </BaseIcon>
  );
}

/** モード ID に応じた統一アイコンを返す。 */
export function ModeIcon({
  mode,
  size = 20,
  className,
}: {
  readonly mode: 'checkout' | 'setup' | 'training' | 'simulation' | 'caller';
  readonly size?: number;
  readonly className?: string;
}) {
  switch (mode) {
    case 'checkout':
      return <TargetIcon size={size} className={className} />;
    case 'setup':
      return <CompassIcon size={size} className={className} />;
    case 'training':
      return <ActivityIcon size={size} className={className} />;
    case 'simulation':
      return <CrosshairIcon size={size} className={className} />;
    case 'caller':
      return <CallerIcon size={size} className={className} />;
  }
}
