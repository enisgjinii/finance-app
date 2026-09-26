# Attachments and receipts

Receipts and supporting documents are stored in **Google Drive**. The finance
system stores only **metadata** on the record.

## Why Drive, not the Sheet

A Sheet cell cannot hold a PDF. Uploading binary content into the workbook
would bloat it, break version history, and make every ledger read slower. Drive
gives per-file access control, and Apps Script's `DriveApp` can upload directly
from the Web App with no extra credentials in the browser.

## What is stored on the transaction

```json
{
  "fileId":   "1AbCdEfGhIjKlMnOpQrStUvWxYz",
  "fileName": "receipt-2026-09-26.pdf",
  "mimeType": "application/pdf",
  "size":     12345,
  "createdAt":"2026-09-26T10:12:00.000Z"
}
```

In the `Bashkengjitja` column of `Finance Tx v1`. **Never** the file content,
never a public URL.

## The browser sends an id, nothing else

`POST /api/finance/transactions/:id/attachment` takes exactly one field:

```json
{ "fileId": "1AbCdEfGhIjKlMnOpQrStUvWxYz" }
```

Apps Script resolves the name, MIME type and size from Drive itself
(`resolveDriveAttachment_` in `Code.gs`) and runs the same
`libValidateAttachment_` check it would run on a server-supplied value.

This is deliberate. If the request carried `mimeType`, a client could store
`{"mimeType": "image/png"}` next to an `.exe`, and the ledger would be asserting
something untrue about a file the user may later rely on. Resolving server-side
means the recorded metadata is what Drive actually holds.

The browser (`apps/web/src/lib/drive.ts`) and the MCP tool
(`finance_attach_receipt`) share one rule: a bare id, a `/d/<id>/view` link, an
`?id=<id>` link or a folder link are all accepted, and a bare token must be at
least 25 characters — the length of a real Drive id — so hyphenated prose like
`my-receipt-please` is refused with an actionable message instead of becoming a
404 from Drive.

## Validation

Enforced in Apps Script (`libValidateAttachment_`) against the metadata Drive
reports. The web app also pre-checks a file the user picks, purely to avoid a
pointless round trip — it is never the thing that authorises the write:

| Rule | Value |
|---|---|
| Allowed MIME types | `application/pdf`, `image/jpeg`, `image/png`, `image/webp` |
| Extension must match the MIME type | a PNG named `.pdf` is rejected |
| Maximum size | 25 MB → `413 upload_too_large` |
| Filename | `/ \ : * ? " < > |` and control characters stripped, truncated to 200 chars |

An executable, a macro-enabled document or an SVG is rejected with
`415 unsupported_file_type`. SVG is excluded deliberately: it is a script
container.

## Access

- The file lives in the folder configured by `driveReceiptFolderId` in Settings,
  which is private to the owner's Google account.
- The app never produces a public link. There is no "anyone with the link"
  option and no signed-URL generation in the codebase.
- A receipt is referenced by `fileId`; the app fetches it server-side on
  demand, so the browser never receives Drive credentials.

## Setup

1. Create a folder in Drive for receipts (e.g. `Finance/Receipts`).
2. In the web app, Settings → Drive receipt folder id → paste the folder id. It
   is the long part of `https://drive.google.com/drive/folders/<FOLDER_ID>`.
3. Grant the Apps Script project access to Drive:
   **Project Settings → Services → Drive API → add**, and re-authorize
   (`Run` a function once and approve the new scope).
4. Confirm the folder is not shared publicly. The app will not make it public
   for you.

## Errors

| Situation | Code | HTTP |
|---|---|---|
| File id unknown, or not shared with the Apps Script project | `not_found` | 404 |
| Drive scope not granted on the Apps Script project | `config_missing` | 503 |
| Type is not PDF/JPEG/PNG/WebP, or the extension contradicts the type | `unsupported_file_type` | 415 |
| Larger than 25 MB | `upload_too_large` | 413 |

In every case the row is left untouched: the write and its audit entry happen
only after the metadata resolves and validates.

## Scope

There is no in-app file upload. The app never receives Drive credentials, so it
cannot upload on the owner's behalf, and a 25 MB base64 POST through a serverless
function is not a sane transport anyway. The owner uploads the receipt to their
own Drive — which is where it belongs, under their own access control — and then
references it by id. Anything that would need a real upload helper (a Drive
picker, a native share-sheet target) is a separate piece of work and is not
claimed here.
