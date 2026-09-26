# Deployment

Four deployables: the **Apps Script Web App**, the **Vercel** project (web +
gateway + MCP), the **MCP** endpoint (same Vercel project), and the **mobile**
build. The order matters: the workbook must exist before the API, and the API
before the web app.

```text
1. Google Sheet exists
2. Apps Script deployed  →  /exec URL + API_TOKEN
3. setupWorkbook run once  →  app-managed sheets created
4. Vercel env set  →  FINANCE_WRITES_ENABLED=true
5. Web app deployed
6. (optional) MCP client registered
7. (optional) mobile build
```

## 1. Google Sheet

Upload the workbook and **Save as Google Sheets**. Confirm every tab name matches
[sheet-map.md](./sheet-map.md) exactly. Note the `SPREADSHEET_ID`.

## 2. Apps Script

Follow [google-sheets-integration.md](./google-sheets-integration.md) steps 2–7.
Copy the `/exec` URL and generate an `API_TOKEN`.

## 3. One-time workbook setup

With `WRITES_DISABLED=true` still set, run `setupWorkbook_` from the editor (or
`POST /api/finance/workbook/setup`). It creates only the missing app-managed
sheets and is safe to repeat. Verify the response lists the sheets under
`created`/`existing`.

## 4. Vercel environment variables

Project → Settings → Environment Variables. **Server-only** — none of these may
use a `VITE_` prefix.

| Variable | Required | Value |
|---|---|---|
| `APPS_SCRIPT_URL` | yes | the `/exec` URL |
| `APPS_SCRIPT_API_TOKEN` | yes | the `API_TOKEN` Script Property |
| `OWNER_EMAIL` | yes | your Google account, lowercase |
| `GOOGLE_CLIENT_ID` | yes | OAuth client ID, type *Web application* |
| `SESSION_SECRET` | yes | `openssl rand -hex 32`, ≥ 32 chars |
| `FINANCE_WRITES_ENABLED` | yes | `false` for the first deploy, `true` afterwards |
| `GATEWAY_ALLOW_UNAUTHENTICATED_DEV` | **never** | must be unset in production |
| `RATE_LIMIT_MAX` | no | default 120 |
| `RATE_LIMIT_WINDOW_MS` | no | default 60000 |
| `MAX_REQUEST_BODY_BYTES` | no | default 262144 |
| `MCP_CLIENTS` | for MCP | `clientId:sha256hex:scope,scope;…` |
| `MCP_SHARED_SECRET` | optional | single trusted remote client, all scopes |
| `MCP_SESSION_SECRET` | optional | pins the MCP session HMAC key; random per process by default |

**Public** variables (safe in a bundle, set in the same screen):

| Variable | Value |
|---|---|
| `VITE_DATA_SOURCE` | `sheets` |
| `VITE_GOOGLE_CLIENT_ID` | the same client ID as above |

`vercel.json` pins the build (`npm run build:web`) and output
(`apps/web/dist`), and gives the functions a 60 s ceiling. `installCommand` is
`npm install`; CI uses `npm ci` so the lockfile is verified.

### First deploy, in order

1. Deploy with `FINANCE_WRITES_ENABLED=false`. Login and confirm reads work.
2. Confirm `GET /api/finance/health` reports `writesEnabled: false` with a
   reason, and that the app shows the kill-switch banner.
3. Set `FINANCE_WRITES_ENABLED=true` and redeploy. No rebuild of the frontend is
   needed — it is a server variable.
4. Create one transaction from the UI. Confirm it appears in `Finance Tx v1` and
   that the dashboard updates immediately.

## 5. Google OAuth

1. Google Cloud Console → APIs & Services → Credentials → **Create OAuth client
   ID** → **Web application**.
2. Authorized JavaScript origins: `https://<your-vercel-domain>` and
   `http://localhost:5173` for development.
3. Put the client ID in `GOOGLE_CLIENT_ID` (server) and `VITE_GOOGLE_CLIENT_ID`
   (public).
4. No client secret is needed anywhere: the gateway verifies the **ID token**
   (RS256 signature + `aud` + `email`), not an access-token exchange.

## 6. MCP endpoint

The endpoint is `https://<your-domain>/mcp`, served by
`api/mcp/[...path].ts` from the same deployment.

```bash
openssl rand -hex 32                   # the token given to the client
printf '%s' 'THE_TOKEN' | shasum -a 256  # the digest stored by the gateway
```

Set `MCP_CLIENTS=chatgpt:<digest>:finance.read,finance.write,finance.invoices`
and redeploy. Only the digest is stored; the token exists only in the client.

Verify:

```bash
curl -i https://<your-domain>/mcp -H 'Authorization: Bearer wrong'      # 401 + challenge
npx @modelcontextprotocol/inspector                                     # point at the URL
```

Full connection instructions: [mcp.md](./mcp.md).

## 7. Mobile

```bash
npm --workspace apps/mobile install
EXPO_PUBLIC_FINANCE_API_URL=https://<your-domain> npm --workspace apps/mobile run start
```

The app authenticates with the same owner session cookie, held in
`expo-secure-store`. It never receives the Apps Script URL or token. For a
release build, use EAS:

```bash
npx eas build --platform android --profile production
```

## 8. Rollback

| Layer | How |
|---|---|
| Web/gateway/MCP | Vercel → Deployments → promote a previous build |
| Apps Script | Deploy → Manage deployments → previous version → **Rollback** |
| Sheet data | File → Version history → restore |
| Freeze writes | `FINANCE_WRITES_ENABLED=false`, and/or the `WRITES_DISABLED` Script Property |

Full procedure and audit steps: [security.md](./security.md).

## 9. Post-deploy checklist

```bash
curl -s https://<your-domain>/api/finance/health -b 'finance_session=…' | jq
```

- [ ] `authConfigured: true`, `financeConfigured: true`
- [ ] `writesEnabled: true` and no `configProblems`
- [ ] `appSheets` lists all nine app-managed sheets
- [ ] Login works with the real Google account; the dev chip is absent
- [ ] A transaction created in the UI appears in `Finance Tx v1`
- [ ] The dashboard reflects it immediately (no stale figures)
- [ ] Submitting the same form twice creates one row
- [ ] Voiding a transaction removes it from totals and keeps the row
- [ ] `GET /api/finance/audit` shows the actions
- [ ] `POST /api/mcp` with the bearer token returns a tool list
- [ ] `npm run verify` passes locally
