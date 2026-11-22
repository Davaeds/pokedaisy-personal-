// CLOUD SYNC's server side (app/src/main/kotlin/com/pokedaisy/app/cloud/, the website's /link/, /cloud/ and
// /admin/cloud/ pages). Invite only: an account is let in only while its verified email is `active` in
// cloudAccess/{email}, which only the admin page (the admin* calls below) changes. Every sign-in a device keeps is a
// custom token minted here with its device id (`did`), which firestore.rules / storage.rules check on every request,
// together with the per-uid mirror cloudMembers/{uid} and the kill switch cloudConfig/global.
//
// Setup (docs/DEVELOPMENT.md's "Cloud sync"): Identity Platform (for the blocking functions and TOTP), the functions'
// service account allowed to sign tokens (Service Account Token Creator on itself), TTL policies on
// linkRequests.expireAt and the versions collection group's expireAt, the CLOUD_OWNER_EMAIL param, then
//   firebase deploy --only functions,firestore:rules,storage
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { beforeUserCreated, beforeUserSignedIn } from 'firebase-functions/v2/identity';
import { onDocumentCreated, onDocumentDeleted, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onObjectFinalized, onObjectDeleted } from 'firebase-functions/v2/storage';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onMessagePublished } from 'firebase-functions/v2/pubsub';
import { defineString } from 'firebase-functions/params';
import { logger } from 'firebase-functions';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { randomBytes } from 'node:crypto';
import * as L from './cloud-limits.js';
import {
  makeCode, normalizeCode, displayCode, requestId, makeSecret, newRequest, pollState, canAnswer, cleanDevice, bucket, sha256,
} from './link.js';
import { toPrune, emailKey, listed, adminRefusal, freshSignIn } from './prune.js';
import { cleanOverrides, effectiveLimits, refreshGate, refreshAllGates, planOf, toEvict } from './gate.js';
import { incomingOf, sheetRefusal, ART_MAX_BYTES } from './art.js';

const OWNER_EMAIL = defineString('CLOUD_OWNER_EMAIL', { default: '' });
const REGION = 'us-central1';
const call = (opts = {}) => ({ region: REGION, maxInstances: 5, ...opts });

const db = () => getFirestore();
const nowMs = () => Date.now();
const nowSeconds = () => Math.floor(Date.now() / 1000);
const gate = (uid, email) => refreshGate(db(), getAuth(), uid, email);
/** The account's limits as its gate holds them (the default plan's before it has one). */
async function limitsOf(uid) {
  const g = await db().doc(`cloudMembers/${uid}`).get();
  return g.exists && g.get('limits') ? effectiveLimits(g.get('plan'), g.get('limits')) : effectiveLimits(null, null);
}
/** The account's counters, as its gate holds them. */
const countOf = (g, key) => Number(g?.get?.(key) ?? 0);
const bump = (uid, key, by) => db().doc(`cloudMembers/${uid}`).update({ [key]: FieldValue.increment(by) })
  .catch((e) => logger.warn('cloud: count', { uid, key, e: String(e) }));

// ---- the gate --------------------------------------------------------------------------------------------------

async function enabled() {
  const g = await db().doc('cloudConfig/global').get();
  return g.exists && g.get('enabled') === true;
}

async function accessFor(email) {
  const key = emailKey(email);
  if (!key) return null;
  const s = await db().doc(`cloudAccess/${key}`).get();
  return s.exists ? s.data() : null;
}

/** The caller's verified, invited account, or an HttpsError the app turns into its "invite only" / "paused" notices. */
async function requireListed(request) {
  const auth = request.auth;
  if (!auth) throw new HttpsError('unauthenticated', 'sign in');
  if (!(await enabled())) throw new HttpsError('unavailable', 'cloud paused');
  const user = await getAuth().getUser(auth.uid);
  const token = { ...auth.token, email: user.email, email_verified: user.emailVerified };
  if (!listed(token, await accessFor(user.email))) throw new HttpsError('permission-denied', 'invite only');
  return { uid: auth.uid, email: emailKey(user.email), token: auth.token };
}

async function audit(kind, fields) {
  await db().collection('audit').add({ kind, ...fields, at: FieldValue.serverTimestamp() });
}

