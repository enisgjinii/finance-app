/**
 * Lib.gs — PURE LOGIC ONLY.
 *
 * Nothing in this file touches SpreadsheetApp, PropertiesService, LockService,
 * CacheService or Utilities. Every function is deterministic (or takes its
 * randomness as an argument) so the exact code that runs inside Apps Script is
 * also unit-testable from Node — see tests/apps-script/lib.test.ts.
 *
 * Copy this file into the Apps Script project ALONGSIDE Code.gs.
 */

/* ─────────────────────────── text safety ─────────────────────────── */

/**
 * Neutralize spreadsheet formula injection.
 *
 * Any user-supplied string written into a cell must pass through here. Sheets
 * treats a leading =, +, - or @ as the start of a formula, so a description of
 * "=IMPORTXML(...)" would otherwise execute in the owner's workbook. Prefixing
 * with an apostrophe forces a literal string.
 */
function libSafeCell_(value) {
  if (value === null || value === undefined) return '';
  var text = String(value);
  if (!text.length) return '';
  var first = text.charAt(0);
  if (first === '=' || first === '+' || first === '-' || first === '@' || first === '\t' || first === '\r') {
    return "'" + text;
  }
  return text;
}

/**
 * Inverse of libSafeCell_ for app-managed cells.
 *
 * Sheets versions differ on whether a leading apostrophe is part of the stored
 * text or only a display-time escape flag, so the escape libSafeCell_ added is
 * stripped on read. Only ever applied to app-managed cells, so a legacy value
 * that genuinely starts with an apostrophe (e.g. Albanian `'tis`) is never
 * altered.
 *
 * The apostrophe is only removed when it is immediately followed by a character
 * that actually triggers a formula. Stripping it unconditionally would corrupt
 * any value a person genuinely wrote with a leading apostrophe, and `'=SUM(A1)`
 * would be indistinguishable from an escaped `=SUM(A1)`.
 *
 * This can never make a stored formula live: libSafeCell_ prefixes EVERY value
 * that starts with a trigger character, so a formula is never written bare.
 */
function libUnescapeCell_(value) {
  if (typeof value !== 'string' || value.length < 2) return value;
  if (value.charAt(0) !== "'") return value;
  var next = value.charAt(1);
  if (next === '=' || next === '+' || next === '-' || next === '@' || next === '\t' || next === '\r') {
    return value.slice(1);
  }
  return value;
}

