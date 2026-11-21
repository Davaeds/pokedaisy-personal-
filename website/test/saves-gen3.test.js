// The /cloud/ pages' Gen 3 save reader (src/lib/saves/gen3.js, the app's Gen3SaveFile / Gen3SaveData / Gen3BoxMon in
// JavaScript) over saves built here the way the games write them: two slots of 14 sectors, each chunk's checksum, the
// Pokémon encrypted with their personality and OT id, the money and bag XORed with the key. No real save is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readGen3, parseSave, FORMATS, hiddenPower, statsFor, levelFor, usesRetailNames } from '../src/lib/saves/gen3.js';
import { build, OUT } from '../scripts/gen-save-data.mjs';

const DATA = JSON.parse(readFileSync(OUT, 'utf8'));

const put16 = (b, o, v) => { b[o] = v & 0xFF; b[o + 1] = (v >> 8) & 0xFF; };
const put32 = (b, o, v) => { put16(b, o, v & 0xFFFF); put16(b, o + 2, (v >>> 16) & 0xFFFF); };
const get32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const text = (s) => [...s].map((c) => (c >= 'A' && c <= 'Z' ? 0xBB + c.charCodeAt(0) - 65 : c >= 'a' && c <= 'z' ? 0xD5 + c.charCodeAt(0) - 97 : 0));

/** One BoxPokemon (80 bytes) the way the game stores it. */
function boxMon({ personality, otId, species, item = 0, exp, moves, pp, evs = [0, 0, 0, 0, 0, 0], ivs, nickname, ot, metLocation = 0, metLevel = 5, ball = 4, game = 4, egg = false }) {
  const h = new Uint8Array(0x20);
  put32(h, 0, personality);
  put32(h, 4, otId);
  h.fill(0xFF, 0x08, 0x12);
  text(nickname).forEach((c, i) => { h[0x08 + i] = c; });
  h[0x12] = 2; // English
  h.fill(0xFF, 0x14, 0x1B);
  text(ot).forEach((c, i) => { h[0x14 + i] = c; });
  const d = new Uint8Array(48);
  put16(d, 0, species); put16(d, 2, item); put32(d, 4, exp); d[9] = 70;
  moves.forEach((m, i) => put16(d, 12 + i * 2, m));
  pp.forEach((p, i) => { d[20 + i] = p; });
  evs.forEach((e, i) => { d[24 + i] = e; });
  d[37] = metLocation;
  put16(d, 38, metLevel | (game << 7) | (ball << 11));
  let iv = 0;
  ivs.forEach((v, i) => { iv |= v << (i * 5); });
  if (egg) iv |= 1 << 30;
  put32(d, 40, iv >>> 0);
  let sum = 0;
  for (let i = 0; i < 24; i++) sum = (sum + (d[i * 2] | (d[i * 2 + 1] << 8))) & 0xFFFF;
  put16(h, 0x1C, sum);
  const out = new Uint8Array(80);
  out.set(h);
  const order = DATA.substructOrder[personality % 24];
  const key = (personality ^ otId) >>> 0;
  for (let slot = 0; slot < 4; slot++) {
    for (let w = 0; w < 3; w++) put32(out, 0x20 + slot * 12 + w * 4, (get32(d, order[slot] * 12 + w * 4) ^ key) >>> 0);
  }
  return out;
}

const chunk = (size, n) => Math.min(Math.max(size - n * 0xF80, 0), 0xF80);
const chunkSize = (f, id) => (id === 0 ? f.sb2 : id <= 4 ? chunk(f.sb1, id - 1) : chunk(0x83D0, id - 5));
function checksum(b, off, size) {
  let sum = 0;
  for (let i = 0; i < size >> 2; i++) sum = (sum + get32(b, off + i * 4)) >>> 0;
  return ((sum >>> 16) + sum) & 0xFFFF;
}

