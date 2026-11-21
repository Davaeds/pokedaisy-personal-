// A DS save file (512 KB: Diamond / Pearl / Platinum / HeartGold / SoulSilver, Black / White / Black 2 / White 2) read in
// the browser for the /cloud/ pages: the app's companion/data/save/Gen4Save.kt and Gen5Save.kt in JavaScript, read only.
// Pure, so test/saves-nds.test.js runs it as it is. Keep the two in step. It gives what gen3.js gives (the same shape),
// so the pages draw either.
//
// Gen 4 keeps two copies (0x00000 / 0x40000) of a general block and a PC block, each ending in a footer with a CRC16;
// the game loads the newer valid one (HG / SS: the half whose two blocks share the newer count; Platinum / Diamond /
// Pearl: each block's copy picked on its own, both sharing the global count). Gen 5 keeps one copy of its data twice
// over, cut into blocks with a CRC16 table and a footer whose magic says Black / White from Black 2 / White 2.
// A Pokémon is 136 bytes (a party one 220 / 236 with its battle fields): four 32-byte blocks shuffled by the
// personality and XORed with the games' LCG, seeded by the checksum (the party fields by the personality).
import DS from './ds-data.json' with { type: 'json' };
import G3 from './gen3-data.json' with { type: 'json' };
import { hiddenPower } from './gen3.js';

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

const SIZE = 0x80000;
const HALF = 0x40000;
const RECORD = 0x88;
const BOXES4 = 18;
const BOXES5 = 24;
const SLOTS = 30;
const LAST_SPECIES = 649;

/** Gen 4's layouts (Gen4Layout): offsets into the general block, the boxes into the PC block. */
const GEN4 = {
  HGSS: {
    id: 'HGSS', label: 'HeartGold / SoulSilver', general: 0xF628, pcOff: 0xF700, pc: 0x12310, trainer: 0x64, party: 0x90,
    boxes: 0, boxStride: 0x1000, boxNames: 0x12008, bag: 0x644, pockets: [165, 50, 101, 12, 40, 64, 24, 30],
    dex: 0x12B8, dexNational: 0x337, region: 'Johto', regional: 'johto', regionalSize: 256, kantoBadges: 0x1F,
  },
  PT: {
    id: 'PT', label: 'Platinum', general: 0xCF2C, pcOff: 0xCF2C, pc: 0x121E4, trainer: 0x68, party: 0x98,
    boxes: 4, boxStride: SLOTS * RECORD, boxNames: 4 + 18 * SLOTS * RECORD, bag: 0x630, pockets: [165, 50, 100, 12, 40, 64, 15, 30],
    dex: 0x1328, dexNational: 0x319, region: 'Sinnoh', regional: 'sinnoh', regionalSize: 210, kantoBadges: -1,
  },
  DP: {
    id: 'DP', label: 'Diamond / Pearl', general: 0xC100, pcOff: 0xC100, pc: 0x121E0, trainer: 0x64, party: 0x90,
    boxes: 4, boxStride: SLOTS * RECORD, boxNames: 4 + 18 * SLOTS * RECORD, bag: 0x624, pockets: [165, 50, 100, 12, 40, 64, 15, 30],
    // Its Sinnoh Pokédex is a shorter list of its own (Platinum's numbers don't fit it): National only here.
    dex: 0x12DC, dexNational: 0x139, region: null, regional: null, regionalSize: 0, kantoBadges: -1,
  },
};
/** struct Bag's pockets in the save's order. */
const GEN4_POCKETS = ['Items', 'Key Items', 'TMs & HMs', 'Mail', 'Medicine', 'Berries', 'Poke Balls', 'Battle Items'];
/** The order the bag shows them. */
const GEN4_SHOWN = [0, 4, 6, 2, 5, 3, 7, 1];

/** Gen 5's layouts (Gen5Layout). */
const GEN5 = {
  BW: { id: 'BW', label: 'Black / White', size: 0x24000, dex: 0x21600, checksums: 0x23F00, checksumsLen: 0x8C, money: 0x21200, regional: 'unova', regionalSize: 156 },
  B2W2: { id: 'B2W2', label: 'Black 2 / White 2', size: 0x26000, dex: 0x21400, checksums: 0x25F00, checksumsLen: 0x94, money: 0x21100, regional: 'unova2', regionalSize: 301 },
};
const GEN5_TRAINER = 0x19400;
const GEN5_PARTY = 0x18E00;
const GEN5_ITEMS = 0x18400;
const GEN5_POCKETS = [['Items', 0x000, 310], ['Medicine', 0x7D8, 48], ['TMs & HMs', 0x624, 109], ['Berries', 0x898, 64], ['Key Items', 0x4D8, 83]];
const GEN5_MAGIC = 0x31053527;
const GEN4_MAGICS = [0x20060623, 0x20070903];

