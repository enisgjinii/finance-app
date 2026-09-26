# Finance Tracker — Master sheet map

Audited from `/Users/enisgjini/Downloads/Finance Tracker — Master.xlsx` on
2026-09-25, then extended when the write layer was added.

The workbook has 25 sheets. Hidden sheets are actively used and are included in
the Apps Script read model. **The safe-write policy is the important column**: a
formula-heavy or bank-imported sheet is never written by this app.

## Legacy sheets — read-only

| Sheet | Purpose | Status | Safe write policy |
|---|---|---|---|
| `Transaksionet` | canonical transaction ledger | 50,036 rows, 11 columns | **read only.** Formula columns (`Në shpenzime?`, `Viti`, `Muaji`) would break on append. New writes go to `Finance Tx v1`. |
| `Në pritje` | pending client payments | EUR 1,750 · USD 2,450 · 4 active rows | **read only.** No id or version column, so writes could not be idempotent. New rows go to `Finance Pending v1`. |
| `Borxhet` | debt tracking | 5 active debts, €375 remaining | **read only.** In-place edits would destroy payment history. New rows go to `Finance Debt v1`. |
| `Llogaritë v2` | account balances | live total €2,469.20 | **read only.** Formula/import driven. Account creation is intentionally locked — see [write-model.md](./write-model.md). |
| `Buxheti` | monthly limits + car plan | €25,000 target, €1,000 reserve | **partially writable.** Only the category **limit** cell (column F, found by its label in column E) and the protected-reserve cell. The spent column is formula-driven and never written. |
| `Analitika` | calculated reporting | formula-driven | read only |
| `Ballina` | legacy summary landing | formula-heavy | read only |
| `Abonimet v2` | recurring subscriptions | hidden, formula-driven | read only until recurring-record ID mapping is confirmed |
| `Objektivi Financiar 2026` | car-fund planning | €1,094.20 current, €816 minimum monthly | read only; derived values are exposed through the API |
| `Shpenzimet e Projekteve v2` | project expenses | manual input table | read only until project rows are linked to transaction IDs |
| `Paysera`, `TEB`, `OneFor`, `PayPal`, `Raiffeisen` | account imports/balances | unverified | read only until import rules are confirmed |
| `Informacionet` + supporting lists | configuration, bank metadata | audited | read only. **IBAN/SWIFT must never reach a client bundle.** |
| `Grafikat`, `Anita Money Tracker` | auxiliary reporting | audited | read only |

## Verified legacy headers

- `Transaksionet`: `Data`, `Llogaria`, `Përshkrimi`, `Shuma`, `Kategoria manuale (Cash)`, `Tipi`, `Kategoria`, `Në shpenzime?`, `Viti`, `Muaji`, `Verifikim` — data starts row 2.
- `Në pritje`: `Klienti`, `Shuma`, `Valuta`, `Statusi`, `Shtuar më`, `Shënim`, `Ditë pritje`, `Prioriteti` — data starts row 4.
- `Borxhet`: `Kredituesi`, `Lloji`, `Shuma fillestare`, `Mbetja`, `Interesi %`, `Min / muaj`, `Afati`, `Statusi`, `Paguar %`, `Prioriteti` — data starts row 6.
- `Llogaritë v2`: `Llogaria`, `Tipi`, `Burimi`, `Gjendja`, `Në total?`, `Statusi`, `Shënim` — data starts row 3. Rows whose name begins with `TOTALI`, `Fillimi i gjurmimit` or `Paratë fillestare` are skipped.
- `Buxheti`: category label in **column E**, editable limit in **column F**, formula-driven spend in **column G**. The 6-month average is `B6`, 2026 total `B12`, freelance/contracting `B13`, car-goal target `B17`, protected reserve `B18`, car-goal current `B19`, minimum monthly `B21`.

## App-managed sheets — created by `setupWorkbook`

These are owned by the application. `setupWorkbook` creates **only the missing
ones**, never modifies an existing one, and never touches a legacy sheet. Every
access verifies the full header list and returns `sheet_mismatch` on drift.

Column names are English so the header verification is unambiguous; the docs
below give the Albanian meaning.

### `Finance Tx v1` — transactions written by the app

| # | Column | Meaning | Notes |
|---|---|---|---|
| 1 | `ID` | stable id | `tx_<uuid>` |
| 2 | `Data` | date | `YYYY-MM-DD` |
| 3 | `Llogaria` | account | source account |
| 4 | `Pershkrimi` | description | sanitized |
| 5 | `Shuma` | amount | decimal number; the cent value is the source of truth |
| 6 | `Valuta` | currency | `EUR` / `USD` |
| 7 | `Tipi` | type | `income`/`expense`/`transfer`/`refund`/`currencyExchange` |
| 8 | `Kategoria` | category | |
| 9 | `Scope` | scope | `personal`/`business`/`mixed` |
| 10 | `Shenimi` | note | |
| 11 | `Klienti` | client | |
| 12 | `Projekti` | project | |
| 13 | `TeLlogaria` | destination account | transfer / exchange |
| 14 | `ShumaDest` | destination amount | exchange only |
| 15 | `ValutaDest` | destination currency | exchange only, must differ |
| 16 | `Kursi` | applied rate | exchange only, user-supplied |
| 17 | `Bashkengjitja` | attachment | JSON metadata only: `fileId`, `fileName`, `mimeType`, `size`, `createdAt`. Never file content. |
| 18 | `Statusi` | status | `active` / `void` |
| 19 | `SyncVersion` | version | optimistic concurrency |
| 20 | `KrijuarMe` | created at | |
| 21 | `PerditesuarMe` | updated at | |
| 22 | `Burimi` | source | `web`/`mobile`/`mcp`/`recurring`/`import` |
| 23 | `Actori` | actor | |
| 24 | `IdempotencyKey` | idempotency key | |

