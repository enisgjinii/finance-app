const ALLOWED_ACTIONS = new Set([
  'getDashboard',
  'getTransactions',
  'getAccounts',
  'getPendingPayments',
  'getDebts',
  'getBudget',
  'getCarGoal',
  'getAnalyticsSummary',
]);

function doGet(e) {
  return handleRequest_({
    token: e && e.parameter ? e.parameter.token : '',
    action: e && e.parameter ? e.parameter.action : '',
    params: e && e.parameter ? e.parameter : {},
  });
}

function doPost(e) {
  let body = {};
  try {
    body = e && e.postData && e.postData.contents ? JSON.parse(e.postData.contents) : {};
  } catch (err) {
    return json_({ ok: false, error: { code: 'invalid_request', message: 'Request body must be valid JSON.' } });
  }
  return handleRequest_(body || {});
}

function handleRequest_(request) {
  const action = String(request.action || '');
  try {
    authorize_(String(request.token || ''));
    if (!ALLOWED_ACTIONS.has(action)) {
      throw apiError_('invalid_action', 'Unsupported action: ' + action);
    }

    const params = request.params && typeof request.params === 'object' ? request.params : {};

    // Response cache: identical action+params within 60s never touch the sheet.
    const cacheKey = action + ':' + JSON.stringify(params);
    const cached = cacheGet_(cacheKey);
    if (cached !== undefined) {
      return json_({ ok: true, action: action, data: cached });
    }

    let data;
    switch (action) {
      case 'getDashboard': data = getDashboard_(); break;
      case 'getTransactions': data = getTransactions_(params); break;
      case 'getAccounts': data = { items: getAccountsData_() }; break;
      case 'getPendingPayments': data = { items: getPendingData_() }; break;
      case 'getDebts': data = { items: getDebtsData_() }; break;
      case 'getBudget': data = getBudget_(); break;
      case 'getCarGoal': data = getCarGoal_(); break;
      case 'getAnalyticsSummary': data = getAnalyticsSummary_(); break;
      default: throw apiError_('invalid_action', 'Unsupported action.');
    }

    cachePut_(cacheKey, data);
    return json_({ ok: true, action: action, data: data });
  } catch (err) {
    const code = err && err.apiCode ? err.apiCode : 'unknown';
    const message = err && err.message ? err.message : 'Unexpected server error.';
    console.error('[finance-api]', action || 'unknown', code, message);
    return json_({ ok: false, action: action || undefined, error: { code: code, message: message } });
  }
}

function authorize_(token) {
  const expected = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
  if (!expected) throw apiError_('server_not_configured', 'API token is not configured in Script Properties.');
  if (!token || token !== expected) throw apiError_('unauthorized', 'Invalid API token.');
}

function getSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('SPREADSHEET_ID');
  if (!id) throw apiError_('server_not_configured', 'SPREADSHEET_ID is not configured in Script Properties.');
  try {
    return SpreadsheetApp.openById(id);
  } catch (err) {
    throw apiError_('sheet_mismatch', 'Cannot open the configured Finance Tracker spreadsheet.');
  }
}

function getSheet_(name) {
  const sheet = getSpreadsheet_().getSheetByName(name);
  if (!sheet) throw apiError_('sheet_mismatch', 'Required sheet not found: ' + name);
  return sheet;
}