const CRC_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF;
    t[i] = c;
  }
  return t;
})();

/** GF_CalcCRC16: CRC16-CCITT from 0xFFFF, no reflection. */
export function crc16(b, off, len) {
  let c = 0xFFFF;
  for (let i = off; i < off + len; i++) c = ((c << 8) & 0xFFFF) ^ CRC_TABLE[((c >> 8) ^ b[i]) & 0xFF];
  return c;
}

/** SaveCounterCompare: 1 if [a] is newer, -1 if older; 0 is newer than 0xFFFFFFFF. */
function compare(a, b) {
  if (a === 0xFFFFFFFF && b === 0) return -1;
  if (a === 0 && b === 0xFFFFFFFF) return 1;
  return Math.sign(a - b);
}

function parseHgss(b) {
  const l = GEN4.HGSS;
  const check = (off, size, slot) => {
    const f = off + size - 16;
    return {
      ok: u32(b, f + 4) === size && GEN4_MAGICS.includes(u32(b, f + 8)) && u16(b, f + 12) === slot && crc16(b, off, size - 16) === u16(b, f + 14),
      count: u32(b, f),
    };
  };
  const halves = [0, 1].map((h) => ({ h, g: check(h * HALF, l.general, 0), p: check(h * HALF + l.pcOff, l.pc, 1) }))
    .filter(({ g, p }) => g.ok && p.ok && g.count === p.count);
  if (!halves.length) return null;
  const { h, g } = halves.reduce((a, x) => (compare(x.g.count, a.g.count) > 0 ? x : a));
  return { layout: l, counter: g.count, general: b.subarray(h * HALF, h * HALF + l.general), pc: b.subarray(h * HALF + l.pcOff, h * HALF + l.pcOff + l.pc) };
}

function parseSinnoh(b, l) {
  const check = (off, size, id) => {
    const f = off + size - 20;
    return {
      ok: u32(b, f + 8) === size && u32(b, f + 12) === 0x20060623 && b[f + 16] === id && crc16(b, off, size - 20) === u16(b, f + 18),
      global: u32(b, f), count: u32(b, f + 4),
    };
  };
  const pick = (a, c) => {
    if (a.ok && c.ok) {
      const gd = compare(a.global, c.global);
      return gd !== 0 ? (gd > 0 ? 0 : 1) : compare(a.count, c.count) < 0 ? 1 : 0;
    }
    return a.ok ? 0 : c.ok ? 1 : null;
  };
  const g = [0, 1].map((h) => check(h * HALF, l.general, 0));
  const p = [0, 1].map((h) => check(h * HALF + l.pcOff, l.pc, 1));
  const gh = pick(g[0], g[1]);
  const ph = pick(p[0], p[1]);
  if (gh == null || ph == null || g[gh].global !== p[ph].global) return null;
  return {
    layout: l, counter: g[gh].global,
    general: b.subarray(gh * HALF, gh * HALF + l.general), pc: b.subarray(ph * HALF + l.pcOff, ph * HALF + l.pcOff + l.pc),
  };
}

function parseGen5(b) {
  for (const l of [GEN5.B2W2, GEN5.BW]) {
    if (u32(b, l.checksums + l.checksumsLen + 8) !== GEN5_MAGIC) continue;
    if (crc16(b, l.checksums, l.checksumsLen) !== u16(b, l.checksums + l.checksumsLen + 0x0E)) return null;
    if (u32(b, l.dex) !== 0xBEEFCAFE) return null;
    return { layout: l, data: b.subarray(0, l.size), counter: u32(b, l.checksums + l.checksumsLen) };
  }
  return null;
}

