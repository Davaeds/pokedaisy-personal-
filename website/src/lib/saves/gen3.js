// A Gen 3 save file (Ruby / Sapphire / Emerald / FireRed / LeafGreen's 128 KB flash) read in the browser for the
// /cloud/ pages: the app's companion/data/save/ (Gen3SaveFile.kt, Gen3SaveData.kt, Gen3BoxMon.kt, Gen3MonRules.kt) in
// JavaScript, read only. Pure, so test/saves-gen3.test.js runs it as it is. Keep the two in step.
//
// The layout: two save slots of 14 sectors of 4 KB (0xF80 bytes of data, then the sector's id, a checksum, the signature
// 0x08012025 and the save counter); the game loads the newer slot whose 14 sectors are all valid. Sector 0 holds
// SaveBlock2 (trainer, Pokédex), 1-4 SaveBlock1 (party, bag, flags), 5-13 the PC. Each sector's checksum covers its
// chunk of its block, and the blocks' sizes differ by game, so the checksums also tell the games apart.
import DATA from './gen3-data.json' with { type: 'json' };

const SECTOR = 0x1000;
const DATA_SIZE = 0xF80;
const SECTORS = 14;
const SIGNATURE = 0x08012025;
const STORAGE_SIZE = 0x83D0;
const BOX_MON = 80;
const PARTY_MON = 100;
export const BOXES = 14;
export const BOX_SLOTS = 30;

/** global.h's offsets per game family (the app's Gen3SaveFormat). */
export const FORMATS = {
  RS: {
    id: 'RS', label: 'Ruby / Sapphire', sb2: 0x890, sb1: 0x3AC0, partyCount: 0x234, party: 0x238, money: 0x490, key: -1, coins: 0x494,
    flags: 0x1220, vars: 0x1340, seen1: 0x938, seen2: 0x3A8C, nationalMagicOff: 0x1A, nationalMagic: 0xDA, nationalVar: 0x4046, nationalVarValue: 0x302, nationalFlag: 0x836,
    badgeFlag: 0x807, regional: 'hoenn', pockets: [['items', 20], ['key', 20], ['balls', 16], ['tmhm', 64], ['berries', 46]], pocketsOff: 0x560,
  },
  E: {
    id: 'E', label: 'Emerald', sb2: 0xF2C, sb1: 0x3D88, partyCount: 0x234, party: 0x238, money: 0x490, key: 0xAC, coins: 0x494,
    flags: 0x1270, vars: 0x139C, seen1: 0x988, seen2: 0x3B24, nationalMagicOff: 0x1A, nationalMagic: 0xDA, nationalVar: 0x4046, nationalVarValue: 0x302, nationalFlag: 0x896,
    badgeFlag: 0x867, regional: 'hoenn', pockets: [['items', 30], ['key', 30], ['balls', 16], ['tmhm', 64], ['berries', 46]], pocketsOff: 0x560,
  },
  FRLG: {
    id: 'FRLG', label: 'FireRed / LeafGreen', sb2: 0xF24, sb1: 0x3D68, partyCount: 0x34, party: 0x38, money: 0x290, key: 0xF20, coins: 0x294,
    flags: 0xEE0, vars: 0x1000, seen1: 0x5F8, seen2: 0x3A18, nationalMagicOff: 0x1B, nationalMagic: 0xB9, nationalVar: 0x404E, nationalVarValue: 0x6258, nationalFlag: 0x840,
    badgeFlag: 0x820, linkRsFlag: 0x844, regional: 'kanto', pockets: [['items', 42], ['key', 30], ['balls', 13], ['tmhm', 58], ['berries', 43]], pocketsOff: 0x310,
  },
};

const u8 = (b, o) => b[o];
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

function chunkSize(f, id) {
  const part = (size, n) => Math.min(Math.max(size - n * DATA_SIZE, 0), DATA_SIZE);
  if (id === 0) return f.sb2;
  if (id <= 4) return part(f.sb1, id - 1);
  return part(STORAGE_SIZE, id - 5);
}

