import { PRICE_LOOKUP_KEYS, TRIAL_DAYS } from './config.js';

// Application-side billing operations. Every Stripe call goes through the
// injected client, so the same code runs against test mode in CI.
export function createBilling({ stripe, store }) {
  async function priceFor(plan) {
    const lookupKey = PRICE_LOOKUP_KEYS[plan];
    if (!lookupKey) throw new Error(`unknown plan: ${plan}`);
    const { data } = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
    if (!data[0]) {
      throw new Error(`missing price ${lookupKey}: run "npm run fixtures" with a test key first`);
    }
    return data[0];
  }

  return {
    priceFor,

    // Creates a customer and a subscription on a free trial.
    async startTrial({ accountId, email, plan, paymentMethod, testClock }) {
      const price = await priceFor(plan);
      const customer = await stripe.customers.create({
        email,
        metadata: { account_id: accountId },
        payment_method: paymentMethod,
        invoice_settings: { default_payment_method: paymentMethod },
        ...(testClock ? { test_clock: testClock } : {}),
      });
      const subscription = await stripe.subscriptions.create({
        customer: customer.id,
        items: [{ price: price.id }],
        trial_period_days: TRIAL_DAYS,
        default_payment_method: paymentMethod,
        metadata: { account_id: accountId, plan },
      });
      store.upsert(accountId, {
        customerId: customer.id,
        subscriptionId: subscription.id,
        plan,
        status: subscription.status,
      });
      return { customerId: customer.id, subscription };
    },

    // Moves an active subscription to a higher plan, billing the difference now.
    async upgrade({ subscriptionId, toPlan }) {
      const price = await priceFor(toPlan);
      const current = await stripe.subscriptions.retrieve(subscriptionId);
      const itemId = current.items.data[0].id;
      const subscription = await stripe.subscriptions.update(subscriptionId, {
        items: [{ id: itemId, price: price.id }],
        proration_behavior: 'always_invoice',
        metadata: { ...current.metadata, plan: toPlan },
      });
      const accountId = subscription.metadata.account_id;
      store.upsert(accountId, { plan: toPlan, status: subscription.status });
      return subscription;
    },

    // Creates a paid subscription without a trial. The first invoice is
    // attempted immediately, so a declined card leaves it open and incomplete.
    async subscribe({ accountId, email, plan, paymentMethod, testClock }) {
      const price = await priceFor(plan);
      const customer = await stripe.customers.create({
        email,
        metadata: { account_id: accountId },
        ...(testClock ? { test_clock: testClock } : {}),
      });
      await stripe.paymentMethods.attach(paymentMethod, { customer: customer.id });
      const subscription = await stripe.subscriptions.create({
        customer: customer.id,
        items: [{ price: price.id }],
        default_payment_method: paymentMethod,
        payment_behavior: 'default_incomplete',
        metadata: { account_id: accountId, plan },
      });
      store.upsert(accountId, {
        customerId: customer.id,
        subscriptionId: subscription.id,
        plan,
        status: subscription.status,
      });
      return { customerId: customer.id, subscription };
    },
  };
}
