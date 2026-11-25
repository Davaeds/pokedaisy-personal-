// The /cloud/ save editor's Gen 3 writer: the app's Gen3SaveData edits and Gen3SaveFile.withBlocks
// (shared/.../companion/data/save/) in JavaScript. Keep the two in step. A ROM hack's save is edited with its sheet
// (gen3.js' sheetFormat / sheetRules: the app's Gen3WebSheet), in its own layout (CFRU's 25 boxes and sectors 30 / 31,
// pokeemerald-expansion's packed records, a lead before the blocks) and with its own limits. The same rule as the app: only values the game
// itself could hold (money 999,999, coins 9,999, a stack as much as its pocket holds, IVs 0-31, EVs 255 a stat and 510
// in all, a nickname only for the save's own trainer's Pokémon, in characters the games can write). Eggs, Bad Eggs and
// key items aren't edited.
//
// A save is written the way the game saves: the blocks into the OTHER slot, counter + 1, rotation + 1, each sector's
// checksum over its chunk, everything outside that slot byte for byte. The result is read back before it's handed out
// (the slot the game would load is the new one, with exactly these blocks, and the old slot still loads): a write that
// can't be proven throws, nothing is ever half written.
import {
  parseSave, decodeBoxMon, statsFor, levelFor, sectorChecksum, chunkSize, SECTOR, SECTORS, DATA_SIZE, recordData, putRecordData,
  dexBits, cfruToReal, cfruToVirtual, CFRU, BOX_SLOTS,
} from './gen3.js';
import DATA from './gen3-data.json' with { type: 'json' };

export const LIMITS = { money: 999999, coins: 9999, ivMax: 31, evMax: 255, evTotal: 510, nickname: 10 };
const PARTY_MON = 100;
const BOX_MON = 80;
const DEX = 0x18;
const UNOWN = 201;
const SPINDA = 308;

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const put16 = (b, o, v) => { b[o] = v & 0xFF; b[o + 1] = (v >>> 8) & 0xFF; };
const put32 = (b, o, v) => { put16(b, o, v & 0xFFFF); put16(b, o + 2, (v >>> 16) & 0xFFFF); };

/** The most a stack in [pocket] may hold: an HM 1, berries 999, else the game's (99, or 999 in FireRed / LeafGreen and
 * most hacks). [rules]: the save's (the retail games' when not given). */
export function stackMax(format, pocket, item, rules = null) {
  if (pocket === 'tmhm' && (rules ? rules.isHm(item) : item >= 339 && item <= 346)) return 1;
  if (pocket === 'berries') return 999;
  return format.stackMax ?? (format.id === 'FRLG' ? 999 : 99);
}

/** The games' charset for names (Gen3Names): what a nickname may hold. */
const CHARS = (() => {
  const m = new Map([[' ', 0x00]]);
  for (let i = 0; i < 10; i++) m.set(String(i), 0xA1 + i);
  for (let i = 0; i < 26; i++) { m.set(String.fromCharCode(65 + i), 0xBB + i); m.set(String.fromCharCode(97 + i), 0xD5 + i); }
  for (const [c, v] of [['!', 0xAB], ['?', 0xAC], ['.', 0xAD], ['-', 0xAE], ['…', 0xB0], ['“', 0xB1], ['”', 0xB2], ['‘', 0xB3],
    ['’', 0xB4], ["'", 0xB4], ['"', 0xB2], ['♂', 0xB5], ['♀', 0xB6], [',', 0xB8], ['/', 0xBA], ['é', 0x1B]]) m.set(c, v);
  return m;
})();
export const encodable = (s) => [...s].every((c) => CHARS.has(c));
function encodeName(s, size) {
  const out = new Uint8Array(size).fill(0xFF);
  [...s].forEach((c, i) => { out[i] = CHARS.get(c); });
  return out;
}

