import https from 'https';
import { VE_TIMEZONE, getVeDateStr } from './veTime.js';

export const API_BCV_PI_URL = 'https://api-bcv-pi.vercel.app/api/tasa/usd';
export const DOLAR_API_URL = 'https://ve.dolarapi.com/v1/dolares/oficial';
export const BCV_DIRECT_URL = 'https://www.bcv.org.ve/';

const WEEKDAYS_ES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MONTHS_ES = {
  enero: '01',
  febrero: '02',
  marzo: '03',
  abril: '04',
  mayo: '05',
  junio: '06',
  julio: '07',
  agosto: '08',
  septiembre: '09',
  octubre: '10',
  noviembre: '11',
  diciembre: '12'
};

/**
 * Extrae YYYY-MM-DD conservando la fecha calendario declarada en ISO o texto en español.
 */
export function extractValueDateIso(rawDate) {
  if (!rawDate) return '';
  const text = String(rawDate).trim();
  const isoMatch = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];

  const esMatch = text.toLowerCase().match(/(\d{1,2})\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\s+(\d{4})/i);
  if (esMatch) {
    const day = esMatch[1].padStart(2, '0');
    const month = MONTHS_ES[esMatch[2].toLowerCase()];
    const year = esMatch[3];
    if (month) return `${year}-${month}-${day}`;
  }

  const parsed = new Date(text);
  if (!isNaN(parsed.getTime())) {
    return getVeDateStr(parsed);
  }
  return '';
}

export function getSpanishWeekdayFromIso(isoDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate || '')) return '';
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return WEEKDAYS_ES[dt.getUTCDay()] || '';
}

export function formatBcvDateLabel(valueDateIso, fallbackRaw = '') {
  if (valueDateIso) {
    const weekday = getSpanishWeekdayFromIso(valueDateIso);
    return weekday ? `${valueDateIso} (${weekday})` : valueDateIso;
  }
  return fallbackRaw ? String(fallbackRaw).trim() : getVeDateStr();
}

export function parseVenezuelanRate(rawText) {
  if (!rawText) return NaN;
  const cleaned = String(rawText).trim();
  const normalized = cleaned.includes(',')
    ? cleaned.replace(/\./g, '').replace(',', '.')
    : cleaned;
  return parseFloat(normalized);
}

/**
 * Parsea el HTML oficial del BCV extrayendo tasa USD y Fecha Valor (ej. Lunes cuando se publica el viernes).
 */