/** A stranger's sign-in never makes an account: Identity Platform calls these before creating / signing in a user. */
export const cloudBeforeCreate = beforeUserCreated({ region: REGION }, async (event) => {
  const u = event.data;
  if (!u?.emailVerified || !listed({ email: u.email, email_verified: true }, await accessFor(u.email))) {
    throw new HttpsError('permission-denied', 'invite only');
  }
});
export const cloudBeforeSignIn = beforeUserSignedIn({ region: REGION }, async (event) => {
  const u = event.data;
  // Our custom-token sign-ins are Google / email-link accounts too, so the same check holds for them.
  if (!u?.email || !u.emailVerified || !listed({ email: u.email, email_verified: true }, await accessFor(u.email))) {
    throw new HttpsError('permission-denied', 'invite only');
  }
});

// ---- devices ---------------------------------------------------------------------------------------------------

/** The device doc + its sign-in (a custom token carrying `did`); the uid must already be checked as listed. */
async function mintDevice(uid, device, how) {
  const users = db().doc(`users/${uid}`);
  const live = await users.collection('devices').where('revoked', '==', false).count().get();
  if (live.data().count >= (await limitsOf(uid)).maxDevices) throw new HttpsError('resource-exhausted', 'too many devices');
  const did = randomBytes(12).toString('base64url');
  const d = cleanDevice(device);
  await db().runTransaction(async (tx) => {
    const u = await tx.get(users);
    if (!u.exists) tx.set(users, { keepVersions: L.KEEP_DEFAULT, updatedAt: FieldValue.serverTimestamp() });
    tx.set(users.collection('devices').doc(did), {
      ...d, revoked: false, createdAt: FieldValue.serverTimestamp(), lastSeen: FieldValue.serverTimestamp(), how,
    });
  });
  await gate(uid);
  await audit('device', { uid, did, device: d, how });
  return { did, customToken: await getAuth().createCustomToken(uid, { did }) };
}

/**
 * A device (or the website's /cloud/ pages) signed in with Google / an email link registers itself and gets its own
 * sign-in. The website must come with an App Check token (the APK can't: it's sideloaded).
 */
export const registerDevice = onCall(call(), async (request) => {
  const who = await requireListed(request);
  const device = cleanDevice(request.data?.device);
  if (device.platform === 'web' && !request.app) throw new HttpsError('failed-precondition', 'app check');
  return mintDevice(who.uid, device, device.platform === 'web' ? 'web' : 'google');
});

/**
 * Whether the caller's account may use the cloud right now, answered rather than refused: the app's CLOUD SYNC page
 * says "invite only", "paused" or "this device was removed" from it (a data request only gets a bare refusal).
 */
export const cloudStatus = onCall(call(), async (request) => {
  const auth = request.auth;
  if (!auth) throw new HttpsError('unauthenticated', 'sign in');
  const user = await getAuth().getUser(auth.uid).catch(() => null);
  const invited = !!user && listed({ email: user.email, email_verified: user.emailVerified }, await accessFor(user.email));
  const did = typeof auth.token.did === 'string' ? auth.token.did : null;
  const device = did ? await db().doc(`users/${auth.uid}/devices/${did}`).get() : null;
  return {
    invited,
    enabled: await enabled(),
    revoked: !!device && (!device.exists || device.get('revoked') === true),
    keepVersions: invited ? (await db().doc(`users/${auth.uid}`).get()).get('keepVersions') ?? L.KEEP_DEFAULT : null,
    ...(invited ? await (async () => {
      const g = await db().doc(`cloudMembers/${auth.uid}`).get();
      const until = g.get('until')?.toMillis?.() ?? null;
      return {
        plan: planOf(g.get('plan')), planNames: L.PLAN_NAMES, limits: await limitsOf(auth.uid),
        usedBytes: countOf(g, 'usedBytes'), saveCount: countOf(g, 'saveCount'), gameCount: countOf(g, 'gameCount'),
        // a plan with an end: when it runs out, and whether it has (then nothing new goes up)
        until, expired: until != null && until <= nowMs(),
      };
    })() : {}),
  };
});

// ---- link codes ------------------------------------------------------------------------------------------------

async function rateLimited(key, limit) {
  const ref = db().doc(`rateLimits/${bucket(key, nowMs(), L.RATE_WINDOW_MINUTES)}`);
  return db().runTransaction(async (tx) => {
    const s = await tx.get(ref);
    const n = (s.exists ? s.get('n') : 0) + 1;
    tx.set(ref, { n, expireAt: Timestamp.fromMillis(nowMs() + 2 * L.RATE_WINDOW_MINUTES * 60_000) });
    return n > limit;
  });
}

