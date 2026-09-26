# Mobile app

Expo / React Native. The app reuses `finance-engine`, `validation` and the typed
`sheets-client` — **no financial logic and no request shapes are reimplemented in
a screen**.

```text
app/*.tsx screens  →  src/sync/offline.ts  →  @finance/sheets-client  →  /api/finance/*
                              │  ▲                                        ▲
              SQLite snapshot │  │ write queue                    httpOnly session cookie
              (instant paint) └──┘ (offline writes)               stored in expo-secure-store
```

## What is actually implemented

| Route | Purpose |
|---|---|
| `app/index.tsx` | redirect to the app or the sign-in screen |
| `app/sign-in.tsx` | session sign-in, or a setup screen when the API URL is missing |
| `app/(app)/_layout.tsx` | session gate **and** the biometric lock |
| `app/(app)/index.tsx` | overview — balances, month flow, YTD, forecast horizons |
| `app/(app)/transactions.tsx` | paginated, searchable ledger |
| `app/(app)/pending.tsx` | receivables, split by currency |
| `app/(app)/invoices.tsx` | invoice list, status and remaining balance |

Every screen has a loading state, an empty state, an error state, an
honest offline banner, and pull-to-refresh.

**Mobile is read-and-queue.** Screens read; the only queued write path is
`writeOffline`, and no screen calls it yet. Creating and editing transactions,
invoices, debts and budget limits happen on the web app, where the full write
contract, the duplicate-row guard and the audit trail are visible. This is a
deliberate scope decision, not a missing feature: a mobile create form that
cannot show the user what will be written to their ledger is worse than none.
The queue, the idempotency key handling and the invalidation map are all built
and typechecked, so adding a write screen is a UI task, not a data-layer one.

## Authentication

The gateway owns authentication. `POST /api/auth/session` exchanges a Google
credential for an `httpOnly` session cookie; the app never sees a password, an
Apps Script URL, or a token.

**The current sign-in screen takes the session cookie from the web app.** That is
honest and it works, but it is not the intended end state: a production build
should run the Google Identity Services flow in an in-app browser
(`expo-auth-session` + `expo-web-browser`) and post the credential itself, so the
owner never copies a cookie by hand. That is the one deliberate gap in the mobile
app, and it needs two more dependencies rather than a rewrite.

What is true today:

- The cookie lives in **`expo-secure-store`**, backed by the iOS keychain and the
  Android Keystore. Never AsyncStorage, never a query string, never a log line.
- React Native has no cookie jar, so `src/api/client.ts` replays the stored cookie
  on each request and captures a new `Set-Cookie` after sign-in. Only the
  `name=value` pair is stored — the `HttpOnly`, `Secure` and `Path` attributes
  belong to a browser cookie store and are discarded.
- `expo-local-authentication` gates the app when the device has biometrics
  enrolled, and **fails closed**: an erroring or unavailable check leaves the app
  locked rather than skipping the check.
- The app receives **no** server credentials. `APPS_SCRIPT_URL`,
  `APPS_SCRIPT_API_TOKEN`, `SESSION_SECRET` and the Google OAuth secrets are
  never Expo env vars.
- There is **no** `EXPO_PUBLIC_DEV_BYPASS_TOKEN`. A value under an
  `EXPO_PUBLIC_` prefix is inlined into the shipped bundle, where anyone who
  installs the app can read it. Local development uses the gateway's own
  `GATEWAY_ALLOW_UNAUTHENTICATED_DEV` flag, which lives in server env.

## Offline reads

`src/storage/cache.ts` writes one snapshot per read segment to SQLite after every
successful read:

`dashboard` · `overview` · `transactions` · `accounts` · `pending` · `debts` ·
`budget` · `carGoal` · `clients` · `invoices` · `recurring` · `settings` ·
`analytics` · `forecast` · `search` · `audit` · `health`

`readOffline` serves the snapshot immediately, refreshes in the background, and
falls back to the snapshot when the network is gone. A failed background refresh
is swallowed on purpose: the cache is still valid and the banner already tells the
user what they are looking at.

Amounts are cached as the integer cents the wire contract uses. A cache that
stores floats is a cache that eventually disagrees with the ledger.

## Offline writes — the no-duplication guarantee

```text
submit
  │
  ├─ online   → send with the idempotency key → invalidate affected reads
  │
  └─ offline  → enqueue { action, body, idempotencyKey }
                     ▲
                     └── minted ONCE, here, and stored with the row
```

`src/storage/queue.ts` drains the queue FIFO on app open and whenever
connectivity returns. Three properties make a duplicate impossible:

1. **The idempotency key is minted once, at enqueue time, and persisted** with
   the row. It is never regenerated on retry, so a retry is a *replay* to the
   server even if the device reboots mid-request.
2. **`Finance Idempotency v1` returns the original result for a repeated key.**
   The drain treats `duplicate_request` as success and removes the row, which
   closes the window where the server accepted the write but the device crashed
   before recording it.
3. **Order is preserved.** Two queued writes to the same record must not be
   reordered, or the second would be refused on a stale `expectedSyncVersion`.

### Retry policy

Retried only on a connectivity failure (`network`, `timeout`). A typed rejection
means the request was *understood and refused*, so replaying it would fail
identically: it is dropped from the queue and surfaced, never retried forever.
`writes_disabled`, `version_conflict`, `validation_failed`, `forbidden` and
`not_found` all land in that bucket.

### Sync state

`AppProviders` owns the queue size, the oldest cached timestamp and the last
drain error. `OfflineBanner` renders them, so a phone showing week-old numbers
says so instead of pretending.

## Money

Every amount renders through `formatCents` with its explicit currency. No screen
shows a bare number, and EUR is never converted to USD — receivables and balances
accumulate per currency, because there is no rate to convert between them.

## Known limitations

- `Debt` amounts are EUR-only. Neither `Borxhet` nor `Finance Debt v1` has a
  currency column; supporting a second currency needs a new app sheet version.
- No create/edit screens (see above).
- Sign-in by cookie paste rather than an in-app Google flow (see above).
- Push notifications for a drained queue are not implemented; the banner updates
  on next foreground, refresh, or app open.

## Local development

```bash
npm --workspace apps/mobile run typecheck
EXPO_PUBLIC_FINANCE_API_URL=https://<your-gateway> npm --workspace apps/mobile run start
```

Put the same variable in `apps/mobile/.env` for a persistent local setup. A
missing `EXPO_PUBLIC_FINANCE_API_URL` renders a setup screen naming the exact
variable and the exact command — it never silently falls back to data that looks
real, and it never throws on launch.

Plain `http://` is accepted only for `localhost`, `127.0.0.1` and the Android
emulator host `10.0.2.2`, and only outside production. Any other non-https URL is
refused with a message saying why.
