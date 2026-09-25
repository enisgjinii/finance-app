# Finance Tracker — Master architecture

## Phase 1 decision

The canonical store remains the existing Google Sheet. The application is a monorepo with a shared finance engine and a transport-isolated Apps Script adapter. The web and mobile clients must never encode spreadsheet action names or row numbers in UI code.

```text
apps/web       React + Vite + TypeScript
apps/mobile    Expo Router + React Native + SQLite cache
packages/types Shared domain contracts
packages/finance-engine  integer-safe aggregation and projection functions
packages/validation     Zod contracts for API and legacy rows (next slice)
packages/sheets-client   typed Apps Script transport (next slice)
google-apps-script       action router + safe range adapters (next slice)
```

The current deliverable is the first UI vertical slice populated with a verified workbook snapshot from `Finance Tracker — Master.xlsx`. It is still a snapshot, not a live Google Sheet integration: the workbook is local and no Apps Script credentials or endpoint were provided. The adapter boundary remains unimplemented until a read-only Google Sheet audit endpoint is authorized.

## Data rules

- EUR and USD are aggregated separately; no implicit conversion is performed.
- Transfers, pending authorizations, and currency exchange are excluded from income/spending totals.
- Refunds offset spending.
- Every new record will carry a UUID, request/idempotency key, createdAt, updatedAt, source, and syncVersion.
- Financial conflicts are reviewable; amounts are never silently overwritten.

## Phase 1 vertical slice

Web: overview dashboard, scope toggle, cash-flow chart, pending payments summary, recent transactions, transaction list, quick-add expense modal, accounts navigation placeholder.

Mobile: Expo Router shell, ready for shared SQLite snapshot and sync queue implementation.

## Safe integration sequence

1. Inspect the workbook and complete `docs/sheet-map.md` with verified headers/formula columns.
2. Add a read-only Apps Script adapter and compare parsed rows against manual workbook totals.
3. Add idempotent append/update operations only to verified input sheets.
4. Enable mutations behind an explicit `integrationMode` setting and audit log.
