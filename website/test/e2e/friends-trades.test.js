// FRIENDS and trades end to end, on the emulators (auth, Firestore, Storage and the functions themselves):
// `npm run test:e2e` (Java and the firebase CLI; plain `npm test` leaves this folder out). Three invited accounts, each
// signed in as a device the way the app and the /cloud/ page are (a custom token with its `did`), with synthetic saves
// (test/gen3-synthetic.js: no real save). The steps are the page's own (src/lib/cloud/trades.js); the saves go up and
// come back through the real rules and Storage, so what's checked is what a player would get.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithCustomToken } from 'firebase/auth';
import {
  getFirestore, connectFirestoreEmulator, doc, getDoc, getDocs, setDoc, collection, query, where, writeBatch, serverTimestamp,
} from 'firebase/firestore';
import { getStorage, connectStorageEmulator, ref, uploadBytes, getBytes } from 'firebase/storage';
import { getFunctions, connectFunctionsEmulator, httpsCallable } from 'firebase/functions';
import { FORMATS, readGen3 } from '../../src/lib/saves/gen3.js';
import { sha1, newVersionId } from '../../src/lib/cloud/saves.js';
import * as T from '../../src/lib/cloud/trades.js';
import { tradeBlocker } from '../../src/lib/saves/gen3-trade.js';
import { saveFile, blocks, boxMon, DATA } from '../gen3-synthetic.js';

// firebase-admin lives with the functions (functions/package.json): the seeding uses that copy, as gate.js does.
const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const admin = require('firebase-admin/app');
const { getAuth: adminAuthOf } = require('firebase-admin/auth');
const { getFirestore: adminDbOf } = require('firebase-admin/firestore');
const { refreshGate } = await import('../../functions/gate.js');

const PROJECT = 'demo-pokedaisy';
const KADABRA = 64;
const ALAKAZAM = 65;
const GRAVELER = 75;
const GOLEM = 76;
const EMERALD = 'e'.repeat(40);
const FIRERED = 'f'.repeat(40);

let adminApp;
let adb;
let aauth;
const people = {};

/** A save of [id]'s family with [mons] in box 1 ({ slot, species, personality }); FireRed's linked with Hoenn. */
function saveOf(id, mons) {
  const f = FORMATS[id];
  const b = blocks(f);
  if (f.linkRsFlag) b.sb1[f.flags + (f.linkRsFlag >> 3)] |= 1 << (f.linkRsFlag & 7);
  for (const m of mons) {
    const exp = DATA.expTables[DATA.growth[m.species]][30];
    b.storage.set(boxMon({ personality: m.personality, otId: m.otId ?? 0x1111, species: m.species, exp, moves: [33, 0, 0, 0], pp: [35, 0, 0, 0], ivs: [5, 5, 5, 5, 5, 5], nickname: DATA.species[m.species].toUpperCase(), ot: 'TESTER' }), 4 + m.slot * 80);
  }
  return saveFile(f, b.sb2, b.sb1, b.storage);
}

