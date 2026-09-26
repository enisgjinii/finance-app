# Security model (Phase A)

Private single-owner finance app. The rules below are implemented, not aspirational.

## Trust boundaries

```text
Browser / Expo        UNTRUSTED — holds only an httpOnly session cookie
Gateway (Vercel)      TRUSTED — APPS_SCRIPT_URL/TOKEN, OWNER_EMAIL, SESSION_SECRET
Apps Script           SEMI-TRUSTED — validated server-side; read-only by deployment
Google Sheet          CANONICAL DATA — never mutated by the app (Phase A)
```

## What the browser can and cannot do

- Cannot see: the Apps Script URL, the Apps Script token, the owner email config, the session HMAC key.
- Can do: `GET /api/finance/{dashboard|transactions|accounts|pending|debts|budget|car-goal|analytics}` and `POST/GET/DELETE /api/auth/session`.
- Anything else → 404/405. `POST` on finance routes → `405 writes_disabled` (Phase A is read-only **by the gateway itself**, not just by UI omission).

## Authentication

1. Google Sign-In (GIS) produces an ID token in the browser.
2. Gateway verifies: RS256 signature against Google's JWKS (`https://www.googleapis.com/oauth2/v3/certs`, cached 1h), `iss` ∈ {accounts.google.com}, `aud` == `GOOGLE_CLIENT_ID`, `email` == `OWNER_EMAIL`, `email_verified`, `exp`.
3. On success the gateway issues `finance_session` — an HMAC-SHA256-signed, httpOnly, SameSite=Lax (Secure in prod), 12-hour cookie. No tokens or PII are stored in it beyond `{sub,email,exp}`.
4. Every finance request re-validates the cookie server-side (timing-safe compare). Forged/expired cookies get 401 and the SPA re-shows the login screen.

`OWNER_EMAIL` is server config only — it is never shipped to the client and never hardcoded in app code.

## Authorization (future phases must keep these rules)

- Never rely on UI hiding; every mutation validates session + entity scope server-side.
- Public client links (billing details, portal) must be token-hashed, scoped, expiring, and revocable — see the master brief §14.
- MCP (§38) will call this gateway, never the Sheet directly.

## Secrets policy

| Secret | Lives in | Rotated by |
|---|---|---|
| `APPS_SCRIPT_API_TOKEN` | Apps Script Properties + Vercel env (+ local `.env`) | Edit Script Property, then env var |
| `SESSION_SECRET` | Vercel env (+ local `.env`) | Change value → all sessions invalidated |
| Google OAuth client ID | Public value (`GOOGLE_CLIENT_ID` / `VITE_GOOGLE_CLIENT_ID`) | Regenerate in Google Cloud |

Nothing in this table's secret rows may ever appear under a `VITE_*` name. `.gitignore` blocks `.env*` except `.env.example`.

## CSRF & transport

- Session cookie is SameSite=Lax; state-changing POST requires same-origin (`Origin` == request host).
- TLS: Vercel enforces HTTPS in production; Apps Script is HTTPS end to end.

## Logging (privacy-first, §59)

Gateway logs only `method path status code duration`. Apps Script logs only action names and error codes. Amounts, notes, IBAN/SWIFT, tokens and emails are never logged.

## Dev-mode bypass — the one sharp edge

`GATEWAY_ALLOW_UNAUTHENTICATED_DEV=true` disables session checks. It is:
- ignored whenever `VERCEL_ENV`/`NODE_ENV` say production,
- visibly announced in the UI (amber “Dev mode” chip),
- intended solely for local work before Google OAuth is configured.

## Pre-Phase-A exposure — rotate after acceptance

Until Phase A was deployed, the Apps Script token sat in the browser bundle. Treat it as possibly known: after accepting this phase, set a new `API_TOKEN` in Apps Script → Project settings → Script Properties and update `APPS_SCRIPT_API_TOKEN` in `.env`/Vercel. This phase kept the old value working so rollback stays trivial.

## Setup for owner authentication (manual, one time)

1. Google Cloud Console → APIs & Services → Credentials → Create OAuth client ID → type **Web application**.
2. Authorized JavaScript origins: `http://localhost:5173` (dev) + your Vercel domain.
3. Copy the client ID into `GOOGLE_CLIENT_ID` (server env) and `VITE_GOOGLE_CLIENT_ID` (apps/web/.env.local + Vercel env).
4. Set `OWNER_EMAIL` to your Google account in server env.
5. `SESSION_SECRET`: `openssl rand -hex 32` (already generated locally in `.env`; set the same or a new value in Vercel).
6. Remove `GATEWAY_ALLOW_UNAUTHENTICATED_DEV` from `.env` when verifying real login, and never set it in Vercel.
