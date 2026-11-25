// A Gen 3 save file (Ruby / Sapphire / Emerald / FireRed / LeafGreen's 128 KB flash, and the ROM hacks the app's save
// editor reads) read in the browser for the /cloud/ pages: the app's companion/data/save/ (Gen3SaveFile.kt,
// Gen3SaveData.kt, Gen3BoxMon.kt, CfruSave.kt, Gen3MonRules.kt) in JavaScript, read only. Pure, so
// test/saves-gen3.test.js runs it as it is. Keep the two in step.
//
// The layout: two save slots of 14 sectors of 4 KB (0xF80 bytes of data, then the sector's id, a checksum, the signature
// 0x08012025 and the save counter); the game loads the newer slot whose 14 sectors are all valid. Sector 0 holds
// SaveBlock2 (trainer, Pokédex), 1-4 SaveBlock1 (party, bag, flags), 5-13 the PC. Each sector's checksum covers its
// chunk of its block, and the blocks' sizes differ by game, so the checksums also tell the games apart.
//
// A ROM hack's save is read with its SHEET (the app's Gen3WebSheet: its layout and its rules, built on the player's device
// from their own ROM): `sheetFormat(sheet)` and `sheetRules(sheet)`. Without one, a save is read as a retail game's, with
// the retail games' tables (gen3-data.json).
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
const BOX_NAME = 9;

/** The bag's pockets back to back from [start], 4 bytes a slot: [pocket, offset, slots]. */
function inRow(start, list) {
  let off = start;
  return list.map(([pocket, slots]) => { const p = [pocket, off, slots]; off += slots * 4; return p; });
}

/** Defaults a format has unless it says otherwise (the retail games'). */
const BASE = {
  storage: STORAGE_SIZE, blockLead: 0, boxes: BOXES, cfru: false, cfruLite: false, signature: SIGNATURE,
  dexOwnedSb1: -1, dexSeenSb1: -1, retail: true,
};

/** global.h's offsets per game family (the app's Gen3SaveFormat). */
export const FORMATS = {
  RS: {
    ...BASE, id: 'RS', label: 'Ruby / Sapphire', sb2: 0x890, sb1: 0x3AC0, partyCount: 0x234, party: 0x238, money: 0x490, key: -1, coins: 0x494,
    flags: 0x1220, vars: 0x1340, seen1: 0x938, seen2: 0x3A8C, nationalMagicOff: 0x1A, nationalMagic: 0xDA, nationalVar: 0x4046, nationalVarValue: 0x302, nationalFlag: 0x836,
    badgeFlag: 0x807, regional: 'hoenn', stackMax: 99, pocketsOff: 0x560,
    pockets: inRow(0x560, [['items', 20], ['key', 20], ['balls', 16], ['tmhm', 64], ['berries', 46]]),
  },
  E: {
    ...BASE, id: 'E', label: 'Emerald', sb2: 0xF2C, sb1: 0x3D88, partyCount: 0x234, party: 0x238, money: 0x490, key: 0xAC, coins: 0x494,
    flags: 0x1270, vars: 0x139C, seen1: 0x988, seen2: 0x3B24, nationalMagicOff: 0x1A, nationalMagic: 0xDA, nationalVar: 0x4046, nationalVarValue: 0x302, nationalFlag: 0x896,
    badgeFlag: 0x867, regional: 'hoenn', stackMax: 99, pocketsOff: 0x560,
    pockets: inRow(0x560, [['items', 30], ['key', 30], ['balls', 16], ['tmhm', 64], ['berries', 46]]),
  },
  FRLG: {
    ...BASE, id: 'FRLG', label: 'FireRed / LeafGreen', sb2: 0xF24, sb1: 0x3D68, partyCount: 0x34, party: 0x38, money: 0x290, key: 0xF20, coins: 0x294,
    flags: 0xEE0, vars: 0x1000, seen1: 0x5F8, seen2: 0x3A18, nationalMagicOff: 0x1B, nationalMagic: 0xB9, nationalVar: 0x404E, nationalVarValue: 0x6258, nationalFlag: 0x840,
    badgeFlag: 0x820, linkRsFlag: 0x844, regional: 'kanto', stackMax: 999, pocketsOff: 0x310,
    pockets: inRow(0x310, [['items', 42], ['key', 30], ['balls', 13], ['tmhm', 58], ['berries', 43]]),
  },
};

/** The retail family a hack's save is shaped like, for the pages' wording: FireRed's SaveBlock1 or Emerald's. */
const shapeOf = (f) => (f.party === 0x38 ? 'FRLG' : 'E');

/**
 * A hack's layout from its sheet (the app's Gen3SaveFormat, sent as Gen3WebSheet's "format"), in the shape of [FORMATS]'
 * entries. Its id is the app's format name (UNBOUND, SEAGLASS, ...): never one of the retail ids.
 */
export function sheetFormat(sheet) {
  const s = sheet.format;
  return {
    ...BASE, ...s, retail: false, shape: shapeOf(s),
    dexOwnedSb1: s.dexOwnedSb1 ?? -1, dexSeenSb1: s.dexSeenSb1 ?? -1, linkRsFlag: s.linkRsFlag >= 0 ? s.linkRsFlag : undefined,
    // A randomized retail cart's sheet keeps its game's region; a hack's regional dex is its own.
    badgeFlag: s.badgeFlag ?? null, regional: s.kanto ? 'kanto' : ['EMERALD', 'RUBY_SAPPHIRE'].includes(s.id) ? 'hoenn' : 'own',
    pockets: s.pockets.map(([pocket, off, slots]) => [pocket, off, slots]),
  };
}

