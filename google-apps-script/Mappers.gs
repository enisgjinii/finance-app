/**
 * Mappers.gs — converts raw sheet rows into the API wire format.
 *
 * Wire rules (mirrors packages/finance-engine + packages/validation):
 * - All money leaves this file as INTEGER CENTS. Parsing decimals happens in
 *   exactly one place (amountToCents_).
 * - EUR and USD are detected but never converted.
 * - Legacy rows without IDs receive a deterministic compatibility id derived
 *   from sheet name + source row + date + account + description + amount.
 *   ids are NEVER written back to historical rows in this read-only phase.
 */

function amountToCents_(value, fallbackCurrency) {
  var raw = value;
  var currency = fallbackCurrency || 'EUR';
  if (typeof raw === 'string') {
    var s = raw.trim();
    if (s.indexOf('$') !== -1) currency = 'USD';
    if (s.indexOf('€') !== -1) currency = 'EUR';
    var negative = s.indexOf('(') === 0 && s.indexOf(')') === s.length - 1;
    s = s.replace(/[€$()\s]/g, '');
    // Albanian/EU format "1.234,56" vs plain "1234.56".
    if (s.indexOf(',') !== -1 && s.indexOf('.') !== -1) {
      s = s.lastIndexOf(',') > s.lastIndexOf('.')
        ? s.replace(/\./g, '').replace(',', '.')
        : s.replace(/,/g, '');
    } else if (s.indexOf(',') !== -1) {
      // Single comma: decimal comma unless it looks like thousands (1,200 style kept simple: comma = decimal).
      s = s.replace(',', '.');
    }
    raw = negative ? -Number(s) : Number(s);
  }
  if (raw instanceof Date) raw = 0;
  var num = Number(raw);
  if (!isFinite(num)) num = 0;
  return { cents: Math.round(num * 100), currency: currency };
}

function centsFromValue_(value) {
  return amountToCents_(value).cents;
}

function currencyFrom_(code) {
  var c = String(code || '').trim().toUpperCase();
  if (c.indexOf('USD') !== -1 || c === '$') return 'USD';
  return 'EUR';
}

function toBool_(value) {
  var v = String(value == null ? '' : value).trim().toLowerCase();
  return v === 'po' || v === 'yes' || v === 'true' || v === '1' || v === 'x' || value === true;
}

/**
 * Tipi column → canonical transaction type.
 * Verified workbook values may extend this table; unknown values map to
 * 'expense' only when "Në shpenzime?" says the row counts as spending,
 * otherwise 'reconciliation' so totals are never silently polluted.
 */
function mapType_(tipiRaw, includeInSpendingRaw) {
  var t = normalizeText_(tipiRaw);
  var spendFlag = includeInSpendingRaw === '' || includeInSpendingRaw == null ? null : toBool_(includeInSpendingRaw);
  if (/ark[ëe]|income|pagim marr|hyrje/.test(t)) return 'income';
  if (/transfer/.test(t)) return 'transfer';
  if (/refund|kb ?(return|refund)|kthim/.test(t)) return 'refund';
  if (/exchange|kyç|kamb/.test(t)) return 'currencyExchange';
  if (/hold|autoriz|pending|prit/.test(t)) return 'cardHold';
  if (/shpenz|expense|cost/.test(t)) return 'expense';
  if (spendFlag === true) return 'expense';
  if (spendFlag === false) return 'reconciliation';
  return 'expense';
}

/** Scope is derived, never invented: business categories/accounts win, else personal. */
function mapScope_(category, account) {
  var hay = (normalizeText_(category) + ' ' + normalizeText_(account));
  if (/freelance|client|business|invoice|projek|biznes/.test(hay)) return 'business';
  return 'personal';
}

function normalizeText_(value) {
  return String(value == null ? '' : value).toLowerCase().replace(/\s+/g, ' ').trim();
}

function toIsoDate_(value) {
  if (value instanceof Date) {
    var m = value.getMonth() + 1;
    var d = value.getDate();
    return value.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (d < 10 ? '0' : '') + d;
  }
  var s = String(value || '').trim();
  var dmy = s.match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{4})$/); // 25.09.2026
  if (dmy) return dmy[3] + '-' + pad2_(dmy[2]) + '-' + pad2_(dmy[1]);
  var iso = s.match(/^(\d{4})-(\d{2})(-\d{2})?/);
  if (iso) return iso[1] + '-' + iso[2] + (iso[3] || '');
  return s.slice(0, 10);
}

function pad2_(v) {
  v = String(v);
  return v.length < 2 ? '0' + v : v;
}

function daysWaiting_(addedAtIso) {
  if (!addedAtIso) return 0;
  var added = new Date(addedAtIso + 'T00:00:00');
  if (isNaN(added.getTime())) return 0;
  return Math.max(0, Math.floor((Date.now() - added.getTime()) / 86400000));
}

