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
  for (const rule of contentRules) {
    rule.regex.lastIndex = 0;
    for (const match of text.matchAll(rule.regex)) {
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

  for (const { object, path } of historyObjects()) {
    scanPath(path, findings);
    const blob = readBlob(object);
    if (isBinary(blob)) continue;
    scanContent(object, path, blob.toString('utf8'), findings);
  }

  console.log(`Scanned git history for ${root}.`);
  report(findings);
}

main();
