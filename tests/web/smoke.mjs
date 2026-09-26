/**
 * Browser smoke test driven over the Chrome DevTools Protocol.
 *
 * Uses the Chromium that Playwright already downloaded and Node's built-in
 * WebSocket, so it adds no dependency. It walks every page, captures console
 * errors and failed requests, and asserts the failure modes unit tests cannot
 * see: a raw dictionary key rendered in the UI, an empty panel, a page stuck on
 * a skeleton, or an unhandled rejection.
 *
 * Usage: node tests/web/smoke.mjs [baseUrl]
 * Prerequisite: a dev server with mock data, e.g.
 *   VITE_DATA_SOURCE=mock npm run dev:web -- --port 5199
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = process.argv[2] ?? 'http://127.0.0.1:5199';
const PORT = 9333;
/** CI must fail when the browser is missing; a local run may skip. */
const REQUIRE_BROWSER = process.env.CI === 'true' || process.argv.includes('--require-browser');

function findChrome() {
  const cache = join(homedir(), 'Library/Caches/ms-playwright');
  if (!existsSync(cache)) return null;
  for (const build of readdirSync(cache)) {
    if (!build.startsWith('chromium-')) continue;
    for (const relative of [
      'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
      'chrome-linux/chrome',
    ]) {
      const candidate = join(cache, build, relative);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** Minimal CDP client: one socket, request ids, and an event listener. */
class Cdp {
  constructor(url) {
    this.socket = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.socket.addEventListener('open', () => resolve());
      this.socket.addEventListener('error', () => reject(new Error('CDP socket failed')));
    });
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(`${message.error.message} (${JSON.stringify(message.error.data ?? '')})`));
        else resolve(message.result);
        return;
      }
      if (message.method) this.events.push(message);
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Evaluate an expression in the page and return its JSON value. */
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(`evaluate failed: ${result.exceptionDetails.text} ${result.exceptionDetails.exception?.description ?? ''}`);
    }
    return result.result.value;
  }

  close() {
    this.socket.close();
  }
}

