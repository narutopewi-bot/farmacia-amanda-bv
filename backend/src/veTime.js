export const VE_TIMEZONE = 'America/Caracas';

/**
 * Formatea una fecha JS como YYYY-MM-DD en horario oficial de Venezuela (UTC-4).
 */
export function getVeDateStr(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: VE_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

/**
 * Devuelve límites de mes y ventanas futuras calculados en horario de Venezuela (UTC-4).
 */
export function getVeMonthBounds(now = new Date()) {
  const todayStr = getVeDateStr(now);
  const [yStr, mStr] = todayStr.split('-');
  const year = Number(yStr);
  const month = Number(mStr); // 1..12
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const firstDayOfMonth = `${yStr}-${mStr}-01`;
  const in60Days = getVeDateStr(new Date(now.getTime() + 60 * 24 * 60 * 60 * 1000));
  const in90Days = getVeDateStr(new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000));
  return { year, month, daysInMonth, firstDayOfMonth, todayStr, in60Days, in90Days };
}

/**
 * Normaliza timestamps de SQLite ('YYYY-MM-DD HH:MM:SS' en UTC) a ISO-8601 con sufijo 'Z'.
 */
export function toUtcIso(value) {
  if (!value) return value;
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s)) {
    return `${s.replace(' ', 'T')}Z`;
  }
  return s;
}

/**
 * Expresión SQLite para extraer la fecha local de Venezuela (UTC-4 fijo todo el año).
 */
export function veDateSql(column) {
  return `date(datetime(${column}, '-4 hours'))`;
}

/**
 * Expresión SQLite para extraer el día del mes en horario de Venezuela (UTC-4).
 */
export function veDaySql(column) {
  return `CAST(strftime('%d', datetime(${column}, '-4 hours')) AS INTEGER)`;
}
