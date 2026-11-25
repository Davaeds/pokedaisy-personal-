// CLOUD SYNC's FRIENDS, pure (no firebase-admin, so test/cloud.test.js runs it as it is): friend codes, the names
// friends see, the trade offers' state machine and what an offer may carry. Friends are added by code only: there is
// no search, no public profile and no free text between players (a name, Pokémon and game names drawn as text).
import { randomBytes } from 'node:crypto';
import { ALPHABET } from './link.js';
import { FRIEND_NAME_MAX } from './cloud-limits.js';

export const FRIEND_CODE_LENGTH = 10;

/** A friend code (50 bits) from [bytes] (7 random bytes), shown as XXXXX-XXXXX. */
export function makeFriendCode(bytes = randomBytes(7)) {
  let bits = 0n;
  for (const b of bytes.subarray(0, 7)) bits = (bits << 8n) | BigInt(b);
  let out = '';
  for (let i = 0; i < FRIEND_CODE_LENGTH; i++) {
    out = ALPHABET[Number(bits & 31n)] + out;
    bits >>= 5n;
  }
  return out;
}

/** What was typed, as the code it means (case, spaces and dashes ignored, O as 0, I and L as 1), or null. */
export function normalizeFriendCode(text) {
  if (typeof text !== 'string') return null;
  const s = text.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (s.length !== FRIEND_CODE_LENGTH || [...s].some((c) => !ALPHABET.includes(c))) return null;
  return s;
}

export const displayFriendCode = (code) => `${code.slice(0, 5)}-${code.slice(5)}`;

/** The name friends see: letters, digits, spaces and . ' _ - only, 1 to FRIEND_NAME_MAX of them, or null. */
export function cleanFriendName(name) {
  if (typeof name !== 'string') return null;
  const s = name.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!s || [...s].length > FRIEND_NAME_MAX || !/^[\p{L}\p{N} .'_-]+$/u.test(s)) return null;
  return s;
}

// ---- trades ----
//
// An offer moves one Pokémon from a sender's PC into a friend's, and one back. Each browser writes only its own save:
//   escrow     the sender's page has the offer, before taking the Pokémon out of its save
//   offered    the Pokémon is out of the sender's save; the friend may answer
//   declined   the friend said no (or the offer ran out): the sender takes it back
//   returning  the sender is putting it back in its save (blocks an answer meanwhile)
//   closed     back with the sender
//   accepting  the friend's page is writing its save: the offer in, its own Pokémon out (blocks a take-back)
//   accepted   done on the friend's side; the sender's page puts the friend's Pokémon in its save
//   done       both saves have their new Pokémon
// Each step is one transaction from the state it names, so the two pages can never both act on one Pokémon.
export const TRADE_STEPS = {
  from: { escrow: ['offered', 'returning'], offered: ['returning'], declined: ['returning'], returning: ['closed'], accepted: ['done'] },
  to: { offered: ['declined', 'accepting'], accepting: ['offered', 'accepted'] },
};
export const OPEN_TRADE_STATES = ['escrow', 'offered', 'declined', 'returning', 'accepting', 'accepted'];

/** Whether [role] ('from' / 'to') may move a trade in [state] to [next]. */
export const canStep = (role, state, next) => (TRADE_STEPS[role]?.[state] ?? []).includes(next);

/** A Pokémon's box record as sent (base64): Gen 3's 80 bytes or the DS games' 136, or null. */
export function cleanRecord(b64) {
  if (typeof b64 !== 'string' || b64.length > 200) return null;
  const b = Buffer.from(b64, 'base64');
  return (b.length === 80 || b.length === 136) && b.toString('base64') === b64 ? b64 : null;
}

/** The game families that trade: Gen 3's (the web's and the app's) and the DS games' (the app's: each side's cart decides). */
export const FAMILIES = ['RS', 'E', 'FRLG', 'DP', 'PT', 'HGSS', 'BW', 'B2W2'];
/** 3, 4 or 5: games trade only within their generation, as the link cable does. */
export const generationOf = (family) => (['RS', 'E', 'FRLG'].includes(family) ? 3 : ['BW', 'B2W2'].includes(family) ? 5 : 4);

const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
const str = (v, max) => (typeof v === 'string' && v.length <= max ? v : null);

/** What a page shows of a Pokémon in an offer (what its record says, read by the sender's page), or null. */
export function cleanMon(m) {
  if (!m || typeof m !== 'object') return null;
  const out = {
    species: int(m.species, 1, 2000), dex: int(m.dex ?? 0, 0, 2000), level: int(m.level, 1, 100),
    name: str(m.name, 20), nickname: m.nickname == null ? null : str(m.nickname, 20),
    shiny: m.shiny === true, isEgg: m.isEgg === true,
    types: Array.isArray(m.types) && m.types.length === 2 && m.types.every((t) => int(t, 0, 40) != null) ? m.types : null,
  };
  if (out.species == null || out.level == null || out.name == null || out.types == null || (m.nickname != null && out.nickname == null)) return null;
  return out;
}

/**
 * The game an offer comes from or goes into, or null: its key (the ROM's SHA-1, so its own page finds it again), title
 * and family ([FAMILIES], or a ROM hack's `<family>:<hack>`, which trades only with its own kind), and what the other
 * side's checks need of it: its National Dex, FireRed / LeafGreen's link with Hoenn, whether it's an English game (only
 * those evolve a Gen 3 Pokémon on arrival), a DS game's highest item id (its cart's).
 */
export function cleanGame(g) {
  if (!g || typeof g !== 'object') return null;
  const key = typeof g.key === 'string' && /^[0-9a-f]{40}$/.test(g.key) ? g.key : null;
  const title = str(g.title, 80);
  const [base, hack] = typeof g.family === 'string' ? g.family.split(':') : [];
  const family = FAMILIES.includes(base) && (hack == null || /^[a-z0-9_-]{1,30}$/.test(hack)) ? g.family : null;
  if (!key || !title || !family) return null;
  return {
    key, title, family, national: g.national === true, linkRs: g.linkRs !== false, english: g.english === true,
    maxItem: int(g.maxItem ?? 0, 0, 2000) ?? 0,
  };
}
