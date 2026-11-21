// CLOUD SYNC's version pruning and the access checks, pure (test/cloud.test.js runs them as they are).
import { KEEP_DEFAULT, MAX_KEEP, ADMIN_FRESH_SECONDS } from './cloud-limits.js';

/**
 * Which of a game's versions to delete: every head-kind version (save / restored / uploaded) past the newest [keep]
 * (1..MAX_KEEP: the player's BACKUPS PER GAME within the account's maxVersions),
 * never a pinned one and never the current head's own ([headVersionId]). Conflict versions go by their 30 days (TTL),
 * not here. [versions]: `{ id, kind, createdAt (ms), pinned }`.
 */
export function toPrune(versions, keep, headVersionId) {
  const n = Number.isInteger(keep) && keep >= 1 && keep <= MAX_KEEP ? keep : KEEP_DEFAULT;
  const heads = versions
    .filter((v) => v.kind !== 'conflict')
    .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
  const kept = new Set(heads.slice(0, n).map((v) => v.id));
  return heads.filter((v) => !kept.has(v.id) && !v.pinned && v.id !== headVersionId).map((v) => v.id);
}

/** The invite list's key for an address: trimmed, lowercased; null for anything that isn't one. */
export function emailKey(email) {
  if (typeof email !== 'string') return null;
  const e = email.trim().toLowerCase();
  return /^[^\s@/]{1,64}@[^\s@/]{1,190}\.[^\s@/]{2,}$/.test(e) ? e : null;
}

/** Whether a signed-in account ([token]: the verified ID token's claims) may use the cloud, given its list entry. */
export function listed(token, entry) {
  return !!token && token.email_verified === true && !!emailKey(token.email) && entry?.status === 'active';
}

/**
 * Whether [token] is the admin's, for an admin call at [nowSeconds]: the admin claim (only settable with
 * scripts/set-admin.mjs from the owner's own Firebase login), the owner's verified email, a recent sign-in and a second
 * factor. Returns null when it may, else why not.
 */
export function adminRefusal(token, ownerEmail, nowSeconds, needSecondFactor = true) {
  if (!token) return 'not signed in';
  if (token.admin !== true) return 'not an admin';
  if (!ownerEmail || token.email_verified !== true || emailKey(token.email) !== emailKey(ownerEmail)) return 'not the owner';
  if (!(token.auth_time > 0) || nowSeconds - token.auth_time > ADMIN_FRESH_SECONDS) return 'sign in again';
  if (needSecondFactor && !token.firebase?.sign_in_second_factor) return 'second factor needed';
  return null;
}

/** Whether a sign-in at [authTime] (seconds) is fresh enough at [nowSeconds] for [maxAge] seconds. */
export const freshSignIn = (authTime, nowSeconds, maxAge) => authTime > 0 && nowSeconds - authTime <= maxAge;