function getDashboard_() {
  const accounts = getAccountsData_();
  const pending = getPendingData_();
  const debts = getDebtsData_();
  const carGoal = getCarGoal_();
  const analytics = getAnalyticsSummary_();
  const budget = getBudget_();
  // Tail window covers current + previous month + recents; see getRecentTransactionsData_.
  const transactions = getRecentTransactionsData_(5000);
  const now = new Date();
  const tz = Session.getScriptTimeZone() || 'Europe/Belgrade';
  const month = Utilities.formatDate(now, tz, 'yyyy-MM');
  const previousMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const previousMonth = Utilities.formatDate(previousMonthDate, tz, 'yyyy-MM');

  const totalBalance = {};
  accounts.forEach(function (a) {
    if (!a.includeInTotal) return;
    totalBalance[a.currency] = (totalBalance[a.currency] || 0) + a.balanceCents;
  });

  const monthlyIncome = {};
  const monthlySpending = {};
  const previousMonthSpending = {};
  const netCashflow = {};
  ['EUR', 'USD'].forEach(function (currency) {
    let income = 0;
    let spend = 0;
    let refund = 0;
    let previousSpend = 0;
    let previousRefund = 0;
    transactions.forEach(function (t) {
      if (t.currency !== currency) return;
      const transactionMonth = String(t.date).slice(0, 7);
      const cents = toCentsNumber_(t.amount);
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

  const pendingByCurrency = {};
  let pendingClientCount = 0;
  pending.forEach(function (p) {
    if (!isOpenStatus_(p.status)) return;
    pendingByCurrency[p.currency] = (pendingByCurrency[p.currency] || 0) + p.amountCents;
    pendingClientCount += 1;
  });

  let debtTotalCents = 0;
  let debtActiveCount = 0;
  debts.forEach(function (d) {
    if (!isOpenStatus_(d.status)) return;
    debtTotalCents += d.remainingAmountCents;
    debtActiveCount += 1;
  });

  const recentTransactions = transactions
    .slice()
    .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); })
    .slice(0, 8);

  return {
    asOf: Utilities.formatDate(now, Session.getScriptTimeZone() || 'Europe/Belgrade', 'yyyy-MM-dd'),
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
    recentTransactions: recentTransactions,
    analytics: analytics,
  };
}

function getTransactions_(params) {
  const all = getAllTransactionsData_();
  const query = String(params.search || '').trim().toLowerCase();
  const month = String(params.month || '').trim();
  const account = String(params.account || '').trim();
  const category = String(params.category || '').trim();
  const type = String(params.type || '').trim();
  const page = clampInt_(params.page, 1, 100000, 1);
  const pageSize = clampInt_(params.pageSize, 1, 200, 50);

  let rows = all.filter(function (t) {
    if (query) {
      const haystack = [t.description, t.account, t.category, t.note || ''].join(' ').toLowerCase();
      if (haystack.indexOf(query) === -1) return false;
    }
    if (month && String(t.date).slice(0, 7) !== month) return false;
    if (account && t.account !== account) return false;
    if (category && t.category !== category) return false;
    if (type && t.type !== type) return false;
    return true;
  });

  rows.sort(function (a, b) {
    const byDate = String(b.date).localeCompare(String(a.date));
    return byDate || String(b.id).localeCompare(String(a.id));
  });

  const facets = {
    accounts: uniqueSorted_(all.map(function (t) { return t.account; })),
    categories: uniqueSorted_(all.map(function (t) { return t.category; })),
    types: uniqueSorted_(all.map(function (t) { return t.type; })),
    months: uniqueSorted_(all.map(function (t) { return String(t.date).slice(0, 7); })).reverse(),
  };

  const start = (page - 1) * pageSize;
  return {
    items: rows.slice(start, start + pageSize),
    total: rows.length,
    page: page,
    pageSize: pageSize,
    facets: facets,
  };
}

function getAllTransactionsData_() {
  const cached = cacheGet_('transactions:v4');
  if (cached) return cached;
  const sheet = getSheet_('Transaksionet');
  const lastRow = findLastNonEmptyRow_(sheet, 1, 2);
  if (lastRow < 2) return [];
  const rows = parseTransactionRows_(sheet, 2, lastRow - 1);
  cachePut_('transactions:v4', rows);
  return rows;
}

/**
 * Dashboard window: the ledger is append-chronological (Viti/Muaji columns
 * confirm), so current + previous month + recents live in the tail. Reading
 * the last N rows instead of all ~50k is the main cold-request win.
 * Raise the window if the sheet ever receives bulk historical imports.
 */
function getRecentTransactionsData_(windowRows) {
  const sheet = getSheet_('Transaksionet');
  const lastRow = findLastNonEmptyRow_(sheet, 1, 2);
  if (lastRow < 2) return [];
  const startRow = Math.max(2, lastRow - windowRows + 1);
  return parseTransactionRows_(sheet, startRow, lastRow - startRow + 1);
}

function parseTransactionRows_(sheet, startRow, rowCount) {
  const raw = sheet.getRange(startRow, 1, rowCount, 11).getValues();
  const display = sheet.getRange(startRow, 1, rowCount, 11).getDisplayValues();
  const rows = [];

  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    const d = display[i];
    if (!String(d[0] || '').trim() || !String(d[1] || '').trim()) continue;
    const rowNumber = startRow + i;
    const originalAmount = parseNumber_(r[3], d[3]);
    if (!isFinite(originalAmount)) continue;
    const txType = normalizeTransactionType_(d[5], d[6], d[2]);
    const currency = inferCurrency_(d[3]);
    const date = normalizeDate_(r[0], d[0]);
    if (!date) continue;
    const category = String(d[6] || '').trim() || 'Uncategorised';
    const note = String(d[10] || '').trim();
    const account = String(d[1] || '').trim();
    const description = String(d[2] || '').trim();
    const id = legacyId_('Transaksionet', rowNumber, [date, account, description, d[3], currency]);

    rows.push({
      id: id,
      date: date,
      account: account,
      description: description,
      amount: Math.abs(originalAmount),
      currency: currency,
      type: txType,
      category: category,
      scope: inferScope_(category, description, note),
      verified: category.toLowerCase() !== 'për verifikim' && note.toLowerCase().indexOf('paqart') === -1,
      note: note || undefined,
    });
  }
  return rows;
}

