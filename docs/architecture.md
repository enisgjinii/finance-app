# Finance Tracker — Master architecture

## Phase 2 decision (current)

The canonical store remains the existing Google Sheet. Phase 2 replaced the prototype's seed data with a **read-only integration layer**:

```text
Google Sheet (Finance Tracker — Master)
      ↓  batched getValues() reads, header-verified, 5-min cache
google-apps-script/            Apps Script Web App (doGet/doPost router, token auth)
      ↓  JSON envelope { ok, action, data | error }
packages/sheets-client         typed transport; Zod-validated responses; no action names leak upward
      ↓  financeApi.dashboard.get() / transactions.list() / accounts.list() / ...
apps/web                       React + Vite + TanStack Query
packages/finance-engine        integer-cent math + the 8 canonical calculators (unit tested)
packages/validation            Zod wire contracts shared by client & future server tests
packages/types                 re-exports of engine domain types
apps/mobile                    Expo shell; reuses engine/sheets-client (no screen work yet)
```

**Writes are deliberately not implemented.** The Sheet stays untouched until the read-only figures below are verified against it:

- Total balance (EUR and USD separately)
- Monthly spending
- Pending EUR · Pending USD
- Debt remaining
- Car goal progress
- Income totals (YTD, freelance + contracting, 6-month average)

Only after all of these match will an idempotent append/update path be added behind an explicit `integrationMode` setting and audit log.

## Layers and boundaries

- **UI components never call the Apps Script URL or mention `?action=…`.** They use `financeApi.*` via TanStack Query hooks (`src/hooks/queries.ts`). The transport (`packages/sheets-client/src/transports/http.ts`) is the only place that knows the wire format, and it is swappable — an OAuth-backed transport can replace it without touching pages.
- **All financial math lives in `packages/finance-engine`.** Money is accumulated as integer cents; floats are converted once at the boundary (`toCents`). Pages only format results.
- **Response validation is centralized** in `packages/validation` (Zod). A changed sheet layout surfaces as a specific `sheet_mismatch` error state in the UI, never as garbage numbers.
- **Data source modes** are env-controlled (`apps/web/src/lib/env.ts`): `VITE_DATA_SOURCE=sheets` (default, production) or `mock` (fixtures quarantined inside `sheets-client`'s mock transport; unreachable in sheets mode).

## Data rules

- EUR and USD are aggregated separately; no implicit conversion is performed, ever.
- Transfers, card holds (pending authorizations), and currency exchange are excluded from income/spending totals.
- Refunds offset spending.
- `Llogaritë v2` rows with `Në total? = PO` alone define "Total money".
- Legacy rows without IDs receive deterministic compatibility IDs (sha256 of sheet+row+date+account+description+amount+currency, `legacyId_` in Apps Script). IDs are derived per-request and are **never written back** during Phase 2.
- Every new record (Phase 3) will carry a UUID, request/idempotency key, createdAt, updatedAt, source, and syncVersion.
- Financial conflicts are reviewable; amounts are never silently overwritten.

## Apps Script read model

- `Code.gs` — router, bearer/token auth (Script Properties `API_TOKEN`), error envelope, 5-minute `CacheService` cache. Least-privilege scope: `spreadsheets.readonly`.
- `SheetsRead.gs` — batched `getRange().getValues()` reads bounded by the actual populated range; header verification against `docs/sheet-map.md` before any row is mapped; hard 60k-row guard.
- `Mappers.gs` — Albanian→canonical mapping (Tipi→type, PO/JO→bool, `1.234,56`→cents, currency detection). Unknown `Tipi` values fall back to the `Në shpenzime?` flag rather than polluting totals.
- `Handlers.gs` — `getDashboard`, `getTransactions` (server-side filter/pagination + facets), `getAccounts`, `getPendingPayments`, `getDebts`, `getBudget` (label-search on Buxheti), `getCarGoal` (label-search on Objektivi Financiar 2026), `getAnalyticsSummary` (derived from the ledger, not the formula-heavy Analitika grid).
- Formula-heavy sheets (Ballina, Analitika, Abonimet v2) and account import sheets (Paysera/TEB/OneFor/PayPal/Raiffeisen) are never read for computation and never written.

## Security

- V1 auth is a shared token checked in constant time against Script Properties. Token accepted from POST body, `Authorization: Bearer`, or `?token=` query param — designed so a Google OAuth check can replace `isAuthorized_()` alone.
- Logs contain action names and error codes only: never amounts, tokens, IBAN/SWIFT, private IDs or notes.
- Bank metadata from `Informacionet` is never serialized into responses.

## Web structure (post-refactor)

```text
apps/web/src/
  app/          App.tsx (shell), router.tsx (page registry)
  pages/        Dashboard, Transactions, Accounts, Business, Planning, Invoices, Settings
  components/   layout/ dashboard/ transactions-related common/ accounts/
  hooks/        queries.ts (TanStack Query), useToast.ts
  lib/          env, queryClient, describeError, format, settings (local estimates only)
  services/     financeApi.ts (transport selection by env)
```

TanStack Query policy: dashboard staleTime 30s; lists 60s; transactions keys include page + every filter. Loading/error/empty states are specific (`lib/describeError.ts`), never generic “Something went wrong”.

## Phase 3 candidates (not started)

1. Verify figures against the live Sheet, then idempotent writes to input sheets only (Transaksionet, Në pritje, Borxhet, Buxheti editable cells).
2. Mobile: SQLite snapshot cache + sync queue on top of `sheets-client`.
3. Replace token auth with Google OAuth (single-function swap in `Code.gs`).

Deployment instructions for the Apps Script project: see [google-sheets-integration.md](./google-sheets-integration.md).
