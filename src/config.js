// Price lookup keys are created by scripts/setup-fixtures.js. Resolving prices
// by lookup key keeps the suite free of hard-coded price IDs.
export const PRICE_LOOKUP_KEYS = {
  basic: 'billing_test_basic',
  pro: 'billing_test_pro',
};

// Local secret used to sign webhook deliveries to our own handler. It is NOT
// the Stripe endpoint secret: events are real Stripe objects, but delivery is
// simulated, so the signature only has to match what our handler expects.
export const LOCAL_WEBHOOK_SECRET = 'whsec_local_test_only';

export const TRIAL_DAYS = 14;

// Refuse anything that is not a test-mode key. This suite must never touch live data.
export function assertTestModeKey(key) {
  if (!key) {
    throw new Error('STRIPE_SECRET_KEY is not set');
  }
  if (key.startsWith('sk_live_') || key.startsWith('rk_live_')) {
    throw new Error('Refusing to run: a live-mode Stripe key was provided');
  }
  if (!/^(sk|rk)_test_/.test(key)) {
    throw new Error('STRIPE_SECRET_KEY must be a test-mode key (sk_test_...)');
  }
  return key;
}
