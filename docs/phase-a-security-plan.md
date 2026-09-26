# Phase A — Security plan (historical)

> **Superseded.** This document records the security phase that introduced the
> server-side gateway. The implemented, current security model lives in
> [security.md](./security.md); the mutation model is in
> [write-model.md](./write-model.md). This file is kept for history only —
> nothing here describes the system as it is today.

## What Phase A did

Before this phase the browser held `VITE_SHEETS_SCRIPT_URL` and
`VITE_SHEETS_API_TOKEN`. Vite inlines every `VITE_*` variable into the shipped
bundle, so anyone who loaded the site held the Apps Script token and the `/exec`
URL. That is tolerable only while every action is read-only; it becomes
unacceptable the moment a write action exists.

Phase A moved the token behind a server gateway and added Google Sign-In owner
authentication:

```text
Browser SPA (no secrets)                Expo (same contract)
   │  session cookie (httpOnly) only        │
   ▼                                       ▼
/api/finance/* , /api/auth/*  ← Vercel serverless functions
   │
   ▼
Apps Script Web App
   │  APPS_SCRIPT_API_TOKEN lives only in server env
   ▼
Finance Tracker — Master
```

`api/_lib` holds all logic as pure request→response handlers; the Vercel
functions and the Vite dev middleware are two thin adapters over the same code,
so there is no behaviour drift between dev and production.

## What is still true

- The Apps Script token is server-only and never appears in a bundle.
- The owner session is an HMAC-signed, `httpOnly`, `SameSite=Lax` cookie verified
  with a constant-time compare.
- `OWNER_EMAIL` is server config only.
- Logs contain a method, a route, a status and a duration — never amounts,
  tokens, notes or bank metadata.
- The dev bypass is ignored outside production, announced in the UI, and a
  startup failure in production.

## What Phase A deliberately did not do, and later phases did

| Deferred then | Delivered now |
|---|---|
| writes, idempotency, audit log | [write-model.md](./write-model.md) |
| clients, invoices | [invoices.md](./invoices.md) |
| mobile offline cache and sync queue | `apps/mobile` |
| MCP | [mcp.md](./mcp.md) |
| kill switch | `FINANCE_WRITES_ENABLED`, documented in [security.md](./security.md) |

## Still outstanding from Phase A

The token that was once in the browser bundle is presumably known. Rotate it:
set a new `API_TOKEN` in Apps Script → Project Settings → Script Properties and
update `APPS_SCRIPT_API_TOKEN` in `.env` and in Vercel. The old value keeps
working until you replace it, so rollback stays trivial until then.