/** [species]' English name as gSpeciesNames stores it (capitals, EOS, 0 padding: 11 bytes), or null. */
function englishName(species) {
  const name = String(DATA.species[species] ?? '').toUpperCase();
  if (!name || [...name].length > 10) return null;
  const out = new Uint8Array(10);
  let i = 0;
  for (const c of name) {
    const v = c === 'É' ? 0x1B : CHARS.get(c);
    if (v == null) return null;
    out[i++] = v;
  }
  if (i < 10) out[i] = 0xFF;
  return out;
}

/** An edit the game couldn't make: the page shows [message]. */
export class Refused extends Error {}
const refuse = (why) => { throw new Refused(why); };

/**
 * A Gen 3 save opened for editing: `{ format, trainer(), setMoney, setCoins, setQuantity, setIvs, setEvs, setNickname,
 * canRename, changed, bytes() }`. Refused (a thrown [Refused]) for an edit outside the game's own limits.
 */
export function editGen3(file, { sheet = null } = {}) {
  const p = parseSave(file, null, sheet);
  if (!p.ok) refuse("This save can't be read, so it can't be edited.");
  const f = p.format;
  const rules = p.rules;
  const dataOf = (b, off) => recordData(b, off, rules).d;
  const putData = (b, off, d) => putRecordData(b, off, d, rules);
  const decode = (b, off) => decodeBoxMon(b, off, rules);
  const pcSlots = f.boxes * BOX_SLOTS;
  const sb2 = p.sb2.slice();
  const sb1 = p.sb1.slice();
  const storage = p.storage.slice();
  const key = f.key >= 0 ? u32(sb2, f.key) : 0;
  const key16 = key & 0xFFFF;
  let changed = false;
  const mark = () => { changed = true; };

  /** [ref] ({ party: i } or { box, slot }) as [bytes, offset]. */
  function where(ref) {
    if (ref.party != null) {
      if (!(ref.party >= 0 && ref.party < Math.min(sb1[f.partyCount], 6))) refuse('No Pokémon there.');
      return [sb1, f.party + ref.party * PARTY_MON];
    }
    if (!(ref.box >= 0 && ref.box < f.boxes && ref.slot >= 0 && ref.slot < BOX_SLOTS)) refuse('No Pokémon there.');
    return [storage, 4 + (ref.box * 30 + ref.slot) * BOX_MON];
  }
  /** The Pokémon at [ref], if it's one the editor changes (not an egg, not a Bad Egg). */
  function editable(ref) {
    const [b, off] = where(ref);
    const raw = decode(b, off);
    if (!raw) refuse('No Pokémon there.');
    if (raw.badEgg || raw.isEgg) refuse("Eggs and Bad Eggs aren't edited.");
    return { b, off, raw };
  }
  /** CalculateMonStats for a party Pokémon after a change: its level, its stats, its HP moved by as much as its max. */
  function refreshParty(ref) {
    if (ref.party == null) return;
    const [b, off] = where(ref);
    const raw = decode(b, off);
    const level = Math.min(100, Math.max(1, levelFor(raw.species, raw.exp, rules)));
    const stats = statsFor(raw.species, level, raw.ivs, raw.evs, raw.nature, rules);
    const oldMax = u16(b, off + 0x58);
    const hp = u16(b, off + 0x56);
    let next;
    if (raw.species === rules.shedinja) next = hp !== 0 || oldMax === 0 ? 1 : 0;
    else if (hp === 0 && oldMax === 0) next = stats[0];
    else if (hp === 0) next = 0;
    else next = Math.min(stats[0], Math.max(1, hp + stats[0] - oldMax));
    b[off + 0x54] = level;
    put16(b, off + 0x56, next);
    stats.forEach((v, i) => put16(b, off + 0x58 + i * 2, v));
  }

  const trainerNameBytes = () => { const n = sb2.slice(0, 7); const end = n.indexOf(0xFF); return end < 0 ? n : n.slice(0, end); };
  /** Whether the save's trainer caught [raw]: only they can rename it (the Name Rater's rule). */
  function isOwn(b, off, raw) {
    if (raw.tid !== u16(sb2, 0x0A) || raw.sid !== u16(sb2, 0x0C)) return false;
    const ot = b.slice(off + 0x14, off + 0x1B);
    const end = ot.indexOf(0xFF);
    const mine = trainerNameBytes();
    const theirs = end < 0 ? ot : ot.slice(0, end);
    return theirs.length === mine.length && theirs.every((c, i) => c === mine[i]);
  }

  // The Pokédex: SaveBlock2.pokedex (+0x18) owned[] at +0x10 and seen[] at +0x44 (or SaveBlock1's, a hack's), SaveBlock1's
  // two seen copies (where the game has them), a bit per National Dex number; GetSetPokedexFlag clears a flag whose
  // copies disagree, so all three move together.
  const bits = dexBits(f, sb2, sb1);
  const bit = (b, off, n) => off < 0 || ((b[off + ((n - 1) >> 3)] >> ((n - 1) & 7)) & 1) === 1;
  const setBit = (b, off, n) => { if (off >= 0) b[off + ((n - 1) >> 3)] |= 1 << ((n - 1) & 7); };
  /** UpdatePokedexForReceivedMon: seen everywhere, and owned (Unown's / Spinda's personality kept) the first time. */
  function markCaught(species, personality) {
    const n = rules.national(species) ?? 0;
    if (n < 1 || n > rules.nationalCount) return;
    const first = !(bit(...bits.owned, n) && bit(...bits.seen, n) && bit(sb1, f.seen1, n) && bit(sb1, f.seen2, n));
    setBit(...bits.seen, n);
    setBit(sb1, f.seen1, n);
    setBit(sb1, f.seen2, n);
    if (first) {
      setBit(...bits.owned, n);
      if (species === UNOWN) put32(sb2, DEX + 0x04, personality >>> 0);
      if (species === SPINDA) put32(sb2, DEX + 0x08, personality >>> 0);
    }
  }
  const flagOn = (id) => ((sb1[f.flags + (id >> 3)] >> (id & 7)) & 1) === 1;
  const nationalOn = () => f.nationalMagicOff < 0 || sb2[f.nationalMagicOff] === f.nationalMagic && u16(sb1, f.vars + (f.nationalVar - 0x4000) * 2) === f.nationalVarValue && flagOn(f.nationalFlag);

  /** The pockets in order with each stack's place: { pocket, off, slots }. */
  const pockets = f.pockets.map(([pocket, off, slots]) => ({ pocket, off, slots }));

  return {
    format: f,
    rules,
    get changed() { return changed; },

    setMoney(v) {
      if (!Number.isInteger(v) || v < 0 || v > LIMITS.money) refuse(`Money goes from 0 to ${LIMITS.money.toLocaleString('en-US')}.`);
      put32(sb1, f.money, (v ^ key) >>> 0);
      mark();
    },
    setCoins(v) {
      if (!Number.isInteger(v) || v < 0 || v > LIMITS.coins) refuse(`Coins go from 0 to ${LIMITS.coins.toLocaleString('en-US')}.`);
      put16(sb1, f.coins, (v ^ key16) & 0xFFFF);
      mark();
    },
    /** Stack [index] (its place among the pocket's items) of [pocket] to [q]: 1 up to what a stack holds. */
    setQuantity(pocket, index, q) {
      if (pocket === 'key') refuse("Key items aren't edited.");
      const at = pockets.find((x) => x.pocket === pocket);
      if (!at) refuse('No such pocket.');
      const stacks = [];
      for (let i = 0; i < at.slots; i++) { const id = u16(sb1, at.off + i * 4); if (id) stacks.push(at.off + i * 4); }
      const o = stacks[index];
      if (o == null) refuse('No such item.');
      const item = u16(sb1, o);
      const max = stackMax(f, pocket, item, rules);
      if (!Number.isInteger(q) || q < 1 || q > max) refuse(`A stack of this holds 1 to ${max}.`);
      put16(sb1, o + 2, (q ^ key16) & 0xFFFF);
      mark();
    },
    setIvs(ref, ivs) {
      const { b, off } = editable(ref);
      if (ivs.length !== 6 || !ivs.every((v) => Number.isInteger(v) && v >= 0 && v <= LIMITS.ivMax)) refuse('IVs go from 0 to 31.');
      const d = dataOf(b, off);
      const word = u32(d, 40);
      let iv = word & 0xC0000000;
      ivs.forEach((v, i) => { iv |= v << (i * 5); });
      put32(d, 40, iv >>> 0);
      putData(b, off, d);
      refreshParty(ref);
      mark();
    },
    setEvs(ref, evs) {
      const { b, off } = editable(ref);
      if (evs.length !== 6 || !evs.every((v) => Number.isInteger(v) && v >= 0 && v <= LIMITS.evMax)) refuse('EVs go from 0 to 255 a stat.');
      if (evs.reduce((a, c) => a + c, 0) > LIMITS.evTotal) refuse('EVs add up to 510 at most.');
      const d = dataOf(b, off);
      evs.forEach((v, i) => { d[24 + i] = v; });
      putData(b, off, d);
      refreshParty(ref);
      mark();
    },
    /** Whether the Pokémon at [ref] can be renamed here (the trainer's own, not Japanese, not an egg). */
    canRename(ref) {
      try {
        const { b, off, raw } = editable(ref);
        return b[off + 0x12] !== 1 && isOwn(b, off, raw);
      } catch { return false; }
    },
    setNickname(ref, name) {
      const { b, off, raw } = editable(ref);
      if (!isOwn(b, off, raw)) refuse('Only the trainer who caught it can rename it.');
      if (b[off + 0x12] === 1) refuse("A Japanese Pokémon's name isn't edited.");
      const n = String(name ?? '');
      if (!n.trim() || [...n].length > LIMITS.nickname) refuse('A nickname is 1 to 10 characters.');
      if (!encodable(n)) refuse('Use letters, numbers and simple punctuation the games can write.');
      b.set(encodeName(n, 10), off + 0x08);
      if (rules.packed) {
        // Ten letters at most: expansion's 11th (above the experience) ends the name.
        const d = dataOf(b, off);
        put32(d, 4, ((u32(d, 4) & ~(0xFF << 21)) | (0xFF << 21)) >>> 0);
        putData(b, off, d);
      }
      mark();
    },

    // ---- trades between friends (gen3-trade.js decides what may go; these write it the game's way) ----

    /** A copy of the 80-byte record at PC [box] [slot]. */
    pcRecord(box, slot) {
      const [b, off] = where({ box, slot });
      if (!decode(b, off)) refuse('No Pokémon there.');
      return b.slice(off, off + BOX_MON);
    },
    /** Empties PC [box] [slot]: the Pokémon left in a trade. */
    takeOut(box, slot) {
      const [b, off] = where({ box, slot });
      if (!decode(b, off)) refuse('No Pokémon there.');
      b.fill(0, off, off + BOX_MON);
      mark();
    },
    /** Whether the party or the PC holds the Pokémon with [personality] and [otId]. */
    holds(personality, otId) {
      const same = (b, off) => u32(b, off) === personality >>> 0 && u32(b, off + 4) === otId >>> 0 && decode(b, off);
      for (let i = 0; i < Math.min(sb1[f.partyCount], 6); i++) if (same(sb1, f.party + i * PARTY_MON)) return true;
      for (let i = 0; i < pcSlots; i++) if (same(storage, 4 + i * BOX_MON)) return true;
      return false;
    },
    /**
     * [record] (80 bytes, from a friend's save) into the first empty PC slot, as a trade lands it: the Pokédex told,
     * then [evolution] ({ into, item }, gen3-trade.js's tradeEvolution) applied: the item it needed used up, its name
     * changed when it was the species' own. Returns { box, slot }.
     */
    receive(record, evolution = null) {
      if (!(record instanceof Uint8Array) || record.length !== BOX_MON) refuse("That Pokémon can't be read.");
      const raw = decode(record, 0);
      if (!raw || raw.badEgg) refuse("That Pokémon can't be read.");
      if (this.holds(raw.personality, raw.otId)) refuse('This save already has that Pokémon.');
      let at = null;
      for (let i = 0; i < pcSlots && !at; i++) if (!decode(storage, 4 + i * BOX_MON)) at = { box: Math.floor(i / BOX_SLOTS), slot: i % BOX_SLOTS };
      if (!at) refuse('The PC is full.');
      const rec = record.slice();
      if (!raw.isEgg) markCaught(raw.species, raw.personality);
      if (evolution && !raw.isEgg) {
        const d = dataOf(rec, 0);
        // Expansion's packed species / item keep the bits above them.
        put16(d, 0, rules.packed ? (u16(d, 0) & ~0x7FF) | evolution.into : evolution.into);
        if (evolution.item) put16(d, 2, rules.packed ? u16(d, 2) & ~0x3FF : 0);
        putData(rec, 0, d);
        if (rules.family !== 'retail') {
          // EvolutionRenameMon in a hack: still called by its species' own name (in the case the save has it): the new one's.
          const old = rules.species(raw.species);
          const now = rules.species(evolution.into);
          const shown = raw.nickname ?? '';
          if (old && now && shown.toLowerCase() === old.toLowerCase()) {
            const name = shown === shown.toUpperCase() && shown !== shown.toLowerCase() ? now.toUpperCase() : now;
            if ([...name].length <= LIMITS.nickname && encodable(name)) {
              rec.set(encodeName(name, 10), 0x08);
              if (rules.packed) { const d2 = dataOf(rec, 0); put32(d2, 4, ((u32(d2, 4) & ~(0xFF << 21)) | (0xFF << 21)) >>> 0); putData(rec, 0, d2); }
            }
          }
          markCaught(evolution.into, raw.personality);
        } else {
          // A name as the game compares it: up to its EOS.
          const upToEos = (b) => { const e = b.indexOf(0xFF); return [...(e < 0 ? b : b.subarray(0, e))]; };
          const was = englishName(raw.species);
          if (was && upToEos(rec.subarray(0x08, 0x12)).join() === upToEos(was).join()) {
            const now = englishName(evolution.into);
            if (now) rec.set(now, 0x08);
          }
          markCaught(evolution.into, raw.personality);
        }
      }
      storage.set(rec, 4 + (at.box * BOX_SLOTS + at.slot) * BOX_MON);
      mark();
      return at;
    },
    /** What any trade with [partnerFamily] does after: Ruby / Sapphire get their National Dex from FireRed / LeafGreen / Emerald. */
    afterTrade(partnerFamily) {
      if (f.id !== 'RS' || partnerFamily === 'RS' || nationalOn()) return;
      sb2[f.nationalMagicOff] = f.nationalMagic;
      put16(sb1, f.vars + (f.nationalVar - 0x4000) * 2, f.nationalVarValue);
      sb1[f.flags + (f.nationalFlag >> 3)] |= 1 << (f.nationalFlag & 7);
      sb2[DEX + 1] = 1; // mode: national
      sb2[DEX] = 0; // order: numerical
      mark();
    },

    /** The whole file with the edits saved the game's way, read back first. */
    bytes() {
      const out = file.slice();
      const target = 1 - p.slot;
      const counter = (p.counter + 1) >>> 0;
      const rotation = (p.rotation + 1) % SECTORS;
      const sectorAt = (sl, id, rot) => (sl * SECTORS + (id + rot) % SECTORS) * SECTOR;
      const footer = (base, id, size) => {
        put16(out, base + 0xFF4, id);
        put16(out, base + 0xFF6, sectorChecksum(out, base, size));
        put32(out, base + 0xFF8, f.signature);
        put32(out, base + 0xFFC, counter);
      };
      let kept = { sb2, sb1, storage };
      if (f.cfru) {
        // CFRU's places: the records packed back into their boxes, the parasite into its sector tails, sectors 30 / 31
        // written over in place as the game does on every save.
        const real = cfruToReal({ sb2, sb1, storage }, p.real, f.cfruLite);
        const tails = new Map();
        let at = 0;
        for (const [id, , len] of CFRU.TAILS) { tails.set(id, real.parasite.subarray(at, at + len)); at += len; }
        for (let id = 0; id < SECTORS; id++) {
          const base = sectorAt(target, id, rotation);
          // The sector as the game left it in the slot it loads (anything this doesn't write stays), then the chunk.
          const from = sectorAt(p.slot, id, p.rotation);
          out.set(file.subarray(from, from + SECTOR), base);
          const size = chunkSize(f, id);
          const [block, start] = id === 0 ? [real.sb2, 0] : id <= 4 ? [real.sb1, (id - 1) * CFRU.CHUNK] : [real.storage, (id - 5) * CFRU.CHUNK];
          out.set(block.subarray(start, start + size), base);
          const t = tails.get(id);
          if (t) out.set(t, base + size);
          footer(base, id, size);
        }
        if (!f.cfruLite) {
          out.set(real.extra.subarray(0, CFRU.CHUNK), CFRU.EXTRA_SECTOR * SECTOR);
          out.set(real.extra.subarray(CFRU.CHUNK), (CFRU.EXTRA_SECTOR + 1) * SECTOR);
        }
        // Checked against what CFRU keeps: a box record comes back with full PP and no contest stats or ribbons.
        kept = cfruToVirtual(real, rules, f.cfruLite);
      } else {
        const lead2 = p.lead2 ?? new Uint8Array(0);
        const lead1 = p.lead1 ?? new Uint8Array(0);
        const full2 = lead2.length ? Uint8Array.from([...lead2, ...sb2]) : sb2;
        const full1 = lead1.length ? Uint8Array.from([...lead1, ...sb1]) : sb1;
        for (let id = 0; id < SECTORS; id++) {
          const base = sectorAt(target, id, rotation);
          out.fill(0, base, base + SECTOR);
          const size = chunkSize(f, id);
          const [block, start] = id === 0 ? [full2, 0] : id <= 4 ? [full1, (id - 1) * DATA_SIZE] : [storage, (id - 5) * DATA_SIZE];
          out.set(block.subarray(start, start + size), base);
          footer(base, id, size);
        }
      }
      const why = verify(out);
      if (why) throw new Error(`save write check failed: ${why}`);
      return out;

      function verify(w) {
        const again = parseSave(w, f.retail ? f.id : null, sheet);
        if (!again.ok) return "doesn't read back";
        if (again.slot === p.slot) return 'the game would still load the old slot';
        if (again.counter !== counter) return 'wrong save counter';
        if (again.other !== 'ok') return "the previous save didn't survive";
        const same = (a, c) => a.length === c.length && a.every((x, i) => x === c[i]);
        if (!same(again.sb2, kept.sb2) || !same(again.sb1, kept.sb1) || !same(again.storage, kept.storage)) return 'blocks differ after reading back';
        const from = target * SECTORS * SECTOR;
        const to = from + SECTORS * SECTOR;
        const extra = f.cfru && !f.cfruLite ? [CFRU.EXTRA_SECTOR * SECTOR, (CFRU.EXTRA_SECTOR + 2) * SECTOR] : [0, 0];
        for (let i = 0; i < file.length; i++) {
          if ((i < from || i >= to) && !(i >= extra[0] && i < extra[1]) && file[i] !== w[i]) return `a byte outside the new slot changed (${i})`;
        }
        return null;
      }
    },
  };
}
