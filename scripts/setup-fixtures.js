// Creates the test-mode products and prices the suite uses. Idempotent: it looks
// prices up by lookup_key and only creates what is missing.
import Stripe from 'stripe';
import { PRICE_LOOKUP_KEYS, assertTestModeKey } from '../src/config.js';

const stripe = new Stripe(assertTestModeKey(process.env.STRIPE_SECRET_KEY));

const PLANS = {
  basic: { name: 'Billing test – Basic', unit_amount: 1000 },
  pro: { name: 'Billing test – Pro', unit_amount: 2500 },
};

for (const [plan, { name, unit_amount }] of Object.entries(PLANS)) {
  const lookup_key = PRICE_LOOKUP_KEYS[plan];
  const { data } = await stripe.prices.list({ lookup_keys: [lookup_key], limit: 1 });
  if (data[0]) {
    console.log(`exists  ${lookup_key} -> ${data[0].id}`);
    continue;
  }
  const product = await stripe.products.create({ name, metadata: { suite: 'stripe-billing-test-suite' } });
  const price = await stripe.prices.create({
    product: product.id,
    currency: 'usd',
    unit_amount,
    recurring: { interval: 'month' },
    lookup_key,
  });
  console.log(`created ${lookup_key} -> ${price.id}`);
}
