// One-off, from the owner's own Mac (never deployed, never run by CI): makes an account CLOUD SYNC's admin and starts the
// cloud. It needs Google's application default credentials for the project, which only the owner has:
//   gcloud auth application-default login
//   cd website/functions && npm install && GOOGLE_CLOUD_QUOTA_PROJECT=pokedaisy node set-admin.mjs you@example.com [--enable]
// Run it twice the first time: the first run puts the email on the invite list (so the sign-in may make the account) and
// asks you to sign in once on pokedaisy.com/admin/cloud/; the second then
// - puts the `admin: true` claim on it (the admin* calls in cloud.js also want the owner's email, a fresh sign-in and a
//   second factor), and adds the email to the invite list so the owner can use the cloud too;
// - with --enable, turns the kill switch on (cloudConfig/global.enabled), which starts off.
// Sign out and in again on the admin page afterwards: claims reach a session at its next sign-in.
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { emailKey } from './prune.js';
import { refreshGate } from './gate.js';

const [email, flag] = process.argv.slice(2);
const key = emailKey(email);
if (!key) {
  console.error('usage: node set-admin.mjs <your email> [--enable]');
  process.exit(2);
}
initializeApp({ credential: applicationDefault(), projectId: process.env.GCLOUD_PROJECT || 'pokedaisy' });
const db = getFirestore();
// On the list first: the blocking functions refuse to make an account for an email that isn't.
await db.doc(`cloudAccess/${key}`).set({ status: 'active', note: 'owner', addedAt: FieldValue.serverTimestamp() }, { merge: true });
// Only "no such user" means no account: anything else (e.g. user credentials with no quota project: run with
// GOOGLE_CLOUD_QUOTA_PROJECT=pokedaisy) is a real error.
const user = await getAuth().getUserByEmail(key).catch((e) => {
  if (e.code === 'auth/user-not-found') return null;
  throw e;
});
if (!user) {
  console.error(`${key} has no account yet: sign in once on pokedaisy.com/admin/cloud/, then run this again.`);
  process.exit(1);
}
if (!user.emailVerified) {
  console.error(`${key} isn't verified: sign in with Google or an email link.`);
  process.exit(1);
}
await getAuth().setCustomUserClaims(user.uid, { ...(user.customClaims ?? {}), admin: true });
if (flag === '--enable') await db.doc('cloudConfig/global').set({ enabled: true, why: 'set-admin', at: FieldValue.serverTimestamp() }, { merge: true });
// The account's gate (cloudMembers/{uid}: list, switch, revoked devices, limits), the way the functions write it.
await refreshGate(db, getAuth(), user.uid, key);
await db.collection('audit').add({ kind: 'set-admin', uid: user.uid, at: FieldValue.serverTimestamp() });
console.log(`${key} is the admin${flag === '--enable' ? ', and the cloud is on' : ''}. Sign in again on the admin page.`);
