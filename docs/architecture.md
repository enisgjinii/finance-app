# Architecture

## Shape

```text
Supabase/Postgres  ── primary ──┐
      jsonb entities +          │  FINANCE_DATA_BACKEND
      projected, indexed        │  (deployment switch, no code change)
      columns; atomic write RPCs│
Google Sheet (Finance Tracker — Master)
      ↓  batched getValues / getDisplayValues, header-verified   ── rollback,
google-apps-script/Lib.gs      pure logic, unit-tested from Node     migration and
google-apps-script/Code.gs     doGet/doPost router, LockService      Drive metadata
      ↑  server-to-server only — the token lives in gateway env, never in a client
api/_lib/storage.ts            the storage seam: readFinance / writeFinance / searchFinance
api/_lib/supabase.ts           PostgREST adapter (the only module that knows it)
api/_lib/apps-script.ts        the only module that knows Apps Script actions + token
api/_lib/handler.ts            the gateway: one pure request→response function
      ↑  httpOnly session cookie (web + mobile)  |  Bearer + scopes (remote MCP)
packages/sheets-client         the one typed client: validated reads and writes
      ↓
apps/web  (React + Vite + TanStack Query)      apps/mobile (Expo)
apps/mcp-server (stdio + Streamable HTTP)
      ↓
packages/validation            Zod wire contracts — the single schema source
packages/finance-engine        integer-cent math, analytics, forecast, invoices
packages/types                 re-exports of the engine's domain types
```

The gateway never branches on the backend: it calls `readFinance` / `writeFinance` /
`searchFinance`, which dispatch to Postgres or to Apps Script. Switching backends is
therefore a configuration change, not a code change, and the public contract is
identical either way. See [supabase-migration.md](supabase-migration.md) for the
import → verify → cutover → rollback sequence.

**There is exactly one finance implementation.** The web app, the mobile app and
the MCP server all call `handleGateway`. None of them reimplements a calculation
or a mutation rule.

## Layers and boundaries

- **UI never names a backend action.** Components use the typed client. The only
  code that knows the Apps Script action names and the token is
  `api/_lib/apps-script.ts` and `google-apps-script/Code.gs`; the only code that
  knows PostgREST exists is `api/_lib/supabase.ts`.
- **All financial math lives in `packages/finance-engine`.** Integer cents
  throughout; floats appear only at a human input boundary and in a Sheet's
  `Shuma` display cell. Pages format; they never compute.
- **Every wire shape is validated** in `packages/validation` — requests on the
  way out, responses on the way back, at both the gateway and the client. A
  changed sheet layout surfaces as a typed `sheet_mismatch`, never as garbage
  numbers.
- **The gateway is the only trust boundary that matters.** It authenticates,
  scopes, rate-limits, validates, caches, and forwards. The storage layer
  re-validates independently: two independent checks, not one.
- **Money moves atomically or not at all.** A transaction row, its account-balance
  effect, any linked write and the audit entry are applied by one database
  transaction (`finance_apply_write`), with integer cents and an optimistic
  `sync_version` check. Sheets keeps its `LockService` for the same guarantee.

## Data source modes

`VITE_DATA_SOURCE` selects the transport in the web app: `sheets` (default,
production) or `mock`. Mock mode runs a complete in-memory backend implementing
the same contract — including mutations, the derived reads and the error codes —
so local UI work exercises the whole pipeline. It is unreachable in production
unless the variable is explicitly set to `mock`, and the Settings page states
which mode is active.

## Data rules

- EUR and USD are aggregated separately. **No implicit conversion, ever.** A
  currency exchange is an explicit transaction that requires the user to supply
  the rate they actually got.
- Transfers, card holds, currency exchanges and reconciliations are never
  income or spending. Refunds offset spending.
- Voided and cancelled records are excluded from every figure but retained in the
  sheet.
- `Llogaritë v2` rows with `Në total? = PO` define "Total money".
- Legacy rows receive deterministic compatibility ids derived per request and
  never written back.
- App-managed records carry `ID`, `IdempotencyKey`, `SyncVersion`, created/updated
  timestamps, `source` and `actor`.

## Derived reads — computed in the gateway, not in Apps Script

Apps Script has a ~60 s execution ceiling and an expensive per-call overhead, so
it returns *raw* data and the gateway derives the rest in `finance-engine`:

