import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const scriptDir = resolve(here, '../../google-apps-script');

/* ─────────────────────────── in-memory Sheets fake ─────────────────────────── */

/**
 * A minimal but faithful Google Sheets fake: values, display values, ranges and
 * a last-used-range. Display formatting is configurable so the parsers are
 * tested against the locale quirks the real workbook actually contains.
 */
export class FakeSheet {
  constructor(name, displayLocale = 'en') {
    this.name = name;
    this.displayLocale = displayLocale;
    this.cells = new Map(); // "r,c" -> raw value
    this.frozenRows = 0;
  }

  key(row, col) {
    return `${row},${col}`;
  }

  getValue(row, col) {
    return this.cells.has(this.key(row, col)) ? this.cells.get(this.key(row, col)) : '';
  }

  setValue(row, col, value) {
    this.cells.set(this.key(row, col), value);
  }

  set(row, col, value) {
    this.setValue(row, col, value);
  }

  display(value) {
    if (value === '' || value === null || value === undefined) return '';
    if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
    if (typeof value === 'number') {
      if (this.displayLocale === 'al') {
        return value.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      }
      return String(value);
    }
    if (value instanceof Date) return value.toISOString();
    return String(value);
  }

  getMaxRows() {
    return Math.max(1000, this.lastRow() + 50);
  }

  getMaxColumns() {
    return Math.max(26, this.lastCol() + 5);
  }

  getLastColumn() {
    return this.lastCol();
  }

  getLastRow() {
    return this.lastRow();
  }

  lastRow() {
    let max = 0;
    for (const key of this.cells.keys()) {
      const row = Number(key.split(',')[0]);
      if (row > max) max = row;
    }
    return max;
  }

  lastCol() {
    let max = 0;
    for (const key of this.cells.keys()) {
      const col = Number(key.split(',')[1]);
      if (col > max) max = col;
    }
    return max;
  }

  getRange(row, column, numRows = 1, numColumns = 1) {
    const sheet = this;
    const readValues = () => {
      const out = [];
      for (let r = 0; r < numRows; r += 1) {
        const line = [];
        for (let c = 0; c < numColumns; c += 1) line.push(sheet.getValue(row + r, column + c));
        out.push(line);
      }
      return out;
    };
    return {
      getValues: readValues,
      getDisplayValues: () => readValues().map((line) => line.map((v) => sheet.display(v))),
      setValue: (value: unknown) => {
        for (let r = 0; r < numRows; r += 1) {
          for (let c = 0; c < numColumns; c += 1) sheet.setValue(row + r, column + c, value);
        }
        return this;
      },
      setValues: (values: unknown[][]) => {
        values.forEach((line, r) => line.forEach((value, c) => sheet.setValue(row + r, column + c, value)));
        return this;
      },
      setFrozenRows: (n: number) => {
        sheet.frozenRows = n;
        return this;
      },
    };
  }

  setFrozenRows(n: number) {
    this.frozenRows = n;
    return this;
  }

  appendRow(values) {
    const row = this.lastRow() + 1;
    values.forEach((value, index) => this.setValue(row, index + 1, value));
    return this;
  }

  /** Build a sheet from a header row plus data rows. */
  static fromRows(name, rows, displayLocale = 'en') {
    const sheet = new FakeSheet(name, displayLocale);
    rows.forEach((line, r) => line.forEach((value, c) => sheet.setValue(r + 1, c + 1, value)));
    return sheet;
  }
}

export class FakeSpreadsheet {
  constructor(sheets) {
    this.sheets = new Map();
    for (const sheet of sheets) this.sheets.set(sheet.name, sheet);
    this.inserted = [];
  }

  getSheetByName(name) {
    return this.sheets.get(name) ?? null;
  }

  insertSheet(name) {
    const sheet = new FakeSheet(name);
    this.sheets.set(name, sheet);
    this.inserted.push(name);
    return sheet;
  }

  getSheets() {
    return [...this.sheets.values()];
  }
}

/* ─────────────────────────── harness ─────────────────────────── */

export type AppsScriptHarness = {
  context: Record<string, unknown>;
  spreadsheet: FakeSpreadsheet;
  properties: Map<string, string>;
  cache: Map<string, string>;
  /** Read the JSON body of a `ContentService` result. */
  payload<T = Record<string, unknown>>(): T;
  /** POST-shaped request through the real doPost router. */
  post(body: Record<string, unknown>): Record<string, unknown>;
  /** GET-shaped request through the real doGet router. */
  get(params: Record<string, string>): Record<string, unknown>;
  /** Wait for the lock counter to settle (fake lock is synchronous). */
  locks: () => { acquired: number; released: number };
};

/**
 * Load the ACTUAL google-apps-script sources into a sandbox with Apps Script
 * globals stubbed. Tests therefore exercise the deployed code, not a copy.
 */
