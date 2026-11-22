// CLOUD SYNC's firestore.rules and storage.rules against the emulators: `npm run test:rules` (needs Java and the
// firebase CLI; plain `npm test` leaves this folder out). Every way in that isn't an invited account's own, live device
// must be refused, and a game's head may only move rev -> rev + 1 from the rev it replaces.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, writeBatch, serverTimestamp, Timestamp } from 'firebase/firestore';
import { ref, uploadBytes } from 'firebase/storage';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const ME = 'alice';
const DID = 'devicealice1';
const G = 'a'.repeat(40);
const SHA = 'b'.repeat(40);
const SHA2 = 'c'.repeat(40);
let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-pokedaisy',
    firestore: { rules: read('../../firestore.rules') },
    storage: { rules: read('../../storage.rules') },
  });
});
after(async () => env?.cleanup());

const long = Timestamp.fromMillis(Date.now() - 3_600_000);
const LIMITS = { maxBytes: 536870912, maxSaves: 300, maxRoms: 5, maxDevices: 5 };
async function seed({ enabled = true, active = true, revoked = false, head = true, limits = {}, usedBytes = 0, gameCount = 1, until = null } = {}) {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'cloudConfig/global'), { enabled });
    // the gate, as functions/gate.js writes it
    await setDoc(doc(db, `cloudMembers/${ME}`), {
      active, on: active && enabled, revoked: revoked ? [DID] : [], limits: { ...LIMITS, ...limits }, usedBytes, gameCount,
      until: until == null ? null : Timestamp.fromMillis(until),
    });
    await setDoc(doc(db, `cloudAccess/alice@example.com`), { status: 'active' });
    await setDoc(doc(db, `users/${ME}`), { keepVersions: 10, updatedAt: long });
    await setDoc(doc(db, `users/${ME}/devices/${DID}`), { name: 'Thor', model: 'AYN', revoked, lastSeen: long });
    if (head) {
      await setDoc(doc(db, `users/${ME}/games/${G}/versions/v0000001`), { kind: 'save', sha1: SHA, size: 131072, platform: 'gba', deviceId: DID, deviceName: 'Thor', createdAt: long, pinned: false });
      await setDoc(doc(db, `users/${ME}/games/${G}`), {
        rev: 1, parentRev: 0, versionId: 'v0000001', kind: 'save', sha1: SHA, size: 131072, platform: 'gba', title: 'Game',
        deviceId: DID, deviceName: 'Thor', updatedAt: long,
      });
    }
  });
}
const me = (claims = { did: DID }) => env.authenticatedContext(ME, claims);

/** One upload: the version and the head that names it, in one commit. */
function upload(db, { rev, parentRev, vid = `v${rev}xxxxxxx`, sha1 = SHA2, size = 131072, platform = 'gba', did = DID, kind = 'save' }) {
  const b = writeBatch(db);
  b.set(doc(db, `users/${ME}/games/${G}/versions/${vid}`), {
    kind, sha1, size, platform, deviceId: did, deviceName: 'Thor', createdAt: serverTimestamp(), pinned: false,
  });
  const head = {
    rev, parentRev, versionId: vid, kind, sha1, size, platform, title: 'Game', deviceId: did, deviceName: 'Thor',
    updatedAt: serverTimestamp(),
  };
  if (rev === 1) b.set(doc(db, `users/${ME}/games/${G}`), head);
  else b.update(doc(db, `users/${ME}/games/${G}`), head);
  return b.commit();
}

beforeEach(() => seed());

test('an invited account reads its own data from a live device', async () => {
  await assertSucceeds(getDoc(doc(me().firestore(), `users/${ME}/games/${G}`)));
});

test('no way in for strangers, other accounts, missing device ids, revoked devices or a paused cloud', async () => {
  const path = `users/${ME}/games/${G}`;
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), path)));
  await assertFails(getDoc(doc(env.authenticatedContext('mallory', { did: DID }).firestore(), path)));
  await assertFails(getDoc(doc(me({}).firestore(), path)));
  await assertFails(getDoc(doc(me({ did: 'someoneelse' }).firestore(), path)));
  await seed({ active: false });
  await assertFails(getDoc(doc(me().firestore(), path)));
  await seed({ revoked: true });
  await assertFails(getDoc(doc(me().firestore(), path)));
  await seed({ enabled: false });
  await assertFails(getDoc(doc(me().firestore(), path)));
});

test('the list, the switch, the audit and link requests are the functions\' alone', async () => {
  const db = me().firestore();
  for (const p of ['cloudAccess/alice@example.com', 'cloudMembers/alice', 'cloudConfig/global', 'audit/x', 'linkRequests/x']) {
    await assertFails(getDoc(doc(db, p)));
    await assertFails(setDoc(doc(db, p), { active: true, enabled: true, status: 'active' }));
  }
  await assertFails(setDoc(doc(db, `users/${ME}/devices/newone`), { name: 'x', revoked: false }));
});

