/**
 * Code.gs — Finance Tracker API runtime.
 *
 * Read + write router for the Google Apps Script Web App. Every mutation:
 *   authorize → validate → lock → idempotency → locate row → version check →
 *   apply → audit → release lock.
 *
 * Sheet safety rules (docs/sheet-map.md):
 *   • Legacy/derived sheets are READ-ONLY: Transaksionet, Në pritje, Borxhet,
 *     Llogaritë v2, Ballina, Analitika, Abonimet v2, the account import tabs.
 *   • New writes only ever touch app-managed sheets (the `Finance * v1` /
 *     Albanian invoice sheets created by setupWorkbook) plus the two verified
 *     value cells in Buxheti.
 *   • Every structural operation verifies headers first and fails with
 *     `sheet_mismatch` instead of guessing a column index.
 *   • Every string written to a cell passes through libSafeCell_.
 *
 * Requires a companion Lib.gs (pure logic, unit-tested from Node).
 */

/* ─────────────────────────── action allowlists ─────────────────────────── */

var READ_ACTIONS = {
  getDashboard: 1,
  getTransactions: 1,
  getAccounts: 1,
  getPendingPayments: 1,
  getDebts: 1,
  getBudget: 1,
  getCarGoal: 1,
  getAnalyticsSummary: 1,
  getClients: 1,
  getInvoices: 1,
  getRecurring: 1,
  getSettings: 1,
  getAuditLog: 1,
  getForecastInput: 1,
  getDriveFileMetadata: 1,
  search: 1
};

var WRITE_ACTIONS = {
  createTransaction: 1,
  updateTransaction: 1,
  voidTransaction: 1,
  attachReceipt: 1,
  detachReceipt: 1,
  createPendingPayment: 1,
  updatePendingPayment: 1,
  markPendingPaid: 1,
  cancelPendingPayment: 1,
  createDebt: 1,
  updateDebt: 1,
  recordDebtPayment: 1,
  closeDebt: 1,
  updateBudget: 1,
  updateCarGoal: 1,
  createClient: 1,
  updateClient: 1,
  createInvoice: 1,
  updateInvoice: 1,
  recordInvoicePayment: 1,
  cancelInvoice: 1,
  duplicateInvoice: 1,
  createRecurringRule: 1,
  updateRecurringRule: 1,
  updateSettings: 1,
  setupWorkbook: 1
};

var WRITE_DISABLED_SCRIPT_PROPERTY = 'WRITES_DISABLED';
var CACHE_GENERATION_PROPERTY = 'CACHE_GENERATION';

/* ─────────────────────────── app-managed sheet schema ─────────────────────────── */

var SHEETS = {
  TX: { name: 'Finance Tx v1', headers: ['ID', 'Data', 'Llogaria', 'Pershkrimi', 'Shuma', 'Valuta', 'Tipi', 'Kategoria', 'Scope', 'Shenimi', 'Klienti', 'Projekti', 'NgaLlogaria', 'TeLlogaria', 'ShumaDest', 'ValutaDest', 'Kursi', 'Bashkengjitja', 'Statusi', 'SyncVersion', 'KrijuarMe', 'PerditesuarMe', 'Burimi', 'Actori', 'IdempotencyKey'] },
  PENDING: { name: 'Finance Pending v1', headers: ['ID', 'Klienti', 'Shuma', 'Valuta', 'Statusi', 'ShtuarMe', 'Shenimi', 'DitëPritje', 'Prioriteti', 'Afati', 'Llogaria', 'ClientId', 'Projekti', 'TransactionId', 'SyncVersion', 'KrijuarMe', 'PerditesuarMe', 'Burimi', 'Actori'] },
  DEBT: { name: 'Finance Debt v1', headers: ['ID', 'Kredituesi', 'Lloji', 'ShumaFillestare', 'Mbetja', 'Interesi', 'MinMuaj', 'Afati', 'Statusi', 'PaguarPercent', 'Prioriteti', 'Shenimi', 'SyncVersion', 'KrijuarMe', 'PerditesuarMe', 'Burimi', 'Actori'] },
  DEBT_PAYMENT: { name: 'Finance Debt Payment v1', headers: ['ID', 'DebtId', 'Shuma', 'PaguarMe', 'Shenimi', 'TransactionId', 'KrijuarMe', 'Actori'] },
  INVOICE: { name: 'Faturat v1', headers: ['ID', 'Numri', 'Statusi', 'ClientId', 'Klienti', 'Email', 'Kompania', 'Adresa', 'Valuta', 'DataLëshimit', 'Afati', 'Nëntotali', 'Tatimi', 'Ulja', 'Totali', 'Paguar', 'Mbetja', 'Shënime', 'UdhëzimePagese', 'TransactionId', 'SyncVersion', 'KrijuarMe', 'PerditesuarMe', 'Burimi', 'Actori'] },
  INVOICE_ITEM: { name: 'Fatura Artikuj v1', headers: ['ID', 'InvoiceId', 'Përshkrimi', 'SasiaMilli', 'CmimiNjesi', 'TatimiBasisPoints', 'Totali'] },
  INVOICE_PAYMENT: { name: 'Fatura Pagesa v1', headers: ['ID', 'InvoiceId', 'Shuma', 'PaguarMe', 'Metoda', 'Shënimi', 'TransactionId', 'KrijuarMe'] },
  CLIENT: { name: 'Klientët v1', headers: ['ID', 'Emri', 'Kompania', 'Email', 'Telefoni', 'Shteti', 'Adresa', 'Shënime', 'Valuta', 'SyncVersion', 'KrijuarMe', 'PerditesuarMe'] },
  RECURRING: { name: 'Recurring v1', headers: ['ID', 'Emri', 'Shuma', 'Valuta', 'Frekuenca', 'Kategoria', 'Llogaria', 'Scope', 'NextDue', 'Aktiv', 'AutoCreate', 'Shënimi', 'SyncVersion', 'KrijuarMe', 'PerditesuarMe'] },
  SETTINGS: { name: 'Finance Settings v1', headers: ['Key', 'Value', 'PerditesuarMe', 'SyncVersion'] },
  AUDIT: { name: 'Finance Audit v1', headers: ['ID', 'EntityType', 'EntityId', 'Action', 'At', 'Actor', 'Source', 'RequestId', 'IdempotencyKey', 'PrevVersion', 'NewVersion', 'Summary'] },
  IDEMPOTENCY: { name: 'Finance Idempotency v1', headers: ['Key', 'Action', 'EntityId', 'Resultat', 'At'] }
};

var LEDGER_SHEET = 'Transaksionet';
var LEGACY_PENDING_SHEET = 'Në pritje';
var LEGACY_DEBT_SHEET = 'Borxhet';
var ACCOUNTS_SHEET = 'Llogaritë v2';
var BUDGET_SHEET = 'Buxheti';

/* ─────────────────────────── entry points ─────────────────────────── */

function doGet(e) {
  return json_({ ok: false, error: { code: 'method_not_allowed', message: 'Use POST.' } });
}

function doPost(e) {
  var body = {};
  try {
    body = e && e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {};
  } catch (err) {
    return json_({ ok: false, error: { code: 'invalid_request', message: 'Request body must be valid JSON.' } });
  }
  return handleRequest_(body || {});
}

function handleRequest_(request) {
  var action = String(request.action || '');
  try {
    authorize_(String(request.token || ''));
    if (!READ_ACTIONS[action] && !WRITE_ACTIONS[action]) {
      throw apiError_('invalid_action', 'Unsupported action: ' + action);
    }
    var params = request.params && typeof request.params === 'object' ? request.params : {};

    // Reads may be cached; writes never are.
    if (READ_ACTIONS[action]) {
      var cacheKey = action + ':' + JSON.stringify(params);
      var cached = cacheGet_(cacheKey);
      if (cached !== undefined) return json_({ ok: true, action: action, data: cached });
      var readData = runRead_(action, params);
      cachePut_(cacheKey, readData);
      return json_({ ok: true, action: action, data: readData });
    }

    if (writesDisabled_()) {
      throw apiError_('writes_disabled', 'Writes are disabled on this deployment (WRITES_DISABLED script property).');
    }

    var result = runWrite_(action, request);
    return json_({ ok: true, action: action, entity: result.entity, replayed: !!result.replayed });
  } catch (err) {
    var code = err && err.apiCode ? err.apiCode : 'unknown';
    var message = err && err.message ? err.message : 'Unexpected server error.';
    // Action + code only. Never amounts, notes, tokens or payloads.
    console.error('[finance-api]', action || 'unknown', code);
    return json_({ ok: false, action: action || undefined, error: { code: code, message: message } });
  }
}

function runRead_(action, params) {
  switch (action) {
    case 'getDashboard': return getDashboard_();
    case 'getTransactions': return getTransactions_(params);
    case 'getAccounts': return { items: getAccountsData_() };
    case 'getPendingPayments': return { items: getPendingData_() };
    case 'getDebts': return { items: getDebtsData_() };
    case 'getBudget': return getBudget_();
    case 'getCarGoal': return getCarGoal_();
    case 'getAnalyticsSummary': return getAnalyticsSummary_();
    case 'getClients': return { items: getClientsData_() };
    case 'getInvoices': return getInvoices_(params);
    case 'getRecurring': return { items: getRecurringData_() };
    case 'getSettings': return getSettings_();
    case 'getAuditLog': return getAuditLog_(params);
    case 'getForecastInput': return getForecastInput_();
    case 'getDriveFileMetadata': return getDriveFileMetadata_(params);
    case 'search': return search_(params);
    default: throw apiError_('invalid_action', 'Unsupported action.');
  }
}

function runWrite_(action, request) {
  var body = request.body && typeof request.body === 'object' ? request.body : {};
  var actor = sanitizeActor_(String(request.actor || 'owner'));
  var source = sanitizeSource_(String(request.source || 'web'));
  var requestId = String(request.requestId || '').slice(0, 64);
  var idempotencyKey = String(body.idempotencyKey || request.idempotencyKey || '').trim();
  if (idempotencyKey && !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    throw apiError_('validation_failed', 'Invalid idempotency key.');
  }

  if (action === 'setupWorkbook') return { entity: setupWorkbook_(), replayed: false };

  var requestHash = idempotencyKey ? idempotencyPayloadHash_(body) : '';

  // Replay guard runs before the lock so a duplicate never takes the lock twice.
  if (idempotencyKey) {
    var replay = readIdempotency_(idempotencyKey, action, requestHash);
    if (replay) return { entity: replay, replayed: true };
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    // Re-check under the lock: a concurrent duplicate may have just committed.
    if (idempotencyKey) {
      var underLock = readIdempotency_(idempotencyKey, action, requestHash);
      if (underLock) return { entity: underLock, replayed: true };
    }
    var outcome = applyWrite_(action, body, actor, source, requestId, idempotencyKey);
    if (idempotencyKey) writeIdempotency_(idempotencyKey, action, requestHash, outcome.id || '', outcome.entity);
    return { entity: outcome.entity, replayed: false };
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

var WRITERS = {
  createTransaction: createTransaction_,
  updateTransaction: updateTransaction_,
  voidTransaction: voidTransaction_,
  attachReceipt: attachReceipt_,
  detachReceipt: detachReceipt_,
  createPendingPayment: createPendingPayment_,
  updatePendingPayment: updatePendingPayment_,
  markPendingPaid: markPendingPaid_,
  cancelPendingPayment: cancelPendingPayment_,
  createDebt: createDebt_,
  updateDebt: updateDebt_,
  recordDebtPayment: recordDebtPayment_,
  closeDebt: closeDebt_,
  updateBudget: updateBudget_,
  updateCarGoal: updateCarGoal_,
  createClient: createClient_,
  updateClient: updateClient_,
  createInvoice: createInvoice_,
  updateInvoice: updateInvoice_,
  recordInvoicePayment: recordInvoicePayment_,
  cancelInvoice: cancelInvoice_,
  duplicateInvoice: duplicateInvoice_,
  createRecurringRule: createRecurringRule_,
  updateRecurringRule: updateRecurringRule_,
  updateSettings: updateSettings_
};

function applyWrite_(action, body, actor, source, requestId, idempotencyKey) {
  var fn = WRITERS[action];
  if (!fn) throw apiError_('invalid_action', 'Unsupported write action.');
  return fn(body, actor, source, requestId, idempotencyKey);
}

/* ─────────────────────────── auth / config ─────────────────────────── */

function authorize_(token) {
  var expected = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
  if (!expected) throw apiError_('config_missing', 'API token is not configured in Script Properties.');
  if (!token || !constantTimeEquals_(token, expected)) throw apiError_('unauthorized', 'Invalid API token.');
}

function constantTimeEquals_(a, b) {
  var left = String(a), right = String(b);
  if (left.length !== right.length) return false;
  var diff = 0;
  for (var i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

function writesDisabled_() {
  var flag = PropertiesService.getScriptProperties().getProperty(WRITE_DISABLED_SCRIPT_PROPERTY);
  return String(flag).trim().toLowerCase() === 'true';
}

function getSpreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw apiError_('config_missing', 'SPREADSHEET_ID is not configured in Script Properties.');
  try {
    return SpreadsheetApp.openById(id);
  } catch (err) {
    throw apiError_('sheet_mismatch', 'Cannot open the configured Finance Tracker spreadsheet.');
  }
}

function scriptTimeZone_() {
  return Session.getScriptTimeZone() || 'Europe/Belgrade';
}

function nowMs_() {
  return Date.now();
}

function todayIso_() {
  return libTodayIso_(nowMs_());
}

function sanitizeActor_(actor) {
  return libSafeCell_(String(actor || 'owner').slice(0, 120)) || 'owner';
}

function sanitizeSource_(source) {
  var allowed = ['web', 'mobile', 'mcp', 'recurring', 'import'];
  var s = String(source || '').trim();
  return allowed.indexOf(s) === -1 ? 'web' : s;
}

/* ─────────────────────────── app-managed sheet helpers ─────────────────────────── */

/**
 * Get an app-managed sheet, verifying its headers. Never creates implicitly
 * during a read or a write: `sheet_mismatch` is returned so the operator can
 * run setupWorkbook deliberately.
 */
function appSheet_(key) {
  var def = SHEETS[key];
  if (!def) throw apiError_('sheet_mismatch', 'Unknown app sheet: ' + key);
  var sheet = getSpreadsheet_().getSheetByName(def.name);
  if (!sheet) {
    throw apiError_('sheet_mismatch', 'App-managed sheet "' + def.name + '" is missing. Run the setupWorkbook action once.');
  }
  var lastColumn = Math.max(def.headers.length, sheet.getLastColumn());
  var headers = sheet.getRange(1, 1, 1, lastColumn).getDisplayValues()[0] || [];
  var resolved = libResolveHeaders_(headers, def.headers);
  if (!resolved.ok) {
    throw apiError_('sheet_mismatch', 'Sheet "' + def.name + '" is missing expected columns: ' + resolved.missing.join(', '));
  }
  return { sheet: sheet, def: def, map: resolved.map };
}

function nextEmptyRow_(sheet, idColumn) {
  var last = sheet.getLastRow();
  return last < 1 ? 2 : last + 1;
}

/** Write one app-managed row, coercing every string through libSafeCell_. */
function writeRow_(context, values) {
  var targetRow = nextEmptyRow_(context.sheet, context.map.ID);
  var def = context.def;
  var row = new Array(def.headers.length).fill('');
  for (var i = 0; i < def.headers.length; i++) {
    var header = def.headers[i];
    if (!Object.prototype.hasOwnProperty.call(values, header)) continue;
    row[i] = coerceCell_(values[header]);
  }
  context.sheet.getRange(targetRow, 1, 1, row.length).setValues([row]);
  return targetRow;
}

function updateRow_(context, rowNumber, values) {
  var def = context.def;
  var existing = context.sheet.getRange(rowNumber, 1, 1, def.headers.length).getValues()[0] || [];
  for (var i = 0; i < def.headers.length; i++) {
    var header = def.headers[i];
    if (!Object.prototype.hasOwnProperty.call(values, header)) continue;
    existing[i] = coerceCell_(values[header]);
  }
  context.sheet.getRange(rowNumber, 1, 1, def.headers.length).setValues([existing]);
}

/** Numbers stay numbers so sheet formulas keep working; text is neutralized. */
function coerceCell_(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return isFinite(value) ? value : '';
  if (typeof value === 'boolean') return value;
  return libSafeCell_(value);
}

/** Find a data row by its ID column. Returns the 1-based row, or 0. */
function findRowById_(context, id) {
  if (!id) return 0;
  var idCol = context.map.ID;
  var lastRow = context.sheet.getLastRow();
  if (lastRow < 2) return 0;
  var values = context.sheet.getRange(2, idCol, lastRow - 1, 1).getDisplayValues();
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]).trim() === String(id)) return i + 2;
  }
  return 0;
}

