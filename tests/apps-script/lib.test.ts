import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, FakeSheet } from './harness.ts';

/* ─────────────────────────── text safety ─────────────────────────── */

test('formula-injection payloads are neutralized before reaching a cell', () => {
  const { context } = createHarness();
  const lib = context as unknown as { libSafeCell_: (v: unknown) => string };
  for (const payload of ['=IMPORTXML("http://evil","//a")', '+1+1', '-2+3', '@SUM(A1)', '\tcmd', '\rcmd']) {
    const out = lib.libSafeCell_(payload);
    assert.equal(out[0], "'", `payload not neutralized: ${payload}`);
    assert.equal(out.slice(1), payload);
  }
  // Ordinary text is untouched so the sheet stays readable.
  assert.equal(lib.libSafeCell_('Dinner with Ana'), 'Dinner with Ana');
  assert.equal(lib.libSafeCell_('35.00 €'), '35.00 €');
  assert.equal(lib.libSafeCell_(''), '');
  assert.equal(lib.libSafeCell_(null), '');
  assert.equal(lib.libSafeCell_(undefined), '');
  assert.equal(lib.libSafeCell_(42), '42');
});

test('a filename cannot escape its directory or smuggle control characters', () => {
  const { context } = createHarness();
  const lib = context as unknown as { libSafeFileName_: (v: unknown) => string };
  assert.equal(lib.libSafeFileName_('../../etc/passwd'), '.._.._etc_passwd');
  assert.equal(lib.libSafeFileName_('a/b\\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j');
  assert.equal(lib.libSafeFileName_('receipt\u0000.pdf'), 'receipt.pdf');
  assert.equal(lib.libSafeFileName_(''), 'file');
  assert.equal(lib.libSafeFileName_(null), 'file');
});

test('attachments are validated on mime, extension and size together', () => {
  const { context } = createHarness();
  const lib = context as unknown as { libValidateAttachment_: (m: string, f: string, s: number) => { ok: boolean; reason?: string; fileName?: string } };

  assert.equal(lib.libValidateAttachment_('application/pdf', 'receipt.pdf', 1024).ok, true);
  assert.equal(lib.libValidateAttachment_('image/png', 'receipt.PNG', 1024).ok, true);
  assert.equal(lib.libValidateAttachment_('image/jpeg', 'photo.jpg', 1024).ok, true);
  assert.equal(lib.libValidateAttachment_('image/webp', 'photo.webp', 1024).ok, true);

  // Executables and macros are never accepted, whatever the extension claims.
  assert.equal(lib.libValidateAttachment_('application/x-msdownload', 'evil.exe', 10).reason, 'unsupported_file_type');
  assert.equal(lib.libValidateAttachment_('image/png', 'payload.svg', 10).reason, 'unsupported_file_type');
  // A PDF extension does not make a PNG acceptable.
  assert.equal(lib.libValidateAttachment_('image/png', 'notreally.pdf', 10).reason, 'unsupported_file_type');
  assert.equal(lib.libValidateAttachment_('application/pdf', 'huge.pdf', 26 * 1024 * 1024).reason, 'upload_too_large');
  assert.equal(lib.libValidateAttachment_('application/pdf', 'empty.pdf', 0).reason, 'validation_failed');
  assert.equal(lib.libValidateAttachment_('application/pdf', '../receipt.pdf', 10).fileName, '.._receipt.pdf');
});

/* ─────────────────────────── amount parsing ─────────────────────────── */

test('spreadsheet amounts parse across the real locale quirks', () => {
  const { context } = createHarness();
  const lib = context as unknown as { libParseAmount_: (raw: unknown, display: string) => number };
  assert.equal(lib.libParseAmount_(1234.56, ''), 1234.56);
  assert.equal(lib.libParseAmount_('1234.56', '1234.56'), 1234.56);
  assert.equal(lib.libParseAmount_('1,234.56', '1,234.56'), 1234.56);
  assert.equal(lib.libParseAmount_('1.234,56', '1.234,56'), 1234.56);
  assert.equal(lib.libParseAmount_('1 234,56', '1 234,56'), 1234.56);
  assert.equal(lib.libParseAmount_('1,234', '1,234'), 1234);
  assert.equal(lib.libParseAmount_('35,00 €', '35,00 €'), 35);
  assert.equal(lib.libParseAmount_('$2,450.00', '$2,450.00'), 2450);
  assert.equal(lib.libParseAmount_('(12.00)', '(12.00)'), -12);
  assert.ok(Number.isNaN(lib.libParseAmount_('abc', 'abc')));
  assert.ok(Number.isNaN(lib.libParseAmount_('', '')));
});

test('percentages and booleans accept the Albanian vocabulary', () => {
  const { context } = createHarness();
  const lib = context as unknown as {
    libParsePercent_: (r: unknown, d: string) => number;
    libParseBoolean_: (r: unknown, d: string) => boolean;
  };
  assert.equal(lib.libParsePercent_(0.195, ''), 19.5);
  assert.equal(lib.libParsePercent_(19.5, ''), 19.5);
  assert.equal(lib.libParsePercent_('19,5%', '19,5%'), 19.5);
  assert.equal(lib.libParsePercent_('19,50%', '19,50%'), 19.5);
  // A percent cell's last comma is a decimal comma: percentages never group thousands.
  assert.equal(lib.libParsePercent_('7,5%', '7,5%'), 7.5);
  for (const truthy of ['PO', 'po', 'true', 'Yes', '1']) assert.equal(lib.libParseBoolean_('', truthy), true, truthy);
  for (const falsy of ['JO', 'jo', 'false', '0', '']) assert.equal(lib.libParseBoolean_('', falsy), false, falsy);
  assert.equal(lib.libParseBoolean_(true, ''), true);
});

test('currency is explicit-first, then inferred from the display string', () => {
  const { context } = createHarness();
  const lib = context as unknown as { libInferCurrency_: (d: string, e?: string) => string };
  assert.equal(lib.libInferCurrency_('1.234,56', 'USD'), 'USD');
  assert.equal(lib.libInferCurrency_('$2,450.00'), 'USD');
  assert.equal(lib.libInferCurrency_('2.450 USD'), 'USD');
  assert.equal(lib.libInferCurrency_('1.234,56 €'), 'EUR');
  assert.equal(lib.libInferCurrency_(''), 'EUR');
  assert.equal(lib.libInferCurrency_('anything', 'nonsense'), 'EUR');
});

test('status matching is diacritic-insensitive across the real vocabulary', () => {
  const { context } = createHarness();
  const lib = context as unknown as { libIsOpenStatus_: (s: string) => boolean; libNormalizeStatus_: (s: string) => string };
  for (const open of ['open', 'Open', 'Hapur', 'hapur', 'Aktiv', 'Në pritje', 'ne pritje', 'E papaguar', 'UNPAID']) {
    assert.equal(lib.libIsOpenStatus_(open), true, open);
  }
  for (const closed of ['paid', 'cancelled', 'closed', 'void', '']) {
    assert.equal(lib.libIsOpenStatus_(closed), false, closed);
  }
  assert.equal(lib.libNormalizeStatus_('  NË PRITJE '), 'ne pritje');
});

/* ─────────────────────────── dates ─────────────────────────── */

test('dates normalize from every format the workbook contains', () => {
  const { context } = createHarness();
  const lib = context as unknown as { libNormalizeDate_: (r: unknown, d: string) => string; libIsIsoDate_: (v: string) => boolean };
  assert.equal(lib.libNormalizeDate_('2026-09-26', '2026-09-26'), '2026-09-26');
  assert.equal(lib.libNormalizeDate_(new Date(Date.UTC(2026, 8, 26)), ''), '2026-09-26');
  assert.equal(lib.libNormalizeDate_('26.09.2026', '26.09.2026'), '2026-09-26');
  assert.equal(lib.libNormalizeDate_('26/09/2026', '26/09/2026'), '2026-09-26');
  assert.equal(lib.libNormalizeDate_('2026-09-26 · Bank', '2026-09-26 · Bank'), '2026-09-26');
  assert.equal(lib.libNormalizeDate_('not a date', 'not a date'), '');
  assert.equal(lib.libIsIsoDate_('2026-02-29'), false);
  assert.equal(lib.libIsIsoDate_('2028-02-29'), true);
  assert.equal(lib.libIsIsoDate_('2026-13-01'), false);
});

test('date arithmetic is UTC-anchored and clamps month ends', () => {
  const { context } = createHarness();
  const lib = context as unknown as {
    libAddDays_: (d: string, n: number) => string;
    libAddMonths_: (d: string, n: number) => string;
    libDaysBetween_: (a: string, b: string) => number;
    libMonthOf_: (d: string) => string;
  };
  assert.equal(lib.libAddDays_('2026-09-26', 5), '2026-10-01');
  assert.equal(lib.libAddDays_('2026-01-01', -1), '2025-12-31');
  assert.equal(lib.libAddDays_('2028-02-28', 1), '2028-02-29');
  assert.equal(lib.libAddMonths_('2026-01-31', 1), '2026-02-28');
  assert.equal(lib.libAddMonths_('2028-01-31', 1), '2028-02-29');
  assert.equal(lib.libDaysBetween_('2026-09-01', '2026-09-30'), 29);
  assert.equal(lib.libMonthOf_('2026-09-26'), '2026-09');
});

/* ─────────────────────────── headers ─────────────────────────── */

test('a missing header fails safely instead of guessing a column', () => {
  const { context } = createHarness();
  const lib = context as unknown as {
    libResolveHeaders_: (h: string[], r: string[]) => { ok: boolean; missing: string[]; map: Record<string, number> };
    libHeaderIndex_: (h: string[], n: string) => number;
  };
  const headers = ['ID', 'Data', 'Llogaria', 'Shuma'];
  const ok = lib.libResolveHeaders_(headers, ['ID', 'Shuma']);
  assert.equal(ok.ok, true);
  assert.equal(ok.map.Shuma, 4);
  assert.equal(ok.map.ID, 1);

  const bad = lib.libResolveHeaders_(headers, ['ID', 'Valuta', 'SyncVersion']);
  assert.equal(bad.ok, false);
  assert.deepEqual(Array.from(bad.missing), ['Valuta', 'SyncVersion']);
  // A renamed column is reported, never silently mapped to a neighbour.
  assert.equal(lib.libHeaderIndex_(headers, 'NukKa'), -1);
  // Diacritic and case differences are tolerated.
  assert.equal(lib.libHeaderIndex_(['DitëPritje', 'STATUSI'], 'ditëpritje'), 1);
  assert.equal(lib.libHeaderIndex_(['STATUSI'], 'statusi'), 1);
});

/* ─────────────────────────── invoice math ─────────────────────────── */

test('invoice line totals are exact integer cents for fractional quantities', () => {
  const { context } = createHarness();
  const lib = context as unknown as { libLineTotalCents_: (q: number, p: number) => number; libTaxCents_: (t: number, b: number) => number };
  assert.equal(lib.libLineTotalCents_(1000, 3500), 3500);
  assert.equal(lib.libLineTotalCents_(1500, 3333), 5000);
  assert.equal(lib.libLineTotalCents_(333, 100000), 33300);
  assert.equal(lib.libLineTotalCents_(-5, 1000), 0);
  assert.equal(lib.libTaxCents_(10000, 1000), 1000);
  assert.equal(lib.libTaxCents_(3333, 1950), 650);
  assert.equal(lib.libTaxCents_(10000, -100), 0);
});

test('invoice totals clamp a discount and derive status correctly', () => {
  const { context } = createHarness();
  const lib = context as unknown as {
    libInvoiceTotals_: (i: { lineTotalCents: number; taxRateBasisPoints: number }[], d: number) => { totalCents: number; discountCents: number };
    libDeriveInvoiceStatus_: (c: string, r: number, t: number, d: string, a: string) => string;
    libFormatInvoiceNumber_: (p: string, n: number, w: number) => string;
  };
  const totals = lib.libInvoiceTotals_([{ lineTotalCents: 10000, taxRateBasisPoints: 2000 }], 999999);
  assert.equal(totals.discountCents, 12000);
  assert.equal(totals.totalCents, 0);
  assert.equal(lib.libDeriveInvoiceStatus_('sent', 0, 10000, '2026-10-01', '2026-09-26'), 'paid');
  assert.equal(lib.libDeriveInvoiceStatus_('sent', 4000, 10000, '2026-10-01', '2026-09-26'), 'partially_paid');
  assert.equal(lib.libDeriveInvoiceStatus_('sent', 10000, 10000, '2026-09-01', '2026-09-26'), 'overdue');
  assert.equal(lib.libDeriveInvoiceStatus_('draft', 0, 10000, '2026-10-01', '2026-09-26'), 'draft');
  assert.equal(lib.libFormatInvoiceNumber_('inv', 7, 4), 'INV-0007');
  assert.equal(lib.libFormatInvoiceNumber_('  ', 1, 4), 'INV-0001');
});

/* ─────────────────────────── ids ─────────────────────────── */

test('legacy ids are deterministic and stable per row', () => {
  const { context } = createHarness();
  const lib = context as unknown as { libLegacyId_: (s: string, r: number, p: unknown[]) => string; libNewId_: (p: string, r: string) => string };
  const a = lib.libLegacyId_('Transaksionet', 2, ['2026-09-26', 'Cash', 'Dinner']);
  const b = lib.libLegacyId_('Transaksionet', 2, ['2026-09-26', 'Cash', 'Dinner']);
  assert.equal(a, b);
  assert.notEqual(a, lib.libLegacyId_('Transaksionet', 3, ['2026-09-26', 'Cash', 'Dinner']));
  assert.notEqual(a, lib.libLegacyId_('Transaksionet', 2, ['2026-09-26', 'Cash', 'Lunch']));
  assert.match(a, /^legacy_[0-9a-f]{24}$/);
  assert.match(lib.libNewId_('tx', 'a1b2c3d4-e5f6'), /^tx_a1b2c3d4e5f6/);
  // Deterministic for a given token: uniqueness is the caller's responsibility.
  assert.equal(lib.libNewId_('tx', 'seed-1'), lib.libNewId_('tx', 'seed-1'));
  assert.notEqual(lib.libNewId_('tx', 'seed-1'), lib.libNewId_('tx', 'seed-2'));
});

/* ─────────────────────────── CSV ─────────────────────────── */

test('CSV export neutralizes formula prefixes and quotes separators', () => {
  const { context } = createHarness();
  const lib = context as unknown as { libCsvCell_: (v: unknown) => string; libCsvRow_: (v: unknown[]) => string };
  assert.equal(lib.libCsvCell_('=cmd|/c calc'), "'=cmd|/c calc");
  assert.equal(lib.libCsvCell_('plain'), 'plain');
  assert.equal(lib.libCsvCell_('a,b'), '"a,b"');
  assert.equal(lib.libCsvCell_('say "hi"'), '"say ""hi"""');
  assert.equal(lib.libCsvRow_(['a', 'b,c', '=x']), 'a,"b,c",\'=x');
});

/* ─────────────────────────── auth / config gating ─────────────────────────── */

test('a wrong or missing token is rejected before any sheet is touched', () => {
  const h = createHarness();
  assert.equal(h.post({ action: 'getAccounts' }).ok, false);
  const bad = createHarness({ token: 'other' });
  const response = bad.post({ action: 'getAccounts' });
  assert.equal(response.ok, false);
  assert.equal((response.error as { code: string }).code, 'unauthorized');
});

test('an unsupported action is rejected', () => {
  const h = createHarness();
  const response = h.post({ action: 'dropDatabase' });
  assert.equal(response.ok, false);
  assert.equal((response.error as { code: string }).code, 'invalid_action');
});

test('writes are refused when the deployment kill-switch is set', () => {
  const h = createHarness({ properties: { WRITES_DISABLED: 'true' } });
  const response = h.post({ action: 'createTransaction', body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' } });
  assert.equal(response.ok, false);
  assert.equal((response.error as { code: string }).code, 'writes_disabled');
});

test('a missing spreadsheet id fails closed as config_missing', () => {
  const h = createHarness({ properties: { SPREADSHEET_ID: '' } });
  const response = h.post({ action: 'getAccounts' });
  assert.equal(response.ok, false);
  assert.equal((response.error as { code: string }).code, 'config_missing');
});

/* ─────────────────────────── missing app sheets ─────────────────────────── */

test('reads still work when the app-managed sheets do not exist yet', () => {
  const h = createHarness({
    sheets: [
      FakeSheet.fromRows('Llogaritë v2', [['Llogaria', 'Tipi', 'Burimi', 'Gjendja', 'Në total?', 'Statusi', 'Shënim'], [], ['Paysera', 'Bank', 'sheet', 156.33, 'PO', 'active', '']]),
      FakeSheet.fromRows('Në pritje', [['Klienti', 'Shuma', 'Valuta', 'Statusi', 'Shtuar më', 'Shënim', 'Ditë pritje', 'Prioriteti'], [], [], []]),
      FakeSheet.fromRows('Transaksionet', [['Data', 'Llogaria', 'Përshkrimi', 'Shuma', 'Kategoria manuale (Cash)', 'Tipi', 'Kategoria', 'Në shpenzime?', 'Viti', 'Muaji', 'Verifikim'], [], []]),
    ],
  });
  const accounts = h.post({ action: 'getAccounts' });
  assert.equal(accounts.ok, true);
  assert.equal((accounts.data as { items: unknown[] }).items.length, 1);
  const pending = h.post({ action: 'getPendingPayments' });
  assert.equal(pending.ok, true);
  assert.deepEqual((pending.data as { items: unknown[] }).items, []);
});

test('a write into a missing app sheet returns sheet_mismatch, not a crash', () => {
  const h = createHarness();
  const response = h.post({ action: 'createTransaction', body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' } });
  assert.equal(response.ok, false);
  assert.equal((response.error as { code: string }).code, 'sheet_mismatch');
});

test('a renamed column returns sheet_mismatch listing the missing header', () => {
  const h = createHarness();
  h.post({ action: 'setupWorkbook' });
  const tx = h.spreadsheet.getSheetByName('Finance Tx v1');
  assert.ok(tx);
  tx.setValue(1, 1, 'IDENTIFIER'); // ID → IDENTIFIER
  const response = h.post({ action: 'createTransaction', body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' } });
  assert.equal(response.ok, false);
  const error = response.error as { code: string; message: string };
  assert.equal(error.code, 'sheet_mismatch');
  assert.match(error.message, /ID/);
});

/* ─────────────────────────── setup ─────────────────────────── */

test('setupWorkbook is idempotent and creates only the app-managed sheets', () => {
  const h = createHarness({ sheets: [FakeSheet.fromRows('Llogaritë v2', [['Llogaria'], ['Paysera']]), FakeSheet.fromRows('Transaksionet', [['Data']])] });
  const first = h.post({ action: 'setupWorkbook' });
  assert.equal(first.ok, true);
  const created = (first.entity as { created: string[] }).created;
  assert.ok(created.includes('Finance Tx v1'));
  assert.ok(created.includes('Faturat v1'));
  assert.ok(created.includes('Finance Audit v1'));
  // Legacy sheets are never touched or duplicated.
  assert.equal(h.spreadsheet.inserted.includes('Transaksionet'), false);
  assert.equal(h.spreadsheet.inserted.includes('Llogaritë v2'), false);

  const second = h.post({ action: 'setupWorkbook' });
  assert.deepEqual((second.entity as { created: string[] }).created, []);
  assert.ok((second.entity as { existing: string[] }).existing.includes('Finance Tx v1'));
});

test('every app sheet is created with a frozen header row', () => {
  const h = createHarness();
  h.post({ action: 'setupWorkbook' });
  for (const sheet of h.spreadsheet.getSheets()) {
    assert.equal(sheet.frozenRows, 1, sheet.name);
  }
});

test('the formula-injection escape round trips without corrupting real text', () => {
  const { context } = createHarness();
  const lib = context as unknown as {
    libSafeCell_: (v: unknown) => string;
    libUnescapeCell_: (v: unknown) => unknown;
  };

  // An escaped formula comes back exactly as the user typed it.
  for (const payload of ['=IMPORTXML("http://evil","//a")', '+1+1', '-2+3', '@SUM(A1)']) {
    const round = lib.libUnescapeCell_(lib.libSafeCell_(payload));
    assert.equal(round, payload, payload);
  }

  // A value that genuinely starts with an apostrophe must survive unchanged.
  // Stripping it unconditionally would rewrite "'tis" to "tis", and worse, turn
  // a typed "'@handle" into "@handle" — a formula trigger on the next write.
  for (const literal of ["'tis", "'quoted note", "'50 off", "'s memo", "'''"]) {
    assert.equal(lib.libSafeCell_(literal), literal, `must not be escaped: ${literal}`);
    assert.equal(lib.libUnescapeCell_(literal), literal, `must not be altered: ${literal}`);
  }

  // The security property is unconditional: a formula is never stored bare.
  for (const payload of ['=1+1', '+1', '-1', '@x']) {
    assert.notEqual(lib.libSafeCell_(payload), payload, payload);
  }
});

test('the unescape is defensive about non-string and short values', () => {
  const { context } = createHarness();
  const lib = context as unknown as { libUnescapeCell_: (v: unknown) => unknown };
  assert.equal(lib.libUnescapeCell_("'"), "'");
  assert.equal(lib.libUnescapeCell_(''), '');
  assert.equal(lib.libUnescapeCell_(42), 42);
  assert.equal(lib.libUnescapeCell_(null), null);
  assert.equal(lib.libUnescapeCell_(undefined), undefined);
});

test('an unlabelled row falls back to the sign of its amount, not to expense', () => {
  const { context } = createHarness();
  const lib = context as unknown as { libNormalizeType_: (t: string, c: string, d: string, a: number) => string };
  // Nothing in the type, category or description is recognisable, so the sign is
  // the only signal left. The legacy ledger stores expenses negative.
  assert.equal(lib.libNormalizeType_('', '', '', -4500), 'expense');
  assert.equal(lib.libNormalizeType_('', '', '', 4500), 'income');
  assert.equal(lib.libNormalizeType_('???', '???', '???', 4500), 'income');
  // A zero amount has no sign, so it stays an expense rather than inventing income.
  assert.equal(lib.libNormalizeType_('', '', '', 0), 'expense');
});

test('an explicit type column always wins over the sign', () => {
  const { context } = createHarness();
  const lib = context as unknown as { libNormalizeType_: (t: string, c: string, d: string, a: number) => string };
  // A refund can be stored with either sign; the label decides.
  assert.equal(lib.libNormalizeType_('Rimbursim', 'Other', 'x', 2000), 'refund');
  assert.equal(lib.libNormalizeType_('Refund', 'Other', 'x', -2000), 'refund');
  assert.equal(lib.libNormalizeType_('Transfert', 'Other', 'x', 2000), 'transfer');
  assert.equal(lib.libNormalizeType_('Shpenzime', 'Food', 'x', 2000), 'expense');
  assert.equal(lib.libNormalizeType_('Hyrje', 'Salary', 'x', -2000), 'income');
  // "Këmbim valutor" in the description still wins over a positive amount.
  assert.equal(lib.libNormalizeType_('', 'Valuta', 'Këmbim valutor', 10000), 'currencyExchange');
});
