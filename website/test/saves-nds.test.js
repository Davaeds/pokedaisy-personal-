// The /cloud/ pages' DS save reader (src/lib/saves/nds.js, the app's Gen4Save.kt / Gen5Save.kt in JavaScript) over saves
// built here the way the games write them: Gen 4's two copies of two footed blocks, Gen 5's checksummed blocks, the
// Pokémon shuffled and encrypted with the games' LCG. No real save is used. ds-data.json comes from the player's own
// carts (scripts/gen_web_ds_data.py), so here it's only checked to hold what the reader expects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readNds, parseNdsSave, crc16, dsStatsFor, dsLevelFor } from '../src/lib/saves/nds.js';

const DS = JSON.parse(readFileSync(new URL('../src/lib/saves/ds-data.json', import.meta.url), 'utf8'));
const G3 = JSON.parse(readFileSync(new URL('../src/lib/saves/gen3-data.json', import.meta.url), 'utf8'));

const put16 = (b, o, v) => { b[o] = v & 0xFF; b[o + 1] = (v >> 8) & 0xFF; };
const put32 = (b, o, v) => { put16(b, o, v & 0xFFFF); put16(b, o + 2, (v >>> 16) & 0xFFFF); };
const get16 = (b, o) => b[o] | (b[o + 1] << 8);

function crypt(b, seed) {
  const out = new Uint8Array(b.length);
  let s = seed >>> 0;
  for (let i = 0; i < b.length; i += 2) {
    s = (Math.imul(s, 0x41C64E6D) + 0x6073) >>> 0;
    put16(out, i, get16(b, i) ^ (s >>> 16));
  }
  return out;
}
const ORDERS = ['ABCD', 'ABDC', 'ACBD', 'ACDB', 'ADBC', 'ADCB', 'BACD', 'BADC', 'BCAD', 'BCDA', 'BDAC', 'BDCA',
  'CABD', 'CADB', 'CBAD', 'CBDA', 'CDAB', 'CDBA', 'DABC', 'DACB', 'DBAC', 'DBCA', 'DCAB', 'DCBA'];

/** A name the way each generation stores it: Gen 5 in UTF-16, Gen 4 in its own codes (A = 0x12B, a = 0x145). */
function name(gen, text, chars) {
  const out = new Uint8Array(chars * 2).fill(0);
  [...text].forEach((c, i) => {
    const code = gen === 5 ? c.charCodeAt(0) : c >= 'a' ? 0x145 + c.charCodeAt(0) - 97 : 0x12B + c.charCodeAt(0) - 65;
    put16(out, i * 2, code);
  });
  put16(out, text.length * 2, 0xFFFF);
  return out;
}

/** One Pokémon record (136 bytes), or a party one (+ its battle fields) when [party] is given. */
function record(gen, { personality, species, item = 0, exp, moves, pp, ivs, evs, nickname, ot, nature = 0, party = null, partyLen = 0 }) {
  const d = new Uint8Array(128);
  put16(d, 0, species); put16(d, 2, item); put32(d, 4, (54321 << 16 | 12345) >>> 0); put32(d, 8, exp);
  d[0x0C] = 70; d[0x0D] = DS.abilities[species][0]; d[0x0F] = 2;
  evs.forEach((v, i) => { d[0x10 + i] = v; });
  moves.forEach((m, i) => put16(d, 32 + i * 2, m));
  pp.forEach((p, i) => { d[32 + 8 + i] = p; });
  let iv = 0;
  ivs.forEach((v, i) => { iv |= v << (i * 5); });
  put32(d, 32 + 0x10, iv >>> 0);
  d[32 + 0x18] = 0; // male
  if (gen === 5) d[32 + 0x19] = nature;
  d.set(name(gen, nickname, 11), 64);
  d[64 + 0x17] = gen === 5 ? 21 : 7;
  d.set(name(gen, ot, 8), 96);
  d[96 + 0x13] = 26; d[96 + 0x14] = 7; d[96 + 0x15] = 4;
  d[96 + 0x1B] = 4; d[96 + 0x1C] = 5;
  let sum = 0;
  for (let i = 0; i < 64; i++) sum = (sum + get16(d, i * 2)) & 0xFFFF;
  const order = ORDERS[((personality >>> 13) & 0x1F) % 24];
  const stored = new Uint8Array(128);
  for (let slot = 0; slot < 4; slot++) {
    const at = 'ABCD'.indexOf(order[slot]) * 32;
    stored.set(d.subarray(at, at + 32), slot * 32);
  }
  const out = new Uint8Array(partyLen || 136);
  put32(out, 0, personality);
  put16(out, 6, sum);
  out.set(crypt(stored, sum), 8);
  if (party) {
    const ext = new Uint8Array(partyLen - 136);
    ext[4] = party.level; put16(ext, 6, party.hp);
    party.stats.forEach((v, i) => put16(ext, 8 + i * 2, v));
    out.set(crypt(ext, personality), 136);
  }
  return out;
}

