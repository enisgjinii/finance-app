/**
 * Web bundle-size regression guard.
 *
 * Runs after `npm run build:web` against `apps/web/dist`. It measures the two
 * numbers that actually matter:
 *
 *   • INITIAL  — the JS the browser must download, parse and execute before the
 *     first paint (the entry module plus every `modulepreload` in index.html).
 *   • TOTAL    — all emitted JS, across every lazily-loaded route/overlay chunk.
 *
 * It also asserts a MINIMUM number of chunks, which is the cheap, robust way to
 * guarantee route-level code splitting was not silently collapsed back into one
 * mega-bundle (the failure mode this whole check exists to prevent).
 *
 * Budgets are the achieved size plus a small, deliberate margin: low enough to
 * catch a real regression, high enough not to fail on harmless churn. The initial
 * payload is dominated by first-paint libraries React Query, framer-motion and the
 * finance engine genuinely need on the Dashboard; going far below it would mean
 * shipping the dashboard without its data layer or animation shell, which we
 * consider a UX regression, not a win. See docs/deployment.md for the recorded
 * baseline and rationale.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const distDir = join(repoRoot, 'apps/web/dist');
const assetsDir = join(distDir, 'assets');
const indexHtml = join(distDir, 'index.html');

const KB = 1024;
const INITIAL_BUDGET_KB = Number(process.env.BUNDLE_INITIAL_BUDGET_KB ?? 205);
const TOTAL_BUDGET_KB = Number(process.env.BUNDLE_TOTAL_BUDGET_KB ?? 240);
const MIN_CHUNKS = Number(process.env.BUNDLE_MIN_CHUNKS ?? 10);

function gzipKb(file) {
  return gzipSync(readFileSync(file)).length / KB;
}

if (!existsSync(indexHtml) || !existsSync(assetsDir)) {
  console.error('apps/web/dist is missing. Run `npm run build:web` before `check:bundle-size`.');
  process.exit(1);
}

const files = readdirSync(assetsDir).filter((name) => name.endsWith('.js'));
const sizeByBase = new Map(files.map((name) => [name, gzipKb(join(assetsDir, name))]));

// The initial critical set is exactly what index.html loads eagerly: the entry
// <script type="module"> plus any <link rel="modulepreload"> for static deps.
const html = readFileSync(indexHtml, 'utf8');
const initialHrefs = [
  ...[...html.matchAll(/<script[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]),
  ...[...html.matchAll(/<link[^>]*\brel="modulepreload"[^>]*\bhref="([^"]+)"/g)].map((m) => m[1]),
];
const initialNames = new Set(initialHrefs.map((href) => href.split('/').pop()).filter(Boolean));

let initialKb = 0;
for (const name of initialNames) {
  const size = sizeByBase.get(name);
  if (size === undefined) {
    console.error(`index.html references ${name} which is not present in assets/. The build is inconsistent.`);
    process.exit(1);
  }
  initialKb += size;
}
const totalKb = [...sizeByBase.values()].reduce((sum, size) => sum + size, 0);

const problems = [];
if (files.length < MIN_CHUNKS) {
  problems.push(`only ${files.length} JS chunk(s); expected at least ${MIN_CHUNKS} (route code-splitting looks collapsed).`);
}
if (initialKb > INITIAL_BUDGET_KB) {
  problems.push(`initial JS is ${initialKb.toFixed(1)} KB gzip, over the ${INITIAL_BUDGET_KB} KB budget.`);
}
if (totalKb > TOTAL_BUDGET_KB) {
  problems.push(`total JS is ${totalKb.toFixed(1)} KB gzip, over the ${TOTAL_BUDGET_KB} KB budget.`);
}

console.log(`bundle: ${files.length} chunks, initial ${initialKb.toFixed(1)} KB gzip (budget ${INITIAL_BUDGET_KB}), total ${totalKb.toFixed(1)} KB gzip (budget ${TOTAL_BUDGET_KB}).`);

if (problems.length) {
  for (const problem of problems) console.error(`:: ${problem}`);
  process.exit(1);
}
console.log('bundle size within budget.');
