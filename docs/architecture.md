# Finance Tracker — Master architecture

## Phase 2 decision (current)

The canonical store remains the existing Google Sheet. Phase 2 replaced the prototype's seed data with a **read-only integration layer**:

```text
Google Sheet (Finance Tracker — Master)
      ↓  batched getValues() reads, header-verified, 5-min cache
google-apps-script/Code.gs     Apps Script Web App (doGet/doPost router, token auth)
      ↑  server-to-server only — the token lives in gateway env, never the browser
api/_lib + api/{finance,auth}  Vercel gateway: owner session + read-only allowlist
      ↑  httpOnly session cookie (Google Sign-In → OWNER_EMAIL check)
packages/sheets-client         typed transport; Zod-validated responses; no action names leak upward
      ↓  financeApi.dashboard.get() / transactions.list() / accounts.list() / ...
apps/web                       React + Vite + TanStack Query
packages/finance-engine        integer-cent math + the 8 canonical calculators (unit tested)
packages/validation            Zod wire contracts shared by client & future server tests
packages/types                 re-exports of engine domain types
apps/mobile                    Expo shell; reuses engine/sheets-client (no screen work yet)
```

Phase A (security) added the gateway + owner authentication layer — see [docs/phase-a-security-plan.md](./phase-a-security-plan.md) and [docs/security.md](./security.md). The Apps Script token is no longer present in the browser bundle.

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

## Apps Script read model (deployed shape: single `Code.gs`)

- Router in `doGet/doPost` with token auth (`API_TOKEN` Script Property), JSON error envelopes, and a 60-second `CacheService` response cache keyed on action+params — identical requests within the window never touch the Sheet.
- Ledger reads are batched `getValues`/`getDisplayValues` bounded by the real populated range (`findLastNonEmptyRow_`). The Dashboard parses only the **tail window** (last 5,000 rows — the ledger is append-chronological, so current/previous month and recents always live there); `getTransactions` parses the full ledger with FNV-1a legacy ids (no per-row crypto) and caches each page/params result.
- Verified workbook coordinates: accounts start row 3, pending row 4, debts row 6; Budget/car-goal/analytics read fixed `Buxheti` cells; currency inferred from the display string (`$` → USD); `Tipi` values map through the real vocabulary (`rimburs→refund`, `rezervim→cardHold`, `hyrje→income`, `shpenzime/provizion→expense`, valutë → `currencyExchange`).
- Formula-heavy sheets (Ballina, Analitika, Abonimet v2) and account import sheets are never read or written.
- Phase-2 measured behavior: dashboard totals derive exactly from the Sheet (€2,469.20 live snapshot), EUR/USD buckets stay separate.

**Redeploy requirement:** repo `google-apps-script/Code.gs` is the source of truth — every change needs "New version" in Deploy → Manage deployments.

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

TanStack Query policy: dashboard staleTime 30s; lists 60s; transactions keys include page + every filter (with `keepPreviousData` so paging never flashes); error states are specific (`lib/describeError.ts`), carry a Retry action, and never say “Something went wrong”.

Appearance & UX: full light/dark theming (`lib/theme.tsx`, `data-theme` on `<html>`, follows the OS until the user picks; stored in `finance-theme`), EN/SQ localization (`src/i18n`, compile-enforced key parity), a ⌘K/Ctrl+K command palette (navigation, quick-add, language and theme toggles) and a working mobile sidebar.

## Phase 3 candidates (not started)

1. Verify figures against the live Sheet, then idempotent writes to input sheets only (Transaksionet, Në pritje, Borxhet, Buxheti editable cells).
2. Mobile: SQLite snapshot cache + sync queue on top of `sheets-client`.
3. Replace token auth with Google OAuth (single-function swap in `Code.gs`).

Deployment instructions for the Apps Script project: see [google-sheets-integration.md](./google-sheets-integration.md).
