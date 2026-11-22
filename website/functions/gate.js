// CLOUD SYNC's per-account gate, cloudMembers/{uid}: everything storage.rules needs about an account in ONE document
// (Storage rules may read at most two Firestore documents a request: this one, and a sprite sheet's access record). The functions keep it
// in step with what it mirrors:
//   active      the account's email is `active` on the member list (cloudAccess/{email})
//   on          active and the kill switch (cloudConfig/global.enabled) on
//   revoked     its devices that were removed (device ids)
//   plan        its plan (cloudAccess/{email}.plan, else DEFAULT_PLAN)
//   limits      the plan's limits with the admin's override (cloudAccess/{email}.limits) on top
//   startedAt   when the account first got its gate (its first sign-in)
//   until       when a plan with an end (limits.days) runs out: from the later of startedAt and the day the plan was
//               picked (cloudAccess/{email}.planSince); null for no end. Past it the rules take nothing new
//   usedBytes   the bytes its files take, counted as files come and go
//   gameCount   its games (a head each), saveCount its stored saves (versions): counted as they come and go
// The counts are recounted daily. firestore.rules still checks the list, the switch and the device itself (they're
// immediate there); Storage follows within seconds of a change, when the trigger that refreshes this document has run.
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { PLANS, DEFAULT_PLAN, LIMIT_RANGES, RETIRED_PLANS } from './cloud-limits.js';
import { emailKey } from './prune.js';

/** A plan id that exists (a retired one's successor), else the default. */
export const planOf = (id) => {
  if (typeof id === 'string' && Object.hasOwn(RETIRED_PLANS, id)) return RETIRED_PLANS[id];
  return typeof id === 'string' && Object.hasOwn(PLANS, id) ? id : DEFAULT_PLAN;
};

/**
 * When a plan of [days] runs out for an account whose gate was made at [startedAt] and whose plan was picked at
 * [planSince] (millis; either may be missing): the later of the two plus the days, or null for a plan with no end.
 */
export function planEnd(days, startedAt, planSince) {
  if (!(days > 0)) return null;
  const from = Math.max(startedAt ?? 0, planSince ?? 0) || Date.now();
  return from + days * 86_400_000;
}

/**
 * An override as the admin typed it, kept only where it's a whole number within its range; a missing / empty value
 * means the plan's. Returns `{ key: number }` with only the overridden keys.
 */
export function cleanOverrides(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, [min, max]] of Object.entries(LIMIT_RANGES)) {
    const v = raw[key];
    if (v === null || v === undefined || v === '') continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new RangeError(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = n;
  }
  return out;
}

/** The limits an account has: its plan's, with its (already cleaned) overrides on top. */
export function effectiveLimits(plan, overrides) {
  const out = { ...PLANS[planOf(plan)] };
  for (const key of Object.keys(out)) {
    if (Number.isInteger(overrides?.[key])) out[key] = overrides[key];
  }
  return out;
}

/** Rewrites [uid]'s gate from what it mirrors. [email] is looked up when not given. */
export async function refreshGate(db, auth, uid, email = null) {
  const key = emailKey(email ?? (await auth.getUser(uid).catch(() => null))?.email);
  const [access, global, revoked, was] = await Promise.all([
    key ? db.doc(`cloudAccess/${key}`).get() : null,
    db.doc('cloudConfig/global').get(),
    db.collection(`users/${uid}/devices`).where('revoked', '==', true).select().get(),
    db.doc(`cloudMembers/${uid}`).get(),
  ]);
  const active = !!access?.exists && access.get('status') === 'active';
  const plan = planOf(access?.exists ? access.get('plan') : null);
  const limits = effectiveLimits(plan, active ? access.get('limits') : null);
  const startedAt = was.exists && was.get('startedAt') ? was.get('startedAt').toMillis() : Date.now();
  const until = planEnd(limits.days, startedAt, access?.exists ? access.get('planSince')?.toMillis?.() : null);
  const gate = {
    active,
    on: active && global.exists && global.get('enabled') === true,
    revoked: revoked.docs.map((d) => d.id).slice(0, 500),
    plan,
    limits,
    startedAt: Timestamp.fromMillis(startedAt),
    until: until == null ? null : Timestamp.fromMillis(until),
    // 0 for a new gate, kept otherwise
    usedBytes: FieldValue.increment(0),
    gameCount: FieldValue.increment(0),
    saveCount: FieldValue.increment(0),
    email: key,
  };
  await db.doc(`cloudMembers/${uid}`).set(gate, { merge: true });
  return { ...gate, usedBytes: undefined, gameCount: undefined, saveCount: undefined };
}

/** Every account's gate (the kill switch moved, the daily check). */
export async function refreshAllGates(db, auth) {
  const all = await db.collection('cloudMembers').get();
  for (const s of all.docs) await refreshGate(db, auth, s.id, s.get('email') ?? null);
}

/**
 * Which older versions to evict so an account holding [saveCount] saves keeps to [maxSaves]: from [versions]
 * (`{ path, kind, createdAt, pinned, head }`, every version of every game), the oldest first, ordinary older versions
 * before a lost conflict's copy, never a game's current save (head) or a pinned one.
 */
export function toEvict(versions, saveCount, maxSaves) {
  const over = saveCount - maxSaves;
  if (!(over > 0)) return [];
  return versions
    .filter((v) => !v.head && !v.pinned)
    .sort((a, b) => (a.kind === 'conflict') - (b.kind === 'conflict') || a.createdAt - b.createdAt)
    .slice(0, over)
    .map((v) => v.path);
}
