/**
 * Risk manager: trade budget, cooldown, holding-time and loss guards.
 * Gates every order the bot wants to send.
 */
export class RiskManager {
  #maxTrades;
  #cooldownMs;
  #maxHoldMs;
  #maxLoss;
  #tradesOpened = 0;
  #lastTradeAt = 0;
  #realizedPnl = 0;

  constructor(options) {
    this.#maxTrades = options.maxTrades;
    this.#cooldownMs = options.cooldownMs;
    this.#maxHoldMs = options.maxHoldMs;
    this.#maxLoss = options.maxLoss;
  }

  /** Whether a new trade may be opened right now. */
  canTrade(now = Date.now()) {
    if (this.#tradesOpened >= this.#maxTrades) {
      return { allowed: false, reason: 'max trades reached' };
    }
    if (now - this.#lastTradeAt < this.#cooldownMs) {
      return { allowed: false, reason: 'cooldown' };
    }
    if (this.#realizedPnl <= -this.#maxLoss) {
      return { allowed: false, reason: 'loss limit reached' };
    }
    return { allowed: true };
  }

  /** Records that a trade was opened at `now`. */
  recordOpen(now = Date.now()) {
    this.#tradesOpened += 1;
    this.#lastTradeAt = now;
  }

  /** Whether an open position has exceeded its maximum holding time. */
  shouldForceClose(openedAt, now = Date.now()) {
    return now - openedAt >= this.#maxHoldMs;
  }

  /** Adds a closed deal's profit (decimal string) to the realized P/L. */
  recordRealized(amount) {
    const value = Number(amount);
    if (Number.isFinite(value)) this.#realizedPnl += value;
    return this.#realizedPnl;
  }

  get tradesOpened() {
    return this.#tradesOpened;
  }

  get realizedPnl() {
    return this.#realizedPnl;
  }
}