| Endpoint | Derives |
|---|---|
| `GET /api/finance/overview` | balances, available money, month flow, receivables, debt, budget health, write capability |
| `GET /api/finance/analytics-live` | YTD + savings rate, 30/90/180-day rolling, receivables aging, budget utilization, cash runway, projected end-of-month, car-goal projection, income/expense breakdowns |
| `GET /api/finance/forecast` | 7/30/90-day projection with every line labelled `known` or `estimated` plus a confidence figure |
| `GET /api/finance/search` | bounded, grouped search across six entity kinds |
| `GET /api/finance/health` | write capability, configuration problems, app-sheet presence |

Apps Script exposes one extra read, `getForecastInput`, which returns the raw
inputs the forecast needs, so the derivation itself stays in the engine and is
unit-tested there.

## Performance

- **Batched, bounded reads.** One `getValues` + one `getDisplayValues` per sheet
  region, bounded by the real populated range (`findLastNonEmptyRow_`).
- **Tail-window dashboard.** The ledger is append-chronological, so the current
  month, the previous month and the recent tail all live in the last N rows.
  Only that window is parsed for dashboard/analytics work.
- **Cheap ids.** FNV-1a lanes instead of SHA-256 for the 50k legacy ids — the
  same deterministic result with no host crypto call per row.
- **Two authoritative read layers.** Apps Script `CacheService` (60 s,
  generation-scoped) and TanStack Query (30–60 s). The gateway keeps only a
  process-local stale fallback for outages; it never serves fresh financial
  data from a process-local cache because Vercel instances do not share
  invalidation state. Concurrent identical reads still coalesce per instance.
- **One dashboard payload.** The dashboard is one aggregated read, not one call
  per card.
- **A stale fallback beats an error screen.** If the upstream times out after the
  fresh window expires, the last known payload is served with
  `X-Finance-Stale: 1` rather than showing a failure.

## Request flow — read

1. SPA: `GET /api/finance/dashboard` (cookie attached, same origin).
2. Gateway: rate limit → identify → owner check → authenticated POST to Apps
   Script with the action, params and token in the JSON body.
3. Apps Script: token check → `CacheService` → sheet reads → `{ok:true,data}`.
4. Gateway returns `{ok:true,data}` and only uses an outage fallback marked
   `X-Finance-Stale: 1`.
5. The client validates the envelope and the payload against the Zod contract.

## Request flow — write

See [write-model.md](./write-model.md) for the full nine-step flow, the
idempotency protocol, the version check and the kill switch.

## Testing strategy

| Suite | Count | What it proves |
|---|---|---|
| `test:engine` | 62 | pure money, date, analytics, forecast and invoice maths, including every edge case |
| `test:validation` | 28 | every contract actually rejects malformed input, and the action/schema/invalidation registries are internally consistent |
| `test:client` | 36 | the typed client validates in both directions, the mock backend implements real mutations, and the gateway transport never puts a token in a URL |
| `test:gateway` | 64 | auth, owner binding, CSRF, scopes, rate limits, body limits, cache invalidation, error mapping, log privacy |
| `test:appsscript` | 59 | the **actual deployed `Code.gs`/`Lib.gs` sources** loaded into a sandbox with a fake Spreadsheet: sanitization, header mismatch, version conflict, idempotency replay, void semantics, lock release |
| `test:mcp` | 47 | the official SDK client over an in-memory transport: initialize, tools/list, resources, read tools, write tools, scope filtering, error serialization, secret non-leakage |

`npm test` runs all six. `npm run verify` adds typecheck, the web production
build and the mobile typecheck.

## Documentation

| Document | Contents |
|---|---|
| [architecture.md](./architecture.md) | this file |
| [write-model.md](./write-model.md) | mutation flow, idempotency, versions, void semantics, the kill switch |
| [sheet-map.md](./sheet-map.md) | every sheet, its read/write policy, and every app-managed column |
| [security.md](./security.md) | threat model, controls, secrets policy, maintenance and recovery |
| [google-sheets-integration.md](./google-sheets-integration.md) | Apps Script setup and deployment |
| [mcp.md](./mcp.md) | MCP tools, resources, auth, local and remote connection |
| [invoices.md](./invoices.md) | invoice entity model and workflow |
| [deployment.md](./deployment.md) | Vercel, Apps Script, Google OAuth, MCP deployment |
