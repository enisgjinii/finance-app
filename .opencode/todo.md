# Mission: production-ready finance platform (Phases 0-12 of master brief)

Status: backend, web and mobile all COMPLETE and verified. `npm run verify` green.

## M0: Baseline audit | status: completed
### T0.1: Baseline | status: completed
- [x] S0.1.1: `npm ci` / `npm run typecheck` / `npm test` (28 pass) / `npm run build:web` all green at HEAD 87c233f
- [x] S0.1.2: Repo, `api/_lib`, `packages/*`, `google-apps-script/Code.gs`, all docs and tests read
- [x] S0.1.3: No pre-existing failures.
- [x] S0.1.4: Real MCP SDK latest is `1.30.1` (NOT a "v2 line / 2026-07-28" as the brief assumed) — verified against the npm registry; using 1.30.1 and documenting the deviation.

## M1: Shared domain layer | status: completed
### T1.1: finance-engine | status: completed
- [x] S1.1.1: Analytics (YTD, savings rate, rolling windows, receivables + aging, budget util, runway, breakdowns, car-goal projection)
- [x] S1.1.2: Forecast (KNOWN vs ESTIMATED, 7/30/90d, confidence, bounded items)
- [x] S1.1.3: Invoice integer-cent math + recurring date math
- [x] S1.1.4: `DEBT_CURRENCY` documented as EUR-only (no currency column exists in `Borxhet` or `Finance Debt v1`)
- [x] S1.1.5: Per-line VAT is pinned by a test, so a change to tax-on-subtotal fails loudly
- [x] S1.1.6: 64 tests pass
### T1.2: validation | status: completed
- [x] S1.2.1: Mutation request/response schemas (positive-cents, transfer/fx superRefine, expectedSyncVersion)
- [x] S1.2.2: Invoice / client / audit / settings / forecast / analytics / search / overview schemas
- [x] S1.2.3: Centralized error model with a fixed code→status map
- [x] S1.2.4: 28 tests pass
### T1.3: sheets-client | status: completed
- [x] S1.3.1: Full typed gateway client (reads + mutations + derived reads)
- [x] S1.3.2: Mock backend implements real mutations so dev exercises the whole pipeline
- [x] S1.3.3: 37 tests pass

## M2: Apps Script write layer | status: completed
### T2.1: Code.gs + Lib.gs | status: completed
- [x] S2.1.1: Idempotent `setupWorkbook` + strict header verification (`sheet_mismatch` on drift)
- [x] S2.1.2: LockService + idempotency store + audit log + monotonic cache generation
- [x] S2.1.3: Transaction / pending / debt / budget / car-goal mutations; void semantics; no hard deletes
- [x] S2.1.4: Invoice + client + recurring + settings mutations
- [x] S2.1.5: Formula-injection sanitization (`libSafeCell_`) with an exact inverse (`libUnescapeCell_`)
- [x] S2.1.6: Read model merges legacy sheets with app-managed sheets
- [x] S2.1.7: Attachment metadata is RESOLVED FROM DRIVE (`resolveDriveAttachment_`), never supplied by the client
- [x] S2.1.8: `getAuditLog_` supports server-side `entityId`/`entityType` filters applied before the limit
- [x] S2.1.9: `attachReceipt_` and `detachReceipt_` enforce `expectedSyncVersion`, like every other update
- [x] S2.1.10: `libUnescapeCell_` only strips a real escape prefix, so a value starting with an apostrophe is lossless
- [x] S2.1.11: 79 tests pass against the REAL deployed sources via a vm sandbox + fake Spreadsheet + fake Drive

## M3: Gateway | status: completed
### T3.1: REST API | status: completed
- [x] S3.1.1: Mutation routing + validation + optimistic concurrency (`version_conflict`)
- [x] S3.1.2: CSRF (Origin + Sec-Fetch-Site), rate limit, request ids, body limits, kill switch
- [x] S3.1.3: Targeted cache invalidation via `WRITE_INVALIDATES`
- [x] S3.1.4: Privacy-preserving allow-list logging + route id collapsing
- [x] S3.1.5: Production fails closed on misconfiguration
- [x] S3.1.6: The MCP shared secret is compared in constant time, like the client registry
- [x] S3.1.7: The rate limiter enforces its bucket cap, so an unauthenticated caller cannot grow memory
- [x] S3.1.8: 72 tests pass

## M4: MCP server | status: completed
- [x] S4.1: Official SDK 1.30.1, stdio + Streamable HTTP (web-standard transport, stateless)
- [x] S4.2: 20+ tools, 6 resources, scopes, annotations, in-process gateway reuse
- [x] S4.3: `finance_attach_receipt` / `finance_detach_receipt` exposed, sharing the web app's Drive-id rule
- [x] S4.4: 52 tests pass through the official SDK client

