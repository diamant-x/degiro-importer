import { parseCsvRecords, parseEuropeanAmount, toIsoDate } from './csv';
import type { ActivityImport, ActivityType } from '../types';
import type { DeGiroRow } from './csv';
import { mapToActivities } from './mapper';

type TransactionField =
  | 'date'
  | 'time'
  | 'product'
  | 'isin'
  | 'referenceExchange'
  | 'venue'
  | 'quantity'
  | 'price'
  | 'localValue'
  | 'valueEur'
  | 'exchangeRate'
  | 'autoFxFee'
  | 'transactionFees'
  | 'totalEur'
  | 'orderId';

const HEADER_ALIASES: Record<TransactionField, string[]> = {
  date: ['date', 'fecha'],
  time: ['time', 'hora'],
  product: ['product', 'producto'],
  isin: ['isin'],
  referenceExchange: ['reference exchange', 'bolsa de referencia'],
  venue: ['venue', 'centro de ejecucion'],
  quantity: ['quantity', 'numero'],
  price: ['price', 'precio'],
  localValue: ['local value', 'valor local'],
  valueEur: ['value eur', 'valor eur'],
  exchangeRate: ['exchange rate', 'tipo de cambio'],
  autoFxFee: ['autofx fee', 'comision autofx'],
  transactionFees: [
    'transaction and/or third party fees eur',
    'costes de transaccion y/o externos eur',
  ],
  totalEur: ['total eur'],
  orderId: ['order id', 'id orden'],
};

function normalizeHeader(header: string): string {
  return header
    .replace(/^\uFEFF/, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function findColumn(headers: string[], field: TransactionField): number {
  const aliases = new Set(HEADER_ALIASES[field]);
  return headers.findIndex(header => aliases.has(normalizeHeader(header)));
}

export interface DeGiroTransaction {
  date: string;
  time: string;
  product: string;
  isin: string;
  referenceExchange: string;
  venue: string;
  quantity: number;
  price: number;
  localCurrency: string;
  localValue: number;
  valueEurCurrency: string;
  valueEur: number;
  exchangeRate: number | null;
  autoFxFeeEur: number;
  transactionFeesEur: number;
  totalEur: number | null;
  orderId: string;
}

export function parseTransactionsCsv(content: string): DeGiroTransaction[] {
  const records = parseCsvRecords(content);
  const headers = records[0] ?? [];
  const columns = Object.fromEntries(
    (Object.keys(HEADER_ALIASES) as TransactionField[]).map(field => [field, findColumn(headers, field)]),
  ) as Record<TransactionField, number>;

  const required: TransactionField[] = [
    'date',
    'time',
    'product',
    'isin',
    'quantity',
    'price',
    'localValue',
    'valueEur',
  ];
  const missing = required.filter(field => columns[field] < 0);
  if (missing.length > 0) {
    throw new Error(`Not a supported DeGiro Transactions CSV; missing columns: ${missing.join(', ')}`);
  }

  const get = (fields: string[], field: TransactionField) => fields[columns[field]]?.trim() ?? '';
  const rows: DeGiroTransaction[] = [];

  for (const [index, fields] of records.slice(1).entries()) {
    const date = get(fields, 'date');
    if (!date) continue;

    const quantity = parseEuropeanAmount(get(fields, 'quantity'));
    const price = parseEuropeanAmount(get(fields, 'price'));
    const localValue = parseEuropeanAmount(get(fields, 'localValue'));
    const valueEur = parseEuropeanAmount(get(fields, 'valueEur'));
    if (quantity === null || price === null || localValue === null || valueEur === null) {
      throw new Error(`Invalid numeric value in Transactions CSV row ${index + 2}`);
    }

    const localValueColumn = columns.localValue;
    const valueEurColumn = columns.valueEur;
    const localCurrency = fields[localValueColumn - 1]?.trim() ?? '';
    const valueEurCurrency = fields[valueEurColumn - 1]?.trim() ?? '';
    if (!localCurrency || !valueEurCurrency) {
      throw new Error(`Missing currency in Transactions CSV row ${index + 2}`);
    }

    rows.push({
      date,
      time: get(fields, 'time'),
      product: get(fields, 'product'),
      isin: get(fields, 'isin'),
      referenceExchange: get(fields, 'referenceExchange'),
      venue: get(fields, 'venue'),
      quantity,
      price,
      localCurrency,
      localValue,
      valueEurCurrency,
      valueEur,
      exchangeRate: parseEuropeanAmount(get(fields, 'exchangeRate')),
      autoFxFeeEur: Math.abs(parseEuropeanAmount(get(fields, 'autoFxFee')) ?? 0),
      transactionFeesEur: Math.abs(parseEuropeanAmount(get(fields, 'transactionFees')) ?? 0),
      totalEur: parseEuropeanAmount(get(fields, 'totalEur')),
      orderId: get(fields, 'orderId'),
    });
  }

  return rows;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function isNonTradeableProduct(product: string): boolean {
  return product.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().includes('non tradeable');
}

function makeTrade(rows: DeGiroTransaction[]): ActivityImport {
  const first = rows[0];
  const quantity = rows.reduce((sum, row) => sum + Math.abs(row.quantity), 0);
  const amountEur = rows.reduce((sum, row) => sum + Math.abs(row.valueEur), 0);
  const feeEur = rows.reduce((sum, row) => sum + row.autoFxFeeEur + row.transactionFeesEur, 0);
  const symbol = first.isin || first.product;
  const activityType: ActivityType = first.quantity > 0 ? 'BUY' : 'SELL';

  return {
    accountId: '',
    date: toIsoDate(first.date, first.time || '00:00'),
    isin: first.isin || undefined,
    symbol,
    symbolName: first.product || undefined,
    quantity,
    activityType,
    unitPrice: round3(amountEur / quantity),
    currency: first.valueEurCurrency,
    quoteCcy: first.valueEurCurrency,
    fee: round2(feeEur),
    amount: round2(amountEur),
    isValid: !!symbol,
    isDraft: false,
    errors: symbol ? {} : { symbol: ['No symbol found for this trade'] },
    warnings: {},
    comment: rows.map(row => `${row.quantity > 0 ? 'Buy' : 'Sell'} ${row.product}`).join(' | '),
  };
}

export function mapTransactionsToActivities(rows: DeGiroTransaction[]): ActivityImport[] {
  const groups = new Map<string, DeGiroTransaction[]>();
  const result: ActivityImport[] = [];

  for (const row of rows) {
    if (!row.quantity || !row.isin || isNonTradeableProduct(row.product)) continue;
    if (row.orderId) {
      const group = groups.get(row.orderId) ?? [];
      group.push(row);
      groups.set(row.orderId, group);
    } else {
      result.push(makeTrade([row]));
    }
  }

  for (const group of groups.values()) {
    result.push(makeTrade(group));
  }

  return result.sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')));
}

export function combineActivities(
  transactionRows: DeGiroTransaction[],
  accountRows: DeGiroRow[],
): ActivityImport[] {
  const activities = mapTransactionsToActivities(transactionRows);
  const supplemental = mapToActivities(accountRows).filter(activity =>
    activity.activityType !== 'BUY' && activity.activityType !== 'SELL',
  );
  return [...activities, ...supplemental].sort((a, b) =>
    String(a.date ?? '').localeCompare(String(b.date ?? '')),
  );
}