/** save.c's CalculateChecksum: the u32 words summed, both halves folded into a u16. */
function checksum(b, off, size) {
  let sum = 0;
  for (let i = 0; i < (size >> 2); i++) sum = (sum + u32(b, off + i * 4)) >>> 0;
  return ((sum >>> 16) + sum) & 0xFFFF;
}

function readSlot(b, slot, f) {
  let anySignature = false;
  let valid = 0;
  const counters = new Set();
  let counter = 0;
  const base = new Array(SECTORS).fill(-1);
  for (let i = 0; i < SECTORS; i++) {
    const off = (slot * SECTORS + i) * SECTOR;
    if (u32(b, off + 0xFF8) !== SIGNATURE) continue;
    anySignature = true;
    const id = u16(b, off + 0xFF4);
    if (id >= SECTORS) continue;
    if (u16(b, off + 0xFF6) !== checksum(b, off, chunkSize(f, id))) continue;
    if (base[id] >= 0) return { status: 'corrupt' };
    base[id] = off;
    valid |= 1 << id;
    counter = u32(b, off + 0xFFC);
    counters.add(counter);
  }
  const status = !anySignature ? 'empty' : valid === (1 << SECTORS) - 1 && counters.size === 1 ? 'ok' : 'corrupt';
  return { status, counter, base };
}

/** GetSaveValidStatus's pick between two good slots: the larger counter, with its 0xFFFFFFFF -> 0 wrap. */
function newer(c0, c1) {
  if ((c0 === 0xFFFFFFFF && c1 === 0) || (c0 === 0 && c1 === 0xFFFFFFFF)) return c0 === 0xFFFFFFFF ? 1 : 0;
  return c0 < c1 ? 1 : 0;
}

/**
 * The blocks of the slot the game would load, trying each game family's block sizes. `{ ok: true, format, slot, counter,
 * sb2, sb1, storage }`, or `{ ok: false, why }` (empty, corrupted, or another engine's save).
 */
export function parseSave(bytes, only = null) {
  if (bytes.length < 2 * SECTORS * SECTOR) return { ok: false, why: 'small' };
  let sawEmpty = false;
  const found = [];
  for (const f of only ? [FORMATS[only]] : [FORMATS.E, FORMATS.FRLG, FORMATS.RS]) {
    const slots = [readSlot(bytes, 0, f), readSlot(bytes, 1, f)];
    const good = [0, 1].filter((i) => slots[i].status === 'ok');
    if (!good.length) { sawEmpty ||= slots.every((s) => s.status === 'empty'); continue; }
    const pick = good.length === 1 ? good[0] : newer(slots[0].counter, slots[1].counter);
    const s = slots[pick];
    const sb2 = new Uint8Array(f.sb2);
    const sb1 = new Uint8Array(f.sb1);
    const storage = new Uint8Array(STORAGE_SIZE);
    for (let id = 0; id < SECTORS; id++) {
      const at = s.base[id];
      const size = chunkSize(f, id);
      const src = bytes.subarray(at, at + size);
      if (id === 0) sb2.set(src);
      else if (id <= 4) sb1.set(src, (id - 1) * DATA_SIZE);
      else storage.set(src, (id - 5) * DATA_SIZE);
    }
    // rotation: where sector 0 sits in its slot (the next save goes one further: gen3-edit.js).
    found.push({ ok: true, format: f, slot: pick, counter: s.counter, rotation: s.base[0] / SECTOR - pick * SECTORS, sb2, sb1, storage, other: slots[1 - pick].status });
  }
  if (!found.length) return { ok: false, why: sawEmpty ? 'empty' : 'unreadable' };
  // A family's checksums also hold for another whose blocks are a few bytes longer when those bytes are blank (FireRed's
  // in Emerald's sizes, Ruby's in Emerald's), so of the families whose checksums hold, the one whose layout makes sense
  // wins: a real party, believable money, real items.
  // On a tie the smaller blocks win: their checksums can only hold for the longer ones when the extra bytes are blank
  // (a Ruby save, whose SaveBlock2 has no encryption key where Emerald's has one, reads the same either way otherwise).
  return found.map((p) => ({ p, score: layoutScore(p) })).sort((a, b) => b.score - a.score || a.p.format.sb2 - b.p.format.sb2)[0].p;
}

