/**
 * SheetsRead.gs — safe, batched read helpers.
 *
 * Rules enforced here:
 * - Only sheets declared in CONFIG.sheets are ever opened. Formula-heavy and
 *   import sheets are read with getRange().getValues() in a SINGLE batch call
 *   per sheet — never cell-by-cell.
 * - Headers are verified against the audited header list before rows are
 *   produced; a restructured sheet fails loudly with `sheet_mismatch` instead
 *   of silently returning garbage.
 * - Reads stop at the actual populated range (lastRow), capped by
 *   CONFIG.maxReadRows as a hard guard.
 */

function getWorkbook_() {
  var id = PropertiesService.getScriptProperties().getProperty(CONFIG.props.spreadsheetId);
  if (!id) throw error_('config_missing', 'SPREADSHEET_ID is not set in Script Properties.');
  try {
    return SpreadsheetApp.openById(id);
  } catch (err) {
    throw error_('access_denied', 'The deployment cannot open the workbook. Reauthorize the Apps Script project.');
  }
}

/** Batch-read one populated block of an audited sheet as row objects. */
function readRecords_(sheetKey) {
  var name = CONFIG.sheets[sheetKey];
  var sheet = getWorkbook_().getSheetByName(name);
  if (!sheet) throw error_('sheet_mismatch', 'Sheet "' + name + '" was not found in the workbook.');

  var headerRow = CONFIG.headerRows[sheetKey] || 1;
  var lastRow = Math.min(sheet.getLastRow(), CONFIG.maxReadRows);
  if (lastRow <= headerRow) return { name: name, rows: [] };

  var width = Math.min(sheet.getLastColumn(), 26);
  // ONE batched read of the whole populated range (header + data).
  var values = sheet.getRange(headerRow, 1, lastRow - headerRow + 1, width).getValues();

  var headers = values[0].map(normalizeHeader_);
  var expected = (CONFIG.headers[sheetKey] || []).map(normalizeHeader_);
  var missing = expected.filter(function (h) { return headers.indexOf(h) === -1; });
  if (missing.length) {
    throw error_('sheet_mismatch', 'Sheet "' + name + '" is missing expected columns: ' + missing.join(', '));
  }

  var indexByHeader = {};
  headers.forEach(function (h, i) { if (!(h in indexByHeader)) indexByHeader[h] = i; });

  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var raw = values[r];
    if (isEmptyRow_(raw)) continue; // skip blanks inside the used range
    rows.push({ sheetRow: headerRow + r + 1, cells: raw });
  }
  return { name: name, headers: headers, index: indexByHeader, rows: rows };
}

/** Raw 2D values (label-search sheets like Buxheti / goal plan). Read-only. */
function readGrid_(sheetName) {
  var sheet = getWorkbook_().getSheetByName(sheetName);
  if (!sheet) throw error_('sheet_mismatch', 'Sheet "' + sheetName + '" was not found in the workbook.');
  var lastRow = Math.min(sheet.getLastRow(), CONFIG.maxReadRows);
  var lastCol = Math.min(sheet.getLastColumn(), 26);
  if (lastRow < 1) return [];
  return sheet.getRange(1, 1, lastRow, lastCol).getValues();
}

function headerValue_(block, row, headerName) {
  var i = block.index[normalizeHeader_(headerName)];
  return i === undefined ? '' : row.cells[i];
}

function normalizeHeader_(value) {
  return String(value == null ? '' : value).toLowerCase().replace(/\s+/g, ' ').trim();
}

function isEmptyRow_(cells) {
  for (var i = 0; i < cells.length; i++) {
    if (cells[i] !== '' && cells[i] !== null && !isDateBlank_(cells[i])) return false;
  }
  return true;
}

function isDateBlank_(v) {
  return v instanceof Date && v.getTime() === Date.UTC(1899, 11, 30);
}

function error_(code, message) {
  var err = new Error(message);
  err.code = code;
  return err;
}
