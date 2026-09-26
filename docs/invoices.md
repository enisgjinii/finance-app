# Invoices

The invoice module is backed by three app-managed sheets and computed entirely in
integer cents. See [sheet-map.md](./sheet-map.md) for the column layout.

## Entity model

```text
Invoice
  id, invoiceNumber, status
  clientId, clientName, clientEmail, clientCompany, clientAddress
  currency, issueDate, dueDate
  lineItems[]  →  subtotalCents, taxCents, discountCents, totalCents
  amountPaidCents, remainingCents
  notes, paymentInstructions
  createdAt, updatedAt, paidAt
  source, syncVersion, createdBy, updatedBy
  linkedTransactionId          ← the single linked income transaction
  payments[]                   →  id, amountCents, paidOn, method, note

LineItem
  id, description
  quantityMilli                ← quantity × 1000, so 1.5 units is exact
  unitPriceCents, taxRateBasisPoints
  lineTotalCents
```

### Money

- `lineTotalCents = round(quantityMilli × unitPriceCents / 1000)` — pure integer
  maths, so `0.333 × €1000` is exactly €333.00 and never drifts.
- `lineTaxCents = round(lineTotalCents × taxRateBasisPoints / 10000)`.
  `taxRatePercent: 20` is sent as `2000` basis points.
- `subtotalCents` is the sum of line totals; `taxCents` the sum of line taxes.
- `discountCents` is clamped to `subtotal + tax`, so an over-large discount can
  never make the total negative.
- `totalCents = subtotal + tax − discount`.
- `remainingCents = totalCents − amountPaidCents`, floored at 0.

A decimal amount appears only in a human input field and in the sheet's display
cell. Cents conversion happens once, at the boundary.

### Status

Derived from the remaining amount, the total and the due date:

| Condition | Status |
|---|---|
| `remainingCents <= 0` and `totalCents > 0` | `paid` |
| `0 < remainingCents < totalCents` | `partially_paid` |
| due date in the past, nothing paid | `overdue` |
| otherwise | `sent` (or stays `draft` / `viewed`) |

`draft` and `cancelled` are **never** auto-derived — a cancelled invoice stays
cancelled.

## Workflow

```text
create (draft)
   │  send
   ▼
sent ──────────────► cancelled        (only with no recorded payments)
   │
   │  partial payment
   ▼
partially_paid ──► paid                (the last payment settles it)
                                      → exactly one linked income transaction
```

Rules enforced server-side, not only in the UI:

- a `draft` invoice cannot receive a payment;
- a `cancelled` invoice cannot receive a payment;
- an invoice with recorded payments **cannot** be cancelled;
- a `paid` or `cancelled` invoice cannot be edited;
- a new total below the amount already paid is rejected;
- a payment above the remaining balance is rejected;
- an over-payment is rejected, never absorbed.

## Numbering

The number comes from Settings: `formatInvoiceNumber(prefix, sequence)`, e.g.
`INV-0001`. The counter lives in `Finance Settings v1` under
`invoiceNextNumber` and is advanced inside the same locked mutation, so two
concurrent creations cannot take the same number. Changing the prefix changes the
next number's format only.

## Linkage to the ledger

When an invoice is settled and `createTransaction` is not disabled, the app
creates **one** income transaction for the full invoice total, with
`client = clientName`, and stores its id in `TransactionId`. The linkage is
enforced in three places:

1. `linkedTransactionId` is written, so a second settlement finds it already set.
2. the invoice is already `paid`, so a further payment is an over-payment;
3. the mutation is idempotent, so a retried call replays instead of writing.

A partial payment creates **no** income transaction — the money is not fully
received yet. This avoids double-counting a client who pays in instalments.

## Attachments and PDF

- **Receipts** use the shared attachment mechanism (Drive; PDF/JPEG/PNG/WebP,
  ≤ 25 MB). Only metadata is stored on the record — never file content.
- **PDF**: the web app renders a print-friendly A4 view and uses the browser's
  own print-to-PDF. No PDF library, no server-side renderer, so the output is
  deterministic and there is nothing to keep patched.
- The business identity (name, address, email, phone, tax id) comes from
  **Settings**, never from a hardcoded string in a component.
- Print output is escaped; a client name or note containing markup is rendered
  as text.

## Client linkage

An invoice always has a `clientId`. If `clientId` is not supplied, the app
creates the client record so the invoice still participates in per-client
revenue reporting. Invoice list responses carry aggregate `billedCents`,
`paidCents` and `outstandingCents` for the returned page.
