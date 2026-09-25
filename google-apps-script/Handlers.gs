/**
 * Handlers.gs — read-only action implementations.
 *
 * Money rules mirrored from packages/finance-engine (integer cents):
 * - income  = type 'income'
 * - spending = type 'expense' minus type 'refund' (refunds offset spending)
 * - transfers, card holds, currency exchanges and reconciliations are NEVER
 *   income or spending.
 * - EUR and USD buckets stay separate everywhere; no conversion.
 */

var OPEN_STATUS_ = ['open', 'pending', 'active', 'unpaid', 'hollë', 'hapur'];

function isOpenStatus_(status) {
  return OPEN_STATUS_.indexOf(normalizeText_(status)) !== -1;
}

function currentMonth_() {
  var now = new Date();
  return now.getFullYear() + '-' + pad2_(now.getMonth() + 1);
}

function previousMonthKey_(month) {
  var parts = String(month).split('-');
  var y = Number(parts[0]);
  var m = Number(parts[1]) - 1;
  if (m < 1) {
    m = 12;
    y -= 1;
  }
  return y + '-' + pad2_(m);
}

function readTransactions_() {
  var block = readRecords_('transactions');
  return block.rows
    .map(function (row) { return mapTransaction_(block, row); })
    .sort(function (a, b) { return b.date < a.date ? -1 : b.date > a.date ? 1 : 0; });
}

function handleGetTransactions_(params) {
  var all = readTransactions_();
  var search = normalizeText_(params.search);
  var rows = all.filter(function (t) {
    if (params.month && t.date.slice(0, 7) !== String(params.month)) return false;
    if (params.account && t.account !== String(params.account)) return false;
    if (params.category && t.category !== String(params.category)) return false;
    if (params.type && t.type !== String(params.type)) return false;
    if (search) {
      var hay = normalizeText_(t.description + ' ' + t.account + ' ' + t.category);
      if (hay.indexOf(search) === -1) return false;
    }
    return true;
  });

  var page = Math.max(1, Number(params.page) || 1);
  var pageSize = Math.min(200, Math.max(1, Number(params.pageSize) || 50));
  var start = (page - 1) * pageSize;

  return {
    items: rows.slice(start, start + pageSize).map(stripInternal_),
    total: rows.length,
    page: page,
    pageSize: pageSize,
    facets: {
      accounts: uniqueSorted_(all.map(function (t) { return t.account; })),
      categories: uniqueSorted_(all.map(function (t) { return t.category; })),
      types: uniqueSorted_(all.map(function (t) { return t.type; })),
      months: uniqueSorted_(all.map(function (t) { return t.date.slice(0, 7); })).reverse(),
    },
  };
}

function handleGetAccounts_() {
  var block = readRecords_('accounts');
  return {
    items: block.rows.map(function (row) { return mapAccount_(block, row); }),
  };
}

function handleGetPendingPayments_() {
  var block = readRecords_('pending');
  return {
    items: block.rows.map(function (row) { return mapPending_(block, row); }),
  };
}

function handleGetDebts_() {
  var block = readRecords_('debts');
  return {
    items: block.rows.map(function (row) { return mapDebt_(block, row); }),
  };
}

/** Buxheti: label-driven layout; locate columns by keyword, never fixed cells. */
function handleGetBudget_() {
  var grid = readGrid_(CONFIG.sheets.budget);
  var month = currentMonth_();
  var limitCol = -1;
  var spentCol = -1;
  var reserveCents = 0;
  var categories = [];

  grid.forEach(function (row, r) {
    var first = normalizeText_(row[0]);
    if (r === 0) {
      row.forEach(function (cell, c) {
        var h = normalizeText_(cell);
        if (limitCol === -1 && anyKeyword_(h, CONFIG.budgetLabels.categoryLimit)) limitCol = c;
        if (spentCol === -1 && anyKeyword_(h, CONFIG.budgetLabels.categorySpent)) spentCol = c;
      });
      return;
    }
    if (anyKeyword_(first, CONFIG.budgetLabels.protectedReserve)) {
      var numeric = row.filter(function (v) { return typeof v === 'number'; });
      if (numeric.length) reserveCents = amountToCents_(numeric[numeric.length - 1]).cents;
      return;
    }
    if (first && limitCol >= 0 && spentCol >= 0 && (typeof row[limitCol] === 'number' || typeof row[spentCol] === 'number')) {
      categories.push({
        name: String(row[0]).trim(),
        limitCents: amountToCents_(row[limitCol]).cents,
        spentCents: amountToCents_(row[spentCol]).cents,
      });
    }
  });

  return { month: month, protectedReserveCents: reserveCents, categories: categories };
}

/** Objektivi Financiar 2026: derived values via label search (formulas untouched). */
function handleGetCarGoal_() {
  var grid = readGrid_(CONFIG.sheets.carGoal);
  var found = { current: -1, target: -1, minimumMonthly: -1 };
  var result = { currentCents: 0, targetCents: 0, minimumMonthlyCents: 0 };

  grid.forEach(function (row) {
    var label = normalizeText_(row[0]);
    var key = null;
    if (found.current === -1 && anyKeyword_(label, CONFIG.carGoalLabels.current)) key = 'current';
    else if (found.target === -1 && anyKeyword_(label, CONFIG.carGoalLabels.target)) key = 'target';
    else if (found.minimumMonthly === -1 && anyKeyword_(label, CONFIG.carGoalLabels.minimumMonthly)) key = 'minimumMonthly';
    if (!key) return;
    var numeric = row.slice(1).filter(function (v) { return typeof v === 'number'; });
    if (numeric.length) {
      found[key] = numeric[0];
      result[key + 'Cents'] = amountToCents_(numeric[0]).cents;
    }
  });

  return result;
}

