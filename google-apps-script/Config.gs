/**
 * Config.gs — single place to point the API at the right workbook and ranges.
 *
 * Setup (also in docs/google-sheets-integration.md):
 *   1. Script Properties → SPREADSHEET_ID = id from the workbook URL
 *      (https://docs.google.com/spreadsheets/d/<THIS_PART>/edit)
 *   2. Script Properties → API_TOKEN = long random string (never committed)
 *
 * Sheet names and header rows follow docs/sheet-map.md (audited 2026-09-25).
 */

var CONFIG = {
  // Script Properties keys.
  props: {
    spreadsheetId: 'SPREADSHEET_ID',
    apiToken: 'API_TOKEN',
    allowAnonymousRead: 'ALLOW_ANONYMOUS_READ', // 'true' only during local debugging
  },

  // Canonical cache TTL per action (seconds). Apps Script caps at 600.
  cacheSeconds: 300,

  // Source sheets (names exactly as in the workbook).
  sheets: {
    transactions: 'Transaksionet',
    accounts: 'Llogaritë v2',
    pending: 'Në pritje',
    debts: 'Borxhet',
    budget: 'Buxheti',
    carGoal: 'Objektivi Financiar 2026',
    cashTracking: 'Para në dorë',
  },

  // Header rows (1-based) verified in the audit. Data starts the next row.
  headerRows: {
    transactions: 1,
    accounts: 1,
    pending: 1,
    debts: 1,
  },

  // Expected headers used as a safety check before any read; a mismatch means
  // the sheet was restructured and the API refuses to guess (sheet_mismatch).
  headers: {
    transactions: ['Data', 'Llogaria', 'Përshkrimi', 'Shuma', 'Kategoria manuale (Cash)', 'Tipi', 'Kategoria', 'Në shpenzime?', 'Viti', 'Muaji', 'Verifikim'],
    pending: ['Klienti', 'Shuma', 'Valuta', 'Statusi', 'Shtuar më', 'Shënim', 'Ditë pritje', 'Prioriteti'],
    debts: ['Kredituesi', 'Lloji', 'Shuma fillestare', 'Mbetja', 'Interesi %', 'Min / muaj', 'Afati', 'Statusi', 'Paguar %', 'Prioriteti'],
    accounts: ['Llogaria', 'Tipi', 'Burimi', 'Gjendja', 'Në total?', 'Statusi', 'Shënim'],
  },

  // Buxheti / goal sheets are laid out by labels, not a stable grid. Handlers
  // locate values by matching these keywords in the first column / header row.
  budgetLabels: {
    protectedReserve: ['rezerv'],
    categoryLimit: ['kufi', 'budget', 'limit'],
    categorySpent: ['realiz', 'fakt', 'shpenzuar', 'spent'],
  },
  carGoalLabels: {
    current: ['fond', 'current'],
    target: ['objektiv', 'target', 'qellim'],
    minimumMonthly: ['minimum', 'muajso'],
  },

  // Hard guard: never let a single read exceed this many rows.
  maxReadRows: 60000,
};