function getAccountsData_() {
  const sheet = getSheet_('Llogaritë v2');
  const lastRow = Math.max(2, findLastNonEmptyRow_(sheet, 1, 2));
  const raw = sheet.getRange(3, 1, Math.max(0, lastRow - 2), 7).getValues();
  const display = sheet.getRange(3, 1, Math.max(0, lastRow - 2), 7).getDisplayValues();
  const rows = [];
  for (let i = 0; i < raw.length; i++) {
    const d = display[i];
    const name = String(d[0] || '').trim();
    if (!name || name.toUpperCase().indexOf('TOTALI') === 0 || name.toLowerCase().indexOf('fillimi i gjurmimit') === 0 || name.toLowerCase().indexOf('paratë fillestare') === 0) continue;
    const balance = parseNumber_(raw[i][3], d[3]);
    if (!isFinite(balance)) continue;
    rows.push({
      id: legacyId_('Llogaritë v2', i + 3, [name, d[2], d[3]]),
      name: name,
      type: String(d[1] || '').trim() || 'Other',
      source: String(d[2] || '').trim(),
      balanceCents: toCentsNumber_(balance),
      currency: inferCurrency_(d[3]),
      includeInTotal: parseBoolean_(raw[i][4], d[4]),
      status: String(d[5] || '').trim(),
      notes: String(d[6] || '').trim() || undefined,
    });
  }
  return rows;
}

function getPendingData_() {
  const sheet = getSheet_('Në pritje');
  const lastRow = Math.max(3, findLastNonEmptyRow_(sheet, 1, 4));
  const raw = sheet.getRange(4, 1, Math.max(0, lastRow - 3), 8).getValues();
  const display = sheet.getRange(4, 1, Math.max(0, lastRow - 3), 8).getDisplayValues();
  const rows = [];
  for (let i = 0; i < raw.length; i++) {
    const d = display[i];
    const client = String(d[0] || '').trim();
    if (!client) continue;
    const amount = parseNumber_(raw[i][1], d[1]);
    const currency = String(d[2] || 'EUR').trim().toUpperCase() === 'USD' ? 'USD' : 'EUR';
    const addedAt = normalizeDate_(raw[i][4], d[4]);
    if (!isFinite(amount) || !addedAt) continue;
    rows.push({
      id: legacyId_('Në pritje', i + 4, [client, d[1], currency, addedAt]),
      client: client,
      amountCents: toCentsNumber_(Math.abs(amount)),
      currency: currency,
      status: String(d[3] || '').trim(),
      addedAt: addedAt,
      note: String(d[5] || '').trim() || undefined,
      daysWaiting: Math.max(0, parseInt(String(d[6] || '0').replace(/[^0-9-]/g, ''), 10) || 0),
      priority: String(d[7] || '').trim(),
    });
  }
  return rows;
}

