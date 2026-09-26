import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_BARE_ID_LENGTH, parseDriveId } from '../../apps/web/src/lib/drive.ts';

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz';

/**
 * The browser sends only a Drive id. If the parser accepts something that is not
 * an id, the user gets a pointless 404 from Drive instead of an inline error.
 */
test('a bare Drive file id is accepted', () => {
  assert.equal(parseDriveId(ID), ID);
  assert.equal(ID.length >= MIN_BARE_ID_LENGTH, true, 'the fixture must be a realistic Drive id length');
});

test('the common Drive links are accepted', () => {
  for (const url of [
    `https://drive.google.com/file/d/${ID}/view?usp=sharing`,
    `https://drive.google.com/open?id=${ID}`,
    `https://drive.google.com/uc?id=${ID}&export=download`,
    `https://drive.google.com/drive/folders/${ID}`,
    `https://docs.google.com/document/d/${ID}/edit`,
    `  https://drive.google.com/file/d/${ID}/view  `,
  ]) {
    assert.equal(parseDriveId(url), ID, url);
  }
});

test('hyphenated prose is not mistaken for a Drive id', () => {
  // Without a length floor these all look like ids, because Drive ids may
  // contain hyphens. Each would otherwise become a 404 from Drive.
  for (const input of ['not-a-drive-id', 'my-file-name', 'this-is-just-some-prose', 'receipt', 'please-attach-my-receipt']) {
    assert.equal(parseDriveId(input), null, JSON.stringify(input));
  }
});

test('anything that is not a Drive reference is rejected', () => {
  for (const input of ['', '   ', 'https://example.com/file.pdf', '../../etc/passwd', '<script>alert(1)</script>', `${ID} extra`]) {
    assert.equal(parseDriveId(input), null, JSON.stringify(input));
  }
});

test('a Drive link whose id is too short is rejected', () => {
  assert.equal(parseDriveId('https://drive.google.com/file/d/tooshort/view'), null);
});