function handleGetAnalyticsSummary_() {
  // Derived from the ledger itself (verified rules) rather than parsing the
  // formula-heavy Analitika grid layout.
  var all = readTransactions_();
  var year = String(new Date().getFullYear());
  var month = currentMonth_();
  var incomeYtd = 0;
  var freelanceYtd = 0;
  var monthlyTotals = {};

  all.forEach(function (t) {
    if (t.type !== 'income' || t.currency !== 'EUR') return;
    if (t.date.slice(0, 4) === year) {
      incomeYtd += t.cents;
      if (t.scope === 'business') freelanceYtd += t.cents;
    }
    var m = t.date.slice(0, 7);
    monthlyTotals[m] = (monthlyTotals[m] || 0) + t.cents;
  });

  var months = Object.keys(monthlyTotals).sort().reverse().slice(0, 6);
  var sixMonthAvg = months.length ? Math.round(months.reduce(function (s, m) { return s + monthlyTotals[m]; }, 0) / months.length) : 0;

  return {
    incomeYtdCents: incomeYtd,
    freelanceContractingYtdCents: freelanceYtd,
    averageSixMonthIncomeCents: sixMonthAvg,
    monthLabel: month,
  };
}

/** Everything the Dashboard renders, computed server-side from real rows. */
function handleGetDashboard_() {
  var month = currentMonth_();
  var accounts = handleGetAccounts_().items;
  var pending = handleGetPendingPayments_().items;
  var debts = handleGetDebts_().items;
  var transactions = readTransactions_();

  var totalBalance = { EUR: 0, USD: 0 };
  accounts.forEach(function (a) {
    if (a.includeInTotal) totalBalance[a.currency] = (totalBalance[a.currency] || 0) + a.balanceCents;
  });

  var income = { EUR: 0, USD: 0 };
  var spending = { EUR: 0, USD: 0 };
  var previousMonth = previousMonthKey_(month);
  var previousSpending = { EUR: 0, USD: 0 };
  transactions.forEach(function (t) {
    var m = t.date.slice(0, 7);
    if (m === month) {
      if (t.type === 'income') income[t.currency] = (income[t.currency] || 0) + t.cents;
      if (t.type === 'expense') spending[t.currency] = (spending[t.currency] || 0) + t.cents;
      if (t.type === 'refund') spending[t.currency] = (spending[t.currency] || 0) - t.cents;
    } else if (m === previousMonth) {
      if (t.type === 'expense') previousSpending[t.currency] = (previousSpending[t.currency] || 0) + t.cents;
      if (t.type === 'refund') previousSpending[t.currency] = (previousSpending[t.currency] || 0) - t.cents;
    }
  });

  var netCashflow = {};
  Object.keys(income).forEach(function (c) {
    var net = income[c] - (spending[c] || 0);
    if (net !== 0) netCashflow[c] = net;
  });

  var pendingByCurrency = {};
  var openPending = pending.filter(function (p) { return isOpenStatus_(p.status); });
  openPending.forEach(function (p) {
    pendingByCurrency[p.currency] = (pendingByCurrency[p.currency] || 0) + p.amountCents;
  });

  var openDebts = debts.filter(function (d) { return isOpenStatus_(d.status); });
  var debtTotalCents = openDebts.reduce(function (s, d) { return s + d.remainingAmountCents; }, 0);

  var carFund = handleGetCarGoal_();
  var budget = handleGetBudget_();
  var available = Math.max(0, (totalBalance.EUR || 0) - budget.protectedReserveCents);

  return {
    asOf: toIsoDate_(new Date()),
    month: month,
    totalBalance: prune_(totalBalance),
    monthlyIncome: prune_(income),
    monthlySpending: prune_(spending),
    previousMonthSpending: prune_(previousSpending),
    netCashflow: prune_(netCashflow),
    availableMoneyCents: available,
    pendingByCurrency: prune_(pendingByCurrency),
    pendingClientCount: openPending.length,
    debtTotalCents: debtTotalCents,
    debtActiveCount: openDebts.length,
    carFund: carFund,
    recentTransactions: transactions.slice(0, 5).map(stripInternal_),
    analytics: handleGetAnalyticsSummary_(),
  };
}

/* ---------------- shared helpers ---------------- */

function anyKeyword_(text, keywords) {
  for (var i = 0; i < keywords.length; i++) {
    if (text.indexOf(keywords[i]) !== -1) return true;
  }
  return false;
}

function uniqueSorted_(values) {
  var seen = {};
  var out = [];
  values.forEach(function (v) {
    if (v && !seen[v]) {
      seen[v] = true;
      out.push(v);
    }
  });
  return out.sort();
}

function prune_(bucket) {
  var out = {};
  Object.keys(bucket).forEach(function (k) {
    if (bucket[k] !== 0) out[k] = bucket[k];
  });
  return out;
}