function readRows_(context) {
  var def = context.def;
  var lastRow = context.sheet.getLastRow();
  if (lastRow < 2) return [];
  var raw = context.sheet.getRange(2, 1, lastRow - 1, def.headers.length).getValues();
  var display = context.sheet.getRange(2, 1, lastRow - 1, def.headers.length).getDisplayValues();
  // Not every app sheet keys on `ID` (the idempotency sheet keys on `Key`),
  // so the key column falls back to the first declared header.
  var keyHeader = context.map.ID ? 'ID' : def.headers[0];
  var rows = [];
  for (var i = 0; i < raw.length; i++) {
    var mapped = {};
    var empty = true;
    for (var c = 0; c < def.headers.length; c++) {
      var header = def.headers[c];
        // App cells are written through libSafeCell_; undo that prefix on read.
      mapped[header] = { raw: raw[i][c], display: libUnescapeCell_(display[i][c]) };
      if (String(display[i][c] == null ? '' : display[i][c]).trim()) empty = false;
    }
    if (empty) continue;
    if (String(mapped[keyHeader].display == null ? '' : mapped[keyHeader].display).trim()) rows.push(mapped);
  }
  return rows;
}

/**
 * Cell readers are null-safe: an unexpected header yields '' instead of
 * throwing, so one unexpected column can never fail an entire request.
 * Structural writes still go through appSheet_(), which does verify headers.
 */
function cellAt(row, header, context) {
  var index = context.map[header];
  if (!index) return null;
  return row[context.def.headers[index - 1]] || null;
}

function text_(row, header, context) {
  return String(cellText(row, header, context) || '').trim();
}

function cellText(row, header, context) {
  var cell = cellAt(row, header, context);
  return cell ? cell.display : '';
}

function cellRaw(row, header, context) {
  var cell = cellAt(row, header, context);
  return cell ? cell.raw : '';
}

function number_(row, header, context) {
  return libParseAmount_(cellRaw(row, header, context), cellText(row, header, context));
}

/* ─────────────────────────── idempotency ─────────────────────────── */

function readIdempotency_(key, action, requestHash) {
  var context;
  try {
    context = appSheet_('IDEMPOTENCY');
  } catch (err) {
    return null; // Idempotency storage missing: fail open, the lock still protects.
  }
  var row = findKeyRow_(context, key);
  if (!row) return null;
  // Read the named columns explicitly: they are not adjacent in the sheet.
  var actionCol = context.map.Action;
  var resultCol = context.map.Resultat;
  var storedAction = context.sheet.getRange(row, actionCol, 1, 1).getDisplayValues()[0][0];
  if (String(storedAction) !== String(action)) {
    throw apiError_('duplicate_request', 'This idempotency key was already used for a different operation.');
  }
  var storedResult = context.sheet.getRange(row, resultCol, 1, 1).getValues()[0][0];
  try {
    var parsed = JSON.parse(String(storedResult));
    if (parsed && typeof parsed === 'object' && Object.prototype.hasOwnProperty.call(parsed, 'requestHash') && Object.prototype.hasOwnProperty.call(parsed, 'entity')) {
      if (String(parsed.requestHash || '') !== String(requestHash || '')) {
        throw apiError_('duplicate_request', 'This idempotency key was already used for a different request payload.');
      }
      return parsed.entity;
    }
    return parsed;
  } catch (err) {
    if (err && err.apiCode) throw err;
    return null;
  }
}

function idempotencyPayloadHash_(body) {
  var normalized = {};
  var keys = Object.keys(body || {}).sort();
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    if (key === 'idempotencyKey') continue;
    normalized[key] = body[key];
  }
  var text = stableJson_(normalized);
  return libHex8_(libFnv1a_(text, 2166136261)) + libHex8_(libFnv1a_(text, 16777619)) + libHex8_(libFnv1a_(text + '|2', 2654435761));
}

function stableJson_(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (Object.prototype.toString.call(value) === '[object Array]') {
    var parts = [];
    for (var i = 0; i < value.length; i++) parts.push(stableJson_(value[i]));
    return '[' + parts.join(',') + ']';
  }
  if (typeof value === 'object') {
    var keys = Object.keys(value).sort();
    var out = [];
    for (var k = 0; k < keys.length; k++) out.push(JSON.stringify(keys[k]) + ':' + stableJson_(value[keys[k]]));
    return '{' + out.join(',') + '}';
  }
  return JSON.stringify(String(value));
}

/** The idempotency sheet is keyed on `Key`, not on an `ID` column. */
function findKeyRow_(context, key) {
  if (!key) return 0;
  var keyCol = context.map.Key;
  if (!keyCol) return 0;
  var lastRow = context.sheet.getLastRow();
  if (lastRow < 2) return 0;
  var values = context.sheet.getRange(2, keyCol, lastRow - 1, 1).getDisplayValues();
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]).trim() === String(key)) return i + 2;
  }
  return 0;
}

function writeIdempotency_(key, action, requestHash, entityId, entity) {
  var context;
  try {
    context = appSheet_('IDEMPOTENCY');
  } catch (err) {
    return;
  }
  context.sheet.appendRow([
    libSafeCell_(key),
    libSafeCell_(action),
    libSafeCell_(String(entityId || '')),
    libSafeCell_(JSON.stringify({ requestHash: requestHash || '', entity: entity })),
    new Date(nowMs_())
  ]);
}

/* ─────────────────────────── audit ─────────────────────────── */

function audit_(entry) {
  var context;
  try {
    context = appSheet_('AUDIT');
  } catch (err) {
    console.error('[finance-audit] audit sheet unavailable');
    return;
  }
  context.sheet.appendRow([
    libSafeCell_(libNewId_('aud', Utilities.getUuid())),
    libSafeCell_(String(entry.entityType || '')),
    libSafeCell_(String(entry.entityId || '')),
    libSafeCell_(String(entry.action || '')),
    new Date(nowMs_()),
    libSafeCell_(String(entry.actor || 'owner')),
    libSafeCell_(String(entry.source || 'web')),
    libSafeCell_(String(entry.requestId || '')),
    libSafeCell_(String(entry.idempotencyKey || '')),
    entry.previousSyncVersion === undefined || entry.previousSyncVersion === null ? '' : Number(entry.previousSyncVersion),
    entry.newSyncVersion === undefined || entry.newSyncVersion === null ? '' : Number(entry.newSyncVersion),
    // Minimal summary only — never the full record.
    libSafeCell_(String(entry.summary || '').slice(0, 200))
  ]);
}

function getAuditLog_(params) {
  var context = appSheet_('AUDIT');
  var rows = readRows_(context).reverse();
  // Optional filters are applied before the limit so the transaction detail
  // panel gets one record's history instead of the whole ledger.
  var entityId = params.entityId ? String(params.entityId) : '';
  var entityType = params.entityType ? String(params.entityType) : '';
  if (entityId || entityType) {
    rows = rows.filter(function (row) {
      if (entityId && text_(row, 'EntityId', context) !== entityId) return false;
      if (entityType && text_(row, 'EntityType', context) !== entityType) return false;
      return true;
    });
  }
  var limit = libClampInt_(params.limit, 1, 200, 50);
  var items = rows.slice(0, limit).map(function (row) {
    return {
      id: text_(row, 'ID', context),
      entityType: text_(row, 'EntityType', context),
      entityId: text_(row, 'EntityId', context),
      action: text_(row, 'Action', context),
      at: libNormalizeDate_(cellRaw(row, 'At', context), cellText(row, 'At', context)) + 'T' + String(cellText(row, 'At', context)).slice(11, 19) + 'Z',
      actor: text_(row, 'Actor', context),
      source: text_(row, 'Source', context),
      requestId: text_(row, 'RequestId', context) || undefined,
      idempotencyKey: text_(row, 'IdempotencyKey', context) || undefined,
      previousSyncVersion: cellRaw(row, 'PrevVersion', context) === '' ? undefined : Number(cellRaw(row, 'PrevVersion', context)),
      newSyncVersion: cellRaw(row, 'NewVersion', context) === '' ? undefined : Number(cellRaw(row, 'NewVersion', context)),
      summary: text_(row, 'Summary', context) || undefined
    };
  });
  return { items: items, total: rows.length };
}

/* ─────────────────────────── setup ─────────────────────────── */

/**
 * Idempotent: creates only the missing app-managed sheets, never touches an
 * existing one. Two passes — create everything, then audit — so the audit
 * sheet itself exists before the first entry is written.
 */
function setupWorkbook_() {
  var spreadsheet = getSpreadsheet_();
  var created = [];
  var existing = [];
  for (var key in SHEETS) {
    if (!Object.prototype.hasOwnProperty.call(SHEETS, key)) continue;
    var def = SHEETS[key];
    if (spreadsheet.getSheetByName(def.name)) {
      existing.push(def.name);
      continue;
    }
    var sheet = spreadsheet.insertSheet(def.name);
    sheet.getRange(1, 1, 1, def.headers.length).setValues([def.headers]);
    sheet.setFrozenRows(1);
    created.push({ name: def.name, columns: def.headers.length });
  }
  for (var i = 0; i < created.length; i++) {
    audit_({ entityType: 'workbook', entityId: created[i].name, action: 'create_sheet', actor: 'owner', source: 'web', summary: created[i].columns + ' columns' });
  }
  if (created.length) cacheBump_();
  return {
    created: created.map(function (c) { return c.name; }),
    existing: existing,
    details: created
  };
}

function cacheBump_() {
  // Persistent generation, not a module-local counter: Apps Script may serve
  // reads and writes from different VM instances sharing the same ScriptCache.
  try {
    var props = PropertiesService.getScriptProperties();
    var next = Number(props.getProperty(CACHE_GENERATION_PROPERTY) || 0) + 1;
    props.setProperty(CACHE_GENERATION_PROPERTY, String(next));
    cacheGeneration_ = 'g' + next;
  } catch (err) {
    cacheBumpCount_ += 1;
    cacheGeneration_ = 'local' + cacheBumpCount_;
  }
}

/* ─────────────────────────── transactions ─────────────────────────── */

function createTransaction_(body, actor, source, requestId, idempotencyKey) {
  validateTransactionBody_(body);
  var context = appSheet_('TX');
  var id = libNewId_('tx', Utilities.getUuid());
  var now = nowMs_();
  var isExchange = body.type === 'currencyExchange';
  var currency = body.currency === 'USD' ? 'USD' : 'EUR';
  writeRow_(context, {
    ID: id,
    Data: body.date,
    Llogaria: body.account,
    Pershkrimi: body.description,
    Shuma: libFromCents_(libClampCents_(body.amountCents)),
    Valuta: currency,
    Tipi: body.type,
    Kategoria: body.category || 'Other',
    Scope: body.scope || 'personal',
    Shenimi: body.note || '',
    Klienti: body.client || '',
    Projekti: body.project || '',
    TeLlogaria: body.destinationAccount || '',
    ShumaDest: isExchange ? libFromCents_(libClampCents_(body.destinationAmountCents)) : '',
    ValutaDest: isExchange ? body.destinationCurrency : '',
    Kursi: isExchange ? Number(body.appliedRate) : '',
    Bashkengjitja: body.attachment ? libSafeJson_(body.attachment, '') : '',
    Statusi: 'active',
    SyncVersion: 1,
    KrijuarMe: new Date(now),
    PerditesuarMe: new Date(now),
    Burimi: source,
    Actori: actor,
    IdempotencyKey: idempotencyKey || ''
  });
  audit_({ entityType: 'transaction', entityId: id, action: 'create', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, newSyncVersion: 1 });
  cacheBump_();
  return { id: id, entity: readTransactionById_(id) };
}

/**
 * The type invariants every transaction row must satisfy, checked against the
 * row as it will be stored.
 *
 * Both create and update go through this, so the rules cannot drift apart. Update
 * passes the MERGED row: validating only the fields in the request would let a
 * rename turn a transfer into a self-transfer.
 */
function validateTransactionShape_(type, row) {
  if (type === 'transfer') {
    if (!String(row.destinationAccount || '').trim()) throw apiError_('validation_failed', 'A transfer needs a destination account.');
    if (libFoldDiacritics_(row.destinationAccount).trim().toLowerCase() === libFoldDiacritics_(row.account || '').trim().toLowerCase()) {
      throw apiError_('validation_failed', 'Source and destination accounts must differ.');
    }
  }
  if (type === 'currencyExchange') {
    if (!String(row.destinationAccount || '').trim()) throw apiError_('validation_failed', 'A currency exchange needs a destination account.');
    if (!(libClampCents_(row.destinationAmountCents) > 0)) throw apiError_('validation_failed', 'A currency exchange needs the amount actually received.');
    if (!row.destinationCurrency) throw apiError_('validation_failed', 'A currency exchange needs the destination currency.');
    if (row.destinationCurrency === row.currency) throw apiError_('validation_failed', 'A currency exchange must change currency.');
    var rate = Number(row.appliedRate);
    if (!isFinite(rate) || rate <= 0) throw apiError_('validation_failed', 'A currency exchange needs the rate you actually got.');
  }
}

function validateTransactionBody_(body) {
  if (!body || typeof body !== 'object') throw apiError_('validation_failed', 'A transaction body is required.');
  var types = ['income', 'expense', 'transfer', 'refund', 'currencyExchange'];
  if (types.indexOf(String(body.type)) === -1) throw apiError_('validation_failed', 'Unsupported transaction type.');
  // Apply the same default the wire contract applies, so validation and
  // persistence can never disagree about the currency.
  var currency = body.currency === 'USD' ? 'USD' : 'EUR';
  if (!libIsIsoDate_(String(body.date))) throw apiError_('validation_failed', 'A valid date is required.');
  if (!String(body.description || '').trim()) throw apiError_('validation_failed', 'A description is required.');
  if (!String(body.account || '').trim()) throw apiError_('validation_failed', 'An account is required.');
  var amount = libClampCents_(body.amountCents);
  if (!(amount > 0)) throw apiError_('validation_failed', 'Amount must be greater than zero.');
  validateTransactionShape_(body.type, {
    account: body.account,
    destinationAccount: body.destinationAccount,
    destinationAmountCents: body.destinationAmountCents,
    destinationCurrency: body.destinationCurrency,
    currency: currency,
    appliedRate: body.appliedRate
  });
  if (body.attachment) {
    var check = libValidateAttachment_(body.attachment.mimeType, body.attachment.fileName, body.attachment.size);
    if (!check.ok) throw apiError_(check.reason, check.reason === 'upload_too_large' ? 'The attachment is too large.' : 'Unsupported attachment type.');
  }
}

function readTransactionById_(id) {
  var all = getTransactionsData_();
  for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
  throw apiError_('not_found', 'Transaction not found.');
}

function findAppTx_(id) {
  var context = appSheet_('TX');
  var row = findRowById_(context, id);
  if (!row) return null;
  return { context: context, rowNumber: row, record: readRows_(context).filter(function (r) { return text_(r, 'ID', context) === id; })[0] };
}