/** An invited account signed in as a device: its client SDK, and the page's own steps' [io]. */
async function person(name) {
  const uid = name;
  const email = `${name}@example.com`;
  const did = `${name}device01`;
  await aauth.createUser({ uid, email, emailVerified: true });
  await adb.doc(`cloudAccess/${email}`).set({ status: 'active', plan: 'basic' });
  await adb.doc(`users/${uid}`).set({ keepVersions: 10 });
  await adb.doc(`users/${uid}/devices/${did}`).set({ name: `${name}'s browser`, model: 'test', platform: 'web', revoked: false });
  await refreshGate(adb, aauth, uid, email);
  const app = initializeApp({ apiKey: 'demo', projectId: PROJECT, storageBucket: `${PROJECT}.appspot.com`, appId: name }, name);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
  const db = getFirestore(app);
  const [fh, fp] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(db, fh, Number(fp));
  const storage = getStorage(app);
  const [sh, sp] = process.env.FIREBASE_STORAGE_EMULATOR_HOST.split(':');
  connectStorageEmulator(storage, sh, Number(sp));
  const functions = getFunctions(app, 'us-central1');
  connectFunctionsEmulator(functions, '127.0.0.1', 5001);
  await signInWithCustomToken(auth, await aauth.createCustomToken(uid, { did }));
  const call = async (fn, data = {}) => (await httpsCallable(functions, fn)(data)).data;

  /**
   * The page's pushHead: the bytes to a new version, then the head moved rev -> rev + 1 in one commit. The rules let a
   * game's head move at most every 2 s, so a step right after another of the same game waits that out, as a person would.
   */
  const lastPush = new Map();
  async function push(key, title, bytes, expectVersion = null) {
    const wait = 2100 - (Date.now() - (lastPush.get(key) ?? 0));
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastPush.set(key, Date.now());
    const now = await getDoc(doc(db, `users/${uid}/games/${key}`));
    const head = now.exists() ? now.data() : null;
    if (expectVersion && head?.versionId !== expectVersion) throw new Error(`moved: ${head?.deviceName}`);
    const vid = newVersionId();
    const digest = await sha1(bytes);
    await uploadBytes(ref(storage, `users/${uid}/saves/${key}/${vid}`), bytes, { contentType: 'application/octet-stream' });
    const rev = (head?.rev ?? 0) + 1;
    const common = { sha1: digest, size: bytes.length, platform: 'gba', deviceId: did, deviceName: 'Web' };
    const b = writeBatch(db);
    b.set(doc(db, `users/${uid}/games/${key}/versions/${vid}`), { ...common, kind: head ? 'edited' : 'save', rev, createdAt: serverTimestamp(), pinned: false });
    b.set(doc(db, `users/${uid}/games/${key}`), { ...common, kind: head ? 'edited' : 'save', title, rev, parentRev: head?.rev ?? 0, versionId: vid, updatedAt: serverTimestamp() });
    await b.commit();
  }
  /** The game's head and newest save, opened for a trade (the page's openForTrade, minus the lease check). */
  async function open(key) {
    const h = { key, ...(await getDoc(doc(db, `users/${uid}/games/${key}`))).data() };
    return T.openSave(h, new Uint8Array(await getBytes(ref(storage, `users/${uid}/saves/${key}/${h.versionId}`))));
  }
  const io = { call, save: (o) => push(o.h.key, o.h.title, o.editor.bytes(), o.h.versionId) };
  const trades = async () => {
    const [a, b] = await Promise.all([
      getDocs(query(collection(db, 'cloudTrades'), where('from', '==', uid))),
      getDocs(query(collection(db, 'cloudTrades'), where('to', '==', uid))),
    ]);
    return [...a.docs, ...b.docs].map((d) => ({ id: d.id, ...d.data() }));
  };
  const trade = async (id) => (await trades()).find((t) => t.id === id);
  return { uid, app, db, storage, call, push, open, io, trades, trade };
}

before(async () => {
  adminApp = admin.initializeApp({ projectId: PROJECT }, 'seed');
  adb = adminDbOf(adminApp);
  aauth = adminAuthOf(adminApp);
  await adb.doc('cloudConfig/global').set({ enabled: true });
  for (const name of ['alice', 'bobby', 'mallory']) people[name] = await person(name);
  // Alice plays Emerald with a KADABRA in box 1; Bobby FireRed (past the Sevii Islands) with a GRAVELER and a KADABRA.
  await people.alice.push(EMERALD, 'Pokémon Emerald', saveOf('E', [{ slot: 0, species: KADABRA, personality: 0xA11CE }]));
  await people.bobby.push(FIRERED, 'Pokémon FireRed', saveOf('FRLG', [
    { slot: 0, species: GRAVELER, personality: 0xB0B, otId: 0x2222 },
    { slot: 1, species: KADABRA, personality: 0xB0B2, otId: 0x2222 },
  ]));
});
after(async () => {
  for (const p of Object.values(people)) await deleteApp(p.app).catch(() => {});
  await admin.deleteApp(adminApp).catch(() => {});
});

