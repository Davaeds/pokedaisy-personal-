// CLOUD SYNC's server pieces that run without Firebase: link codes, pruning, the invite and admin checks, and the limits
// firestore.rules / storage.rules / the app (cloud/CloudLimits.kt) must agree on. The rules themselves run against the
// emulators in `npm run test:rules` (test/emulator/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import * as L from '../functions/cloud-limits.js';
import {
  ALPHABET, makeCode, normalizeCode, displayCode, makeSecret, newRequest, pollState, canAnswer, cleanDevice, bucket, sha256,
} from '../functions/link.js';
import { toPrune, emailKey, listed, adminRefusal, freshSignIn } from '../functions/prune.js';
import { incomingOf, sheetRefusal, rulesRefusal, sha256Of, ART_MAX_BYTES, RULES_MAX_BYTES } from '../functions/art.js';
import { gzipSync } from 'node:zlib';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('codes: 8 characters of the unambiguous alphabet, typed back however they are written', () => {
  assert.equal(ALPHABET.length, 32);
  for (const c of 'ILOU') assert.ok(!ALPHABET.includes(c));
  assert.equal(makeCode(Buffer.from([0, 0, 0, 0, 0])), '00000000');
  assert.equal(makeCode(Buffer.from([255, 255, 255, 255, 255])), 'ZZZZZZZZ');
  const c = makeCode();
  assert.match(c, /^[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.equal(normalizeCode(displayCode(c)), c);
  assert.equal(normalizeCode(' k7qf-2m9x '), 'K7QF2M9X');
  assert.equal(normalizeCode('o1il-0000'), '01110000');
  assert.equal(normalizeCode('K7QF-2M9'), null);
  assert.equal(normalizeCode('K7QF-2M9U'), null);
  assert.equal(normalizeCode(42), null);
});

test('a poll gets its sign-in only with the secret, only while approved and not expired, never twice', () => {
  const secret = makeSecret();
  const r = newRequest(secret, { name: 'Thor', model: 'AYN Thor' }, 1000, 'ip');
  assert.equal(pollState(r, secret, 2000), 'pending');
  assert.equal(pollState(r, 'wrong', 2000), 'gone');
  assert.equal(pollState(r, undefined, 2000), 'gone');
  assert.equal(pollState({ ...r, state: 'approved' }, secret, 2000), 'approved');
  assert.equal(pollState({ ...r, state: 'approved' }, secret, r.expireAt + 1), 'expired');
  assert.equal(pollState({ ...r, state: 'consumed' }, secret, 2000), 'gone');
  assert.equal(pollState(null, secret, 2000), 'gone');
  assert.equal(r.expireAt - r.createdAt, L.LINK_MINUTES * 60_000);
  assert.ok(!JSON.stringify(r).includes(secret), 'only the secret\'s hash is kept');
  assert.ok(canAnswer(r, 2000));
  assert.ok(!canAnswer({ ...r, state: 'approved' }, 2000));
  assert.ok(!canAnswer(r, r.expireAt + 1));
});

test('a waiting device describes itself in short plain text', () => {
  const d = cleanDevice({ name: '<b>Thor</b>\u0007' + 'x'.repeat(80), model: 'AYN', platform: 'evil', appVersion: '1.6.1' });
  assert.equal(d.name.length, 40);
  assert.ok(!/[<>\u0007]/.test(d.name));
  assert.equal(d.platform, 'android');
  assert.equal(cleanDevice(undefined).name, 'Device');
});

test('rate-limit buckets roll over with the window', () => {
  const w = L.RATE_WINDOW_MINUTES * 60_000;
  assert.equal(bucket('a', 0, L.RATE_WINDOW_MINUTES), bucket('a', w - 1, L.RATE_WINDOW_MINUTES));
  assert.notEqual(bucket('a', 0, L.RATE_WINDOW_MINUTES), bucket('a', w, L.RATE_WINDOW_MINUTES));
  assert.equal(sha256('x').length, 64);
});

test('pruning keeps the newest N, pinned ones, the head and every conflict', () => {
  const v = (id, t, kind = 'save', pinned = false) => ({ id, createdAt: t, kind, pinned });
  const all = [v('a', 1), v('b', 2, 'save', true), v('c', 3), v('d', 4, 'conflict'), v('e', 5), v('f', 6, 'restored'), v('g', 7)];
  assert.deepEqual(toPrune(all, 3, 'g').sort(), ['a', 'c']);
  assert.deepEqual(toPrune(all, 3, 'a').sort(), ['c']);
  assert.deepEqual(toPrune(all, 20, 'g'), []);
  assert.deepEqual(toPrune(all, 2, 'g').sort(), ['a', 'c', 'e'], 'any count the account allows');
  for (const bad of [0, 51, 2.5, '3', undefined]) {
    assert.deepEqual(toPrune(all, bad, 'g').sort(), toPrune(all, L.KEEP_DEFAULT, 'g').sort(), `${bad}: the default`);
  }
});

test('only a verified, active email is let in', () => {
  assert.equal(emailKey(' Me@Example.COM '), 'me@example.com');
  assert.equal(emailKey('nope'), null);
  assert.equal(emailKey('a/b@c.de'), null);
  const t = { email: 'me@example.com', email_verified: true };
  assert.ok(listed(t, { status: 'active' }));
  assert.ok(!listed(t, { status: 'removed' }));
  assert.ok(!listed(t, null));
  assert.ok(!listed({ ...t, email_verified: false }, { status: 'active' }));
});

test('the admin calls want the claim, the owner\'s email, a fresh sign-in and a second factor', () => {
  const now = 1_000_000;
  const ok = { admin: true, email: 'Owner@x.com', email_verified: true, auth_time: now - 60, firebase: { sign_in_second_factor: 'totp' } };
  assert.equal(adminRefusal(ok, 'owner@x.com', now), null);
  assert.equal(adminRefusal({ ...ok, admin: undefined }, 'owner@x.com', now), 'not an admin');
  assert.equal(adminRefusal({ ...ok, email: 'other@x.com' }, 'owner@x.com', now), 'not the owner');
  assert.equal(adminRefusal(ok, '', now), 'not the owner');
  assert.equal(adminRefusal({ ...ok, auth_time: now - L.ADMIN_FRESH_SECONDS - 1 }, 'owner@x.com', now), 'sign in again');
  assert.equal(adminRefusal({ ...ok, firebase: {} }, 'owner@x.com', now), 'second factor needed');
  assert.equal(adminRefusal(null, 'owner@x.com', now), 'not signed in');
  assert.ok(freshSignIn(now - 10, now, 60));
  assert.ok(!freshSignIn(0, now, 60));
});

test('the rules and the app use the same limits', () => {
  const fs = read('../firestore.rules');
  const st = read('../storage.rules');
  assert.ok(fs.includes(`platform == 'nds' ? ${L.MAX_SAVE_NDS} : ${L.MAX_SAVE_OTHER}`));
  assert.ok(fs.includes(`keepVersions <= ${L.MAX_KEEP}`));
  assert.ok(fs.includes(`member(uid).get('gameCount', 0) < limit(uid, 'maxSaves', ${L.DEFAULT_LIMITS.maxSaves})`));
  assert.ok(fs.includes(`duration.value(${L.CONFLICT_DAYS - 1}, 'd')`) && fs.includes(`duration.value(${L.CONFLICT_DAYS + 1}, 'd')`));
  assert.ok(fs.includes(`in ['${L.SAVE_PLATFORMS.join("', '")}']`));
  assert.ok(st.includes(`request.resource.size <= ${L.MAX_SAVE_NDS}`));
  // No cloud ROMs (saves only, 2026-11-24): no ROM path in either file, nothing in the limits.
  assert.ok(!/roms/.test(fs) && !/roms/.test(st), 'no ROM paths in the rules');
  assert.ok(!('maxRoms' in L.DEFAULT_LIMITS) && !('maxRoms' in L.LIMIT_RANGES));
  // Every cloud path is behind the same gate, and the catch-alls still deny the rest.
  for (const rules of [fs, st]) assert.ok(rules.includes('request.auth.token.did is string'));
  assert.ok(fs.includes('cloudConfig/global).data.enabled == true'));
  assert.ok(fs.includes('cloudMembers/$(uid)).data.active == true'));
  assert.ok(fs.includes('data.revoked == false'));
  // Storage may read two Firestore documents a request: the account's gate, and for a sprite sheet its access record.
  assert.ok(st.includes('g.on == true') && st.includes('!(request.auth.token.did in g.revoked)') && st.includes('room(g)'));
  assert.equal(st.match(/firestore\.get\(/g).length, 1, 'one gate read (the sheet\'s record is a firestore.exists)');
  for (const m of st.matchAll(/allow (?:read|create): if ([^;]+);/g)) {
    assert.ok((m[1].match(/gate\(uid\)/g) ?? []).length <= 1, `one gate read in: ${m[1]}`);
  }
  assert.match(fs, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.match(st, /match \/\{path=\*\*\} \{\s*allow read, write: if false;/);
  assert.ok(!/match \/(cloudAccess|cloudMembers|cloudConfig|audit|linkRequests|rateLimits|artSheets|rulesSheets)\//.test(fs), 'server-only collections stay denied');
  // Sprite sheets (functions/art.js): the upload's size, and the shared copy behind the account's own access record.
  assert.ok(st.includes(`request.resource.size <= ${ART_MAX_BYTES}`));
  assert.ok(st.includes('documents/users/$(request.auth.uid)/art/$(h)'));
  // Rules sheets the same way.
  assert.ok(st.includes(`request.resource.size <= ${RULES_MAX_BYTES}`));
  assert.ok(st.includes('documents/users/$(request.auth.uid)/rules/$(h)'));

  const kt = new URL('../../app/src/main/kotlin/com/pokedaisy/app/cloud/CloudLimits.kt', import.meta.url);
  if (existsSync(kt)) {
    const k = readFileSync(kt, 'utf8');
    const val = (name) => Number(k.match(new RegExp(`const val ${name}\\b[^=]*= ([0-9_]+)`))?.[1].replace(/_/g, ''));
    assert.equal(val('MAX_SAVE_NDS'), L.MAX_SAVE_NDS);
    assert.equal(val('MAX_SAVE_OTHER'), L.MAX_SAVE_OTHER);
    assert.equal(val('KEEP_DEFAULT'), L.KEEP_DEFAULT);
    assert.equal(val('MAX_KEEP'), L.MAX_KEEP);
    assert.equal(val('MAX_ART'), ART_MAX_BYTES);
    assert.equal(val('MAX_RULES'), RULES_MAX_BYTES);
    // The app's defaults until the server answers: the default plan's.
    assert.equal(val('DEFAULT_MAX_BYTES'), L.DEFAULT_LIMITS.maxBytes);
    assert.equal(val('DEFAULT_MAX_SAVES'), L.DEFAULT_LIMITS.maxSaves);
    assert.ok(!/ROM/.test(k.replace(/\/\*\*[\s\S]*?\*\//g, '')), 'no ROM limits in the app');
    assert.equal(val('DEFAULT_MAX_DEVICES'), L.DEFAULT_LIMITS.maxDevices);
    assert.ok(k.includes(`listOf(${L.KEEP_CHOICES.join(', ')})`));
  }
});

test("an account's limits: its plan's, or the admin's override within its range", async () => {
  const { cleanOverrides, effectiveLimits, planOf } = await import('../functions/gate.js');
  assert.deepEqual(effectiveLimits(null, null), L.DEFAULT_LIMITS);
  assert.deepEqual(effectiveLimits('free', null), L.PLANS.free);
  assert.equal(planOf('nope'), L.DEFAULT_PLAN);
  // A retired plan's accounts are on its successor.
  for (const [gone, now] of Object.entries(L.RETIRED_PLANS)) {
    assert.ok(!(gone in L.PLANS) && now in L.PLANS);
    assert.equal(planOf(gone), now);
  }
  assert.deepEqual(cleanOverrides({ maxDevices: '7', maxBytes: '', maxSaves: null, other: 3 }), { maxDevices: 7 });
  assert.equal(effectiveLimits('basic', { maxDevices: 7 }).maxDevices, 7);
  assert.equal(effectiveLimits('basic', { maxDevices: 7 }).maxBytes, L.PLANS.basic.maxBytes);
  assert.equal(effectiveLimits('basic', { maxRoms: 7 }).maxRoms, undefined, 'an old override of a limit that is gone does nothing');
  assert.deepEqual(Object.keys(L.LIMIT_RANGES).sort(), Object.keys(L.DEFAULT_LIMITS).sort());
  for (const [id, plan] of Object.entries(L.PLANS)) {
    assert.deepEqual(Object.keys(plan).sort(), Object.keys(L.LIMIT_RANGES).sort(), id);
    assert.ok(L.PLAN_NAMES[id] && L.PLAN_PRICES[id] >= 0, id);
  }
  for (const [key, [min, max]] of Object.entries(L.LIMIT_RANGES)) {
    for (const plan of Object.values(L.PLANS)) assert.ok(plan[key] >= min && plan[key] <= max, `${key} in its range`);
    assert.throws(() => cleanOverrides({ [key]: max + 1 }), RangeError);
    assert.throws(() => cleanOverrides({ [key]: min - 1 }), RangeError);
    assert.throws(() => cleanOverrides({ [key]: min + 0.5 }), RangeError);
  }
});

test('the Free tier runs out from the later of the first sign-in and the day it was picked; a paid one never', async () => {
  const { planEnd } = await import('../functions/gate.js');
  const DAY = 86_400_000;
  assert.ok(L.PLANS.free.days > 0, 'Free has an end');
  assert.equal(L.PLANS.basic.days, 0, 'Basic has none');
  assert.equal(planEnd(0, 1000, 2000), null);
  assert.equal(planEnd(30, 5 * DAY, 2 * DAY), 35 * DAY, 'from the first sign-in, after the pick');
  assert.equal(planEnd(30, 2 * DAY, 9 * DAY), 39 * DAY, 'from the pick, after the first sign-in');
  // The rules check the end wherever something new goes up.
  const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
  assert.equal((rules.match(/inTime\(uid\)/g) ?? []).length, 4, 'games create / update, versions, and its definition');
  assert.match(readFileSync(new URL('../storage.rules', import.meta.url), 'utf8'), /request\.time < g\.until/);
});

test('past the plan\'s total saves, the oldest older versions go: never a current save or a pinned one', async () => {
  const { toEvict } = await import('../functions/gate.js');
  const v = (path, createdAt, o = {}) => ({ path, createdAt, kind: 'save', pinned: false, head: false, ...o });
  const all = [v('a1', 1, { head: true }), v('a2', 2), v('b1', 3, { pinned: true }), v('b2', 4, { kind: 'conflict' }), v('b3', 5), v('c1', 6, { head: true })];
  assert.deepEqual(toEvict(all, 6, 6), []);
  assert.deepEqual(toEvict(all, 7, 6), ['a2']);
  assert.deepEqual(toEvict(all, 8, 6), ['a2', 'b3'], 'ordinary older versions before a lost conflict');
  assert.deepEqual(toEvict(all, 9, 6), ['a2', 'b3', 'b2']);
  assert.deepEqual(toEvict(all, 20, 6), ['a2', 'b3', 'b2'], 'heads and pinned stay, even over the limit');
});

test('a sprite sheet is kept only if its name is its SHA-256 and it is a sheet-shaped PNG', () => {
  /** A PNG header (no image data: only the header is checked) of [w] x [h], 8-bit [colour type]. */
  const png = (w, h, type = 6) => {
    const b = new Uint8Array(64);
    b.set([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(b.buffer).setUint32(16, w);
    new DataView(b.buffer).setUint32(20, h);
    b[24] = 8; b[25] = type;
    return b;
  };
  const ok = png(1024, 416);
  assert.equal(sheetRefusal(ok, sha256Of(ok)), null);
  const hack = png(1024, 2048);   // a ROM hack's every species: 64 rows
  assert.equal(sheetRefusal(hack, sha256Of(hack)), null);
  assert.equal(sheetRefusal(ok, 'a'.repeat(64)), 'name is not its sha256');
  for (const bad of [png(1024, 400), png(1000, 416), png(1024, 2080), png(1024, 416, 2)]) {
    assert.ok(sheetRefusal(bad, sha256Of(bad)), 'not a sheet');
  }
  const text = new TextEncoder().encode('hello');
  assert.equal(sheetRefusal(text, sha256Of(text)), 'not a png');
  const big = new Uint8Array(ART_MAX_BYTES + 1);
  assert.equal(sheetRefusal(big, sha256Of(big)), 'too big');
  assert.deepEqual(incomingOf(`users/abc/art-incoming/${'f'.repeat(64)}`), { uid: 'abc', kind: 'art', sha256: 'f'.repeat(64) });
  assert.deepEqual(incomingOf(`users/abc/rules-incoming/${'f'.repeat(64)}`), { uid: 'abc', kind: 'rules', sha256: 'f'.repeat(64) });
  assert.equal(incomingOf(`users/abc/other-incoming/${'f'.repeat(64)}`), null);
  assert.equal(incomingOf(`users/abc/saves/${'f'.repeat(40)}/v1`), null);
  assert.equal(incomingOf(`art/${'f'.repeat(64)}`), null);
});

test("a ROM hack's rules sheet: gzipped JSON in the sheet's shape, named by its SHA-256", () => {
  const sheet = {
    v: 1,
    format: { sb2: 3876, sb1: 15872, storage: 33744, partyCount: 564, party: 568, money: 1168, key: 172, coins: 1172, flags: 4720, vars: 5020, boxes: 14, signature: 134291493, pockets: [['items', 1376, 30]] },
    rules: { species: [null, ['Bulbasaur', 1, 31, 0, [65], [45, 49, 49, 45, 65, 65], 1]], moves: [null, ['Pound', 35]], expTables: [[0]], items: { 4: ['Poke Ball', 'balls', 0, 0] } },
  };
  const gz = gzipSync(Buffer.from(JSON.stringify(sheet)));
  assert.equal(rulesRefusal(gz, sha256Of(gz)), null);
  assert.equal(rulesRefusal(gz, 'f'.repeat(64)), 'name is not its sha256');
  const plain = Buffer.from(JSON.stringify(sheet));
  assert.equal(rulesRefusal(plain, sha256Of(plain)), 'not gzipped json');
  const noPockets = gzipSync(Buffer.from(JSON.stringify({ ...sheet, format: { ...sheet.format, pockets: null } })));
  assert.equal(rulesRefusal(noPockets, sha256Of(noPockets)), 'format.pockets');
  const big = Buffer.alloc(RULES_MAX_BYTES + 1);
  assert.equal(rulesRefusal(big, sha256Of(big)), 'too big');
});

// ---- FRIENDS (functions/friends.js) ----

import {
  makeFriendCode, normalizeFriendCode, displayFriendCode, cleanFriendName, canStep, cleanRecord, cleanMon, cleanGame, generationOf,
} from '../functions/friends.js';

test('friend codes: 10 characters, typed back however they are written', () => {
  assert.equal(makeFriendCode(Buffer.alloc(7)), '0000000000');
  const c = makeFriendCode();
  assert.match(c, /^[0-9A-HJKMNP-TV-Z]{10}$/);
  assert.equal(normalizeFriendCode(displayFriendCode(c).toLowerCase()), c);
  assert.equal(normalizeFriendCode('ABCDE-1234'), null);
});

test('the name friends see: plain letters, at most 20', () => {
  assert.equal(cleanFriendName('  Ash   Ketch '), 'Ash Ketch');
  assert.equal(cleanFriendName('Lídia_2'), 'Lídia_2');
  for (const bad of ['', '   ', 'x'.repeat(21), '<script>', 'a@b.com', 'http://x', null]) assert.equal(cleanFriendName(bad), null, String(bad));
});

test('a trade moves only along its steps, each by its own side', () => {
  assert.ok(canStep('from', 'escrow', 'offered'));
  assert.ok(canStep('to', 'offered', 'accepting'));
  assert.ok(canStep('to', 'accepting', 'accepted'));
  assert.ok(canStep('from', 'accepted', 'done'));
  assert.ok(canStep('from', 'offered', 'returning'));
  assert.ok(!canStep('from', 'accepting', 'returning'), 'no take-back while the friend writes its save');
  assert.ok(!canStep('to', 'returning', 'accepting'), 'no answer while the sender takes it back');
  assert.ok(!canStep('to', 'offered', 'accepted'), 'accepting first');
  assert.ok(!canStep('to', 'accepted', 'done'));
  assert.ok(!canStep('from', 'done', 'returning'));
});

test('an offer carries an 80-byte record and a Pokémon\'s plain facts only', () => {
  const rec = Buffer.alloc(80, 7).toString('base64');
  assert.equal(cleanRecord(rec), rec);
  assert.equal(cleanRecord(Buffer.alloc(100).toString('base64')), null);
  const mon = { species: 64, dex: 64, level: 20, name: 'KADABRA', nickname: null, shiny: false, isEgg: false, types: [14, 14], extra: 'x' };
  assert.deepEqual(cleanMon(mon), { species: 64, dex: 64, level: 20, name: 'KADABRA', nickname: null, shiny: false, isEgg: false, types: [14, 14] });
  assert.equal(cleanMon({ ...mon, level: 101 }), null);
  assert.equal(cleanMon({ ...mon, name: 'x'.repeat(21) }), null);
  const key = 'a'.repeat(40);
  assert.deepEqual(cleanGame({ key, title: 'Pokémon Emerald', family: 'E', national: true, extra: 1 }),
    { key, title: 'Pokémon Emerald', family: 'E', national: true, linkRs: true, english: false, maxItem: 0 });
  assert.equal(cleanGame({ key, title: 'Pokémon HeartGold', family: 'HGSS', maxItem: 536 }).maxItem, 536, 'a DS game, its highest item');
  assert.equal(cleanGame({ key, title: 'x', family: 'GSC' }), null);
  assert.equal(cleanGame({ key, title: 'x', family: 'HGSS:../x' }), null);
  assert.equal(cleanGame({ key, title: 'x', family: 'PT:renegade' }).family, 'PT:renegade', "a hack's own family");
  assert.equal(cleanRecord(Buffer.alloc(136, 1).toString('base64')).length > 0, true, "a DS game's 136-byte record");
  assert.deepEqual(['E', 'HGSS', 'B2W2'].map(generationOf), [3, 4, 5]);
  assert.equal(cleanGame({ key: '../x', title: 'x', family: 'E' }), null);
});

// ---- Patreon (functions/patreon.js) ----

import { createHmac } from 'node:crypto';
import { signatureOk, memberChange } from '../functions/patreon.js';

test('Patreon: only a correctly signed webhook counts', () => {
  const body = Buffer.from('{"data":{}}');
  const sig = createHmac('md5', 'shh').update(body).digest('hex');
  assert.ok(signatureOk(body, sig, 'shh'));
  assert.ok(!signatureOk(body, sig, 'other'));
  assert.ok(!signatureOk(Buffer.from('{"data":1}'), sig, 'shh'));
  assert.ok(!signatureOk(body, sig, ''));
  assert.ok(!signatureOk(body, 'zz', 'shh'));
});

test('Patreon: a patron\'s best mapped tier is their plan; leaving or an unmapped tier is none', () => {
  const payload = (status, tiers) => ({
    data: { type: 'member', attributes: { email: ' Fan@Example.com ', patron_status: status }, relationships: { currently_entitled_tiers: { data: tiers.map((id) => ({ id, type: 'tier' })) } } },
    included: [{ type: 'tier', id: '11', attributes: { title: 'Cloud saves' } }, { type: 'tier', id: '12', attributes: { title: 'Thanks' } }],
  });
  const plans = { 'Cloud saves': 'basic' };
  assert.deepEqual(memberChange('members:pledge:create', payload('active_patron', ['12', '11']), plans), { email: 'fan@example.com', plan: 'basic' });
  assert.deepEqual(memberChange('members:update', payload('active_patron', ['12']), plans), { email: 'fan@example.com', plan: null });
  assert.deepEqual(memberChange('members:update', payload('declined_patron', ['11']), plans), { email: 'fan@example.com', plan: null });
  assert.deepEqual(memberChange('members:pledge:delete', payload('active_patron', ['11']), plans), { email: 'fan@example.com', plan: null });
  assert.equal(memberChange('members:update', payload('active_patron', ['11']), { 'Cloud saves': 'gold' }).plan, null, 'only plans that exist');
  assert.equal(memberChange('members:update', { data: { type: 'member', attributes: {} } }, plans), null, 'no email, nothing');
});