function updateTransaction_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var found = findAppTx_(id);
  if (!found) throw apiError_('not_found', 'Only app-created transactions can be edited.');
  var context = found.context;
  var current = readAppTransaction_(found.record, context);
  assertVersion_(body.expectedSyncVersion, current.syncVersion, current);
  if (current.status !== 'active') throw apiError_('validation_failed', 'A voided transaction cannot be edited.');

  // Resolve the row as it WILL be, then validate the invariants against that.
  // Validating only the fields present in the request would let a rename turn a
  // transfer into a self-transfer, or an exchange into a same-currency no-op.
  var nextAccount = body.account || current.account;
  var nextDestination = body.destinationAccount === undefined ? current.destinationAccount || '' : body.destinationAccount;
  var nextDestinationCents =
    body.destinationAmountCents === undefined ? Math.round((current.destinationAmount || 0) * 100) : libClampCents_(body.destinationAmountCents);
  var nextCurrency = current.currency === 'USD' ? 'USD' : 'EUR';
  var nextDestinationCurrency = body.destinationCurrency === undefined ? current.destinationCurrency || '' : body.destinationCurrency;
  validateTransactionShape_(current.type, {
    account: nextAccount,
    destinationAccount: nextDestination,
    destinationAmountCents: nextDestinationCents,
    destinationCurrency: nextDestinationCurrency,
    currency: nextCurrency,
    appliedRate: body.appliedRate === undefined ? current.appliedRate : body.appliedRate,
  });

  var patch = {
    Data: body.date || current.date,
    Llogaria: nextAccount,
    Pershkrimi: body.description || current.description,
    Kategoria: body.category || current.category,
    Scope: body.scope || current.scope,
    Shenimi: body.note === undefined ? current.note || '' : body.note,
    Klienti: body.client === undefined ? current.client || '' : body.client,
    Projekti: body.project === undefined ? current.project || '' : body.project,
    TeLlogaria: nextDestination,
    Statusi: 'active',
    SyncVersion: current.syncVersion + 1,
    PerditesuarMe: new Date(nowMs_()),
    Actori: actor
  };
  if (body.amountCents !== undefined) patch.Shuma = libFromCents_(libClampCents_(body.amountCents));
  if (body.destinationAmountCents !== undefined) patch.ShumaDest = libFromCents_(libClampCents_(body.destinationAmountCents));
  if (body.destinationCurrency !== undefined) patch.ValutaDest = body.destinationCurrency;
  if (body.appliedRate !== undefined) patch.Kursi = Number(body.appliedRate);
  if (body.attachment !== undefined) patch.Bashkengjitja = body.attachment ? libSafeJson_(body.attachment, '') : '';
  updateRow_(context, found.rowNumber, patch);
  audit_({ entityType: 'transaction', entityId: id, action: 'update', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, previousSyncVersion: current.syncVersion, newSyncVersion: current.syncVersion + 1 });
  cacheBump_();
  return { id: id, entity: readTransactionById_(id) };
}

function voidTransaction_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var found = findAppTx_(id);
  if (!found) throw apiError_('not_found', 'Only app-created transactions can be voided.');
  var context = found.context;
  var current = readAppTransaction_(found.record, context);
  assertVersion_(body.expectedSyncVersion, current.syncVersion, current);
  if (current.status === 'void') return { id: id, entity: current };
  // Financial history is never destroyed: the row survives as `void`.
  updateRow_(context, found.rowNumber, {
    Statusi: 'void',
    Shenimi: body.reason ? (current.note ? current.note + ' · voided: ' + body.reason : 'voided: ' + body.reason) : current.note || '',
    SyncVersion: current.syncVersion + 1,
    PerditesuarMe: new Date(nowMs_()),
    Actori: actor
  });
  audit_({ entityType: 'transaction', entityId: id, action: 'void', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, previousSyncVersion: current.syncVersion, newSyncVersion: current.syncVersion + 1, summary: body.reason ? String(body.reason).slice(0, 120) : '' });
  cacheBump_();
  return { id: id, entity: readTransactionById_(id) };
}

/**
 * Resolve a Drive file into validated attachment metadata.
 *
 * Name, MIME type and size are read from Drive, never from the request: a
 * client that claimed `mimeType: image/png` for an `.exe` would otherwise get
 * a misleading row in the ledger. Returns `{ ok: true, ref }` or
 * `{ ok: false, code, message }` so the caller can raise a typed error.
 */
function resolveDriveAttachment_(fileId) {
  var id = String(fileId || '').trim();
  if (!id) return { ok: false, code: 'validation_failed', message: 'A Drive file id is required.' };
  if (typeof DriveApp === 'undefined' || !DriveApp || typeof DriveApp.getFileById !== 'function') {
    return { ok: false, code: 'config_missing', message: 'The Drive API scope is not authorized for this Apps Script project.' };
  }
  var file;
  try {
    file = DriveApp.getFileById(id);
  } catch (error) {
    return { ok: false, code: 'not_found', message: 'That Drive file does not exist or is not shared with this Apps Script project.' };
  }
  if (!file) return { ok: false, code: 'not_found', message: 'That Drive file does not exist or is not shared with this Apps Script project.' };
  var name = '';
  var mimeType = '';
  var size = 0;
  try {
    name = String(file.getName());
    mimeType = String(file.getMimeType());
    size = Number(file.getSize());
  } catch (error) {
    return { ok: false, code: 'internal', message: 'Drive could not be read for that file.' };
  }
  var check = libValidateAttachment_(mimeType, name, size);
  if (!check.ok) {
    return {
      ok: false,
      code: check.reason,
      message: check.reason === 'upload_too_large' ? 'That file is larger than the 25 MB attachment limit.' : 'Only PDF, JPEG, PNG and WebP receipts up to 25 MB can be attached.'
    };
  }
  return {
    ok: true,
    ref: {
      fileId: id,
      fileName: check.fileName,
      mimeType: String(mimeType).toLowerCase(),
      size: check.size,
      createdAt: new Date(nowMs_()).toISOString()
    }
  };
}

function getDriveFileMetadata_(params) {
  var resolved = resolveDriveAttachment_(params && params.fileId);
  if (!resolved.ok) throw apiError_(resolved.code, resolved.message);
  return resolved.ref;
}

function attachReceipt_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var found = findAppTx_(id);
  if (!found) throw apiError_('not_found', 'Only app-created transactions can receive a receipt.');
  var context = found.context;
  var current = readAppTransaction_(found.record, context);
  // Checked before Drive is contacted, so a stale attach cannot overwrite a newer
  // one, and a doomed request costs no Drive call.
  assertVersion_(body.expectedSyncVersion, current.syncVersion);
  var resolved = resolveDriveAttachment_(body.fileId);
  if (!resolved.ok) throw apiError_(resolved.code, resolved.message);
  // Only metadata is stored — the file itself lives in Drive.
  updateRow_(context, found.rowNumber, {
    Bashkengjitja: libSafeJson_(resolved.ref, ''),
    SyncVersion: current.syncVersion + 1,
    PerditesuarMe: new Date(nowMs_()),
    Actori: actor
  });
  audit_({ entityType: 'transaction', entityId: id, action: 'attach_receipt', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, newSyncVersion: current.syncVersion + 1 });
  cacheBump_();
  return { id: id, entity: readTransactionById_(id) };
}

function detachReceipt_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var found = findAppTx_(id);
  if (!found) throw apiError_('not_found', 'Only app-created transactions can be edited.');
  var context = found.context;
  var current = readAppTransaction_(found.record, context);
  // Without this, a detach based on a stale read would clear an attachment that
  // was added after the user loaded the record.
  assertVersion_(body.expectedSyncVersion, current.syncVersion);
  updateRow_(context, found.rowNumber, {
    Bashkengjitja: '',
    SyncVersion: current.syncVersion + 1,
    PerditesuarMe: new Date(nowMs_()),
    Actori: actor
  });
  audit_({ entityType: 'transaction', entityId: id, action: 'detach_receipt', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, newSyncVersion: current.syncVersion + 1 });
  cacheBump_();
  return { id: id, entity: readTransactionById_(id) };
}

/** Optimistic concurrency. A stale client must never silently overwrite. */
function assertVersion_(expected, actual) {
  if (expected === undefined || expected === null || expected === '') {
    throw apiError_('validation_failed', 'expectedSyncVersion is required for this mutation.');
  }
  if (Number(expected) !== Number(actual)) {
    throw apiError_('version_conflict', 'This record has changed since it was loaded.');
  }
}

/* ─────────────────────────── transaction reads (legacy + app) ─────────────────────────── */

function getTransactionsData_() {
  return libSortTransactions_(getLegacyTransactionsData_().concat(getAppTransactionsData_()));
}

/** The legacy ledger: read-only, append-chronological, tail window for speed. */
function getLegacyTransactionsData_(windowRows) {
  var cached = cacheGet_('transactions:v5');
  if (cached && !windowRows) return cached;
  var sheet = getSheet_(LEDGER_SHEET);
  var lastRow = findLastNonEmptyRow_(sheet, 1, 2);
  if (lastRow < 2) return [];
  var startRow = windowRows ? Math.max(2, lastRow - windowRows + 1) : 2;
  var rows = parseLegacyTransactionRows_(sheet, startRow, lastRow - startRow + 1);
  if (!windowRows) cachePut_('transactions:v5', rows);
  return rows;
}

/**
 * Dashboard/analytics window: the ledger is append-chronological, so the
 * current + previous month and the recent tail always live in the last N rows.
 * Reading the tail instead of all ~50k is the main cold-request win.
 */
function getRecentTransactionsData_(windowRows) {
  var sheet = getSheet_(LEDGER_SHEET);
  var lastRow = findLastNonEmptyRow_(sheet, 1, 2);
  if (lastRow < 2) return [];
  var startRow = Math.max(2, lastRow - windowRows + 1);
  return parseLegacyTransactionRows_(sheet, startRow, lastRow - startRow + 1);
}

function parseLegacyTransactionRows_(sheet, startRow, rowCount) {
  // Only the date and the amount need their DISPLAY value: one is a formatted
  // date the locale may have rewritten, the other may be "1.234,56" or
  // "$2,450.00" with no numeric value behind it. Fetching display values for all
  // 11 columns of a 5000-row window is what made a cold dashboard take 30s.
  var raw = sheet.getRange(startRow, 1, rowCount, 11).getValues();
  var displayDate = sheet.getRange(startRow, 1, rowCount, 1).getDisplayValues();
  var displayAmount = sheet.getRange(startRow, 4, rowCount, 1).getDisplayValues();
  var rows = [];
  for (var i = 0; i < raw.length; i++) {
    var r = raw[i];
    var d = [displayDate[i][0], r[1], r[2], displayAmount[i][0], r[4], r[5], r[6], r[7], r[8], r[9], r[10]];
    if (!String(d[0] || '').trim() || !String(d[1] || '').trim()) continue;
    var rowNumber = startRow + i;
    var amount = libParseAmount_(r[3], d[3]);
    if (!isFinite(amount)) continue;
    var date = libNormalizeDate_(r[0], d[0]);
    if (!date) continue;
    var category = String(d[6] || '').trim() || 'Uncategorised';
    var note = String(d[10] || '').trim();
    var account = String(d[1] || '').trim();
    var description = String(d[2] || '').trim();
    var currency = libInferCurrency_(d[3]);
    rows.push({
      id: libLegacyId_(LEDGER_SHEET, rowNumber, [date, account, description, d[3], currency]),
      date: date,
      account: account,
      description: description,
      amount: Math.abs(amount),
      currency: currency,
      type: libNormalizeType_(d[5], d[6], d[2], amount),
      category: category,
      scope: libNormalizeScope_('', category, description, note),
      verified: libNormalizeStatus_(category) !== 'per verifikim' && libNormalizeStatus_(note).indexOf('paqart') === -1,
      note: note || undefined,
      status: 'active',
      legacy: true
    });
  }
  return rows;
}

function getAppTransactionsData_() {
  var context;
  try {
    context = appSheet_('TX');
  } catch (err) {
    return [];
  }
  var out = [];
  var rows = readRows_(context);
  for (var i = 0; i < rows.length; i++) out.push(readAppTransaction_(rows[i], context));
  return out;
}

function readAppTransaction_(row, context) {
  var attachmentRaw = text_(row, 'Bashkengjitja', context);
  var attachment;
  if (attachmentRaw) {
    try {
      attachment = JSON.parse(attachmentRaw);
    } catch (err) {
      attachment = undefined;
    }
  }
  var amount = number_(row, 'Shuma', context);
  var destination = number_(row, 'ShumaDest', context);
  return {
    id: text_(row, 'ID', context),
    date: libNormalizeDate_(cellRaw(row, 'Data', context), cellText(row, 'Data', context)),
    account: text_(row, 'Llogaria', context),
    description: text_(row, 'Pershkrimi', context),
    amount: isFinite(amount) ? Math.abs(amount) : 0,
    currency: libInferCurrency_(cellText(row, 'Valuta', context), text_(row, 'Valuta', context)),
    type: libNormalizeType_(text_(row, 'Tipi', context), text_(row, 'Kategoria', context), text_(row, 'Pershkrimi', context), amount),
    category: text_(row, 'Kategoria', context) || 'Other',
    scope: libNormalizeScope_(text_(row, 'Scope', context)),
    verified: true,
    note: text_(row, 'Shenimi', context) || undefined,
    status: libNormalizeStatus_(text_(row, 'Statusi', context)) || 'active',
    syncVersion: Number(cellRaw(row, 'SyncVersion', context)) || 1,
    createdAt: libNormalizeDate_(cellRaw(row, 'KrijuarMe', context), cellText(row, 'KrijuarMe', context)) || undefined,
    updatedAt: libNormalizeDate_(cellRaw(row, 'PerditesuarMe', context), cellText(row, 'PerditesuarMe', context)) || undefined,
    source: text_(row, 'Burimi', context) || undefined,
    createdBy: text_(row, 'Actori', context) || undefined,
    updatedBy: text_(row, 'Actori', context) || undefined,
    destinationAccount: text_(row, 'TeLlogaria', context) || undefined,
    destinationAmount: isFinite(destination) && destination !== 0 ? Math.abs(destination) : undefined,
    destinationCurrency: text_(row, 'ValutaDest', context) || undefined,
    appliedRate: cellRaw(row, 'Kursi', context) === '' ? undefined : Number(cellRaw(row, 'Kursi', context)),
    client: text_(row, 'Klienti', context) || undefined,
    project: text_(row, 'Projekti', context) || undefined,
    attachment: attachment,
    legacy: false
  };
}

function getTransactions_(params) {
  var all = getTransactionsData_();
  var query = String(params.search || '').trim().toLowerCase();
  var month = String(params.month || '').trim();
  var account = String(params.account || '').trim();
  var category = String(params.category || '').trim();
  var type = String(params.type || '').trim();
  var scope = String(params.scope || '').trim();
  var startDate = String(params.startDate || '').trim();
  var endDate = String(params.endDate || '').trim();
  var id = String(params.id || '').trim();
  var page = libClampInt_(params.page, 1, 100000, 1);
  var pageSize = libClampInt_(params.pageSize, 1, 200, 50);

  var rows = all.filter(function (t) {
    if (id && t.id !== id) return false;
    if (query) {
      var haystack = [t.description, t.account, t.category, t.note || '', t.client || '', t.project || ''].join(' ').toLowerCase();
      if (haystack.indexOf(query) === -1) return false;
    }
    if (month && libMonthOf_(t.date) !== month) return false;
    if (startDate && t.date < startDate) return false;
    if (endDate && t.date > endDate) return false;
    if (account && t.account !== account) return false;
    if (category && t.category !== category) return false;
    if (type && t.type !== type) return false;
    if (scope && t.scope !== scope) return false;
    return true;
  });

  return {
    items: rows.slice((page - 1) * pageSize, page * pageSize),
    total: rows.length,
    page: page,
    pageSize: pageSize,
    facets: {
      accounts: libUniqSorted_(all.map(function (t) { return t.account; })),
      categories: libUniqSorted_(all.map(function (t) { return t.category; })),
      types: libUniqSorted_(all.map(function (t) { return t.type; })),
      months: libUniqSorted_(all.map(function (t) { return libMonthOf_(t.date); })).reverse()
    }
  };
}

