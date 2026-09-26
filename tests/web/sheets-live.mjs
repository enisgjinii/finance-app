/**
 * Browser check in SHEETS mode against the real gateway.
 *
 * The mock-mode smoke test cannot catch a broken same-origin URL: mock mode never
 * touches the HTTP transport. This drives the real thing — the Vite dev server
 * hosting the real gateway, which forwards to the real Apps Script — and asserts
 * that the app renders live data and that no request goes to a placeholder host.
 *
 * Usage: node tests/web/sheets-live.mjs [baseUrl]
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const BASE = process.argv[2] ?? 'http://127.0.0.1:5190';
const PORT = 9355;

function findChrome() {
  const cache = join(homedir(), 'Library/Caches/ms-playwright');
  if (!existsSync(cache)) return null;
  for (const build of readdirSync(cache)) {
    if (!build.startsWith('chromium-')) continue;
    for (const relative of [
      'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      'chrome-linux/chrome',
    ]) {
      const candidate = join(cache, build, relative);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

const failures = [];
const check = (name, condition, detail) => {
  if (condition) console.log(`ok   ${name}`);
  else {
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
};

async function main() {
  const chromePath = findChrome();
  if (!chromePath) {
    console.error('No Chromium available.');
    process.exit(1);
  }
  const profile = mkdtempSync(join(tmpdir(), 'finance-sheets-'));
  const chrome = spawn(
    chromePath,
    [
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  class Cdp {
    constructor(url) {
      this.socket = new WebSocket(url);
      this.nextId = 1;
      this.pending = new Map();
      this.ready = new Promise((resolve, reject) => {
        this.socket.addEventListener('open', () => resolve());
        this.socket.addEventListener('error', () => reject(new Error('CDP socket failed')));
      });
      this.socket.addEventListener('message', (event) => {
        const message = JSON.parse(String(event.data));
        if (message.id && this.pending.has(message.id)) {
          const { resolve, reject } = this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.error) reject(new Error(message.error.message));
          else resolve(message.result);
        }
      });
    }
    send(method, params = {}) {
      const id = this.nextId++;
      return new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.socket.send(JSON.stringify({ id, method, params }));
      });
    }
    async evaluate(expression) {
      const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    }
    async waitFor(expression, timeout = 90_000) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        try {
          if ((await this.evaluate(`!!(${expression})`)) === true) return true;
        } catch {
          /* keep polling */
        }
        await sleep(250);
      }
      return false;
    }
  }

  let cdp;
  try {
    let target = null;
    for (let attempt = 0; attempt < 50 && !target; attempt += 1) {
      await sleep(200);
      try {
        const response = await fetch(`http://127.0.0.1:${PORT}/json/list`);
        target = (await response.json()).find((entry) => entry.type === 'page');
      } catch {
        /* not listening yet */
      }
    }
    if (!target) throw new Error('Chrome DevTools endpoint never became available.');
    cdp = new Cdp(target.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');

    // Record every request the page makes, so a bad host cannot hide.
    const requested = [];
    cdp.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.method === 'Network.requestWillBeSent') requested.push(message.params.request.url);
    });

    console.log(`Live sheets-mode check against ${BASE}\n`);
    await cdp.send('Page.navigate', { url: BASE });

    // Wait for the ledger to actually render, not just for a skeleton.
    const rendered = await cdp.waitFor(
      `(() => {
        const main = document.querySelector('main');
        if (!main) return false;
        const text = main.innerText;
        return text.length > 300 && /€|\\$|\\d/.test(text) && !text.includes('Loading');
      })()`,
      120_000,
    );
    check('the app renders live ledger data', rendered === true);

    const text = await cdp.evaluate(`document.querySelector('main')?.innerText ?? ''`);

    // The bug: requests going to the Node-only parse placeholder.
    const placeholderRequests = requested.filter((url) => url.includes('local.invalid'));
    check('no request targets the parse placeholder', placeholderRequests.length === 0, placeholderRequests.slice(0, 2).join(', '));

    // Every finance request must be same-origin /api.
    const financeRequests = requested.filter((url) => url.includes('/api/finance'));
    check('the app called the gateway', financeRequests.length > 0, 'no /api/finance requests were made');
    const offOrigin = financeRequests.filter((url) => !url.startsWith(BASE));
    check('every finance request is same-origin', offOrigin.length === 0, offOrigin.slice(0, 2).join(', '));

    // The specific failure the user reported must not be on screen.
    check('the "cannot reach" error is not shown', !/Cannot reach the finance service|Nuk arrihet dot API-ja/i.test(text), text.slice(0, 120));

    // A real EUR figure proves the gateway round trip, not a fixture.
    check('a EUR figure from the sheet is shown', /€\s?[\d.,]+/.test(text), 'no EUR amount rendered');
    check('a USD figure is kept separate', /US?\$\s?[\d.,]+/.test(text), 'no USD amount rendered');

    console.log('');
    if (failures.length) {
      console.error(`${failures.length} live check(s) failed.`);
      process.exit(1);
    }
    console.log('All live sheets-mode checks passed.');
  } finally {
    cdp?.socket.close();
    chrome.kill('SIGKILL');
    rmSync(profile, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