function getDebtsData_() {
  const sheet = getSheet_('Borxhet');
  const lastRow = Math.max(5, findLastNonEmptyRow_(sheet, 1, 6));
  const raw = sheet.getRange(6, 1, Math.max(0, lastRow - 5), 10).getValues();
  const display = sheet.getRange(6, 1, Math.max(0, lastRow - 5), 10).getDisplayValues();
  const rows = [];
  for (let i = 0; i < raw.length; i++) {
    const d = display[i];
    const creditor = String(d[0] || '').trim();
    if (!creditor) continue;
    const original = parseNumber_(raw[i][2], d[2]);
    const remaining = parseNumber_(raw[i][3], d[3]);
    if (!isFinite(original) || !isFinite(remaining)) continue;
    rows.push({
      id: legacyId_('Borxhet', i + 6, [creditor, d[1], d[2], d[3]]),
      creditor: creditor,
      type: String(d[1] || '').trim(),
      originalAmountCents: toCentsNumber_(Math.abs(original)),
      remainingAmountCents: toCentsNumber_(Math.abs(remaining)),
      interestRate: parsePercent_(raw[i][4], d[4]),
      minimumPaymentCents: toCentsNumber_(Math.abs(parseNumber_(raw[i][5], d[5]) || 0)),
      dueDate: normalizeDate_(raw[i][6], d[6]) || undefined,
      status: String(d[7] || '').trim(),
      percentagePaid: Math.max(0, Math.min(100, parsePercent_(raw[i][8], d[8]))),
      priority: String(d[9] || '').trim(),
    });
  }
  return rows;
}

function getBudget_() {
  const sheet = getSheet_('Buxheti');
  const raw = sheet.getRange(1, 1, 30, 8).getValues();
  const display = sheet.getRange(1, 1, 30, 8).getDisplayValues();
  const categories = [];
  for (let row = 2; row <= 7; row++) {
    const name = String(display[row][4] || '').trim();
    if (!name) continue;
    const limit = parseNumber_(raw[row][5], display[row][5]);
    const spent = parseNumber_(raw[row][6], display[row][6]);
    if (!isFinite(limit) || !isFinite(spent)) continue;
    categories.push({ name: name, limitCents: toCentsNumber_(Math.abs(limit)), spentCents: toCentsNumber_(Math.abs(spent)) });
  }
  const reserve = parseNumber_(raw[17][1], display[17][1]);
  return {
    month: Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Europe/Belgrade', 'yyyy-MM'),
    protectedReserveCents: toCentsNumber_(Math.abs(reserve || 0)),
    categories: categories,
  };
}

function getCarGoal_() {
  const sheet = getSheet_('Buxheti');
  const raw = sheet.getRange(17, 1, 6, 3).getValues();
  const display = sheet.getRange(17, 1, 6, 3).getDisplayValues();
  return {
    targetCents: toCentsNumber_(Math.abs(parseNumber_(raw[0][1], display[0][1]) || 0)),
    currentCents: toCentsNumber_(Math.abs(parseNumber_(raw[2][1], display[2][1]) || 0)),
    minimumMonthlyCents: toCentsNumber_(Math.abs(parseNumber_(raw[4][1], display[4][1]) || 0)),
    projectedDate: normalizeDate_(raw[5][1], display[5][1]) || undefined,
  };
}

