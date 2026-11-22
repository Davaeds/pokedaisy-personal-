// The /cloud/ save editor's Gen 3 writer: the app's Gen3SaveData edits and Gen3SaveFile.withBlocks
// (shared/.../companion/data/save/) in JavaScript. Keep the two in step. The same rule as the app: only values the game
// itself could hold (money 999,999, coins 9,999, a stack as much as its pocket holds, IVs 0-31, EVs 255 a stat and 510
// in all, a nickname only for the save's own trainer's Pokémon, in characters the games can write). Eggs, Bad Eggs and
// key items aren't edited.
//
// A save is written the way the game saves: the blocks into the OTHER slot, counter + 1, rotation + 1, each sector's
// checksum over its chunk, everything outside that slot byte for byte. The result is read back before it's handed out
// (the slot the game would load is the new one, with exactly these blocks, and the old slot still loads): a write that
// can't be proven throws, nothing is ever half written.
import {
  parseSave, decodeBoxMon, statsFor, levelFor, sectorChecksum, chunkSize, SECTOR, SECTORS, DATA_SIZE, SIGNATURE,
} from './gen3.js';
import DATA from './gen3-data.json' with { type: 'json' };

export const LIMITS = { money: 999999, coins: 9999, ivMax: 31, evMax: 255, evTotal: 510, nickname: 10 };
const FIRST_HM = 339;
const SHEDINJA = 303;
const PARTY_MON = 100;
const BOX_MON = 80;

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const put16 = (b, o, v) => { b[o] = v & 0xFF; b[o + 1] = (v >>> 8) & 0xFF; };
const put32 = (b, o, v) => { put16(b, o, v & 0xFFFF); put16(b, o + 2, (v >>> 16) & 0xFFFF); };

/** The most a stack in [pocket] may hold: an HM 1, berries 999, else 99 (999 in FireRed / LeafGreen). */
export function stackMax(format, pocket, item) {
  if (pocket === 'tmhm' && item >= FIRST_HM) return 1;
  if (pocket === 'berries') return 999;
  return format.id === 'FRLG' ? 999 : 99;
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

/** An edit the game couldn't make: the page shows [message]. */
export class Refused extends Error {}
const refuse = (why) => { throw new Refused(why); };

/** The 48 data bytes of the BoxPokemon at [off], decrypted and in Growth / Attacks / EVs / Misc order. */
function dataOf(b, off) {
  const personality = u32(b, off);
  const key = (personality ^ u32(b, off + 4)) >>> 0;
  const order = DATA.substructOrder[personality % 24];
  const d = new Uint8Array(48);
  for (let slot = 0; slot < 4; slot++) {
    for (let w = 0; w < 3; w++) put32(d, order[slot] * 12 + w * 4, (u32(b, off + 0x20 + slot * 12 + w * 4) ^ key) >>> 0);
  }
  return d;
}

/** Writes [d] back into the BoxPokemon at [off]: its checksum, then encrypted in its personality's order. */
function putData(b, off, d) {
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

/**
 * A Gen 3 save opened for editing: `{ format, trainer(), setMoney, setCoins, setQuantity, setIvs, setEvs, setNickname,
 * canRename, changed, bytes() }`. Refused (a thrown [Refused]) for an edit outside the game's own limits.
 */
export function editGen3(file) {
  const p = parseSave(file);
  if (!p.ok) refuse("This save can't be read, so it can't be edited.");
  const f = p.format;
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
    if (!(ref.box >= 0 && ref.box < 14 && ref.slot >= 0 && ref.slot < 30)) refuse('No Pokémon there.');
    return [storage, 4 + (ref.box * 30 + ref.slot) * BOX_MON];
  }
  /** The Pokémon at [ref], if it's one the editor changes (not an egg, not a Bad Egg). */
  function editable(ref) {
    const [b, off] = where(ref);
    const raw = decodeBoxMon(b, off);
    if (!raw) refuse('No Pokémon there.');
    if (raw.badEgg || raw.isEgg) refuse("Eggs and Bad Eggs aren't edited.");
    return { b, off, raw };
  }
  /** CalculateMonStats for a party Pokémon after a change: its level, its stats, its HP moved by as much as its max. */
  function refreshParty(ref) {
    if (ref.party == null) return;
    const [b, off] = where(ref);
    const raw = decodeBoxMon(b, off);
    const level = Math.min(100, Math.max(1, levelFor(raw.species, raw.exp)));
    const stats = statsFor(raw.species, level, raw.ivs, raw.evs, raw.nature);
    const oldMax = u16(b, off + 0x58);
    const hp = u16(b, off + 0x56);
    let next;
    if (raw.species === SHEDINJA) next = hp !== 0 || oldMax === 0 ? 1 : 0;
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

  /** The pockets in order with each stack's place: { pocket, off, slots }. */
  const pockets = (() => {
    let off = f.pocketsOff;
    return f.pockets.map(([pocket, slots]) => { const p2 = { pocket, off, slots }; off += slots * 4; return p2; });
  })();

  return {
    format: f,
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
      const max = stackMax(f, pocket, item);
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
      mark();
    },

    /** The whole file with the edits saved the game's way, read back first. */
    bytes() {
      const out = file.slice();
      const target = 1 - p.slot;
      const counter = (p.counter + 1) >>> 0;
      const rotation = (p.rotation + 1) % SECTORS;
      for (let id = 0; id < SECTORS; id++) {
        const base = (target * SECTORS + (id + rotation) % SECTORS) * SECTOR;
        out.fill(0, base, base + SECTOR);
        const size = chunkSize(f, id);
        const [block, start] = id === 0 ? [sb2, 0] : id <= 4 ? [sb1, (id - 1) * DATA_SIZE] : [storage, (id - 5) * DATA_SIZE];
        out.set(block.subarray(start, start + size), base);
        put16(out, base + 0xFF4, id);
        put16(out, base + 0xFF6, sectorChecksum(out, base, size));
        put32(out, base + 0xFF8, SIGNATURE);
        put32(out, base + 0xFFC, counter);
      }
      const why = verify(out);
      if (why) throw new Error(`save write check failed: ${why}`);
      return out;

      function verify(w) {
        const again = parseSave(w, f.id);
        if (!again.ok) return "doesn't read back";
        if (again.slot === p.slot) return 'the game would still load the old slot';
        if (again.counter !== counter) return 'wrong save counter';
        if (again.other !== 'ok') return "the previous save didn't survive";
        const same = (a, c) => a.length === c.length && a.every((x, i) => x === c[i]);
        if (!same(again.sb2, sb2) || !same(again.sb1, sb1) || !same(again.storage, storage)) return 'blocks differ after reading back';
        const from = target * SECTORS * SECTOR;
        const to = from + SECTORS * SECTOR;
        for (let i = 0; i < file.length; i++) if ((i < from || i >= to) && file[i] !== w[i]) return `a byte outside the new slot changed (${i})`;
        return null;
      }
    },
  };
}
