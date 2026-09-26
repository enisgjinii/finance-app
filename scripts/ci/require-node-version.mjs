import { readFileSync } from 'node:fs';

const expectedMajor = Number(readFileSync(new URL('../../.nvmrc', import.meta.url), 'utf8').trim());
const actual = process.versions.node;
const actualMajor = Number(actual.split('.')[0]);

if (!Number.isInteger(expectedMajor)) {
  throw new Error(`.nvmrc must contain a Node major version, got ${JSON.stringify(expectedMajor)}`);
}

if (actualMajor !== expectedMajor) {
  console.error(`Expected Node ${expectedMajor}.x from .nvmrc, but CI is running ${actual}.`);
  process.exit(1);
}

console.log(`Node ${actual} matches .nvmrc (${expectedMajor}.x).`);