/* ─────────────────────────── pending payments ─────────────────────────── */

function createPendingPayment_(body, actor, source, requestId, idempotencyKey) {
  if (!String(body.client || '').trim()) throw apiError_('validation_failed', 'A client is required.');
  if (!(libClampCents_(body.amountCents) > 0)) throw apiError_('validation_failed', 'Amount must be greater than zero.');
  if (!libIsIsoDate_(String(body.addedAt))) throw apiError_('validation_failed', 'A valid date is required.');
  var context = appSheet_('PENDING');
  var id = libNewId_('pending', Utilities.getUuid());
  var now = nowMs_();
  writeRow_(context, {
    ID: id,
    Klienti: body.client,
    Shuma: libFromCents_(libClampCents_(body.amountCents)),
    Valuta: body.currency || 'EUR',
    Statusi: 'open',
    ShtuarMe: body.addedAt,
    Shenimi: body.note || '',
    DitëPritje: 0,
    Prioriteti: body.priority || 'normal',
    Afati: body.dueDate || '',
    Llogaria: body.account || '',
    ClientId: body.clientId || '',
    Projekti: body.project || '',
    TransactionId: '',
    SyncVersion: 1,
    KrijuarMe: new Date(now),
    PerditesuarMe: new Date(now),
    Burimi: source,
    Actori: actor
  });
  audit_({ entityType: 'pending', entityId: id, action: 'create', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, newSyncVersion: 1 });
  cacheBump_();
  return { id: id, entity: readAppPending_(id) };
}

function findAppPending_(id) {
  var context = appSheet_('PENDING');
  var row = findRowById_(context, id);
  if (!row) return null;
  var record = readRows_(context).filter(function (r) { return text_(r, 'ID', context) === id; })[0];
  return { context: context, rowNumber: row, record: record };
}

function readAppPendingById_(id) {
  var found = findAppPending_(id);
  if (!found) throw apiError_('not_found', 'Pending payment not found.');
  return readAppPending_(id);
}

function readAppPending_(id) {
  var context = appSheet_('PENDING');
  var record = readRows_(context).filter(function (r) { return text_(r, 'ID', context) === id; })[0];
  if (!record) throw apiError_('not_found', 'Pending payment not found.');
  var addedAt = libNormalizeDate_(cellRaw(record, 'ShtuarMe', context), cellText(record, 'ShtuarMe', context));
  return {
    id: text_(record, 'ID', context),
    client: text_(record, 'Klienti', context),
    amountCents: libToCents_(Math.abs(number_(record, 'Shuma', context) || 0)),
    currency: libInferCurrency_(cellText(record, 'Valuta', context), text_(record, 'Valuta', context)),
    status: libNormalizeStatus_(text_(record, 'Statusi', context)) || 'open',
    addedAt: addedAt,
    note: text_(record, 'Shenimi', context) || undefined,
    daysWaiting: Math.max(0, libClampInt_(cellRaw(record, 'DitëPritje', context), 0, 36500, 0)),
    priority: text_(record, 'Prioriteti', context) || 'normal',
    dueDate: libNormalizeDate_(cellRaw(record, 'Afati', context), cellText(record, 'Afati', context)) || undefined,
    account: text_(record, 'Llogaria', context) || undefined,
    clientId: text_(record, 'ClientId', context) || undefined,
    project: text_(record, 'Projekti', context) || undefined,
    linkedTransactionId: text_(record, 'TransactionId', context) || undefined,
    syncVersion: Number(cellRaw(record, 'SyncVersion', context)) || 1,
    createdAt: libNormalizeDate_(cellRaw(record, 'KrijuarMe', context), cellText(record, 'KrijuarMe', context)) || undefined,
    updatedAt: libNormalizeDate_(cellRaw(record, 'PerditesuarMe', context), cellText(record, 'PerditesuarMe', context)) || undefined,
    source: text_(record, 'Burimi', context) || undefined,
    createdBy: text_(record, 'Actori', context) || undefined,
    updatedBy: text_(record, 'Actori', context) || undefined,
    legacy: false
  };
}

function updatePendingPayment_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var found = findAppPending_(id);
  if (!found) throw apiError_('not_found', 'Only app-created pending payments can be edited.');
  var context = found.context;
  var current = readAppPending_(id);
  assertVersion_(body.expectedSyncVersion, current.syncVersion, current);
  if (current.status !== 'open') throw apiError_('validation_failed', 'Only an open pending payment can be edited.');
  var patch = {
    Klienti: body.client || current.client,
    Shenimi: body.note === undefined ? current.note || '' : body.note,
    Prioriteti: body.priority || current.priority,
    Afati: body.dueDate === undefined ? current.dueDate || '' : body.dueDate,
    Llogaria: body.account === undefined ? current.account || '' : body.account,
    Projekti: body.project === undefined ? current.project || '' : body.project,
    SyncVersion: current.syncVersion + 1,
    PerditesuarMe: new Date(nowMs_()),
    Actori: actor
  };
  if (body.amountCents !== undefined) patch.Shuma = libFromCents_(libClampCents_(body.amountCents));
  updateRow_(context, found.rowNumber, patch);
  audit_({ entityType: 'pending', entityId: id, action: 'update', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, previousSyncVersion: current.syncVersion, newSyncVersion: current.syncVersion + 1 });
  cacheBump_();
  return { id: id, entity: readAppPending_(id) };
}

function markPendingPaid_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var found = findAppPending_(id);
  if (!found) throw apiError_('not_found', 'Only app-created pending payments can be settled.');
  var context = found.context;
  var current = readAppPending_(id);
  assertVersion_(body.expectedSyncVersion, current.syncVersion, current);
  if (current.status === 'paid') {
    // Replay: never a second linked transaction.
    return { id: id, entity: { entity: current, transaction: current.linkedTransactionId ? readTransactionById_(current.linkedTransactionId) : null } };
  }
  if (current.status !== 'open') throw apiError_('validation_failed', 'Only an open pending payment can be settled.');
  var paidOn = body.paidOn ? String(body.paidOn) : todayIso_();
  if (!libIsIsoDate_(paidOn)) throw apiError_('validation_failed', 'A valid payment date is required.');
  var amountCents = body.amountCents === undefined ? current.amountCents : libClampCents_(body.amountCents);
  if (!(amountCents > 0)) throw apiError_('validation_failed', 'Amount must be greater than zero.');

  var transaction = null;
  if (body.createTransaction !== false) {
    var txId = libNewId_('tx', Utilities.getUuid());
    var txContext = appSheet_('TX');
    writeRow_(txContext, {
      ID: txId,
      Data: paidOn,
      Llogaria: body.account || current.account || 'Cash',
      Pershkrimi: current.client + ' · payment received',
      Shuma: libFromCents_(amountCents),
      Valuta: current.currency,
      Tipi: 'income',
      Kategoria: 'Freelance / Client',
      Scope: 'business',
      Shenimi: body.note || '',
      Klienti: current.client,
      Projekti: current.project || '',
      Statusi: 'active',
      SyncVersion: 1,
      KrijuarMe: new Date(nowMs_()),
      PerditesuarMe: new Date(nowMs_()),
      Burimi: source,
      Actori: actor
    });
    transaction = readTransactionById_(txId);
    audit_({ entityType: 'transaction', entityId: txId, action: 'create', actor: actor, source: source, requestId: requestId, newSyncVersion: 1, summary: 'linked to pending ' + id });
  }

  updateRow_(context, found.rowNumber, {
    Statusi: 'paid',
    TransactionId: transaction ? transaction.id : (current.linkedTransactionId || ''),
    SyncVersion: current.syncVersion + 1,
    PerditesuarMe: new Date(nowMs_()),
    Actori: actor
  });
  audit_({ entityType: 'pending', entityId: id, action: 'mark_paid', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, previousSyncVersion: current.syncVersion, newSyncVersion: current.syncVersion + 1, summary: transaction ? 'linked income transaction created' : 'no transaction created' });
  cacheBump_();
  return { id: id, entity: { entity: readAppPending_(id), transaction: transaction } };
}

function cancelPendingPayment_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var found = findAppPending_(id);
  if (!found) throw apiError_('not_found', 'Only app-created pending payments can be cancelled.');
  var context = found.context;
  var current = readAppPending_(id);
  assertVersion_(body.expectedSyncVersion, current.syncVersion, current);
  if (current.status === 'cancelled') return { id: id, entity: current };
  if (current.status === 'paid') throw apiError_('validation_failed', 'A settled payment cannot be cancelled. Void the linked transaction instead.');
  updateRow_(context, found.rowNumber, {
    Statusi: 'cancelled',
    Shenimi: body.reason ? (current.note ? current.note + ' · cancelled: ' + body.reason : 'cancelled: ' + body.reason) : current.note || '',
    SyncVersion: current.syncVersion + 1,
    PerditesuarMe: new Date(nowMs_()),
    Actori: actor
  });
  audit_({ entityType: 'pending', entityId: id, action: 'cancel', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, previousSyncVersion: current.syncVersion, newSyncVersion: current.syncVersion + 1 });
  cacheBump_();
  return { id: id, entity: readAppPending_(id) };
}

function getPendingData_() {
  return getLegacyPendingData_().concat(getAppPendingData_());
}

function getAppPendingData_() {
  var context;
  try {
    context = appSheet_('PENDING');
  } catch (err) {
    return [];
  }
  var out = [];
  var rows = readRows_(context);
  for (var i = 0; i < rows.length; i++) {
    try {
      out.push(readAppPending_(text_(rows[i], 'ID', context)));
    } catch (err) {
      // Skip an unreadable row rather than failing the whole list.
    }
  }
  return out;
}

/** Legacy `Në pritje`: read-only, no id/version columns. */
function getLegacyPendingData_() {
  var sheet = getSheet_(LEGACY_PENDING_SHEET);
  var lastRow = Math.max(3, findLastNonEmptyRow_(sheet, 1, 4));
  var raw = sheet.getRange(4, 1, Math.max(0, lastRow - 3), 8).getValues();
  var display = sheet.getRange(4, 1, Math.max(0, lastRow - 3), 8).getDisplayValues();
  var rows = [];
  for (var i = 0; i < raw.length; i++) {
    var d = display[i];
    var client = String(d[0] || '').trim();
    if (!client) continue;
    var amount = libParseAmount_(raw[i][1], d[1]);
    var addedAt = libNormalizeDate_(raw[i][4], d[4]);
    if (!isFinite(amount) || !addedAt) continue;
    rows.push({
      id: libLegacyId_(LEGACY_PENDING_SHEET, i + 4, [client, d[1], addedAt]),
      client: client,
      amountCents: libToCents_(Math.abs(amount)),
      currency: libInferCurrency_(d[2]),
      status: String(d[3] || '').trim(),
      addedAt: addedAt,
      note: String(d[5] || '').trim() || undefined,
      daysWaiting: Math.max(0, libClampInt_(String(d[6] || '0').replace(/[^0-9-]/g, ''), 0, 36500, 0)),
      priority: String(d[7] || '').trim(),
      legacy: true
    });
  }
  return rows;
}

/* ─────────────────────────── debts ─────────────────────────── */

function createDebt_(body, actor, source, requestId, idempotencyKey) {
  if (!String(body.creditor || '').trim()) throw apiError_('validation_failed', 'A creditor is required.');
  if (!(libClampCents_(body.originalAmountCents) > 0)) throw apiError_('validation_failed', 'Amount must be greater than zero.');
  var context = appSheet_('DEBT');
  var id = libNewId_('debt', Utilities.getUuid());
  var now = nowMs_();
  writeRow_(context, {
    ID: id,
    Kredituesi: body.creditor,
    Lloji: body.type || 'personal',
    ShumaFillestare: libFromCents_(libClampCents_(body.originalAmountCents)),
    Mbetja: libFromCents_(libClampCents_(body.originalAmountCents)),
    Interesi: Number(body.interestRate) || 0,
    MinMuaj: libFromCents_(libClampCents_(body.minimumPaymentCents || 0)),
    Afati: body.dueDate || '',
    Statusi: 'active',
    PaguarPercent: 0,
    Prioriteti: body.priority || 'normal',
    Shenimi: body.note || '',
    SyncVersion: 1,
    KrijuarMe: new Date(now),
    PerditesuarMe: new Date(now),
    Burimi: source,
    Actori: actor
  });
  audit_({ entityType: 'debt', entityId: id, action: 'create', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, newSyncVersion: 1 });
  cacheBump_();
  return { id: id, entity: readAppDebt_(id) };
}

function findAppDebt_(id) {
  var context = appSheet_('DEBT');
  var row = findRowById_(context, id);
  if (!row) return null;
  return { context: context, rowNumber: row };
}

function readAppDebt_(id) {
  var context = appSheet_('DEBT');
  var record = readRows_(context).filter(function (r) { return text_(r, 'ID', context) === id; })[0];
  if (!record) throw apiError_('not_found', 'Debt not found.');
  return mapAppDebt_(record, context);
}

function mapAppDebt_(record, context) {
  var original = Math.abs(number_(record, 'ShumaFillestare', context) || 0);
  var remaining = Math.abs(number_(record, 'Mbetja', context) || 0);
  return {
    id: text_(record, 'ID', context),
    creditor: text_(record, 'Kredituesi', context),
    type: text_(record, 'Lloji', context) || 'personal',
    originalAmountCents: libToCents_(original),
    remainingAmountCents: libToCents_(remaining),
    interestRate: Number(cellRaw(record, 'Interesi', context)) || 0,
    minimumPaymentCents: libToCents_(Math.abs(number_(record, 'MinMuaj', context) || 0)),
    dueDate: libNormalizeDate_(cellRaw(record, 'Afati', context), cellText(record, 'Afati', context)) || undefined,
    status: libNormalizeStatus_(text_(record, 'Statusi', context)) || 'active',
    percentagePaid: original > 0 ? Math.max(0, Math.min(100, ((original - remaining) / original) * 100)) : 0,
    priority: text_(record, 'Prioriteti', context) || 'normal',
    note: text_(record, 'Shenimi', context) || undefined,
    syncVersion: Number(cellRaw(record, 'SyncVersion', context)) || 1,
    createdAt: libNormalizeDate_(cellRaw(record, 'KrijuarMe', context), cellText(record, 'KrijuarMe', context)) || undefined,
    updatedAt: libNormalizeDate_(cellRaw(record, 'PerditesuarMe', context), cellText(record, 'PerditesuarMe', context)) || undefined,
    source: text_(record, 'Burimi', context) || undefined,
    createdBy: text_(record, 'Actori', context) || undefined,
    updatedBy: text_(record, 'Actori', context) || undefined,
    payments: readDebtPayments_(text_(record, 'ID', context)),
    legacy: false
  };
}

function readDebtPayments_(debtId) {
  var context;
  try {
    context = appSheet_('DEBT_PAYMENT');
  } catch (err) {
    return [];
  }
  var out = [];
  var rows = readRows_(context);
  for (var i = 0; i < rows.length; i++) {
    if (text_(rows[i], 'DebtId', context) !== debtId) continue;
    out.push({
      id: text_(rows[i], 'ID', context),
      amountCents: libToCents_(Math.abs(number_(rows[i], 'Shuma', context) || 0)),
      paidOn: libNormalizeDate_(cellRaw(rows[i], 'PaguarMe', context), cellText(rows[i], 'PaguarMe', context)),
      note: text_(rows[i], 'Shenimi', context) || undefined,
      linkedTransactionId: text_(rows[i], 'TransactionId', context) || undefined
    });
  }
  return out.sort(function (a, b) { return a.paidOn.localeCompare(b.paidOn); });
}

