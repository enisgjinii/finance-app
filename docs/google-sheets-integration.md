# Google Sheets integration

This connects the app to your real **"Finance Tracker — Master"** Google Sheet
through an Apps Script Web App that reads the legacy workbook and writes only to
app-managed sheets. No step assumes you have used Apps Script before.

```text
Google Sheet → Code.gs + Lib.gs → gateway → typed client → React / Expo / MCP
```

## 1. Make sure the workbook is a Google Sheet

1. Open <https://drive.google.com> → **New → File upload** → the `.xlsx`.
2. Open it → **File → Save as Google Sheets**.
3. Confirm the tab names match [sheet-map.md](./sheet-map.md) exactly, including
   `Llogaritë v2`, `Në pritje`, `Borxhet`, `Buxheti`, `Objektivi Financiar 2026`.
   Accents matter — the API looks sheets up by exact name.

The URL looks like
`https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit`;
the part between `/d/` and `/edit` is the **SPREADSHEET_ID**.

## 2. Create / open the Apps Script project

1. Open the Google Sheet → **Extensions → Apps Script**.
2. Rename the project to `Finance Tracker API`.
3. If the editor shows no file list, click `+` next to **Project**.

## 3. Paste the two source files

The backend is two files in this repo:

| File | Role |
|---|---|
| `google-apps-script/Lib.gs` | **pure logic** — parsing, dates, money, sanitization, invoice math. No Apps Script globals, so it is unit-tested from Node. |
| `google-apps-script/Code.gs` | the runtime — routing, locking, idempotency, audit, sheet access. Requires `Lib.gs`. |

1. Open the default `Code.gs`, delete the template content, paste the entire
   contents of `google-apps-script/Code.gs`, save.
2. Create a new file (`+` → **Script**), name it `Lib.gs`, paste the entire
   contents of `google-apps-script/Lib.gs`, save.
3. Delete every other `.gs` file — they belong to an older draft, and
   redeclaring `legacyId_`/`isOpenStatus_` with different behaviour breaks the
   API.
4. **Project Settings → Show "appsscript.json" manifest file in editor** → open
   `appsscript.json` → replace it with `google-apps-script/appsscript.json`.

`appsscript.json` already declares `"access": "ANYONE_ANONYMOUS"` and
`"executeAs": "USER_DEPLOYING"` — the token check is the gate, not Google auth.

## 4. Set the Script Properties

In the editor: **Project Settings → Script Properties → Add script property**.

| Property | Value |
|---|---|
| `SPREADSHEET_ID` | the id from step 1 |
| `API_TOKEN` | `openssl rand -hex 24` — never commit the output |
| `WRITES_DISABLED` | `true` initially; remove or set `false` to enable writes |

Missing `API_TOKEN` fails closed: every request returns `config_missing`.
Starting with `WRITES_DISABLED=true` means a fresh deployment cannot write even
if the gateway is already live.

## 5. Deploy as a Web App

1. **Deploy → New deployment**.
2. Gear next to "Select type" → **Web app**.
3. **Description:** `Finance Tracker API v2 (read + write)`.
4. **Execute as:** `Me`.
5. **Who has access:** `Anyone` ⚠️ — *not* "Anyone with Google account". The
   token check protects the API; "Anyone" is what lets the server (which has no
   Google session) reach it. Anonymous calls without the token get
   `unauthorized`.
6. **Deploy** → copy the **Web app URL** ending in `/exec`.

## 6. Redeploy after every change ⚠️

`google-apps-script/Code.gs` and `Lib.gs` in this repo are the source of truth.
The `/exec` URL keeps serving the **deployed version**, not your edits.

After any change:

1. Save both files (Cmd+S).
2. **Deploy → Manage deployments → Edit (pencil) → Version: New version →
   Deploy**.
3. Skipping this is the single most common cause of "my change did nothing".

## 7. Authorize

1. In the editor choose a function (e.g. `setupWorkbook_`) → **Run**.
2. Google shows an access dialog: your account → **Advanced** → **Go to … (unsafe)**
   → **Allow**. This is your own script.
3. Choose a function to run once before the first API call:

   ```js
   function setupWorkbook_() { return setupWorkbook_(); }   // run this
   ```

   Or, from the gateway once it is live:
   `POST /api/finance/workbook/setup`.

