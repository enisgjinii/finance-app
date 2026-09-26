# Security model

Private single-owner finance system. Every rule below is implemented and
enforced in code, not aspirational.

## Trust boundaries

```text
Browser / Expo        UNTRUSTED — holds only an httpOnly session cookie
Remote MCP client     UNTRUSTED — holds a bearer token bound to fixed scopes
Gateway (Vercel)      TRUSTED — Apps Script credentials, owner identity, HMAC key
Apps Script           SEMI-TRUSTED — validated server-side; token + lock
Google Sheet          CANONICAL DATA
```

## Threat model

| Threat | Control |
|---|---|
| Stolen Apps Script token | Never leaves server env. Not in any bundle, query string or log. The Apps Script Web App is "Anyone" but every call requires the token, which is compared in constant time. |
| Forged session cookie | HMAC-SHA256 signature verified with `timingSafeEqual`, 12 h expiry, `{sub, email, exp}` only. |
| Stolen session cookie | `httpOnly`, `SameSite=Lax`, `Secure` under HTTPS. A cross-site request cannot read it, and a cross-site state change is rejected twice over (Origin comparison and `Sec-Fetch-Site`). |
| CSRF | Same-origin check on every state change, plus a `Sec-Fetch-Site` guard. Non-browser clients (no `Origin`) are unaffected. |
| Owner impersonation | `OWNER_EMAIL` is server config only. The ID token's `email` claim must match after RS256 verification, and a validly signed session for a different email is still refused on every request. |
| OAuth token replay | RS256 signature verified against Google's live JWKS, plus `iss`, `aud`, `exp`, `email_verified`. |
| XSS reading a secret | The browser has no secret to read. `X-Content-Type-Options: nosniff` on every response. |
| Unauthorised MCP access | Bearer token compared in constant time against a SHA-256 digest; only the granted scopes are reachable; a scope-less client sees **no write tools at all** in `tools/list`. |
| MCP scope escalation | The adapter re-stamps the authenticated scopes onto every gateway request, so a request cannot widen its own authority. |
| Spreadsheet formula injection | Every written string passes through `libSafeCell_` (`=`, `+`, `-`, `@`, tab, CR prefixed with an apostrophe) and `libUnescapeCell_` on read. CSV export uses the same rule. |
| Duplicate financial record | Idempotency keys, checked before *and* under the lock. The gateway never auto-retries a write. |
| Lost update | `expectedSyncVersion` → `409 version_conflict`. The write is not applied. |
| Wildcard CORS on a finance API | No CORS headers at all on the web API. The MCP endpoint allows exactly `https://chatgpt.com`. |
| Request flooding / quota burn | Fixed-window per-identity rate limit (default 120/min) and a hard body-size cap. |
| Upstream failure exposing internals | Error bodies carry a stable code and a safe message. No stack traces, no upstream text, no amounts. |
| Secret in logs | The logger is an allow-list: request id, method, route, operation, status, duration, code. Amounts, descriptions, notes, invoice content, tokens, cookies, IBAN/SWIFT and uploaded content can never appear. |
| Forged or oversized attachment | The request carries only a Drive file id. Name, MIME type and size are resolved from Drive server-side and validated there (PDF/JPEG/PNG/WebP, ≤ 25 MB), so a client cannot assert something untrue about a file. Only metadata is stored; the bytes live in Drive. |
| Path traversal in a filename | `libSafeFileName_` strips `/ \ : * ? " < > |` and control characters. |
| IDOR | Every id is an opaque `tx_…`/`inv_…` value looked up server-side. There is no user other than the owner, and the owner check runs on every request. |
| Public MCP endpoint | 401 with an RFC 6750 `WWW-Authenticate` challenge; no token hint in the response. |
| Committing a secret | CI blocks secrets under `VITE_`/`EXPO_PUBLIC_`, committed `.env`, key material and `.clasp.json`; a history scan looks for real credential shapes. |

## What the browser can and cannot do

**Cannot see:** the Apps Script URL, the Apps Script token, `OWNER_EMAIL`,
`SESSION_SECRET`, any Google OAuth secret, the MCP client registry, bank
metadata (IBAN/SWIFT) or any Drive credential.

**Can do:** `GET /api/finance/{dashboard|transactions|accounts|pending|debts|budget|car-goal|analytics|clients|invoices|recurring|settings|audit|overview|analytics-live|forecast|search|health}` and the documented mutations, plus `GET|POST|DELETE /api/auth/session`.

Anything else is `404`/`405`. A `POST` to a read-only segment is an explicit
`405 method_not_allowed` — never a silent no-op.

## Authentication

1. Google Sign-In (GIS) produces an ID token in the browser.
2. `POST /api/auth/session {credential}` → the gateway verifies the RS256
   signature against Google's published JWKS (cached 1 h in process), then
   `iss ∈ {accounts.google.com}`, `aud === GOOGLE_CLIENT_ID`,
   `email === OWNER_EMAIL`, `email_verified`, `exp`.
