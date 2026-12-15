/**
 * Shared local-calendar date utilities to ensure Dashboard, BatchHistoryList,
 * AssetAnalysis, FlowAnalyzer, and BatchEntry all group snapshots identically.
 */

export function toDateObject(value: any): Date | null {
  if (!value) return null;
  const d = typeof value?.toDate === 'function' ? value.toDate() : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function getTimestampMs(value: any): number {
  const d = toDateObject(value);
  return d ? d.getTime() : 0;
}

/**
 * Format a timestamp/Date as local calendar YYYY-MM-DD so midnight-to-08:00
 * records in UTC+8 (Taiwan) never shift to the previous UTC day.
 */
export function getLocalDateKey(value: any): string {
  const d = toDateObject(value);
  if (!d) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Parse a YYYY-MM-DD date picker string to local noon (12:00:00) so that
 * both local calendar date and UTC date resolve to the exact same day.
 */
export function parseDateInputToTimestamp(dateStr: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateStr || '').trim());
  if (m) {
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
  }
  const fallback = new Date(dateStr);
  return Number.isNaN(fallback.getTime()) ? new Date() : fallback;
}
