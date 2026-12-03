// Declined card: the subscription must not become active, the invoice stays
// unpaid, and the failure reaches the app through invoice.payment_failed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createBilling } from '../../src/billing.js';
import { hasKey, makeStripe, skipReason, uniqueAccountId, findEvent, startReceiver, deliver } from './helpers.js';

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

test('a declined card leaves the subscription unpaid and notifies the app', { skip: skipReason }, async () => {
  const accountId = uniqueAccountId('declined');
  // pm_card_chargeCustomerFail attaches successfully but every charge is declined.
  // Stripe rejects the decline-only test cards (e.g. pm_card_visa_chargeDeclined) at attach time.
  const { customerId: cid, subscription } = await billing.subscribe({
    accountId,
    email: 'declined-test@example.com',
    plan: 'basic',
    paymentMethod: 'pm_card_chargeCustomerFail',
  });
  customerId = cid;

  assert.notEqual(subscription.status, 'active', 'a declined first payment must not activate the subscription');

  const [openInvoice] = (await stripe.invoices.list({ subscription: subscription.id, limit: 1 })).data;
  assert.equal(openInvoice.status, 'open');
  assert.equal(openInvoice.amount_paid, 0);

  // Retrying the invoice by hand should surface the card error to the caller.
  await assert.rejects(
    () => stripe.invoices.pay(openInvoice.id),
    (err) => {
      assert.equal(err.type, 'StripeCardError');
      assert.ok(err.code, 'card errors carry a machine-readable code');
      return true;
    },
  );

  const current = await stripe.subscriptions.retrieve(subscription.id);
  assert.notEqual(current.status, 'active');

  // The failure must reach the app as a real Stripe event, not only as an API error.
  const event = await findEvent(stripe, {
    type: 'invoice.payment_failed',
    objectId: openInvoice.id,
    since: startedAt,
  });
  const res = await deliver(stripe, receiver.url, event);
  assert.equal(res.status, 200);
  assert.equal(receiver.store.get(accountId).status, 'past_due');
});
