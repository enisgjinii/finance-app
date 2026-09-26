/**
 * Every `t('…')` literal must exist in the dictionary.
 *
 * A missing key renders as the raw key in the UI, which is invisible to the type
 * checker whenever the key is looked up through a variable. This walks the
 * source and fails on the string itself.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const walk = (dir, acc = []) => {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, acc);
    else if (/\.(ts|tsx)$/.test(path) && !path.includes('/i18n/')) acc.push(path);
  }
  return acc;
};

const dictionary = (file) =>
  new Set([...readFileSync(file, 'utf8').matchAll(/^\s*'([a-zA-Z0-9_.]+)':/gm)].map((match) => match[1]));

const en = dictionary('apps/web/src/i18n/en.ts');
const sq = dictionary('apps/web/src/i18n/sq.ts');

const problems = [];
for (const key of en) if (!sq.has(key)) problems.push(`sq is missing "${key}"`);
for (const key of sq) if (!en.has(key)) problems.push(`en is missing "${key}"`);

for (const file of walk('apps/web/src')) {
  const source = readFileSync(file, 'utf8');
  // Key literals in `t(...)` and in the lookup maps that feed it.
  for (const match of source.matchAll(/\bt\(\s*'([a-z][a-zA-Z0-9_.]*)'/g)) {
    if (!en.has(match[1])) problems.push(`${file}: t('${match[1]}') is not in the dictionary`);
  }
  for (const match of source.matchAll(/:\s*'((?:[a-z][a-zA-Z0-9_]*\.)+[a-zA-Z0-9_.]+)'/g)) {
    if (!en.has(match[1])) problems.push(`${file}: key literal '${match[1]}' is not in the dictionary`);
  }
}

if (problems.length) {
  for (const problem of [...new Set(problems)]) console.error(`:: ${problem}`);
  console.error(`\n${new Set(problems).size} i18n problem(s).`);
  process.exit(1);
}
console.log(`clean — ${en.size} keys, en/sq in parity, every t('…') resolves`);