const u8 = (b, o) => b[o];
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const put16 = (b, o, v) => { b[o] = v & 0xFF; b[o + 1] = (v >>> 8) & 0xFF; };
const put32 = (b, o, v) => { put16(b, o, v & 0xFFFF); put16(b, o + 2, (v >>> 16) & 0xFFFF); };

// ---- the rules: what the game knows that its save doesn't ----

/**
 * The lookups a save reads with (the app's Gen3Rules): the retail games' ([RETAIL], gen3-data.json), or a hack's from
 * its sheet ([sheetRules]). `species(id)` is a name or null; `types` null where the rules don't know them (a hack's).
 */
export const RETAIL = {
  retail: true, family: 'retail', egg: 412, nationalCount: 386, plain: false, packed: false, hiddenAbilityBit: false, shedinja: 303,
  species: (id) => DATA.species[id] || null,
  national: (id) => DATA.national[id] ?? 0,
  types: (id) => DATA.types[id] ?? [0, 0],
  abilities: (id) => { const a = DATA.abilities[id * 2]; const b = DATA.abilities[id * 2 + 1]; return b && b !== a ? [a, b] : [a]; },
  abilityName: (a) => DATA.abilityNames[a] ?? '',
  genderRatio: (id) => DATA.genderRatios[id],
  baseStats: (id) => DATA.baseStats.slice(id * 6, id * 6 + 6),
  expTable: (id) => DATA.expTables[DATA.growth[id]] ?? null,
  move: (id) => DATA.moves[id] ?? null,
  item: (id) => DATA.items[id] || '',
  isHm: (id) => id >= 339 && id <= 346,
  tmMove: (id) => (id >= 289 && id <= 346 ? DATA.tmHmMoves[id - 289] : 0),
  place: (id) => DATA.places[id] || '',
  tradeEvolutions: () => DATA.trade.evolutions,
};

/** A hack's rules from its sheet (the app's Gen3WebSheet "rules"). */
export function sheetRules(sheet) {
  const r = sheet.rules;
  const sp = (id) => r.species[id] ?? null;
  return {
    retail: false, family: r.family, egg: r.egg, nationalCount: r.nationalCount, plain: !!r.plainRecords, packed: !!r.packedRecords,
    hiddenAbilityBit: !!r.hiddenAbilityBit, shedinja: r.shedinja,
    species: (id) => sp(id)?.[0] ?? null,
    national: (id) => sp(id)?.[1] ?? 0,
    // Its own type ids, named by [typeNames] (an older app's sheet has none: no types then).
    types: (id) => sp(id)?.[7] ?? null,
    typeNames: r.typeNames && Object.keys(r.typeNames).length ? Object.fromEntries(Object.entries(r.typeNames).map(([k, v]) => [k, typeLabel(v)])) : null,
    hiddenPower: !!r.hiddenPower,
    abilities: (id) => sp(id)?.[4] ?? [0],
    abilityName: (a) => r.abilityNames[a] ?? '',
    genderRatio: (id) => sp(id)?.[2] ?? 255,
    baseStats: (id) => sp(id)?.[5] ?? [0, 0, 0, 0, 0, 0],
    expTable: (id) => (sp(id) ? r.expTables[sp(id)[3]] : null),
    regional: (id) => sp(id)?.[6] === 1,
    move: (id) => (r.moves[id] ? { name: r.moves[id][0], pp: r.moves[id][1], type: r.moves[id][2] ?? null } : null),
    item: (id) => r.items[id]?.[0] ?? '',
    pocketOf: (id) => r.items[id]?.[1] ?? null,
    isHm: (id) => ((r.items[id]?.[2] ?? 0) & 2) !== 0,
    isMail: (id) => ((r.items[id]?.[2] ?? 0) & 1) !== 0,
    tmMove: (id) => r.items[id]?.[3] ?? 0,
    place: () => '',
    tradeEvolutions: () => r.tradeEvolutions.map(([species, item, into]) => ({ species, item, into })),
  };
}

// ---- CFRU's save (Unbound, Radical Red): CfruSave.kt ----

export const CFRU = {
  SB2: 0xF24, SB1: 0x3D68, STORAGE: 0x83D0, CHUNK: 0xFF0, PARASITE: 0xEC4, EXTRA_SECTOR: 30, BOXES: 25, RECORD: 58,
  /** The sector tails the parasite fills, in order: [sector id, offset, length]. */
  TAILS: [[0, 0xF24, 0xCC], [4, 0x3D68 - 3 * 0xFF0, 0x258], [13, 0x83D0 - 8 * 0xFF0, 0xBA0]],
};
CFRU.EXTRA = 2 * CFRU.CHUNK;
CFRU.PARASITE_AT = CFRU.SB1;
CFRU.EXTRA_AT = CFRU.SB1 + CFRU.PARASITE;

/** The editor's PC of [boxes] boxes: the current box (4 bytes), the records, the names, the wallpapers. */
export const boxNamesOff = (boxes) => 4 + boxes * BOX_SLOTS * BOX_MON;
const storageSize = (boxes) => boxNamesOff(boxes) + boxes * BOX_NAME + boxes;