const failures = [];
const check = (name, condition, detail) => {
  if (condition) console.log(`ok   ${name}`);
  else {
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
};

/** Any string in the UI that looks like a dictionary key rather than copy. */
const RAW_KEY_PATTERN =
  /\b(?:accounts|analytics|business|carGoal|cashflow|clients|common|debt|detail|dialog|editor|errors|forecast|invoices|killSwitch|nav|palette|pending|planning|scope|search|settings|toast|transactions|type)\.[a-zA-Z][a-zA-Z0-9_]*\b/g;

async function main() {
  const chromePath = findChrome();
  if (!chromePath) {
    const message = 'No Chromium build found. Install one with: npx playwright install chromium';
    if (REQUIRE_BROWSER) throw new Error(message);
    console.warn(`${message}\nSkipping the browser smoke test.`);
    process.exit(0);
  }

  const profile = mkdtempSync(join(tmpdir(), 'finance-smoke-'));
  const chrome = spawn(
    chromePath,
    [
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let cdp;
  try {
    // Wait for the debugging endpoint to answer.
    let target = null;
    for (let attempt = 0; attempt < 50 && !target; attempt += 1) {
      await sleep(200);
      try {
        const response = await fetch(`http://127.0.0.1:${PORT}/json/list`);
        const targets = await response.json();
        target = targets.find((entry) => entry.type === 'page');
      } catch {
        // Not listening yet.
      }
    }
    if (!target) throw new Error('Chrome DevTools endpoint never became available.');

    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');

    console.log(`Browser smoke test against ${BASE}\n`);

    await cdp.send('Page.navigate', { url: BASE });
    // Mock reads are promise-based with a small delay; wait for real content.
    await cdp.waitForFunction(
      `!!document.querySelector('h1') && document.querySelector('main').innerText.length > 400 && !document.querySelector('main').innerText.includes('Loading')`,
      { timeout: 15_000 },
    );

    const navLabels = ['Overview', 'Transactions', 'Accounts', 'Business', 'Planning', 'Invoices', 'Settings'];

    for (const label of navLabels) {
      cdp.events.length = 0;
      const clicked = await cdp.evaluate(`(() => {
        const target = [...document.querySelectorAll('nav button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)});
        if (!target) return false;
        target.click();
        return true;
      })()`);
      check(`nav exposes "${label}"`, clicked === true, 'the button is not in the DOM');
      if (!clicked) continue;

      await cdp.waitForFunction(
        `(() => {
          const h1 = document.querySelector('h1');
          if (!h1) return false;
          const main = document.querySelector('main');
          return main && main.innerText.length > 200 && !main.innerText.includes('Loading');
        })()`,
        { timeout: 15_000 },
      );
      await sleep(350);

      const text = await cdp.evaluate(`document.querySelector('main').innerText`);
      const leaked = [...new Set(text.match(RAW_KEY_PATTERN) ?? [])];
      check(`${label}: no raw dictionary key in the UI`, leaked.length === 0, leaked.slice(0, 4).join(', '));
      check(`${label}: rendered real content`, text.length > 200, `${text.length} chars`);

      const consoleErrors = cdp.events
        .filter((event) => event.method === 'Runtime.exceptionThrown' || (event.method === 'Log.entryAdded' && event.params?.entry?.level === 'error'))
        .map((event) => event.params?.entry?.text ?? event.params?.exceptionDetails?.text ?? 'unknown');
      check(`${label}: no console error`, consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));

      const failedRequests = cdp.events
        .filter((event) => event.method === 'Network.loadingFailed' && !String(event.params?.errorText ?? '').includes('ERR_ABORTED'))
        .map((event) => event.params.errorText);
      check(`${label}: no failed request`, failedRequests.length === 0, failedRequests.slice(0, 2).join(', '));
    }

    // A write must round trip: create a transaction, then read it back.
    cdp.events.length = 0;
    await cdp.evaluate(`(() => {
      const add = [...document.querySelectorAll('header button')].find((b) => b.textContent.includes('Add transaction'));
      if (add) add.click();
    })()`);
    await cdp.waitForFunction(`!!document.querySelector('[role="dialog"]')`, { timeout: 8000 });
    const filled = await cdp.evaluate(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const setValue = (el, v) => {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        setter.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const byLabel = (text) => [...dialog.querySelectorAll('input')].find((i) => i.closest('label')?.textContent.trim().startsWith(text));
      const amount = byLabel('Amount');
      const description = byLabel('Description');
      if (!amount || !description) return false;
      setValue(amount, '31.25');
      setValue(description, 'Smoke test write');
      const save = [...dialog.querySelectorAll('button')].find((b) => b.textContent.includes('Save transaction'));
      if (!save) return false;
      save.click();
      return true;
    })()`);
    check('transaction editor accepts input and submits', filled === true);
    await cdp.waitForFunction(`!!document.querySelector('.toast')`, { timeout: 10_000 });
    await sleep(400);
    const detail = await cdp.evaluate(`document.querySelector('.modal.detail') ? document.querySelector('.modal.detail').innerText : ''`);
    check('the created transaction opens in the detail panel', detail.includes('Smoke test write'), detail.slice(0, 80));
    check('the detail panel shows a formatted amount', /€\s?31\.25/.test(detail), detail.slice(0, 120));
    check('the detail panel shows its audit history', detail.includes('create'), 'no audit entry rendered');
    check('the detail panel offers a void, not a delete', detail.includes('Void') && !/\bDelete\b/.test(detail));

    // The receipt attach must be a Drive reference, never a raw file upload.
    const receiptForm = await cdp.evaluate(`(() => {
      const form = document.querySelector('.receipt-attach');
      if (!form) return { present: false };
      return { present: true, hasFileInput: !!form.querySelector('input[type=file]'), text: form.innerText };
    })()`);
    check('receipt attach asks for a Drive reference', receiptForm.present && receiptForm.hasFileInput === false, JSON.stringify(receiptForm).slice(0, 120));

    // A forged Drive id must be rejected before any request is made.
    await cdp.evaluate(`(() => {
      const input = document.querySelector('.receipt-attach input');
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set;
      setter.call(input, 'not-a-drive-id');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.closest('form').requestSubmit();
    })()`);
    await sleep(300);
    const errorText = await cdp.evaluate(`document.querySelector('.form-error') ? document.querySelector('.form-error').textContent : ''`);
    check('a malformed Drive reference is refused client-side', errorText.length > 0, errorText.slice(0, 80));
  } finally {
    cdp?.close();
    chrome.kill('SIGKILL');
    rmSync(profile, { recursive: true, force: true });
  }

  console.log('');
  if (failures.length) {
    console.error(`${failures.length} browser check(s) failed.`);
    process.exit(1);
  }
  console.log('All browser checks passed.');
}

/** Poll a page predicate until it holds or the timeout expires. */
Cdp.prototype.waitForFunction = async function waitForFunction(expression, { timeout = 10_000 } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      if ((await this.evaluate(`!!(${expression})`)) === true) return true;
      lastError = '';
    } catch (error) {
      lastError = String(error.message ?? error);
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for: ${expression}${lastError ? ` (last error: ${lastError})` : ''}`);
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
