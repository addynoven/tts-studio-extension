/**
 * Human-readable text for the first-run model download.
 */

export interface LoadProgressInfo {
  percent: number;
  loadedBytes: number;
  totalBytes: number;
  etaSec?: number | null;
}

const MB = 1024 * 1024;

/**
 * Format remaining seconds as "~45s left" / "~3 min left".
 */
export function formatEta(etaSec: number | null | undefined): string {
  if (etaSec == null || !Number.isFinite(etaSec) || etaSec < 0) return '';
  if (etaSec < 60) return `~${Math.max(1, Math.round(etaSec))}s left`;
  return `~${Math.round(etaSec / 60)} min left`;
}

/**
 * e.g. "Downloading voice model (first time only) 124 / 326 MB, 38% · ~2 min left"
 */
export function formatDownloadStatus(info: LoadProgressInfo): string {
  const loaded = Math.round(info.loadedBytes / MB);
  const total = Math.round(info.totalBytes / MB);
  const eta = formatEta(info.etaSec);
  return `Downloading voice model (first time only) ${loaded} / ${total} MB, ${info.percent}%${eta ? ` · ${eta}` : ''}`;
}
