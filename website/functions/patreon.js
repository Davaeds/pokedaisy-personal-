// CLOUD SYNC's paid plan from Patreon, pure (no firebase-admin, so test/cloud.test.js runs it as it is): Patreon's
// member webhooks (members:create / update / delete, members:pledge:*) say who pledges at which tier; a tier the owner
// named in cloudConfig/patreon.plans gives that patron's email that plan on the member list (cloudAccess/{email}), and
// leaving moves a Patreon-made entry back to the free plan (its saves stay readable; nothing is deleted).
// The patron's Patreon email is the one matched: it must be the email they sign in to the cloud with (the admin page
// can add or change anyone by hand).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { emailKey } from './prune.js';
import { PLANS } from './cloud-limits.js';

/** Whether [signature] (the X-Patreon-Signature header) is the HMAC-MD5 of the raw [body] with the webhook's [secret]. */
export function signatureOk(body, signature, secret) {
  if (!secret || typeof signature !== 'string' || !/^[0-9a-f]{32}$/i.test(signature)) return false;
  const want = createHmac('md5', secret).update(body).digest();
  const got = Buffer.from(signature, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

/**
 * What a member webhook means for the member list: { email, plan } (plan: the best plan of the member's entitled tiers,
 * by [plans], { tier title or id: plan id }; null = none: not pledging, or at a tier with no plan), or null when the
 * payload has no usable email.
 */
export function memberChange(event, payload, plans) {
  const member = payload?.data;
  if (!member || member.type !== 'member') return null;
  const email = emailKey(member.attributes?.email);
  if (!email) return null;
  const active = member.attributes?.patron_status === 'active_patron' && !String(event).endsWith(':delete');
  const tierIds = (member.relationships?.currently_entitled_tiers?.data ?? []).map((t) => String(t.id));
  const included = new Map((payload.included ?? []).filter((x) => x.type === 'tier').map((t) => [String(t.id), t.attributes?.title ?? '']));
  const order = Object.keys(PLANS);
  let plan = null;
  if (active) {
    for (const id of tierIds) {
      const p = plans?.[id] ?? plans?.[included.get(id)];
      if (Object.hasOwn(PLANS, p ?? '') && (plan == null || order.indexOf(p) > order.indexOf(plan))) plan = p;
    }
  }
  return { email, plan };
}