function updateDebt_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var found = findAppDebt_(id);
  if (!found) throw apiError_('not_found', 'Only app-created debts can be edited.');
  var context = found.context;
  var current = readAppDebt_(id);
  assertVersion_(body.expectedSyncVersion, current.syncVersion, current);
  if (current.status !== 'active') throw apiError_('validation_failed', 'Only an active debt can be edited.');
  var patch = {
    Kredituesi: body.creditor || current.creditor,
    Lloji: body.type || current.type,
    Interesi: body.interestRate === undefined ? current.interestRate : Number(body.interestRate),
    Afati: body.dueDate === undefined ? current.dueDate || '' : body.dueDate,
    Prioriteti: body.priority || current.priority,
    Shenimi: body.note === undefined ? current.note || '' : body.note,
    SyncVersion: current.syncVersion + 1,
    PerditesuarMe: new Date(nowMs_()),
    Actori: actor
  };
  if (body.minimumPaymentCents !== undefined) patch.MinMuaj = libFromCents_(libClampCents_(body.minimumPaymentCents));
  updateRow_(context, found.rowNumber, patch);
  audit_({ entityType: 'debt', entityId: id, action: 'update', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, previousSyncVersion: current.syncVersion, newSyncVersion: current.syncVersion + 1 });
  cacheBump_();
  return { id: id, entity: readAppDebt_(id) };
}

function recordDebtPayment_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var found = findAppDebt_(id);
  if (!found) throw apiError_('not_found', 'Only app-created debts can receive payments.');
  var amountCents = libClampCents_(body.amountCents);
  if (!(amountCents > 0)) throw apiError_('validation_failed', 'Amount must be greater than zero.');
  var context = found.context;
  var current = readAppDebt_(id);
  assertVersion_(body.expectedSyncVersion, current.syncVersion, current);
  if (current.status !== 'active') throw apiError_('validation_failed', 'Only an active debt can receive a payment.');
  if (amountCents > current.remainingAmountCents) throw apiError_('validation_failed', 'The payment exceeds the remaining debt.');
  var paidOn = body.paidOn ? String(body.paidOn) : todayIso_();
  if (!libIsIsoDate_(paidOn)) throw apiError_('validation_failed', 'A valid payment date is required.');

  var transaction = null;
  if (body.createTransaction === true) {
    var txId = libNewId_('tx', Utilities.getUuid());
    writeRow_(appSheet_('TX'), {
      ID: txId,
      Data: paidOn,
      Llogaria: body.account || 'Cash',
      Pershkrimi: current.creditor + ' · debt payment',
      Shuma: libFromCents_(amountCents),
      Valuta: 'EUR',
      Tipi: 'expense',
      Kategoria: body.category || 'Other',
      Scope: 'personal',
      Shenimi: body.note || '',
      Statusi: 'active',
      SyncVersion: 1,
      KrijuarMe: new Date(nowMs_()),
      PerditesuarMe: new Date(nowMs_()),
      Burimi: source,
      Actori: actor
    });
    transaction = readTransactionById_(txId);
  }

  writeRow_(appSheet_('DEBT_PAYMENT'), {
    ID: libNewId_('debtpay', Utilities.getUuid()),
    DebtId: id,
    Shuma: libFromCents_(amountCents),
    PaguarMe: paidOn,
    Shenimi: body.note || '',
    TransactionId: transaction ? transaction.id : '',
    KrijuarMe: new Date(nowMs_()),
    Actori: actor
  });

  var remaining = current.remainingAmountCents - amountCents;
  updateRow_(context, found.rowNumber, {
    Mbetja: libFromCents_(remaining),
    Statusi: remaining <= 0 ? 'closed' : 'active',
    PaguarPercent: current.originalAmountCents > 0 ? Math.max(0, Math.min(100, ((current.originalAmountCents - remaining) / current.originalAmountCents) * 100)) : 0,
    SyncVersion: current.syncVersion + 1,
    PerditesuarMe: new Date(nowMs_()),
    Actori: actor
  });
  audit_({ entityType: 'debt', entityId: id, action: 'payment', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, previousSyncVersion: current.syncVersion, newSyncVersion: current.syncVersion + 1, summary: transaction ? 'linked expense transaction created' : 'payment recorded' });
  cacheBump_();
  return { id: id, entity: { entity: readAppDebt_(id), transaction: transaction } };
}

function closeDebt_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var found = findAppDebt_(id);
  if (!found) throw apiError_('not_found', 'Only app-created debts can be closed.');
  var context = found.context;
  var current = readAppDebt_(id);
  assertVersion_(body.expectedSyncVersion, current.syncVersion, current);
  if (current.remainingAmountCents > 0) throw apiError_('validation_failed', 'Record the final payment before closing this debt.');
  if (current.status === 'closed') return { id: id, entity: current };
  updateRow_(context, found.rowNumber, { Statusi: 'closed', SyncVersion: current.syncVersion + 1, PerditesuarMe: new Date(nowMs_()), Actori: actor });
  audit_({ entityType: 'debt', entityId: id, action: 'close', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, previousSyncVersion: current.syncVersion, newSyncVersion: current.syncVersion + 1 });
  cacheBump_();
  return { id: id, entity: readAppDebt_(id) };
}

function getDebtsData_() {
  return getLegacyDebtsData_().concat(getAppDebtsData_());
}

function getAppDebtsData_() {
  var context;
  try {
    context = appSheet_('DEBT');
  } catch (err) {
    return [];
  }
  var out = [];
  var rows = readRows_(context);
  for (var i = 0; i < rows.length; i++) out.push(mapAppDebt_(rows[i], context));
  return out;
}

/** Legacy `Borxhet`: read-only. */
function getLegacyDebtsData_() {
  var sheet = getSheet_(LEGACY_DEBT_SHEET);
  var lastRow = Math.max(5, findLastNonEmptyRow_(sheet, 1, 6));
  var raw = sheet.getRange(6, 1, Math.max(0, lastRow - 5), 10).getValues();
  var display = sheet.getRange(6, 1, Math.max(0, lastRow - 5), 10).getDisplayValues();
  var rows = [];
  for (var i = 0; i < raw.length; i++) {
    var d = display[i];
    var creditor = String(d[0] || '').trim();
    if (!creditor) continue;
    var original = libParseAmount_(raw[i][2], d[2]);
    var remaining = libParseAmount_(raw[i][3], d[3]);
    if (!isFinite(original) || !isFinite(remaining)) continue;
    rows.push({
      id: libLegacyId_(LEGACY_DEBT_SHEET, i + 6, [creditor, d[1], d[2], d[3]]),
      creditor: creditor,
      type: String(d[1] || '').trim(),
      originalAmountCents: libToCents_(Math.abs(original)),
      remainingAmountCents: libToCents_(Math.abs(remaining)),
      interestRate: libParsePercent_(raw[i][4], d[4]),
      minimumPaymentCents: libToCents_(Math.abs(libParseAmount_(raw[i][5], d[5]) || 0)),
      dueDate: libNormalizeDate_(raw[i][6], d[6]) || undefined,
      status: String(d[7] || '').trim(),
      percentagePaid: Math.max(0, Math.min(100, libParsePercent_(raw[i][8], d[8]))),
      priority: String(d[9] || '').trim(),
      legacy: true
    });
  }
  return rows;
}

/* ─────────────────────────── budget / car goal (verified value cells only) ─────────────────────────── */

/**
 * `Buxheti` holds a small, verified grid. Only the category LIMIT column and the
 * protected-reserve cell are writable; the spent column and totals are
 * formula-driven and are never touched. Category rows are located by their
 * label, so a re-ordered sheet cannot redirect a write to the wrong row.
 */
/**
 * Budget categories are found by their LABEL in column E, never by a row
 * offset. Column F holds the editable limit; column G is formula-driven and is
 * read-only. A re-ordered sheet therefore can never redirect a write.
 */
var BUDGET_CATEGORY_SCAN = { firstRow: 2, lastRow: 40, labelColumn: 5, limitColumn: 6, spentColumn: 7 };

function readBudgetCategoryRows_(sheet) {
  var span = BUDGET_CATEGORY_SCAN.lastRow - BUDGET_CATEGORY_SCAN.firstRow + 1;
  var display = sheet.getRange(BUDGET_CATEGORY_SCAN.firstRow, 1, span, 8).getDisplayValues();
  var raw = sheet.getRange(BUDGET_CATEGORY_SCAN.firstRow, 1, span, 8).getValues();
  var out = [];
  for (var i = 0; i < display.length; i++) {
    var name = String(display[i][BUDGET_CATEGORY_SCAN.labelColumn - 1] || '').trim();
    if (!name) continue;
    out.push({
      name: name,
      rowNumber: BUDGET_CATEGORY_SCAN.firstRow + i,
      limit: libParseAmount_(raw[i][BUDGET_CATEGORY_SCAN.limitColumn - 1], display[i][BUDGET_CATEGORY_SCAN.limitColumn - 1]),
      spent: libParseAmount_(raw[i][BUDGET_CATEGORY_SCAN.spentColumn - 1], display[i][BUDGET_CATEGORY_SCAN.spentColumn - 1])
    });
  }
  return out;
}

function getBudget_() {
  var sheet = getSheet_(BUDGET_SHEET);
  var raw = sheet.getRange(1, 1, 30, 8).getValues();
  var display = sheet.getRange(1, 1, 30, 8).getDisplayValues();
  var categories = [];
  var scanned = readBudgetCategoryRows_(sheet);
  for (var i = 0; i < scanned.length; i++) {
    if (!isFinite(scanned[i].limit) || !isFinite(scanned[i].spent)) continue;
    categories.push({ name: scanned[i].name, limitCents: libToCents_(Math.abs(scanned[i].limit)), spentCents: libToCents_(Math.abs(scanned[i].spent)) });
  }
  var reserve = libParseAmount_(raw[17][1], display[17][1]);
  return {
    month: libMonthOf_(todayIso_()),
    protectedReserveCents: libToCents_(Math.abs(reserve || 0)),
    categories: categories,
    syncVersion: Number(PropertiesService.getScriptProperties().getProperty('BUDGET_SYNC_VERSION') || 1),
    updatedAt: PropertiesService.getScriptProperties().getProperty('BUDGET_UPDATED_AT') || undefined,
    updatedBy: PropertiesService.getScriptProperties().getProperty('BUDGET_UPDATED_BY') || undefined
  };
}

function updateBudget_(body, actor, source, requestId, idempotencyKey) {
  var sheet = getSheet_(BUDGET_SHEET);
  var current = getBudget_();
  assertVersion_(body.expectedSyncVersion, current.syncVersion || 1, current);
  var scanned = readBudgetCategoryRows_(sheet);
  var limits = body.categoryLimits && typeof body.categoryLimits === 'object' ? body.categoryLimits : null;
  if (limits) {
    var names = Object.keys(limits);
    for (var i = 0; i < names.length; i++) {
      var target = findBudgetCategoryRow_(scanned, names[i]);
      if (!target) {
        throw apiError_('sheet_mismatch', 'Budget category not found in Buxheti: ' + names[i]);
      }
      // Column F is the editable limit; column G stays formula-driven.
      sheet.getRange(target, BUDGET_CATEGORY_SCAN.limitColumn).setValue(libFromCents_(libClampCents_(limits[names[i]])));
    }
  }
  if (body.protectedReserveCents !== undefined) {
    sheet.getRange(18, 2).setValue(libFromCents_(libClampCents_(body.protectedReserveCents)));
  }
  var props = PropertiesService.getScriptProperties();
  props.setProperty('BUDGET_SYNC_VERSION', String(Number(props.getProperty('BUDGET_SYNC_VERSION') || 1) + 1));
  props.setProperty('BUDGET_UPDATED_AT', new Date(nowMs_()).toISOString());
  props.setProperty('BUDGET_UPDATED_BY', actor);
  audit_({ entityType: 'budget', entityId: libMonthOf_(todayIso_()), action: 'update', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, summary: limits ? Object.keys(limits).length + ' limits' : 'reserve' });
  cacheBump_();
  return { entity: getBudget_() };
}

/** Label match, not row index: the row is found by its exact name in column E. */
function findBudgetCategoryRow_(scanned, name) {
  var wanted = libFoldDiacritics_(name).trim().toLowerCase();
  for (var i = 0; i < scanned.length; i++) {
    if (libFoldDiacritics_(scanned[i].name).trim().toLowerCase() === wanted) return scanned[i].rowNumber;
  }
  return 0;
}

function getCarGoal_() {
  var sheet = getSheet_(BUDGET_SHEET);
  var raw = sheet.getRange(17, 1, 6, 3).getValues();
  var display = sheet.getRange(17, 1, 6, 3).getDisplayValues();
  return {
    targetCents: libToCents_(Math.abs(libParseAmount_(raw[0][1], display[0][1]) || 0)),
    currentCents: libToCents_(Math.abs(libParseAmount_(raw[2][1], display[2][1]) || 0)),
    minimumMonthlyCents: libToCents_(Math.abs(libParseAmount_(raw[4][1], display[4][1]) || 0)),
    projectedDate: libNormalizeDate_(raw[5][1], display[5][1]) || undefined,
    syncVersion: Number(PropertiesService.getScriptProperties().getProperty('CAR_GOAL_SYNC_VERSION') || 1)
  };
}

/** Row 17 col B = target, row 21 col B = minimum monthly. Verified cells only. */
function updateCarGoal_(body, actor, source, requestId, idempotencyKey) {
  var sheet = getSheet_(BUDGET_SHEET);
  var current = getCarGoal_();
  assertVersion_(body.expectedSyncVersion, current.syncVersion || 1, current);
  if (body.targetCents !== undefined) sheet.getRange(17, 2).setValue(libFromCents_(libClampCents_(body.targetCents)));
  if (body.minimumMonthlyCents !== undefined) sheet.getRange(21, 2).setValue(libFromCents_(libClampCents_(body.minimumMonthlyCents)));
  PropertiesService.getScriptProperties().setProperty('CAR_GOAL_SYNC_VERSION', String((Number(current.syncVersion) || 1) + 1));
  audit_({ entityType: 'carGoal', entityId: 'car-goal', action: 'update', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey });
  cacheBump_();
  return { entity: getCarGoal_() };
}

/* ─────────────────────────── clients ─────────────────────────── */

function createClient_(body, actor, source, requestId, idempotencyKey) {
  if (!String(body.name || '').trim()) throw apiError_('validation_failed', 'A client name is required.');
  var context = appSheet_('CLIENT');
  var id = libNewId_('client', Utilities.getUuid());
  var now = nowMs_();
  writeRow_(context, {
    ID: id,
    Emri: body.name,
    Kompania: body.company || '',
    Email: body.email || '',
    Telefoni: body.phone || '',
    Shteti: body.country || '',
    Adresa: body.address || '',
    Shënime: body.notes || '',
    Valuta: body.defaultCurrency || 'EUR',
    SyncVersion: 1,
    KrijuarMe: new Date(now),
    PerditesuarMe: new Date(now)
  });
  audit_({ entityType: 'client', entityId: id, action: 'create', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, newSyncVersion: 1 });
  cacheBump_();
  return { id: id, entity: readAppClient_(id) };
}

function readAppClient_(id) {
  var context = appSheet_('CLIENT');
  var record = readRows_(context).filter(function (r) { return text_(r, 'ID', context) === id; })[0];
  if (!record) throw apiError_('not_found', 'Client not found.');
  return {
    id: text_(record, 'ID', context),
    name: text_(record, 'Emri', context),
    company: text_(record, 'Kompania', context) || undefined,
    email: text_(record, 'Email', context) || undefined,
    phone: text_(record, 'Telefoni', context) || undefined,
    country: text_(record, 'Shteti', context) || undefined,
    address: text_(record, 'Adresa', context) || undefined,
    notes: text_(record, 'Shënime', context) || undefined,
    defaultCurrency: libInferCurrency_(cellText(record, 'Valuta', context), text_(record, 'Valuta', context)),
    createdAt: libNormalizeDate_(cellRaw(record, 'KrijuarMe', context), cellText(record, 'KrijuarMe', context)) || undefined,
    updatedAt: libNormalizeDate_(cellRaw(record, 'PerditesuarMe', context), cellText(record, 'PerditesuarMe', context)) || undefined,
    syncVersion: Number(cellRaw(record, 'SyncVersion', context)) || 1,
    legacy: false
  };
}

