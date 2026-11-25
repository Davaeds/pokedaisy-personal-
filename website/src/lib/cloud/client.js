// CLOUD SYNC on the website (/link/, /cloud/, /admin/cloud/): the Firebase JS SDK in the browser only. The pages hold
// no data and no secrets: the web config below is public by design (the API key is restricted to this site), and every
// read and write goes through firestore.rules / storage.rules or a callable function in functions/cloud.js, which let in
// only invited accounts. Built with PUBLIC_FIREBASE_* / PUBLIC_RECAPTCHA_SITE_KEY (the website workflow's variables);
// without them the pages say cloud sync isn't set up here.
import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, sendSignInLinkToEmail, isSignInWithEmailLink, signInWithEmailLink,
  signInWithCustomToken, onAuthStateChanged, signOut as fbSignOut, reauthenticateWithPopup, getMultiFactorResolver,
  TotpMultiFactorGenerator, multiFactor, TotpSecret, setPersistence, browserLocalPersistence, browserSessionPersistence,
} from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { getFirestore } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';

const config = {
  apiKey: import.meta.env.PUBLIC_FIREBASE_API_KEY,
  // Google's sign-in hands its answer to the page through the auth domain, which must be the page's own site (Chrome won't
  // pass it across sites: the popup finished and the page never heard). The live site is pokedaisy.com itself; the dev
  // server passes /__/auth on to Firebase (astro.config.mjs), so there it's the dev server's own host.
  authDomain: import.meta.env.DEV && typeof location !== 'undefined' ? location.host : (import.meta.env.PUBLIC_FIREBASE_AUTH_DOMAIN || 'pokedaisy.com'),
  projectId: import.meta.env.PUBLIC_FIREBASE_PROJECT_ID || 'pokedaisy',
  storageBucket: import.meta.env.PUBLIC_FIREBASE_STORAGE_BUCKET,
  appId: import.meta.env.PUBLIC_FIREBASE_APP_ID,
};
const recaptcha = import.meta.env.PUBLIC_RECAPTCHA_SITE_KEY;

/** Whether this build of the site has the project's web config. */
export const configured = !!(config.apiKey && config.storageBucket && config.appId);

let app;
let services;

/** The Firebase services, made once. */
export function cloud() {
  if (!configured) return null;
  if (services) return services;
  app = initializeApp(config);
  if (recaptcha) initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(recaptcha), isTokenAutoRefreshEnabled: true });
  const auth = getAuth(app);
  services = {
    auth,
    db: getFirestore(app),
    storage: (() => {
      const st = getStorage(app);
      // The SDK retries a failed download or upload for 2 minutes by default: the page would just sit there.
      st.maxOperationRetryTime = 15_000;
      st.maxUploadRetryTime = 30_000;
      return st;
    })(),
    functions: getFunctions(app, 'us-central1'),
  };
  return services;
}

/** A callable function's result (functions/cloud.js), or a thrown error whose `.code` says why (functions/permission-denied...). */
export async function call(name, data = {}) {
  const r = await httpsCallable(cloud().functions, name)(data);
  return r.data;
}

/** The words a page shows for a failed call. */
export function whyText(e) {
  const code = e?.code ?? '';
  const message = e?.message ?? '';
  // On a dev server every failure is logged and named on the page: a quiet one (a popup that closed) hid why sign-in failed.
  if (import.meta.env.DEV && e) {
    console.error('[cloud]', code, message, e);
    const words = whyWords(code, message);
    return `${words || 'Stopped.'} (${code || message})`;
  }
  return whyWords(code, message);
}

function whyWords(code, message) {
  if (message.includes('invite only') || code === 'auth/admin-restricted-operation' || message.includes('BLOCKING_FUNCTION')) {
    return "Cloud sync is invite only while it's tested, and this account isn't on the list.";
  }
  if (message.includes('cloud paused')) return 'Cloud sync is paused for now. Your saves on your devices are fine.';
  if (message.includes('sign in again') || code === 'auth/requires-recent-login') return 'Sign in again first (it has been a while).';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return '';
  if (code.includes('network') || code === 'functions/unavailable') return "Can't reach the cloud right now. Try again in a moment.";
  if (code === 'functions/not-found') return 'No device is waiting with that code (it may have run out: get a new one).';
  if (code === 'functions/resource-exhausted') return 'Too many tries. Wait a few minutes.';
  return 'That didn\'t work. Try again in a moment.';
}

// ---- signing in ----

const EMAIL_KEY = 'pd-cloud-email';