function getAnalyticsSummary_() {
  const sheet = getSheet_('Buxheti');
  const raw = sheet.getRange(6, 1, 8, 3).getValues();
  const display = sheet.getRange(6, 1, 8, 3).getDisplayValues();
  const avg = parseNumber_(raw[0][1], display[0][1]) || 0;
  const total2026 = parseNumber_(raw[6][1], display[6][1]) || 0;
  const freelance = parseNumber_(raw[7][1], display[7][1]) || 0;
  const monthLabel = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Europe/Belgrade', 'yyyy-MM');
  // Current-month business income always lives in the ledger tail — same
  // window rationale as getRecentTransactionsData_ (no full-ledger parse).
  const businessIncomeMonthEurCents = getRecentTransactionsData_(5000)
    .filter(function (t) {
      return t.type === 'income' && t.scope === 'business' && t.currency === 'EUR' && String(t.date).slice(0, 7) === monthLabel;
    })
    .reduce(function (sum, t) { return sum + toCentsNumber_(t.amount); }, 0);
  return {
    incomeYtdCents: toCentsNumber_(Math.abs(total2026)),
    freelanceContractingYtdCents: toCentsNumber_(Math.abs(freelance)),
    averageSixMonthIncomeCents: toCentsNumber_(Math.abs(avg)),
    businessIncomeMonthEurCents: businessIncomeMonthEurCents,
    monthLabel: monthLabel,
  };
}

function findLastNonEmptyRow_(sheet, keyColumn, minRow) {
  const maxRows = sheet.getMaxRows();
  const chunk = 1000;
  for (let end = maxRows; end >= minRow; end -= chunk) {
    const start = Math.max(minRow, end - chunk + 1);
    const values = sheet.getRange(start, keyColumn, end - start + 1, 1).getDisplayValues();
    for (let i = values.length - 1; i >= 0; i--) {
      if (String(values[i][0] || '').trim()) return start + i;
    }
  }
  return minRow - 1;
}

function normalizeTransactionType_(rawType, category, description) {
  const type = String(rawType || '').trim().toLowerCase();
  const cat = String(category || '').trim().toLowerCase();
  const desc = String(description || '').trim().toLowerCase();
  if (type.indexOf('rimburs') !== -1 || type.indexOf('refund') !== -1) return 'refund';
  if (type.indexOf('rezervim') !== -1 || type.indexOf('hold') !== -1) return 'cardHold';
  if (type.indexOf('rregull') !== -1 || type.indexOf('reconcil') !== -1) return 'reconciliation';
  if (cat.indexOf('valut') !== -1 || cat.indexOf('këmbim') !== -1 || desc.indexOf('këmbim valutor') !== -1) return 'currencyExchange';
  if (type.indexOf('transfer') !== -1) return 'transfer';
  if (type.indexOf('hyr') !== -1 || type.indexOf('income') !== -1) return 'income';
  if (type.indexOf('shpenz') !== -1 || type.indexOf('provizion') !== -1 || type.indexOf('fee') !== -1) return 'expense';
  return 'expense';
}

function inferScope_(category, description, note) {
  const text = [category, description, note].join(' ').toLowerCase();
  if (text.indexOf('punë e pavarur') !== -1 || text.indexOf('kontraktim / klient') !== -1 || text.indexOf('freelance') !== -1) return 'business';
  return 'personal';
}

function inferCurrency_(displayAmount) {
  const s = String(displayAmount || '');
  return s.indexOf('$') !== -1 || s.toUpperCase().indexOf('USD') !== -1 ? 'USD' : 'EUR';
}

function normalizeDate_(raw, display) {
  const tz = Session.getScriptTimeZone() || 'Europe/Belgrade';
  if (Object.prototype.toString.call(raw) === '[object Date]' && !isNaN(raw.getTime())) {
    return Utilities.formatDate(raw, tz, 'yyyy-MM-dd');
  }
  const text = String(display || raw || '').trim();
  if (!text) return '';
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return iso[1] + '-' + iso[2] + '-' + iso[3];
  const cleaned = text.replace(/\s*·.*$/, '').replace(/,/g, '').trim();
  const parsed = new Date(cleaned);
  if (!isNaN(parsed.getTime())) return Utilities.formatDate(parsed, tz, 'yyyy-MM-dd');
  return '';
}