function updateClient_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var context = appSheet_('CLIENT');
  var row = findRowById_(context, id);
  if (!row) throw apiError_('not_found', 'Only app-created clients can be edited.');
  var current = readAppClient_(id);
  assertVersion_(body.expectedSyncVersion, current.syncVersion, current);
  var patch = {
    Emri: body.name || current.name,
    Kompania: body.company === undefined ? current.company || '' : body.company,
    Email: body.email === undefined ? current.email || '' : body.email,
    Telefoni: body.phone === undefined ? current.phone || '' : body.phone,
    Shteti: body.country === undefined ? current.country || '' : body.country,
    Adresa: body.address === undefined ? current.address || '' : body.address,
    Shënime: body.notes === undefined ? current.notes || '' : body.notes,
    Valuta: body.defaultCurrency || current.defaultCurrency,
    SyncVersion: current.syncVersion + 1,
    PerditesuarMe: new Date(nowMs_())
  };
  updateRow_(context, row, patch);
  audit_({ entityType: 'client', entityId: id, action: 'update', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, previousSyncVersion: current.syncVersion, newSyncVersion: current.syncVersion + 1 });
  cacheBump_();
  return { id: id, entity: readAppClient_(id) };
}

function getClientsData_() {
  var context;
  try {
    context = appSheet_('CLIENT');
  } catch (err) {
    return [];
  }
  var out = [];
  var rows = readRows_(context);
  for (var i = 0; i < rows.length; i++) out.push(mapClient_(rows[i], context));
  return out;
}

function mapClient_(record, context) {
  return {
    id: text_(record, 'ID', context),
    name: text_(record, 'Emri', context),
    company: text_(record, 'Kompania', context) || undefined,
    email: text_(record, 'Email', context) || undefined,
    phone: text_(record, 'Telefoni', context) || undefined,
    country: text_(record, 'Shteti', context) || undefined,
    address: text_(record, 'Adresa', context) || undefined,
    notes: text_(record, 'Shënime', context) || undefined,
    defaultCurrency: libInferCurrency_(cellText(record, 'Valuta', context), text_(record, 'Valuta', context)),
    createdAt: libNormalizeDate_(cellRaw(record, 'KrijuarMe', context), cellText(record, 'KrijuarMe', context)) || undefined,
    updatedAt: libNormalizeDate_(cellRaw(record, 'PerditesuarMe', context), cellText(record, 'PerditesuarMe', context)) || undefined,
    syncVersion: Number(cellRaw(record, 'SyncVersion', context)) || 1,
    legacy: false
  };
}

/* ─────────────────────────── invoices ─────────────────────────── */

function getSettings_() {
  var defaults = {
    ownerName: '', ownerEmail: '', businessName: '', businessAddress: '',
    businessEmail: '', businessPhone: '', businessTaxId: '', invoicePrefix: 'INV',
    invoiceNextNumber: 1, defaultCurrency: 'EUR', defaultInvoiceDueDays: 14,
    defaultTaxRateBasisPoints: 0, accountantMonthlyCents: 0, pensionReservePercent: 0,
    taxReservePercent: 0, driveReceiptFolderId: '', locale: 'en'
  };
  var context;
  try {
    context = appSheet_('SETTINGS');
  } catch (err) {
    return defaults;
  }
  var values = {};
  var rows = readRows_(context);
  for (var i = 0; i < rows.length; i++) {
    values[text_(rows[i], 'Key', context)] = text_(rows[i], 'Value', context);
  }
  var merged = {};
  for (var key in defaults) {
    if (!Object.prototype.hasOwnProperty.call(defaults, key)) continue;
    merged[key] = Object.prototype.hasOwnProperty.call(values, key) && values[key] !== '' ? values[key] : defaults[key];
  }
  merged.invoiceNextNumber = libClampInt_(merged.invoiceNextNumber, 1, 1000000000, 1);
  merged.defaultInvoiceDueDays = libClampInt_(merged.defaultInvoiceDueDays, 0, 365, 14);
  merged.defaultTaxRateBasisPoints = libClampInt_(merged.defaultTaxRateBasisPoints, 0, 10000, 0);
  merged.accountantMonthlyCents = libClampCents_(merged.accountantMonthlyCents);
  merged.pensionReservePercent = Number(merged.pensionReservePercent) || 0;
  merged.taxReservePercent = Number(merged.taxReservePercent) || 0;
  merged.defaultCurrency = libInferCurrency_('', merged.defaultCurrency);
  merged.locale = libNormalizeStatus_(merged.locale) === 'sq' ? 'sq' : 'en';
  merged.updatedAt = values.updatedAt || undefined;
  merged.syncVersion = Number(values.syncVersion) || 1;
  return merged;
}

var SETTING_KEYS = ['ownerName', 'ownerEmail', 'businessName', 'businessAddress', 'businessEmail', 'businessPhone', 'businessTaxId', 'invoicePrefix', 'invoiceNextNumber', 'defaultCurrency', 'defaultInvoiceDueDays', 'defaultTaxRateBasisPoints', 'accountantMonthlyCents', 'pensionReservePercent', 'taxReservePercent', 'driveReceiptFolderId', 'locale'];

function updateSettings_(body, actor, source, requestId, idempotencyKey) {
  var patch = libPick_(body, SETTING_KEYS);
  var keys = Object.keys(patch);
  if (!keys.length) throw apiError_('validation_failed', 'No settings were provided.');
  var context = appSheet_('SETTINGS');
  var current = getSettings_();
  assertVersion_(body.expectedSyncVersion, current.syncVersion || 1, current);
  var existing = {};
  var rows = readRows_(context);
  for (var i = 0; i < rows.length; i++) {
    existing[text_(rows[i], 'Key', context)] = { row: i + 2, value: text_(rows[i], 'Value', context), version: Number(cellRaw(rows[i], 'SyncVersion', context)) || 1 };
  }
  var nextVersion = (Number(current.syncVersion) || 1) + 1;
  var now = new Date(nowMs_());
  for (var k = 0; k < keys.length; k++) {
    var key = keys[k];
    var value = patch[key];
    if (existing[key]) {
      updateRow_(context, existing[key].row, { Value: value, PerditesuarMe: now, SyncVersion: nextVersion });
    } else {
      writeRow_(context, { Key: key, Value: value, PerditesuarMe: now, SyncVersion: nextVersion });
    }
  }
  // The counter is stored too, so a duplicate cannot reuse a number.
  if (!existing.syncVersion) {
    writeRow_(context, { Key: 'syncVersion', Value: nextVersion, PerditesuarMe: now, SyncVersion: nextVersion });
  }
  var updatedAt = now.toISOString();
  if (existing.updatedAt) updateRow_(context, existing.updatedAt.row, { Value: updatedAt, PerditesuarMe: now, SyncVersion: nextVersion });
  else writeRow_(context, { Key: 'updatedAt', Value: updatedAt, PerditesuarMe: now, SyncVersion: nextVersion });
  audit_({ entityType: 'settings', entityId: 'settings', action: 'update', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, newSyncVersion: nextVersion, summary: keys.length + ' keys' });
  cacheBump_();
  return { entity: getSettings_() };
}

function createInvoice_(body, actor, source, requestId, idempotencyKey) {
  if (!String(body.clientName || '').trim()) throw apiError_('validation_failed', 'A client name is required.');
  if (!Array.isArray(body.lineItems) || !body.lineItems.length) throw apiError_('validation_failed', 'An invoice needs at least one line item.');
  var settings = getSettings_();
  var issueDate = body.issueDate ? String(body.issueDate) : todayIso_();
  if (!libIsIsoDate_(issueDate)) throw apiError_('validation_failed', 'A valid issue date is required.');
  var dueDate = body.dueDate ? String(body.dueDate) : libAddDays_(issueDate, settings.defaultInvoiceDueDays);
  if (!libIsIsoDate_(dueDate)) throw apiError_('validation_failed', 'A valid due date is required.');

  var items = buildInvoiceItems_(body.lineItems);
  var totals = libInvoiceTotals_(items, body.discountCents);
  var context = appSheet_('INVOICE');
  var id = libNewId_('inv', Utilities.getUuid());
  var now = nowMs_();
  var sequence = settings.invoiceNextNumber;
  var clientId = String(body.clientId || '');
  if (!clientId) {
    // A one-off client still needs a stable id for linkage and analytics.
    var clientContext = appSheet_('CLIENT');
    clientId = libNewId_('client', Utilities.getUuid());
    writeRow_(clientContext, {
      ID: clientId, Emri: body.clientName, Kompania: body.clientCompany || '',
      Email: body.clientEmail || '', Valuta: body.currency || 'EUR',
      SyncVersion: 1, KrijuarMe: new Date(now), PerditesuarMe: new Date(now)
    });
  }
  writeRow_(context, {
    ID: id,
    Numri: libFormatInvoiceNumber_(settings.invoicePrefix, sequence),
    Statusi: body.status === 'sent' ? 'sent' : 'draft',
    ClientId: clientId,
    Klienti: body.clientName,
    Email: body.clientEmail || '',
    Kompania: body.clientCompany || '',
    Adresa: body.clientAddress || '',
    Valuta: body.currency || 'EUR',
    DataLëshimit: issueDate,
    Afati: dueDate,
    Nëntotali: libFromCents_(totals.subtotalCents),
    Tatimi: libFromCents_(totals.taxCents),
    Ulja: libFromCents_(totals.discountCents),
    Totali: libFromCents_(totals.totalCents),
    Paguar: libFromCents_(0),
    Mbetja: libFromCents_(totals.totalCents),
    Shënime: body.notes || '',
    UdhëzimePagese: body.paymentInstructions || settings.businessName || '',
    TransactionId: '',
    SyncVersion: 1,
    KrijuarMe: new Date(now),
    PerditesuarMe: new Date(now),
    Burimi: source,
    Actori: actor
  });
  writeInvoiceItems_(id, items);
  bumpInvoiceCounter_(settings, sequence + 1, now);
  audit_({ entityType: 'invoice', entityId: id, action: 'create', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, newSyncVersion: 1, summary: items.length + ' line items' });
  cacheBump_();
  return { id: id, entity: readAppInvoice_(id) };
}

/**
 * Which status changes an edit is allowed to make.
 *
 * `paid` and `partially_paid` are facts about the recorded payments, so they are
 * only ever reached through recordInvoicePayment_. `cancelled` has its own
 * action. The one legitimate status edit is sending a draft, because that moves
 * no money.
 */
function assertInvoiceStatusEditable_(current, next) {
  var allowed = ['draft', 'sent', 'viewed'];
  if (allowed.indexOf(next) === -1) {
    throw apiError_('validation_failed', 'An invoice status is decided by its payments, not set by hand.');
  }
  // Only ever forwards, and never once money has been recorded.
  if (current.amountPaidCents > 0) {
    throw apiError_('validation_failed', 'An invoice with recorded payments cannot change status by hand.');
  }
  if (current.status !== 'draft') {
    throw apiError_('validation_failed', 'Only a draft invoice can be sent from here.');
  }
  if (next === 'draft') {
    throw apiError_('validation_failed', 'The invoice is already a draft.');
  }
}

function buildInvoiceItems_(rawItems) {
  if (rawItems.length > 100) throw apiError_('validation_failed', 'An invoice can have at most 100 line items.');
  var items = [];
  for (var i = 0; i < rawItems.length; i++) {
    var raw = rawItems[i] || {};
    if (!String(raw.description || '').trim()) throw apiError_('validation_failed', 'Every line item needs a description.');
    var quantityMilli = Math.round(Number(raw.quantityMilli));
    if (!(quantityMilli > 0)) throw apiError_('validation_failed', 'Line item quantity must be greater than zero.');
    var unitPriceCents = libClampCents_(raw.unitPriceCents);
    if (!(unitPriceCents > 0)) throw apiError_('validation_failed', 'Line item price must be greater than zero.');
    var basisPoints = Math.max(0, Math.min(10000, Math.round(Number(raw.taxRateBasisPoints) || 0)));
    items.push({
      id: String(raw.id || libNewId_('li', Utilities.getUuid())),
      description: String(raw.description),
      quantityMilli: quantityMilli,
      unitPriceCents: unitPriceCents,
      taxRateBasisPoints: basisPoints,
      lineTotalCents: libLineTotalCents_(quantityMilli, unitPriceCents)
    });
  }
  return items;
}

function writeInvoiceItems_(invoiceId, items) {
  var context = appSheet_('INVOICE_ITEM');
  for (var i = 0; i < items.length; i++) {
    writeRow_(context, {
      ID: items[i].id,
      InvoiceId: invoiceId,
      Përshkrimi: items[i].description,
      SasiaMilli: items[i].quantityMilli,
      CmimiNjesi: libFromCents_(items[i].unitPriceCents),
      TatimiBasisPoints: items[i].taxRateBasisPoints,
      Totali: libFromCents_(items[i].lineTotalCents)
    });
  }
}

function bumpInvoiceCounter_(settings, nextNumber, now) {
  var context = appSheet_('SETTINGS');
  var existing = {};
  var rows = readRows_(context);
  for (var i = 0; i < rows.length; i++) existing[text_(rows[i], 'Key', context)] = i + 2;
  var version = (Number(settings.syncVersion) || 1) + 1;
  if (existing.invoiceNextNumber) updateRow_(context, existing.invoiceNextNumber, { Value: nextNumber, PerditesuarMe: now, SyncVersion: version });
  else writeRow_(context, { Key: 'invoiceNextNumber', Value: nextNumber, PerditesuarMe: now, SyncVersion: version });
}

function findInvoiceRow_(id) {
  var context = appSheet_('INVOICE');
  var row = findRowById_(context, id);
  return row ? { context: context, rowNumber: row } : null;
}

function readInvoiceItems_(invoiceId) {
  var context;
  try {
    context = appSheet_('INVOICE_ITEM');
  } catch (err) {
    return [];
  }
  var out = [];
  var rows = readRows_(context);
  for (var i = 0; i < rows.length; i++) {
    if (text_(rows[i], 'InvoiceId', context) !== invoiceId) continue;
    var quantity = Math.round(Number(cellRaw(rows[i], 'SasiaMilli', context)) || 0);
    var unitPrice = libToCents_(Math.abs(number_(rows[i], 'CmimiNjesi', context) || 0));
    out.push({
      id: text_(rows[i], 'ID', context),
      description: text_(rows[i], 'Përshkrimi', context),
      quantityMilli: quantity,
      unitPriceCents: unitPrice,
      taxRateBasisPoints: Math.round(Number(cellRaw(rows[i], 'TatimiBasisPoints', context)) || 0),
      lineTotalCents: libLineTotalCents_(quantity, unitPrice)
    });
  }
  return out;
}

function readInvoicePayments_(invoiceId) {
  var context;
  try {
    context = appSheet_('INVOICE_PAYMENT');
  } catch (err) {
    return [];
  }
  var out = [];
  var rows = readRows_(context);
  for (var i = 0; i < rows.length; i++) {
    if (text_(rows[i], 'InvoiceId', context) !== invoiceId) continue;
    out.push({
      id: text_(rows[i], 'ID', context),
      amountCents: libToCents_(Math.abs(number_(rows[i], 'Shuma', context) || 0)),
      paidOn: libNormalizeDate_(cellRaw(rows[i], 'PaguarMe', context), cellText(rows[i], 'PaguarMe', context)),
      method: text_(rows[i], 'Metoda', context) || undefined,
      note: text_(rows[i], 'Shënimi', context) || undefined,
      linkedTransactionId: text_(rows[i], 'TransactionId', context) || undefined
    });
  }
  return out.sort(function (a, b) { return a.paidOn.localeCompare(b.paidOn); });
}

