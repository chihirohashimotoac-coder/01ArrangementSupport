/** 独立評価のスナップショット（入口 audit.ts と本体 auditRun.ts が共有する名前）。 */
export const SNAPSHOT_PREFIX = 'caller-audit-';
/** 入口がスナップショットの直下に書く印のファイル名（中身は起動ごとの乱数）。 */
export const SNAPSHOT_MARKER = '.caller-audit-snapshot';