export function createHarness(options: { sheets?: FakeSheet[]; properties?: Record<string, string>; token?: string; timezone?: string; lockWaitFails?: boolean; driveFiles?: Record<string, { name: string; mimeType: string; size: number }> } = {}): AppsScriptHarness {
  const spreadsheet = new FakeSpreadsheet(options.sheets ?? []);
  const properties = new Map<string, string>(Object.entries({ SPREADSHEET_ID: 'sheet-1', API_TOKEN: 'test-token', ...options.properties }));
  const cache = new Map<string, string>();
  const lockState = { acquired: 0, released: 0 };
  const created = { payload: null as unknown };
  const uuidCounter = { n: 0 };
  const drive = new Map<string, { name: string; mimeType: string; size: number }>(
    Object.entries(options.driveFiles ?? { '1MockReceipt0000000000000001': { name: 'receipt.pdf', mimeType: 'application/pdf', size: 12_345 } }),
  );

  const context: Record<string, unknown> = {
    console,
    Date,
    Math,
    JSON,
    String,
    Number,
    Array,
    Object,
    isFinite,
    isNaN,
    parseInt,
    parseFloat,
    Error,
    SpreadsheetApp: {
      openById: (id: string) => {
        if (id !== properties.get('SPREADSHEET_ID')) throw new Error('Unknown spreadsheet id');
        return spreadsheet;
      },
      getActiveSpreadsheet: () => spreadsheet,
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k: string) => (properties.has(k) ? properties.get(k) : null),
        setProperty: (k: string, v: string) => void properties.set(k, String(v)),
        deleteProperty: (k: string) => void properties.delete(k),
      }),
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: (ms: number) => {
          lockState.acquired += 1;
          if (options.lockWaitFails) {
            const err = new Error('Lock timeout');
            throw err;
          }
          void ms;
        },
        hasLock: () => true,
        releaseLock: () => {
          lockState.released += 1;
        },
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k: string) => (cache.has(k) ? cache.get(k) : null),
        put: (k: string, v: string) => void cache.set(k, v),
        removeAll: (keys: string[]) => keys.forEach((k) => cache.delete(k)),
      }),
    },
    Utilities: {
      getUuid: () => {
        uuidCounter.n += 1;
        return `uuid-${String(uuidCounter.n).padStart(8, '0')}-0000-4000-8000-000000000000`;
      },
      formatDate: (date: Date, _tz: string, pattern: string) => {
        const y = date.getUTCFullYear();
        const m = String(date.getUTCMonth() + 1).padStart(2, '0');
        const d = String(date.getUTCDate()).padStart(2, '0');
        if (pattern === 'yyyy-MM') return `${y}-${m}`;
        if (pattern === 'yyyy-MM-dd') return `${y}-${m}-${d}`;
        return `${y}-${m}-${d}`;
      },
    },
    Session: { getScriptTimeZone: () => options.timezone ?? 'Europe/Belgrade' },
    /**
     * Drive fake. Files are declared by the test as `{ name, mimeType, size }`.
     * An unknown id throws exactly like DriveApp does for a missing file, so
     * the real error path is exercised.
     */
    DriveApp: {
      getFileById: (id: string) => {
        const file = drive.get(id);
        if (!file) throw new Error(`File not found: ${id}`);
        return {
          getId: () => id,
          getName: () => file.name,
          getMimeType: () => file.mimeType,
          getSize: () => file.size,
        };
      },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text: string) => {
        created.payload = text;
        return {
          setMimeType: () => ({ getContent: () => text, toString: () => text }),
        };
      },
    },
    Logger: { log: () => undefined },
  };

  const sandbox = vm.createContext(context);
  for (const file of ['Lib.gs', 'Code.gs']) {
    const source = readFileSync(resolve(scriptDir, file), 'utf8');
    vm.runInContext(`${source}\n;__loaded = true;`, sandbox, { filename: file });
  }
  if (sandbox.__loaded !== true) throw new Error('Apps Script sources did not load');

  const token = options.token ?? 'test-token';
  const call = (invoke: (sandbox: Record<string, unknown>) => unknown): Record<string, unknown> => {
    created.payload = null;
    invoke(sandbox);
    const text = created.payload as string | null;
    if (text === null) throw new Error('The router produced no response');
    return JSON.parse(text) as Record<string, unknown>;
  };

  return {
    context: sandbox,
    spreadsheet,
    properties,
    cache,
    payload: <T,>() => JSON.parse(String(created.payload)) as T,
    post: (body) => call((s) => (s.doPost as (e: unknown) => unknown)({ postData: { contents: JSON.stringify({ ...body, token }) } })),
    get: (params) => call((s) => (s.doGet as (e: unknown) => unknown)({ parameter: { ...params, token } })),
    locks: () => ({ ...lockState }),
  };
}

/** App-managed sheet rows for the harness, seeded from the SHEETS definition. */
export const appSheetRows = (sandbox: Record<string, unknown>, key: string): string[] => {
  const SHEETS = sandbox.SHEETS as Record<string, { name: string; headers: string[] }>;
  return SHEETS[key].headers;
};