function mapInvoice_(record, context) {
  var total = libToCents_(Math.abs(number_(record, 'Totali', context) || 0));
  var paid = libToCents_(Math.abs(number_(record, 'Paguar', context) || 0));
  return {
    id: text_(record, 'ID', context),
    invoiceNumber: text_(record, 'Numri', context),
    status: libNormalizeStatus_(text_(record, 'Statusi', context)) || 'draft',
    clientId: text_(record, 'ClientId', context),
    clientName: text_(record, 'Klienti', context),
    clientEmail: text_(record, 'Email', context) || undefined,
    clientCompany: text_(record, 'Kompania', context) || undefined,
    clientAddress: text_(record, 'Adresa', context) || undefined,
    currency: libInferCurrency_(cellText(record, 'Valuta', context), text_(record, 'Valuta', context)),
    issueDate: libNormalizeDate_(cellRaw(record, 'DataLëshimit', context), cellText(record, 'DataLëshimit', context)),
    dueDate: libNormalizeDate_(cellRaw(record, 'Afati', context), cellText(record, 'Afati', context)),
    lineItems: readInvoiceItems_(text_(record, 'ID', context)),
    subtotalCents: libToCents_(Math.abs(number_(record, 'Nëntotali', context) || 0)),
    taxCents: libToCents_(Math.abs(number_(record, 'Tatimi', context) || 0)),
    discountCents: libToCents_(Math.abs(number_(record, 'Ulja', context) || 0)),
    totalCents: total,
    amountPaidCents: paid,
    remainingCents: Math.max(0, total - paid),
    notes: text_(record, 'Shënime', context) || undefined,
    paymentInstructions: text_(record, 'UdhëzimePagese', context) || undefined,
    createdAt: libNormalizeDate_(cellRaw(record, 'KrijuarMe', context), cellText(record, 'KrijuarMe', context)) || undefined,
    updatedAt: libNormalizeDate_(cellRaw(record, 'PerditesuarMe', context), cellText(record, 'PerditesuarMe', context)) || undefined,
    paidAt: undefined,
    source: text_(record, 'Burimi', context) || 'web',
    syncVersion: Number(cellRaw(record, 'SyncVersion', context)) || 1,
    createdBy: text_(record, 'Actori', context) || undefined,
    updatedBy: text_(record, 'Actori', context) || undefined,
    linkedTransactionId: text_(record, 'TransactionId', context) || undefined,
    payments: readInvoicePayments_(text_(record, 'ID', context)),
    legacy: false
  };
}

function readAppInvoice_(id) {
  var context = appSheet_('INVOICE');
  var record = readRows_(context).filter(function (r) { return text_(r, 'ID', context) === id; })[0];
  if (!record) throw apiError_('not_found', 'Invoice not found.');
  return mapInvoice_(record, context);
}

function updateInvoice_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var found = findInvoiceRow_(id);
  if (!found) throw apiError_('not_found', 'Only app-created invoices can be edited.');
  var current = readAppInvoice_(id);
  assertVersion_(body.expectedSyncVersion, current.syncVersion, current);
  if (current.status === 'paid' || current.status === 'cancelled') {
    throw apiError_('validation_failed', 'A ' + current.status + ' invoice cannot be edited.');
  }
  // The status is DERIVED from the money, never taken from the request. Only a
  // draft → sent/viewed move is a legitimate edit; `paid` and `partially_paid`
  // are consequences of a recorded payment, and `cancelled` has its own action.
  // Accepting a client status would let an unpaid invoice be declared paid, or a
  // paid one reverted to draft — either of which makes the invoice list disagree
  // with the outstanding totals the dashboard is built from.
  if (body.status !== undefined) assertInvoiceStatusEditable_(current, String(body.status));

  var patch = {
    Email: body.clientEmail === undefined ? current.clientEmail || '' : body.clientEmail,
    Kompania: body.clientCompany === undefined ? current.clientCompany || '' : body.clientCompany,
    Adresa: body.clientAddress === undefined ? current.clientAddress || '' : body.clientAddress,
    DataLëshimit: body.issueDate || current.issueDate,
    Afati: body.dueDate || current.dueDate,
    Shënime: body.notes === undefined ? current.notes || '' : body.notes,
    UdhëzimePagese: body.paymentInstructions === undefined ? current.paymentInstructions || '' : body.paymentInstructions,
    SyncVersion: current.syncVersion + 1,
    PerditesuarMe: new Date(nowMs_()),
    Actori: actor
  };
  if (body.status !== undefined) patch.Statusi = body.status;
  if (body.lineItems) {
    var items = buildInvoiceItems_(body.lineItems);
    var totals = libInvoiceTotals_(items, body.discountCents === undefined ? current.discountCents : body.discountCents);
    if (totals.totalCents < current.amountPaidCents) throw apiError_('validation_failed', 'The new total is below the amount already paid.');
    patch['Nëntotali'] = libFromCents_(totals.subtotalCents);
    patch.Tatimi = libFromCents_(totals.taxCents);
    patch.Ulja = libFromCents_(totals.discountCents);
    patch.Totali = libFromCents_(totals.totalCents);
    patch.Mbetja = libFromCents_(totals.totalCents - current.amountPaidCents);
    updateRow_(found.context, found.rowNumber, patch);
    writeInvoiceItems_(id, items);
  } else {
    if (body.discountCents !== undefined) {
      var totals2 = libInvoiceTotals_(current.lineItems, body.discountCents);
      if (totals2.totalCents < current.amountPaidCents) throw apiError_('validation_failed', 'The new total is below the amount already paid.');
      patch['Nëntotali'] = libFromCents_(totals2.subtotalCents);
      patch.Tatimi = libFromCents_(totals2.taxCents);
      patch.Ulja = libFromCents_(totals2.discountCents);
      patch.Totali = libFromCents_(totals2.totalCents);
      patch.Mbetja = libFromCents_(totals2.totalCents - current.amountPaidCents);
    }
    updateRow_(found.context, found.rowNumber, patch);
  }
  audit_({ entityType: 'invoice', entityId: id, action: 'update', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, previousSyncVersion: current.syncVersion, newSyncVersion: current.syncVersion + 1 });
  cacheBump_();
  return { id: id, entity: readAppInvoice_(id) };
}

function recordInvoicePayment_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var found = findInvoiceRow_(id);
  if (!found) throw apiError_('not_found', 'Only app-created invoices can receive payments.');
  var amountCents = libClampCents_(body.amountCents);
  if (!(amountCents > 0)) throw apiError_('validation_failed', 'Amount must be greater than zero.');
  var current = readAppInvoice_(id);
  assertVersion_(body.expectedSyncVersion, current.syncVersion, current);
  if (current.status === 'cancelled') throw apiError_('validation_failed', 'A cancelled invoice cannot receive payments.');
  if (current.status === 'draft') throw apiError_('validation_failed', 'Send the invoice before recording a payment.');
  var totalAfter = current.amountPaidCents + amountCents;
  if (totalAfter > current.totalCents) throw apiError_('validation_failed', 'The payment exceeds the invoice total.');
  var paidOn = body.paidOn ? String(body.paidOn) : todayIso_();
  if (!libIsIsoDate_(paidOn)) throw apiError_('validation_failed', 'A valid payment date is required.');

  var transaction = null;
  var willSettle = totalAfter >= current.totalCents;
  // Exactly one linked income transaction, and only on final settlement.
  if (body.createTransaction !== false && willSettle && !current.linkedTransactionId) {
    var txId = libNewId_('tx', Utilities.getUuid());
    writeRow_(appSheet_('TX'), {
      ID: txId, Data: paidOn, Llogaria: body.account || 'Cash',
      Pershkrimi: current.invoiceNumber + ' · ' + current.clientName,
      Shuma: libFromCents_(totalAfter), Valuta: current.currency, Tipi: 'income',
      Kategoria: 'Freelance / Client', Scope: 'business', Shenimi: body.note || '',
      Klienti: current.clientName, Statusi: 'active', SyncVersion: 1,
      KrijuarMe: new Date(nowMs_()), PerditesuarMe: new Date(nowMs_()), Burimi: source, Actori: actor
    });
    transaction = readTransactionById_(txId);
  }

  writeRow_(appSheet_('INVOICE_PAYMENT'), {
    ID: libNewId_('invpay', Utilities.getUuid()), InvoiceId: id,
    Shuma: libFromCents_(amountCents), PaguarMe: paidOn, Metoda: body.method || '',
    Shënimi: body.note || '', TransactionId: transaction ? transaction.id : '',
    KrijuarMe: new Date(nowMs_())
  });

  var remaining = current.totalCents - totalAfter;
  var status = libDeriveInvoiceStatus_(current.status, remaining, current.totalCents, current.dueDate, todayIso_());
  updateRow_(found.context, found.rowNumber, {
    Paguar: libFromCents_(totalAfter),
    Mbetja: libFromCents_(remaining),
    Statusi: status,
    TransactionId: transaction ? transaction.id : (current.linkedTransactionId || ''),
    SyncVersion: current.syncVersion + 1,
    PerditesuarMe: new Date(nowMs_()),
    Actori: actor
  });
  if (transaction) {
    audit_({ entityType: 'transaction', entityId: transaction.id, action: 'create', actor: actor, source: source, requestId: requestId, newSyncVersion: 1, summary: 'linked to invoice ' + id });
  }
  audit_({ entityType: 'invoice', entityId: id, action: 'payment', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, previousSyncVersion: current.syncVersion, newSyncVersion: current.syncVersion + 1, summary: transaction ? 'invoice settled, income transaction created' : 'partial payment recorded' });
  cacheBump_();
  return { id: id, entity: { entity: readAppInvoice_(id), transaction: transaction } };
}

function cancelInvoice_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var found = findInvoiceRow_(id);
  if (!found) throw apiError_('not_found', 'Only app-created invoices can be cancelled.');
  var current = readAppInvoice_(id);
  assertVersion_(body.expectedSyncVersion, current.syncVersion, current);
  if (current.status === 'cancelled') return { id: id, entity: current };
  if (current.amountPaidCents > 0) throw apiError_('validation_failed', 'An invoice with recorded payments cannot be cancelled.');
  updateRow_(found.context, found.rowNumber, {
    Statusi: 'cancelled',
    Shënime: body.reason ? (current.notes ? current.notes + ' · cancelled: ' + body.reason : 'cancelled: ' + body.reason) : current.notes || '',
    SyncVersion: current.syncVersion + 1, PerditesuarMe: new Date(nowMs_()), Actori: actor
  });
  audit_({ entityType: 'invoice', entityId: id, action: 'cancel', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, previousSyncVersion: current.syncVersion, newSyncVersion: current.syncVersion + 1 });
  cacheBump_();
  return { id: id, entity: readAppInvoice_(id) };
}

function duplicateInvoice_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var original = readAppInvoice_(id);
  var settings = getSettings_();
  var issueDate = body.issueDate ? String(body.issueDate) : todayIso_();
  if (!libIsIsoDate_(issueDate)) throw apiError_('validation_failed', 'A valid issue date is required.');
  var dueDate = body.dueDate ? String(body.dueDate) : libAddDays_(issueDate, settings.defaultInvoiceDueDays);
  var sequence = settings.invoiceNextNumber;
  var newId = libNewId_('inv', Utilities.getUuid());
  var now = nowMs_();
  writeRow_(appSheet_('INVOICE'), {
    ID: newId,
    Numri: libFormatInvoiceNumber_(settings.invoicePrefix, sequence),
    Statusi: 'draft',
    ClientId: body.clientId || original.clientId,
    Klienti: body.clientName || original.clientName,
    Email: original.clientEmail || '',
    Kompania: original.clientCompany || '',
    Adresa: original.clientAddress || '',
    Valuta: original.currency,
    DataLëshimit: issueDate,
    Afati: dueDate,
    Nëntotali: libFromCents_(original.subtotalCents),
    Tatimi: libFromCents_(original.taxCents),
    Ulja: libFromCents_(original.discountCents),
    Totali: libFromCents_(original.totalCents),
    Paguar: libFromCents_(0),
    Mbetja: libFromCents_(original.totalCents),
    Shënime: original.notes || '',
    UdhëzimePagese: original.paymentInstructions || '',
    TransactionId: '',
    SyncVersion: 1,
    KrijuarMe: new Date(now),
    PerditesuarMe: new Date(now),
    Burimi: source,
    Actori: actor
  });
  var items = [];
  for (var i = 0; i < original.lineItems.length; i++) {
    var item = original.lineItems[i];
    items.push({
      id: libNewId_('li', Utilities.getUuid()),
      description: item.description,
      quantityMilli: item.quantityMilli,
      unitPriceCents: item.unitPriceCents,
      taxRateBasisPoints: item.taxRateBasisPoints,
      lineTotalCents: item.lineTotalCents
    });
  }
  writeInvoiceItems_(newId, items);
  bumpInvoiceCounter_(settings, sequence + 1, now);
  audit_({ entityType: 'invoice', entityId: newId, action: 'duplicate', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, newSyncVersion: 1, summary: 'duplicated from ' + id });
  cacheBump_();
  return { id: newId, entity: readAppInvoice_(newId) };
}

function getInvoices_(params) {
  var context;
  try {
    context = appSheet_('INVOICE');
  } catch (err) {
    return { items: [], total: 0, page: 1, pageSize: 50, totals: { billedCents: 0, paidCents: 0, outstandingCents: 0 } };
  }
  var all = [];
  var rows = readRows_(context);
  for (var i = 0; i < rows.length; i++) all.push(mapInvoice_(rows[i], context));
  all.sort(function (a, b) { return String(b.issueDate).localeCompare(String(a.issueDate)) || String(b.invoiceNumber).localeCompare(String(a.invoiceNumber)); });

  var status = String(params.status || '').trim();
  var clientId = String(params.clientId || '').trim();
  var search = String(params.search || '').trim().toLowerCase();
  var id = String(params.id || '').trim();
  var page = libClampInt_(params.page, 1, 100000, 1);
  var pageSize = libClampInt_(params.pageSize, 1, 200, 50);

  var filtered = all.filter(function (inv) {
    if (id && inv.id !== id) return false;
    if (status && inv.status !== status) return false;
    if (clientId && inv.clientId !== clientId) return false;
    if (search) {
      var haystack = [inv.invoiceNumber, inv.clientName, inv.clientCompany || '', inv.clientEmail || ''].join(' ').toLowerCase();
      if (haystack.indexOf(search) === -1) return false;
    }
    return true;
  });
  var slice = filtered.slice((page - 1) * pageSize, page * pageSize);
  return {
    items: slice,
    total: filtered.length,
    page: page,
    pageSize: pageSize,
    totals: {
      billedCents: libSumCents_(slice.map(function (i) { return i.totalCents; })),
      paidCents: libSumCents_(slice.map(function (i) { return i.amountPaidCents; })),
      outstandingCents: libSumCents_(slice.map(function (i) { return i.remainingCents; }))
    }
  };
}

/* ─────────────────────────── recurring ─────────────────────────── */

var FREQUENCIES = ['weekly', 'monthly', 'quarterly', 'yearly'];

function createRecurringRule_(body, actor, source, requestId, idempotencyKey) {
  if (!String(body.name || '').trim()) throw apiError_('validation_failed', 'A name is required.');
  if (!String(body.account || '').trim()) throw apiError_('validation_failed', 'An account is required.');
  if (!(libClampCents_(body.amountCents) > 0)) throw apiError_('validation_failed', 'Amount must be greater than zero.');
  if (FREQUENCIES.indexOf(String(body.frequency)) === -1) throw apiError_('validation_failed', 'Unsupported frequency.');
  if (!libIsIsoDate_(String(body.nextDueDate))) throw apiError_('validation_failed', 'A valid next due date is required.');
  var context = appSheet_('RECURRING');
  var id = libNewId_('rec', Utilities.getUuid());
  var now = nowMs_();
  writeRow_(context, {
    ID: id, Emri: body.name, Shuma: libFromCents_(libClampCents_(body.amountCents)),
    Valuta: body.currency || 'EUR', Frekuenca: body.frequency, Kategoria: body.category || 'Other',
    Llogaria: body.account, Scope: body.scope || 'personal', NextDue: body.nextDueDate,
    Aktiv: body.active !== false, AutoCreate: body.autoCreate === true, Shënimi: body.note || '',
    SyncVersion: 1, KrijuarMe: new Date(now), PerditesuarMe: new Date(now)
  });
  audit_({ entityType: 'recurring', entityId: id, action: 'create', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, newSyncVersion: 1 });
  cacheBump_();
  return { id: id, entity: readRecurringById_(id) };
}

