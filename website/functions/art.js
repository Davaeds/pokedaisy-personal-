// CLOUD SYNC's sprite sheets (the app's cloud/CloudArt.kt): a game's party icons as one PNG, built on the device from the
// player's own ROM, for the website's view of the saves. The server keeps ONE copy of each sheet, whoever sent it, but
// an account reads a sheet only after it sent that very file itself (users/{uid}/art/{sha256}, written here): nobody gets
// art they didn't supply, and a copy that already exists isn't stored again.
//
// A sheet goes up to users/{uid}/art-incoming/{sha256} (storage.rules: create-only, an image/png within ART_MAX_BYTES).
// Storage rules can't hash, so cloudArtIncoming (cloud.js) does: the name must be the file's SHA-256 and the file a PNG of a
// sheet's shape, else it's dropped. Then the shared copy art/{sha256} is made if it's new, the account given access, and
// the upload deleted. Each shared copy counts the accounts that read it (artSheets/{sha256}.refs); when the last one's
// access goes (its data deleted), the copy goes too.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

export const ART_MAX_BYTES = 2097152;
/** The app's SpriteSheet: 32 x 32 cells, 32 to a row, at most 64 rows (2048 cells: a ROM hack's every species). */
export const ART_CELL = 32;
export const ART_COLS = 32;
export const ART_MAX_ROWS = 64;

const INCOMING = /^users\/([^/]+)\/(art|rules)-incoming\/([0-9a-f]{64})$/;

/**
 * The account, kind ('art': a sprite sheet; 'rules': a ROM hack's rules sheet, the app's Gen3WebSheet) and sheet an
 * upload's path names ({ uid, kind, sha256 }), or null for any other file.
 */
export function incomingOf(name) {
  const m = INCOMING.exec(name ?? '');
  return m ? { uid: m[1], kind: m[2], sha256: m[3] } : null;
}

/** A rules sheet: gzipped JSON (the app's Gen3WebSheet), at most this many bytes sent and this many unpacked. */
export const RULES_MAX_BYTES = 2097152;
export const RULES_MAX_JSON = 8388608;

/**
 * Why [bytes] can't be the rules sheet named [sha256] (a reason), or null when it can: within the sizes, its SHA-256 the
 * name, gzipped JSON in the sheet's shape (a version, a layout of numbers, rules whose lists are lists). Only the accounts
 * that sent these very bytes ever read them (art/'s rule), so this keeps out what isn't a sheet, nothing more.
 */
export function rulesRefusal(bytes, sha256) {
  if (!bytes?.length) return 'empty';
  if (bytes.length > RULES_MAX_BYTES) return 'too big';
  if (sha256Of(bytes) !== sha256) return 'name is not its sha256';
  let sheet;
  try {
    sheet = JSON.parse(gunzipSync(bytes, { maxOutputLength: RULES_MAX_JSON }).toString('utf8'));
  } catch {
    return 'not gzipped json';
  }
  if (!sheet || typeof sheet !== 'object' || !Number.isInteger(sheet.v)) return 'no version';
  const f = sheet.format;
  if (!f || typeof f !== 'object') return 'no format';
  for (const k of ['sb2', 'sb1', 'storage', 'partyCount', 'party', 'money', 'key', 'coins', 'flags', 'vars', 'boxes', 'signature']) {
    if (!Number.isInteger(f[k])) return `format.${k}`;
  }
  if (!Array.isArray(f.pockets) || f.pockets.length > 12) return 'format.pockets';
  const r = sheet.rules;
  if (!r || typeof r !== 'object') return 'no rules';
  if (!Array.isArray(r.species) || r.species.length > 4096) return 'rules.species';
  if (!Array.isArray(r.moves) || r.moves.length > 4096) return 'rules.moves';
  if (!Array.isArray(r.expTables) || !r.items || typeof r.items !== 'object') return 'rules tables';
  return null;
}

export const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');

const PNG = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

/**
 * Why [bytes] can't be the sprite sheet named [sha256] (a reason), or null when it can: within the size, its SHA-256 the
 * name, a PNG whose header says 8-bit RGBA, [ART_COLS] cells wide and whole cells tall.
 */
export function sheetRefusal(bytes, sha256) {
  if (!bytes?.length) return 'empty';
  if (bytes.length > ART_MAX_BYTES) return 'too big';
  if (sha256Of(bytes) !== sha256) return 'name is not its sha256';
  if (bytes.length < 33 || PNG.some((v, i) => bytes[i] !== v)) return 'not a png';
  const u32 = (o) => ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
  if (u32(8) !== 13 || String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') return 'no png header';
  const width = u32(16);
  const height = u32(20);
  if (bytes[24] !== 8 || bytes[25] !== 6) return 'not 8-bit rgba';
  if (width !== ART_COLS * ART_CELL) return 'not a sheet\'s width';
  if (height === 0 || height % ART_CELL !== 0 || height > ART_MAX_ROWS * ART_CELL) return 'not a sheet\'s height';
  return null;
}
