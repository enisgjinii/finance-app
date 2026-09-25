# Finance Tracker — Master sheet map

Status: **audited from `/Users/enisgjini/Downloads/Finance Tracker — Master.xlsx` on 2026-09-25**.

The workbook contains 25 sheets. Hidden sheets are actively used and must be included in the Apps Script read model. No write path should target calculated cells or account-specific import tabs until the Apps Script audit confirms protected ranges and live Google Sheet coordinates.

| Sheet | Expected purpose | Status | Safe write policy |
|---|---|---|---|
| Ballina | legacy/summary landing sheet | audited | read only; formula-heavy |
| Transaksionet | canonical transaction ledger | audited; 50,036 rows, 11 columns | safe candidate for controlled append/update after ID strategy is added; preserve formulas in calculated columns |
| Para në dorë | cash tracking and reconciliation | audited; 1,500 rows, 5 columns | append-only cash/reconciliation entries |
| Në pritje | pending client payments | audited; EUR 1,750, USD 2,450, 4 active rows | controlled row updates; distinguish from card holds in `Transaksionet` |
| Borxhet | debt tracking | audited; 5 active debts, €375 remaining | preserve payment history; controlled update only |
| Buxheti | monthly category limits and car plan | audited; €25,000 target, €1,000 protected reserve | update only editable budget cells |
| Analitika | calculated reporting | audited; formula-driven | read only |
| Llogaritë v2 | account balances | audited; live total €2,469.20 | read only for formula rows; account snapshot values require explicit reconciliation workflow |
| Abonimet v2 | recurring subscriptions | audited; hidden, formula-driven | read only until recurring-record ID mapping is confirmed |
| Shpenzimet e Projekteve v2 | project expenses | audited; manual input table | append controlled rows and link to transaction IDs |
| Paysera / TEB / OneFor / PayPal / Raiffeisen | account-specific imports or balances | unverified | read only until import rules are confirmed |
| Informacionet / supporting lists | configuration/categories and bank metadata | audited | never expose IBAN/SWIFT in client bundles; read only |
| Objektivi Financiar 2026 | car-fund planning | audited; €1,094.20 current car fund, €816 minimum monthly saving | preserve formulas; expose derived values through API |
| Anita Money Tracker / Grafikat | auxiliary tracking/reporting | audited | read only |

## Verified source headers

- `Transaksionet`: `Data`, `Llogaria`, `Përshkrimi`, `Shuma`, `Kategoria manuale (Cash)`, `Tipi`, `Kategoria`, `Në shpenzime?`, `Viti`, `Muaji`, `Verifikim`.
- `Në pritje`: `Klienti`, `Shuma`, `Valuta`, `Statusi`, `Shtuar më`, `Shënim`, `Ditë pritje`, `Prioriteti`.
- `Borxhet`: `Kredituesi`, `Lloji`, `Shuma fillestare`, `Mbetja`, `Interesi %`, `Min / muaj`, `Afati`, `Statusi`, `Paguar %`, `Prioriteti`.
- `Llogaritë v2`: `Llogaria`, `Tipi`, `Burimi`, `Gjendja`, `Në total?`, `Statusi`, `Shënim`.
- `Shpenzimet e Projekteve v2`: `Projekti`, `Data`, `Përshkrimi`, `Kosto`, `Paguar prej`, `Match status`, `Burimi`, `Shënim`.

## Audit fields to capture before implementation

For every visible and hidden sheet: exact name, hidden state, used range, header row, data start row, merged cells, formulas, named ranges, protected ranges, stable identifier, editable columns, formula columns, and relationships to other sheets.

## Legacy IDs

Rows without IDs should receive a deterministic compatibility ID derived from sheet name, source row, date, account, description, amount, and currency. IDs should not be written back to historical rows during the first read-only integration pass.