function readRecurringById_(id) {
  var context = appSheet_('RECURRING');
  var record = readRows_(context).filter(function (r) { return text_(r, 'ID', context) === id; })[0];
  if (!record) throw apiError_('not_found', 'Recurring rule not found.');
  return mapRecurring_(record, context);
}

function mapRecurring_(record, context) {
  return {
    id: text_(record, 'ID', context),
    name: text_(record, 'Emri', context),
    amountCents: libToCents_(Math.abs(number_(record, 'Shuma', context) || 0)),
    currency: libInferCurrency_(cellText(record, 'Valuta', context), text_(record, 'Valuta', context)),
    frequency: libNormalizeStatus_(text_(record, 'Frekuenca', context)) || 'monthly',
    category: text_(record, 'Kategoria', context) || 'Other',
    account: text_(record, 'Llogaria', context),
    scope: libNormalizeScope_(text_(record, 'Scope', context)),
    nextDueDate: libNormalizeDate_(cellRaw(record, 'NextDue', context), cellText(record, 'NextDue', context)),
    active: libParseBoolean_(cellRaw(record, 'Aktiv', context), cellText(record, 'Aktiv', context)),
    autoCreate: libParseBoolean_(cellRaw(record, 'AutoCreate', context), cellText(record, 'AutoCreate', context)),
    note: text_(record, 'Shënimi', context) || undefined,
    syncVersion: Number(cellRaw(record, 'SyncVersion', context)) || 1,
    createdAt: libNormalizeDate_(cellRaw(record, 'KrijuarMe', context), cellText(record, 'KrijuarMe', context)) || undefined,
    updatedAt: libNormalizeDate_(cellRaw(record, 'PerditesuarMe', context), cellText(record, 'PerditesuarMe', context)) || undefined
  };
}

function updateRecurringRule_(body, actor, source, requestId, idempotencyKey) {
  var id = String(body.id || '');
  var context = appSheet_('RECURRING');
  var row = findRowById_(context, id);
  if (!row) throw apiError_('not_found', 'Only app-created recurring rules can be edited.');
  var current = readRecurringById_(id);
  assertVersion_(body.expectedSyncVersion, current.syncVersion, current);
  var patch = {
    Emri: body.name || current.name,
    Frekuenca: body.frequency || current.frequency,
    Kategoria: body.category || current.category,
    Llogaria: body.account || current.account,
    Scope: body.scope || current.scope,
    NextDue: body.nextDueDate || current.nextDueDate,
    Shënimi: body.note === undefined ? current.note || '' : body.note,
    SyncVersion: current.syncVersion + 1,
    PerditesuarMe: new Date(nowMs_())
  };
  if (body.amountCents !== undefined) patch.Shuma = libFromCents_(libClampCents_(body.amountCents));
  if (body.active !== undefined) patch.Aktiv = body.active === true;
  if (body.autoCreate !== undefined) patch.AutoCreate = body.autoCreate === true;
  updateRow_(context, row, patch);
  audit_({ entityType: 'recurring', entityId: id, action: 'update', actor: actor, source: source, requestId: requestId, idempotencyKey: idempotencyKey, previousSyncVersion: current.syncVersion, newSyncVersion: current.syncVersion + 1 });
  cacheBump_();
  return { id: id, entity: readRecurringById_(id) };
}

function getRecurringData_() {
  var context;
  try {
    context = appSheet_('RECURRING');
  } catch (err) {
    return [];
  }
  var out = [];
  var rows = readRows_(context);
  for (var i = 0; i < rows.length; i++) out.push(mapRecurring_(rows[i], context));
  return out;
}

/* ─────────────────────────── forecast input + search ─────────────────────────── */

/** Raw inputs so the gateway computes the forecast in finance-engine, not here. */
function getForecastInput_() {
  var budget = getBudget_();
  return {
    asOf: todayIso_(),
    accounts: getAccountsData_(),
    transactions: getRecentTransactionsData_(5000).concat(getAppTransactionsData_()),
    pending: getPendingData_(),
    debts: getDebtsData_(),
    invoices: getInvoices_({ pageSize: 200 }).items,
    recurring: getRecurringData_(),
    budget: budget
  };
}

function search_(params) {
  var needle = String(params.q || '').trim().toLowerCase();
  var limit = libClampInt_(params.limit, 1, 50, 20);
  if (!needle) return { query: '', total: 0, truncated: false, groups: [] };
  var groups = [];
  var transactions = getTransactionsData_();
  var hits = [];
  for (var i = 0; i < transactions.length && hits.length < limit; i++) {
    var t = transactions[i];
    var haystack = [t.description, t.account, t.category, t.note || '', t.client || '', t.project || ''].join(' ').toLowerCase();
    if (haystack.indexOf(needle) === -1) continue;
    hits.push({ kind: 'transaction', id: t.id, title: t.description, subtitle: t.account + ' · ' + t.category, amountCents: libToCents_(t.amount), currency: t.currency, date: t.date });
  }
  if (hits.length) groups.push({ kind: 'transaction', items: hits });

  var invoices = getInvoices_({ pageSize: 200, search: needle }).items;
  if (invoices.length) {
    groups.push({
      kind: 'invoice',
      items: invoices.slice(0, limit).map(function (i) {
        return { kind: 'invoice', id: i.id, title: i.invoiceNumber, subtitle: i.clientName, amountCents: i.remainingCents, currency: i.currency, date: i.issueDate };
      })
    });
  }
  var pending = getPendingData_();
  var pendingHits = [];
  for (var p = 0; p < pending.length && pendingHits.length < limit; p++) {
    var row = pending[p];
    var text = [row.client, row.note || ''].join(' ').toLowerCase();
    if (text.indexOf(needle) === -1) continue;
    pendingHits.push({ kind: 'pending', id: row.id, title: row.client, subtitle: row.note, amountCents: row.amountCents, currency: row.currency, date: row.addedAt });
  }
  if (pendingHits.length) groups.push({ kind: 'pending', items: pendingHits });

  var clients = getClientsData_();
  var clientHits = [];
  for (var c = 0; c < clients.length && clientHits.length < limit; c++) {
    var cl = clients[c];
    var clientText = [cl.name, cl.company || '', cl.email || ''].join(' ').toLowerCase();
    if (clientText.indexOf(needle) === -1) continue;
    clientHits.push({ kind: 'client', id: cl.id, title: cl.name, subtitle: cl.company });
  }
  if (clientHits.length) groups.push({ kind: 'client', items: clientHits });

  var debts = getDebtsData_();
  var debtHits = [];
  for (var d = 0; d < debts.length && debtHits.length < limit; d++) {
    var debt = debts[d];
    var debtText = [debt.creditor, debt.type, debt.note || ''].join(' ').toLowerCase();
    if (debtText.indexOf(needle) === -1) continue;
    debtHits.push({ kind: 'debt', id: debt.id, title: debt.creditor, subtitle: debt.type, amountCents: debt.remainingAmountCents, currency: 'EUR' });
  }
  if (debtHits.length) groups.push({ kind: 'debt', items: debtHits });

  var total = 0;
  for (var g = 0; g < groups.length; g++) total += groups[g].items.length;
  return { query: needle, total: total, truncated: total >= limit, groups: groups };
}

/* ─────────────────────────── dashboard / accounts / analytics ─────────────────────────── */

function getDashboard_() {
  // Tail window covers current + previous month + recents. Read it ONCE and
  // share it: it is the most expensive read in the script.
  var transactions = getRecentTransactionsData_(5000).concat(getAppTransactionsData_());
  var accounts = getAccountsData_();
  var pending = getPendingData_();
  var debts = getDebtsData_();
  var carGoal = getCarGoal_();
  var analytics = getAnalyticsSummary_(transactions);
  var budget = getBudget_();
  var asOf = todayIso_();
  var month = libMonthOf_(asOf);
  var previousMonth = libMonthOf_(libAddDays_(asOf + '-01', -1));

  var totalBalance = {};
  accounts.forEach(function (a) {
    if (!a.includeInTotal) return;
    totalBalance[a.currency] = (totalBalance[a.currency] || 0) + a.balanceCents;
  });

  var monthlyIncome = {}, monthlySpending = {}, previousMonthSpending = {}, netCashflow = {};
  ['EUR', 'USD'].forEach(function (currency) {
    var income = 0, spend = 0, refund = 0, previousSpend = 0, previousRefund = 0;
    transactions.forEach(function (t) {
      if (t.currency !== currency) return;
      if (libNormalizeStatus_(t.status) !== 'active') return;
      var transactionMonth = libMonthOf_(t.date);
      var cents = libToCents_(t.amount);
      if (transactionMonth === month) {
        if (t.type === 'income') income += cents;
        else if (t.type === 'expense') spend += cents;
        else if (t.type === 'refund') refund += cents;
      } else if (transactionMonth === previousMonth) {
        if (t.type === 'expense') previousSpend += cents;
        else if (t.type === 'refund') previousRefund += cents;
      }
    });
    if (income) monthlyIncome[currency] = income;
    if (spend || refund) monthlySpending[currency] = spend - refund;
    if (previousSpend || previousRefund) previousMonthSpending[currency] = previousSpend - previousRefund;
    if (income || spend || refund) netCashflow[currency] = income - (spend - refund);
  });

  var pendingByCurrency = {};
  var pendingClientCount = 0;
  pending.forEach(function (p) {
    if (!libIsOpenStatus_(p.status)) return;
    pendingByCurrency[p.currency] = (pendingByCurrency[p.currency] || 0) + p.amountCents;
    pendingClientCount += 1;
  });

  var debtTotalCents = 0, debtActiveCount = 0;
  debts.forEach(function (d) {
    if (!libIsOpenStatus_(d.status)) return;
    debtTotalCents += d.remainingAmountCents;
    debtActiveCount += 1;
  });

  return {
    asOf: asOf,
    month: month,
    totalBalance: totalBalance,
    monthlyIncome: monthlyIncome,
    monthlySpending: monthlySpending,
    previousMonthSpending: previousMonthSpending,
    netCashflow: netCashflow,
    availableMoneyCents: Math.max(0, (totalBalance.EUR || 0) - budget.protectedReserveCents),
    pendingByCurrency: pendingByCurrency,
    pendingClientCount: pendingClientCount,
    debtTotalCents: debtTotalCents,
    debtActiveCount: debtActiveCount,
    carFund: carGoal,
    recentTransactions: libSortTransactions_(transactions).slice(0, 8),
    analytics: analytics
  };
}

/**
 * `Llogaritë v2` is read-only: it is formula/import driven, so the app never
 * writes to it. Account creation is intentionally locked — see docs/write-model.md.
 */
function getAccountsData_() {
  var sheet = getSheet_(ACCOUNTS_SHEET);
  var lastRow = Math.max(2, findLastNonEmptyRow_(sheet, 1, 2));
  var raw = sheet.getRange(3, 1, Math.max(0, lastRow - 2), 7).getValues();
  var display = sheet.getRange(3, 1, Math.max(0, lastRow - 2), 7).getDisplayValues();
  var rows = [];
  for (var i = 0; i < raw.length; i++) {
    var d = display[i];
    var name = String(d[0] || '').trim();
    if (!name) continue;
    var folded = libNormalizeStatus_(name);
    if (folded.indexOf('totali') === 0 || folded.indexOf('fillimi i gjurmimit') === 0 || folded.indexOf('parate fillestare') === 0) continue;
    var balance = libParseAmount_(raw[i][3], d[3]);
    if (!isFinite(balance)) continue;
    rows.push({
      id: libLegacyId_(ACCOUNTS_SHEET, i + 3, [name, d[2], d[3]]),
      name: name,
      type: String(d[1] || '').trim() || 'Other',
      source: String(d[2] || '').trim(),
      balanceCents: libToCents_(balance),
      currency: libInferCurrency_(d[3]),
      includeInTotal: libParseBoolean_(raw[i][4], d[4]),
      status: String(d[5] || '').trim(),
      notes: String(d[6] || '').trim() || undefined
    });
  }
  return rows;
}

/**
 * `transactions` is passed in by callers that have already read the tail.
 *
 * Reading the 5000-row window is the single most expensive thing this script
 * does, and getDashboard_ needs it for its own totals as well — so it reads it
 * once and hands it over rather than paying for it twice.
 */
function getAnalyticsSummary_(transactions) {
  var sheet = getSheet_(BUDGET_SHEET);
  var raw = sheet.getRange(6, 1, 8, 3).getValues();
  var display = sheet.getRange(6, 1, 8, 3).getDisplayValues();
  var avg = libParseAmount_(raw[0][1], display[0][1]) || 0;
  var total2026 = libParseAmount_(raw[6][1], display[6][1]) || 0;
  var freelance = libParseAmount_(raw[7][1], display[7][1]) || 0;
  var monthLabel = libMonthOf_(todayIso_());
  var businessIncome = 0;
  var source = transactions || getRecentTransactionsData_(5000).concat(getAppTransactionsData_());
  source.forEach(function (t) {
    if (t.type !== 'income' || t.scope !== 'business' || t.currency !== 'EUR' || libMonthOf_(t.date) !== monthLabel) return;
    businessIncome += libToCents_(t.amount);
  });
  return {
    incomeYtdCents: libToCents_(Math.abs(total2026)),
    freelanceContractingYtdCents: libToCents_(Math.abs(freelance)),
    averageSixMonthIncomeCents: libToCents_(Math.abs(avg)),
    businessIncomeMonthEurCents: businessIncome,
    monthLabel: monthLabel
  };
}

/* ─────────────────────────── sheet plumbing ─────────────────────────── */

function getSheet_(name) {
  var sheet = getSpreadsheet_().getSheetByName(name);
  if (!sheet) throw apiError_('sheet_mismatch', 'Required sheet not found: ' + name);
  return sheet;
}

function findLastNonEmptyRow_(sheet, keyColumn, minRow) {
  var maxRows = sheet.getMaxRows();
  var chunk = 1000;
  for (var end = maxRows; end >= minRow; end -= chunk) {
    var start = Math.max(minRow, end - chunk + 1);
    var values = sheet.getRange(start, keyColumn, end - start + 1, 1).getDisplayValues();
    for (var i = values.length - 1; i >= 0; i--) {
      if (String(values[i][0] || '').trim()) return start + i;
    }
  }
  return minRow - 1;
}

function apiError_(code, message) {
  var err = new Error(message);
  err.apiCode = code;
  return err;
}

function json_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}

var cacheGeneration_ = 0;
var cacheBumpCount_ = 0;

/** 60s response cache. Writes call cacheBump_(), which changes the key space. */
function cacheGet_(key) {
  try {
    var hit = CacheService.getScriptCache().get(currentCacheGeneration_() + ':' + key);
    return hit === null ? undefined : JSON.parse(hit);
  } catch (err) {
    return undefined;
  }
}

function cachePut_(key, value) {
  try {
    var encoded = JSON.stringify(value);
    if (encoded.length < 95000) CacheService.getScriptCache().put(currentCacheGeneration_() + ':' + key, encoded, 60);
  } catch (err) {
    // Cache is best-effort; never fail a request over it.
  }
}

function currentCacheGeneration_() {
  try {
    cacheGeneration_ = 'g' + String(PropertiesService.getScriptProperties().getProperty(CACHE_GENERATION_PROPERTY) || 0);
  } catch (err) {
    cacheGeneration_ = 'g' + String(cacheGeneration_ || 0);
  }
  return cacheGeneration_;
}
