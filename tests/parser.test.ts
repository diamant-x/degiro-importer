import assert from 'node:assert/strict';
import test from 'node:test';
import { detectCsvLanguage, parseCsv } from '../src/parser/csv';
import { mapToActivities } from '../src/parser/mapper';

const headers = {
  en: 'Date,Time,Value date,Product,ISIN,Description,FX,Change,,Balance,,Order Id',
  es: 'Fecha,Hora,Fecha valor,Producto,ISIN,Descripción,Tipo,Variación,,Saldo,,ID Orden',
  nl: 'Datum,Tijd,Valutadatum,Product,ISIN,Omschrijving,FX,Mutatie,,Saldo,,Order Id',
};

function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function csvLine(fields: string[]): string {
  return fields.map(csvField).join(',');
}

function csvRow(
  description: string,
  changeAmount: string,
  orderId: string,
  date = '10-12-2026',
  time = '09:30',
): string {
  return csvLine([
    date,
    time,
    '10-12-2026',
    'Demo, Inc.',
    '',
    description,
    '',
    'EUR',
    changeAmount,
    'EUR',
    '100,00',
    orderId,
  ]);
}

function makeCsv(language: keyof typeof headers, rows: string[]): string {
  return [headers[language], ...rows].join('\n');
}

test('detects Dutch and Spanish headers and defaults unknown headers to English', () => {
  assert.equal(detectCsvLanguage(headers.nl.split(',')), 'nl');
  assert.equal(detectCsvLanguage(headers.es.split(',')), 'es');
  assert.equal(detectCsvLanguage(headers.en.split(',')), 'en');
  assert.equal(detectCsvLanguage(['When', 'Time', 'Value date']), 'en');
});

test('maps Dutch trades and merges their transaction fees', () => {
  const csv = makeCsv('nl', [
    csvRow('Koop 2 Demo, Inc.@12,50 EUR (SYNTHETIC)', '-25,00', 'synthetic-order'),
    csvRow('Transactiekosten', '-1,50', 'synthetic-order'),
  ]);
  const [activity] = mapToActivities(parseCsv(csv));

  assert.equal(activity.activityType, 'BUY');
  assert.equal(activity.quantity, 2);
  assert.equal(activity.unitPrice, 12.5);
  assert.equal(activity.fee, 1.5);
});

test('maps Spanish trades and deposits', () => {
  const csv = makeCsv('es', [
    csvRow('Compra 3 Demo, Inc.@10 EUR (SYNTHETIC)', '-30,00', 'synthetic-order'),
    csvRow('Costes de transacción y/o externos de DEGIRO', '-1,50', 'synthetic-order'),
    csvRow('Ingreso', '20,00', ''),
  ]);
  const activities = mapToActivities(parseCsv(csv));

  assert.equal(activities.find(activity => activity.activityType === 'BUY')?.fee, 1.5);
  assert.equal(activities.filter(activity => activity.activityType === 'DEPOSIT').length, 1);
});

test('maps Spanish transaction descriptions in an English-header statement', () => {
  const csv = makeCsv('en', [
    csvRow('Venta 2 Demo, Inc.@12,50 EUR (SYNTHETIC)', '25,00', 'synthetic-order'),
    csvRow('Costes de transacción y/o externos de DEGIRO', '-1,50', 'synthetic-order'),
    csvRow('Comisión de conectividad con el mercado', '-2,00', ''),
    csvRow('Retirada Cambio de Divisa', '-5,00', ''),
    csvRow('Ingreso Cambio de Divisa', '5,00', ''),
    csvRow('Degiro Cash Sweep Transfer', '5,00', ''),
  ]);
  const activities = mapToActivities(parseCsv(csv));

  assert.equal(activities.filter(activity => activity.activityType === 'SELL').length, 1);
  assert.equal(activities.find(activity => activity.activityType === 'SELL')?.fee, 1.5);
  assert.equal(activities.filter(activity => activity.activityType === 'FEE').length, 1);
  assert.equal(activities.length, 2);
});

test('maps localized standalone taxes and income and skips reversals and internal transfers', () => {
  const csv = makeCsv('es', [
    csvRow('Impuesto sobre transacciones', '-0,75', ''),
    csvRow('Impuesto sobre dividendos', '-1,25', ''),
    csvRow('Impuesto sobre transacciones', '0,75', ''),
    csvRow('Interés', '-0,25', ''),
    csvRow('Withdrawal', '-4,00', ''),
    csvRow('Transferir a su Cuenta de Efectivo en flatexDEGIRO Bank', '-3,00', ''),
  ]);
  const activities = mapToActivities(parseCsv(csv));

  assert.equal(activities.filter(activity => activity.activityType === 'TAX').length, 2);
  assert.equal(activities.filter(activity => activity.activityType === 'INTEREST').length, 1);
  assert.equal(activities.filter(activity => activity.activityType === 'WITHDRAWAL').length, 1);
  assert.equal(activities.length, 4);
});

test('keeps only the first matching withdrawal and ignores positive reversals', () => {
  const csv = makeCsv('en', [
    csvRow('Processed Flatex Withdrawal', '500,00', ''),
    csvRow('flatex Withdrawal', '-500,00', '', '10-12-2026', '09:30'),
    csvRow('Processed Flatex Withdrawal', '-500,00', '', '10-12-2026', '14:10'),
    csvRow('Processed Flatex Withdrawal', '-600,00', '', '10-12-2026', '15:00'),
    csvRow('Processed Flatex Withdrawal', '-500,00', '', '11-12-2026', '09:30'),
  ]);
  const activities = mapToActivities(parseCsv(csv));
  const withdrawals = activities.filter(activity => activity.activityType === 'WITHDRAWAL');

  assert.equal(withdrawals.length, 3);
  assert.deepEqual(withdrawals.map(activity => activity.amount), [500, 600, 500]);
  assert.equal(withdrawals[0].comment, 'flatex Withdrawal Demo, Inc.');
});

test('maps English trade descriptions and parses quoted multiline fields', () => {
  const csv = makeCsv('en', [
    csvRow('Buy 2 Demo, Inc.@12,50 EUR (SYNTHETIC)', '-25,00', 'synthetic-order'),
    csvRow('Transaction costs', '-1,50', 'synthetic-order'),
    csvRow('Buy 1 Demo, Inc.@12,50 EUR\n(SYNTHETIC)', '-12,50', ''),
  ]);
  const rows = parseCsv(csv);
  const activities = mapToActivities(rows);

  assert.equal(rows.length, 3);
  assert.equal(rows[2].description, 'Buy 1 Demo, Inc.@12,50 EUR\n(SYNTHETIC)');
  assert.equal(activities.filter(activity => activity.activityType === 'BUY').length, 1);
  assert.equal(activities[0].fee, 1.5);
});
