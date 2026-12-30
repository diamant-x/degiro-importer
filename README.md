# DeGiro Importer for Wealthfolio

A [Wealthfolio](https://wealthfolio.app) addon that combines DeGiro Transactions
history and Account statement CSV exports into Wealthfolio activities.

---

## Features

- Imports **buys, sells, dividends, deposits, withdrawals, fees, and taxes**
- Supports Dutch, Spanish, and English DeGiro CSV headers and transaction descriptions
- Uses Transactions history as the source for trades and EUR fees; adds standalone
  activities found only in the Account statement
- Uses English as the fallback header format; descriptions are recognized independently
- Handles European-formatted numbers and `DD-MM-YYYY` dates
- Aggregates **partial fills** by Order ID with weighted-average price
- Merges broker **transaction fees** into the parent trade
- Skips noise: cash sweeps, money market fund ticks, ISIN renames
- **Symbol mapping step**: auto-searches each ISIN via your configured market
  data provider and asks you to confirm the ticker before importing
- Timestamps interpreted as **Europe/Madrid** time (CET / CEST)
- Saves ticker mappings per account so repeat imports skip the confirmation step

---

## Installation

Requires **Wealthfolio 3.6.2 or newer**. Use release 1.0.x for older versions.

1. Download the latest `degiro-importer.zip` from
   [Releases](../../releases/latest).
2. Open Wealthfolio → **Settings → Addons → Install from file**.
3. Select the downloaded zip.

---

## Usage

**Export from DeGiro**

1. Log in to DeGiro.
2. Export the **Transactions** history and **Account statement** as CSV files
   for the same date range.

**Import into Wealthfolio**

1. Open the **DeGiro Importer** addon from the Wealthfolio sidebar.
2. Upload both CSV files: Transactions history and Account statement.
3. On the **Map symbols** step, review the auto-suggested ticker for each ISIN.
   - A single unambiguous match is confirmed automatically.
   - Multiple matches show a suggestion chip — click **✓** to accept or **✕**
     to skip (the ISIN will import as a custom asset).
   - Use **Accept all** to confirm all pending suggestions at once.
   - You can also type a ticker manually in the search box.
4. On the **Review activities** step, select the destination account.
5. Click **Import**.

---

## Supported transaction types

| Wealthfolio type | Dutch description | Spanish description | English description |
|---|---|---|---|
| BUY | `Koop N ... @ P CCY` | `Compra N ... @ P CCY` | `Buy N ... @ P CCY` |
| SELL | `Verkoop N ... @ P CCY` | `Venta N ... @ P CCY` | `Sell N ... @ P CCY` |
| Trade fee | `Transactiekosten` | `Costes de transacción` | `Transaction costs` |
| TAX | `Transactiebelasting` / `Dividendbelasting` | `Impuesto sobre transacciones` / `Retención de dividendos` | `Transaction tax` / `Withholding tax` |
| DEPOSIT | `Storting` | `Ingreso` / `Depósito` | `Deposit` / `Income` |
| WITHDRAWAL | `Processed Flatex Withdrawal` / `Terugstorting` | `Retirada` | `Withdrawal` |
| DIVIDEND | `Dividend` | `Dividendo` | `Dividend` |
| INTEREST | `Flatex Interest` | `Interés` | `Flatex Interest` |
| FEE | `Aansluitingskosten` / `Service-fee` / `B.T.W` | `Comisión de conectividad` / `Comisión de servicio` / `IVA` | `Market connectivity fee` / `Service fee` / `VAT` |
| Skipped | `Cash Sweep` / `Overboeking` / `WIJZIGING ISIN` | `Cash Sweep` / transferencias internas / cambios de ISIN | `Cash Sweep` / internal cash transfers / ISIN changes |

Headers identify Dutch and Spanish formats; English is the default for other
headers. Transaction descriptions are matched independently, so statements
with English headers and Spanish descriptions are supported.

---

## Building from source

```bash
npm install
npm run build      # type-check + bundle → dist/addon.js
npm run bundle     # build + zip → degiro-importer.zip
npm test           # parser regression tests using synthetic data
```

To smoke-test the parser without Wealthfolio:

```bash
npx tsx test-parse.mts /path/to/Account.csv
```

---

## Contributing

Bug reports and pull requests are welcome. Please:

- Open an issue before starting significant work.
- Keep changes minimal and surgical — see [AGENTS.md](AGENTS.md) for coding
  conventions used in this project.
- Never commit personal financial data (CSV exports).

---

## License

[MIT](LICENSE)

## Acknowledgements

This project is a derived work of
[shuisman/degiro-importer](https://github.com/shuisman/degiro-importer), also
released under the MIT licence. The original copyright notice is preserved in
[LICENSE](LICENSE). Behaviour and scope have since diverged from upstream.