function cfruRecordPlace(box, slot) {
  if (box < 19) return ['storage', 4 + (box * BOX_SLOTS + slot) * CFRU.RECORD];
  if (box < 22) return ['extra', 0xB0C + ((box - 19) * BOX_SLOTS + slot) * CFRU.RECORD];
  if (box < 24) return ['sb1', 0x1F08 + ((box - 22) * BOX_SLOTS + slot) * CFRU.RECORD];
  return ['sb2', 0xB0 + slot * CFRU.RECORD];
}
const cfruNameOff = (box) => (box < 14 ? 0x8344 + box * BOX_NAME : 0x8344 - (box - 13) * BOX_NAME);
const cfruWallpaperOff = (box) => (box < 14 ? 0x83C2 + box : 0x8128 + (box - 14));

/** CFRU's 58-byte CompressedPokemon at [off] as the 80-byte record (CreateBoxMonFromCompressedMon: the PP worked out). */
function fromCompressed(c, off, rules) {
  const out = new Uint8Array(BOX_MON);
  let empty = true;
  for (let i = 0; i < CFRU.RECORD; i++) if (c[off + i]) { empty = false; break; }
  if (empty) return out;
  out.set(c.subarray(off, off + 0x1C), 0);
  const d = out.subarray(0x20);
  d.set(c.subarray(off + 0x1C, off + 0x1C + 11), 0);
  let packed = 0n;
  for (let i = 0; i < 5; i++) packed |= BigInt(c[off + 0x27 + i]) << BigInt(8 * i);
  const bonuses = c[off + 0x24];
  for (let i = 0; i < 4; i++) {
    const move = Number((packed >> BigInt(10 * i)) & 0x3FFn);
    put16(d, 12 + i * 2, move);
    const base = move === 0 ? 0 : rules.move(move)?.pp ?? 0;
    d[20 + i] = base + Math.floor(base * 20 * ((bonuses >> (2 * i)) & 3) / 100);
  }
  d.set(c.subarray(off + 0x2C, off + 0x2C + 6), 24);
  d.set(c.subarray(off + 0x32, off + 0x32 + 8), 36);
  return out;
}

/** The 80-byte record [rec] packed the way CFRU packs it into a box (CreateCompressedMonFromBoxMon). */
export function toCompressed(rec) {
  const out = new Uint8Array(CFRU.RECORD);
  if (rec.every((x) => x === 0)) return out;
  out.set(rec.subarray(0, 0x1C), 0);
  const d = rec.subarray(0x20);
  out.set(d.subarray(0, 11), 0x1C);
  let packed = 0n;
  for (let i = 0; i < 4; i++) {
    const move = u16(d, 12 + i * 2);
    if (move > 0x3FF) throw new Error(`move ${move}`);
    packed |= BigInt(move) << BigInt(10 * i);
  }
  for (let i = 0; i < 5; i++) out[0x27 + i] = Number((packed >> BigInt(8 * i)) & 0xFFn);
  out.set(d.subarray(24, 30), 0x2C);
  out.set(d.subarray(36, 44), 0x32);
  return out;
}

/** CFRU's blocks as the file has them ({ sb2, sb1, storage, parasite, extra }) in the editor's shape (CfruSave.toVirtual). */
export function cfruToVirtual(real, rules, lite) {
  if (lite) return { sb2: real.sb2.slice(), sb1: concat(real.sb1, real.parasite), storage: real.storage.slice() };
  const region = { storage: real.storage, extra: real.extra, sb1: real.sb1, sb2: real.sb2 };
  const storage = new Uint8Array(storageSize(CFRU.BOXES));
  storage.set(real.storage.subarray(0, 4), 0);
  const names = boxNamesOff(CFRU.BOXES);
  for (let box = 0; box < CFRU.BOXES; box++) {
    for (let slot = 0; slot < BOX_SLOTS; slot++) {
      const [where, off] = cfruRecordPlace(box, slot);
      storage.set(fromCompressed(region[where], off, rules), 4 + (box * BOX_SLOTS + slot) * BOX_MON);
    }
    storage.set(real.storage.subarray(cfruNameOff(box), cfruNameOff(box) + BOX_NAME), names + box * BOX_NAME);
    storage[names + CFRU.BOXES * BOX_NAME + box] = real.storage[cfruWallpaperOff(box)];
  }
  // The boxes kept in SaveBlock2 / SaveBlock1 / sectors 30 and 31 are the PC's: blank in the editor's blocks.
  const sb2 = real.sb2.slice();
  const sb1 = concat(real.sb1, real.parasite, real.extra);
  for (let box = 19; box < CFRU.BOXES; box++) {
    const [where, off] = cfruRecordPlace(box, 0);
    const n = BOX_SLOTS * CFRU.RECORD;
    if (where === 'extra') sb1.fill(0, CFRU.EXTRA_AT + off, CFRU.EXTRA_AT + off + n);
    else if (where === 'sb1') sb1.fill(0, off, off + n);
    else if (where === 'sb2') sb2.fill(0, off, off + n);
  }
  return { sb2, sb1, storage };
}

