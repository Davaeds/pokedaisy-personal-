// CLOUD SYNC's link codes, pure (no firebase-admin, so test/cloud.test.js runs them as they are): a device with no
// keyboard or Google account asks for a code, shows it as a QR (pokedaisy.com/link#CODE) and in big letters; a signed-in,
// invited account approves it on the website or on another PokeDaisy; the waiting device, holding the secret only it
// was given, then receives its sign-in.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { LINK_MINUTES } from './cloud-limits.js';

/** Crockford's base 32: no I, L, O or U, so a code read off a screen can't be mistyped into another one. */
export const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 8;

/** A new code (40 bits) from [bytes] (5 random bytes), shown as XXXX-XXXX. */
export function makeCode(bytes = randomBytes(5)) {
  let bits = 0n;
  for (const b of bytes.subarray(0, 5)) bits = (bits << 8n) | BigInt(b);
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    out = ALPHABET[Number(bits & 31n)] + out;
    bits >>= 5n;
  }
  return out;
}

/** What was typed or scanned, as the code it means: case, spaces and dashes ignored, O read as 0, I and L as 1. */
export function normalizeCode(text) {
  if (typeof text !== 'string') return null;
  const s = text.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (s.length !== CODE_LENGTH) return null;
  for (const c of s) if (!ALPHABET.includes(c)) return null;
  return s;
}

export const displayCode = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;

export const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** The request's document id: the code itself is never stored. */
export const requestId = (code) => sha256(`link:${code}`);

export function makeSecret(bytes = randomBytes(32)) {
  return Buffer.from(bytes).toString('base64url');
}

export function secretMatches(secret, secretHash) {
  if (typeof secret !== 'string' || typeof secretHash !== 'string') return false;
  const a = Buffer.from(sha256(secret), 'hex');
  const b = Buffer.from(secretHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A waiting device's own description, cleaned: shown to the person approving, so short plain text only. */
export function cleanDevice(d) {
  const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, max) : '');
  const platform = ['android', 'web', 'linux', '3ds'].includes(d?.platform) ? d.platform : 'android';
  return {
    name: text(d?.name, 40) || 'Device',
    model: text(d?.model, 60),
    platform,
    appVersion: text(d?.appVersion, 20),
  };
}

/** A new request's document: [now] in ms. */
export function newRequest(secret, device, now, ipHash) {
  return {
    secretHash: sha256(secret),
    device: cleanDevice(device),
    state: 'pending',
    createdAt: now,
    expireAt: now + LINK_MINUTES * 60_000,
    ipHash,
  };
}

/**
 * What a poll gets back for request [r] at [now]: 'expired' / 'pending' / 'declined' / 'approved' (then the caller mints
 * the sign-in and marks it consumed) / 'gone' (consumed, or never was). A wrong secret is 'gone' too: nothing tells
 * someone guessing that a code exists.
 */
export function pollState(r, secret, now) {
  if (!r || r.state === 'consumed' || !secretMatches(secret, r.secretHash)) return 'gone';
  if (now > r.expireAt) return 'expired';
  return r.state;
}

/** Whether an approval may still be given (or refused) on [r] at [now]. */
export function canAnswer(r, now) {
  return !!r && r.state === 'pending' && now <= r.expireAt;
}

/** The rate-limit bucket for [key] at [now]: one document per key per window. */
export function bucket(key, now, windowMinutes) {
  return `${key}_${Math.floor(now / (windowMinutes * 60_000))}`;
}