test('the head moves only rev -> rev + 1 from the rev it replaces', async () => {
  const db = me().firestore();
  await assertFails(upload(db, { rev: 3, parentRev: 1 }));           // skipping a rev
  await assertFails(upload(db, { rev: 2, parentRev: 0 }));           // from a rev that isn't the head's
  await assertFails(upload(db, { rev: 1, parentRev: 0 }));           // rewinding
  await assertSucceeds(upload(db, { rev: 2, parentRev: 1 }));
  // A device that missed rev 2 (offline) tries to land its own rev 2: refused, it becomes a conflict.
  await assertFails(upload(db, { rev: 2, parentRev: 1, vid: 'vstalexxxxx', sha1: 'd'.repeat(40) }));
});

test('a new game starts at rev 1; uploads are checked for size, platform and the writing device', async () => {
  await seed({ head: false });
  const db = me().firestore();
  await assertFails(upload(db, { rev: 1, parentRev: 0, size: 262145 }));
  await assertFails(upload(db, { rev: 1, parentRev: 0, platform: 'n64' }));
  await assertFails(upload(db, { rev: 1, parentRev: 0, did: 'notmine' }));
  await assertFails(upload(db, { rev: 2, parentRev: 1 }));
  await assertSucceeds(upload(db, { rev: 1, parentRev: 0, platform: 'nds', size: 2097152 }));
});

test('a version naming itself the head without the head moving is refused; a conflict is kept 30 days', async () => {
  const db = me().firestore();
  await assertFails(setDoc(doc(db, `users/${ME}/games/${G}/versions/vlonelyxxx`), {
    kind: 'save', sha1: SHA2, size: 10, platform: 'gba', deviceId: DID, deviceName: 'Thor', createdAt: serverTimestamp(), pinned: false,
  }));
  await assertFails(setDoc(doc(db, `users/${ME}/games/${G}/versions/vconflictx`), {
    kind: 'conflict', baseRev: 1, sha1: SHA2, size: 10, platform: 'gba', deviceId: DID, deviceName: 'Thor',
    createdAt: serverTimestamp(), pinned: false, expireAt: Timestamp.fromMillis(Date.now() + 86_400_000),
  }));
});

test('a lost conflict, PIN / UNPIN, the lease and a device reporting in all work', async () => {
  const db = me().firestore();
  const thirty = Timestamp.fromMillis(Date.now() + 30 * 86_400_000);
  const conflict = doc(db, `users/${ME}/games/${G}/versions/vconflictx`);
  await assertSucceeds(setDoc(conflict, {
    kind: 'conflict', baseRev: 1, sha1: SHA2, size: 10, platform: 'gba', deviceId: DID, deviceName: 'Thor',
    createdAt: serverTimestamp(), pinned: false, expireAt: thirty,
  }));
  const { deleteField } = await import('firebase/firestore');
  await assertSucceeds(updateDoc(conflict, { pinned: true, expireAt: deleteField() }));
  await assertSucceeds(updateDoc(conflict, { pinned: false, expireAt: thirty }));
  await assertFails(updateDoc(conflict, { sha1: SHA }));
  await assertSucceeds(updateDoc(doc(db, `users/${ME}/games/${G}/versions/v0000001`), { pinned: true }));
  const lease = doc(db, `users/${ME}/leases/${G}`);
  await assertSucceeds(setDoc(lease, { deviceId: DID, deviceName: 'Thor', heartbeat: serverTimestamp() }));
  await assertFails(setDoc(lease, { deviceId: DID, deviceName: 'Thor', heartbeat: serverTimestamp() }));   // under 20 s
  await assertFails(setDoc(lease, { deviceId: 'phone', deviceName: 'Phone', heartbeat: serverTimestamp() }));
  await assertSucceeds(updateDoc(doc(db, `users/${ME}/devices/${DID}`), { name: 'Thor Pro', appVersion: '1.6.1', lastSeen: serverTimestamp() }));
  await assertFails(updateDoc(doc(db, `users/${ME}/devices/${DID}`), { revoked: false, name: 'x' }));
  await assertSucceeds(setDoc(doc(db, `users/${ME}`), { keepVersions: 5, updatedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(db, `users/${ME}`), { keepVersions: 500, updatedAt: serverTimestamp() }));
});

test('five ROM slots and no more', async () => {
  const db = me().firestore();
  const rom = { sha1: SHA, size: 16777216, gzSize: 9000000, platform: 'gba', title: 'Game', deviceId: DID, deviceName: 'Thor', updatedAt: serverTimestamp() };
  await assertSucceeds(setDoc(doc(db, `users/${ME}/roms/4`), rom));
  await assertFails(setDoc(doc(db, `users/${ME}/roms/5`), rom));
  await assertFails(setDoc(doc(db, `users/${ME}/roms/0`), { ...rom, platform: 'nds' }));
  await assertFails(setDoc(doc(db, `users/${ME}/roms/0`), { ...rom, size: 33554433 }));
});

test('a device may revoke a sibling but never bring one back', async () => {
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), `users/${ME}/devices/phone`), { name: 'Phone', revoked: false, lastSeen: long }));
  const db = me().firestore();
  await assertSucceeds(updateDoc(doc(db, `users/${ME}/devices/phone`), { revoked: true }));
  await assertFails(updateDoc(doc(db, `users/${ME}/devices/phone`), { revoked: false }));
});

