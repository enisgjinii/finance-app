#!/usr/bin/env node
/**
 * Migration gate: compare the Sheets backend (the source of truth until cutover)
 * with Supabase, and refuse to declare parity unless every compared figure
 * matches exactly.
 *
 *   npm run supabase:verify
 *
 * Exit codes: 0 parity, 1 mismatch, 2 setup/connection failure.
 *
 * All money is compared as INTEGER CENTS, per account and per currency, never
 * as a formatted string or a float. Counts are compared per entity kind. The
 * dashboard-level figures are recomputed from each side's own transaction rows
 * with the same finance-engine helpers the gateway uses, so the comparison
 * measures the DATA, not two different formulas.
 *
 * This script never writes to either backend and never switches the production
 * backend. Cutting over is a deliberate, separate step (see
 * docs/supabase-migration.md).
 */
import process from 'node:process';
import {
  calculateAverageMonthlyIncome,
  calculateMonthlyIncome,
  calculateMonthlySpending,
  calculatePendingByCurrency,
  calculateTotalBalance,
  calculateYearToDate,
  isOpenStatus,
  monthOf,
  toCents,
} from '../../packages/finance-engine/src/index.ts';

const required = ['APPS_SCRIPT_URL', 'APPS_SCRIPT_API_TOKEN', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) {
  console.error(`[supabase:verify] Missing ${missing.join(', ')}.`);
  process.exit(2);
}

const appsScriptUrl = process.env.APPS_SCRIPT_URL.replace(/\?.*$/, '');
const token = process.env.APPS_SCRIPT_API_TOKEN;
const supabaseUrl = process.env.SUPABASE_URL.replace(/\/$/, '');
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const PAGE = 1000;

const restHeaders = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, Accept: 'application/json' };

/* ─────────────────────────── sources ─────────────────────────── */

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

async function appsPaged(action) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const result = await appsRead(action, { page: String(page), pageSize: String(PAGE) });
    const batch = result?.items ?? [];
    items.push(...batch);
    if (items.length >= Number(result?.total ?? items.length) || batch.length < PAGE) return items;
  }
}

/** Every `data` document of one kind, straight from PostgREST. */
async function supabaseEntities(kind) {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const url = `${supabaseUrl}/rest/v1/finance_entities?select=data&kind=eq.${encodeURIComponent(kind)}&order=id.asc&limit=${PAGE}&offset=${offset}`;
    const response = await fetch(url, { headers: restHeaders });
    if (!response.ok) throw new Error(`reading ${kind} from Supabase failed (HTTP ${response.status}): ${await response.text()}`);
    const rows = await response.json();
    out.push(...(rows ?? []).map((row) => row.data));
    if (!Array.isArray(rows) || rows.length < PAGE) return out;
  }
}

async function supabaseSingleton(kind) {
  const url = `${supabaseUrl}/rest/v1/finance_entities?select=data&kind=eq.${encodeURIComponent(kind)}&id=eq.singleton&limit=1`;
  const response = await fetch(url, { headers: restHeaders });
  if (!response.ok) throw new Error(`reading ${kind} from Supabase failed (HTTP ${response.status}): ${await response.text()}`);
  const rows = await response.json();
  return rows?.[0]?.data ?? null;
}

/* ─────────────────────────── comparison ─────────────────────────── */

const cents = (value) => Math.round(Number(value) || 0);
const results = [];
let failures = 0;

function compare(label, expected, actual, note) {
  const matches = expected === actual;
  if (!matches) failures += 1;
  results.push({ check: label, sheets: expected, supabase: actual, result: matches ? 'ok' : 'MISMATCH', ...(note ? { note } : {}) });
}

function info(label, sheets, supabase) {
  results.push({ check: label, sheets, supabase, result: 'info' });
}

const today = new Date().toISOString().slice(0, 10);
const month = today.slice(0, 7);

