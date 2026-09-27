#!/usr/bin/env node
/**
 * One-time migration: Google Sheets (through the existing Apps Script API) → Supabase.
 *
 *   npm run supabase:import:dry   # reads + validates + reports, writes nothing
 *   npm run supabase:import       # imports
 *
 * Rules that protect the money:
 *
 *   • Accounts are imported as a BALANCE SNAPSHOT. History is imported as
 *     transaction rows only and is never replayed onto those balances, so no
 *     amount is double counted. Only transactions created after cutover move a
 *     balance (see supabase/migrations/…_finance_backend.sql).
 *   • The import is an upsert keyed on (kind, id), so it is restartable: a failed
 *     or interrupted run can simply be repeated.
 *   • Ids, syncVersion, legacy flags, source row order and timestamps are
 *     preserved, so the imported data is indistinguishable from what the Sheets
 *     backend returned at import time.
 *   • A re-run after cutover would overwrite newer Supabase writes with the older
 *     Sheets snapshot, so it refuses to run without --force.
 *
 * It reads the Apps Script READ endpoints (already normalised and validated)
 * rather than raw workbook tabs.
 */
import process from 'node:process';
import { projectRow } from '../../api/_lib/entity-row.ts';

const required = ['APPS_SCRIPT_URL', 'APPS_SCRIPT_API_TOKEN', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) {
  console.error(`[supabase:import] Missing ${missing.join(', ')}. Export them (or load your secret manager) first.`);
  process.exit(1);
}

const appsScriptUrl = process.env.APPS_SCRIPT_URL.replace(/\?.*$/, '');
const token = process.env.APPS_SCRIPT_API_TOKEN;
const supabaseUrl = process.env.SUPABASE_URL.replace(/\/$/, '');
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const dryRun = process.argv.includes('--dry-run');
const force = process.argv.includes('--force');

/** Kinds whose Sheets order is the user-visible order. */
const ORDERED_KINDS = new Set(['account', 'pending', 'debt', 'client', 'recurring']);
/** Apps Script caps getAuditLog at 200 rows and offers no offset. */
const AUDIT_IMPORT_LIMIT = 200;
const BATCH = 200;

const headers = {
  apikey: serviceKey,
  Authorization: `Bearer ${serviceKey}`,
  Accept: 'application/json',
  'Content-Type': 'application/json',
};

async function appsRead(action, params = {}) {
  const response = await fetch(appsScriptUrl, {
    method: 'POST',
    redirect: 'follow',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, token, params }),
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`${action} returned a non-JSON response (HTTP ${response.status})`);
  }
  if (!response.ok || !body?.ok) throw new Error(`${action} failed: ${body?.error?.code ?? response.status}`);
  return body.data;
}

async function paged(action, pageSize = 200) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const result = await appsRead(action, { page: String(page), pageSize: String(pageSize) });
    const batch = result?.items ?? [];
    items.push(...batch);
    const total = Number(result?.total ?? items.length);
    if (items.length >= total || batch.length < pageSize) return items;
  }
}

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

/**
 * Structural validation before anything is written.
 *
 * The Apps Script reads are already domain-validated, so this only checks that
 * every row can be stored and read back: an id, no non-finite money, and the
 * few fields the projected columns come from.
 */
function validate(kind, data) {
  const problems = [];
  if (!data || typeof data !== 'object') return [`${kind}: not an object`];
  if (kind !== 'budget' && kind !== 'car-goal' && kind !== 'settings' && !String(data.id ?? '').trim()) {
    problems.push(`${kind}: missing id`);
  }
  for (const field of ['balanceCents', 'amountCents', 'totalCents', 'amountPaidCents', 'remainingCents', 'originalAmountCents', 'limitCents', 'spentCents', 'minimumPaymentCents', 'targetCents', 'currentCents', 'protectedReserveCents']) {
    if (data[field] !== undefined && !isFiniteNumber(Number(data[field]))) problems.push(`${kind} ${data.id}: ${field} is not a finite number`);
  }
  if (kind === 'transaction' && data.date !== undefined && !/^\d{4}-\d{2}-\d{2}/.test(String(data.date))) {
    problems.push(`transaction ${data.id}: date is not an ISO date (${data.date})`);
  }
  if (kind === 'transaction' && isFiniteNumber(Number(data.amount)) && Math.abs(Number(data.amount)) > 100_000_000) {
    problems.push(`transaction ${data.id}: amount is out of range`);
  }
  return problems;
}

function rowsFor(kind, items) {
  return items.map((item, index) => {
    const options = ORDERED_KINDS.has(kind) ? { position: index } : {};
    return projectRow(kind, item, options);
  });
}

async function upsertRows(kind, rows) {
  for (let start = 0; start < rows.length; start += BATCH) {
    const batch = rows.slice(start, start + BATCH);
    const response = await fetch(`${supabaseUrl}/rest/v1/finance_entities?on_conflict=kind,id`, {
      method: 'POST',
      headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(batch),
    });
    if (!response.ok) throw new Error(`${kind} upsert failed (HTTP ${response.status}): ${await response.text()}`);
  }
}