/** Which DS save this is and its blocks, or `{ ok: false, why }`. */
export function parseNdsSave(bytes) {
  if (bytes.length < SIZE) return { ok: false, why: 'small' };
  const g5 = parseGen5(bytes);
  if (g5) return { ok: true, gen: 5, ...g5 };
  const g4 = parseHgss(bytes) ?? parseSinnoh(bytes, GEN4.PT) ?? parseSinnoh(bytes, GEN4.DP);
  if (g4) return { ok: true, gen: 4, ...g4 };
  const blank = bytes.subarray(0, SIZE).every((x) => x === 0xFF) || bytes.subarray(0, SIZE).every((x) => x === 0);
  return { ok: false, why: blank ? 'empty' : 'unreadable' };
}

// ---- text ----

function gen4Text(b, off, chars) {
  let s = '';
  for (let i = 0; i < chars; i++) {
    const c = u16(b, off + i * 2);
    if (c === 0xFFFF || c === 0) break;
    s += DS.gen4Chars[c] ?? '';
  }
  return s.trim();
}

function gen5Text(b, off, chars) {
  let s = '';
  for (let i = 0; i < chars; i++) {
    const c = u16(b, off + i * 2);
    if (c === 0xFFFF || c === 0) break;
    s += c === 0x246D ? '♂' : c === 0x246E ? '♀' : String.fromCharCode(c);
  }
  return s.trim();
}

// ---- species facts ----

const speciesName = (s) => DS.species[s] || `#${s}`;
const types = (s) => DS.types[s] ?? [0, 0];

function levelFor(species, exp) {
  const table = G3.expTables[DS.growth[species]];
  if (!table) return 0;
  let level = 1;
  while (level < 100 && exp >= table[level + 1]) level++;
  return level;
}

function expProgress(species, exp, level) {
  const table = G3.expTables[DS.growth[species]];
  if (!table || level >= 100) return { toNext: 0, fraction: 1 };
  return { toNext: table[level + 1] - exp, fraction: Math.min(1, Math.max(0, (exp - table[level]) / (table[level + 1] - table[level]))) };
}

function statsFor(species, level, ivs, evs, nature) {
  const base = DS.baseStats.slice(species * 6, species * 6 + 6);
  const out = [];
  out[0] = species === 292 ? 1 : Math.floor((2 * base[0] + ivs[0] + Math.floor(evs[0] / 4)) * level / 100) + level + 10;
  for (let i = 1; i < 6; i++) {
    const n = Math.floor((2 * base[i] + ivs[i] + Math.floor(evs[i] / 4)) * level / 100) + 5;
    const up = Math.floor(nature / 5);
    const down = nature % 5;
    out[i] = up === down ? n : i - 1 === up ? Math.floor(n * 1.1) : i - 1 === down ? Math.floor(n * 0.9) : n;
  }
  return out;
}

const GAMES = {
  1: 'Sapphire', 2: 'Ruby', 3: 'Emerald', 4: 'FireRed', 5: 'LeafGreen', 7: 'HeartGold', 8: 'SoulSilver', 10: 'Diamond', 11: 'Pearl',
  12: 'Platinum', 15: 'Colosseum / XD', 20: 'White', 21: 'Black', 22: 'White 2', 23: 'Black 2',
};
const BALLS = ['', 'Master Ball', 'Ultra Ball', 'Great Ball', 'Poke Ball', 'Safari Ball', 'Net Ball', 'Dive Ball', 'Nest Ball',
  'Repeat Ball', 'Timer Ball', 'Luxury Ball', 'Premier Ball', 'Dusk Ball', 'Heal Ball', 'Quick Ball', 'Cherish Ball', 'Fast Ball',
  'Level Ball', 'Lure Ball', 'Heavy Ball', 'Love Ball', 'Friend Ball', 'Moon Ball', 'Sport Ball', 'Park Ball', 'Dream Ball'];
const LANGUAGES = { 1: 'Japanese', 2: 'English', 3: 'French', 4: 'Italian', 5: 'German', 7: 'Spanish', 8: 'Korean' };

// ---- one Pokémon ----

const ORDERS = ['ABCD', 'ABDC', 'ACBD', 'ACDB', 'ADBC', 'ADCB', 'BACD', 'BADC', 'BCAD', 'BCDA', 'BDAC', 'BDCA',
  'CABD', 'CADB', 'CBAD', 'CBDA', 'CDAB', 'CDBA', 'DABC', 'DACB', 'DBAC', 'DBCA', 'DCAB', 'DCBA'];