## M5: Web | status: completed
### T5.1: Data layer | status: completed
- [x] S5.1.1: `hooks/queries.ts` + `hooks/mutations.ts` — `retry: false` on every write, targeted invalidation, `newIdempotencyKey` minted per intent
- [x] S5.1.2: `services/financeApi.ts` on the shared `@finance/sheets-client`
- [x] S5.1.3: `lib/types.ts` aliases the engine + validation wire types (no hand-written envelopes)
- [x] S5.1.4: `lib/describeError.ts` maps every error code to a specific message
- [x] S5.1.5: `useToast` is a real context (`ToastProvider` in `main.tsx`), not page-local state
### T5.2: Screens | status: completed
- [x] S5.2.1: Dashboard (hero, metrics, cash flow, pending, analytics, forecast), scope tabs, kill-switch banner
- [x] S5.2.2: Transactions — server-side search/filters, pagination, no fake filters
- [x] S5.2.3: Accounts — explicitly read-only, with the documented rationale instead of a dead "Add" button
- [x] S5.2.4: Business — pending, debts, budget, car goal, clients, all with real mutations
- [x] S5.2.5: Planning — budget limits, car goal, debts, recurring
- [x] S5.2.6: Invoices — create, line items, tax, discount, status lifecycle, payment, cancel, duplicate, printable sheet
- [x] S5.2.7: Settings — server-backed business identity, invoicing config, reserves, security, diagnostics
- [x] S5.2.8: `TransactionEditor` and `TransactionDetail` (edit, void with reason, duplicate, Drive-id receipt attach, per-record audit)
### T5.3: Shell | status: completed
- [x] S5.3.1: `App.tsx` renders each page explicitly so every prop contract is compiler-checked
- [x] S5.3.2: `Header` debounces search (300 ms) so typing is one request, not twelve
- [x] S5.3.3: Command palette wired to real actions; `index.html` given a title, charset, viewport and inline favicon
- [x] S5.3.4: 437 i18n keys in EN + SQ, in parity, every `t('…')` verified to resolve by a CI guard
- [x] S5.3.5: All 52 new CSS classes styled, plus a print stylesheet for the invoice sheet
- [x] S5.3.6: Dead code removed (`AddTransactionModal`, `writeLocalAddition`, 111 unused i18n keys)

## M6: Mobile | status: completed
### T6.1: Data layer | status: completed
- [x] S6.1.1: Reuses `@finance/sheets-client` — the hand-written duplicate request types were deleted, not maintained
- [x] S6.1.2: Read-model types derived from `typeof finance`, so a contract change is a compile error
- [x] S6.1.3: Cookie transport (`src/api/client.ts`) — RN has no cookie jar, so the keystore cookie is replayed manually
- [x] S6.1.4: `EXPO_PUBLIC_DEV_BYPASS_TOKEN` REMOVED — an `EXPO_PUBLIC_` value is inlined into the shipped bundle
- [x] S6.1.5: `API_CONFIG` validates instead of throwing, and refuses non-https outside local dev
### T6.2: Offline | status: completed
- [x] S6.2.1: SQLite snapshot cache (`src/storage/cache.ts`), integer cents, one live row per segment
- [x] S6.2.2: Durable write queue (`src/storage/queue.ts`), key minted at enqueue time and persisted
- [x] S6.2.3: `flushQueue` replays FIFO, treats `duplicate_request` as success, drops non-retryable typed errors, stops on connectivity loss
- [x] S6.2.4: Replay uses the call + arguments captured at submit time, so an update is never posted without its entity id
- [x] S6.2.5: The retry policy is a pure module (`src/sync/drain.ts`) with 8 tests that need no device, database or network
- [x] S6.2.6: Per-write-action cache invalidation map
- [x] S6.2.7: `OfflineBanner` states the last sync time and the queued-write count
### T6.3: Screens | status: completed
- [x] S6.3.1: Session gate + biometric lock that fails closed (`src/auth/biometrics.ts`)
- [x] S6.3.2: Sign-in, overview, transactions, pending, invoices — each with loading/empty/error/offline states
- [x] S6.3.3: Dependencies pinned to the resolved lockfile versions; `typecheck` script added
- [x] S6.3.4: Scope decision documented — mobile is read-and-queue; writes happen on the web app

## M7: CI/CD + docs | status: completed
- [x] S7.1: GitHub Actions CI (typecheck, 7 test suites, web build, browser smoke test, mobile typecheck, guardrails, secret scan, i18n parity)
- [x] S7.2: Consolidated `.env.example` (public vs server-only clearly separated)
- [x] S7.3: Docs — architecture, write-model, sheet-map, security, mcp, invoices, deployment, attachments, mobile, README

