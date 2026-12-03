// In-memory account store. Good enough for a test harness: the tests own
// a fresh instance per run, so nothing leaks between cases.
export class AccountStore {
  constructor() {
    this.accounts = new Map();
    this.processedEvents = new Set();
    this.invoicePaidCount = 0;
  }

  upsert(accountId, patch) {
    const current = this.accounts.get(accountId) ?? { accountId };
    const next = { ...current, ...patch };
    this.accounts.set(accountId, next);
    return next;
  }

  get(accountId) {
    return this.accounts.get(accountId);
  }

  findBySubscription(subscriptionId) {
    for (const account of this.accounts.values()) {
      if (account.subscriptionId === subscriptionId) return account;
    }
    return undefined;
  }
}