/** The games' LCG stream (x 0x41C64E6D + 0x6073), a u16 per step, XORed over [len] bytes from [off]. */
function crypt(b, off, len, seed) {
  const out = new Uint8Array(len);
  let s = seed >>> 0;
  for (let i = 0; i < len; i += 2) {
    s = (Math.imul(s, 0x41C64E6D) + 0x6073) >>> 0;
    const w = (u16(b, off + i) ^ (s >>> 16)) & 0xFFFF;
    out[i] = w & 0xFF;
    out[i + 1] = w >> 8;
  }
  return out;
}

/** The record at [off] decrypted: its four blocks in A B C D order, or null for a slot never written. */
function decodeRecord(b, off) {
  let zero = true;
  for (let i = 0; i < RECORD; i++) if (b[off + i]) { zero = false; break; }
  if (zero) return null;
  const personality = u32(b, off);
  const flags = u16(b, off + 4);
  const checksum = u16(b, off + 6);
  const stored = crypt(b, off + 8, 128, checksum);
  const order = ORDERS[((personality >>> 13) & 0x1F) % 24];
  const d = new Uint8Array(128);
  for (let slot = 0; slot < 4; slot++) d.set(stored.subarray(slot * 32, slot * 32 + 32), 'ABCD'.indexOf(order[slot]) * 32);
  let sum = 0;
  for (let i = 0; i < 64; i++) sum = (sum + u16(d, i * 2)) & 0xFFFF;
  return { personality, flags, d, checksumOk: sum === checksum };
}

const A = 0;
const B = 32;
const C = 64;
const D = 96;

function machineMove(gen, item) {
  if (gen === 4) return item >= 328 && item <= 427 ? DS.gen4Machines[item - 328] : 0;
  const i = item >= 328 && item <= 419 ? item - 328 : item >= 618 && item <= 620 ? 92 + item - 618 : item >= 420 && item <= 425 ? 95 + item - 420 : -1;
  return i >= 0 ? DS.gen5Machines[i] : 0;
}

const itemNameOf = (gen, id) => (gen === 4 ? DS.gen4Items[id] : DS.items[id]) || (id ? `Item #${id}` : '');

/** One Pokémon as the pages show it (gen3.js's shape), or null for an empty slot. [party]: its decrypted battle fields. */
function readMon(b, off, gen, partyLen = 0) {
  const r = decodeRecord(b, off);
  if (!r) return null;
  const { personality, d } = r;
  const species = u16(d, A);
  if (r.checksumOk && species === 0) return null;
  const badEgg = !r.checksumOk || (r.flags & 4) !== 0 || species > LAST_SPECIES;
  const ivWord = u32(d, B + 0x10);
  const isEgg = ((ivWord >>> 30) & 1) === 1;
  const ivs = [0, 1, 2, 3, 4, 5].map((i) => (ivWord >>> (i * 5)) & 0x1F);
  const evs = [0, 1, 2, 3, 4, 5].map((i) => d[A + 0x10 + i]);
  const otId = u32(d, A + 4);
  const tid = otId & 0xFFFF;
  const sid = otId >>> 16;
  const exp = u32(d, A + 8);
  const moves = [0, 1, 2, 3].map((i) => u16(d, B + i * 2));
  const pp = [0, 1, 2, 3].map((i) => d[B + 8 + i]);
  const ups = [0, 1, 2, 3].map((i) => d[B + 0x0C + i] & 3);
  const genderBits = (d[B + 0x18] >> 1) & 3;
  const nature = gen === 5 ? d[B + 0x19] % 25 : personality % 25;
  const text = gen === 5 ? gen5Text : gen4Text;
  const language = d[A + 0x0F];
  const heldItem = u16(d, A + 2);
  const ability = d[A + 0x0D];
  const metYear = d[D + 0x13];
  let level = levelFor(species, exp);
  let hp = 0;
  let stats = null;
  let status = '';
  if (partyLen) {
    const ext = crypt(b, off + RECORD, partyLen - RECORD, personality);
    level = ext[4];
    hp = u16(ext, 6);
    stats = [0, 1, 2, 3, 4, 5].map((i) => u16(ext, 8 + i * 2));
    status = statusOf(u32(ext, 0));
  }
  stats ??= statsFor(species, level, ivs, evs, nature);
  if (!partyLen) hp = stats[0];
  const moveList = moves.map((id, i) => {
    const m = (gen === 4 ? DS.gen4Moves : DS.moves)[id];
    const base = m?.pp ?? 0;
    return id ? { id, name: m?.name ?? `Move #${id}`, type: m?.type ?? 0, power: m?.power ?? 0, accuracy: m?.accuracy ?? 0, category: m?.category, pp: pp[i], maxPp: base + Math.floor(base * ups[i] / 5) } : null;
  });
  return {
    personality, otId, tid, sid, species, badEgg, isEgg, checksumOk: r.checksumOk,
    nickname: text(d, C, 11) || null,
    otName: text(d, D, 8),
    otGender: d[D + 0x1C] & 0x80 ? 'female' : 'male',
    language: LANGUAGES[language] ?? '',
    heldItem, itemName: heldItem ? itemNameOf(gen, heldItem) : '',
    exp, friendship: d[A + 0x0C], moves, pp, maxPp: moveList.map((m) => m?.maxPp ?? 0), moveList,
    evs, ivs, pokerus: d[D + 0x1A], metLevel: d[D + 0x1C] & 0x7F, metGame: GAMES[d[C + 0x17]] ?? '', ball: BALLS[d[D + 0x1B]] ?? '',
    metDate: metYear ? `20${String(metYear).padStart(2, '0')}-${String(d[D + 0x14]).padStart(2, '0')}-${String(d[D + 0x15]).padStart(2, '0')}` : '',
    placeName: '', ribbons: 0,
    shiny: ((tid ^ sid ^ (personality >>> 16) ^ (personality & 0xFFFF)) & 0xFFFF) < 8,
    nature, gender: isEgg ? null : genderBits === 0 ? 'male' : genderBits === 1 ? 'female' : null,
    ability: { id: ability, name: DS.abilityNames[ability] ?? '' },
    hiddenAbility: gen === 5 && (d[B + 0x1A] & 1) === 1,
    level,
    name: isEgg ? 'Egg' : speciesName(species),
    displayName: isEgg ? 'Egg' : text(d, C, 11) || speciesName(species),
    dex: species,
    types: types(species),
    stats, hp, status,
    hiddenPower: hiddenPower(ivs),
    progress: expProgress(species, exp, level),
  };
}