/** A 128 KB save holding these blocks in slot [slot] (rotated by [rotation]), the other slot empty. */
function saveFile(f, sb2, sb1, storage, { slot = 0, counter = 7, rotation = 3 } = {}) {
  const out = new Uint8Array(0x20000).fill(0xFF);
  for (let id = 0; id < 14; id++) {
    const base = (slot * 14 + (id + rotation) % 14) * 0x1000;
    out.fill(0, base, base + 0x1000);
    const size = chunkSize(f, id);
    const [block, start] = id === 0 ? [sb2, 0] : id <= 4 ? [sb1, (id - 1) * 0xF80] : [storage, (id - 5) * 0xF80];
    out.set(block.subarray(start, start + size), base);
    put16(out, base + 0xFF4, id);
    put16(out, base + 0xFF6, checksum(out, base, size));
    put32(out, base + 0xFF8, 0x08012025);
    put32(out, base + 0xFFC, counter);
  }
  return out;
}

const CHARIZARD = 6;
const TREECKO = 277;
const ivs = [31, 20, 10, 31, 0, 15];
function blocks(f, { key = 0x12345678 } = {}) {
  const sb2 = new Uint8Array(f.sb2);
  const sb1 = new Uint8Array(f.sb1);
  const storage = new Uint8Array(0x83D0);
  text('LIDOR').forEach((c, i) => { sb2[i] = c; });
  sb2[7] = 0xFF;
  put16(sb2, 0x0A, 12345); put16(sb2, 0x0C, 54321);
  put16(sb2, 0x0E, 50); sb2[0x10] = 23;
  const k = f.key >= 0 ? key : 0;
  if (f.key >= 0) put32(sb2, f.key, key);
  put32(sb1, f.money, (246468 ^ k) >>> 0);
  put16(sb1, f.coins, (300 ^ k) & 0xFFFF);
  // The party: a Charizard (level byte and stats as the game keeps them) and an egg.
  sb1[f.partyCount] = 2;
  const exp = DATA.expTables[DATA.growth[CHARIZARD]][50];
  const mon = boxMon({ personality: 0xDEADBEEF, otId: (54321 << 16 | 12345) >>> 0, species: CHARIZARD, item: 44, exp, moves: [53, 17, 0, 0], pp: [15, 35, 0, 0], ivs, evs: [4, 252, 0, 252, 0, 0], nickname: 'Blaze', ot: 'LIDOR', metLocation: 88 });
  sb1.set(mon, f.party);
  sb1[f.party + 0x54] = 50;
  put16(sb1, f.party + 0x56, 120);
  [153, 120, 98, 140, 129, 105].forEach((v, i) => put16(sb1, f.party + 0x58 + i * 2, v));
  sb1.set(boxMon({ personality: 7, otId: 99, species: TREECKO, exp: 0, moves: [0, 0, 0, 0], pp: [0, 0, 0, 0], ivs: [0, 0, 0, 0, 0, 0], nickname: 'EGG', ot: 'LIDOR', egg: true }), f.party + 100);
  // Box 2 slot 4: a level 36 Treecko.
  const treeckoExp = DATA.expTables[DATA.growth[TREECKO]][36] + 10;
  storage.set(boxMon({ personality: 0x1000, otId: 5, species: TREECKO, exp: treeckoExp, moves: [1, 0, 0, 0], pp: [35, 0, 0, 0], ivs, nickname: 'TREECKO', ot: 'MAY' }), 4 + (30 + 3) * 80);
  text('FAVES').forEach((c, i) => { storage[4 + 14 * 30 * 80 + i] = c; });
  storage[4 + 14 * 30 * 80 + 5] = 0xFF;
  // The bag: 5 Potions (id 13) in the first pocket.
  put16(sb1, f.pocketsOff, 13);
  put16(sb1, f.pocketsOff + 2, (5 ^ k) & 0xFFFF);
  // Badges 1 and 2, the Pokédex: seen + caught #6.
  sb1[f.flags + (f.badgeFlag >> 3)] |= 1 << (f.badgeFlag & 7);
  sb1[f.flags + ((f.badgeFlag + 1) >> 3)] |= 1 << ((f.badgeFlag + 1) & 7);
  sb2[0x18 + 0x10] |= 1 << 5;
  sb2[0x18 + 0x44] |= 1 << 5;
  return { sb2, sb1, storage };
}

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