/** How well a save's blocks read as [p.format]'s: higher is better. */
function layoutScore({ format: f, sb2, sb1 }) {
  let score = 0;
  const count = sb1[f.partyCount];
  if (count >= 1 && count <= 6) {
    score += 2;
    for (let i = 0; i < count; i++) {
      const off = f.party + i * PARTY_MON;
      const raw = decodeBoxMon(sb1, off);
      if (raw?.checksumOk && raw.species > 0 && raw.species <= MAX_SPECIES) score += 3;
      const level = sb1[off + 0x54];
      if (level >= 1 && level <= 100) score += 1;
    }
  } else if (count > 6) score -= 5;
  const key = f.key >= 0 ? u32(sb2, f.key) : 0;
  if (((u32(sb1, f.money) ^ key) >>> 0) <= 999999) score += 3; else score -= 3;
  let off = f.pocketsOff;
  let good = 0;
  let bad = 0;
  for (const [, slots] of f.pockets) {
    for (let i = 0; i < slots; i++) {
      const id = u16(sb1, off + i * 4);
      const q = (u16(sb1, off + i * 4 + 2) ^ key) & 0xFFFF;
      if (!id) continue;
      if (id < 377 && q >= 1 && q <= 999) good++; else bad++;
    }
    off += slots * 4;
  }
  return score + Math.min(good, 20) / 4 - bad;
}

// ---- text ----

const TEXT = (() => {
  const t = new Array(256).fill('');
  t[0x00] = ' ';
  [...'ÀÁÂÇÈÉÊËÌ ÎÏÒÓÔŒÙÚÛÑßàá çèéêëì îïòóôœùúûñ'].forEach((c, i) => { if (c !== ' ') t[0x01 + i] = c; });
  t[0x1B] = 'é';
  for (let i = 0; i < 10; i++) t[0xA1 + i] = String(i);
  Object.assign(t, {
    0xAB: '!', 0xAC: '?', 0xAD: '.', 0xAE: '-', 0xAF: '·', 0xB0: '…', 0xB1: '“', 0xB2: '”', 0xB3: '‘', 0xB4: '’', 0xB5: '♂', 0xB6: '♀',
    0xB7: '¥', 0xB8: ',', 0xB9: '×', 0xBA: '/', 0xF0: ':', 0x2D: '&', 0x2E: '+', 0x5B: '%', 0x5C: '(', 0x5D: ')', 0x35: '=', 0x36: ';',
    0x51: '¿', 0x52: '¡', 0x5A: 'Í', 0x68: 'â', 0x6F: 'í', 0x85: '<', 0x86: '>', 0x53: 'PK', 0x54: 'MN', 0x34: 'Lv',
  });
  for (let i = 0; i < 26; i++) { t[0xBB + i] = String.fromCharCode(65 + i); t[0xD5 + i] = String.fromCharCode(97 + i); }
  [...'ÄÖÜäöü'].forEach((c, i) => { t[0xF1 + i] = c; });
  return t;
})();

/** Up to [max] bytes of the games' Western text from [off], to the 0xFF terminator. */
export function decodeText(b, off, max) {
  let s = '';
  for (let i = off; i < off + max && i < b.length; i++) {
    const c = b[i];
    if (c === 0xFF) break;
    s += TEXT[c];
  }
  return s.trim();
}

// ---- species facts ----

