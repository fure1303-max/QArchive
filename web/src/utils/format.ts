function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Format Unix timestamp (seconds) in clean QQ Mobile timeline separator style.
 * Examples:
 *  - Same year: "05月12日 14:30"
 *  - Different year: "2024年05月12日 14:30"
 */
export function formatChatTime(ts: number): string {
  if (!ts || ts <= 0) return '';
  const d = new Date(ts * 1000);
  const now = new Date();
  const y = d.getFullYear();
  const m = pad2(d.getMonth() + 1);
  const day = pad2(d.getDate());
  const hh = pad2(d.getHours());
  const mm = pad2(d.getMinutes());

  if (
    y === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `今天 ${hh}:${mm}`;
  }
  if (y === now.getFullYear()) {
    return `${m}月${day}日 ${hh}:${mm}`;
  }
  return `${y}年${m}月${day}日 ${hh}:${mm}`;
}

/**
 * Format Unix timestamp (seconds) as YYYY-MM-DD.
 */
export function formatDateDay(ts: number): string {
  if (!ts || ts <= 0) return '';
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * Format Unix timestamp (seconds) as YYYY-MM-DD HH:mm:ss.
 */
export function formatFullDateTime(ts: number): string {
  if (!ts || ts <= 0) return '';
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/**
 * Format byte count into human-readable units.
 */
export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return idx === 0 ? `${Math.round(val)} B` : `${val.toFixed(val >= 100 ? 0 : 1)} ${units[idx]}`;
}

/**
 * Format duration in seconds (e.g. 12 -> 12", 75 -> 1:15).
 */
export function formatDuration(sec: number): string {
  const total = Math.max(0, Math.round(sec || 0));
  if (total < 60) {
    return `${total}"`;
  }
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${pad2(m)}:${pad2(s)}`;
  }
  return `${m}:${pad2(s)}`;
}

/**
 * Format large integer counts concisely (e.g., 349941 -> "34.99万" or localized thousands).
 */
export function formatCount(n: number): string {
  const num = Number(n || 0);
  if (num >= 100_000_000) {
    return `${(num / 100_000_000).toFixed(2)}亿`;
  }
  if (num >= 10_000) {
    return `${(num / 10_000).toFixed(num >= 100_000 ? 1 : 2)}万`;
  }
  return num.toLocaleString('zh-CN');
}
