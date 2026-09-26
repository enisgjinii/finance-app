# Phase A — Security plan (server-side gateway + owner authentication)

Status: implemented by this phase. Scope is §71 of the product brief: **security only** — no writes, no new entities, Apps Script and the Google Sheet stay exactly as deployed.

## 1. Current architecture (before Phase A)

```text
Browser (Vite SPA)
  └─ createSheetsTransport()
       GET https://script.google.com/macros/s/<id>/exec
           ?action=getDashboard&token=<VITE_SHEETS_API_TOKEN>&…
       └─ Apps Script Web App (read-only router) → Finance Tracker — Master
```

Facts established by audit (2026-09-25):

- `apps/web/.env.local` carries `VITE_SHEETS_SCRIPT_URL` and `VITE_SHEETS_API_TOKEN`.
- Vite inlines every `VITE_*` variable into the shipped JS bundle. Anyone who loads the site (or reads its source map / network tab) holds the token and the `/exec` URL.
- The deployed Web App is reachable by anyone anonymously; the token is the only gate.
- This is tolerable **only** while every action is read-only. It becomes unacceptable the moment Phase B writes exist.

## 2. Current security problem

The Apps Script token is a **shared, static, bearer secret in public client code**. There is no concept of "who" — one leaked token = full API access forever (until manually rotated in Script Properties), and the browser is the untrusted party holding it.

## 3. Target architecture (Phase A)

```text
Browser SPA (no secrets)                Expo (future, same contract)
   │  session cookie (httpOnly) only        │
   ▼                                        ▼
/api/finance/* , /api/auth/*  ← Vercel serverless functions (thin)
   │                          api/_lib gateway (pure handlers)
   │  checks: owner session, action allowlist
   ▼
Apps Script Web App (UNCHANGED canonical backend)
   │  APPS_SCRIPT_API_TOKEN lives only in server env
   ▼
Finance Tracker — Master (canonical data store — unchanged)
```

- Google Sheet + Apps Script remain untouched as the canonical backend (§71.3).
- The browser never sees `APPS_SCRIPT_URL` or `APPS_SCRIPT_API_TOKEN`.
- `api/_lib` contains all logic as pure request→response handlers; Vercel functions and the Vite dev middleware are two thin adapters over the **same code** — no behavior drift between dev and prod.

## 4. Request flow (read example)

1. SPA: `GET /api/finance/transactions?page=1&month=2026-09` (cookie auto-attached, same origin).
2. Gateway: `requireSession()` → valid `finance_session` cookie?
   - no → `401 {code:'auth_required'}` → SPA shows the login screen.
