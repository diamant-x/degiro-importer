import { DeGiroRow, toIsoDate } from './csv';
import type { ActivityImport, ActivityType } from '../types';

// ─── Row classification ───────────────────────────────────────────────────────

type RowKind =
  | 'BUY'
  | 'SELL'
  | 'TRADE_FEE'   // Broker transaction fee merged into the parent trade
  | 'TAX'         // Transaction or withholding tax as a separate activity
  | 'DEPOSIT'
  | 'WITHDRAWAL'
  | 'DIVIDEND'
  | 'INTEREST'
  | 'FEE'         // Standalone fees (service fee, connectivity fee, VAT)
  | 'FX'          // Currency conversion row used only to extract the FX rate
  | 'SKIP';

const MONEY_MARKET_ISIN = 'LU1959429272'; // Morgan Stanley EUR Liquidity Fund
const FLATEX_ISIN = 'NLFLATEXACNT';       // Flatex Euro Bank Account

function normalizeDescription(description: string): string {
  return description
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function classify(row: DeGiroRow): RowKind {
  const d = normalizeDescription(row.description);
  const amount = row.mutatieAmount ?? 0;

  // ── Always skip ────────────────────────────────────────────────────────────

  // Money market fund — daily price ticks, conversions in/out, pure noise
  if (row.isin === MONEY_MARKET_ISIN) return 'SKIP';
  // Flatex bank account representation inside DeGiro
  if (row.isin === FLATEX_ISIN) return 'SKIP';

  // Internal cash transfers between DeGiro and the flatex bank account
  if (
    d.includes('cash sweep transfer')
    || d.includes('overboeking')
    || d.includes('transferir desde su cuenta de efectivo')
    || d.includes('transferir a su cuenta de efectivo')
    || d.includes('transfer from your cash account')
    || d.includes('transfer to your cash account')
  ) return 'SKIP';

  // flatex terugstorting is always the negative reversal side of a withdrawal
  // pair — the actual withdrawal is recorded separately as "Processed Flatex Withdrawal"
  if (d.startsWith('flatex terugstorting')) return 'SKIP';

  // Processed Flatex Withdrawal with a POSITIVE amount is the reversal entry
  // that cancels a previously initiated withdrawal; skip it
  if (d.includes('processed flatex withdrawal') && amount > 0) return 'SKIP';

  // Reservations are temporary holds that pair with a completed deposit
  if (d.startsWith('reservation') || d.startsWith('reserva')) return 'SKIP';

  // ISIN renames generate paired buy+sell rows that net to zero
  if (d.includes('wijziging isin') || d.includes('cambio de isin') || d.includes('isin change')) return 'SKIP';

  // ── FX conversion rows (needed only for USD trade/dividend FX rate) ────────

  if (
    d.startsWith('valuta debitering')
    || d.startsWith('valuta creditering')
    || d.includes('cambio de divisa')
    || d.includes('currency exchange')
  ) return 'FX';

  // ── Trades ────────────────────────────────────────────────────────────────

  if (/^(koop|compra|buy|purchase)\b/.test(d) && parseTradeDescription(row.description)) return 'BUY';
  if (/^(verkoop|venta|sell|sale)\b/.test(d) && parseTradeDescription(row.description)) return 'SELL';

  // ── Fees ──────────────────────────────────────────────────────────────────

  // Per-trade broker fees are merged into their parent trade
  if (
    d.includes('transactiekosten')
    || d.includes('coste de transaccion')
    || d.includes('costes de transaccion')
    || d.includes('transaction cost')
    || d.includes('transaction fee')
    || d.includes('trading fee')
    || d.includes('transaction and/or external fee')
    || d.includes('transaction and/or external cost')
    || d.includes('comision de transaccion')
  ) return 'TRADE_FEE';

  // ── Taxes ─────────────────────────────────────────────────────────────────

  if (
    d.includes('transactiebelasting')
    || d.includes('transaction tax')
    || d.includes('impuesto de transaccion')
    || d.includes('impuesto sobre transaccion')
  ) return 'TAX';
  if (
    d.includes('dividendbelasting')
    || d.includes('dividend tax')
    || d.includes('withholding tax')
    || d.includes('retencion de dividendos')
    || d.includes('impuesto sobre dividendos')
  ) return 'TAX';

  // ── Deposits ─────────────────────────────────────────────────────────────

  if ((d.includes('storting') && !d.includes('terugstorting')) || d.includes('deposit')) return 'DEPOSIT';
  if (d === 'ingreso' || d.startsWith('deposito') || d === 'income') return 'DEPOSIT';

  // ── Withdrawals ───────────────────────────────────────────────────────────

  if (d.includes('processed flatex withdrawal') && amount < 0) return 'WITHDRAWAL';
  if (d.includes('terugstorting') && !d.includes('flatex') && amount < 0) return 'WITHDRAWAL';
  if ((d.includes('withdrawal') || d.includes('retirada') || d.includes('retiro')) && amount < 0) return 'WITHDRAWAL';

  // ── Income ────────────────────────────────────────────────────────────────

  if (d === 'dividend' || d.startsWith('dividend') || d.startsWith('dividendo')) return 'DIVIDEND';

  if (d.includes('flatex interest') || d.includes('flatex interes') || d.startsWith('interes')) return 'INTEREST';

  // ── Standalone fees ───────────────────────────────────────────────────────

  if (
    d.includes('aansluitingskosten')
    || d.includes('market connectivity fee')
    || d.includes('market connectivity commission')
    || d.includes('comision de conectividad')
  ) return 'FEE';
  if (d.includes('service-fee') || d.includes('service fee') || d.includes('comision de servicio')) return 'FEE';
  if (d.includes('b.t.w') || /\b(vat|iva)\b/.test(d)) return 'FEE';

  return 'SKIP';
}

// ─── Trade description parsing ────────────────────────────────────────────────

interface TradeInfo {
  quantity: number;
  price: number;
  currency: string;
}

/**
 * Extract quantity, price and currency from a trade description.
 * The product name may appear between the quantity and unit price.
 */
function parseTradeDescription(desc: string): TradeInfo | null {
  const m = desc.match(/^(?:koop|compra|buy|purchase|verkoop|venta|sell|sale)\s+([\d.,]+)\s+.*?@\s*([\d.,]+)\s+([a-z]{3})\b/i);
  if (!m) return null;
  const quantity = parseFloat(m[1].replace(/\./g, '').replace(',', '.'));
  const price = parseFloat(m[2].replace(/\./g, '').replace(',', '.'));
  if (!Number.isFinite(quantity) || !Number.isFinite(price)) return null;
  return {
    quantity,
    price,
    currency: m[3].toUpperCase(),
  };
}

// ─── Activity builders ────────────────────────────────────────────────────────

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function cashSymbol(currency: string): string {
  return `$CASH-${currency}`;
}

function rowComment(description: string, product: string): string {
  return [description, product].filter(Boolean).join(' ');
}

type ActivityPartial = Partial<ActivityImport> & { activityType: ActivityType };

function makeActivity(partial: ActivityPartial): ActivityImport {
  return {
    accountId: '',    // ImporterPage injects the selected accountId before import
    isDraft: false,
    isValid: true,
    errors: {},
    warnings: {},
    ...partial,
  };
}

// ─── Order group processing ───────────────────────────────────────────────────

function processOrderGroup(rows: DeGiroRow[]): ActivityImport[] {
  const result: ActivityImport[] = [];

  const tradeRows = rows.filter(r => { const k = classify(r); return k === 'BUY' || k === 'SELL'; });
  const feeRows   = rows.filter(r => classify(r) === 'TRADE_FEE');
  // Only include tax rows where money actually left (negative amount).
  // Positive transaction-tax rows are reversals that net to zero.
  const taxRows   = rows.filter(r => classify(r) === 'TAX' && (r.mutatieAmount ?? 0) < 0);
  const fxRows    = rows.filter(r => classify(r) === 'FX');

  if (tradeRows.length === 0) return result;

  const firstTrade = tradeRows[0];
  const tradeKind  = classify(firstTrade) as 'BUY' | 'SELL';
  const isin       = firstTrade.isin;
  const product    = firstTrade.product;
  const symbol     = isin || product;

  // Aggregate partial fills: sum quantities, compute weighted-average price
  let totalQty    = 0;
  let totalAmount = 0;
  let currency    = 'EUR';

  for (const row of tradeRows) {
    const info = parseTradeDescription(row.description);
    if (!info) continue;
    totalQty    += info.quantity;
    totalAmount += Math.abs(row.mutatieAmount ?? 0);
    currency     = info.currency;
  }

  if (totalQty === 0) return result;

  const unitPrice = totalAmount / totalQty;

  // Sum broker fees (always EUR; convert to trade currency for USD trades)
  let totalFee = feeRows.reduce((s, r) => s + Math.abs(r.mutatieAmount ?? 0), 0);

  if (currency !== 'EUR' && feeRows.some(r => r.mutatieCurrency === 'EUR')) {
    // The currency-conversion credit row carries the rate as "USD per EUR".
    const fxRow = fxRows.find(r => r.fx !== null && r.fx > 0);
    if (fxRow?.fx) {
      totalFee = totalFee * fxRow.fx; // convert EUR fee → trade currency
    }
  }

  result.push(makeActivity({
    date:         toIsoDate(firstTrade.date, firstTrade.time),
    isin:         isin || undefined,
    symbol,
    symbolName:   product || undefined,
    quantity:     totalQty,
    activityType: tradeKind as ActivityType,
    unitPrice:    round3(unitPrice),
    currency,
    fee:          round2(totalFee),
    amount:       round2(totalAmount),
    isValid:      !!symbol,
    errors:       symbol ? {} : { symbol: ['No symbol found for this trade'] },
    comment:      rowComment(tradeRows.map(r => r.description).join(' | '), firstTrade.product),
  }));

  // Separate TAX activity for each French FTT charge (only negative = paid)
  for (const taxRow of taxRows) {
    const taxAmt = Math.abs(taxRow.mutatieAmount ?? 0);
    if (taxAmt === 0) continue;

    result.push(makeActivity({
      date:         toIsoDate(taxRow.date, taxRow.time),
      isin:         taxRow.isin || undefined,
      symbol:       taxRow.isin || taxRow.product || cashSymbol(taxRow.mutatieCurrency || 'EUR'),
      symbolName:   taxRow.product || undefined,
      quantity:     1,
      activityType: 'TAX',
      unitPrice:    taxAmt,
      currency:     taxRow.mutatieCurrency || 'EUR',
      fee:          0,
      amount:       taxAmt,
      comment:      rowComment(taxRow.description, taxRow.product),
    }));
  }

  return result;
}

// ─── Standalone row processing ────────────────────────────────────────────────

function processStandaloneRow(row: DeGiroRow): ActivityImport | null {
  const kind     = classify(row);
  const rawAmt   = row.mutatieAmount ?? 0;
  const absAmt   = Math.abs(rawAmt);
  const currency = row.mutatieCurrency || 'EUR';
  const date     = toIsoDate(row.date, row.time);

  // Skip zero-amount rows (e.g. "Flatex Interest Income 0.00")
  if (absAmt === 0) return null;

  switch (kind) {
    case 'DEPOSIT':
      return makeActivity({
        date, symbol: cashSymbol(currency), quantity: 1,
        activityType: 'DEPOSIT', unitPrice: absAmt, currency, fee: 0, amount: absAmt,
        comment: rowComment(row.description, row.product),
      });

    case 'WITHDRAWAL':
      return makeActivity({
        date, symbol: cashSymbol(currency), quantity: 1,
        activityType: 'WITHDRAWAL', unitPrice: absAmt, currency, fee: 0, amount: absAmt,
        comment: rowComment(row.description, row.product),
      });

    case 'DIVIDEND': {
      const symbol = row.isin || row.product;
      if (!symbol) return null;
      return makeActivity({
        date, isin: row.isin || undefined, symbol, symbolName: row.product || undefined, quantity: 1,
        activityType: 'DIVIDEND', unitPrice: absAmt, currency, fee: 0, amount: absAmt,
        isValid: !!row.isin,
        errors:  row.isin ? {} : { symbol: ['No ISIN — set symbol manually'] },
        comment: rowComment(row.description, row.product),
      });
    }

    case 'INTEREST':
      // Negative interest = DeGiro charging you (e.g. "Flatex Interest -0.89")
      return makeActivity({
        date, symbol: cashSymbol(currency), quantity: 1,
        activityType: 'INTEREST', unitPrice: absAmt, currency, fee: 0, amount: absAmt,
        warnings: rawAmt < 0 ? { amount: ['Negative interest — DeGiro charged you'] } : {},
        comment: rowComment(row.description, row.product),
      });

    case 'FEE':
      return makeActivity({
        date, symbol: cashSymbol(currency), quantity: 1,
        activityType: 'FEE', unitPrice: absAmt, currency, fee: 0, amount: absAmt,
        comment: rowComment(row.description, row.product),
      });

    case 'TAX':
      // Only import negative tax (money paid); positive = reversal, skip
      if (rawAmt >= 0) return null;
      return makeActivity({
        date,
        isin:         row.isin || undefined,
        symbol:       row.isin || row.product || cashSymbol(currency),
        symbolName:   row.product || undefined,
        quantity:     1,
        activityType: 'TAX',
        unitPrice:    absAmt,
        currency,
        fee:          0,
        amount:       absAmt,
        comment:      row.description,
      });

    default:
      return null;
  }
}

// ─── Main entry point ─────────────────────────────────────────────────────────

/**
 * Convert an array of raw DeGiro rows (from parseCsv) into Wealthfolio
 * ActivityImport objects.
 *
 * Rules applied:
 * - Rows belonging to the same Order Id are aggregated into one activity
 *   (partial fills are summed; weighted-average price is used)
 * - Localized transaction-fee rows are merged into the parent trade's fee field
 * - Transaction taxes become separate TAX activities
 * - Cash sweep rows, money market fund rows, ISIN renames, and FX conversion
 *   rows are silently discarded
 */
export function mapToActivities(rows: DeGiroRow[]): ActivityImport[] {
  const result: ActivityImport[] = [];

  // Bucket rows by Order Id
  const orderGroups = new Map<string, DeGiroRow[]>();
  const standalone: DeGiroRow[] = [];

  for (const row of rows) {
    const kind = classify(row);
    if (kind === 'SKIP') continue;

    if (row.orderId) {
      const bucket = orderGroups.get(row.orderId) ?? [];
      bucket.push(row);
      orderGroups.set(row.orderId, bucket);
    } else {
      standalone.push(row);
    }
  }

  for (const group of orderGroups.values()) {
    result.push(...processOrderGroup(group));
  }

  const seenWithdrawals = new Set<string>();
  for (const row of standalone) {
    const activity = processStandaloneRow(row);
    if (!activity) continue;

    if (activity.activityType === 'WITHDRAWAL') {
      const key = [
        row.date,
        row.mutatieCurrency || 'EUR',
        round2(Math.abs(row.mutatieAmount ?? 0)),
      ].join('|');
      if (seenWithdrawals.has(key)) continue;
      seenWithdrawals.add(key);
    }

    result.push(activity);
  }

  // Sort chronologically so the review table is easy to scan
  return result.sort((a, b) =>
    String(a.date ?? '').localeCompare(String(b.date ?? '')),
  );
}
