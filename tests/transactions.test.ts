import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTransactionsCsv, mapTransactionsToActivities, combineActivities } from '../src/parser/transactions';
import { parseCsv } from '../src/parser/csv';
import { extractUniqueSymbols } from '../src/parser/symbols';

const transactionHeaders = {
  en: 'Date,Time,Product,ISIN,Reference exchange,Venue,Quantity,Price,,Local value,,Value EUR,Exchange rate,AutoFX Fee,Transaction and/or third party fees EUR,Total EUR,Order ID',
  es: 'Fecha,Hora,Producto,ISIN,Bolsa de referencia,Centro de ejecución,Número,Precio,,Valor local,,Valor EUR,Tipo de cambio,Comisión AutoFX,Costes de transacción y/o externos EUR,Total EUR,ID Orden',
};

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function csvLine(fields: string[]): string {
  return fields.map(csvField).join(',');
}

function transactionRow({
  date = '19-11-2026',
  time = '14:50',
  product = 'Synthetic Corp',
  isin = 'US0000000001',
  quantity = '2',
  price = '83,0000',
  localCurrency = 'USD',
  localValue = '-166,00',
  valueEurCurrency = 'EUR',
  valueEur = '-152,65',
  exchangeRate = '1,0874',
  autoFxFee = '-1,25',
  transactionFees = '-2,00',
  totalEur = '-155,90',
  orderId = 'synthetic-order',
}: Partial<Record<string, string>> = {}): string {
  return csvLine([
    date, time, product, isin, 'SYN', 'SYNX', quantity, price,
    localCurrency, localValue, valueEurCurrency, valueEur, exchangeRate,
    autoFxFee, transactionFees, totalEur, orderId,
  ]);
}

function transactionsCsv(language: keyof typeof transactionHeaders, rows: string[]): string {
  return [transactionHeaders[language], ...rows].join('\n');
}

const accountHeaders = 'Date,Time,Value date,Product,ISIN,Description,FX,Change,,Balance,,Order Id';

function accountRow(description: string, amount: string, orderId = ''): string {
  return csvLine([
    '19-11-2026', '14:50', '19-11-2026', 'Synthetic Corp', 'US0000000001',
    description, '', 'EUR', amount, 'EUR', '100,00', orderId,
  ]);
}

test('parses English and Spanish Transactions exports with EUR fee values', () => {
  for (const language of ['en', 'es'] as const) {
    const [row] = parseTransactionsCsv(transactionsCsv(language, [transactionRow()]));
    assert.equal(row.quantity, 2);
    assert.equal(row.localCurrency, 'USD');
    assert.equal(row.localValue, -166);
    assert.equal(row.valueEurCurrency, 'EUR');
    assert.equal(row.valueEur, -152.65);
    assert.equal(row.autoFxFeeEur, 1.25);
    assert.equal(row.transactionFeesEur, 2);
  }
});

test('maps EUR-valued trades to EUR activities while preserving their local quote currency', () => {
  const [activity] = mapTransactionsToActivities(
    parseTransactionsCsv(transactionsCsv('en', [transactionRow({ valueEurCurrency: 'USD' })])),
  );

  assert.equal(activity.activityType, 'BUY');
  assert.equal(activity.quantity, 2);
  assert.equal(activity.currency, 'EUR');
  assert.equal(activity.quoteCcy, 'USD');
  assert.equal(activity.unitPrice, 76.325);
  assert.equal(activity.amount, 152.65);
  assert.equal(activity.fee, 3.25);
  assert.equal(extractUniqueSymbols([activity])[0].currency, 'USD');
});

test('keeps the activity and asset currency consistent across local-currency venues', () => {
  const rows = parseTransactionsCsv(transactionsCsv('en', [
    transactionRow({
      localCurrency: 'USD',
      localValue: '-166,00',
      valueEurCurrency: 'USD',
      valueEur: '-152,65',
    }),
    transactionRow({
      quantity: '-2',
      localCurrency: 'EUR',
      localValue: '152,65',
      valueEur: '152,65',
      autoFxFee: '0,00',
      transactionFees: '0,00',
      totalEur: '152,65',
      orderId: 'other-venue',
    }),
  ]));
  const activities = mapTransactionsToActivities(rows);

  assert.equal(activities.length, 2);
  assert.deepEqual(activities.map(activity => activity.currency), ['EUR', 'EUR']);
  assert.deepEqual(activities.map(activity => activity.quoteCcy), ['USD', 'EUR']);
});

test('aggregates partial fills, ignores non-tradeable product rows, and uses account-only activities', () => {
  const transactionRows = parseTransactionsCsv(transactionsCsv('en', [
    transactionRow({ quantity: '1', localValue: '-83,00', valueEur: '-76,33', autoFxFee: '-1,00', transactionFees: '-1,00' }),
    transactionRow({ quantity: '1', localValue: '-83,00', valueEur: '-76,32', autoFxFee: '-1,00', transactionFees: '-1,00' }),
    transactionRow({
      product: 'Synthetic Corp - NON TRADEABLE',
      quantity: '-2',
      localCurrency: 'EUR',
      localValue: '152,65',
      valueEur: '152,65',
      autoFxFee: '0,00',
      transactionFees: '0,00',
      totalEur: '152,65',
      orderId: '',
    }),
  ]));
  const accountCsv = [
    accountHeaders,
    accountRow('Compra 2 Synthetic Corp@83 USD (US0000000001)', '-166,00', 'synthetic-order'),
    accountRow('Costes de transacción y/o externos de DEGIRO', '-9,99', 'synthetic-order'),
    accountRow('flatex Deposit', '500,00'),
    accountRow('Comisión de conectividad con el mercado', '-2,50'),
    accountRow('Degiro Cash Sweep Transfer', '500,00'),
  ].join('\n');
  const activities = combineActivities(transactionRows, parseCsv(accountCsv));

  assert.equal(activities.length, 3);
  const trade = activities.find(activity => activity.activityType === 'BUY');
  assert.equal(trade?.quantity, 2);
  assert.equal(trade?.amount, 152.65);
  assert.equal(trade?.fee, 4);
  assert.equal(activities.filter(activity => activity.activityType === 'DEPOSIT').length, 1);
  assert.equal(activities.filter(activity => activity.activityType === 'FEE').length, 1);
});