/** A device asks for a code (no sign-in): the code to show, and the secret only it will poll with. */
export const startLink = onCall(call(), async (request) => {
  if (!(await enabled())) throw new HttpsError('unavailable', 'cloud paused');
  const ipHash = sha256(`ip:${request.rawRequest?.ip ?? ''}`);
  if (await rateLimited(`start_${ipHash}`, L.LINK_STARTS_PER_IP)) throw new HttpsError('resource-exhausted', 'slow down');
  const code = makeCode();
  const secret = makeSecret();
  const r = newRequest(secret, request.data?.device, nowMs(), ipHash);
  await db().doc(`linkRequests/${requestId(code)}`).set({ ...r, expireAt: Timestamp.fromMillis(r.expireAt) });
  return { code: displayCode(code), secret, url: `https://pokedaisy.com/link/#${displayCode(code)}`, expiresIn: L.LINK_MINUTES * 60 };
});

async function findRequest(request, who) {
  const code = normalizeCode(request.data?.code);
  const ref = code && db().doc(`linkRequests/${requestId(code)}`);
  const s = ref && (await ref.get());
  const r = s?.exists ? { ...s.data(), expireAt: s.get('expireAt').toMillis() } : null;
  if (!r || !canAnswer(r, nowMs())) {
    if (await rateLimited(`miss_${who.uid}`, L.LINK_MISSES_PER_UID)) throw new HttpsError('resource-exhausted', 'slow down');
    throw new HttpsError('not-found', 'no such code');
  }
  return { ref, r };
}

/** The person approving sees which device is waiting before they say yes (the guard against a phished code). */
export const getLink = onCall(call(), async (request) => {
  const who = await requireListed(request);
  const { r } = await findRequest(request, who);
  return { device: r.device, expiresAt: r.expireAt };
});

export const approveLink = onCall(call(), async (request) => {
  const who = await requireListed(request);
  const { ref, r } = await findRequest(request, who);
  const approve = request.data?.approve === true;
  await ref.update({ state: approve ? 'approved' : 'declined', uid: approve ? who.uid : null, answeredAt: FieldValue.serverTimestamp() });
  await audit('link', { uid: who.uid, approve, device: r.device });
  return { ok: true };
});

/** The waiting device polls with its secret; once approved it gets its sign-in, once. */
export const pollLink = onCall(call(), async (request) => {
  const code = normalizeCode(request.data?.code);
  if (!code) return { state: 'gone' };
  const ref = db().doc(`linkRequests/${requestId(code)}`);
  const claimed = await db().runTransaction(async (tx) => {
    const s = await tx.get(ref);
    const r = s.exists ? { ...s.data(), expireAt: s.get('expireAt').toMillis() } : null;
    const state = pollState(r, request.data?.secret, nowMs());
    if (state === 'approved') tx.update(ref, { state: 'consumed' });
    return { state, r };
  });
  if (claimed.state !== 'approved') return { state: claimed.state };
  // Still invited at this moment?
  const user = await getAuth().getUser(claimed.r.uid);
  if (!(await enabled()) || !listed({ email: user.email, email_verified: user.emailVerified }, await accessFor(user.email))) {
    return { state: 'gone' };
  }
  const minted = await mintDevice(claimed.r.uid, claimed.r.device, 'link');
  return { state: 'approved', ...minted };
});

// ---- the account -----------------------------------------------------------------------------------------------

async function deleteEverything(uid) {
  await getStorage().bucket().deleteFiles({ prefix: `users/${uid}/` }).catch((e) => logger.warn('cloud: files', { uid, e: String(e) }));
  await db().recursiveDelete(db().doc(`users/${uid}`));
  await db().doc(`cloudMembers/${uid}`).delete().catch(() => {});
}

/**
 * DELETE CLOUD DATA (the app) / DELETE MY CLOUD DATA (the website): every save, ROM and device, then the account.
 * The words typed into the confirm come along; the website's call needs a sign-in from the last few minutes.
 */
