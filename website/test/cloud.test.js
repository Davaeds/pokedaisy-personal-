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
  assert.deepEqual(toPrune(all, 7, 'g').sort(), toPrune(all, L.KEEP_DEFAULT, 'g').sort(), 'an unknown count is the default');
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
  assert.ok(fs.includes(`size <= ${L.MAX_ROM}`));
  assert.ok(fs.includes(`gzSize <= ${L.MAX_ROM_GZ}`));
  assert.ok(fs.includes(`slot.matches('^[0-${L.ROM_SLOTS - 1}]$')`));
  assert.ok(fs.includes(`keepVersions in [${L.KEEP_CHOICES.join(', ')}]`));
  assert.ok(fs.includes(`duration.value(${L.CONFLICT_DAYS - 1}, 'd')`) && fs.includes(`duration.value(${L.CONFLICT_DAYS + 1}, 'd')`));
  assert.ok(fs.includes(`platform in ['${L.ROM_PLATFORMS.join("', '")}']`));
  assert.ok(fs.includes(`in ['${L.SAVE_PLATFORMS.join("', '")}']`));
  assert.ok(st.includes(`request.resource.size <= ${L.MAX_SAVE_NDS}`));
  assert.ok(st.includes(`request.resource.size <= ${L.MAX_ROM_GZ}`));
  assert.ok(st.includes(`slot.matches('^[0-${L.ROM_SLOTS - 1}]$')`));
  // Every cloud path is behind the same gate, and the catch-alls still deny the rest.
  for (const rules of [fs, st]) {
    assert.ok(rules.includes('request.auth.token.did is string'));
    assert.ok(rules.includes('cloudConfig/global).data.enabled == true'));
    assert.ok(rules.includes('cloudTesters/$(uid)).data.active == true'));
    assert.ok(rules.includes('data.revoked == false'));
  }
  assert.match(fs, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.match(st, /match \/\{path=\*\*\} \{\s*allow read, write: if false;/);
  assert.ok(!/match \/(cloudAccess|cloudTesters|cloudConfig|audit|linkRequests|rateLimits)\//.test(fs), 'server-only collections stay denied');

  const kt = new URL('../../app/src/main/kotlin/com/pokedaisy/app/cloud/CloudLimits.kt', import.meta.url);
  if (existsSync(kt)) {
    const k = readFileSync(kt, 'utf8');
    const val = (name) => Number(k.match(new RegExp(`const val ${name}\\b[^=]*= ([0-9_]+)`))?.[1].replace(/_/g, ''));
    assert.equal(val('MAX_SAVE_NDS'), L.MAX_SAVE_NDS);
    assert.equal(val('MAX_SAVE_OTHER'), L.MAX_SAVE_OTHER);
    assert.equal(val('MAX_ROM'), L.MAX_ROM);
    assert.equal(val('ROM_SLOTS'), L.ROM_SLOTS);
    assert.equal(val('KEEP_DEFAULT'), L.KEEP_DEFAULT);
    assert.ok(k.includes(`listOf(${L.KEEP_CHOICES.join(', ')})`));
  }
});