test('storage: own saves created once, sized; ROMs only into a slot that names them', async () => {
  const s = me().storage();
  const save = new Uint8Array(1024);
  const meta = { contentType: 'application/octet-stream' };
  await assertSucceeds(uploadBytes(ref(s, `users/${ME}/saves/${G}/v0000002x`), save, meta));
  await assertFails(uploadBytes(ref(s, `users/${ME}/saves/${G}/v0000002x`), save, meta));          // no overwrite
  await assertFails(uploadBytes(ref(s, `users/${ME}/saves/${G}/v0000003x`), new Uint8Array(2097153), meta));
  await assertFails(uploadBytes(ref(env.authenticatedContext('mallory', { did: DID }).storage(), `users/${ME}/saves/${G}/v0000004x`), save, meta));
  const gz = { contentType: 'application/gzip', customMetadata: { slot: '1' } };
  await assertFails(uploadBytes(ref(s, `users/${ME}/roms/${SHA}.gz`), save, gz));                // no slot holds it yet
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), `users/${ME}/roms/1`), { sha1: SHA }));
  await assertSucceeds(uploadBytes(ref(s, `users/${ME}/roms/${SHA}.gz`), save, gz));
});

test('limits: a new game needs room in the plan\'s total saves; ROM slots follow the plan; BACKUPS PER GAME is the player\'s', async () => {
  let db = me().firestore();
  await assertSucceeds(setDoc(doc(db, `users/${ME}`), { keepVersions: 50, updatedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(db, `users/${ME}`), { keepVersions: 51, updatedAt: serverTimestamp() }));
  // a first game while the account holds 299 of 300, then none at 300
  await seed({ head: false, gameCount: 299 });
  await assertSucceeds(upload(me().firestore(), { rev: 1, parentRev: 0 }));
  await seed({ head: false, gameCount: 300 });
  await assertFails(upload(me().firestore(), { rev: 1, parentRev: 0 }));
  // an existing game still moves on at the limit
  await seed({ gameCount: 300 });
  await assertSucceeds(upload(me().firestore(), { rev: 2, parentRev: 1 }));
  const rom = { sha1: SHA, size: 16777216, gzSize: 9000000, platform: 'gba', title: 'Game', deviceId: DID, deviceName: 'Thor', updatedAt: serverTimestamp() };
  await seed({ limits: { maxRoms: 12 } });
  db = me().firestore();
  await assertSucceeds(setDoc(doc(db, `users/${ME}/roms/11`), rom));
  await assertFails(setDoc(doc(db, `users/${ME}/roms/12`), rom));
  await seed({ limits: { maxRoms: 0 } });
  await assertFails(setDoc(doc(me().firestore(), `users/${ME}/roms/0`), rom));
});

test('storage: the account\'s space, a removed device and a paused cloud', async () => {
  const save = new Uint8Array(1024);
  const meta = { contentType: 'application/octet-stream' };
  await seed({ usedBytes: 536870912 - 1024 });
  await assertSucceeds(uploadBytes(ref(me().storage(), `users/${ME}/saves/${G}/v0000010x`), save, meta));
  await seed({ usedBytes: 536870912 - 1023 });
  await assertFails(uploadBytes(ref(me().storage(), `users/${ME}/saves/${G}/v0000011x`), save, meta));
  await seed({ limits: { maxBytes: 1073741824 }, usedBytes: 536870912 });
  await assertSucceeds(uploadBytes(ref(me().storage(), `users/${ME}/saves/${G}/v0000012x`), save, meta));
  await seed({ revoked: true });
  await assertFails(uploadBytes(ref(me().storage(), `users/${ME}/saves/${G}/v0000013x`), save, meta));
  await seed({ enabled: false });
  await assertFails(uploadBytes(ref(me().storage(), `users/${ME}/saves/${G}/v0000014x`), save, meta));
  await seed({ active: false });
  await assertFails(uploadBytes(ref(me().storage(), `users/${ME}/saves/${G}/v0000015x`), save, meta));
  // a ROM slot past the account's maxRoms
  await seed({ limits: { maxRoms: 2 } });
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), `users/${ME}/roms/3`), { sha1: SHA }));
  await assertFails(uploadBytes(ref(me().storage(), `users/${ME}/roms/${SHA}.gz`), save, { contentType: 'application/gzip', customMetadata: { slot: '3' } }));
});