/** The editor's blocks back in CFRU's places ([old]: what the editor doesn't hold) (CfruSave.toReal). */
export function cfruToReal(v, old, lite) {
  if (lite) {
    return { sb2: v.sb2.slice(), sb1: v.sb1.slice(0, CFRU.SB1), storage: v.storage.slice(), parasite: v.sb1.slice(CFRU.PARASITE_AT, CFRU.PARASITE_AT + CFRU.PARASITE), extra: new Uint8Array(0) };
  }
  const sb2 = v.sb2.slice();
  const sb1 = v.sb1.slice(0, CFRU.SB1);
  const parasite = v.sb1.slice(CFRU.PARASITE_AT, CFRU.PARASITE_AT + CFRU.PARASITE);
  const extra = v.sb1.slice(CFRU.EXTRA_AT, CFRU.EXTRA_AT + CFRU.EXTRA);
  const storage = old.storage.slice();
  storage.set(v.storage.subarray(0, 4), 0);
  const region = { storage, extra, sb1, sb2 };
  const names = boxNamesOff(CFRU.BOXES);
  for (let box = 0; box < CFRU.BOXES; box++) {
    for (let slot = 0; slot < BOX_SLOTS; slot++) {
      const [where, off] = cfruRecordPlace(box, slot);
      const at = 4 + (box * BOX_SLOTS + slot) * BOX_MON;
      region[where].set(toCompressed(v.storage.subarray(at, at + BOX_MON)), off);
    }
    storage.set(v.storage.subarray(names + box * BOX_NAME, names + box * BOX_NAME + BOX_NAME), cfruNameOff(box));
    storage[cfruWallpaperOff(box)] = v.storage[names + CFRU.BOXES * BOX_NAME + box];
  }
  return { sb2, sb1, storage, parasite, extra };
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// ---- sectors and slots ----

/** sSaveSlotLayout's size for sector [id] of [f]. */
function chunkSize(f, id) {
  const part = (size, n, chunk) => Math.min(Math.max(size - n * chunk, 0), chunk);
  if (f.cfru) {
    if (id === 0) return CFRU.SB2;
    if (id <= 4) return part(CFRU.SB1, id - 1, CFRU.CHUNK);
    return part(CFRU.STORAGE, id - 5, CFRU.CHUNK);
  }
  if (id === 0) return f.sb2 + f.blockLead;
  if (id <= 4) return part(f.sb1 + f.blockLead, id - 1, DATA_SIZE);
  return part(f.storage, id - 5, DATA_SIZE);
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
    if (u32(b, off + 0xFF8) !== f.signature) continue;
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

/** [f]'s blocks from slot [s] of [bytes] (the editor's shape: a CFRU save's turned into it, a lead cut off). */
function blocksOf(bytes, f, s, rules) {
  if (f.cfru) {
    const sb2 = new Uint8Array(CFRU.SB2);
    const sb1 = new Uint8Array(CFRU.SB1);
    const storage = new Uint8Array(CFRU.STORAGE);
    const parasite = new Uint8Array(CFRU.PARASITE);
    let p = 0;
    const tails = new Map(CFRU.TAILS.map(([id, at, len]) => { const t = [at, len, p]; p += len; return [id, t]; }));
    for (let id = 0; id < SECTORS; id++) {
      const at = s.base[id];
      const size = chunkSize(f, id);
      const src = bytes.subarray(at, at + size);
      if (id === 0) sb2.set(src);
      else if (id <= 4) sb1.set(src, (id - 1) * CFRU.CHUNK);
      else storage.set(src, (id - 5) * CFRU.CHUNK);
      const t = tails.get(id);
      if (t) parasite.set(bytes.subarray(at + t[0], at + t[0] + t[1]), t[2]);
    }
    const x = CFRU.EXTRA_SECTOR * SECTOR;
    const extra = f.cfruLite ? new Uint8Array(0)
      : concat(bytes.subarray(x, x + CFRU.CHUNK), bytes.subarray(x + SECTOR, x + SECTOR + CFRU.CHUNK));
    const real = { sb2, sb1, storage, parasite, extra };
    return { ...cfruToVirtual(real, rules, f.cfruLite), real };
  }
  const lead = f.blockLead;
  const sb2 = new Uint8Array(f.sb2 + lead);
  const sb1 = new Uint8Array(f.sb1 + lead);
  const storage = new Uint8Array(f.storage);
  for (let id = 0; id < SECTORS; id++) {
    const at = s.base[id];
    const size = chunkSize(f, id);
    const src = bytes.subarray(at, at + size);
    if (id === 0) sb2.set(src);
    else if (id <= 4) sb1.set(src, (id - 1) * DATA_SIZE);
    else storage.set(src, (id - 5) * DATA_SIZE);
  }
  return { sb2: sb2.slice(lead), sb1: sb1.slice(lead), storage, lead2: sb2.slice(0, lead), lead1: sb1.slice(0, lead) };
}

/**
 * The blocks of the slot the game would load: with a [sheet], in its hack's layout only; else trying each retail family's
 * block sizes ([only]: one of them). `{ ok: true, format, rules, slot, counter, rotation, sb2, sb1, storage, other }`, or
 * `{ ok: false, why }` (empty, corrupted, or another engine's save).
 */
export function parseSave(bytes, only = null, sheet = null) {
  if (bytes.length < 2 * SECTORS * SECTOR) return { ok: false, why: 'small' };
  const rules = sheet ? sheetRules(sheet) : RETAIL;
  const formats = sheet ? [sheetFormat(sheet)] : only ? [FORMATS[only]] : [FORMATS.E, FORMATS.FRLG, FORMATS.RS];
  let sawEmpty = false;
  const found = [];
  for (const f of formats) {
    if (f.cfru && !f.cfruLite && bytes.length < (CFRU.EXTRA_SECTOR + 2) * SECTOR) continue;
    const slots = [readSlot(bytes, 0, f), readSlot(bytes, 1, f)];
    const good = [0, 1].filter((i) => slots[i].status === 'ok');
    if (!good.length) { sawEmpty ||= slots.every((s) => s.status === 'empty'); continue; }
    const pick = good.length === 1 ? good[0] : newer(slots[0].counter, slots[1].counter);
    const s = slots[pick];
    let blocks;
    try { blocks = blocksOf(bytes, f, s, rules); } catch { continue; }
    // rotation: where sector 0 sits in its slot (the next save goes one further: gen3-edit.js).
    found.push({ ok: true, format: f, rules, slot: pick, counter: s.counter, rotation: (s.base[0] / SECTOR) % SECTORS, ...blocks, other: slots[1 - pick].status });
  }
  if (!found.length) return { ok: false, why: sawEmpty ? 'empty' : 'unreadable' };
  if (found.length === 1) return found[0];
  // A family's checksums also hold for another whose blocks are a few bytes longer when those bytes are blank (FireRed's
  // in Emerald's sizes, Ruby's in Emerald's), so of the families whose checksums hold, the one whose layout makes sense
  // wins: a real party, believable money, real items.
  // On a tie the smaller blocks win: their checksums can only hold for the longer ones when the extra bytes are blank
  // (a Ruby save, whose SaveBlock2 has no encryption key where Emerald's has one, reads the same either way otherwise).
  return found.map((p) => ({ p, score: layoutScore(p) })).sort((a, b) => b.score - a.score || a.p.format.sb2 - b.p.format.sb2)[0].p;
}

/** How well a save's blocks read as [p.format]'s: higher is better. */
function layoutScore({ format: f, sb2, sb1, rules }) {
  let score = 0;
  const count = sb1[f.partyCount];
  if (count >= 1 && count <= 6) {
    score += 2;
    for (let i = 0; i < count; i++) {
      const off = f.party + i * PARTY_MON;
      const raw = decodeBoxMon(sb1, off, rules);
      if (raw?.checksumOk && raw.species > 0 && raw.species < rules.egg) score += 3;
      const level = sb1[off + 0x54];
      if (level >= 1 && level <= 100) score += 1;
    }
  } else if (count > 6) score -= 5;
  const key = f.key >= 0 ? u32(sb2, f.key) : 0;
  if (((u32(sb1, f.money) ^ key) >>> 0) <= 999999) score += 3; else score -= 3;
  let good = 0;
  let bad = 0;
  for (const [, off, slots] of f.pockets) {
    for (let i = 0; i < slots; i++) {
      const id = u16(sb1, off + i * 4);
      const q = (u16(sb1, off + i * 4 + 2) ^ key) & 0xFFFF;
      if (!id) continue;
      if (id < 377 && q >= 1 && q <= 999) good++; else bad++;
    }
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

// ---- species facts (the retail games'; a hack's go through its rules) ----

export const speciesName = (id, rules = RETAIL) => rules.species(id) || `#${id}`;
export const nationalDex = (id, rules = RETAIL) => rules.national(id) ?? 0;
export const moveInfo = (id) => DATA.moves[id] ?? null;
export const itemName = (id, rules = RETAIL) => rules.item(id) || (id ? `Item #${id}` : '');
/**
 * The type names the pages draw with: the retail games' by default, a ROM hack's (its sheet's) while its save is shown
 * ([setTypeNames]: its own ids, its FAIRY, Orange Islands' CRYSTL...).
 */
let shownTypeNames = null;
export function setTypeNames(names) { shownTypeNames = names ?? null; }
export const shownTypes = () => shownTypeNames;
export const typeName = (t) => (shownTypeNames ? shownTypeNames[t] ?? '' : DATA.typeNames[t] ?? '');

/** A ROM's type name as the pages write it: the games' short ones in full (FIGHT, ELECTR, PSYCHC, CRYSTL), in title case. */
const LONG_TYPES = { FIGHT: 'FIGHTING', ELECTR: 'ELECTRIC', PSYCHC: 'PSYCHIC', CRYSTL: 'CRYSTAL' };
export function typeLabel(name) {
  const n = String(name ?? '').toUpperCase();
  const full = LONG_TYPES[n] ?? n;
  return full === '???' ? '???' : full.charAt(0) + full.slice(1).toLowerCase();
}
export const natureName = (n) => DATA.natures[n] ?? '';
export const placeName = (id, rules = RETAIL) => {
  if (id === 0xFD) return 'In-game trade';
  if (id === 0xFE) return 'Fateful encounter';
  if (id === 0xFF) return 'Colosseum / XD';
  return rules.place(id);
};
export const speciesTypes = (id, rules = RETAIL) => rules.types(id);

const EGG = 412;

export function levelFor(species, exp, rules = RETAIL) {
  const table = rules.expTable(species);
  if (!table) return 0;
  let level = 1;
  while (level < 100 && exp >= table[level + 1]) level++;
  return level;
}

/** EXP to the next level and how far along this one is (0..1). */
export function expProgress(species, exp, level, rules = RETAIL) {
  const table = rules.expTable(species);
  if (!table || level >= 100) return { toNext: 0, fraction: 1 };
  const from = table[level];
  const to = table[level + 1];
  return { toNext: to - exp, fraction: Math.min(1, Math.max(0, (exp - from) / (to - from))) };
}

/** The stats a Pokémon has at [level] (CalculateMonStats), in the game's order: HP, Atk, Def, Speed, Sp. Atk, Sp. Def. */
export function statsFor(species, level, ivs, evs, nature, rules = RETAIL) {
  const base = rules.baseStats(species);
  const out = [];
  out[0] = species === rules.shedinja ? 1 : Math.floor((2 * base[0] + ivs[0] + Math.floor(evs[0] / 4)) * level / 100) + level + 10;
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

export function genderOf(species, personality, rules = RETAIL) {
  const ratio = rules.genderRatio(species);
  if (ratio === 0) return 'male';
  if (ratio === 254) return 'female';
  if (ratio === 255 || ratio == null) return null;
  return (personality & 0xFF) < ratio ? 'female' : 'male';
}

/** GetAbilityBySpecies: the ability [abilityNum] picks of the species', else its first. */
export function abilityOf(species, abilityNum, rules = RETAIL) {
  const list = rules.abilities(species);
  const a = list[abilityNum] ?? list[0];
  return { id: a, name: rules.abilityName(a) };
}

const GAMES = { 1: 'Sapphire', 2: 'Ruby', 3: 'Emerald', 4: 'FireRed', 5: 'LeafGreen', 15: 'Colosseum / XD' };
const BALLS = ['', 'Master Ball', 'Ultra Ball', 'Great Ball', 'Poke Ball', 'Safari Ball', 'Net Ball', 'Dive Ball', 'Nest Ball',
  'Repeat Ball', 'Timer Ball', 'Luxury Ball', 'Premier Ball'];
const LANGUAGES = { 1: 'Japanese', 2: 'English', 3: 'French', 4: 'Italian', 5: 'German', 7: 'Spanish' };
/** pokeemerald-expansion's 21-bit experience and its shiny flip (+0x1E's bit 14). */
const EXP_MASK = 0x1FFFFF;
const SHINY_MODIFIER = 0x4000;

// ---- one Pokémon ----

/**
 * The 48 data bytes of the BoxPokemon at [off] in Growth / Attacks / EVs / Misc order and whether its checksum holds:
 * decrypted (key = personality ^ OT id, the substructs in personality % 24's order), or as they are for a CFRU game's
 * plain records ([rules].plain, checksum 0).
 */
export function recordData(b, off, rules = RETAIL) {
  const d = new Uint8Array(48);
  if (rules.plain) { d.set(b.subarray(off + 0x20, off + BOX_MON)); return { d, checksumOk: true }; }
  const personality = u32(b, off);
  const key = (personality ^ u32(b, off + 4)) >>> 0;
  const order = DATA.substructOrder[personality % 24];
  let sum = 0;
  for (let slot = 0; slot < 4; slot++) {
    for (let w = 0; w < 3; w++) {
      const word = (u32(b, off + 0x20 + slot * 12 + w * 4) ^ key) >>> 0;
      put32(d, order[slot] * 12 + w * 4, word);
      sum = (sum + (word & 0xFFFF) + (word >>> 16)) & 0xFFFF;
    }
  }
  return { d, checksumOk: sum === u16(b, off + 0x1C) };
}

/** Writes [d] back into the BoxPokemon at [off] the game's way: its checksum, then encrypted in its personality's order. */
export function putRecordData(b, off, d, rules = RETAIL) {
  if (rules.plain) { b.set(d, off + 0x20); return; }
  let sum = 0;
  for (let i = 0; i < 24; i++) sum = (sum + u16(d, i * 2)) & 0xFFFF;
  put16(b, off + 0x1C, sum);
  const personality = u32(b, off);
  const key = (personality ^ u32(b, off + 4)) >>> 0;
  const order = DATA.substructOrder[personality % 24];
  for (let slot = 0; slot < 4; slot++) {
    for (let w = 0; w < 3; w++) put32(b, off + 0x20 + slot * 12 + w * 4, (u32(d, order[slot] * 12 + w * 4) ^ key) >>> 0);
  }
}

/** IsShinyOtIdPersonality. */
const shinyOf = (personality, otId) => (((otId & 0xFFFF) ^ (otId >>> 16) ^ (personality >>> 16) ^ (personality & 0xFFFF)) & 0xFFFF) < 8;

/**
 * One BoxPokemon (80 bytes) at [off], read with [rules] (the app's Gen3BoxMon): a pokeemerald-expansion game's fields
 * packed ([rules].packed), CFRU's hidden ability in the IV word's top bit ([rules].hiddenAbilityBit). null for an empty slot.
 */
export function decodeBoxMon(b, off, rules = RETAIL) {
  const personality = u32(b, off);
  const otId = u32(b, off + 4);
  const { d, checksumOk } = recordData(b, off, rules);
  const packed = rules.packed;
  const species = packed ? u16(d, 0) & 0x7FF : u16(d, 0);
  if (checksumOk && species === 0) return null;
  if (personality === 0 && otId === 0 && species === 0) return null;
  const flags = u8(b, off + 0x13);
  const language = packed ? u8(b, off + 0x12) & 7 : u8(b, off + 0x12);
  const origins = u16(d, 38);
  const ivWord = u32(d, 40);
  const ribbons = u32(d, 44);
  const isEgg = ((ivWord >>> 30) & 1) === 1;
  const badEgg = (flags & 1) === 1 || !checksumOk || species > rules.egg;
  const ivs = [0, 1, 2, 3, 4, 5].map((i) => (ivWord >>> (i * 5)) & 0x1F);
  const evs = [0, 1, 2, 3, 4, 5].map((i) => d[24 + i]);
  const exp = packed ? u32(d, 4) & EXP_MASK : u32(d, 4);
  const ppBonuses = d[8];
  const moves = [0, 1, 2, 3].map((i) => (packed ? u16(d, 12 + i * 2) & 0x7FF : u16(d, 12 + i * 2)));
  const pp = [0, 1, 2, 3].map((i) => (packed ? d[20 + i] & 0x7F : d[20 + i]));
  const tid = otId & 0xFFFF;
  const sid = otId >>> 16;
  const shiny = shinyOf(personality, otId) !== (packed && (u16(b, off + 0x1E) & SHINY_MODIFIER) !== 0);
  let nature = personality % 25;
  // A Mint (expansion's hiddenNatureModifier) XORed in, unless that makes no nature.
  if (packed) { const m = nature ^ (u8(b, off + 0x12) >>> 3); if (m < 25) nature = m; }
  const abilityNum = packed ? (ribbons >>> 29) & 3
    : rules.hiddenAbilityBit ? (((ivWord >>> 31) & 1) === 1 ? 2 : personality & 1)
      : (ivWord >>> 31) & 1;
  const metGame = (origins >> 7) & 0xF;
  const ball = packed ? u16(d, 10) & 0x3F : rules.hiddenAbilityBit ? d[10] : (origins >> 11) & 0xF;
  const japanese = language === 1;
  // Expansion's 11th letter sits above the experience.
  const nameBytes = packed ? concat(b.subarray(off + 0x08, off + 0x12), Uint8Array.of((u32(d, 4) >>> 21) & 0xFF)) : b.subarray(off + 0x08, off + 0x12);
  return {
    personality, otId, tid, sid, species, badEgg, isEgg, checksumOk,
    nickname: japanese ? null : decodeText(nameBytes, 0, nameBytes.length) || null,
    otName: japanese ? '' : decodeText(b, off + 0x14, 7),
    otGender: (origins >> 15) & 1 ? 'female' : 'male',
    language: LANGUAGES[language] ?? '',
    heldItem: packed ? u16(d, 2) & 0x3FF : u16(d, 2), exp, friendship: d[9], ppBonuses,
    moves, pp, maxPp: moves.map((m, i) => maxPp(m, (ppBonuses >> (i * 2)) & 3, rules)),
    evs, ivs, contest: [0, 1, 2, 3, 4, 5].map((i) => d[30 + i]),
    pokerus: d[36], metLocation: d[37], metLevel: origins & 0x7F, metGame: GAMES[metGame] ?? '',
    ball: rules.retail ? BALLS[ball] ?? '' : '',
    ribbons: countRibbons(packed ? ribbons & 0x1FFFFFFF : ribbons), fateful: (ribbons >>> 31) === 1, markings: u8(b, off + 0x1B),
    shiny, nature, abilityNum, gender: isEgg ? null : genderOf(species, personality, rules), level: levelFor(species, exp, rules),
  };
}

function maxPp(move, bonus, rules) {
  const base = rules.move(move)?.pp ?? 0;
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
function describe(raw, party, rules) {
  const level = party ? party.level : raw.level;
  const stats = party?.stats ?? statsFor(raw.species, level, raw.ivs, raw.evs, raw.nature, rules);
  return {
    ...raw,
    level,
    name: raw.isEgg ? 'Egg' : speciesName(raw.species, rules),
    displayName: raw.isEgg ? 'Egg' : raw.nickname || speciesName(raw.species, rules),
    dex: nationalDex(raw.species, rules),
    types: rules.types(raw.species),
    ability: abilityOf(raw.species, raw.abilityNum, rules),
    hiddenAbility: !rules.retail && raw.abilityNum === 2,
    stats,
    hp: party ? party.hp : stats[0],
    status: party ? statusOf(party.status) : '',
    // Gen 3's Hidden Power where the hack keeps it (its sheet says: retail's type numbers, the decomps' formula).
    hiddenPower: rules.retail || rules.hiddenPower ? hiddenPower(raw.ivs) : null,
    progress: expProgress(raw.species, raw.exp, level, rules),
    // The names the pages show, here so a DS save's reader (nds.js) can give its own.
    moveList: raw.moves.map((id, i) => {
      if (!id) return null;
      const m = rules.move(id);
      return { id, name: m?.name ?? `Move #${id}`, type: m?.type ?? null, power: m?.power ?? 0, accuracy: m?.accuracy ?? 0, pp: raw.pp[i], maxPp: raw.maxPp[i] };
    }),
    itemName: raw.heldItem ? itemName(raw.heldItem, rules) : '',
    placeName: placeName(raw.metLocation, rules),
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
  FRLG: { items: 'Items', key: 'Key Items', balls: 'Poke Balls', tmhm: 'TM Case', berries: 'Berry Pouch', medicine: 'Medicine', battle: 'Battle Items' },
  other: { items: 'Items', key: 'Key Items', balls: 'Poke Balls', tmhm: 'TMs & HMs', berries: 'Berries', medicine: 'Medicine', battle: 'Battle Items' },
};

/** The Pokédex's caught / seen bits: SaveBlock2's pokedex (+0x18: owned +0x10, seen +0x44), or SaveBlock1's where a hack keeps them. */
export function dexBits(f, sb2, sb1) {
  return {
    owned: f.dexOwnedSb1 >= 0 ? [sb1, f.dexOwnedSb1] : [sb2, 0x18 + 0x10],
    seen: f.dexSeenSb1 >= 0 ? [sb1, f.dexSeenSb1] : [sb2, 0x18 + 0x44],
  };
}

/**
 * Everything the pages show from a save: `{ ok: true, game, trainer, party, boxes, bag, dex, badges }`, or `{ ok: false,
 * why }`. [sheet]: a ROM hack's (the app's Gen3WebSheet), read with its layout and rules. [names]: whether a save read
 * without a sheet uses the retail games' Pokémon / move / item lists (a hack the app sent no sheet for gets the trainer
 * only, `party` / `boxes` / `bag` / `dex` null).
 */
export function readGen3(bytes, { names = true, only = null, sheet = null } = {}) {
  const p = parseSave(bytes, only, sheet);
  if (!p.ok) return p;
  const { format: f, sb2, sb1, storage, rules } = p;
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
  const badges = f.badgeFlag != null ? [0, 1, 2, 3, 4, 5, 6, 7].map((i) => flag(f.badgeFlag + i)) : null;
  // FireRed / LeafGreen link with Ruby / Sapphire / Emerald only after the Sevii Islands (FLAG_SYS_CAN_LINK_WITH_RS).
  // The family trades go by (functions/friends.js' cleanGame): RS / E / FRLG, a ROM hack's own after its shape's
  // (E:unbound: it trades with saves of the same hack only); a randomized cart keeps its game's.
  const tradeFamily = f.retail ? f.id : rules.family === 'retail' ? f.shape : `${f.shape}:${rules.family}`;
  const game = { family: f.id, label: f.label, retail: f.retail, tradeFamily, linkRs: f.linkRsFlag ? flag(f.linkRsFlag) : true };
  if (!names && !sheet) return { ok: true, game, trainer, badges, rules, party: null, boxes: null, bag: null, dex: null };

  const partyCount = Math.min(sb1[f.partyCount], 6);
  const party = [];
  for (let i = 0; i < partyCount; i++) {
    const off = f.party + i * PARTY_MON;
    const raw = decodeBoxMon(sb1, off, rules);
    if (!raw) continue;
    party.push(describe(raw, {
      status: u32(sb1, off + 0x50), level: sb1[off + 0x54], hp: u16(sb1, off + 0x56),
      stats: [0, 1, 2, 3, 4, 5].map((s) => u16(sb1, off + 0x58 + s * 2)),
    }, rules));
  }

  const boxes = [];
  const namesOff = boxNamesOff(f.boxes);
  for (let box = 0; box < f.boxes; box++) {
    const mons = [];
    for (let slot = 0; slot < BOX_SLOTS; slot++) {
      const raw = decodeBoxMon(storage, 4 + (box * BOX_SLOTS + slot) * BOX_MON, rules);
      mons.push(raw ? describe(raw, null, rules) : null);
    }
    boxes.push({ name: decodeText(storage, namesOff + box * BOX_NAME, BOX_NAME) || `BOX ${box + 1}`, mons });
  }

  const labels = (f.shape ?? f.id) === 'FRLG' ? POCKET_LABELS.FRLG : POCKET_LABELS.other;
  const bag = f.pockets.map(([pocket, off, slots]) => {
    const items = [];
    for (let i = 0; i < slots; i++) {
      const o = off + i * 4;
      const id = u16(sb1, o);
      // The PC's items have no key; the bag's quantities are XORed with its low half (0 on Ruby / Sapphire).
      const tm = rules.tmMove(id);
      const teaches = tm ? rules.move(tm)?.name ?? null : null;
      if (id) items.push({ id, name: itemName(id, rules), teaches, quantity: (u16(sb1, o + 2) ^ key16) & 0xFFFF });
    }
    return { pocket, label: labels[pocket] ?? pocket, items };
  });

  // The Pokédex: a bit per National Dex number, where the game keeps them.
  const bits = dexBits(f, sb2, sb1);
  const dexBit = ([b, at], n) => ((b[at + ((n - 1) >> 3)] >> ((n - 1) & 7)) & 1) === 1;
  const entries = [];
  for (let species = 1; species < rules.egg; species++) {
    const n = rules.national(species);
    if (n < 1 || n > rules.nationalCount || entries[n]) continue;
    const regional = rules.retail ? (f.regional === 'kanto' ? (n <= 151 ? n : 0) : DATA.hoenn[species]) : rules.regional(species) ? n : 0;
    const inRegion = rules.retail ? regional > 0 && regional <= (f.regional === 'kanto' ? 151 : 202) : regional > 0;
    entries[n] = { national: n, regional, inRegion, species, name: speciesName(species, rules), types: rules.types(species), seen: dexBit(bits.seen, n), caught: dexBit(bits.owned, n) };
  }
  const list = entries.filter(Boolean);
  const nationalOn = f.nationalMagicOff < 0 || (sb2[f.nationalMagicOff] === f.nationalMagic && variable(f.nationalVar) === f.nationalVarValue && flag(f.nationalFlag));
  const reg = list.filter((e) => e.inRegion);
  const dex = {
    entries: list,
    national: nationalOn,
    regionName: f.regional === 'kanto' ? 'Kanto' : f.regional === 'hoenn' ? 'Hoenn' : 'Regional',
    seen: list.filter((e) => e.seen).length,
    caught: list.filter((e) => e.caught).length,
    regionalSize: reg.length,
    regionalSeen: reg.filter((e) => e.seen).length,
    regionalCaught: reg.filter((e) => e.caught).length,
  };
  return { ok: true, game, trainer, badges, rules, party, boxes, bag, dex };
}

/** Whether [title] (the library's name for the ROM, which the app puts on the cloud save) is a retail game, or a retail game
 * run through the randomizer: those keep the games' own Pokémon, moves and items. */
export function usesRetailNames(title, retailTitles) {
  const t = String(title ?? '').replace(/\s*\(Randomized\)$/, '');
  return retailTitles.has(t);
}

export { EGG, checksum as sectorChecksum, chunkSize, SECTOR, SECTORS, DATA_SIZE, SIGNATURE, STORAGE_SIZE, BOX_MON, PARTY_MON, put16, put32 };