export const deleteAccount = onCall(call(), async (request) => {
  const auth = request.auth;
  if (!auth) throw new HttpsError('unauthenticated', 'sign in');
  if (request.data?.confirm !== 'DELETE') throw new HttpsError('invalid-argument', 'confirm');
  if (!auth.token.did && !freshSignIn(auth.token.auth_time, nowSeconds(), L.DELETE_FRESH_SECONDS)) {
    throw new HttpsError('failed-precondition', 'sign in again');
  }
  await deleteEverything(auth.uid);
  await audit('delete', { uid: auth.uid });
  await getAuth().deleteUser(auth.uid).catch(() => {});
  return { ok: true };
});

// ---- housekeeping ----------------------------------------------------------------------------------------------

const versionOf = (s) => ({ id: s.id, kind: s.get('kind'), pinned: s.get('pinned') === true, createdAt: s.get('createdAt')?.toMillis?.() ?? 0 });

/** Every version of every game of an account, as toEvict wants them. */
async function allVersions(uid) {
  const games = await db().collection(`users/${uid}/games`).get();
  const heads = new Map(games.docs.map((d) => [d.id, d.get('versionId')]));
  const out = [];
  for (const game of games.docs) {
    const vs = await game.ref.collection('versions').get();
    for (const s of vs.docs) out.push({ ...versionOf(s), path: s.ref.path, head: heads.get(game.id) === s.id });
  }
  return { games: games.size, versions: out };
}

/**
 * A new save version: counted, then the game keeps its newest BACKUPS PER GAME (the player's pick) plus pinned ones,
 * and the account keeps to its plan's maxSaves: past it, the oldest older versions of any game go.
 */
export const cloudPrune = onDocumentCreated({ document: 'users/{uid}/games/{g}/versions/{v}', region: REGION, maxInstances: 10 }, async (event) => {
  const { uid, g } = event.params;
  await bump(uid, 'saveCount', 1);
  const [user, game, versions, limits, member] = await Promise.all([
    db().doc(`users/${uid}`).get(),
    db().doc(`users/${uid}/games/${g}`).get(),
    db().collection(`users/${uid}/games/${g}/versions`).get(),
    limitsOf(uid),
    db().doc(`cloudMembers/${uid}`).get(),
  ]);
  const keep = Number(user.get('keepVersions')) || L.KEEP_DEFAULT;
  const gone = toPrune(versions.docs.map(versionOf), keep, game.get('versionId'));
  await Promise.all(gone.map((id) => db().doc(`users/${uid}/games/${g}/versions/${id}`).delete()));
  // Over the plan's total (the counter is a hint; the listing decides)
  if (countOf(member, 'saveCount') - gone.length > limits.maxSaves) {
    const all = await allVersions(uid);
    const goneSet = new Set(gone.map((id) => `users/${uid}/games/${g}/versions/${id}`));
    const left = all.versions.filter((v) => !goneSet.has(v.path));
    const evict = toEvict(left, left.length, limits.maxSaves);
    await Promise.all(evict.map((path) => db().doc(path).delete()));
    if (evict.length) logger.info('cloud: evicted', { uid, n: evict.length });
  }
});

/** The only place a save's file is deleted: when its version goes (pruned, evicted, TTL-expired, the game deleted). */
export const cloudVersionDeleted = onDocumentDeleted({ document: 'users/{uid}/games/{g}/versions/{v}', region: REGION, maxInstances: 10 }, async (event) => {
  const { uid, g, v } = event.params;
  await bump(uid, 'saveCount', -1);
  await getStorage().bucket().file(`users/${uid}/saves/${g}/${v}`).delete({ ignoreNotFound: true });
});

/**
 * Games counted as they come and go (firestore.rules lets a new game in only while gameCount is under the plan's
 * maxSaves: each game holds a save). A deleted game takes its versions with it.
 */
export const cloudGameWritten = onDocumentWritten({ document: 'users/{uid}/games/{g}', region: REGION, maxInstances: 10 }, async (event) => {
  const { uid, g } = event.params;
  if (!event.data.after.exists) {
    await bump(uid, 'gameCount', -1);
    await db().recursiveDelete(db().collection(`users/${uid}/games/${g}/versions`));
    return;
  }
  if (!event.data.before.exists) await bump(uid, 'gameCount', 1);
});

