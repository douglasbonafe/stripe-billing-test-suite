# stripe-billing-test-suite

Tests for a subscription billing flow against **Stripe test mode**: free trial, plan upgrade, declined payment, and webhook replay.

Two layers, so the suite runs everywhere:

| Layer | Needs | What it proves |
|---|---|---|
| `test/offline/` | nothing | Webhook receiver: signature checks, stale-timestamp rejection, idempotent replay |
| `test/stripe/` | `STRIPE_SECRET_KEY` (test mode) | Real Stripe behaviour for trial, upgrade, declined card, and replay of real events |

## What each test checks

- **Trial** (`trial.test.js`): a 14-day trial with no charge. A test clock advances past `trial_end`, and the subscription becomes `active` with a paid invoice.
- **Upgrade** (`upgrade.test.js`): Basic → Pro mid-cycle. The subscription moves to the new price, a proration line item bills the positive difference, and the receiver stores the new plan.
- **Declined payment** (`declined-payment.test.js`): a card that attaches but always declines. The subscription does not activate, the invoice stays open and unpaid, a manual retry raises `StripeCardError`, and `invoice.payment_failed` moves the account to `past_due`.
- **Webhook replay** (`webhook-replay.test.js`): a real `invoice.paid` event from Stripe's event log is delivered twice. The side effect runs once, and both replays are acknowledged as duplicates.

## Run it

```bash
npm ci
npm test                       # offline suite, no account needed

cp .env.example .env           # then put your sk_test_... key in .env
npm run fixtures               # creates test prices (idempotent)
npm run test:stripe
```

The test suite refuses live-mode keys (`sk_live_`, `rk_live_`) and any key that is not a test key.

## CI

`.github/workflows/billing-tests.yml`:

- **offline**: runs on every push and PR. No secrets required.
- **stripe-test-mode**: runs on pushes to `main`, nightly, and manual dispatch. It needs the repository secret `STRIPE_TEST_SECRET_KEY`. Without it the job logs a notice and skips. It is skipped for fork PRs, which get no secrets. A concurrency group keeps runs from colliding on the shared test account.

## Notes on what is simulated

- Events in `test/stripe/` are **real Stripe objects** read from the test account's event log. Delivery to the receiver is simulated: the event is POSTed locally and signed with a local secret (`whsec_local_test_only`), not Stripe's endpoint secret. So this checks the receiver's verification and idempotency, not Stripe's delivery system.
- Decline-only test cards cannot be attached to a customer. The suite uses `pm_card_chargeCustomerFail` (attaches, then fails on charge). See the [Stripe testing docs](https://docs.stripe.com/testing).
- Test clocks let the trial end in seconds. They are deleted at the end of the run, which also deletes their customers.
- The SDK is pinned to an exact version in `package.json`.
