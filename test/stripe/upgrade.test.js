// Mid-cycle upgrade from Basic to Pro: the subscription moves to the new price
// and Stripe bills the prorated difference immediately.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createBilling } from '../../src/billing.js';
import { hasKey, makeStripe, skipReason, uniqueAccountId, waitFor, findEvent, startReceiver, deliver } from './helpers.js';

const stripe = hasKey ? makeStripe() : null;
let receiver;
let billing;
let customerId;
const startedAt = Math.floor(Date.now() / 1000) - 60;

before(async () => {
  if (skipReason) return;
  receiver = await startReceiver(stripe);
  billing = createBilling({ stripe, store: receiver.store });
});

after(async () => {
  if (receiver) await receiver.close();
  if (customerId) await stripe.customers.del(customerId).catch(() => {});
});

test('upgrading Basic to Pro re-prices the subscription and bills the difference', { skip: skipReason }, async () => {
  const accountId = uniqueAccountId('upgrade');
  const created = await billing.subscribe({
    accountId,
    email: 'upgrade-test@example.com',
    plan: 'basic',
    paymentMethod: 'pm_card_visa',
  });
  customerId = created.customerId;

  // Card payment succeeds, so the subscription should become active shortly after creation.
  await waitFor(
    async () => (await stripe.subscriptions.retrieve(created.subscription.id)).status === 'active',
    { label: 'basic subscription to become active' },
  );

  const proPrice = await billing.priceFor('pro');
  const upgraded = await billing.upgrade({ subscriptionId: created.subscription.id, toPlan: 'pro' });

  assert.equal(upgraded.status, 'active');
  assert.equal(upgraded.items.data[0].price.id, proPrice.id);
  assert.equal(upgraded.metadata.plan, 'pro');

  // The prorated charge for the mid-cycle change lands on an invoice tied to this subscription.
  const invoices = await stripe.invoices.list({ subscription: created.subscription.id, limit: 10 });
  const prorationLines = invoices.data.flatMap((inv) => inv.lines.data.filter((line) => line.proration));
  assert.ok(prorationLines.length > 0, 'an upgrade should create proration line items');
  const prorationTotal = prorationLines.reduce((sum, line) => sum + line.amount, 0);
  assert.ok(prorationTotal > 0, 'moving to a more expensive plan should bill a positive difference');

  // Feed the real subscription.updated event through the receiver and check the stored plan.
  const event = await findEvent(stripe, {
    type: 'customer.subscription.updated',
    objectId: created.subscription.id,
    since: startedAt,
  });
  const res = await deliver(stripe, receiver.url, event);
  assert.equal(res.status, 200);
  assert.equal(receiver.store.get(accountId).plan, 'pro');
});