## M8: Final verification | status: completed
- [x] S8.1: `npm run verify` fully green — typecheck + 357 tests + web build + mobile typecheck
- [x] S8.2: No placeholder UI, no type/lint suppressions, no secrets under public prefixes, no committed key material
- [x] S8.3: 38 browser checks pass against the real dev server (routing, console, network, a write round trip, receipt validation)
- [x] S8.4: Review completed. The first three delegated Reviewer sessions timed out at 600 s, so the
      highest-risk code was reviewed directly; a fourth, narrowly-scoped run finished and confirmed the
      invoice maths independently (no defects; its one P2 finding is the per-line VAT edge case that is
      now pinned by a test). Findings found and fixed:
  - P1 `attachReceipt_` / `detachReceipt_` skipped `assertVersion_`, so a stale receipt write silently
    overwrote a newer one. Fixed in Apps Script, the mock transport and the web mutation layer, with
    4 regression tests.
  - P1 The typed client's `ATTACH`/`CANCEL`/`VOID`/`CLOSE` Zod schemas omitted `expectedSyncVersion`,
    so the field was STRIPPED before the request left the browser and the concurrency guard could
    never fire. Fixed; a comment records why the schema repeats the field.
  - P2 `libUnescapeCell_` stripped a leading apostrophe unconditionally, rewriting a value the user
    genuinely typed as `'tis`. Now only a real escape prefix is removed; 2 regression tests.
  - P2 The MCP shared secret was compared with `===` while the client registry used
    `timingSafeEqual`. Now constant-time on both paths, with 2 tests.
  - P2 The mobile offline queue replayed a write by splitting the action name, so an update-style
    write would have been posted without its entity id. The call and its arguments are now captured
    at submit time; the retry policy was extracted to `src/sync/drain.ts` and covered by 8 tests,
    one of which caught that `socket hang up` was not detected as a connectivity failure.
  - P2 `EXPO_PUBLIC_DEV_BYPASS_TOKEN` was documented as "excluded from release builds by the Metro
    config" when no such config existed — an `EXPO_PUBLIC_` value is inlined into the shipped bundle.
    Removed from the code, `.env.example` and the docs.
  - P2 MCP had no attach/detach receipt tools. Added, sharing the web app's Drive-id rule.
  - P1 A STALE Apps Script deployment produced "Cannot reach the finance service. Check your
    connection." — a Network-layer message for what is actually a redeploy task. The gateway now
    returns 409 with an explicit "Redeploy google-apps-script/" message naming the missing action,
    the client maps `invalid_action` to its own copy, and health probes one late action so Settings
    says "outdated, redeploy" instead of "unreachable". 4 tests.
  - P0 THE USER'S ACTUAL BUG: with no `VITE_API_BASE_URL` (the normal same-origin deployment) the
    HTTP transport resolved `/api/...` against `http://local.invalid` and FETCHED that host, so every
    request failed with ERR_NAME_NOT_RESOLVED and the UI said "Cannot reach the finance service".
    The placeholder was only ever meant as a Node parse trick for building the query string.
    A same-origin path is now returned RELATIVE so fetch resolves it against the page origin. 4
    tests pin the exact URL, and `tests/web/sheets-live.mjs` drives a real browser in sheets mode
    against the real gateway to prove it end to end. The mock-mode smoke test could never have
    caught this: mock mode does not use the HTTP transport.
  - P1 `getDashboard` took 31.5s cold against a 1.7s baseline for every other read. Two causes: the
    5000-row transaction window was parsed twice (once directly, once inside getAnalyticsSummary_),
    and display values were fetched for all 11 columns when only the date and the amount are
    formatted. Now read once and shared, and only columns 1 and 4 request display values. 2 tests
    pin both the correctness and the narrowness.
  - P1 `updateTransaction_` never re-checked the transfer/exchange invariants, so renaming an account
    could turn a transfer into a self-transfer or an exchange into a same-currency no-op. The
    invariants are now a shared `validateTransactionShape_` that both create and update call, with
    update passing the MERGED row. 2 regression tests.
  - P1 `updateInvoice_` wrote a client-supplied `status` straight to the sheet, so an unpaid invoice
    could be declared `paid` (making the invoice list disagree with the dashboard's outstanding
    total) or a paid one reverted to `draft` (orphaning its recorded payments). The status is now
    derived: only a draft → sent/viewed move is allowed, and only with no payments recorded.
    3 regression tests.
  - P2 `libNormalizeType_` assumed `expense` when the type column was unrecognisable, while the parser
    discards the amount's sign — so a positive unlabelled row would be booked as spending. It now
    falls back to the sign (the legacy ledger stores expenses negative) as a last resort, with an
    explicit type column still winning. 2 regression tests.
  - P2 The rate limiter's `maxBuckets` was only a sweep trigger, never a bound: 10 000 distinct keys
    grew the map to 10 000 entries against a cap of 100. `memory-cache.ts` already evicted correctly,
    so the limiter now matches it. 6 tests for the limiter, including the bound.

## Test totals (all green)
engine 64 · validation 28 · client 43 · gateway 76 · apps-script 81 · mcp 52 · web 5 · mobile 8 = **357**
plus 42 mock-mode browser checks (`tests/web/smoke.mjs`) and 7 live sheets-mode checks
(`tests/web/sheets-live.mjs`) — both need a served dev server, so neither is part of `npm test`

## Known limitations (documented, not hidden)
- Mobile has no create/edit screens: the write path is built and typechecked, the UI is not. Cookie-paste sign-in rather than an in-app Google flow.
- `Debt` is EUR-only: neither debt sheet has a currency column.
- No in-app file upload: receipts are attached by Drive id.
- Live Sheets/Apps Script deployment is unverified — it needs the owner's credentials and a deployed `/exec` URL.
