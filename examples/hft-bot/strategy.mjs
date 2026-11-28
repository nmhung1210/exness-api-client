/**
 * Tick-driven momentum signal engine.
 *
 * Computes fast/slow EMAs of the tick mid-price and emits a directional
 * signal when the gap exceeds a spread-aware threshold, in basis points.
 *
 * Signal values: +1 (long momentum), -1 (short momentum), 0 (none).
 */
export class SignalEngine {
  #fast;
  #slow;
  #fastAlpha;
  #slowAlpha;
  #minGap;
  #tickCount = 0;
  #lastMid = 0;
  #lastSpreadBps = 0;

  /** @param {{fastEma:number, slowEma:number, minSignalBps:number}} options */
  constructor(options) {
    this.#fast = null;
    this.#slow = null;
    this.#fastAlpha = 2 / (options.fastEma + 1);
    this.#slowAlpha = 2 / (options.slowEma + 1);
    this.#minGap = options.minSignalBps / 10_000;
  }

  /** Feeds one tick; returns the current signal (-1, 0, or +1). */
  update({ bid, ask }) {
    if (typeof bid !== 'number' || typeof ask !== 'number' || bid <= 0 || ask <= 0) {
      return 0;
    }
    const mid = (bid + ask) / 2;
    this.#lastMid = mid;
    this.#lastSpreadBps = ((ask - bid) / mid) * 10_000;
    this.#tickCount += 1;

    this.#fast = this.#fast === null ? mid : mid * this.#fastAlpha + this.#fast * (1 - this.#fastAlpha);
    this.#slow = this.#slow === null ? mid : mid * this.#slowAlpha + this.#slow * (1 - this.#slowAlpha);

    const gap = (this.#fast - this.#slow) / mid;
    const threshold = Math.max(this.#minGap, this.#lastSpreadBps / 10_000);
    if (gap > threshold) return 1;
    if (gap < -threshold) return -1;
    return 0;
  }

  get isWarm() {
    return this.#tickCount >= 40 && this.#slow !== null;
  }

  get ticks() {
    return this.#tickCount;
  }

  get lastMid() {
    return this.#lastMid;
  }

  get lastSpreadBps() {
    return this.#lastSpreadBps;
  }
}