/** A ROM slot emptied or replaced: its old file goes, unless another slot still holds the same ROM. */
export const cloudRomWritten = onDocumentWritten({ document: 'users/{uid}/roms/{slot}', region: REGION, maxInstances: 5 }, async (event) => {
  const { uid } = event.params;
  const old = event.data.before.exists ? event.data.before.get('sha1') : null;
  const now = event.data.after.exists ? event.data.after.get('sha1') : null;
  if (!old || old === now) return;
  const still = await db().collection(`users/${uid}/roms`).where('sha1', '==', old).limit(1).get();
  if (still.empty) await getStorage().bucket().file(`users/${uid}/roms/${old}.gz`).delete({ ignoreNotFound: true });
});

/** The uid a file belongs to (users/<uid>/...), or null. */
const ownerOf = (name) => (name?.startsWith('users/') ? name.split('/')[1] || null : null);

/** A file's size added to / taken off its account's usedBytes (storage.rules checks room against it). */
async function countBytes(name, size, sign) {
  const uid = ownerOf(name);
  const n = Number(size);
  if (!uid || !(n > 0)) return;
  await db().doc(`cloudMembers/${uid}`).update({ usedBytes: FieldValue.increment(sign * n) })
    .catch((e) => logger.warn('cloud: count', { uid, e: String(e) }));
}

/**
 * Every new file: counted into its account's space, and its download token stripped (a token makes a URL that works
 * for anyone, rules or not).
 */
export const cloudStripTokens = onObjectFinalized({ region: REGION, maxInstances: 10 }, async (event) => {
  const o = event.data;
  if (!ownerOf(o.name)) return;
  await countBytes(o.name, o.size, 1);
  if (o.metadata?.firebaseStorageDownloadTokens) {
    await getStorage().bucket(o.bucket).file(o.name).setMetadata({ metadata: { firebaseStorageDownloadTokens: null } });
  }
});

export const cloudFileDeleted = onObjectDeleted({ region: REGION, maxInstances: 10 }, async (event) => {
  await countBytes(event.data.name, event.data.size, -1);
});

/**
 * A sprite sheet an account sent (art.js): checked (its name must be its SHA-256, the file a sheet-shaped PNG), kept
 * once as art/{sha256} whoever sends it, and the account given access to it; the upload itself is always deleted.
 */
export const cloudArtIncoming = onObjectFinalized({ region: REGION, maxInstances: 10, memory: '512MiB' }, async (event) => {
  const o = event.data;
  const inc = incomingOf(o.name);
  if (!inc) return;
  const bucket = getStorage().bucket(o.bucket);
  const upload = bucket.file(o.name);
  try {
    const g = await db().doc(`cloudMembers/${inc.uid}`).get();
    if (g.get('on') !== true || !(Number(o.size) <= ART_MAX_BYTES)) return;
    const [bytes] = await upload.download();
    const why = sheetRefusal(bytes, inc.sha256);
    if (why) {
      logger.warn('cloud: sprite sheet refused', { uid: inc.uid, why });
      return;
    }
    const shared = bucket.file(`art/${inc.sha256}`);
    const keep = async () => {
      const [there] = await shared.exists();
      if (!there) await shared.save(bytes, { contentType: 'image/png', resumable: false, metadata: { cacheControl: 'private, max-age=31536000, immutable' } });
    };
    await keep();
    const access = db().doc(`users/${inc.uid}/art/${inc.sha256}`);
    const sheet = db().doc(`artSheets/${inc.sha256}`);
    await db().runTransaction(async (tx) => {
      if ((await tx.get(access)).exists) return;
      tx.set(access, { at: FieldValue.serverTimestamp(), size: bytes.length });
      tx.set(sheet, { refs: FieldValue.increment(1), size: bytes.length }, { merge: true });
    });
    // The last account's access may have gone (and the copy with it) between the two: make sure it's there.
    await keep();
  } finally {
    await upload.delete({ ignoreNotFound: true });
  }
});

/** An account's access to a sprite sheet gone (its data deleted): the shared copy goes with the last one. */
export const cloudArtAccessDeleted = onDocumentDeleted({ document: 'users/{uid}/art/{sha}', region: REGION, maxInstances: 10 }, async (event) => {
  const { sha } = event.params;
  const sheet = db().doc(`artSheets/${sha}`);
  const left = await db().runTransaction(async (tx) => {
    const s = await tx.get(sheet);
    const n = Number(s.get('refs') ?? 1) - 1;
    if (n <= 0) tx.delete(sheet); else tx.update(sheet, { refs: n });
    return n;
  });
  if (left <= 0) await getStorage().bucket().file(`art/${sha}`).delete({ ignoreNotFound: true });
});

