// Shared helpers for the Stripe test-mode suite. Requires STRIPE_SECRET_KEY (sk_test_...).
import Stripe from 'stripe';
import { assertTestModeKey, LOCAL_WEBHOOK_SECRET } from '../../src/config.js';
import { createWebhookHandler } from '../../src/webhook.js';
import { AccountStore } from '../../src/store.js';
import { createServer } from '../../src/server.js';

export const hasKey = Boolean(process.env.STRIPE_SECRET_KEY);
export const skipReason = hasKey ? false : 'STRIPE_SECRET_KEY not set (test-mode key required)';

export function makeStripe() {
  return new Stripe(assertTestModeKey(process.env.STRIPE_SECRET_KEY), { maxNetworkRetries: 2 });
}

export function uniqueAccountId(label) {
  return `acct_${label}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

// Stripe is eventually consistent for list endpoints and test clocks. Poll until
// the predicate returns a truthy value or the timeout passes.
export async function waitFor(fn, { timeoutMs = 60_000, intervalMs = 1_000, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`timed out waiting for ${label}`);
}

// Finds a real Stripe event for an object, as delivered by Stripe's event log.
export function findEvent(stripe, { type, objectId, since }) {
  return waitFor(
    async () => {
      const list = await stripe.events.list({ type, created: { gte: since }, limit: 100 });
      return list.data.find((e) => e.data.object?.id === objectId || e.data.object?.subscription === objectId) ?? null;
    },
    { label: `event ${type} for ${objectId}` },
  );
}

// Starts the real receiver on a random port. Each call gets a fresh store.
export async function startReceiver(stripe) {
  const store = new AccountStore();
  const handler = createWebhookHandler({ stripe, secret: LOCAL_WEBHOOK_SECRET, store });
  const server = createServer({ handler });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/webhooks/stripe`;
  return {
    store,
    url,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// Delivers a real Stripe event object to the receiver, signed with the local secret.
export async function deliver(stripe, url, event) {
  const body = JSON.stringify(event);
  const signature = stripe.webhooks.generateTestHeaderString({ payload: body, secret: LOCAL_WEBHOOK_SECRET });
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    body,
  });
  return { status: res.status, json: await res.json() };
}
