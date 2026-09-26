import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

const repo = resolve(process.argv[2] ?? '.');

const contentRules = [
  {
    id: 'google-oauth-client-secret',
    regex: /GOCSPX-[A-Za-z0-9_-]{20,}/g,
    detail: 'Google OAuth client secret shape',
  },
  {
    id: 'private-key-block',
    regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
    detail: 'private key block',
  },
  {
    id: 'public-env-secret-prefix',
    regex: /(?:^|\n)\s*(?:export\s+)?((?:VITE|EXPO_PUBLIC)_[A-Z0-9_]*(?:TOKEN|SECRET|PRIVATE_KEY|PASSWORD|API_KEY)[A-Z0-9_]*)\s*=\s*([^\s#]+)/g,
    detail: 'secret-like variable under a public client prefix',
    variableFromMatch: true,
    valueGroup: 2,
  },
];

const pathRules = [
  {
    id: 'env-file',
    regex: /(^|\/)\.env(?:$|\.(?!(?:example|sample|template)$)[^/]+$)/i,
    detail: 'environment file committed in history',
  },
  {
    id: 'key-file-extension',
    regex: /\.(?:pem|p12|key)$/i,
    detail: 'key material filename committed in history',
  },
  {
    id: 'clasp-credentials',
    regex: /(^|\/)\.clasp\.json$/i,
    detail: 'Apps Script clasp credentials committed in history',
  },
  {
    id: 'ssh-private-key',
    regex: /(^|\/)id_(?:rsa|dsa|ecdsa|ed25519)$/i,
    detail: 'SSH private key filename committed in history',
  },
  {
    id: 'service-account-credentials',
    regex: /(^|\/)[^/]*(?:service-account|credentials|private-key)[^/]*\.(?:json|pem|p12|key)$/i,
    detail: 'credential-like filename committed in history',
  },
];

function git(args, options = {}) {
  try {
    return execFileSync('git', args, {
      cwd: repo,
      encoding: options.encoding ?? 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
    });
  } catch (error) {
    const stderr = String(error.stderr ?? '').trim();
    const message = stderr || error.message || 'unknown git error';
    throw new Error(`git ${args.join(' ')} failed: ${message}`);
  }
}

function ensureRepository() {
  if (!existsSync(repo)) throw new Error(`Repository path does not exist: ${repo}`);
  git(['rev-parse', '--git-dir']);
}

function scanPath(path, findings) {
  if (!path) return;
  for (const rule of pathRules) {
    if (rule.regex.test(path)) {
      findings.push({ rule: rule.id, detail: rule.detail, path });
    }
  }
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (text.charCodeAt(cursor) === 10) line += 1;
  }
  return line;
}

function scanContent(blob, path, text, findings) {
  // This repository's own security fixtures deliberately contain synthetic,
  // valid-looking secret shapes. Reporting them would be a permanent false
  // positive (they live in immutable history), and they are not real
  // credentials. Application, config and documentation files are still scanned.
  if (SCANNER_FIXTURE_PATH.test(path)) return;
  for (const rule of contentRules) {
    rule.regex.lastIndex = 0;
    for (const match of text.matchAll(rule.regex)) {
      if (rule.valueGroup !== undefined && isPlaceholderSecretValue(match[rule.valueGroup])) continue;
      findings.push({
        rule: rule.id,
        detail: rule.variableFromMatch ? `${rule.detail}: ${match[1]}` : rule.detail,
        object: blob,
        path,
        line: lineNumberAt(text, match.index ?? 0),
      });
    }
  }
}

// The detector's own test file: its synthetic secrets must not trip the scanner.
const SCANNER_FIXTURE_PATH = /(^|\/)tests\/ci\/secret-history-scan\.test\.mjs$/i;

/**
 * A value that is obviously a documentation placeholder, not a real secret.
 * Matches `<angle bracketed>`, `${template}`, `your-…`/`example`-style tokens,
 * dot/asterisk/`x` fills and empty strings, while still matching a random-looking
 * committed credential.
 */
function isPlaceholderSecretValue(value) {
  if (value === undefined || value === null) return true;
  const v = String(value).trim();
  if (!v) return true;
  if (v.startsWith('<') || v.endsWith('>')) return true;
  if (v.startsWith('${') || v.startsWith('%(')) return true;
  if (/^(?:your|my|sample|example|placeholder|changeme|change-me|replace|dummy|fake|todo|fixme)/i.test(v)) return true;
  if (/^[.\-*_]+$/.test(v)) return true;
  return false;
}

function readBlob(blob) {
  const result = spawnSync('git', ['cat-file', 'blob', blob], {
    cwd: repo,
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new Error(`git cat-file blob ${blob} failed: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`git cat-file blob ${blob} failed: ${String(result.stderr ?? '').trim()}`);
  }
  return result.stdout;
}

function historyObjects() {
  const output = git(['rev-list', '--objects', '--all']);
  return output
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .map((line) => {
      const match = /^([0-9a-f]{40,64})(?:\s+(.*))?$/.exec(line);
      if (!match) throw new Error(`Unexpected git object listing line: ${line.slice(0, 80)}`);
      return { object: match[1], path: match[2] ?? '' };
    });
}

/**
 * Keep only blob objects.
 *
 * `git rev-list --objects --all` lists every reachable object — commits and
 * trees included. A single batch type check over all the shas tells us which are
 * blobs, so we never feed a commit or tree to `cat-file blob` (which fails with
 * "bad file"), and we spend one git invocation on typing rather than one per
 * object.
 */
function onlyBlobs(objects) {
  if (!objects.length) return [];
  const input = `${objects.map((object) => object.object).join('\n')}\n`;
  const check = spawnSync('git', ['cat-file', '--batch-check'], {
    cwd: repo,
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (check.error) throw new Error(`git cat-file --batch-check failed: ${check.error.message}`);
  if (check.status !== 0) throw new Error(`git cat-file --batch-check failed: ${String(check.stderr ?? '').trim()}`);
  const types = new Map();
  for (const line of check.stdout.split('\n')) {
    // "<oid> <type> <size>" for an object, or "<oid> missing" for an unknown one.
    const match = /^([0-9a-f]{40,64}) (\S+)(?: (\d+))?$/.exec(line.trim());
    if (match) types.set(match[1], match[2]);
  }
  return objects.filter((object) => types.get(object.object) === 'blob');
}

function historicalPaths() {
  return [
    ...new Set(
      git(['log', '--all', '--full-history', '--name-only', '--format='])
        .split('\n')
        .map((path) => path.trim())
        .filter(Boolean),
    ),
  ];
}

function isBinary(buffer) {
  return buffer.includes(0);
}

function report(findings) {
  if (!findings.length) {
    console.log('Secret history scan clean.');
    return;
  }

  console.error(`Secret history scan found ${findings.length} issue(s). Values are intentionally redacted.`);
  for (const finding of findings.slice(0, 50)) {
    const where = [
      finding.path ? `path=${finding.path}` : null,
      finding.object ? `object=${finding.object.slice(0, 12)}` : null,
      finding.line ? `line=${finding.line}` : null,
    ]
      .filter(Boolean)
      .join(' ');
    console.error(`- ${finding.rule}: ${finding.detail}${where ? ` (${where})` : ''}`);
  }
  if (findings.length > 50) {
    console.error(`- ${findings.length - 50} additional issue(s) omitted.`);
  }
  process.exit(1);
}

function main() {
  ensureRepository();
  const root = realpathSync(repo);
  const findings = [];

  for (const path of historicalPaths()) scanPath(path, findings);

  for (const { object, path } of onlyBlobs(historyObjects())) {
    scanPath(path, findings);
    const blob = readBlob(object);
    if (isBinary(blob)) continue;
    scanContent(object, path, blob.toString('utf8'), findings);
  }

  console.log(`Scanned git history for ${root}.`);
  report(findings);
}

main();