async function countKind(kind) {
  const response = await fetch(`${supabaseUrl}/rest/v1/finance_entities?select=id&kind=eq.${encodeURIComponent(kind)}`, {
    headers: { ...headers, Prefer: 'count=exact', Range: '0-0' },
  });
  if (!response.ok) throw new Error(`count ${kind} failed (HTTP ${response.status})`);
  const range = response.headers.get('content-range') ?? '0/0';
  return Number(range.split('/')[1] ?? 0);
}

async function readMarker() {
  try {
    const response = await fetch(`${supabaseUrl}/rest/v1/finance_meta?select=value&key=eq.${encodeURIComponent('migration:google-sheets')}&limit=1`, { headers });
    if (!response.ok) return null;
    const rows = await response.json();
    return rows?.[0]?.value ?? null;
  } catch {
    // An unreachable project is not fatal here: the dry run still validates the
    // source data, and a real import fails loudly on the first write.
    return null;
  }
}

async function writeMarker(counts) {
  const response = await fetch(`${supabaseUrl}/rest/v1/finance_meta?on_conflict=key`, {
    method: 'POST',
    headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify([{ key: 'migration:google-sheets', value: { importedAt: new Date().toISOString(), source: 'apps-script', counts }, updated_at: new Date().toISOString() }]),
  });
  if (!response.ok) throw new Error(`migration marker write failed (HTTP ${response.status}): ${await response.text()}`);
}

const marker = await readMarker();
if (marker && !dryRun && !force) {
  console.error('[supabase:import] This database already holds an import:', marker.importedAt ?? '(no timestamp)');
  console.error('[supabase:import] Re-importing would overwrite newer Supabase rows with the older Sheets snapshot.');
  console.error('[supabase:import] If that is what you want, re-run with --force. Otherwise run the verification instead.');
  process.exit(3);
}

console.log(`[supabase:import] Reading the normalised Sheets data through Apps Script${dryRun ? ' (dry run)' : ''}…`);
const [transactions, accounts, pending, debts, budget, carGoal, clients, invoices, recurring, settings, audit] = await Promise.all([
  paged('getTransactions'),
  appsRead('getAccounts').then((data) => data?.items ?? []),
  appsRead('getPendingPayments').then((data) => data?.items ?? []),
  appsRead('getDebts').then((data) => data?.items ?? []),
  appsRead('getBudget'),
  appsRead('getCarGoal'),
  appsRead('getClients').then((data) => data?.items ?? []),
  paged('getInvoices'),
  appsRead('getRecurring').then((data) => data?.items ?? []),
  appsRead('getSettings'),
  appsRead('getAuditLog', { limit: String(AUDIT_IMPORT_LIMIT) }).then((data) => data?.items ?? []),
]);

const groups = {
  transaction: rowsFor('transaction', transactions),
  account: rowsFor('account', accounts),
  pending: rowsFor('pending', pending),
  debt: rowsFor('debt', debts),
  budget: rowsFor('budget', [budget]),
  'car-goal': rowsFor('car-goal', [carGoal]),
  client: rowsFor('client', clients),
  invoice: rowsFor('invoice', invoices),
  recurring: rowsFor('recurring', recurring),
  settings: rowsFor('settings', [settings]),
  audit: rowsFor('audit', audit),
};

const problems = [];
for (const [kind, rows] of Object.entries(groups)) {
  for (const row of rows) problems.push(...validate(kind, row.data));
}
if (problems.length) {
  console.error(`[supabase:import] Refusing to import: ${problems.length} row(s) failed validation.`);
  for (const problem of problems.slice(0, 20)) console.error(`  • ${problem}`);
  if (problems.length > 20) console.error(`  … and ${problems.length - 20} more`);
  process.exit(2);
}

const sourceCounts = Object.fromEntries(Object.entries(groups).map(([kind, rows]) => [kind, rows.length]));
console.table(sourceCounts);

const totalBalanceCents = accounts.reduce((sum, account) => sum + Math.round(Number(account?.balanceCents) || 0), 0);
console.log(`[supabase:import] Account balances are imported as a snapshot totalling ${totalBalanceCents} cents across ${accounts.length} accounts.`);
console.log('[supabase:import] Transaction history is imported as rows only — balances are NOT replayed onto the snapshot.');
if (audit.length >= AUDIT_IMPORT_LIMIT) {
  console.log(`[supabase:import] Note: only the most recent ${AUDIT_IMPORT_LIMIT} audit entries could be read (the Sheets read action caps at 200). Older audit history stays in Sheets.`);
}

if (dryRun) {
  const target = {};
  for (const kind of Object.keys(groups)) target[kind] = await countKind(kind).catch(() => 0);
  console.table(target);
  console.log('[supabase:import] Dry run complete. Nothing was written.');
  process.exit(0);
}

for (const [kind, rows] of Object.entries(groups)) {
  await upsertRows(kind, rows);
  console.log(`[supabase:import] ${kind}: ${rows.length} row(s) upserted`);
}

const targetCounts = {};
for (const kind of Object.keys(groups)) targetCounts[kind] = await countKind(kind);
const mismatches = Object.entries(sourceCounts).filter(([kind, count]) => targetCounts[kind] < count);
console.table(targetCounts);
if (mismatches.length) {
  console.error('[supabase:import] Import incomplete:', mismatches.map(([kind, count]) => `${kind} ${targetCounts[kind]}/${count}`).join(', '));
  process.exit(2);
}

await writeMarker(targetCounts);
console.log('[supabase:import] Import complete. Next: npm run supabase:verify');
