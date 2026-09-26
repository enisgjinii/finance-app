# Google Sheets integration guide (read-only Phase 2)

This connects the web app to your real **“Finance Tracker — Master”** Google Sheet through a read-only Google Apps Script API. No step assumes you have used Apps Script before.

The data flow:

```text
Google Sheet → Apps Script Web App → packages/sheets-client → React web (read-only)
```

---

## 1. Make sure the workbook is a Google Sheet

The audit was done from `Finance Tracker — Master.xlsx`. If you haven't already:

1. Open <https://drive.google.com> → **New → File upload** → choose the `.xlsx`.
2. Open the uploaded file → **File → Save as Google Sheets**.
3. Confirm the tab names match `docs/sheet-map.md` exactly, including `Llogaritë v2`, `Në pritje`, `Borxhet`, `Buxheti`, `Objektivi Financiar 2026` (accents matter — the API looks them up by exact name).

Copy the workbook URL. It looks like:

```text
https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit#gid=0
```

The long part between `/d/` and `/edit` is your **SPREADSHEET_ID**.

## 2. Create / open the Apps Script project

1. Open the Google Sheet in your browser.
2. Menu: **Extensions → Apps Script**. (First time: Google shows a welcome dialog — accept; it opens a script editor tab.)
3. In the editor, click the project name (top left, “Apps Script” or untitled) → **Rename** → `Finance Tracker API`.
4. If the editor doesn't show file lists on the left: click the `+` next to “Project”.

## 3. Paste the generated Apps Script files

The backend is a **single self-contained file**:

1. In the editor open the default `Code.gs`, delete any template content, paste the entire contents of `google-apps-script/Code.gs` from this repo, save (Cmd+S).
2. Delete every other `.gs` file in the project (Config, Handlers, Mappers, SheetsRead if present) — they belong to an older draft and redeclaring functions like `legacyId_`/`isOpenStatus_` with different behavior breaks the API.

Also set the manifest: sidebar → **Project Settings** → check **Show "appsscript.json" manifest file in editor** → a new `appsscript.json` file appears → replace its contents entirely with `google-apps-script/appsscript.json` from this repo → save.

After every code change: **Deploy → Manage deployments → Edit → Version: New version → Deploy** (the `/exec` URL keeps serving the old version otherwise).

⚠️ Do not create any function named `doPut/doPatch` or paste write code — Phase 2 has none, and the granted OAuth scope is `spreadsheets.readonly` only.

## 4. Set the API token (and spreadsheet id)

1. Generate a strong token in your terminal (never commit the output):

   ```bash
   openssl rand -hex 24
   ```

2. In the Apps Script editor: sidebar **Project settings** (gear icon) → expand **Script Properties** → **Add script property**.
3. Add exactly these two properties:

   | Property | Value |
   |---|---|
   | `SPREADSHEET_ID` | the id from step 1 |
   | `API_TOKEN` | the random string you generated |

4. Click **Save** on the properties panel.

If `API_TOKEN` is missing the API fails closed: every request returns `unauthorized` — that is intentional.

## 5. Test the script before deploying

