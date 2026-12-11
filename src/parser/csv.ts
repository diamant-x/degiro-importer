/**
 * DeGiro CSV parser.
 *
 * The exported account statement has 12 actual columns despite only 10 named
 * headers — both the change and balance amounts have a currency column before
 * the amount column.
 *
 * Numbers use European locale: comma as decimal separator, period as thousands.
 * Dates are DD-MM-YYYY.
 */

export type DeGiroLanguage = 'en' | 'es' | 'nl';

type HeaderField =
  | 'date'
  | 'time'
  | 'valueDate'
  | 'product'
  | 'isin'
  | 'description'
  | 'fx'
  | 'change'
  | 'balance'
  | 'orderId';

const LANGUAGE_HEADER_LABELS: Record<DeGiroLanguage, Partial<Record<HeaderField, string>>> = {
  en: {
    date: 'date',
    time: 'time',
    valueDate: 'value date',
    description: 'description',
    change: 'change',
    balance: 'balance',
    orderId: 'order id',
  },
  es: {
    date: 'fecha',
    time: 'hora',
    valueDate: 'fecha valor',
    description: 'descripcion',
    change: 'variacion',
    balance: 'saldo',
    orderId: 'id orden',
  },
  nl: {
    date: 'datum',
    time: 'tijd',
    valueDate: 'valutadatum',
    description: 'omschrijving',
    change: 'mutatie',
    balance: 'saldo',
    orderId: 'order id',
  },
};

const HEADER_ALIASES: Record<HeaderField, string[]> = {
  date: ['date', 'datum', 'fecha'],
  time: ['time', 'tijd', 'hora'],
  valueDate: ['value date', 'valutadatum', 'fecha valor'],
  product: ['product', 'producto'],
  isin: ['isin'],
  description: ['description', 'omschrijving', 'descripcion'],
  fx: ['fx', 'tipo'],
  change: ['change', 'mutatie', 'variacion'],
  balance: ['balance', 'saldo'],
  orderId: ['order id', 'id orden'],
};

const FALLBACK_COLUMN_INDEX: Record<HeaderField, number> = {
  date: 0,
  time: 1,
  valueDate: 2,
  product: 3,
  isin: 4,
  description: 5,
  fx: 6,
  change: 7,
  balance: 9,
  orderId: 11,
};

export interface DeGiroRow {
  date: string;            // DD-MM-YYYY as-is; convert with toIsoDate()
  time: string;            // HH:MM
  valueDate: string;
  product: string;
  isin: string;
  description: string;
  fx: number | null;       // FX rate (e.g. 1.0857 = USD per EUR)
  mutatieCurrency: string; // EUR, USD, …
  mutatieAmount: number | null;
  saldoCurrency: string;
  saldoAmount: number | null;
  orderId: string;
}

/** Parse a European-formatted number string ("1.234,56" → 1234.56). */
export function parseEuropeanAmount(s: string): number | null {
  const trimmed = s.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/\./g, '').replace(',', '.');
  const n = parseFloat(cleaned);
  return isNaN(n) ? null : n;
}

function normalizeHeader(header: string): string {
  return header
    .replace(/^\uFEFF/, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

/** Detect the header locale; unknown headers use the English format by default. */
export function detectCsvLanguage(headers: string[]): DeGiroLanguage {
  const normalized = headers.map(normalizeHeader);
  if (normalized.includes('datum') || normalized.includes('tijd')) return 'nl';
  if (normalized.includes('fecha') || normalized.includes('hora')) return 'es';
  return 'en';
}

function findColumnIndex(
  headers: string[],
  language: DeGiroLanguage,
  field: HeaderField,
): number {
  const preferred = LANGUAGE_HEADER_LABELS[language][field];
  const preferredIndex = preferred
    ? headers.findIndex(header => normalizeHeader(header) === preferred)
    : -1;
  if (preferredIndex >= 0) return preferredIndex;

  const aliases = new Set(HEADER_ALIASES[field]);
  const index = headers.findIndex(header => aliases.has(normalizeHeader(header)));
  return index < 0 ? FALLBACK_COLUMN_INDEX[field] : index;
}

export function parseCsvRecords(content: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];

    if (ch === '"') {
      if (inQuotes && content[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      record.push(field);
      field = '';
    } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      record.push(field);
      if (record.some(value => value.trim())) records.push(record);
      record = [];
      field = '';
      if (ch === '\r' && content[i + 1] === '\n') i++;
    } else {
      field += ch;
    }
  }

  record.push(field);
  if (record.some(value => value.trim())) records.push(record);
  return records;
}

/** Parse the full CSV file content into structured rows. */
export function parseCsv(content: string): DeGiroRow[] {
  const records = parseCsvRecords(content);
  const headers = records[0] ?? [];
  const language = detectCsvLanguage(headers);
  const columnIndex = (field: HeaderField) => findColumnIndex(headers, language, field);
  const columns = {
    date: columnIndex('date'),
    time: columnIndex('time'),
    valueDate: columnIndex('valueDate'),
    product: columnIndex('product'),
    isin: columnIndex('isin'),
    description: columnIndex('description'),
    fx: columnIndex('fx'),
    change: columnIndex('change'),
    balance: columnIndex('balance'),
    orderId: columnIndex('orderId'),
  };
  const rows: DeGiroRow[] = [];

  for (const fields of records.slice(1)) {
    const get = (index: number) => (fields[index] ?? '').trim();
    if (fields.length <= columns.balance + 1 || !get(columns.date)) continue;

    rows.push({
      date: get(columns.date),
      time: get(columns.time),
      valueDate: get(columns.valueDate),
      product: get(columns.product),
      isin: get(columns.isin),
      description: get(columns.description),
      fx: parseEuropeanAmount(get(columns.fx)),
      mutatieCurrency: get(columns.change),
      mutatieAmount: parseEuropeanAmount(get(columns.change + 1)),
      saldoCurrency: get(columns.balance),
      saldoAmount: parseEuropeanAmount(get(columns.balance + 1)),
      orderId: get(columns.orderId),
    });
  }

  return rows;
}

/** Convert "DD-MM-YYYY" + "HH:MM" to an ISO 8601 datetime string in Europe/Amsterdam time. */
export function toIsoDate(ddmmyyyy: string, time: string): string {
  const [d, m, y] = ddmmyyyy.split('-');
  const datePart = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;

  // Determine CET (+01:00) vs CEST (+02:00) for this date by checking what
  // hour noon-UTC maps to in Amsterdam — avoids hardcoding DST rules.
  const noonUtc = new Date(`${datePart}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Europe/Amsterdam',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(noonUtc);
  const localHour = parseInt(parts.find(p => p.type === 'hour')!.value, 10);
  const tz = `+${String(localHour - 12).padStart(2, '0')}:00`;

  return `${datePart}T${time}:00${tz}`;
}
