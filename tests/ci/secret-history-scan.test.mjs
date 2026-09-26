import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const scanner = join(repoRoot, 'scripts/ci/secret-history-scan.mjs');

function command(cwd, args) {
  return execFileSync(args[0], args.slice(1), {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function git(cwd, args) {
  return command(cwd, ['git', ...args]);
}

function makeRepo() {
  const cwd = mkdtempSync(join(tmpdir(), 'finance-secret-scan-'));
  git(cwd, ['init', '--quiet']);
  git(cwd, ['config', 'user.email', 'ci@example.test']);
  git(cwd, ['config', 'user.name', 'CI Test']);
  return cwd;
}

function commitFile(cwd, path, body, message = `add ${path}`) {
  const fullPath = join(cwd, path);
  writeFileSync(fullPath, body);
  git(cwd, ['add', path]);
  git(cwd, ['commit', '--quiet', '-m', message]);
}

function runScanner(cwd) {
  return spawnSync(process.execPath, [scanner, cwd], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
}

test('secret history scan passes a clean repository', () => {
  const cwd = makeRepo();
  try {
    commitFile(cwd, 'README.md', '# Clean\n');
    const result = runScanner(cwd);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Secret history scan clean/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('secret history scan fails on deleted historical env files', () => {
  const cwd = makeRepo();
  try {
    commitFile(cwd, '.env', 'LOCAL_ONLY=value\n');
    git(cwd, ['rm', '--quiet', '.env']);
    git(cwd, ['commit', '--quiet', '-m', 'remove env']);

    const result = runScanner(cwd);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /env-file/);
    assert.match(result.stderr, /path=.env/);
    assert.doesNotMatch(result.stderr, /LOCAL_ONLY=value/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('secret history scan fails on deleted credential-shaped content without printing values', () => {
  const cwd = makeRepo();
  const fakeSecret = 'GOCSPX-abcdefghijklmnopqrstuvwxyz123456';
  try {
    commitFile(cwd, 'src.txt', `client_secret=${fakeSecret}\n`);
    git(cwd, ['rm', '--quiet', 'src.txt']);
    git(cwd, ['commit', '--quiet', '-m', 'remove secret']);

    const result = runScanner(cwd);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /google-oauth-client-secret/);
    assert.doesNotMatch(result.stderr, new RegExp(fakeSecret));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('secret history scan fails on public env secret prefixes without printing values', () => {
  const cwd = makeRepo();
  const fakePublicSecret = 'public-prefix-value-that-must-stay-redacted';
  try {
    commitFile(cwd, 'config.env.example', `VITE_API_KEY=${fakePublicSecret}\n`);

    const result = runScanner(cwd);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /public-env-secret-prefix/);
    assert.match(result.stderr, /VITE_API_KEY/);
    assert.doesNotMatch(result.stderr, new RegExp(fakePublicSecret));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('secret history scan fails closed on operational errors', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'finance-secret-scan-not-repo-'));
  try {
    const result = runScanner(cwd);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /git rev-parse --git-dir failed/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