/** Google's own window. A second factor (the admin's) comes back as { needsCode, resolver }. */
export async function signInWithGoogle() {
  try {
    await signInWithPopup(cloud().auth, new GoogleAuthProvider());
    return {};
  } catch (e) {
    if (e?.code === 'auth/multi-factor-auth-required') return { needsCode: true, resolver: getMultiFactorResolver(cloud().auth, e) };
    throw e;
  }
}

/** A sign-in that stopped for the account's authenticator code: its resolver (for [finishSecondFactor]), else null. */
export function secondFactorOf(e) {
  return e?.code === 'auth/multi-factor-auth-required' ? getMultiFactorResolver(cloud().auth, e) : null;
}

/** The 6-digit code from an authenticator app, for an account with a second factor. */
export async function finishSecondFactor(resolver, code) {
  const hint = resolver.hints.find((h) => h.factorId === TotpMultiFactorGenerator.FACTOR_ID);
  if (!hint) throw new Error('no authenticator on this account');
  await resolver.resolveSignIn(TotpMultiFactorGenerator.assertionForSignIn(hint.uid, code));
}

/** An email link to sign in with, back to this very page. */
export async function sendEmailLink(email) {
  await sendSignInLinkToEmail(cloud().auth, email, { url: location.href.split('#')[0] + location.hash, handleCodeInApp: true });
  try { localStorage.setItem(EMAIL_KEY, email); } catch { /* private window */ }
}

/** Back from the email: signs in (asking for the address when this browser didn't send the link). */
export async function completeEmailLink(askEmail) {
  const auth = cloud().auth;
  if (!isSignInWithEmailLink(auth, location.href)) return false;
  let email = null;
  try { email = localStorage.getItem(EMAIL_KEY); } catch { /* private window */ }
  email ||= await askEmail();
  if (!email) return false;
  await signInWithEmailLink(auth, email, location.href);
  try { localStorage.removeItem(EMAIL_KEY); } catch { /* private window */ }
  history.replaceState(null, '', location.pathname + location.hash);
  return true;
}

export function onUser(cb) {
  return onAuthStateChanged(cloud().auth, cb);
}

export async function signOut() {
  await fbSignOut(cloud().auth);
}

/** Signs in again (Google), for the actions that want a fresh sign-in (DELETE MY CLOUD DATA). */
export async function reauthenticate() {
  await reauthenticateWithPopup(cloud().auth.currentUser, new GoogleAuthProvider());
}

/**
 * The /cloud/ pages read and write the account's data like a device does: the rules want a sign-in carrying a device id
 * (`did`), which only registerDevice mints. Done once per browser (the session stays in the browser's storage).
 */
export async function ensureWebDevice() {
  const auth = cloud().auth;
  const user = auth.currentUser;
  if (!user) throw new Error('signed out');
  const token = await user.getIdTokenResult();
  if (typeof token.claims.did === 'string') return { uid: user.uid, did: token.claims.did };
  const name = browserName();
  const r = await call('registerDevice', { device: { name, model: navigator.platform || 'Browser', platform: 'web', appVersion: 'web' } });
  const s = await signInWithCustomToken(auth, r.customToken);
  return { uid: s.user.uid, did: r.did };
}

function browserName() {
  const ua = navigator.userAgent;
  const b = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return `Web: ${b}${os ? ` on ${os}` : ''}`.slice(0, 40);
}

// ---- the admin's second factor ----

/** Enrols an authenticator app as this account's second factor: the secret to add, then the code it shows. */
export async function startTotpEnrolment() {
  const session = await multiFactor(cloud().auth.currentUser).getSession();
  const secret = await TotpMultiFactorGenerator.generateSecret(session);
  return { secret, key: secret.secretKey, url: secret.generateQrCodeUrl(cloud().auth.currentUser.email, 'PokeDaisy admin') };
}

/** @param {TotpSecret} secret */
export async function finishTotpEnrolment(secret, code) {
  await multiFactor(cloud().auth.currentUser).enroll(TotpMultiFactorGenerator.assertionForEnrollment(secret, code), 'Authenticator');
}

/**
 * After a sign-in with the authenticator: [remember] keeps it in this browser (until the admin calls' 30 days run out);
 * otherwise it ends when the browser closes.
 */
export async function rememberBrowser(remember) {
  await setPersistence(cloud().auth, remember ? browserLocalPersistence : browserSessionPersistence);
}

export function hasSecondFactor() {
  return multiFactor(cloud().auth.currentUser).enrolledFactors.length > 0;
}