export function parseBcvHtml(html) {
  if (!html || typeof html !== 'string') return null;
  const rateMatch = html.match(/id=["']dolar["'][\s\S]*?<strong[^>]*>\s*([\d.,]+)\s*<\/strong>/i);
  if (!rateMatch) return null;

  const exactRate = parseVenezuelanRate(rateMatch[1]);
  if (!exactRate || isNaN(exactRate) || exactRate <= 0) return null;

  const dateTagMatch = html.match(/<span[^>]*class=["'][^"']*date-display-single[^"']*["'][^>]*>([^<]+)<\/span>/i);
  const fullTag = dateTagMatch ? dateTagMatch[0] : '';
  const contentAttrMatch = fullTag.match(/content=["']([^"']+)["']/i);
  const visibleDate = dateTagMatch ? dateTagMatch[1].replace(/\s+/g, ' ').trim() : '';

  const valueDateIso = extractValueDateIso(contentAttrMatch ? contentAttrMatch[1] : visibleDate);

  return {
    rate: Number(exactRate.toFixed(2)),
    exact_rate: exactRate,
    value_date: valueDateIso,
    date: formatBcvDateLabel(valueDateIso, visibleDate),
    source: 'BCV Oficial Directo (bcv.org.ve)',
    priority: 1
  };
}

export async function fetchFromApiBcvPi() {
  try {
    const res = await fetch(API_BCV_PI_URL, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const data = await res.json();
    const exactRate = Number(data?.valor?.valor_num);
    const rawDate = data?.fecha_iso || data?.fecha || '';
    if (!exactRate || isNaN(exactRate) || exactRate <= 0) return null;

    const valueDateIso = extractValueDateIso(rawDate);
    return {
      rate: Number(exactRate.toFixed(2)),
      exact_rate: exactRate,
      value_date: valueDateIso,
      date: formatBcvDateLabel(valueDateIso, rawDate),
      source: 'API BCV (api-bcv-pi)',
      priority: 2
    };
  } catch (err) {
    console.warn('[BCV Sync] Proveedor primario Guardián (api-bcv-pi) no disponible:', err.message);
    return null;
  }
}

export function fetchFromBcvDirect() {
  return new Promise((resolve) => {
    try {
      const req = https.get(
        BCV_DIRECT_URL,
        {
          rejectUnauthorized: false,
          timeout: 8000,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'es-VE,es;q=0.9'
          }
        },
        (res) => {
          let html = '';
          res.on('data', (chunk) => { html += chunk; });
          res.on('end', () => resolve(parseBcvHtml(html)));
        }
      );
      req.on('error', (err) => {
        console.warn('[BCV Sync] Scraping directo bcv.org.ve falló:', err.message);
        resolve(null);
      });
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
    } catch (err) {
      console.warn('[BCV Sync] Error scraping directo BCV:', err.message);
      resolve(null);
    }
  });
}

export async function fetchFromDolarApi() {
  try {
    const res = await fetch(DOLAR_API_URL, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const data = await res.json();
    const exactRate = Number(data?.promedio);
    if (!exactRate || isNaN(exactRate) || exactRate <= 0) return null;

    const rawDate = data?.fechaActualizacion || '';
    const valueDateIso = extractValueDateIso(rawDate);
    return {
      rate: Number(exactRate.toFixed(2)),
      exact_rate: exactRate,
      value_date: valueDateIso,
      date: formatBcvDateLabel(valueDateIso, rawDate),
      source: 'DolarAPI (Respaldo BCV)',
      priority: 3
    };
  } catch (err) {
    console.warn('[BCV Sync] Proveedor respaldo DolarAPI no disponible:', err.message);
    return null;
  }
}

/**
 * Selecciona la tasa válida con la Fecha Valor más reciente (clave los viernes tarde
 * cuando el BCV publica la tasa del lunes antes de que DolarAPI la replique).
 */
export function selectNewestBcvCandidate(candidates) {
  const valid = (candidates || []).filter((c) => c && Number(c.rate) > 0);
  if (valid.length === 0) return null;

  return valid.slice().sort((a, b) => {
    const dateA = a.value_date || '';
    const dateB = b.value_date || '';
    if (dateA !== dateB) return dateB.localeCompare(dateA);
    return (a.priority || 99) - (b.priority || 99);
  })[0];
}

export async function fetchBcvRateOnline() {
  // Consultamos en paralelo el Portal Oficial del BCV (con User-Agent) y api-bcv-pi (primario de Guardián)
  const [bcvDirectRes, apiBcvPiRes] = await Promise.allSettled([
    fetchFromBcvDirect(),
    fetchFromApiBcvPi()
  ]);

  const primaryWinner = selectNewestBcvCandidate([
    bcvDirectRes.status === 'fulfilled' ? bcvDirectRes.value : null,
    apiBcvPiRes.status === 'fulfilled' ? apiBcvPiRes.value : null
  ]);
  if (primaryWinner) return primaryWinner;

  // Respaldo secundario (igual que Guardián): DolarAPI
  return await fetchFromDolarApi();
}

export function getVeClockParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: VE_TIMEZONE,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(now);

  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }

  const hour = Number(map.hour) % 24;
  const minute = Number(map.minute);
  const dateStr = `${map.year}-${map.month}-${map.day}`;
  const weekday = map.weekday; // 'Mon'..'Sun'
  const isWeekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(weekday);

  return {
    weekday,
    isWeekday,
    isFriday: weekday === 'Fri',
    hour,
    minute,
    dateStr,
    minuteKey: `${dateStr} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  };
}

/**
 * Replica exactamente los cron jobs de Guardián en America/Caracas (8 AM diario, 6 PM y 7 PM lun-vie)
 * más sondeo rápido cada 5 min entre 4:30 PM y 7:30 PM lun-vie (cuando el BCV publica los viernes la del lunes)
 * y respaldo cada 30 min el resto del día.
 */
export function shouldRunScheduledBcvSync(clock, lastRunMinuteKey, lastSyncAtMs, nowMs) {
  if (clock.minuteKey === lastRunMinuteKey) return false;

  const totalMinutes = clock.hour * 60 + clock.minute;
  const inPublicationWindow = clock.isWeekday && totalMinutes >= (16 * 60 + 30) && totalMinutes <= (19 * 60 + 30);

  // Horarios exactos de Guardián: 08:00 AM diario, 18:00 y 19:00 Lunes a Viernes (America/Caracas)
  const isGuardianCronSlot =
    (clock.hour === 8 && clock.minute === 0) ||
    (clock.isWeekday && (clock.hour === 18 || clock.hour === 19) && clock.minute === 0);

  if (isGuardianCronSlot) return true;
  if (inPublicationWindow && clock.minute % 5 === 0) return true;
  if (!lastSyncAtMs || (nowMs - lastSyncAtMs) >= 30 * 60 * 1000) return true;

  return false;
}

export function startBcvScheduler(syncFn) {
  let lastRunMinuteKey = '';
  let lastSyncAtMs = 0;

  // Arranque inicial 3 segundos después de iniciar el servidor
  setTimeout(async () => {
    lastSyncAtMs = Date.now();
    lastRunMinuteKey = getVeClockParts(new Date(lastSyncAtMs)).minuteKey;
    await syncFn(false);
  }, 3000);

  // Tick cada 60 segundos evaluando reloj oficial America/Caracas
  return setInterval(async () => {
    const nowMs = Date.now();
    const clock = getVeClockParts(new Date(nowMs));
    if (shouldRunScheduledBcvSync(clock, lastRunMinuteKey, lastSyncAtMs, nowMs)) {
      lastRunMinuteKey = clock.minuteKey;
      lastSyncAtMs = nowMs;
      await syncFn(false);
    }
  }, 60 * 1000);
}