test('a save edited on the web is a head like any other; an unknown kind is refused', async () => {
  const db = me().firestore();
  await assertFails(upload(db, { rev: 2, parentRev: 1, kind: 'hacked' }));
  await assertSucceeds(upload(db, { rev: 2, parentRev: 1, kind: 'edited' }));
});

test('a plan that ran out (the Free tier): nothing new goes up, everything stays readable', async () => {
  const save = new Uint8Array(1024);
  const meta = { contentType: 'application/octet-stream' };
  await seed({ until: Date.now() - 60_000 });
  const db = me().firestore();
  await assertSucceeds(getDoc(doc(db, `users/${ME}/games/${G}`)));
  await assertFails(upload(db, { rev: 2, parentRev: 1 }));
  await assertFails(uploadBytes(ref(me().storage(), `users/${ME}/saves/${G}/v0000020x`), save, meta));
  await assertFails(setDoc(doc(db, `users/${ME}/roms/0`), {
    sha1: SHA, size: 1024, gzSize: 512, platform: 'gba', title: 'Game', deviceId: DID, deviceName: 'Thor', updatedAt: serverTimestamp(),
  }));
  // Before its end, and with no end at all, it works.
  await seed({ until: Date.now() + 86_400_000 });
  await assertSucceeds(upload(me().firestore(), { rev: 2, parentRev: 1 }));
  await assertSucceeds(uploadBytes(ref(me().storage(), `users/${ME}/saves/${G}/v0000021x`), save, meta));
});

test('sprite sheets: sent once for checking, read only by an account that has access, games name theirs', async () => {
  const H = 'd'.repeat(64);
  const png = { contentType: 'image/png' };
  const s = me().storage();
  await assertSucceeds(uploadBytes(ref(s, `users/${ME}/art-incoming/${H}`), new Uint8Array(2048), png));
  await assertFails(uploadBytes(ref(s, `users/${ME}/art-incoming/${H}`), new Uint8Array(2048), png));           // no overwrite
  await assertFails(uploadBytes(ref(s, `users/${ME}/art-incoming/${'e'.repeat(64)}`), new Uint8Array(1048577), png));
  await assertFails(uploadBytes(ref(s, `users/${ME}/art-incoming/notahash`), new Uint8Array(10), png));
  await assertFails(uploadBytes(ref(s, `users/${ME}/art-incoming/${'f'.repeat(64)}`), new Uint8Array(10), { contentType: 'text/plain' }));
  await assertFails(uploadBytes(ref(env.authenticatedContext('mallory', { did: DID }).storage(), `users/${ME}/art-incoming/${'1'.repeat(64)}`), new Uint8Array(10), png));
  // Nobody writes the shared copies or the access records but the functions.
  await assertFails(uploadBytes(ref(s, `art/${H}`), new Uint8Array(10), png));
  await assertFails(setDoc(doc(me().firestore(), `users/${ME}/art/${H}`), { at: serverTimestamp() }));
  await assertFails(getDoc(doc(me().firestore(), `artSheets/${H}`)));
  // The shared copy: readable only with the account's own access record.
  await env.withSecurityRulesDisabled((ctx) => ctx.storage().ref(`art/${H}`).put(new Uint8Array(16), png));
  const { getBytes } = await import('firebase/storage');
  await assertFails(getBytes(ref(s, `art/${H}`)));
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), `users/${ME}/art/${H}`), { at: long, size: 16 }));
  await assertSucceeds(getBytes(ref(s, `art/${H}`)));
  await assertFails(getBytes(ref(env.authenticatedContext('mallory', { did: DID }).storage(), `art/${H}`)));
  await seed({ revoked: true });
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), `users/${ME}/art/${H}`), { at: long, size: 16 }));
  await assertFails(getBytes(ref(me().storage(), `art/${H}`)));
  // A game names its sheet, in the sheet's shape only.
  await seed();
  const db = me().firestore();
  const art = { sheet: H, cols: 32, cell: 32, count: 413, egg: 412, updatedAt: serverTimestamp() };
  await assertSucceeds(setDoc(doc(db, `users/${ME}/gameArt/${G}`), art));
  await assertFails(setDoc(doc(db, `users/${ME}/gameArt/${G}`), { ...art, sheet: 'x' }));
  await assertFails(setDoc(doc(db, `users/${ME}/gameArt/${G}`), { ...art, egg: 413 }));
  await assertFails(setDoc(doc(db, `users/${ME}/gameArt/${G}`), { ...art, cols: 16 }));
  await assertFails(setDoc(doc(db, `users/${ME}/gameArt/${G}`), { ...art, url: 'https://example.com' }));
});
