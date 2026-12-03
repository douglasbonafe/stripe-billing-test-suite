// Trial lifecycle in Stripe test mode, using a test clock so the 14-day trial
// can be advanced in seconds instead of waited out.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createBilling } from '../../src/billing.js';
import { TRIAL_DAYS } from '../../src/config.js';
import { hasKey, makeStripe, skipReason, uniqueAccountId, waitFor, findEvent, startReceiver, deliver } from './helpers.js';

const stripe = hasKey ? makeStripe() : null;
const DAY = 86_400;

let clock;
let receiver;
let billing;
const startedAt = Math.floor(Date.now() / 1000) - 60;

before(async () => {
  if (skipReason) return;
  clock = await stripe.testHelpers.testClocks.create({
    frozen_time: Math.floor(Date.now() / 1000),
    name: 'trial-lifecycle',
  });
  receiver = await startReceiver(stripe);
  billing = createBilling({ stripe, store: receiver.store });
});

after(async () => {
  if (receiver) await receiver.close();
  if (clock) await stripe.testHelpers.testClocks.del(clock.id).catch(() => {});
});

test('starts a 14-day trial with no charge, and the receiver records it', { skip: skipReason }, async () => {
  const accountId = uniqueAccountId('trial');
  const { customerId, subscription } = await billing.startTrial({
    accountId,
    email: 'trial-test@example.com',
    plan: 'basic',
    paymentMethod: 'pm_card_visa',
    testClock: clock.id,
  });

  assert.equal(subscription.status, 'trialing');
  const trialSeconds = subscription.trial_end - subscription.trial_start;
  assert.equal(trialSeconds, TRIAL_DAYS * DAY);

  const invoices = await stripe.invoices.list({ customer: customerId, limit: 10 });
  assert.equal(
    invoices.data.filter((i) => i.amount_paid > 0).length,
    0,
    'no money should move during the trial',
  );

  const event = await findEvent(stripe, {
    type: 'customer.subscription.created',
    objectId: subscription.id,
    since: startedAt,
  });
  const res = await deliver(stripe, receiver.url, event);
  assert.equal(res.status, 200);

  const account = receiver.store.get(accountId);
  assert.equal(account.status, 'trialing');
  assert.equal(account.plan, 'basic');
});

test('converts to active and bills the first invoice when the trial ends', { skip: skipReason }, async () => {
  const accountId = uniqueAccountId('trial_end');
  const { customerId, subscription } = await billing.startTrial({
    accountId,
    email: 'trial-end-test@example.com',
    plan: 'basic',
    paymentMethod: 'pm_card_visa',
    testClock: clock.id,
  });
  assert.equal(subscription.status, 'trialing');

  // Move the simulated clock past trial_end. Advancing a clock is asynchronous,
  // so wait until Stripe reports it as ready again.
  const target = subscription.trial_end + 3_600;
  await stripe.testHelpers.testClocks.advance(clock.id, { frozen_time: target });
  await waitFor(
    async () => (await stripe.testHelpers.testClocks.retrieve(clock.id)).status === 'ready',
    { timeoutMs: 180_000, intervalMs: 3_000, label: 'test clock to finish advancing' },
  );

  const current = await stripe.subscriptions.retrieve(subscription.id);
  assert.equal(current.status, 'active');

  const invoices = await stripe.invoices.list({ customer: customerId, limit: 10 });
  const paid = invoices.data.find((i) => i.status === 'paid' && i.amount_paid > 0);
  assert.ok(paid, 'the first post-trial invoice should be paid');
  assert.equal(paid.amount_paid, 1000, 'basic plan is $10.00/month in the fixtures');
});