/** A device removed (from the app, the website or the admin page): Storage's gate learns it too. */
export const cloudDeviceWritten = onDocumentWritten({ document: 'users/{uid}/devices/{did}', region: REGION, maxInstances: 5 }, async (event) => {
  const was = event.data.before.exists && event.data.before.get('revoked') === true;
  const now = event.data.after.exists && event.data.after.get('revoked') === true;
  if (was !== now || !event.data.after.exists) await gate(event.params.uid);
});

/** An account's real usage, from its files and documents (the daily recount, and the admin page's detail). */
async function recount(uid) {
  const [[files], all] = await Promise.all([getStorage().bucket().getFiles({ prefix: `users/${uid}/` }), allVersions(uid)]);
  const usage = {
    usedBytes: files.reduce((n, f) => n + Number(f.metadata.size ?? 0), 0),
    gameCount: all.games,
    saveCount: all.versions.length,
  };
  await db().doc(`cloudMembers/${uid}`).set(usage, { merge: true });
  return { ...usage, versions: all.versions };
}

/** Daily: accounts taken off the list more than REMOVAL_GRACE_DAYS ago lose their data. */
export const cloudDaily = onSchedule({ schedule: 'every day 04:00', region: REGION, timeZone: 'UTC' }, async () => {
  const due = await db().collection('cloudAccess').where('status', '==', 'removed').where('deleteAt', '<=', Timestamp.now()).get();
  for (const s of due.docs) {
    const user = await getAuth().getUserByEmail(s.id).catch(() => null);
    if (user) {
      await deleteEverything(user.uid);
      await getAuth().deleteUser(user.uid).catch(() => {});
    }
    await s.ref.update({ status: 'deleted', deletedAt: FieldValue.serverTimestamp() });
    await audit('purge', { email: s.id });
  }
  // Every gate checked against what it mirrors, and every account's space counted again from its files.
  await refreshAllGates(db(), getAuth());
  const gates = await db().collection('cloudMembers').get();
  for (const g of gates.docs) await recount(g.id).catch((e) => logger.warn('cloud: recount', { uid: g.id, e: String(e) }));
});

/** The budget alert (Cloud Billing -> Pub/Sub topic `cloud-budget`) past its limit: the kill switch goes off. */
export const cloudBudget = onMessagePublished({ topic: 'cloud-budget', region: REGION }, async (event) => {
  const b = event.data.message.json ?? {};
  if (b.costAmount > 0 && b.budgetAmount > 0 && b.costAmount >= b.budgetAmount) {
    await db().doc('cloudConfig/global').set({ enabled: false, why: 'budget', at: FieldValue.serverTimestamp() }, { merge: true });
    await refreshAllGates(db(), getAuth());
    await audit('kill', { why: 'budget', cost: b.costAmount });
  }
});

// ---- the admin page (/admin/cloud/), the owner only ------------------------------------------------------------

async function requireAdmin(request) {
  if (!request.app) throw new HttpsError('failed-precondition', 'app check');
  const why = adminRefusal(request.auth?.token, OWNER_EMAIL.value(), nowSeconds());
  if (why) throw new HttpsError('permission-denied', why);
  return request.auth;
}
const adminCall = (handler) => onCall(call({ enforceAppCheck: true, maxInstances: 2 }), async (request) => {
  const admin = await requireAdmin(request);
  const out = await handler(request.data ?? {}, admin);
  await audit('admin', { what: handler.name, data: JSON.stringify(request.data ?? {}).slice(0, 500) });
  return out ?? { ok: true };
});

async function cutOff(email, deleteAt) {
  const user = await getAuth().getUserByEmail(email).catch(() => null);
  if (!user) return;
  await gate(user.uid, email);
  const devices = await db().collection(`users/${user.uid}/devices`).where('revoked', '==', false).get();
  await Promise.all(devices.docs.map((d) => d.ref.update({ revoked: true })));
  await getAuth().revokeRefreshTokens(user.uid);
  logger.info('cloud: cut off', { uid: user.uid, deleteAt });
}