function parseNumber_(raw, display) {
  if (typeof raw === 'number' && isFinite(raw)) return raw;
  const s = String(display == null ? raw : display || raw || '').trim();
  if (!s) return NaN;
  let cleaned = s.replace(/[^0-9,.-]/g, '');
  if (!cleaned) return NaN;
  const hasComma = cleaned.indexOf(',') !== -1;
  const hasDot = cleaned.indexOf('.') !== -1;
  if (hasComma && hasDot) {
    if (cleaned.lastIndexOf('.') > cleaned.lastIndexOf(',')) cleaned = cleaned.replace(/,/g, '');
    else cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (hasComma && !hasDot) {
    const parts = cleaned.split(',');
    if (parts[parts.length - 1].length === 2) cleaned = cleaned.replace(',', '.');
    else cleaned = cleaned.replace(/,/g, '');
  }
  const n = Number(cleaned);
  return isFinite(n) ? n : NaN;
}

function parsePercent_(raw, display) {
  if (typeof raw === 'number' && isFinite(raw)) {
    if (Math.abs(raw) <= 1) return raw * 100;
    return raw;
  }
  const n = parseNumber_(raw, display);
  return isFinite(n) ? n : 0;
}

function parseBoolean_(raw, display) {
  if (typeof raw === 'boolean') return raw;
  const s = String(display == null ? raw : display).trim().toLowerCase();
  return s === 'true' || s === 'po' || s === 'yes' || s === '1';
}

function toCentsNumber_(amount) {
  return Math.round(Number(amount || 0) * 100);
}

function legacyId_(sheet, row, parts) {
  const source = [sheet, row].concat(parts || []).join('|');
  // FNV-1a lanes instead of SHA-256: same deterministic ids, no host crypto
  // call per row (~50,000 saved per full ledger parse — a top cold-read cost).
  return 'legacy_' + hex8_(fnv1a_(source, 2166136261)) + hex8_(fnv1a_(source, 16777619)) + hex8_(fnv1a_(source + '·3', 2654435761));
}

function fnv1a_(value, seed) {
  let hash = seed >>> 0;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

function hex8_(n) {
  const h = (n >>> 0).toString(16);
  return '00000000'.slice(h.length) + h;
}

function isOpenStatus_(status) {
  const s = String(status || '').trim().toLowerCase();
  return ['aktiv', 'active', 'open', 'pending', 'në pritje', 'ne pritje', 'unpaid', 'hapur'].indexOf(s) !== -1;
}

function uniqueSorted_(values) {
  const seen = {};
  const out = [];
  values.forEach(function (v) {
    const s = String(v || '').trim();
    if (!s || seen[s]) return;
    seen[s] = true;
    out.push(s);
  });
  return out.sort(function (a, b) { return a.localeCompare(b); });
}

function clampInt_(value, min, max, fallback) {
  const n = parseInt(String(value == null ? '' : value), 10);
  if (!isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function apiError_(code, message) {
  const err = new Error(message);
  err.apiCode = code;
  return err;
}

function json_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}

/** 60s response cache (ScriptCache holds ~100KB/key; larger results skip it). */
function cacheGet_(key) {
  try {
    const hit = CacheService.getScriptCache().get(key);
    return hit === null ? undefined : JSON.parse(hit);
  } catch (err) {
    return undefined;
  }
}

function cachePut_(key, value) {
  try {
    const encoded = JSON.stringify(value);
    if (encoded.length < 95000) CacheService.getScriptCache().put(key, encoded, 60);
  } catch (err) {
    // Cache is best-effort; never fail a request over it.
  }
}
