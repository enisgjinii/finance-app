# Supabase migration

Supabase/Postgres is the primary finance database. Google Sheets + Apps Script stay in
place as the **migration source**, the **rollback backend** and the **Google Drive
metadata helper** for receipt attachments. One source of truth at a time: after
cutover nothing writes to Sheets, so the two can never diverge.

```
Web · Mobile · MCP
        ↓  httpOnly session cookie / scoped MCP bearer token
Vercel gateway  (api/_lib/handler.ts)  ← the ONLY trusted data access layer
        ↓  api/_lib/storage.ts → readFinance / writeFinance / searchFinance
        ├── FINANCE_DATA_BACKEND=supabase   → Supabase/Postgres   (primary)
        └── FINANCE_DATA_BACKEND=apps-script → Apps Script/Sheets  (rollback, Drive)
```

No client ever talks to Supabase. The service-role key is server-only; RLS is enabled
on every finance table and `anon`/`authenticated` have no grants and no policies.

## Why the data model looks like this

`finance_entities` keeps each already-validated domain object as canonical `jsonb`
under a `(kind, id)` primary key, and projects the fields the API filters, orders and
searches on into indexed columns: `date`, `month`, `account`, `category`, `type`,
`scope`, `currency`, `status`, `ref` (invoice number), `entity_type`/`entity_id`
(audit target), `position` (source row order), `search_text`, `sort_at`,
`sync_version`, `legacy`.

The app already has strong Zod/domain contracts, so keeping the documents intact
means the public web/mobile/MCP API does not change at all. `finance_idempotency`
holds retry claims and `finance_meta` holds migration state.

Financial calculation stays in `packages/finance-engine`; Supabase solves persistence
and query latency, not business rules.

## Safety rules this backend enforces

| Rule | How |
| --- | --- |
| A transaction row and its account-balance effects commit together | one `finance_apply_write` call = one database transaction |
| A linked write (pending settlement, debt payment, invoice payment) is atomic with its parent and its audit row | all rows travel in the same write plan |
| No floating point money | integer cents everywhere; `jsonb` balances are `bigint` |
| An update or void reverses the old effect before applying the new one | the plan carries the net delta per (account, currency) |
| A stale writer can never overwrite newer data | the write plan is conditional on `sync_version`; no match ⇒ `version_conflict` |
| A retried write executes the financial effect exactly once | claim + writes + effects + audit + stored response are one transaction (`finance_apply_idempotent_write`) |
| A failed attempt does not poison the idempotency key | the whole transaction rolls back, claim included |
| Invoice numbers cannot collide | `finance_reserve_invoice_number()` reserves under a row lock |
| Receipt metadata is server-authoritative | name/MIME/size come from Drive via Apps Script, never from the request |
| Every mutation is auditable | the audit row is part of the same write plan, so it cannot be lost |

Imported account balances are a **snapshot**. History is imported as transaction rows
only and is never replayed onto those balances; only transactions written after
cutover move a balance.

## Requirements

- Supabase CLI (`brew install supabase`, or `npm i -g supabase`) and an account.
- A **dedicated** Supabase project. Do not reuse an unrelated project.
- The deployed Apps Script Web App, redeployed from the current `google-apps-script/`
  so it answers `getDriveFileMetadata` (needed for receipt attachments in Supabase mode).
- Local credentials for the migration scripts:
  `APPS_SCRIPT_URL`, `APPS_SCRIPT_API_TOKEN`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`.

## STEP 1 — create and link the project

```bash
supabase login
supabase link --project-ref <project-ref>
```

## STEP 2 — apply the schema

```bash
supabase db push
```

Idempotent: `supabase/migrations/20260927120000_finance_backend.sql` can be re-applied
and also runs cleanly against a plain PostgreSQL 17 database.

Sanity check:

```bash
psql "$SUPABASE_DB_URL" -c '\df public.finance_*'
```

## STEP 3 — dry run (writes nothing)

```bash
export APPS_SCRIPT_URL=… APPS_SCRIPT_API_TOKEN=…
export SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=…
npm run supabase:import:dry
```

It reads the normalised Sheets endpoints, projects every row, validates it and prints
the per-kind counts plus the imported balance snapshot. It never writes.

## STEP 4 — import

```bash
npm run supabase:import
```

- Upserts keyed on `(kind, id)`, so it is restartable and safe to re-run.
- Preserves ids, `syncVersion`, `legacy`, source row order and timestamps.
- Writes a marker to `finance_meta` and verifies every kind landed.
- Refuses to re-run over an existing import without `--force`, because after cutover
  that would overwrite newer Supabase rows with the older Sheets snapshot.
- Audit history is limited to the most recent 200 entries, the maximum the Sheets
  read action can return; older entries remain in Sheets.

## STEP 5 — verify parity

```bash
npm run supabase:verify
```

Compares both backends and fails with exit code 1 on any difference: entity counts,
**every account balance in integer cents**, pending/debt/invoice totals, budget limits
and reserve, car goal, settings, and the dashboard-level figures (total balance,
month income/spending, YTD, six-month average) recomputed from each side's own rows
with the same finance-engine helpers the gateway uses. It never writes and never
switches the backend.

Do **not** continue if it fails. Re-run the import, then verify again.

## STEP 6 — cut over

Set these Vercel server variables and redeploy. Keep everything else untouched.

```text
FINANCE_DATA_BACKEND=supabase
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
```

`APPS_SCRIPT_URL` / `APPS_SCRIPT_API_TOKEN` **stay configured** (rollback + Drive
receipt metadata). `OWNER_EMAIL`, `GOOGLE_CLIENT_ID`, `SESSION_SECRET`,
`FINANCE_WRITES_ENABLED` and the `MCP_*` values are unchanged.

Then check, in this order:

```bash
curl -s https://<your-domain>/api/finance/health        # backend: "supabase", supabase.reachable: true
```

and, in the app: dashboard, transactions, accounts, analytics, forecast, search, one
receipt attach, one write, and the audit log.

## STEP 7 — rollback

```bash
# set FINANCE_DATA_BACKEND=apps-script in Vercel, then redeploy
```

Reads and writes go back to Sheets, which the import never modified. No client change,
no schema change, no data migration. Because there is no dual write, whatever was
written to Supabase after cutover is **not** in Sheets — reconcile before rolling back
if writes happened (compare with `npm run supabase:verify` against the Supabase side).

After cutover, Sheets is a backup/reference/export target. Do not point the app back
at it expecting the two to stay in sync.

## Known differences after cutover

Accepted, deliberate, and verified by the parity check:

- **Analytics YTD / freelance / six-month average** are computed from the transaction
  rows instead of reading three pre-computed cells in the budget sheet.
- **Budget spending** is recomputed from EUR transactions for the stored categories
  instead of reading the sheet's own formula column. Limits and the protected reserve
  are preserved exactly.
- **Budget month** always reports the current month (it never carries a stale month).
- **Debt `percentagePaid`** and pending **`daysWaiting`** are derived on read rather
  than stored, so they can never drift.
- **The audit log** holds the most recent 200 entries that could be migrated.

## Operational notes

- PostgREST caps a response at 1000 rows; the adapter pages. Large collections are
  read with `select=data` and bounded date windows, never by loading the ledger.
- Derived reads (`overview`, `analytics-live`, `forecast`) fetch only the inputs they
  use, concurrently, and share one per-request snapshot, so a dashboard load is a
  handful of parallel round trips instead of sequential upstream calls.
- The service-role key is never logged, never returned by `/api/finance/health`, and
  never reaches a client bundle. `npm run check:secrets-history` guards the history.
