// Webhook receiver: verifies the Stripe signature, rejects stale timestamps,
// and applies each event at most once (Stripe may deliver an event more than once).

export const TOLERANCE_SECONDS = 300;

export function applyEvent(event, store) {
  switch (event.type) {
    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const sub = event.data.object;
      const accountId = sub.metadata?.account_id;
      if (!accountId) return;
      store.upsert(accountId, {
        subscriptionId: sub.id,
        plan: sub.metadata.plan,
        status: sub.status,
      });
      return;
    }
    case 'customer.subscription.deleted': {
      const accountId = event.data.object.metadata?.account_id;
      if (accountId) store.upsert(accountId, { status: 'canceled' });
      return;
    }
    case 'invoice.paid': {
      store.invoicePaidCount += 1;
      return;
    }
    case 'invoice.payment_failed': {
      const account = store.findBySubscription(event.data.object.subscription);
      if (account) store.upsert(account.accountId, { status: 'past_due' });
      return;
    }
    default:
      return;
  }
}

export function createWebhookHandler({ stripe, secret, store, tolerance = TOLERANCE_SECONDS }) {
  return function handle(rawBody, signatureHeader) {
    let event;
    try {
      event = stripe.webhooks.constructEvent(rawBody, signatureHeader ?? '', secret, tolerance);
    } catch {
      return { status: 400, body: { error: 'invalid_signature' } };
    }

    if (store.processedEvents.has(event.id)) {
      return { status: 200, body: { received: true, duplicate: true } };
    }

    applyEvent(event, store);
    store.processedEvents.add(event.id);
    return { status: 200, body: { received: true, duplicate: false } };
  };
}
