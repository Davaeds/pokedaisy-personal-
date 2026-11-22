// The /cloud/ pages' Gen 3 save reader (src/lib/saves/gen3.js, the app's Gen3SaveFile / Gen3SaveData / Gen3BoxMon in
// JavaScript) over saves built here the way the games write them: two slots of 14 sectors, each chunk's checksum, the
// Pokémon encrypted with their personality and OT id, the money and bag XORed with the key. No real save is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readGen3, parseSave, FORMATS, hiddenPower, statsFor, levelFor, usesRetailNames } from '../src/lib/saves/gen3.js';
import { build, OUT } from '../scripts/gen-save-data.mjs';

import { DATA, saveFile, blocks, put16, CHARIZARD, TREECKO, ivs } from './gen3-synthetic.js';

for (const id of ['FRLG', 'E', 'RS']) {
  test(`a ${FORMATS[id].label} save reads as one, everything in its place`, () => {
    const f = FORMATS[id];
    const { sb2, sb1, storage } = blocks(f);
    const r = readGen3(saveFile(f, sb2, sb1, storage));
    assert.equal(r.ok, true);
    assert.equal(r.game.family, id);
    assert.deepEqual({ ...r.trainer }, { name: 'LIDOR', gender: 'male', id: 12345, secretId: 54321, hours: 50, minutes: 23, seconds: 0, money: 246468, coins: 300, saveCount: 7 });
    assert.deepEqual(r.badges, [true, true, false, false, false, false, false, false]);

    assert.equal(r.party.length, 2);
    const [zard, egg] = r.party;
    assert.equal(zard.name, 'Charizard');
    assert.equal(zard.nickname, 'Blaze');
    assert.equal(zard.level, 50);
    assert.equal(zard.hp, 120);
    assert.deepEqual(zard.stats, [153, 120, 98, 140, 129, 105]);
    assert.deepEqual(zard.ivs, ivs);
    assert.deepEqual(zard.evs, [4, 252, 0, 252, 0, 0]);
    assert.equal(zard.nature, 0xDEADBEEF % 25);
    assert.equal(zard.heldItem, 44);
    assert.deepEqual(zard.moves, [53, 17, 0, 0]);
    assert.deepEqual(zard.maxPp, [15, 35, 0, 0]);
    assert.equal(zard.otName, 'LIDOR');
    assert.equal(zard.tid, 12345);
    assert.equal(zard.metGame, 'FireRed');
    assert.equal(zard.ball, 'Poke Ball');
    assert.equal(zard.checksumOk, true);
    assert.equal(egg.isEgg, true);
    assert.equal(egg.displayName, 'Egg');

    const box = r.boxes[1];
    const treecko = box.mons[3];
    assert.equal(treecko.name, 'Treecko');
    assert.equal(treecko.level, 36, 'a box record\'s level comes from its EXP');
    assert.equal(r.boxes[0].name, 'FAVES');
    assert.equal(r.boxes[2].name, 'BOX 3');
    assert.equal(r.boxes.flatMap((b) => b.mons).filter(Boolean).length, 1);

    assert.deepEqual(r.bag[0].items, [{ id: 13, name: DATA.items[13], teaches: null, quantity: 5 }]);
    assert.equal(r.dex.caught, 1);
    assert.equal(r.dex.seen, 1);
    assert.equal(r.dex.regionalCaught, id === 'FRLG' ? 1 : 0, 'Charizard is in Kanto\'s dex, not Hoenn\'s');
  });
}

test('the newer slot wins, and a save never written reads as empty', () => {
  const f = FORMATS.E;
  const a = blocks(f);
  const older = saveFile(f, a.sb2, a.sb1, a.storage, { slot: 0, counter: 4 });
  const b = blocks(f);
  put16(b.sb2, 0x0E, 51);
  const newer = saveFile(f, b.sb2, b.sb1, b.storage, { slot: 1, counter: 5 });
  const both = older.slice();
  both.set(newer.subarray(0xE000, 0x1C000), 0xE000);
  assert.equal(readGen3(both).trainer.hours, 51);
  assert.equal(parseSave(new Uint8Array(0x20000).fill(0xFF)).why, 'empty');
  assert.equal(parseSave(new Uint8Array(100)).why, 'small');
});

test('a hack of its own gets the trainer only', () => {
  const f = FORMATS.E;
  const { sb2, sb1, storage } = blocks(f);
  const r = readGen3(saveFile(f, sb2, sb1, storage), { names: false });
  assert.equal(r.trainer.name, 'LIDOR');
  assert.equal(r.party, null);
  assert.equal(r.boxes, null);
});

test('stats, levels and Hidden Power follow the games\' formulas', () => {
  // A level 100 Charizard, all 31s, no EVs, a neutral nature: its known stats.
  assert.deepEqual(statsFor(CHARIZARD, 100, [31, 31, 31, 31, 31, 31], [0, 0, 0, 0, 0, 0], 0), [297, 204, 192, 236, 254, 206]);
  assert.equal(levelFor(CHARIZARD, 0), 1);
  assert.equal(levelFor(CHARIZARD, 10_000_000), 100);
  assert.deepEqual(hiddenPower([31, 31, 31, 31, 31, 31]), { type: 17, power: 70 });
  assert.deepEqual(hiddenPower([30, 30, 30, 30, 30, 30]), { type: 1, power: 70 });
});

test('retail games (and their randomized runs) use the games\' own names', () => {
  const retail = new Set(['Pokémon FireRed', 'Pokémon Emerald']);
  assert.ok(usesRetailNames('Pokémon FireRed', retail));
  assert.ok(usesRetailNames('Pokémon Emerald (Randomized)', retail));
  assert.ok(!usesRetailNames('Pokémon Glazed', retail));
});

test('gen3-data.json is what the generator makes from the app\'s tables', () => {
  assert.deepEqual(DATA, JSON.parse(JSON.stringify(build())), 'stale: run node scripts/gen-save-data.mjs');
});