/** Both sides must answer before a comparison means anything. */
async function preflight() {
  try {
    await appsRead('getAccounts');
  } catch (error) {
    console.error(`[supabase:verify] The Apps Script backend is not answering: ${error.message}`);
    process.exit(2);
  }
  try {
    const response = await fetch(`${supabaseUrl}/rest/v1/finance_meta?select=key&limit=1`, { headers: restHeaders });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
  } catch (error) {
    console.error(`[supabase:verify] Supabase is not answering: ${error.message}`);
    console.error('[supabase:verify] Check SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY, and that supabase db push has been applied.');
    process.exit(2);
  }
}

await preflight();

console.log('[supabase:verify] Reading both backends…');
const [sheetTransactions, sheetAccounts, sheetPending, sheetDebts, sheetClients, sheetInvoices, sheetRecurring, sheetBudget, sheetCarGoal, sheetSettings] =
  await Promise.all([
    appsPaged('getTransactions'),
    appsRead('getAccounts').then((data) => data?.items ?? []),
    appsRead('getPendingPayments').then((data) => data?.items ?? []),
    appsRead('getDebts').then((data) => data?.items ?? []),
    appsRead('getClients').then((data) => data?.items ?? []),
    appsPaged('getInvoices'),
    appsRead('getRecurring').then((data) => data?.items ?? []),
    appsRead('getBudget'),
    appsRead('getCarGoal'),
    appsRead('getSettings'),
  ]);

const [dbTransactions, dbAccounts, dbPending, dbDebts, dbClients, dbInvoices, dbRecurring, dbBudget, dbCarGoal, dbSettings] = await Promise.all([
  supabaseEntities('transaction'),
  supabaseEntities('account'),
  supabaseEntities('pending'),
  supabaseEntities('debt'),
  supabaseEntities('client'),
  supabaseEntities('invoice'),
  supabaseEntities('recurring'),
  supabaseSingleton('budget'),
  supabaseSingleton('car-goal'),
  supabaseSingleton('settings'),
]);

/* counts */
compare('transaction count', sheetTransactions.length, dbTransactions.length);
compare('account count', sheetAccounts.length, dbAccounts.length);
compare('pending payment count', sheetPending.length, dbPending.length);
compare('debt count', sheetDebts.length, dbDebts.length);
compare('client count', sheetClients.length, dbClients.length);
compare('invoice count', sheetInvoices.length, dbInvoices.length);
compare('recurring rule count', sheetRecurring.length, dbRecurring.length);

/* account balances, per account and currency */
const balanceOf = (rows) => {
  const out = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.name, row.currency]);
    out.set(key, cents(row.balanceCents));
  }
  return out;
};
const sheetBalances = balanceOf(sheetAccounts);
const dbBalances = balanceOf(dbAccounts);
for (const key of new Set([...sheetBalances.keys(), ...dbBalances.keys()])) {
  const [name, currency] = JSON.parse(key);
  compare(`balance · ${name} (${currency})`, sheetBalances.get(key) ?? 'missing', dbBalances.get(key) ?? 'missing');
}

/* pending + debts + invoices totals, in cents */
const sumBy = (rows, pick) => rows.reduce((sum, row) => sum + cents(pick(row)), 0);
compare('pending total (EUR)', sumBy(sheetPending, (row) => row.amountCents), sumBy(dbPending, (row) => row.amountCents));
compare('pending open total (EUR)', sumBy(sheetPending.filter((row) => isOpenStatus(row.status)), (row) => row.amountCents), sumBy(dbPending.filter((row) => isOpenStatus(row.status)), (row) => row.amountCents));
compare('debt remaining total (EUR)', sumBy(sheetDebts, (row) => row.remainingAmountCents), sumBy(dbDebts, (row) => row.remainingAmountCents));
compare('debt original total (EUR)', sumBy(sheetDebts, (row) => row.originalAmountCents), sumBy(dbDebts, (row) => row.originalAmountCents));
compare('invoice billed total (EUR)', sumBy(sheetInvoices, (row) => row.totalCents), sumBy(dbInvoices, (row) => row.totalCents));
compare('invoice paid total (EUR)', sumBy(sheetInvoices, (row) => row.amountPaidCents), sumBy(dbInvoices, (row) => row.amountPaidCents));
compare('invoice outstanding total (EUR)', sumBy(sheetInvoices, (row) => row.remainingCents), sumBy(dbInvoices, (row) => row.remainingCents));
compare('pending by currency', JSON.stringify(calculatePendingByCurrency(sheetPending)), JSON.stringify(calculatePendingByCurrency(dbPending)));