export const speciesName = (id) => DATA.species[id] || `#${id}`;
export const nationalDex = (id) => DATA.national[id] ?? 0;
export const moveInfo = (id) => DATA.moves[id] ?? null;
export const itemName = (id) => DATA.items[id] || (id ? `Item #${id}` : '');
export const typeName = (t) => DATA.typeNames[t] ?? '';
export const natureName = (n) => DATA.natures[n] ?? '';
export const placeName = (id) => {
  if (id === 0xFD) return 'In-game trade';
  if (id === 0xFE) return 'Fateful encounter';
  if (id === 0xFF) return 'Colosseum / XD';
  return DATA.places[id] || '';
};
export const speciesTypes = (id) => DATA.types[id] ?? [0, 0];

const MAX_SPECIES = 412;
const EGG = 412;

export function levelFor(species, exp) {
  const rate = DATA.growth[species];
  const table = DATA.expTables[rate];
  if (rate == null || !table) return 0;
  let level = 1;
  while (level < 100 && exp >= table[level + 1]) level++;
  return level;
}

/** EXP to the next level and how far along this one is (0..1). */
export function expProgress(species, exp, level) {
  const table = DATA.expTables[DATA.growth[species]];
  if (!table || level >= 100) return { toNext: 0, fraction: 1 };
  const from = table[level];
  const to = table[level + 1];
  return { toNext: to - exp, fraction: Math.min(1, Math.max(0, (exp - from) / (to - from))) };
}

/** The stats a Pokémon has at [level] (CalculateMonStats), in the game's order: HP, Atk, Def, Speed, Sp. Atk, Sp. Def. */
export function statsFor(species, level, ivs, evs, nature) {
  const base = DATA.baseStats.slice(species * 6, species * 6 + 6);
  const out = [];
  out[0] = species === 303 ? 1 : Math.floor((2 * base[0] + ivs[0] + Math.floor(evs[0] / 4)) * level / 100) + level + 10;
  for (let i = 1; i < 6; i++) {
    const n = Math.floor((2 * base[i] + ivs[i] + Math.floor(evs[i] / 4)) * level / 100) + 5;
    const up = Math.floor(nature / 5);
    const down = nature % 5;
    out[i] = up === down ? n : i - 1 === up ? Math.floor(n * 110 / 100) : i - 1 === down ? Math.floor(n * 90 / 100) : n;
  }
  return out;
}

/** Which stat a nature raises / lowers (indexes into the game's stat order), or null for a neutral one. */
export function natureEffect(nature) {
  const up = Math.floor(nature / 5) + 1;
  const down = (nature % 5) + 1;
  return up === down ? null : { up, down };
}

/** Hidden Power's type and power from the IVs (HP, Atk, Def, Speed, Sp. Atk, Sp. Def). */
export function hiddenPower(ivs) {
  const bit = (n, k) => (ivs[n] >> k) & 1;
  const order = [0, 1, 2, 3, 4, 5];
  let t = 0;
  let p = 0;
  order.forEach((s, i) => { t |= bit(s, 0) << i; p |= bit(s, 1) << i; });
  // Types skip Normal (0) and ??? (9): Fighting .. Dark.
  const types = [1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17];
  return { type: types[Math.floor(t * 15 / 63)], power: Math.floor(p * 40 / 63) + 30 };
}

export function genderOf(species, personality) {
  const ratio = DATA.genderRatios[species];
  if (ratio === 0) return 'male';
  if (ratio === 254) return 'female';
  if (ratio === 255 || ratio == null) return null;
  return (personality & 0xFF) < ratio ? 'female' : 'male';
}

export function abilityOf(species, abilityNum) {
  const a = DATA.abilities[species * 2 + abilityNum] || DATA.abilities[species * 2];
  return { id: a, name: DATA.abilityNames[a] ?? '' };
}

const GAMES = { 1: 'Sapphire', 2: 'Ruby', 3: 'Emerald', 4: 'FireRed', 5: 'LeafGreen', 15: 'Colosseum / XD' };
const BALLS = ['', 'Master Ball', 'Ultra Ball', 'Great Ball', 'Poke Ball', 'Safari Ball', 'Net Ball', 'Dive Ball', 'Nest Ball',
  'Repeat Ball', 'Timer Ball', 'Luxury Ball', 'Premier Ball'];
