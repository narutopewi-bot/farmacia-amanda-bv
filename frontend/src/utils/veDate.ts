export const VE_TIMEZONE = 'America/Caracas';

/**
 * Convierte timestamps de SQLite ('YYYY-MM-DD HH:MM:SS' en UTC) o ISO strings a Date real.
 */
export function parseServerTimestamp(value?: string | number | Date | null): Date {
  if (!value) return new Date();
  if (value instanceof Date) return value;
  if (typeof value === 'number') return new Date(value);

  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) {
    return new Date(`${s.replace(' ', 'T')}Z`);
  }
  return new Date(s);
}

/**
 * Fecha YYYY-MM-DD en horario oficial de Venezuela (UTC-4).
 */
export function getVeDateStr(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: VE_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

export function formatVeDateTime(value?: string | number | Date | null): string {
  const d = parseServerTimestamp(value);
  if (Number.isNaN(d.getTime())) return String(value || '');
  return d.toLocaleString('es-VE', { timeZone: VE_TIMEZONE });
}

export function formatVeDate(value?: string | number | Date | null): string {
  const d = parseServerTimestamp(value);
  if (Number.isNaN(d.getTime())) return String(value || '');
  return d.toLocaleDateString('es-VE', { timeZone: VE_TIMEZONE });
}

export function formatVeTime(value?: string | number | Date | null): string {
  const d = parseServerTimestamp(value);
  if (Number.isNaN(d.getTime())) return String(value || '');
  return d.toLocaleTimeString('es-VE', {
    timeZone: VE_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function getVeQuickRange(
  type: 'TODAY' | 'YESTERDAY' | 'WEEK' | 'MONTH' | 'PREV_MONTH' | 'ALL',
  now: Date = new Date()
): { start: string; end: string } {
  const todayStr = getVeDateStr(now);
  const [yStr, mStr] = todayStr.split('-');
  const year = Number(yStr);
  const month = Number(mStr);

  if (type === 'TODAY') {
    return { start: todayStr, end: todayStr };
  }
  if (type === 'YESTERDAY') {
    const yest = getVeDateStr(new Date(now.getTime() - 24 * 60 * 60 * 1000));
    return { start: yest, end: yest };
  }
  if (type === 'WEEK') {
    const weekAgo = getVeDateStr(new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000));
    return { start: weekAgo, end: todayStr };
  }
  if (type === 'MONTH') {
    return { start: `${yStr}-${mStr}-01`, end: todayStr };
  }
  if (type === 'PREV_MONTH') {
    const prevYear = month === 1 ? year - 1 : year;
    const prevMonth = month === 1 ? 12 : month - 1;
    const lastDayPrev = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
    const pm = String(prevMonth).padStart(2, '0');
    const ld = String(lastDayPrev).padStart(2, '0');
    return { start: `${prevYear}-${pm}-01`, end: `${prevYear}-${pm}-${ld}` };
  }
  return { start: '', end: '' };
}
