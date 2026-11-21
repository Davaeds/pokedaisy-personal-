// CLOUD SYNC's save rules on the website, the app's (cloud/SaveFacts.kt, SyncPlanner.kt): a save's identity is the SHA-1
// of its data part (the 16-byte clock footer mGBA / RetroArch add is left out), a blank save (all 0x00 or 0xFF) is never
// progress, and sizes stay within the server's limits. Pure, so test/cloud-web.test.js runs it as it is.
import { MAX_SAVE_NDS, MAX_SAVE_OTHER } from '../../../functions/cloud-limits.js';

/** The data part's length: anything past the last whole 512 bytes is the clock footer. */
export function dataLength(size) {
  return size > 512 && size % 512 !== 0 ? size - (size % 512) : size;
}

export function isBlank(bytes) {
  const n = dataLength(bytes.length);
  if (n === 0) return true;
  const first = bytes[0];
  if (first !== 0xff && first !== 0x00) return false;
  for (let i = 0; i < n; i++) if (bytes[i] !== first) return false;
  return true;
}

export async function sha1(bytes) {
  const data = bytes.subarray(0, dataLength(bytes.length));
  const digest = await crypto.subtle.digest('SHA-1', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function maxSave(platform) {
  return platform === 'nds' ? MAX_SAVE_NDS : MAX_SAVE_OTHER;
}

/** Why a file can't go up as [platform]'s save, or null. */
export function uploadRefusal(bytes, platform) {
  if (!bytes.length) return 'That file is empty.';
  if (bytes.length > maxSave(platform)) return 'That file is too big for a save of this game.';
  if (isBlank(bytes)) return "That save holds nothing yet (a cartridge's first boot): it can't replace a real one.";
  return null;
}

/** A version id the rules take: 20 random letters and digits. */
export function newVersionId() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const r = crypto.getRandomValues(new Uint8Array(20));
  return [...r].map((b) => chars[b % chars.length]).join('');
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function ago(ms, now = Date.now()) {
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

export function playTime(minutes) {
  return minutes == null ? '' : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')} played`;
}