const LANGUAGES = { 1: 'Japanese', 2: 'English', 3: 'French', 4: 'Italian', 5: 'German', 7: 'Spanish' };

// ---- one Pokémon ----

/**
 * One BoxPokemon (80 bytes) at [off], decrypted (key = personality ^ OT id), its substructs put in order (Growth,
 * Attacks, EVs / condition, Misc). null for an empty slot.
 */
export function decodeBoxMon(b, off) {
  const personality = u32(b, off);
  const otId = u32(b, off + 4);
  const key = (personality ^ otId) >>> 0;
  const order = DATA.substructOrder[personality % 24];
  const d = new Uint8Array(48);
  const dv = new DataView(d.buffer);
  let sum = 0;
  for (let slot = 0; slot < 4; slot++) {
    const logical = order[slot];
    for (let w = 0; w < 3; w++) {
      const word = (u32(b, off + 0x20 + slot * 12 + w * 4) ^ key) >>> 0;
      dv.setUint32(logical * 12 + w * 4, word, true);
      sum = (sum + (word & 0xFFFF) + (word >>> 16)) & 0xFFFF;
    }
  }
  const checksumOk = sum === u16(b, off + 0x1C);
  const species = u16(d, 0);
  if (checksumOk && species === 0) return null;
  if (personality === 0 && otId === 0 && species === 0) return null;
  const flags = u8(b, off + 0x13);
  const language = u8(b, off + 0x12);
  const origins = u16(d, 38);
  const ivWord = u32(d, 40);
  const ribbons = u32(d, 44);
  const isEgg = ((ivWord >>> 30) & 1) === 1;
  const badEgg = (flags & 1) === 1 || !checksumOk || species >= MAX_SPECIES + 1;
  const ivs = [0, 1, 2, 3, 4, 5].map((i) => (ivWord >>> (i * 5)) & 0x1F);
  const evs = [0, 1, 2, 3, 4, 5].map((i) => d[24 + i]);
  const exp = u32(d, 4);
  const ppBonuses = d[8];
  const moves = [0, 1, 2, 3].map((i) => u16(d, 12 + i * 2));
  const pp = [0, 1, 2, 3].map((i) => d[20 + i]);
  const tid = otId & 0xFFFF;
  const sid = otId >>> 16;
  const shiny = ((tid ^ sid ^ (personality >>> 16) ^ (personality & 0xFFFF)) & 0xFFFF) < 8;
  const nature = personality % 25;
  const abilityNum = (ivWord >>> 31) & 1;
  const metGame = (origins >> 7) & 0xF;
  const japanese = language === 1;
  return {
    personality, otId, tid, sid, species, badEgg, isEgg, checksumOk,
    nickname: japanese ? null : decodeText(b, off + 0x08, 10) || null,
    otName: japanese ? '' : decodeText(b, off + 0x14, 7),
    otGender: (origins >> 15) & 1 ? 'female' : 'male',
    language: LANGUAGES[language] ?? '',
    heldItem: u16(d, 2), exp, friendship: d[9], ppBonuses,
    moves, pp, maxPp: moves.map((m, i) => maxPp(m, (ppBonuses >> (i * 2)) & 3)),
    evs, ivs, contest: [0, 1, 2, 3, 4, 5].map((i) => d[30 + i]),
    pokerus: d[36], metLocation: d[37], metLevel: origins & 0x7F, metGame: GAMES[metGame] ?? '', ball: BALLS[(origins >> 11) & 0xF] ?? '',
    ribbons: countRibbons(ribbons), fateful: (ribbons >>> 31) === 1, markings: u8(b, off + 0x1B),
    shiny, nature, abilityNum, gender: isEgg ? null : genderOf(species, personality), level: levelFor(species, exp),
  };
}

function maxPp(move, bonus) {
  const base = DATA.moves[move]?.pp ?? 0;
  return base + Math.floor(base * bonus / 5);
}

