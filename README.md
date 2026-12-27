# Finance Tracker — Master

Private personal + sole-proprietor finance platform for Enis Gjini B.I.
Supabase/Postgres (or Google Sheets rollback) → secure gateway → React web, Expo mobile, and an MCP
server for ChatGPT, Cursor, Claude Code and OpenCode.

**One finance implementation.** Every surface — web, mobile, MCP — calls the same
gateway, which calls the same pluggable storage layer. Nothing is reimplemented per
client. Supabase/Postgres is the primary database; Google Sheets stays available as
the rollback backend and the Google Drive metadata helper, switched with one
environment variable (`FINANCE_DATA_BACKEND`) and no code change.

## What it does

- **Reads** the real data: dashboard, transactions, accounts, pending
  payments, debts, budget, car goal, analytics, clients, invoices — from Postgres
  (or the workbook, while rolled back).
- **Writes** safely: transactions, pending payments, debts, budget limits, car
  goal, clients, invoices, recurring rules, settings — with idempotency,
  optimistic concurrency, void-instead-of-delete, an audit trail and a
  spreadsheet-formula-injection guard.
- **Analyses** in integer cents: YTD and savings rate, 30/90/180-day rolling
  figures, receivables aging, budget utilization, cash runway, projected
  end-of-month cash, car-goal projection, income by client/project, expense by
  category.
- **Forecasts** 7/30/90 days, labelling every line `known` or `estimated` and
  reporting how much of the horizon is backed by real data.
- **Invoices** with exact cent arithmetic, sequential numbering, partial
  payments, one linked income transaction on settlement, and a print-friendly A4
  view.
- **MCP** tools and resources for AI clients, with per-client scopes.
- **Offline-first mobile** with a mutation queue that cannot double-submit.

## Quick start

```bash
npm install
cp .env.example .env      # fill in APPS_SCRIPT_URL / APPS_SCRIPT_API_TOKEN
npm run dev:web           # http://localhost:5173
```

For UI work with no backend, set `VITE_DATA_SOURCE=mock` in
`apps/web/.env.local` — a complete in-memory backend with real mutations.

## Verify everything

```bash
npm run verify            # typecheck + 357 tests + web build + mobile typecheck
```

Individually:

```bash
npm run typecheck         # every workspace
npm test                  # engine, validation, client, gateway, Apps Script, MCP, web, mobile
npm run build:web         # production web build
npm run typecheck:mobile  # Expo typecheck
```

## Layout

```text
api/                    Vercel serverless gateway
  _lib/                   handler, config, session, google, apps-script, cache,
                          rate-limit, logger, mcp-session
  finance/  auth/  mcp/   catch-all entry points
apps/
  web/                   React + Vite + TanStack Query
  mobile/                Expo (expo-router, SQLite, secure-store)
  mcp-server/            MCP: stdio + Streamable HTTP
packages/
  finance-engine/        integer-cent money, analytics, forecast, invoice maths
  validation/            Zod wire contracts, the error model, action registries
  sheets-client/         the one typed client (gateway + mock transports)
  types/                 re-exports of the engine's domain types
google-apps-script/
  Lib.gs                 pure logic, unit-tested from Node
  Code.gs                router, LockService, idempotency, audit, sheet access
supabase/
  migrations/           schema + atomic write/idempotency/search SQL
scripts/supabase/       import from Sheets, parity verification
tests/
  gateway/               gateway, Supabase adapter, storage seam, row projection
  apps-script/           tests against the real deployed sources
  web/                   drive-id parsing, i18n parity, mock + live browser checks
  mobile/                the offline write-queue retry policy
docs/                    architecture, write model, sheet map, security, MCP, …
```

## Safety properties

- Money is integer cents end to end; EUR and USD are never converted.
- The browser and the phone never hold the Apps Script URL or token, and never hold
  the Supabase service-role key. The phone holds only the session cookie, in the device
  keystore, behind a biometric gate. The gateway is the sole trusted data access layer.
- A transaction row, its account-balance effect and its audit entry commit in ONE
  database transaction, so a committed financial change is always complete and audited.
- A receipt is attached by Drive id; the name, type and size are resolved from
  Drive server-side, so a client cannot assert something untrue about a file.
- Writes require an owner session, are scope-checked, CSRF-checked,
  rate-limited and gated by `FINANCE_WRITES_ENABLED` (default **off**).
- Repeating a write with the same idempotency key never duplicates it.
- A stale `syncVersion` returns `409` instead of overwriting.
- Nothing financial is ever deleted — voided and cancelled rows are retained.
- Every written string is neutralized against spreadsheet formula injection.
- Logs contain a request id, a route, a status and a duration. Nothing else.

## Documentation

| Document | Contents |
|---|---|
| [architecture.md](docs/architecture.md) | layers, data flow, derived reads, performance, testing |
| [write-model.md](docs/write-model.md) | the nine-step mutation flow, idempotency, versions, kill switch |
| [sheet-map.md](docs/sheet-map.md) | every sheet, its read/write policy, every app-managed column |
| [security.md](docs/security.md) | threat model, controls, secrets, maintenance and recovery |
| [google-sheets-integration.md](docs/google-sheets-integration.md) | Apps Script setup, redeploying, verification |
| [supabase-migration.md](docs/supabase-migration.md) | schema, import, verify, cutover, rollback |
| [mcp.md](docs/mcp.md) | tools, resources, scopes, local + remote connection |
| [invoices.md](docs/invoices.md) | invoice model, money rules, workflow, PDF |
| [deployment.md](docs/deployment.md) | Vercel, OAuth, MCP and mobile deployment |

## Before the first production write

1. Deploy `Lib.gs` + `Code.gs` and create a **new version** of the Web App.
2. Run `setupWorkbook_` once.
3. Deploy with `FINANCE_WRITES_ENABLED=false`; confirm login and reads.
4. Set `FINANCE_WRITES_ENABLED=true`; create one transaction and verify it in
   `Finance Tx v1`.
5. **Rotate the Apps Script token** — the pre-gateway token was in the browser
   bundle. See [docs/security.md](docs/security.md).

---

## Author & maintainer

**Enis Gjini** — Full-Stack Engineer & founder of [ANEN Builds](https://anenbuilds.com)  
Kosovo · Available worldwide

I build software for products that don't fit into templates — real-time 3D configurators, custom commerce platforms, business software and AI-powered tools — from the first interface to the infrastructure behind it.

**Finance Tracker — Master** is part of my project portfolio. It is built with Supabase. See [AUTHOR.md](AUTHOR.md) for my full profile.

[GitHub](https://github.com/enisgjinii) · [Portfolio](https://enis-gjini.framer.website/) · [ANEN Builds](https://anenbuilds.com) · [LinkedIn](https://linkedin.com/in/enisgjinii) · [hello@enis.dev](mailto:hello@enis.dev)