### `Finance Pending v1` — receivables

`ID`, `Klienti`, `Shuma`, `Valuta`, `Statusi` (`open`/`paid`/`cancelled`),
`ShtuarMe`, `Shenimi`, `DitëPritje`, `Prioriteti`, `Afati` (due date),
`Llogaria`, `ClientId`, `Projekti`, `TransactionId` (the single linked income
transaction), `SyncVersion`, `KrijuarMe`, `PerditesuarMe`, `Burimi`, `Actori`.

### `Finance Debt v1` — debts

`ID`, `Kredituesi`, `Lloji`, `ShumaFillestare`, `Mbetja`, `Interesi`,
`MinMuaj`, `Afati`, `Statusi`, `PaguarPercent`, `Prioriteti`, `Shenimi`,
`SyncVersion`, `KrijuarMe`, `PerditesuarMe`, `Burimi`, `Actori`.

### `Finance Debt Payment v1` — settlement history

`ID`, `DebtId`, `Shuma`, `PaguarMe`, `Shenimi`, `TransactionId`, `KrijuarMe`,
`Actori`. Append-only: a debt's payment history is never rewritten.

### `Faturat v1` — invoices

`ID`, `Numri` (invoice number), `Statusi` (`draft`/`sent`/`viewed`/
`partially_paid`/`paid`/`overdue`/`cancelled`), `ClientId`, `Klienti`, `Email`,
`Kompania`, `Adresa`, `Valuta`, `DataLëshimit` (issue date), `Afati` (due
date), `Nëntotali` (subtotal), `Tatimi` (tax), `Ulja` (discount), `Totali`,
`Paguar` (amount paid), `Mbetja` (remaining), `Shënime`, `UdhëzimePagese`
(payment instructions), `TransactionId`, `SyncVersion`, `KrijuarMe`,
`PerditesuarMe`, `Burimi`, `Actori`.

### `Fatura Artikuj v1` — invoice line items

`ID`, `InvoiceId`, `Përshkrimi`, `SasiaMilli` (quantity × 1000, so fractional
quantities are exact), `CmimiNjesi` (unit price), `TatimiBasisPoints`,
`Totali` (line total).

### `Fatura Pagesa v1` — invoice payments

`ID`, `InvoiceId`, `Shuma`, `PaguarMe`, `Metoda`, `Shënimi`, `TransactionId`,
`KrijuarMe`. Append-only.

### `Klientët v1` — clients

`ID`, `Emri`, `Kompania`, `Email`, `Telefoni`, `Shteti`, `Adresa`, `Shënime`,
`Valuta`, `SyncVersion`, `KrijuarMe`, `PerditesuarMe`.

### `Recurring v1` — recurring rules

`ID`, `Emri`, `Shuma`, `Valuta`, `Frekuenca` (`weekly`/`monthly`/`quarterly`/
`yearly`), `Kategoria`, `Llogaria`, `Scope`, `NextDue`, `Aktiv`, `AutoCreate`,
`Shënimi`, `SyncVersion`, `KrijuarMe`, `PerditesuarMe`.

### `Finance Settings v1` — app settings (key/value)

`Key`, `Value`, `PerditesuarMe`, `SyncVersion`. Keys: `ownerName`, `ownerEmail`,
`businessName`, `businessAddress`, `businessEmail`, `businessPhone`,
`businessTaxId`, `invoicePrefix`, `invoiceNextNumber`, `defaultCurrency`,
`defaultInvoiceDueDays`, `defaultTaxRateBasisPoints`, `accountantMonthlyCents`,
`pensionReservePercent`, `taxReservePercent`, `driveReceiptFolderId`, `locale`,
`syncVersion`, `updatedAt`.

**Secrets are never settings.** They live in the Apps Script Script Properties
and in the server environment.

### `Finance Audit v1` — write audit trail

`ID`, `EntityType`, `EntityId`, `Action`, `At`, `Actor`, `Source`, `RequestId`,
`IdempotencyKey`, `PrevVersion`, `NewVersion`, `Summary`. `Summary` is a short
non-sensitive phrase, never the record payload.

### `Finance Idempotency v1` — replay guard

`Key`, `Action`, `EntityId`, `Resultat` (JSON of the stored entity), `At`.

## Run setup once

```bash
# through the gateway, as the owner
curl -X POST https://<gateway>/api/finance/workbook/setup -b 'finance_session=…'
```

Or in the Apps Script editor: run `setupWorkbook_()` once. It is idempotent —
running it again creates nothing and reports everything as `existing`.

## Legacy IDs

Rows that predate app-managed ids receive a deterministic compatibility id
derived from sheet name, row, date, account, description, amount and currency
(`libLegacyId_`, FNV-1a lanes — no per-row crypto, which matters when parsing
50k rows). **These ids are derived per request and are never written back.**