/** Sheets sometimes carry blank/garbage dates; the wire contract requires YYYY-MM-DD. */
function validIsoOrToday_(value) {
  var iso = toIsoDate_(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : toIsoDate_(new Date());
}

/** Deterministic legacy id: stable across requests, derived, never written back. */
function legacyId_(sheetName, rowNumber, parts) {
  var seed = [sheetName, rowNumber].concat(parts || []).join('|');
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8);
  var hex = digest.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
  return 'legacy-' + hex.slice(0, 20);
}

/* ---------------- row mappers ---------------- */

function mapTransaction_(block, row) {
  var date = validIsoOrToday_(headerValue_(block, row, 'Data'));
  var account = String(headerValue_(block, row, 'Llogaria') || '').trim();
  var description = String(headerValue_(block, row, 'Përshkrimi') || '').trim();
  var money = amountToCents_(headerValue_(block, row, 'Shuma'));
  var category = String(headerValue_(block, row, 'Kategoria') || headerValue_(block, row, 'Kategoria manuale (Cash)') || 'General').trim();
  var type = mapType_(headerValue_(block, row, 'Tipi'), headerValue_(block, row, 'Në shpenzime?'));
  return {
    id: legacyId_(block.name, row.sheetRow, [date, account, description, money.cents, money.currency]),
    date: date,
    account: account,
    description: description,
    amount: money.cents / 100,
    currency: money.currency,
    type: type,
    category: category,
    scope: mapScope_(category, account),
    verified: toBool_(headerValue_(block, row, 'Verifikim')),
    cents: money.cents, // internal only; stripped before the response
  };
}

function mapAccount_(block, row) {
  var money = amountToCents_(headerValue_(block, row, 'Gjendja'));
  return {
    id: legacyId_(block.name, row.sheetRow, [String(headerValue_(block, row, 'Llogaria'))]),
    name: String(headerValue_(block, row, 'Llogaria') || '').trim(),
    type: String(headerValue_(block, row, 'Tipi') || '').trim(),
    source: String(headerValue_(block, row, 'Burimi') || '').trim(),
    balanceCents: money.cents,
    currency: money.currency,
    includeInTotal: toBool_(headerValue_(block, row, 'Në total?')),
    status: String(headerValue_(block, row, 'Statusi') || 'active').trim(),
    notes: String(headerValue_(block, row, 'Shënim') || '').trim() || undefined,
  };
}

function mapPending_(block, row) {
  var currency = currencyFrom_(headerValue_(block, row, 'Valuta'));
  var money = amountToCents_(headerValue_(block, row, 'Shuma'), currency);
  var addedAt = validIsoOrToday_(headerValue_(block, row, 'Shtuar më'));
  var daysRaw = headerValue_(block, row, 'Ditë pritje');
  return {
    id: legacyId_(block.name, row.sheetRow, [String(headerValue_(block, row, 'Klienti')), String(money.cents)]),
    client: String(headerValue_(block, row, 'Klienti') || '').trim(),
    amountCents: money.cents,
    currency: currency,
    status: String(headerValue_(block, row, 'Statusi') || 'open').trim(),
    addedAt: addedAt,
    note: String(headerValue_(block, row, 'Shënim') || '').trim() || undefined,
    daysWaiting: isFinite(Number(daysRaw)) && Number(daysRaw) > 0 ? Math.round(Number(daysRaw)) : daysWaiting_(addedAt),
    priority: String(headerValue_(block, row, 'Prioriteti') || 'normal').trim(),
  };
}

function mapDebt_(block, row) {
  var original = amountToCents_(headerValue_(block, row, 'Shuma fillestare'));
  var remaining = amountToCents_(headerValue_(block, row, 'Mbetja'));
  var pct = Number(headerValue_(block, row, 'Paguar %')) || 0;
  return {
    id: legacyId_(block.name, row.sheetRow, [String(headerValue_(block, row, 'Kredituesi')), String(original.cents)]),
    creditor: String(headerValue_(block, row, 'Kredituesi') || '').trim(),
    type: String(headerValue_(block, row, 'Lloji') || '').trim(),
    originalAmountCents: original.cents,
    remainingAmountCents: remaining.cents,
    interestRate: Number(headerValue_(block, row, 'Interesi %')) || 0,
    minimumPaymentCents: centsFromValue_(headerValue_(block, row, 'Min / muaj')),
    dueDate: toIsoDate_(headerValue_(block, row, 'Afati')) || undefined,
    status: String(headerValue_(block, row, 'Statusi') || 'active').trim(),
    percentagePaid: Math.max(0, Math.min(100, pct)),
    priority: String(headerValue_(block, row, 'Prioriteti') || 'normal').trim(),
  };
}

/** Strip internal helper fields before sending JSON. */
function stripInternal_(tx) {
  var copy = {};
  for (var k in tx) if (k !== 'cents') copy[k] = tx[k];
  return copy;
}
