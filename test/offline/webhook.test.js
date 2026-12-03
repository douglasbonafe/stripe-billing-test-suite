// Offline webhook tests: no Stripe account, no network. Events are hand-built
// and signed locally, so they cover signature checks, stale timestamps, and
// idempotent replay of the receiver itself.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Stripe from 'stripe';
import { createWebhookHandler, TOLERANCE_SECONDS } from '../../src/webhook.js';
import { AccountStore } from '../../src/store.js';
import { createServer } from '../../src/server.js';
import { LOCAL_WEBHOOK_SECRET } from '../../src/config.js';

// Placeholder key: constructEvent is pure crypto and never calls the API.
const stripe = new Stripe('sk_test_offline_placeholder');

let store;
let server;
let baseUrl;

function event(id, type, object) {
  return { id, object: 'event', type, created: Math.floor(Date.now() / 1000), data: { object } };
}

function signed(payload, { timestamp } = {}) {
  const body = JSON.stringify(payload);
  const header = stripe.webhooks.generateTestHeaderString({
    payload: body,
    secret: LOCAL_WEBHOOK_SECRET,
    ...(timestamp ? { timestamp } : {}),
  });
  return { body, header };
}

async function deliver(body, header) {
  const res = await fetch(`${baseUrl}/webhooks/stripe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'stripe-signature': header },
    body,
  });
  return { status: res.status, json: await res.json() };
}

before(async () => {
  store = new AccountStore();
  const handler = createWebhookHandler({ stripe, secret: LOCAL_WEBHOOK_SECRET, store });
  server = createServer({ handler });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

test('a correctly signed invoice.paid is applied once', async () => {
  const payload = event('evt_offline_paid_1', 'invoice.paid', { id: 'in_1', subscription: null });
  const { body, header } = signed(payload);
  const before = store.invoicePaidCount;

  const res = await deliver(body, header);

  assert.equal(res.status, 200);
  assert.equal(res.json.duplicate, false);
  assert.equal(store.invoicePaidCount, before + 1);
});

test('replaying the same event id is acknowledged but not applied again', async () => {
  const payload = event('evt_offline_paid_2', 'invoice.paid', { id: 'in_2', subscription: null });
  const { body, header } = signed(payload);
  const before = store.invoicePaidCount;

  const first = await deliver(body, header);
  const replay = await deliver(body, header);
  const replayAgain = await deliver(body, header);

  assert.equal(first.json.duplicate, false);
  assert.equal(replay.status, 200);
  assert.equal(replay.json.duplicate, true);
  assert.equal(replayAgain.json.duplicate, true);
  assert.equal(store.invoicePaidCount, before + 1, 'side effect must run exactly once');
});

test('a tampered body is rejected with 400 and has no effect', async () => {
  const payload = event('evt_offline_tamper', 'invoice.paid', { id: 'in_3', subscription: null });
  const { header } = signed(payload);
  const tampered = JSON.stringify({ ...payload, id: 'evt_offline_tamper_changed' });
  const before = store.invoicePaidCount;

  const res = await deliver(tampered, header);

  assert.equal(res.status, 400);
  assert.equal(res.json.error, 'invalid_signature');
  assert.equal(store.invoicePaidCount, before);
  assert.equal(store.processedEvents.has('evt_offline_tamper_changed'), false);
});

test('a signature older than the tolerance window is rejected (stale replay)', async () => {
  const payload = event('evt_offline_stale', 'invoice.paid', { id: 'in_4', subscription: null });
  const oldTimestamp = Math.floor(Date.now() / 1000) - TOLERANCE_SECONDS - 60;
  const { body, header } = signed(payload, { timestamp: oldTimestamp });
  const before = store.invoicePaidCount;

  const res = await deliver(body, header);

  assert.equal(res.status, 400);
  assert.equal(store.invoicePaidCount, before);
});

test('a missing signature header is rejected', async () => {
  const body = JSON.stringify(event('evt_offline_nosig', 'invoice.paid', { id: 'in_5' }));
  const res = await fetch(`${baseUrl}/webhooks/stripe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  assert.equal(res.status, 400);
});

test('invoice.payment_failed moves the matching account to past_due', async () => {
  store.upsert('acct_offline_dunning', { subscriptionId: 'sub_offline_dunning', status: 'active' });
  const payload = event('evt_offline_failed', 'invoice.payment_failed', {
    id: 'in_6',
    subscription: 'sub_offline_dunning',
  });
  const { body, header } = signed(payload);

  const res = await deliver(body, header);

  assert.equal(res.status, 200);
  assert.equal(store.get('acct_offline_dunning').status, 'past_due');
});

test('unknown event types are acknowledged and ignored', async () => {
  const payload = event('evt_offline_unknown', 'charge.refund.updated', { id: 'ch_1' });
  const { body, header } = signed(payload);
  const res = await deliver(body, header);
  assert.equal(res.status, 200);
  assert.equal(res.json.duplicate, false);
});