1. In the editor, choose **Run → Debug** (function `doGet` doesn't need a test; just authorize when prompted).
2. Google shows an access dialog: choose your account → **Advanced** → **Go to … (unsafe)** (it's your own script) → **Allow**. This grants the read-only Sheets scope.
3. Then verify with the manual test in step 8 after deploying (Apps Script testing inside the editor is limited for Web Apps).

## 6. Deploy as a Web App

1. Editor top right: **Deploy → New deployment**.
2. Click the gear next to “Select type” → choose **Web app**.
3. Fill in:
   - **Description:** `Finance Tracker API v1 (read-only)`
   - **Execute as: `Me`** (this is the access option to select — the app runs as you, the Sheet owner)
   - **Who has access: `Anyone`** ⚠️ **NOT** “Anyone with Google account”. The token check is what protects the API; “Anyone” allows the browser (non-Google session) to reach it. Anonymous calls without the token still get `unauthorized`.
4. Click **Deploy** → authorize again if asked.
5. Google shows a **Web app URL** ending in `/exec`. **Copy it.** (Every re-deploy requires choosing “New version” in **Deploy → Manage deployments**, otherwise the URL keeps serving old code.)

## 7. Put the URL and token in the SERVER environment (not the browser)

Since Phase A the browser never holds the Apps Script URL or token. Copy the values into the **repo-root** `.env` (local dev) and the Vercel project's Environment Variables (production):

```ini
# .env (repo root) — server-only, git-ignored
APPS_SCRIPT_URL=https://script.google.com/macros/s/XXXXXXXX/exec
APPS_SCRIPT_API_TOKEN=<the openssl rand value from step 4>
OWNER_EMAIL=your@gmail.com
GOOGLE_CLIENT_ID=<from Google Cloud Console — see docs/security.md>
SESSION_SECRET=<openssl rand -hex 32>
GATEWAY_ALLOW_UNAUTHENTICATED_DEV=true   # local only; remove to test real login; never set in Vercel
```

And `apps/web/.env.local` keeps only public settings:

```ini
VITE_DATA_SOURCE=sheets
VITE_GOOGLE_CLIENT_ID=<same client ID>
```

Restart `npm run dev:web` after changing either file. See [docs/security.md](./security.md) for the full model.

## 8. How to test the API

With `curl` (replace values):

```bash
# authorize + dashboard
curl -s -X POST "https://script.google.com/macros/s/XXXXXXXX/exec" \
  -H "Content-Type: text/plain" \
  -d '{"token":"YOUR_TOKEN","action":"getDashboard","params":{}}'
```

Expected: `{"ok":true,"action":"getDashboard","data":{...}}`.

Also try these actions with the same pattern:

| action | notes |
|---|---|
| `getAccounts` | `{}` params |
| `getPendingPayments` | `{}` params |
| `getDebts` | `{}` params |
| `getTransactions` | e.g. `"params":{"page":1,"pageSize":25,"month":"2026-09","search":"lunch"}` |
| `getBudget` / `getCarGoal` / `getAnalyticsSummary` | `{}` params |

Sanity checks:

- Wrong token → `{"ok":false,"error":{"code":"unauthorized",...}}`
- Renamed/missing sheet → `code:"sheet_mismatch"` with the missing column names in the message
- Responses are all integers for `*Cents` fields (that's the wire contract)

Then run the UI:

```bash
npm run dev:web
```

In sheets mode the app renders real data; opening the quick-add modal shows the read-only notice (writes are Phase 3). To develop UI offline, set `VITE_DATA_SOURCE=mock`.

## 9. Verify totals against the Sheet

Compare the app numbers with the workbook cells (validation targets from the 2026-09-25 snapshot):

| Figure | App shows | Workbook source | Snapshot value |
|---|---|---|---|
| Total money | Dashboard hero | sum of `Llogaritë v2` rows with `Në total? = PO` | €2,469.20 |
| This month spending | Dashboard metric | current-month `Transaksionet` expenses − refunds, excl. transfers/holds/exchange | €626.57 |
| Pending EUR / USD | Dashboard + Business | `Në pritje` open rows, per currency | €1,750 / $2,450 |
| Active pending clients | Business card | open row count | 4 |
| Active debt | Planning card | `Borxhet` remaining sum | €375 |
| Car fund / goal | Hero side panel | `Objektivi Financiar 2026` derived values | €1,094.20 / €25,000 |
| 2026 total income | API `analytics.incomeYtdCents` | ledger EUR income this year | €14,569.44 |
| 2026 freelance+contracting | Business card | business-scope subset | €14,069.44 |
| 6-month average income | Dashboard metric | trailing 6 ledger months | €1,740.98 |

These are **validation targets, never app constants** — if the live Sheet disagrees with the snapshot, the Sheet wins and the app must show the Sheet's number.

If a number mismatches, in order:

1. Check the `Tipi` values in `Transaksionet` — any value not covered by `mapType_()` in `Mappers.gs` falls back to the `Në shpenzime?` flag; extend the regex table with your real values.
2. Check currency detection: `Shuma` strings containing `$` map to USD, otherwise `Valuta`-style codes; EUR is the default.
3. Budget/car-goal cards: adjust the label keywords in `Config.gs` (`budgetLabels`, `carGoalLabels`) to match your actual row labels in `Buxheti` / `Objektivi Financiar 2026`.
4. `docs/sheet-map.md` header lists must match real header cells, otherwise you'll get `sheet_mismatch` by design.

## Manual configuration recap (only you can do these)

- Upload/keep the Google Sheet and note `SPREADSHEET_ID`.
- Paste the 6 files into Apps Script and set both Script Properties.
- Authorize the script (step 5) and deploy (step 6) — Google shows the `/exec` URL only there.
- Fill `apps/web/.env.local`.
- Verify the table in step 9 and report which figures mismatch before any write phase is attempted.