const CHARIZARD = 6;
const SNIVY = 495;
const ivs = [31, 20, 10, 31, 0, 15];
const evs = [4, 252, 0, 252, 0, 0];
const lv50 = (s) => G3.expTables[DS.growth[s]][50];
const zard = (gen, partyLen) => record(gen, {
  personality: 0xDEADBEEF, species: CHARIZARD, item: 234, exp: lv50(CHARIZARD), moves: [53, 17, 0, 0], pp: [15, 35, 0, 0], ivs, evs,
  nickname: 'Blaze', ot: 'Lidor', nature: 3, party: { level: 50, hp: 120, stats: [153, 120, 98, 140, 129, 105] }, partyLen,
});

/** A Platinum save: both blocks valid in the first copy (global count 5), the second never written. */
function platinumSave() {
  const out = new Uint8Array(0x80000).fill(0xFF);
  const general = new Uint8Array(0xCF2C);
  const pc = new Uint8Array(0x121E4);
  general.set(name(4, 'Lidor', 8), 0x68);
  put16(general, 0x68 + 0x10, 12345); put16(general, 0x68 + 0x12, 54321);
  put32(general, 0x68 + 0x14, 246468);
  general[0x68 + 0x1A] = 0b111; // three badges
  put16(general, 0x68 + 0x22, 50); general[0x68 + 0x24] = 23;
  put32(general, 0x98 + 4, 1);
  general.set(zard(4, 0xEC), 0x98 + 8);
  pc.set(record(4, { personality: 0x1000, species: 387, exp: G3.expTables[DS.growth[387]][36] + 10, moves: [33, 0, 0, 0], pp: [35, 0, 0, 0], ivs, evs: [0, 0, 0, 0, 0, 0], nickname: 'Turtwig', ot: 'May' }), 4 + 33 * 136);
  pc.set(name(4, 'Faves', 20), 4 + 18 * 30 * 136);
  put16(general, 0x630, 17); put16(general, 0x630 + 2, 5); // 5 Potions
  general[0x1328 + 0x04] |= 1 << 5; general[0x1328 + 0x44] |= 1 << 5; // CHARIZARD caught and seen
  for (const [block, base, id] of [[general, 0, 0], [pc, 0xCF2C, 1]]) {
    const f = block.length - 20;
    put32(block, f, 5); put32(block, f + 4, 3); put32(block, f + 8, block.length); put32(block, f + 12, 0x20060623);
    block[f + 16] = id; block[f + 17] = 0;
    put16(block, f + 18, crc16(block, 0, f));
    out.set(block, base);
  }
  return out;
}

/** A Black save: the data, its CRC table's footer and the dex's magic. */
function blackSave() {
  const out = new Uint8Array(0x80000);
  out.set(name(5, 'Hilbert', 8), 0x19400 + 4);
  put16(out, 0x19400 + 0x14, 12345); put16(out, 0x19400 + 0x16, 54321);
  put16(out, 0x19400 + 0x24, 93); out[0x19400 + 0x26] = 27;
  put32(out, 0x21200, 684260); out[0x21204] = 0xFF;
  put32(out, 0x18E00 + 4, 1);
  out.set(zard(5, 220), 0x18E00 + 8);
  out[0x3DD] = 2;
  out.set(record(5, { personality: 0x2000, species: SNIVY, exp: G3.expTables[DS.growth[SNIVY]][20], moves: [33, 0, 0, 0], pp: [35, 0, 0, 0], ivs, evs: [0, 0, 0, 0, 0, 0], nickname: 'Snivy', ot: 'Hilbert' }), 0x400 + 0x1000);
  put16(out, 0x18400, 17); put16(out, 0x18400 + 2, 9);
  put32(out, 0x21600, 0xBEEFCAFE);
  put32(out, 0x21600 + 4, 1); // National Pokédex
  out[0x21600 + 0x08] |= 1 << 5; out[0x21600 + 0x5C] |= 1 << 5;
  out[0x21600 + 0x08 + (494 >> 3)] |= 1 << (494 & 7); out[0x21600 + 0x5C + (494 >> 3)] |= 1 << (494 & 7); // SNIVY
  put32(out, 0x23F00 + 0x8C, 250); put32(out, 0x23F00 + 0x8C + 8, 0x31053527);
  put16(out, 0x23F00 + 0x8C + 0x0E, crc16(out, 0x23F00, 0x8C));
  return out;
}