function statusOf(s) {
  if (s & 7) return 'SLP';
  if (s & 0x80) return 'TOX';
  if (s & 8) return 'PSN';
  if (s & 0x10) return 'BRN';
  if (s & 0x20) return 'FRZ';
  if (s & 0x40) return 'PAR';
  return '';
}

// ---- the whole save ----

function pocket(label, b, off, slots, gen) {
  const items = [];
  for (let i = 0; i < slots; i++) {
    const id = u16(b, off + i * 4);
    const quantity = u16(b, off + i * 4 + 2);
    if (!id || !quantity) continue;
    const teaches = machineMove(gen, id);
    items.push({ id, name: itemNameOf(gen, id), teaches: teaches ? DS.moves[teaches]?.name ?? null : null, quantity });
  }
  return { pocket: label, label, items };
}

function dexOf(regionKey, regionName, regionalSize, national, seen, caught) {
  const reg = regionKey ? DS[regionKey] : null;
  // Gen 5's lists store VICTINI's 000 as 1 (0 = not in it): the number shown is one less.
  const shift = regionKey === 'unova' || regionKey === 'unova2' ? 1 : 0;
  const last = regionKey === 'unova' || regionKey === 'unova2' ? 649 : 493;
  const entries = [];
  for (let s = 1; s <= last; s++) {
    const r = reg?.[s] ?? 0;
    entries.push({ national: s, regional: r ? r - shift : 0, inRegion: r > 0, species: s, name: speciesName(s), types: types(s), seen: seen(s), caught: caught(s) });
  }
  const regional = entries.filter((e) => e.inRegion);
  return {
    entries, national, regionName: regionName ?? 'National', regionalSize: regional.length,
    regionalStart: shift ? 0 : 1,
    seen: entries.filter((e) => e.seen).length, caught: entries.filter((e) => e.caught).length,
    regionalSeen: regional.filter((e) => e.seen).length, regionalCaught: regional.filter((e) => e.caught).length,
  };
}