3. Gateway: path → action allowlist (`dashboard|transactions|accounts|pending|debts|budget|car-goal|analytics` → the 8 existing Apps Script `get*` actions). Unknown → `404`. **No write actions are routable.**
4. Gateway forwards `GET ${APPS_SCRIPT_URL}?action=getTransactions&token=${APPS_SCRIPT_API_TOKEN}&…` server-side (Apps Script's 302→googleusercontent redirect is followed by Node `fetch`).
5. Authenticated responses are cached **in the gateway process** (in-memory TTL: 4 min fresh, up to 15 min stale): repeat reads answer in ~0ms; if the upstream times out after the fresh window, the last good payload is served (`x-finance-stale: 1`) instead of an error screen; concurrent identical reads coalesce into one upstream call. Cache lookups run strictly after the session check — unauthenticated requests can never read cached financial data. (Apps Script's own 60s ScriptCache remains beneath this layer.)
6. Apps Script response JSON is passed through; Zod validation still happens client-side in `@finance/sheets-client` (defense in depth: the browser validates the gateway, the gateway is validated by nothing it trusts blindly).
7. Logging (§59): method, mapped action, status, duration. Never tokens, params values, or amounts.

## 5. Authentication model

- **Provider:** Google Sign-In (GIS) ID tokens — first preferred option per §3. No client secret involved (ID token flow), which suits a serverless gateway.
- **Login:** `LoginScreen` renders the official Google button → GIS returns `credential` (an ID token) → `POST /api/auth/session {credential}`.
- **Server validation** (`api/_lib/google.ts`): verify RS256 signature against Google's published JWKS (`oauth2/v3/certs`, cached in-process 1 h), then enforce `iss ∈ {https://accounts.google.com, accounts.google.com}`, `aud === GOOGLE_CLIENT_ID`, `email === OWNER_EMAIL` (case-insensitive), `exp` sane. The owner email exists **only** in server config (§3: never hardcoded in app code).
- **Session:** stateless HMAC-signed token `base64url(payload).hex(hmac)` in an `httpOnly`, `SameSite=Lax`, `Secure` (prod) cookie, 12 h expiry, signed with server-only `SESSION_SECRET`. Payload carries `{sub, email, exp}`. Validation uses `crypto.timingSafeEqual`. No database needed.
- **Authorization:** every `/api/finance/*` request requires a valid session. Future phases keep this as the single gate (server-side, never UI-hiding-only, §56).
- **Dev without OAuth:** local development is possible before Google Cloud setup via explicit `GATEWAY_ALLOW_UNAUTHENTICATED_DEV=true` (non-production only; the UI shows a persistent "dev mode" chip so it can never be mistaken for real auth). Mock data mode (`VITE_DATA_SOURCE=mock`) skips auth entirely — it never touches the gateway.
- **Failure posture:** in production, missing config (`OWNER_EMAIL`, `GOOGLE_CLIENT_ID`, `SESSION_SECRET`, `APPS_SCRIPT_*`) → fail closed with `503 auth_not_configured`. Mobile (Phase F) reuses the same endpoints; `expo-local-authentication`/`expo-secure-store` wrap this session on-device later.

## 6. Environment variables

Server-only (Vercel project env / local root `.env` — gitignored):

| Var | Purpose |
|---|---|
| `APPS_SCRIPT_URL` | Deployed `/exec` URL |
| `APPS_SCRIPT_API_TOKEN` | Existing Script Property token |
| `OWNER_EMAIL` | Sole allowed identity |
| `GOOGLE_CLIENT_ID` | OAuth client ID (audience check) |
| `SESSION_SECRET` | HMAC key for session cookies (long random) |
| `GATEWAY_ALLOW_UNAUTHENTICATED_DEV` | `"true"` in local `.env` only; ignored in production |

Browser (public, safe in bundle):

| Var | Purpose |
|---|---|
| `VITE_DATA_SOURCE` | `sheets` (default) / `mock` |
| `VITE_GOOGLE_CLIENT_ID` | Same public client ID, for the GIS button |
| `VITE_API_BASE_URL` | Optional; defaults to same-origin `/api` |

**Removed:** `VITE_SHEETS_SCRIPT_URL`, `VITE_SHEETS_API_TOKEN` — deleted from `.env.example` and to be deleted from `apps/web/.env.local` and Vercel.

## 7. Migration sequence (executed)

1. `api/_lib` gateway (pure handlers) + `api/finance/[...path].ts` + `api/auth/[...path].ts` + `vercel.json`.
2. Vite dev middleware mounting the same handlers → `npm run dev:web` unchanged.
3. `@finance/sheets-client`: new `createGatewayTransport` (path-based, zero secrets); old direct-Apps-Script transport deleted.
4. Web app: `AuthGate` + `LoginScreen` + session hooks + Settings security panel; UI otherwise untouched (§71.7).
5. Secrets: values copied from `apps/web/.env.local` into root `.env` (never printed), browser env file stripped of secrets.
6. Verification: same dashboard values through the gateway (targets §71).

## 8. Risk analysis

| Risk | Mitigation |
|---|---|
| Google OAuth not configured yet → prod login impossible | Documented as MANUAL SETUP; dev bypass is explicit + loud + non-prod-only; fail-closed by default |
| Session secret leak = forge sessions | `httpOnly` cookie, HMAC verify with timing-safe compare, 12 h expiry, rotation = change one Vercel env var (all sessions invalidated) |
| Gateway becomes a DDoS amplifier to Apps Script | Read-only allowlist; Apps Script quota is the natural limiter; gateway is stateless and cheap to rate-limit later (§14) |
| Cookie theft (XSS) | SPA has no secret to read; cookie `httpOnly`+`SameSite=Lax`; CSP hardening deferred but noted |
| Vercel ↔ monorepo function paths | Only `api/_lib` is shared; catch-all functions are 3-line adapters — minimal breakage surface |
| Old token still in browser history/env | Token remains valid at Apps Script until rotated; MANUAL SETUP includes optional rotation in Script Properties (recommended) |

## 9. Rollback strategy

Phase A is additive: `Code.gs` and the Sheet were not modified, and the previous direct transport lives in git history (`5e93a78`). Rollback = revert the web/sheets-client/env commits, restore `apps/web/.env.local` with the VITE_SHEETS_* vars, and redeploy the static frontend. If the token is ever rotated during Phase A, rollback requires putting the new value back into the (rolled-back) browser env — so rotate only after Phase A is accepted.

## 10. Out of scope for Phase A (deliberately)

Writes, idempotency, audit log (Phase B); clients/invoices/portal (C–E); mobile (F); MCP (G). The gateway already enforces the read-only allowlist those phases will extend.
