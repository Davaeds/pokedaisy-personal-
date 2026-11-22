// A Gen 3 save built here the way the games write it (two slots of 14 sectors, each chunk's checksum, the Pokémon
// encrypted with their personality and OT id, the money and bag XORed with the key), for the reader's and the
// editor's tests. No real save is used.
import { readFileSync } from 'node:fs';
import { OUT } from '../scripts/gen-save-data.mjs';

export const DATA = JSON.parse(readFileSync(OUT, 'utf8'));

export const put16 = (b, o, v) => { b[o] = v & 0xFF; b[o + 1] = (v >> 8) & 0xFF; };
export const put32 = (b, o, v) => { put16(b, o, v & 0xFFFF); put16(b, o + 2, (v >>> 16) & 0xFFFF); };
export const get32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
export const text = (s) => [...s].map((c) => (c >= 'A' && c <= 'Z' ? 0xBB + c.charCodeAt(0) - 65 : c >= 'a' && c <= 'z' ? 0xD5 + c.charCodeAt(0) - 97 : 0));

/** One BoxPokemon (80 bytes) the way the game stores it. */
export function boxMon({ personality, otId, species, item = 0, exp, moves, pp, evs = [0, 0, 0, 0, 0, 0], ivs, nickname, ot, metLocation = 0, metLevel = 5, ball = 4, game = 4, egg = false }) {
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

export const chunk = (size, n) => Math.min(Math.max(size - n * 0xF80, 0), 0xF80);
export const chunkSize = (f, id) => (id === 0 ? f.sb2 : id <= 4 ? chunk(f.sb1, id - 1) : chunk(0x83D0, id - 5));
export function checksum(b, off, size) {
  let sum = 0;
  for (let i = 0; i < size >> 2; i++) sum = (sum + get32(b, off + i * 4)) >>> 0;
  return ((sum >>> 16) + sum) & 0xFFFF;
}

/** A 128 KB save holding these blocks in slot [slot] (rotated by [rotation]), the other slot empty. */
export function saveFile(f, sb2, sb1, storage, { slot = 0, counter = 7, rotation = 3 } = {}) {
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

export const CHARIZARD = 6;
export const TREECKO = 277;
export const ivs = [31, 20, 10, 31, 0, 15];
export function blocks(f, { key = 0x12345678 } = {}) {
  const sb2 = new Uint8Array(f.sb2);
  const sb1 = new Uint8Array(f.sb1);
  const storage = new Uint8Array(0x83D0);
  sb2.fill(0xFF, 0, 8); // the naming screen pads the name with its end mark
  text('LIDOR').forEach((c, i) => { sb2[i] = c; });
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