function readGen4(p, names) {
  const { layout: l, general: g, pc } = p;
  const t = l.trainer;
  const trainer = {
    name: gen4Text(g, t, 8), gender: g[t + 0x18] ? 'female' : 'male', id: u16(g, t + 0x10), secretId: u16(g, t + 0x12),
    hours: u16(g, t + 0x22), minutes: g[t + 0x24], seconds: g[t + 0x25],
    money: u32(g, t + 0x14), coins: u16(g, t + 0x20), saveCount: p.counter,
  };
  const bits = (byte) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ((byte >> i) & 1) === 1);
  const badges = [...bits(g[t + 0x1A]), ...(l.kantoBadges >= 0 ? bits(g[t + l.kantoBadges]) : [])];
  const game = { family: l.id, label: l.label, gen: 4 };
  if (!names) return { ok: true, game, trainer, badges, party: null, boxes: null, bag: null, dex: null };

  const count = Math.min(u32(g, l.party + 4), 6);
  const party = [];
  for (let i = 0; i < count; i++) {
    const m = readMon(g, l.party + 8 + i * 0xEC, 4, 0xEC);
    if (m) party.push(m);
  }
  const boxes = [];
  for (let box = 0; box < BOXES4; box++) {
    const mons = [];
    for (let s = 0; s < SLOTS; s++) mons.push(readMon(pc, l.boxes + box * l.boxStride + s * RECORD, 4));
    boxes.push({ name: gen4Text(pc, l.boxNames + box * 40, 20) || `BOX ${box + 1}`, mons });
  }
  const offs = [];
  let o = l.bag;
  for (const n of l.pockets) { offs.push(o); o += n * 4; }
  const bag = GEN4_SHOWN.map((i) => pocket(GEN4_POCKETS[i], g, offs[i], l.pockets[i], 4));
  const bit = (off, s) => ((g[l.dex + off + ((s - 1) >> 3)] >> ((s - 1) & 7)) & 1) === 1;
  const dex = dexOf(l.regional, l.region, l.regionalSize, g[l.dex + l.dexNational] !== 0, (s) => bit(0x44, s), (s) => bit(0x04, s));
  return { ok: true, game, trainer, badges, party, boxes, bag, dex };
}

function readGen5(p, names) {
  const { layout: l, data: b } = p;
  const t = GEN5_TRAINER;
  const trainer = {
    name: gen5Text(b, t + 4, 8), gender: b[t + 0x21] ? 'female' : 'male', id: u16(b, t + 0x14), secretId: u16(b, t + 0x16),
    hours: u16(b, t + 0x24), minutes: b[t + 0x26], seconds: b[t + 0x27],
    money: u32(b, l.money), coins: 0, saveCount: p.counter,
  };
  const badgeByte = b[l.money + 4];
  const badges = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ((badgeByte >> i) & 1) === 1);
  const game = { family: l.id, label: l.label, gen: 5 };
  if (!names) return { ok: true, game, trainer, badges, party: null, boxes: null, bag: null, dex: null };

  const count = Math.min(u32(b, GEN5_PARTY + 4), 6);
  const party = [];
  for (let i = 0; i < count; i++) {
    const m = readMon(b, GEN5_PARTY + 8 + i * 220, 5, 220);
    if (m) party.push(m);
  }
  // The PC opens more boxes as they fill: only those are shown.
  const unlocked = Math.min(Math.max(b[0x3DD], 1), BOXES5);
  const boxes = [];
  for (let box = 0; box < unlocked; box++) {
    const mons = [];
    for (let s = 0; s < SLOTS; s++) mons.push(readMon(b, 0x400 + box * 0x1000 + s * RECORD, 5));
    boxes.push({ name: gen5Text(b, 4 + 0x28 * box, 10) || `Box ${box + 1}`, mons });
  }
  const bag = GEN5_POCKETS.map(([label, off, slots]) => pocket(label, b, GEN5_ITEMS + off, slots, 5));
  const bit = (off, n) => ((b[off + (n >> 3)] >> (n & 7)) & 1) === 1;
  const seen = (s) => [0, 1, 2, 3].some((r) => bit(l.dex + 0x5C + r * 0x54, s - 1));
  const dex = dexOf(l.regional, 'Unova', l.regionalSize, (u32(b, l.dex + 4) & 1) === 1, seen, (s) => bit(l.dex + 0x08, s - 1));
  return { ok: true, game, trainer, badges, party, boxes, bag, dex };
}

/** Everything the pages show from a DS save (gen3.js readGen3's shape), or `{ ok: false, why }`. [names]: a retail game. */
export function readNds(bytes, { names = true } = {}) {
  const p = parseNdsSave(bytes);
  if (!p.ok) return p;
  return p.gen === 5 ? readGen5(p, names) : readGen4(p, names);
}

export { statsFor as dsStatsFor, levelFor as dsLevelFor };
