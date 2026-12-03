// Replay: Stripe re-sends events, and the receiver must apply each one exactly once.
// Uses a real invoice.paid event from the Stripe event log, delivered twice.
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

test('replaying a real invoice.paid event does not double-apply it', { skip: skipReason }, async () => {
  const accountId = uniqueAccountId('replay');
  const created = await billing.subscribe({
    accountId,
    email: 'replay-test@example.com',
    plan: 'basic',
    paymentMethod: 'pm_card_visa',
  });
  customerId = created.customerId;

  const paidInvoice = await waitFor(
    async () => {
      const { data } = await stripe.invoices.list({ subscription: created.subscription.id, limit: 5 });
      return data.find((inv) => inv.status === 'paid') ?? null;
    },
    { label: 'first invoice to be paid' },
  );

  const event = await findEvent(stripe, { type: 'invoice.paid', objectId: paidInvoice.id, since: startedAt });

  const countBefore = receiver.store.invoicePaidCount;

  const first = await deliver(stripe, receiver.url, event);
  const replay = await deliver(stripe, receiver.url, event);
  const replayAgain = await deliver(stripe, receiver.url, event);

  assert.equal(first.status, 200);
  assert.equal(first.json.duplicate, false, 'first delivery is applied');
  assert.equal(replay.status, 200, 'replays are acknowledged so Stripe stops retrying');
  assert.equal(replay.json.duplicate, true);
  assert.equal(replayAgain.json.duplicate, true);
  assert.equal(
    receiver.store.invoicePaidCount,
    countBefore + 1,
    'the side effect must run once, however many times the event arrives',
  );
});
