// The website's save rules (src/lib/cloud/saves.js) match the app's (cloud/SaveFacts.kt): the clock footer isn't the
// save, a blank save is never progress, and uploads stay within the server's limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dataLength, isBlank, sha1, uploadRefusal, newVersionId } from '../src/lib/cloud/saves.js';
import { MAX_SAVE_OTHER } from '../functions/cloud-limits.js';

test('the clock footer is left out of the save\'s identity', async () => {
  const data = Uint8Array.from({ length: 131072 }, (_, i) => i % 7);
  const a = new Uint8Array([...data, ...new Uint8Array(16).fill(1)]);
  const b = new Uint8Array([...data, ...new Uint8Array(16).fill(2)]);
  assert.equal(dataLength(a.length), 131072);
  assert.equal(await sha1(a), await sha1(b));
  assert.equal(await sha1(a), await sha1(data));
});

test('blank saves and oversized files never go up', () => {
  assert.ok(isBlank(new Uint8Array(131072).fill(0xff)));
  assert.ok(isBlank(new Uint8Array(32768)));
  assert.ok(uploadRefusal(new Uint8Array(32768), 'gba'));
  assert.ok(uploadRefusal(new Uint8Array(MAX_SAVE_OTHER + 1).fill(3), 'gba'));
  assert.equal(uploadRefusal(new Uint8Array(MAX_SAVE_OTHER + 1).fill(3), 'nds'), null);
  assert.equal(uploadRefusal(Uint8Array.from({ length: 1024 }, (_, i) => i), 'gb'), null);
  assert.ok(uploadRefusal(new Uint8Array(0), 'gb'));
});

test('version ids are what the rules take', () => {
  for (let i = 0; i < 50; i++) assert.match(newVersionId(), /^[A-Za-z0-9_-]{8,40}$/);
});
