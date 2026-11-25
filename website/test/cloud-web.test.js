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

// ---- DOWNLOAD EVERY SAVE (src/lib/cloud/zip.js) ----

import { zip, crc32, uniqueNames } from '../src/lib/cloud/zip.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('the zip of every save opens with unzip, each file byte for byte', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
  const a = Uint8Array.from({ length: 131072 }, (_, i) => (i * 31) & 0xFF);
  const b = Uint8Array.from({ length: 524288 }, (_, i) => (i * 7) & 0xFF);
  const names = uniqueNames(['Pokémon Emerald.sav', 'Pokémon Emerald.sav', 'HeartGold.sav']);
  assert.deepEqual(names, ['Pokemon Emerald.sav', 'Pokemon Emerald (2).sav', 'HeartGold.sav']);
  const dir = mkdtempSync(join(tmpdir(), 'pd-zip-'));
  try {
    writeFileSync(join(dir, 'all.zip'), zip([{ name: names[0], bytes: a }, { name: names[1], bytes: b }, { name: names[2], bytes: a }]));
    execFileSync('unzip', ['-q', '-t', join(dir, 'all.zip')]);
    execFileSync('unzip', ['-q', join(dir, 'all.zip'), '-d', join(dir, 'out')]);
    assert.deepEqual(new Uint8Array(readFileSync(join(dir, 'out', names[0]))), a);
    assert.deepEqual(new Uint8Array(readFileSync(join(dir, 'out', names[1]))), b);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- SAVE HISTORY's "what changed" (src/lib/cloud/changes.js) ----

import { saveChanges } from '../src/lib/cloud/changes.js';

const mon = (personality, species, name, level, extra = {}) => ({ personality, otId: 7, species, name, level, nickname: null, ...extra });
const reading = ({ minutes = 0, money = 0, badges = 0, caught = [], party = [], box = [] }) => ({
  ok: true,
  trainer: { hours: Math.floor(minutes / 60), minutes: minutes % 60, money },
  badges: Array.from({ length: 8 }, (_, i) => i < badges),
  party,
  boxes: [{ name: 'BOX 1', mons: box }],
  dex: { entries: caught.map(([national, name]) => ({ national, name, caught: true })) },
});

test('what changed between two saves, in plain lines', () => {
  const older = reading({ minutes: 125, money: 3000, badges: 3, caught: [[1, 'EMBERPUP']], party: [mon(1, 10, 'EMBERPUP', 20), mon(2, 11, 'TIDEFIN', 18)], box: [mon(3, 12, 'LEAFLET', 5)] });
  const newer = reading({ minutes: 210, money: 2500, badges: 4, caught: [[1, 'EMBERPUP'], [2, 'STONEBUG'], [3, 'BREEZEL']], party: [mon(1, 13, 'EMBERHOUND', 24), mon(2, 11, 'TIDEFIN', 21), mon(4, 14, 'STONEBUG', 9)] });
  assert.deepEqual(saveChanges(older, newer), [
    'Played 1:25 more',
    'Money -$500',
    'Badge 4',
    'Pokédex: 2 new (STONEBUG, BREEZEL)',
    'New: STONEBUG Lv 9',
    'Evolved: EMBERPUP into EMBERHOUND',
    'Levels: TIDEFIN Lv 18 to 21',
    'No longer here: LEAFLET',
  ]);
  assert.deepEqual(saveChanges(newer, newer), []);
  assert.deepEqual(saveChanges(newer, older).slice(0, 1), ['Play time went back 1:25: an older save']);
  // A hack's reading (trainer only) still gets its trainer's lines.
  const plain = (r) => ({ ...r, party: null, boxes: null, dex: null });
  assert.deepEqual(saveChanges(plain(older), plain(newer)), ['Played 1:25 more', 'Money -$500', 'Badge 4']);
});

// ---- SHARE CARD (src/lib/cloud/share-card.js) ----

import { cardModel, GAME_ART } from '../src/lib/cloud/share-card.js';

test('the share card shows the trainer, badges, Pokédex and party, its pictures only when allowed', () => {
  const save = {
    trainer: { name: 'LIDOR', hours: 47, minutes: 5, money: 9999, id: 1 },
    badges: [true, true, true, false, false, false, false, false],
    dex: { national: false, regionalSize: 202, regionName: 'Hoenn', regionalCaught: 61, caught: 70 },
    party: [{ species: 6, dex: 6, name: 'EMBERPUP', nickname: 'Blaze', level: 50, types: [10, 2], shiny: true }, { species: 7, isEgg: true, types: [0, 0] }, { badEgg: true }],
  };
  const m = cardModel({ title: 'Pokémon Emerald' }, save);
  assert.equal(m.trainer, 'LIDOR');
  assert.equal(m.playTime, '47:05');
  assert.deepEqual([m.badges.got, m.badges.total], [3, 8]);
  assert.deepEqual(m.dex, { label: 'Hoenn Pokédex', caught: 61 });
  assert.deepEqual(m.party.map((p) => [p.name, p.level]), [['Blaze', 50], ['Egg', null]], 'no Bad Egg, an egg without a level');
  assert.equal(m.pictures, GAME_ART);
  assert.equal(cardModel({}, save, { gameArt: false }).pictures, false, 'the switch off: our own tiles only');
  assert.equal(cardModel({}, save, { pictures: false }).pictures, false, 'the player can leave them off');
  assert.equal(cardModel({ title: 'x' }, { trainer: {} }).party.length, 0);
});