This creates the app-managed sheets listed in [sheet-map.md](./sheet-map.md).
It is **idempotent** — running it again creates nothing and reports everything as
`existing`. It never touches a legacy sheet.

## 8. Point the server at it

Server env (local root `.env`, or Vercel):

```ini
APPS_SCRIPT_URL=https://script.google.com/macros/s/DEPLOYMENT_ID/exec
APPS_SCRIPT_API_TOKEN=<the openssl rand value>
```

And `apps/web/.env.local` (public only):

```ini
VITE_DATA_SOURCE=sheets
VITE_GOOGLE_CLIENT_ID=<same client ID as the server>
```

## 9. Test the API directly

```bash
curl -s -X POST "https://script.google.com/macros/s/DEPLOYMENT_ID/exec" \
  -H "Content-Type: text/plain" \
  -d '{"token":"YOUR_TOKEN","action":"getAccounts","params":{}}'
```

Expected: `{"ok":true,"action":"getAccounts","data":{"items":[…]}}`.

Actions: `getDashboard`, `getTransactions`, `getAccounts`,
`getPendingPayments`, `getDebts`, `getBudget`, `getCarGoal`,
`getAnalyticsSummary`, `getClients`, `getInvoices`, `getRecurring`,
`getSettings`, `getAuditLog`, `getForecastInput`, `search`, plus every
`create*`/`update*`/`mark*`/`void*`/`cancel*`/`record*`/`close*`/`setupWorkbook`
write action.

Sanity checks:

- wrong token → `{"ok":false,"error":{"code":"unauthorized"}}`
- missing/renamed app sheet → `code:"sheet_mismatch"` naming the columns
- a write while `WRITES_DISABLED=true` → `code:"writes_disabled"`
- every `*Cents` field is an integer

## 10. Verify totals against the Sheet

These are **validation targets, never app constants**. If the live Sheet
disagrees, the Sheet wins and the app must show the Sheet's number.

| Figure | Where | 2026-09-25 snapshot |
|---|---|---|
| Total money | Dashboard hero | €2,469.20 |
| This month spending | Dashboard metric | €626.57 |
| Pending EUR / USD | Dashboard + Business | €1,750 / $2,450 |
| Active pending clients | Business card | 4 |
| Active debt | Planning card | €375 |
| Car fund / goal | Planning | €1,094.20 / €25,000 |
| 2026 total income | `analytics.incomeYtdCents` | €14,569.44 |
| 2026 freelance + contracting | Business card | €14,069.44 |
| 6-month average income | Dashboard metric | €1,740.98 |

If a number mismatches, in order:

1. **`Tipi` values in `Transaksionet`.** `libNormalizeType_` maps the real
   vocabulary (`rimburs→refund`, `rezervim→cardHold`, `hyrje→income`,
   `shpenzime/provizion→expense`, valutë → `currencyExchange`). A value it does
   not recognise falls through to `expense` — extend the table in `Lib.gs`.
2. **Currency detection.** A display string containing `$` is USD, otherwise EUR.
   A USD account in `Llogaritë v2` must be formatted with `$` or the balance
   will be counted as EUR.
3. **Budget/car-goal cells.** Confirm the documented coordinates in
   [sheet-map.md](./sheet-map.md) still hold, or update the constants in
   `getBudget_` / `getCarGoal_`.
4. **Header lists** in `SHEETS` must match the real header cells, otherwise you
   get `sheet_mismatch` by design.

## 11. Optional: clasp

clasp can deploy from the CLI, but the repo does **not** depend on it. If you
adopt it, `.clasp.json` contains a private `scriptId` and stays git-ignored; CI
fails if it is ever committed.

## Troubleshooting

| Symptom | Cause |
|---|---|
| "my change did nothing" | you did not create a new deployment version |
| `config_missing` | `API_TOKEN` or `SPREADSHEET_ID` missing from Script Properties |
| `unauthorized` | `APPS_SCRIPT_API_TOKEN` ≠ the `API_TOKEN` property |
| `sheet_mismatch: Required sheet not found` | a legacy tab was renamed, or `setupWorkbook` has not run |
| `sheet_mismatch: … missing expected columns` | an app-managed header was edited; restore it |
| `writes_disabled` | `WRITES_DISABLED=true`, or the gateway kill switch is off |
| `upstream_timeout` | the cold read exceeded the gateway's 55 s budget; retry, or raise the tail window |
| Numbers look wrong in EUR/USD | a currency marker is missing on a USD cell |