3. On success the gateway issues `finance_session`: HMAC-SHA256-signed,
   `httpOnly`, `SameSite=Lax`, `Secure` in production, 12 h. The payload is
   `{sub, email, exp}` — nothing else.
4. Every finance request re-validates the cookie server-side and re-checks the
   owner email.

## Authorization

- Never rely on UI hiding. Every mutation validates the session, the scope and
  the entity server-side.
- MCP scopes: `finance.read` (read tools and resources), `finance.write`
  (transactions, pending, debts, budget, clients), `finance.invoices` (invoice
  mutations), `finance.admin` (settings, workbook setup).
- A client without a scope does not merely fail on call — the tool is absent
  from `tools/list`.
- Resources go through the same gateway call as tools, so they cannot bypass
  authorization.

## The kill switch

`FINANCE_WRITES_ENABLED` must be exactly `true` for mutations to be allowed.
Anything else means writes are off. This is a deliberate fail-safe: a missing or
misspelled variable can never open production writes.

With writes off: reads work normally, mutations return `503 writes_disabled`,
and the web UI shows a persistent banner with the reason.

## Maintenance and recovery

Because the Google Sheet is the source of truth:

1. **Read-only maintenance mode** — set `FINANCE_WRITES_ENABLED=false` in
   Vercel and redeploy (or just restart the function). Reads keep working.
2. **Apps Script emergency brake** — in the Apps Script editor, Project Settings →
   Script Properties, add `WRITES_DISABLED` = `true`. Every mutation then fails
   with `writes_disabled` even if the gateway is misconfigured. Remove the
   property to re-enable.
3. **Both brakes at once** for a full freeze.
4. **Sheet recovery** — File → Version history → restore a version. The
   app-managed sheets are restored with everything else.
5. **Apps Script rollback** — Deploy → Manage deployments → select the previous
   version → Rollback. Because `Code.gs` + `Lib.gs` are the source of truth in
   git, the previous source is in the git history.
6. **Audit after an incident** — `finance_get_audit_log` (MCP) or the Settings →
   Diagnostics panel. Every write records entity, action, actor, request id and
   the version transition.

## Secrets policy

| Secret | Lives in | Rotated by |
|---|---|---|
| `APPS_SCRIPT_API_TOKEN` | Apps Script `API_TOKEN` property + server env | Edit the property, then the env var. Both are required. |
| `SPREADSHEET_ID` | Apps Script `SPREADSHEET_ID` property | Edit the property. Not a secret, but still server-only. |
| `SESSION_SECRET` | server env | Change the value → every session is invalidated immediately. |
| Google OAuth client ID | server env + `VITE_GOOGLE_CLIENT_ID` (public value) | Regenerate in Google Cloud. |
| MCP client tokens | given to the client; only the SHA-256 digest in `MCP_CLIENTS` | Replace the token, recompute the digest, redeploy. |
| `MCP_SHARED_SECRET` | server env | Change the value. |

Nothing in the secret rows may ever appear under a `VITE_` or `EXPO_PUBLIC_`
name. `.gitignore` blocks `.env*` except `.env.example`, and CI enforces it.

## Dev-mode bypass — the one sharp edge

`GATEWAY_ALLOW_UNAUTHENTICATED_DEV=true` disables the session check. It is:

- ignored whenever `VERCEL_ENV`/`NODE_ENV` say production;
- a **startup failure** in production — the gateway refuses to serve finance
  routes with `503 config_missing` rather than quietly honouring it;
- announced in the UI with a persistent "dev mode" chip;
- intended only for local work before Google OAuth is configured.

## Pre-Phase-A exposure — rotate after acceptance

Before the gateway existed, the Apps Script token was in the browser bundle.
Treat it as possibly known: after accepting this work, set a **new** `API_TOKEN`
in Apps Script → Project Settings → Script Properties and update
`APPS_SCRIPT_API_TOKEN` in `.env` and in Vercel. The old value keeps working at
Apps Script until you replace it, so rollback stays trivial until then.

## Manual setup (one time, owner only)

1. Google Cloud Console → APIs & Services → Credentials → Create OAuth client ID
   → type **Web application**.
2. Authorized JavaScript origins: `http://localhost:5173` and your Vercel domain.
3. `GOOGLE_CLIENT_ID` in server env; the same value in `VITE_GOOGLE_CLIENT_ID`
   for `apps/web/.env.local` and in Vercel.
4. `OWNER_EMAIL` in server env.
5. `SESSION_SECRET`: `openssl rand -hex 32`.
6. `FINANCE_WRITES_ENABLED=true` — but only after `setupWorkbook` has run.
7. Remove `GATEWAY_ALLOW_UNAUTHENTICATED_DEV` when verifying the real login, and
   never set it in Vercel.