const speciesAt = (o, box, slot) => o.reading.boxes[box].mons[slot]?.species ?? null;
const find = (o, personality) => o.reading.boxes.flatMap((b) => b.mons).find((m) => m && m.personality === personality) ?? null;

test('friends by code: both sides at once, a wrong code refused, nobody else in', async () => {
  const { alice, bobby, mallory } = people;
  const a = await alice.call('friendInfo');
  const b = await bobby.call('friendInfo');
  assert.match(a.code, /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
  await alice.call('setFriendName', { name: 'Alice' });
  await bobby.call('setFriendName', { name: 'Bobby' });
  await assert.rejects(alice.call('addFriend', { code: 'ZZZZZ-ZZZZZ' }), /no such code/);
  await assert.rejects(alice.call('addFriend', { code: a.code }), /yourself/);
  assert.equal((await alice.call('addFriend', { code: b.code })).name, 'Bobby');
  await assert.rejects(alice.call('addFriend', { code: b.code }), /already friends/);
  assert.equal((await getDoc(doc(bobby.db, `users/bobby/friends/alice`))).data().name, 'Alice', 'Bobby sees Alice by her name');
  await assert.rejects(mallory.call('tradeOffer', { to: 'alice', record: T.toB64(new Uint8Array(80)), mon: { species: 1, level: 5, name: 'X', types: [0, 0] }, game: { key: EMERALD, title: 'x', family: 'E' } }), /not friends/);
});

test('show to friends: a friend reads it, a stranger doesn\'t, and never the saves', async () => {
  const { alice, bobby, mallory } = people;
  await setDoc(doc(alice.db, `users/alice/shared/${EMERALD}`), {
    title: 'Pokémon Emerald', platform: 'gba', family: 'E', summary: { trainer: 'LIDOR', badges: 2 }, party: [{ species: 6 }],
    versionId: 'abcdefgh12', updatedAt: serverTimestamp(),
  });
  assert.equal((await getDoc(doc(bobby.db, `users/alice/shared/${EMERALD}`))).data().summary.badges, 2);
  await assert.rejects(getDoc(doc(mallory.db, `users/alice/shared/${EMERALD}`)), /permission/i);
  await assert.rejects(getDoc(doc(bobby.db, `users/alice/games/${EMERALD}`)), /permission/i);
});

test('a trade both ways: each save loses one and gains the other, evolved as the games would', async () => {
  const { alice, bobby } = people;
  const id = await T.sendOffer(alice.io, 'bobby', await alice.open(EMERALD), { box: 0, slot: 0 });
  assert.equal(speciesAt(await alice.open(EMERALD), 0, 0), null, 'the KADABRA left Alice\'s save at once');
  let t = await bobby.trade(id);
  assert.equal(t.state, 'offered');
  assert.equal(t.offer.mon.species, KADABRA);

  const bob = await bobby.open(FIRERED);
  assert.equal(tradeBlocker(bob.reading.boxes[0].mons[0], bob.side, T.sideOfGame(t.offer.game)), null, 'Emerald takes a GRAVELER');
  await T.accept(bobby.io, t, bob, { box: 0, slot: 0 });
  const bobAfter = await bobby.open(FIRERED);
  assert.equal(find(bobAfter, 0xB0B), null, 'the GRAVELER left Bobby\'s save');
  assert.equal(find(bobAfter, 0xA11CE)?.species, ALAKAZAM, 'the KADABRA evolved arriving in English FireRed');

  t = await alice.trade(id);
  assert.equal(t.state, 'accepted');
  await T.takeIn(alice.io, t, await alice.open(EMERALD));
  const aliceAfter = await alice.open(EMERALD);
  assert.equal(find(aliceAfter, 0xB0B)?.species, GOLEM, 'the GRAVELER evolved arriving in English Emerald');
  assert.equal(find(aliceAfter, 0xA11CE), null);
  const dex = readGen3(aliceAfter.bytes).dex.entries.find((e) => e.national === DATA.national[GOLEM]);
  assert.ok(dex.caught, 'Alice\'s Pokédex has it');
  t = await alice.trade(id);
  assert.equal(t.state, 'done');
  assert.equal(t.offer.record, undefined, 'the records are gone once both saves have their Pokémon');

  // A finished trade takes no more steps (a page that ran one again).
  await assert.rejects(alice.call('tradeStep', { id, state: 'done' }), /moved/);
  await assert.rejects(bobby.call('tradeStep', { id, state: 'offered' }), /moved/);
});

test('an offer said no to comes back, and a take-back and an answer can\'t both happen', async () => {
  const { alice, bobby } = people;
  const before = await alice.open(EMERALD);
  const golem = before.reading.boxes.flatMap((b, box) => b.mons.map((m, slot) => (m?.personality === 0xB0B ? { box, slot } : null))).find(Boolean);
  const id = await T.sendOffer(alice.io, 'bobby', before, golem);
  await bobby.call('tradeStep', { id, state: 'declined' });
  await assert.rejects(bobby.call('tradeStep', { id, state: 'accepting', record: T.toB64(new Uint8Array(80)) }), /moved/);
  await T.takeBack(alice.io, await alice.trade(id), await alice.open(EMERALD));
  assert.equal(find(await alice.open(EMERALD), 0xB0B)?.species, GOLEM, 'back in Alice\'s PC');
  assert.equal((await alice.trade(id)).state, 'closed');

  // A second offer: once Alice starts taking it back, Bobby's answer is refused, and the other way round.
  const id2 = await T.sendOffer(alice.io, 'bobby', await alice.open(EMERALD), golem);
  await alice.call('tradeStep', { id: id2, state: 'returning' });
  const o = await bobby.open(FIRERED);
  const kadabra = o.reading.boxes.flatMap((b, box) => b.mons.map((m, slot) => (m?.personality === 0xB0B2 ? { box, slot } : null))).find(Boolean);
  await assert.rejects(T.accept(bobby.io, await bobby.trade(id2), o, kadabra), /moved/);
  assert.equal(find(await bobby.open(FIRERED), 0xB0B), null, 'a refused answer wrote nothing to Bobby\'s save');
  await T.takeBack(alice.io, await alice.trade(id2), await alice.open(EMERALD));
  assert.equal(find(await alice.open(EMERALD), 0xB0B)?.species, GOLEM);
});

test('a page closed halfway: the take-back finishes without copying the Pokémon', async () => {
  const { alice } = people;
  const o = await alice.open(EMERALD);
  const golem = o.reading.boxes.flatMap((b, box) => b.mons.map((m, slot) => (m?.personality === 0xB0B ? { box, slot } : null))).find(Boolean);
  const id = await T.sendOffer(alice.io, 'bobby', o, golem);
  // The page put it back in the save, then closed before saying so.
  await alice.call('tradeStep', { id, state: 'returning' });
  const back = await alice.open(EMERALD);
  back.editor.receive(T.fromB64((await alice.trade(id)).offer.record), null);
  await alice.io.save(back);
  await T.takeBack(alice.io, await alice.trade(id), await alice.open(EMERALD));
  const all = (await alice.open(EMERALD)).reading.boxes.flatMap((b) => b.mons).filter((m) => m?.personality === 0xB0B);
  assert.equal(all.length, 1, 'one GOLEM, not two');
});

test('removing a friend ends both sides and sends open offers back; a report does the same', async () => {
  const { alice, bobby } = people;
  const o = await bobby.open(FIRERED);
  const kadabra = o.reading.boxes.flatMap((b, box) => b.mons.map((m, slot) => (m?.personality === 0xB0B2 ? { box, slot } : null))).find(Boolean);
  const id = await T.sendOffer(bobby.io, 'alice', o, kadabra);
  await alice.call('removeFriend', { uid: 'bobby' });
  assert.equal((await getDoc(doc(bobby.db, 'users/bobby/friends/alice'))).exists(), false);
  assert.equal((await bobby.trade(id)).state, 'declined', 'Bobby can take his KADABRA back');
  await assert.rejects(getDoc(doc(bobby.db, `users/alice/shared/${EMERALD}`)), /permission/i);
  await T.takeBack(bobby.io, await bobby.trade(id), await bobby.open(FIRERED));
  assert.equal(find(await bobby.open(FIRERED), 0xB0B2)?.species, KADABRA);

  await bobby.call('addFriend', { code: (await alice.call('friendInfo')).code });
  await bobby.call('reportFriend', { uid: 'alice', reason: 'trades' });
  assert.equal((await getDoc(doc(alice.db, 'users/alice/friends/bobby'))).exists(), false);
  const reports = await adb.collection('cloudReports').where('about', '==', 'alice').get();
  assert.equal(reports.size, 1);
});

test('a new friend code stops the old one', async () => {
  const { alice, mallory } = people;
  const old = (await alice.call('friendInfo')).code;
  const fresh = (await alice.call('newFriendCode')).code;
  assert.notEqual(old, fresh);
  await assert.rejects(mallory.call('addFriend', { code: old }), /no such code/);
  assert.equal((await mallory.call('addFriend', { code: fresh })).name, 'Alice');
});

test("a ROM hack's rules sheet: checked by the server, kept once, read only by accounts that sent it", async () => {
  const { gzipSync } = await import('node:zlib');
  const { createHash } = await import('node:crypto');
  const dana = people.dana = await person('dana');
  const erin = people.erin = await person('erin');
  const sheet = {
    v: 1,
    format: { sb2: 3876, sb1: 15872, storage: 33744, partyCount: 564, party: 568, money: 1168, key: 172, coins: 1172, flags: 4720, vars: 5020, boxes: 14, signature: 134291493, pockets: [['items', 1376, 30]] },
    rules: { species: [null, ['Bulbasaur', 1, 31, 0, [65], [45, 49, 49, 45, 65, 65], 1]], moves: [null, ['Pound', 35]], expTables: [[0]], items: {} },
  };
  const gz = new Uint8Array(gzipSync(Buffer.from(JSON.stringify(sheet))));
  const sha = createHash('sha256').update(gz).digest('hex');
  const gzType = { contentType: 'application/gzip' };
  const access = async (uid, h) => {
    for (let i = 0; i < 40; i++) {
      if ((await adb.doc(`users/${uid}/rules/${h}`).get()).exists) return true;
      await new Promise((r) => setTimeout(r, 500));
    }
    return false;
  };
  await uploadBytes(ref(dana.storage, `users/${dana.uid}/rules-incoming/${sha}`), gz, gzType);
  assert.ok(await access(dana.uid, sha), 'the server took the sheet');
  const back = new Uint8Array(await getBytes(ref(dana.storage, `rules/${sha}`)));
  assert.deepEqual(back, gz);
  await assert.rejects(getBytes(ref(erin.storage, `rules/${sha}`)), 'someone who never sent it reads nothing');
  await setDoc(doc(dana.db, `users/${dana.uid}/gameRules/${'1'.repeat(40)}`), { sheet: sha, updatedAt: serverTimestamp() });
  // The same sheet from another account: kept once, and now theirs to read too.
  await uploadBytes(ref(erin.storage, `users/${erin.uid}/rules-incoming/${sha}`), gz, gzType);
  assert.ok(await access(erin.uid, sha));
  assert.deepEqual(new Uint8Array(await getBytes(ref(erin.storage, `rules/${sha}`))), gz);
  assert.equal((await adb.doc(`rulesSheets/${sha}`).get()).get('refs'), 2);
  // Something that isn't a sheet is dropped: functions/art.js' rulesRefusal, test/cloud.test.js.
});