export const adminAddEmail = adminCall(async function add({ email, note, plan }) {
  const key = emailKey(email);
  if (!key) throw new HttpsError('invalid-argument', 'email');
  const was = await db().doc(`cloudAccess/${key}`).get();
  const p = planOf(plan ?? was.get('plan'));
  await db().doc(`cloudAccess/${key}`).set({
    status: 'active', note: typeof note === 'string' ? note.slice(0, 200) : (was.get('note') ?? ''),
    plan: p,
    // a plan with an end runs from when it was picked (or the first sign-in, if later)
    ...(!was.exists || planOf(was.get('plan')) !== p ? { planSince: FieldValue.serverTimestamp() } : {}),
    addedAt: was.exists && was.get('addedAt') ? was.get('addedAt') : FieldValue.serverTimestamp(),
    removedAt: FieldValue.delete(), deleteAt: FieldValue.delete(),
  }, { merge: true });
  // Added back within the grace days: their uid is let in again (their devices sign in anew).
  const user = await getAuth().getUserByEmail(key).catch(() => null);
  if (user) await gate(user.uid, key);
});

/**
 * One account's plan and its own limits on top ({ maxBytes, maxSaves, maxRoms, maxDevices }; an empty value = the
 * plan's): kept on its list entry, so they hold before it has an account and after it's added back.
 */
export const adminSetLimits = adminCall(async function setLimits({ email, plan, limits }) {
  const key = emailKey(email);
  if (!key) throw new HttpsError('invalid-argument', 'email');
  let overrides;
  try { overrides = cleanOverrides(limits); } catch (e) { throw new HttpsError('invalid-argument', e.message); }
  const ref = db().doc(`cloudAccess/${key}`);
  const was = await ref.get();
  if (!was.exists) throw new HttpsError('not-found', 'not on the list');
  const p = planOf(plan ?? was.get('plan'));
  await ref.update({ limits: overrides, plan: p, ...(planOf(was.get('plan')) !== p ? { planSince: FieldValue.serverTimestamp() } : {}) });
  const user = await getAuth().getUserByEmail(key).catch(() => null);
  if (user) await gate(user.uid, key);
  return { plan: p, limits: effectiveLimits(p, overrides) };
});

export const adminRemoveEmail = adminCall(async function remove({ email }) {
  const key = emailKey(email);
  if (!key) throw new HttpsError('invalid-argument', 'email');
  const deleteAt = Timestamp.fromMillis(nowMs() + L.REMOVAL_GRACE_DAYS * 86_400_000);
  await db().doc(`cloudAccess/${key}`).set({ status: 'removed', removedAt: FieldValue.serverTimestamp(), deleteAt }, { merge: true });
  await cutOff(key, deleteAt.toMillis());
});

export const adminRevokeDevice = adminCall(async function revoke({ uid, did }) {
  if (typeof uid !== 'string' || typeof did !== 'string') throw new HttpsError('invalid-argument', 'device');
  await db().doc(`users/${uid}/devices/${did}`).update({ revoked: true });
  await gate(uid);
});

export const adminSignOutEverywhere = adminCall(async function signOut({ uid }) {
  if (typeof uid !== 'string') throw new HttpsError('invalid-argument', 'uid');
  const devices = await db().collection(`users/${uid}/devices`).where('revoked', '==', false).get();
  await Promise.all(devices.docs.map((d) => d.ref.update({ revoked: true })));
  await getAuth().revokeRefreshTokens(uid);
  await gate(uid);
});

export const adminSetEnabled = adminCall(async function setEnabled({ enabled: on }) {
  await db().doc('cloudConfig/global').set({ enabled: on === true, why: 'admin', at: FieldValue.serverTimestamp() }, { merge: true });
  await refreshAllGates(db(), getAuth());
});