test('a Platinum save reads as one, everything in its place', () => {
  const r = readNds(platinumSave());
  assert.equal(r.ok, true);
  assert.equal(r.game.family, 'PT');
  assert.deepEqual({ ...r.trainer }, { name: 'Lidor', gender: 'male', id: 12345, secretId: 54321, hours: 50, minutes: 23, seconds: 0, money: 246468, coins: 0, saveCount: 5 });
  assert.equal(r.badges.filter(Boolean).length, 3);
  const [z] = r.party;
  assert.equal(z.name, 'Charizard');
  assert.equal(z.nickname, 'Blaze');
  assert.equal(z.level, 50);
  assert.deepEqual(z.stats, [153, 120, 98, 140, 129, 105]);
  assert.deepEqual(z.ivs, ivs);
  assert.deepEqual(z.evs, evs);
  assert.equal(z.nature, 0xDEADBEEF % 25, 'Gen 4: the nature is the personality\'s');
  assert.equal(z.ability.name, DS.abilityNames[DS.abilities[CHARIZARD][0]]);
  assert.equal(z.itemName, DS.gen4Items[234]);
  assert.equal(z.moveList[0].name, DS.moves[53].name);
  assert.equal(z.moveList[0].maxPp, DS.gen4Moves[53].pp, 'Gen 4\'s own PP');
  assert.equal(z.otName, 'Lidor');
  assert.equal(z.metGame, 'HeartGold');
  assert.equal(z.metDate, '2026-07-04');
  assert.equal(z.checksumOk, true);
  const turtwig = r.boxes[1].mons[3];
  assert.equal(turtwig.name, DS.species[387]);
  assert.equal(turtwig.level, 36);
  assert.equal(r.boxes[0].name, 'Faves');
  assert.equal(r.boxes[2].name, 'BOX 3');
  assert.deepEqual(r.bag.find((p) => p.label === 'Items').items, [{ id: 17, name: DS.gen4Items[17], teaches: null, quantity: 5 }]);
  assert.equal(r.dex.caught, 1);
  assert.equal(r.dex.regionalCaught, 0, 'Charizard isn\'t in the Sinnoh Pokédex');
  assert.equal(r.dex.regionalSize, 210);
});

test('a Black save reads as one, everything in its place', () => {
  const r = readNds(blackSave());
  assert.equal(r.ok, true);
  assert.equal(r.game.family, 'BW');
  assert.equal(r.trainer.name, 'Hilbert');
  assert.equal(r.trainer.hours, 93);
  assert.equal(r.trainer.money, 684260);
  assert.equal(r.trainer.saveCount, 250);
  assert.equal(r.badges.filter(Boolean).length, 8);
  const [z] = r.party;
  assert.equal(z.nature, 3, 'Gen 5: the nature is a byte of its own');
  assert.equal(z.itemName, DS.items[234]);
  assert.equal(z.metGame, 'Black');
  assert.equal(r.boxes.length, 2, 'only the boxes the PC has opened');
  assert.equal(r.boxes[1].mons[0].name, 'Snivy');
  assert.equal(r.boxes[1].mons[0].level, 20);
  assert.equal(r.bag[0].items[0].quantity, 9);
  assert.equal(r.dex.national, true);
  assert.equal(r.dex.caught, 2);
  assert.equal(r.dex.regionalCaught, 1);
  const snivy = r.dex.entries.find((e) => e.species === SNIVY);
  assert.equal(snivy.regional, 1, 'VICTINI is 000, SNIVY 001');
});

test('the newer Platinum copy wins; a broken or blank file reads as nothing', () => {
  const save = platinumSave();
  const copy = save.slice(0, 0x40000);
  // The same blocks as the second copy, a global count later and 51 hours in.
  const newer = save.slice();
  newer.set(copy, 0x40000);
  const g = newer.subarray(0x40000, 0x40000 + 0xCF2C);
  put16(g, 0x68 + 0x22, 51);
  for (const [base, size] of [[0x40000, 0xCF2C], [0x40000 + 0xCF2C, 0x121E4]]) {
    const f = base + size - 20;
    put32(newer, f, 6);
    put16(newer, f + 18, crc16(newer, base, size - 20));
  }
  assert.equal(readNds(newer).trainer.hours, 51);
  const broken = save.slice();
  broken[0x100] ^= 1;
  assert.equal(parseNdsSave(broken).ok, false);
  assert.equal(parseNdsSave(new Uint8Array(0x80000).fill(0xFF)).why, 'empty');
  assert.equal(parseNdsSave(new Uint8Array(1000)).why, 'small');
});

test('a hack of its own gets the trainer only', () => {
  const r = readNds(blackSave(), { names: false });
  assert.equal(r.trainer.name, 'Hilbert');
  assert.equal(r.party, null);
});

test('ds-data.json holds what the reader needs', () => {
  assert.equal(DS.species.length, 650);
  assert.equal(DS.species[SNIVY], 'Snivy');
  assert.deepEqual(DS.moves[1], { name: 'Pound', type: 0, category: 1, power: 40, accuracy: 100, pp: 35 });
  assert.equal(DS.gen4Moves[80].pp, 20, 'Petal Dance had 20 PP in Gen 4');
  assert.equal(DS.moves[80].pp, 10, 'and 10 in Gen 5');
  assert.equal(DS.baseStats.length, 650 * 6);
  assert.deepEqual([DS.sinnoh, DS.johto, DS.unova, DS.unova2].map((r) => r.filter(Boolean).length), [210, 256, 156, 301]);
  assert.equal(DS.gen4Machines.length, 100);
  assert.equal(DS.gen5Machines.length, 101);
  // A level 100 Charizard with all 31s and no EVs, a neutral nature: its known stats.
  assert.deepEqual(dsStatsFor(CHARIZARD, 100, [31, 31, 31, 31, 31, 31], [0, 0, 0, 0, 0, 0], 0), [297, 204, 192, 236, 254, 206]);
  assert.equal(dsLevelFor(SNIVY, 0), 1);
});