/** The ribbons word: five contest categories (3 bits each, a rank 0-4) and twelve single ribbons. */
function countRibbons(word) {
  let n = 0;
  for (let i = 0; i < 5; i++) n += (word >>> (i * 3)) & 7;
  for (let i = 15; i < 27; i++) n += (word >>> i) & 1;
  return n;
}

/** A Pokémon as the pages show it: [raw] from decodeBoxMon, with a party one's level / HP / stats / status on top. */
function describe(raw, party = null) {
  const level = party ? party.level : raw.level;
  const stats = party?.stats ?? statsFor(raw.species, level, raw.ivs, raw.evs, raw.nature);
  return {
    ...raw,
    level,
    name: raw.isEgg ? 'Egg' : speciesName(raw.species),
    displayName: raw.isEgg ? 'Egg' : raw.nickname || speciesName(raw.species),
    dex: nationalDex(raw.species),
    types: speciesTypes(raw.species),
    ability: abilityOf(raw.species, raw.abilityNum),
    stats,
    hp: party ? party.hp : stats[0],
    status: party ? statusOf(party.status) : '',
    hiddenPower: hiddenPower(raw.ivs),
    progress: expProgress(raw.species, raw.exp, level),
    // The names the pages show, here so a DS save's reader (nds.js) can give its own.
    moveList: raw.moves.map((id, i) => {
      if (!id) return null;
      const m = DATA.moves[id];
      return { id, name: m?.name ?? `Move #${id}`, type: m?.type ?? 0, power: m?.power ?? 0, accuracy: m?.accuracy ?? 0, pp: raw.pp[i], maxPp: raw.maxPp[i] };
    }),
    itemName: raw.heldItem ? itemName(raw.heldItem) : '',
    placeName: placeName(raw.metLocation),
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

const POCKET_LABELS = {
  FRLG: { items: 'Items', key: 'Key Items', balls: 'Poke Balls', tmhm: 'TM Case', berries: 'Berry Pouch' },
  other: { items: 'Items', key: 'Key Items', balls: 'Poke Balls', tmhm: 'TMs & HMs', berries: 'Berries' },
};

/**
 * Everything the pages show from a save: `{ ok: true, game, trainer, party, boxes, bag, dex, badges }`, or `{ ok: false,
 * why }`. [names]: whether the game uses the retail games' Pokémon / move / item lists (a hack with its own gets the
 * trainer only, `party` / `boxes` / `bag` / `dex` null).
 */
export function readGen3(bytes, { names = true, only = null } = {}) {
  const p = parseSave(bytes, only);
  if (!p.ok) return p;
  const { format: f, sb2, sb1, storage } = p;
  const key = f.key >= 0 ? u32(sb2, f.key) : 0;
  const key16 = key & 0xFFFF;
  const flag = (id) => ((sb1[f.flags + (id >> 3)] >> (id & 7)) & 1) === 1;
  const variable = (id) => u16(sb1, f.vars + (id - 0x4000) * 2);
  const trainer = {
    name: decodeText(sb2, 0, 7),
    gender: sb2[8] ? 'female' : 'male',
    id: u16(sb2, 0x0A),
    secretId: u16(sb2, 0x0C),
    hours: u16(sb2, 0x0E), minutes: sb2[0x10], seconds: sb2[0x11],
    money: (u32(sb1, f.money) ^ key) >>> 0,
    coins: (u16(sb1, f.coins) ^ key16) & 0xFFFF,
    saveCount: p.counter,
  };
  const badges = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => flag(f.badgeFlag + i));
  // FireRed / LeafGreen link with Ruby / Sapphire / Emerald only after the Sevii Islands (FLAG_SYS_CAN_LINK_WITH_RS).
  const game = { family: f.id, label: f.label, linkRs: f.linkRsFlag ? flag(f.linkRsFlag) : true };
  if (!names) return { ok: true, game, trainer, badges, party: null, boxes: null, bag: null, dex: null };

  const partyCount = Math.min(sb1[f.partyCount], 6);
  const party = [];
  for (let i = 0; i < partyCount; i++) {
    const off = f.party + i * PARTY_MON;
    const raw = decodeBoxMon(sb1, off);
    if (!raw) continue;
    party.push(describe(raw, {
      status: u32(sb1, off + 0x50), level: sb1[off + 0x54], hp: u16(sb1, off + 0x56),
      stats: [0, 1, 2, 3, 4, 5].map((s) => u16(sb1, off + 0x58 + s * 2)),
    }));
  }

  const boxes = [];
  const namesOff = 4 + BOXES * BOX_SLOTS * BOX_MON;
  for (let box = 0; box < BOXES; box++) {
    const mons = [];
    for (let slot = 0; slot < BOX_SLOTS; slot++) {
      const raw = decodeBoxMon(storage, 4 + (box * BOX_SLOTS + slot) * BOX_MON);
      mons.push(raw ? describe(raw) : null);
    }
    boxes.push({ name: decodeText(storage, namesOff + box * 9, 9) || `BOX ${box + 1}`, mons });
  }

  const labels = f.id === 'FRLG' ? POCKET_LABELS.FRLG : POCKET_LABELS.other;
  let off = f.pocketsOff;
  const bag = f.pockets.map(([pocket, slots]) => {
    const items = [];
    for (let i = 0; i < slots; i++) {
      const o = off + i * 4;
      const id = u16(sb1, o);
      // The PC's items have no key; the bag's quantities are XORed with its low half (0 on Ruby / Sapphire).
      // ITEM_TM01 (289) .. ITEM_HM08 (346): the move each teaches (gTMHMMoves).
      const teaches = id >= 289 && id <= 346 ? DATA.moves[DATA.tmHmMoves[id - 289]]?.name ?? null : null;
      if (id) items.push({ id, name: itemName(id), teaches, quantity: (u16(sb1, o + 2) ^ key16) & 0xFFFF });
    }
    off += slots * 4;
    return { pocket, label: labels[pocket], items };
  });

  // The Pokédex: owned[] at +0x10, seen[] at +0x44 of SaveBlock2.pokedex (+0x18), a bit per National Dex number.
  const dexBit = (o, n) => ((sb2[0x18 + o + ((n - 1) >> 3)] >> ((n - 1) & 7)) & 1) === 1;
  const entries = [];
  for (let species = 1; species < MAX_SPECIES; species++) {
    const n = DATA.national[species];
    if (n < 1 || n > 386) continue;
    const regional = f.regional === 'kanto' ? (n <= 151 ? n : 0) : DATA.hoenn[species];
    const inRegion = regional > 0 && regional <= (f.regional === 'kanto' ? 151 : 202);
    entries[n] = { national: n, regional, inRegion, species, name: speciesName(species), types: speciesTypes(species), seen: dexBit(0x44, n), caught: dexBit(0x10, n) };
  }
  const list = entries.filter(Boolean);
  const nationalOn = sb2[f.nationalMagicOff] === f.nationalMagic && variable(f.nationalVar) === f.nationalVarValue && flag(f.nationalFlag);
  const reg = list.filter((e) => e.inRegion);
  const dex = {
    entries: list,
    national: nationalOn,
    regionName: f.regional === 'kanto' ? 'Kanto' : 'Hoenn',
    seen: list.filter((e) => e.seen).length,
    caught: list.filter((e) => e.caught).length,
    regionalSize: reg.length,
    regionalSeen: reg.filter((e) => e.seen).length,
    regionalCaught: reg.filter((e) => e.caught).length,
  };
  return { ok: true, game, trainer, badges, party, boxes, bag, dex };
}

/** Whether [title] (the library's name for the ROM, which the app puts on the cloud save) is a retail game, or a retail game
 * run through the randomizer: those keep the games' own Pokémon, moves and items. */
export function usesRetailNames(title, retailTitles) {
  const t = String(title ?? '').replace(/\s*\(Randomized\)$/, '');
  return retailTitles.has(t);
}

export { EGG, checksum as sectorChecksum, chunkSize, SECTOR, SECTORS, DATA_SIZE, SIGNATURE, STORAGE_SIZE };