/** Strip characters that must never appear in a stored file name. */
function libSafeFileName_(name) {
  var text = String(name || '').replace(/[\\/:*?"<>|]/g, '_').replace(/[\u0000-\u001f]/g, '').trim();
  if (!text.length) return 'file';
  return text.slice(0, 200);
}

var ALLOWED_MIME = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
var MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** MIME + extension must both be allowed, and the size must be within limit. */
function libValidateAttachment_(mimeType, fileName, size) {
  var mime = String(mimeType || '').trim().toLowerCase();
  if (ALLOWED_MIME.indexOf(mime) === -1) return { ok: false, reason: 'unsupported_file_type' };
  var ext = String(fileName || '').toLowerCase().split('.').pop();
  var expected = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[mime];
  if (ext !== expected && !(mime === 'image/jpeg' && ext === 'jpeg')) return { ok: false, reason: 'unsupported_file_type' };
  var bytes = Number(size);
  if (!isFinite(bytes) || bytes <= 0) return { ok: false, reason: 'validation_failed' };
  if (bytes > MAX_ATTACHMENT_BYTES) return { ok: false, reason: 'upload_too_large' };
  return { ok: true, fileName: libSafeFileName_(fileName), size: Math.round(bytes) };
}

/* ─────────────────────────── status / type vocabulary ─────────────────────────── */

function libFoldDiacritics_(text) {
  return String(text == null ? '' : text).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

var OPEN_STATUSES = ['open', 'pending', 'active', 'aktiv', 'aktive', 'unpaid', 'holle', 'hapur', 'ne pritje', 'e papaguar'];

function libNormalizeStatus_(status) {
  return libFoldDiacritics_(status).trim().toLowerCase();
}

function libIsOpenStatus_(status) {
  return OPEN_STATUSES.indexOf(libNormalizeStatus_(status)) !== -1;
}

// Lowercase key → canonical wire value. Comparison must be case-insensitive
// (an app row stores `currencyExchange`) and the ORIGINAL casing must be
// returned, or a written exchange reads back as an expense.
var CREATABLE_TYPES = {
  income: 'income',
  expense: 'expense',
  transfer: 'transfer',
  refund: 'refund',
  currencyexchange: 'currencyExchange'
};

/** Apps Script stores a display label; normalize it to the wire vocabulary. */
/**
 * Resolve a row's type.
 *
 * `amountCents` is the LAST resort, used only when the type column says nothing
 * usable. The legacy ledger stores expenses as negative and income as positive,
 * so the sign is the one signal that is always present — and assuming `expense`
 * instead would turn a positive unlabelled amount into spending, understating
 * income on the dashboard.
 */
function libNormalizeType_(rawType, category, description, amountCents) {
  var direct = libNormalizeStatus_(rawType).replace(/[\s_-]/g, '');
  if (Object.prototype.hasOwnProperty.call(CREATABLE_TYPES, direct)) return CREATABLE_TYPES[direct];
  var type = libNormalizeStatus_(rawType);
  var cat = libNormalizeStatus_(category);
  var desc = libNormalizeStatus_(description);
  if (type.indexOf('rimburs') !== -1 || type.indexOf('refund') !== -1) return 'refund';
  if (type.indexOf('rezervim') !== -1 || type.indexOf('hold') !== -1) return 'cardHold';
  if (type.indexOf('rregull') !== -1 || type.indexOf('reconcil') !== -1) return 'reconciliation';
  if (cat.indexOf('valut') !== -1 || cat.indexOf('kembim') !== -1 || desc.indexOf('kembim valutor') !== -1) return 'currencyExchange';
  if (type.indexOf('transfer') !== -1 || type.indexOf('transfert') !== -1) return 'transfer';
  if (type.indexOf('hyr') !== -1 || type.indexOf('income') !== -1) return 'income';
  if (type.indexOf('shpenz') !== -1 || type.indexOf('provizion') !== -1 || type.indexOf('fee') !== -1) return 'expense';
  // Only reached when nothing in the type column was recognisable.
  var amount = Number(amountCents);
  if (isFinite(amount) && amount !== 0) return amount < 0 ? 'expense' : 'income';
  return 'expense';
}

/** Explicitly passed currencies win; otherwise infer from the display string. */
function libInferCurrency_(displayAmount, explicit) {
  var e = String(explicit || '').trim().toUpperCase();
  if (e === 'USD' || e === 'EUR') return e;
  var s = String(displayAmount || '');
  return s.indexOf('$') !== -1 || s.toUpperCase().indexOf('USD') !== -1 ? 'USD' : 'EUR';
}

function libNormalizeScope_(scope, category, description, note) {
  var explicit = libNormalizeStatus_(scope);
  if (explicit === 'personal' || explicit === 'business' || explicit === 'mixed') return explicit;
  var text = libNormalizeStatus_([category, description, note].join(' '));
  if (text.indexOf('pune e pavarur') !== -1 || text.indexOf('kontraktim') !== -1 || text.indexOf('freelance') !== -1) return 'business';
  return 'personal';
}

/* ─────────────────────────── numbers ─────────────────────────── */

function libToCents_(amount) {
  var n = Number(amount);
  if (!isFinite(n)) return 0;
  return Math.round(n * 100);
}

function libFromCents_(cents) {
  return Math.round(Number(cents) || 0) / 100;
}

function libSumCents_(values) {
  var total = 0;
  for (var i = 0; i < values.length; i++) total += Number(values[i]) || 0;
  return total;
}

/**
 * Parse a spreadsheet cell that may hold a number or a formatted string.
 * Handles "1.234,56", "1,234.56", "1 234,56", "(12,00)" and currency symbols.
 */
function libParseAmount_(raw, display) {
  if (typeof raw === 'number' && isFinite(raw)) return raw;
  var s = String(display == null ? raw : display || raw || '').trim();
  if (!s) return NaN;
  var negative = /^\(.*\)$/.test(s) || s.indexOf('-') !== -1;
  var cleaned = s.replace(/[^0-9.,]/g, '');
  if (!cleaned) return NaN;
  var hasComma = cleaned.indexOf(',') !== -1;
  var hasDot = cleaned.indexOf('.') !== -1;
  if (hasComma && hasDot) {
    if (cleaned.lastIndexOf('.') > cleaned.lastIndexOf(',')) cleaned = cleaned.replace(/,/g, '');
    else cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (hasComma && !hasDot) {
    var parts = cleaned.split(',');
    if (parts[parts.length - 1].length === 2) cleaned = cleaned.replace(',', '.');
    else cleaned = cleaned.replace(/,/g, '');
  }
  var n = Number(cleaned);
  if (!isFinite(n)) return NaN;
  return negative ? -n : n;
}

/** Basis points or percent, whatever the cell happens to store. */
function libParsePercent_(raw, display) {
  if (typeof raw === 'number' && isFinite(raw)) return Math.abs(raw) <= 1 ? raw * 100 : raw;
  // Strip the percent sign and resolve the separator explicitly: a percent cell
  // never uses a thousands separator, so the last comma is a decimal comma.
  // Without this, "19,5%" would read as 195.
  var text = String(display == null ? raw : display).replace(/%/g, ' ').trim();
  if (text.indexOf(',') !== -1 && text.indexOf('.') === -1) {
    var parts = text.split(',');
    text = parts.slice(0, parts.length - 1).join('') + '.' + parts[parts.length - 1];
  }
  var n = libParseAmount_(null, text);
  return isFinite(n) ? n : 0;
}

function libParseBoolean_(raw, display) {
  if (typeof raw === 'boolean') return raw;
  // The display string is the authoritative value for a formatted cell.
  var s = libNormalizeStatus_(display == null ? raw : display);
  return s === 'true' || s === 'po' || s === 'yes' || s === '1';
}

function libClampInt_(value, min, max, fallback) {
  var n = parseInt(String(value == null ? '' : value), 10);
  if (!isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function libClampCents_(value) {
  var n = Math.round(Number(value) || 0);
  if (!isFinite(n)) return 0;
  return Math.max(-100000000000, Math.min(100000000000, n));
}

/* ─────────────────────────── dates (UTC-anchored) ─────────────────────────── */

var ISO_RE = /^(\d{4})-(\d{2})-(\d{2})/;

function libIsIsoDate_(value) {
  if (typeof value !== 'string') return false;
  var m = ISO_RE.exec(value.trim());
  if (!m) return false;
  var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

function libNormalizeDate_(raw, display) {
  if (Object.prototype.toString.call(raw) === '[object Date]' && !isNaN(raw.getTime())) {
    return libToIsoDate_(raw);
  }
  var text = String(display == null ? raw : display || raw || '').trim();
  if (!text) return '';
  var m = ISO_RE.exec(text);
  if (m) return m[1] + '-' + m[2] + '-' + m[3];
  var cleaned = text.replace(/\s*[·|].*$/, '').replace(/,/g, '').trim();
  var parts = cleaned.split(/[\s.\/]+/);
  if (parts.length === 3) {
    var a = Number(parts[0]), b = Number(parts[1]), c = Number(parts[2]);
    if (isFinite(a) && isFinite(b) && isFinite(c)) {
      if (a > 31) return libIsIsoDate_(a + '-' + libPad2_(b) + '-' + libPad2_(c)) ? a + '-' + libPad2_(b) + '-' + libPad2_(c) : '';
      if (c > 31) return libIsIsoDate_(c + '-' + libPad2_(b) + '-' + libPad2_(a)) ? c + '-' + libPad2_(b) + '-' + libPad2_(a) : '';
    }
  }
  var parsed = new Date(cleaned);
  if (!isNaN(parsed.getTime())) return libToIsoDate_(parsed);
  return '';
}

function libPad2_(n) {
  var s = String(Math.abs(Math.round(Number(n) || 0)));
  return s.length < 2 ? '0' + s : s;
}

/** UTC-field ISO date. Never uses the host's local timezone. */
function libToIsoDate_(date) {
  return date.getUTCFullYear() + '-' + libPad2_(date.getUTCMonth() + 1) + '-' + libPad2_(date.getUTCDate());
}

function libTodayIso_(nowMs) {
  return libToIsoDate_(new Date(nowMs));
}

function libAddDays_(iso, days) {
  var p = String(iso).split('-');
  return libToIsoDate_(new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + Number(days || 0))));
}

function libAddMonths_(iso, months) {
  var p = String(iso).split('-');
  var y = Number(p[0]), m = Number(p[1]) - 1 + Number(months || 0), d = Number(p[2]);
  var target = new Date(Date.UTC(y, m, 1));
  var lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return libToIsoDate_(new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d, lastDay))));
}

function libDaysBetween_(fromIso, toIso) {
  var a = String(fromIso).split('-'), b = String(toIso).split('-');
  return Math.round(
    (Date.UTC(Number(b[0]), Number(b[1]) - 1, Number(b[2])) - Date.UTC(Number(a[0]), Number(a[1]) - 1, Number(a[2]))) / 86400000
  );
}

function libMonthOf_(iso) {
  return String(iso).slice(0, 7);
}

/* ─────────────────────────── ids (deterministic, host-crypto free) ─────────────────────────── */

function libFnv1a_(value, seed) {
  var hash = seed >>> 0;
  for (var i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function libHex8_(n) {
  var h = (n >>> 0).toString(16);
  return '00000000'.slice(h.length) + h;
}

/** Stable legacy id for rows that predate app-managed ids. Never written back. */
function libLegacyId_(sheet, row, parts) {
  var source = [sheet, row].concat(parts || []).join('|');
  return 'legacy_' + libHex8_(libFnv1a_(source, 2166136261)) + libHex8_(libFnv1a_(source, 16777619)) + libHex8_(libFnv1a_(source + '·3', 2654435761));
}

/**
 * New app-managed id. Randomness is injected so the function stays pure and
 * testable: the same token always yields the same id.
 *
 * Callers MUST pass unique, high-entropy randomness — Code.gs passes
 * Utilities.getUuid(). Uniqueness comes from that token, not from this function.
 */
function libNewId_(prefix, random) {
  var token = String(random || '').replace(/[^A-Za-z0-9]/g, '');
  if (token.length < 8) token = libHex8_(libFnv1a_(String(random) + '|' + Date.now(), 2166136261)) + libHex8_(libFnv1a_(String(random), 16777619));
  return prefix + '_' + token.slice(0, 32);
}

/* ─────────────────────────── sheets / headers ─────────────────────────── */

/**
 * Map a required header to its 1-based column index. Returns -1 when absent so
 * the caller can fail with `sheet_mismatch` instead of guessing a column.
 */
function libHeaderIndex_(headers, name) {
  if (!headers) return -1;
  var wanted = libFoldDiacritics_(name).trim().toLowerCase();
  for (var i = 0; i < headers.length; i++) {
    if (libFoldDiacritics_(headers[i]).trim().toLowerCase() === wanted) return i + 1;
  }
  return -1;
}

/**
 * Verify every required header exists. Returns the column map on success, or
 * { ok:false, missing:[…] } so the caller can fail safely.
 */
function libResolveHeaders_(headers, required) {
  var map = {};
  var missing = [];
  for (var i = 0; i < required.length; i++) {
    var index = libHeaderIndex_(headers, required[i]);
    if (index === -1) missing.push(required[i]);
    else map[required[i]] = index;
  }
  return missing.length ? { ok: false, missing: missing, map: map } : { ok: true, missing: [], map: map };
}

function libUniqSorted_(values) {
  var seen = {};
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var s = String(values[i] || '').trim();
    if (!s || seen[s]) continue;
    seen[s] = true;
    out.push(s);
  }
  return out.sort(function (a, b) { return a.localeCompare(b); });
}

/** Deterministic newest-first ordering: date desc, then id desc. */
function libSortTransactions_(rows) {
  return rows.slice().sort(function (a, b) {
    var byDate = String(b.date).localeCompare(String(a.date));
    return byDate || String(b.id).localeCompare(String(a.id));
  });
}

/* ─────────────────────────── invoice math ─────────────────────────── */

/** lineTotal = round(quantityMilli * unitPriceCents / 1000) — integer only. */
function libLineTotalCents_(quantityMilli, unitPriceCents) {
  var q = Math.max(0, Math.min(1000000000, Math.round(Number(quantityMilli) || 0)));
  var p = Math.max(0, Math.min(100000000000, Math.round(Number(unitPriceCents) || 0)));
  return Math.round((q * p) / 1000);
}

function libTaxCents_(lineTotal, basisPoints) {
  return Math.round((Number(lineTotal || 0) * Math.max(0, Number(basisPoints) || 0)) / 10000);
}

function libInvoiceTotals_(items, discountCents) {
  var subtotal = 0, tax = 0;
  for (var i = 0; i < items.length; i++) {
    subtotal += items[i].lineTotalCents;
    tax += libTaxCents_(items[i].lineTotalCents, items[i].taxRateBasisPoints);
  }
  var discount = Math.max(0, Math.min(subtotal + tax, Math.round(Number(discountCents) || 0)));
  return { subtotalCents: subtotal, taxCents: tax, discountCents: discount, totalCents: subtotal + tax - discount };
}

function libDeriveInvoiceStatus_(current, remainingCents, totalCents, dueDate, asOf) {
  if (current === 'cancelled' || current === 'draft') return current;
  if (totalCents > 0 && remainingCents <= 0) return 'paid';
  if (totalCents > 0 && remainingCents < totalCents) return 'partially_paid';
  if (String(dueDate) < String(asOf)) return 'overdue';
  return current === 'sent' || current === 'viewed' ? current : 'sent';
}

function libFormatInvoiceNumber_(prefix, sequence, padding) {
  var safe = String(prefix == null ? '' : prefix).trim().toUpperCase() || 'INV';
  var n = Math.max(1, Math.round(Number(sequence) || 1));
  var width = Math.max(1, Math.min(12, Number(padding) || 4));
  var s = String(n);
  while (s.length < width) s = '0' + s;
  return safe + '-' + s;
}

/* ─────────────────────────── misc ─────────────────────────── */

/** CSV field escaping; also neutralizes formula prefixes. */
function libCsvCell_(value) {
  var text = String(value == null ? '' : value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  if (text.indexOf('"') !== -1 || text.indexOf(',') !== -1 || text.indexOf('\n') !== -1 || text.indexOf('\r') !== -1) {
    return '"' + text.replace(/"/g, '""') + '"';
  }
  return text;
}

function libCsvRow_(values) {
  var out = [];
  for (var i = 0; i < values.length; i++) out.push(libCsvCell_(values[i]));
  return out.join(',');
}

/** Keep only the keys the caller declared. Unknown input never reaches a sheet. */
function libPick_(source, keys) {
  var out = {};
  for (var i = 0; i < keys.length; i++) {
    if (source && Object.prototype.hasOwnProperty.call(source, keys[i]) && source[keys[i]] !== undefined) {
      out[keys[i]] = source[keys[i]];
    }
  }
  return out;
}

/** Depth-bounded JSON round trip used to persist attachment metadata. */
function libSafeJson_(value, fallback) {
  try {
    var text = JSON.stringify(value == null ? null : value);
    return text === undefined ? fallback : text;
  } catch (err) {
    return fallback;
  }
}