/** The list, each account's devices / games / storage, and the switch. */
export const adminOverview = adminCall(async function overview() {
  const [access, global] = await Promise.all([db().collection('cloudAccess').get(), db().doc('cloudConfig/global').get()]);
  const people = [];
  for (const a of access.docs) {
    const plan = planOf(a.get('plan'));
    const row = {
      email: a.id, status: a.get('status'), note: a.get('note') ?? '', plan,
      overrides: a.get('limits') ?? {}, limits: effectiveLimits(plan, a.get('limits')),
      addedAt: a.get('addedAt')?.toMillis?.() ?? null, deleteAt: a.get('deleteAt')?.toMillis?.() ?? null,
    };
    const user = await getAuth().getUserByEmail(a.id).catch(() => null);
    if (user) {
      const u = db().doc(`users/${user.uid}`);
      const [devices, games, roms] = await Promise.all([u.collection('devices').get(), u.collection('games').get(), u.collection('roms').get()]);
      row.uid = user.uid;
      row.lastSignIn = user.metadata.lastSignInTime ?? null;
      row.devices = devices.docs.map((d) => ({
        did: d.id, name: d.get('name'), model: d.get('model'), platform: d.get('platform'), appVersion: d.get('appVersion'),
        revoked: d.get('revoked') === true, lastSeen: d.get('lastSeen')?.toMillis?.() ?? null,
      }));
      row.games = games.size;
      row.lastSync = Math.max(0, ...games.docs.map((d) => d.get('updatedAt')?.toMillis?.() ?? 0)) || null;
      row.roms = roms.docs.map((d) => ({ slot: d.id, title: d.get('title'), size: d.get('size') }));
      const m = await db().doc(`cloudMembers/${user.uid}`).get();
      row.bytes = countOf(m, 'usedBytes');
      row.saves = countOf(m, 'saveCount');
      row.on = m.get('on') === true;
      row.startedAt = m.get('startedAt')?.toMillis?.() ?? null;
      row.until = m.get('until')?.toMillis?.() ?? null;
      row.appVersions = [...new Set(row.devices.filter((d) => !d.revoked && d.appVersion && d.appVersion !== 'web').map((d) => d.appVersion))];
    }
    people.push(row);
  }
  return {
    enabled: global.exists && global.get('enabled') === true, people,
    plans: L.PLANS, planNames: L.PLAN_NAMES, planPrices: L.PLAN_PRICES, defaultPlan: L.DEFAULT_PLAN, ranges: L.LIMIT_RANGES,
  };
});

/** One account in full for the admin page's drawer: its games with their saves, ROMs and devices, counted afresh. */
export const adminMemberDetail = adminCall(async function memberDetail({ uid }) {
  if (typeof uid !== 'string' || !uid) throw new HttpsError('invalid-argument', 'uid');
  const email = emailKey((await getAuth().getUser(uid)).email);
  await gate(uid, email);
  const usage = await recount(uid);
  const u = db().doc(`users/${uid}`);
  const [games, roms, devices, user] = await Promise.all([u.collection('games').get(), u.collection('roms').get(), u.collection('devices').get(), u.get()]);
  const perGame = new Map();
  for (const v of usage.versions) {
    const key = v.path.split('/')[3];
    const e = perGame.get(key) ?? { versions: 0, pinned: 0, conflicts: 0 };
    e.versions++;
    if (v.pinned) e.pinned++;
    if (v.kind === 'conflict') e.conflicts++;
    perGame.set(key, e);
  }
  return {
    uid, email, keepVersions: user.get('keepVersions') ?? L.KEEP_DEFAULT,
    usage: { usedBytes: usage.usedBytes, gameCount: usage.gameCount, saveCount: usage.saveCount },
    games: games.docs.map((d) => ({
      key: d.id, title: d.get('title'), platform: d.get('platform'), rev: d.get('rev'), size: d.get('size'), kind: d.get('kind'),
      deviceName: d.get('deviceName'), updatedAt: d.get('updatedAt')?.toMillis?.() ?? null, summary: d.get('summary') ?? null,
      ...(perGame.get(d.id) ?? { versions: 0, pinned: 0, conflicts: 0 }),
    })).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)),
    roms: roms.docs.map((d) => ({ slot: d.id, title: d.get('title'), size: d.get('size'), gzSize: d.get('gzSize'), platform: d.get('platform'), deviceName: d.get('deviceName'), updatedAt: d.get('updatedAt')?.toMillis?.() ?? null })),
    devices: devices.docs.map((d) => ({
      did: d.id, name: d.get('name'), model: d.get('model'), platform: d.get('platform'), appVersion: d.get('appVersion'),
      revoked: d.get('revoked') === true, how: d.get('how') ?? null, lastSeen: d.get('lastSeen')?.toMillis?.() ?? null,
      createdAt: d.get('createdAt')?.toMillis?.() ?? null,
    })),
  };
});

export const adminAudit = adminCall(async function auditLog({ limit }) {
  const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const s = await db().collection('audit').orderBy('at', 'desc').limit(n).get();
  return { entries: s.docs.map((d) => ({ id: d.id, ...d.data(), at: d.get('at')?.toMillis?.() ?? null })) };
});