/* budget + car goal + settings */
compare('budget protected reserve (EUR)', cents(sheetBudget?.protectedReserveCents), cents(dbBudget?.protectedReserveCents));
compare('budget category count', (sheetBudget?.categories ?? []).length, (dbBudget?.categories ?? []).length);
const sheetLimits = (sheetBudget?.categories ?? []).map((row) => `${row.name}=${cents(row.limitCents)}`).sort();
const dbLimits = (dbBudget?.categories ?? []).map((row) => `${row.name}=${cents(row.limitCents)}`).sort();
compare('budget category limits', sheetLimits.join(', '), dbLimits.join(', '));
info('budget spending (EUR)', (sheetBudget?.categories ?? []).reduce((sum, row) => sum + cents(row.spentCents), 0), (dbBudget?.categories ?? []).reduce((sum, row) => sum + cents(row.spentCents), 0));
compare('car goal target (EUR)', cents(sheetCarGoal?.targetCents), cents(dbCarGoal?.targetCents));
compare('car goal current (EUR)', cents(sheetCarGoal?.currentCents), cents(dbCarGoal?.currentCents));
compare('car goal minimum monthly (EUR)', cents(sheetCarGoal?.minimumMonthlyCents), cents(dbCarGoal?.minimumMonthlyCents));
for (const field of ['invoicePrefix', 'invoiceNextNumber', 'defaultCurrency', 'defaultInvoiceDueDays', 'defaultTaxRateBasisPoints', 'accountantMonthlyCents', 'pensionReservePercent', 'taxReservePercent', 'locale', 'businessName', 'ownerName', 'driveReceiptFolderId']) {
  compare(`settings · ${field}`, String(sheetSettings?.[field] ?? ''), String(dbSettings?.[field] ?? ''));
}

/* dashboard-level figures, recomputed from each side's own rows */
const totalBalance = (rows) => JSON.stringify(calculateTotalBalance(rows));
compare('dashboard · total balance', totalBalance(sheetAccounts), totalBalance(dbAccounts));
const ledger = (rows) => ({
  incomeMonth: calculateMonthlyIncome(rows, month, 'EUR'),
  spendingMonth: calculateMonthlySpending(rows, month, 'EUR'),
  ytd: calculateYearToDate(rows, today.slice(0, 4), 'EUR').incomeCents,
  average6: calculateAverageMonthlyIncome(rows, month, 6, 'EUR'),
});
const sheetLedger = ledger(sheetTransactions);
const dbLedger = ledger(dbTransactions);
for (const field of ['incomeMonth', 'spendingMonth', 'ytd', 'average6']) {
  compare(`dashboard · ${field} (EUR cents)`, sheetLedger[field], dbLedger[field]);
}
compare('dashboard · ledger months in range', sheetTransactions.filter((row) => monthOf(row.date) === month).length, dbTransactions.filter((row) => monthOf(row.date) === month).length);

console.table(results);
const mismatches = results.filter((row) => row.result === 'MISMATCH');
if (mismatches.length) {
  console.error(`[supabase:verify] FAILED — ${mismatches.length} of ${results.length} checks differ:`);
  for (const row of mismatches) console.error(`  • ${row.check}: sheets=${row.sheets} supabase=${row.supabase}`);
  console.error('[supabase:verify] Do NOT switch FINANCE_DATA_BACKEND. Re-run the import, then verify again.');
  process.exit(1);
}
console.log(`[supabase:verify] OK — ${results.length} checks match between Google Sheets and Supabase.`);
console.log('[supabase:verify] It is now safe to set FINANCE_DATA_BACKEND=supabase on the deployment.');
