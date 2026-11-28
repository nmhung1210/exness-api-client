/**
 * Tick-driven HFT-style scalping bot for the Exness Trader API.
 *
 * Architecture (event-driven, zero runtime dependencies):
 *   ticks stream  ─► SignalEngine (EMA momentum) ─► RiskManager ─► orders
 *   events stream ─► transaction events  ─► position tracking / P&L
 *
 * Strategy: EMA(fast) vs EMA(slow) on tick mid-prices with a spread-aware
 * threshold. Longs on positive momentum, shorts on negative momentum;
 * exits on opposite signal, stop-loss, take-profit, or max holding time.
 * Only one position at a time; every order carries SL/TP; mutations are
 * idempotent and rate limited (cooldown) to respect API quotas.
 *
 * Run: npm run bot   (or: node examples/hft-bot/bot.mjs)
 * Config: see loadConfig() in config.mjs and .env.example.
 */
import {
  ExnessClient,
} from '../../dist/index.js';
import { loadConfig } from './config.mjs';
import { SignalEngine } from './strategy.mjs';
import { RiskManager } from './risk.mjs';

class HftBot {
  #config;
  #client;
  #signal;
  #risk;

  #events;
  #ticks;

  // Position state
  #position = null; // { positionId, side, volume, openPrice, openedAt, operationId }
  #pending = null; // { kind, operationId, sentAt } — set before the request is sent
  #slPrice = null;
  #tpPrice = null;
  #digits = 2;
  #startingEquity = null;

  // Metrics
  #metrics = {
    ticks: 0,
    signals: 0,
    orders: 0,
    acks: 0,
    tradesOpened: 0,
    tradesClosed: 0,
    roundTrips: [], // ms from mutation request to transaction_event
    ackLatencies: [], // ms from mutation request to REST ACK
    closeProfits: [],
  };
  #startedAt = Date.now();
  #stopped = false;
  #stopping = null;
  #budgetCheck = null;

  constructor(config) {
    this.#config = config;
    this.#client = new ExnessClient({
      apiKey: config.apiKey,
      privateKey: config.privateKey,
      gatewayUrl: config.gatewayUrl,
      timeoutMs: 15_000,
    });
    this.#signal = new SignalEngine(config);
    this.#risk = new RiskManager(config);
  }

  async run() {
    const cfg = this.#config;
    console.log(`[bot] instrument=${cfg.instrument} volume=${cfg.volume} ` +
      `ema=${cfg.fastEma}/${cfg.slowEma} signal≥${cfg.minSignalBps}bps ` +
      `sl=${cfg.stopLossBps}bps tp=${cfg.takeProfitBps}bps maxTrades=${cfg.maxTrades} ` +
      `maxRuntime=${Math.round(cfg.maxRuntimeMs / 1000)}s maxLoss=${cfg.maxLoss}`);

    const conditions = await this.#client.getInstrumentConditions(cfg.accountId, cfg.instrument);
    this.#digits = conditions.point_digits ?? 2;
    console.log(`[bot] conditions: exec=${conditions.exec_mode} digits=${this.#digits} vol[min=${conditions.volume_min} step=${conditions.volume_step}]`);

    const limits = await this.#client.getLimits(cfg.accountId);
    const openLimit = limits.limits.rest.methods.find(
      (method) => method.api_operation_id === 'openPosition',
    );
    console.log(`[bot] limits: global=${limits.limits.rest.global_account_rate.limit}/` +
      `${limits.limits.rest.global_account_rate.window_seconds}s openPosition=` +
      `${openLimit ? `${openLimit.rate_limit.limit}/${openLimit.rate_limit.window_seconds}s` : 'n/a'}`);

    // Events stream: transaction events drive position tracking.
    this.#events = await this.#client.events(cfg.accountId);
    this.#events.on('event', (event) => this.#onEvent(event));
    this.#events.on('error', (err) => this.#warn(`events: ${err.message}`));
    this.#events.on('reconnect', (info) =>
      this.#warn(`events reconnecting (attempt ${info.attempt}): ${info.reason.message}`));
    await this.#events.connect();
    this.#events.subscribeTransactions();
    this.#events.subscribeAccountState();

    // Ticks stream: drives the signal engine.
    this.#ticks = await this.#client.ticks(cfg.accountId);
    this.#ticks.on('tick', (tick) => this.#onTick(tick));
    this.#ticks.on('error', (err) => this.#warn(`ticks: ${err.message}`));
    this.#ticks.on('reconnect', (info) =>
      this.#warn(`ticks reconnecting (attempt ${info.attempt}): ${info.reason.message}`));
    await this.#ticks.connect();
    this.#ticks.subscribe([cfg.instrument]);

    const account = await this.#client.getAccountDetails(cfg.accountId);
    this.#startingEquity = null;
    console.log(`[bot] trading: account=${account.account_id} currency=${account.settings?.currency}`);

    const runtimeTimer = setTimeout(() => this.stop('runtime limit'), cfg.maxRuntimeMs);
    const stopSignal = new Promise((resolve) => {
      process.once('SIGINT', () => resolve('SIGINT'));
      this.#stopping = resolve;
    });
    const budgetSignal = new Promise((resolve) => {
      this.#budgetCheck = setInterval(() => {
        if (
          this.#risk.tradesOpened >= this.#config.maxTrades &&
          this.#position === null &&
          this.#pending === null
        ) {
          resolve('trade budget exhausted');
        }
      }, 500);
    });
    const reason = await Promise.race([stopSignal, budgetSignal]);
    clearTimeout(runtimeTimer);
    clearInterval(this.#budgetCheck);
    await this.shutdown(reason);
    this.#printReport();
    return this.#metrics;
  }

  /* ------------------------------------------------------------------ */
  /* Event handlers                                                      */
  /* ------------------------------------------------------------------ */

  #onTick(tick) {
    if (this.#stopped || tick.instrument !== this.#config.instrument) return;
    this.#metrics.ticks += 1;
    const signal = this.#signal.update(tick);
    if (!this.#signal.isWarm) return;
    if (signal !== 0) this.#metrics.signals += 1;

    // Force-close overdue positions regardless of signal.
    if (this.#position && this.#risk.shouldForceClose(this.#position.openedAt)) {
      this.#warn(`max hold exceeded for position ${this.#position.positionId}; closing`);
      void this.#closePosition('max-hold');
      return;
    }

    if (this.#pending !== null) return; // one mutation in flight

    if (this.#position === null) {
      if (signal === 0) return;
      const gate = this.#risk.canTrade();
      if (!gate.allowed) return;
      void this.#openPosition(signal);
    } else if (
      (this.#position.side === 'buy' && signal === -1) ||
      (this.#position.side === 'sell' && signal === 1)
    ) {
      void this.#closePosition('reverse-signal');
    }
  }

  #onEvent(event) {
    if (event.event_type === 'trading_state_snapshot') {
      this.#reconcile(event.payload);
      return;
    }
    if (event.event_type !== 'transaction_event') return;
    this.#onTransactionEvent(event);
  }

  #onTransactionEvent(event) {
    const { operation_id: opId, status, payload } = event;

    // Final result of our own in-flight mutation.
    if (this.#pending && opId !== null && opId === this.#pending.operationId) {
      const kind = this.#pending.kind;
      const roundTrip = Date.now() - this.#pending.sentAt;
      this.#metrics.roundTrips.push(roundTrip);
      this.#pending = null;
      if (status !== 'success') {
        this.#warn(`operation ${opId} ${status}: ${event.error_message}`);
      } else if (kind === 'open') {
        // Track the freshly opened position from the confirmed transaction.
        const opened = (payload?.positions ?? []).find(
          (p) => p.instrument === this.#config.instrument && p.state === 'open',
        );
        if (opened) {
          this.#position = {
            positionId: opened.position_id,
            side: opened.direction,
            volume: opened.volume,
            openPrice: opened.open_price,
            openedAt: Date.now(),
            operationId: opId,
          };
          this.#metrics.tradesOpened += 1;
        }
      }
    }

    // Any of our positions reaching a closed state (includes SL/TP hits).
    for (const position of payload?.positions ?? []) {
      if (this.#position && position.position_id === this.#position.positionId) {
        if (position.state === 'closed') {
          this.#recordClose(payload);
        } else if (position.state === 'open') {
          this.#position.volume = position.volume;
        }
      }
    }
    for (const order of payload?.orders ?? []) {
      if (this.#position && order.order_type === 'sltp' && order.state === 'cancelled') {
        this.#slPrice = null;
        this.#tpPrice = null;
      }
    }
  }

  /** Rebuilds open-position state from a snapshot (initial / reconnect). */
  #reconcile(payload) {
    const ours = (payload?.positions ?? []).find(
      (p) => p.instrument === this.#config.instrument && p.state === 'open',
    );
    if (ours && this.#position === null && this.#pending === null) {
      this.#position = {
        positionId: ours.position_id,
        side: ours.direction,
        volume: ours.volume,
        openPrice: ours.open_price,
        openedAt: Date.now(),
        operationId: null,
        adopted: true,
      };
      this.#warn(`adopted existing position ${ours.position_id} from snapshot`);
    } else if (!ours && this.#position && this.#pending === null) {
      this.#warn(`position ${this.#position.positionId} no longer in snapshot; marking closed`);
      this.#recordClose(payload);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Orders                                                              */
  /* ------------------------------------------------------------------ */

  async #openPosition(signal) {
    const cfg = this.#config;
    const side = signal === 1 ? 'buy' : 'sell';
    const mid = this.#signal.lastMid;
    const slFactor = side === 'buy' ? 1 - cfg.stopLossBps / 10_000 : 1 + cfg.stopLossBps / 10_000;
    const tpFactor = side === 'buy' ? 1 + cfg.takeProfitBps / 10_000 : 1 - cfg.takeProfitBps / 10_000;
    const request = {
      instrument: cfg.instrument,
      side,
      volume: cfg.volume,
      stop_loss_price: (mid * slFactor).toFixed(this.#digits),
      take_profit_price: (mid * tpFactor).toFixed(this.#digits),
    };
    const sentAt = Date.now();
    // Reserve the in-flight slot before awaiting so ticks cannot double-fire.
    this.#pending = { kind: 'open', operationId: null, sentAt };
    try {
      const ack = await this.#client.openPosition(cfg.accountId, request);
      this.#pending.operationId = ack.operation_id;
      this.#metrics.orders += 1;
      this.#metrics.acks += 1;
      this.#metrics.ackLatencies.push(Date.now() - sentAt);
      this.#risk.recordOpen();
      this.#slPrice = request.stop_loss_price;
      this.#tpPrice = request.take_profit_price;
      console.log(`[trade] OPEN ${side} ${cfg.volume} ${cfg.instrument} @~${mid.toFixed(this.#digits)} ` +
        `sl=${request.stop_loss_price} tp=${request.take_profit_price} op=${ack.operation_id}`);
    } catch (err) {
      this.#pending = null;
      this.#warn(`open failed: ${err.message}`);
    }
  }

  async #closePosition(reason) {
    if (this.#position === null || this.#pending !== null) return;
    const position = this.#position;
    const sentAt = Date.now();
    // Reserve the in-flight slot before awaiting so ticks cannot double-fire.
    this.#pending = { kind: 'close', operationId: null, sentAt };
    try {
      const ack = await this.#client.closePosition(
        this.#config.accountId,
        position.positionId,
        undefined,
        `hft-close-${Date.now()}`,
      );
      this.#pending.operationId = ack.operation_id;
      this.#metrics.orders += 1;
      this.#metrics.acks += 1;
      this.#metrics.ackLatencies.push(Date.now() - sentAt);
      console.log(`[trade] CLOSE ${position.positionId} (${reason}) op=${ack.operation_id}`);
    } catch (err) {
      this.#pending = null;
      this.#warn(`close failed: ${err.message}`);
    }
  }

  /** Marks the tracked position closed and books realized P/L. */
  #recordClose(payload) {
    const position = this.#position;
    if (position === null) return;
    let profit = null;
    for (const deal of payload?.deals ?? []) {
      if (deal.position_id === position.positionId && deal.type === 'close') {
        profit = Number(deal.profit?.amount ?? 0) - Number(deal.commission ?? 0) - Number(deal.swap ?? 0);
      }
    }
    const realized = this.#risk.recordRealized(profit?.toFixed(2) ?? '0');
    this.#metrics.tradesClosed += 1;
    if (profit !== null) this.#metrics.closeProfits.push(profit);
    const holdSec = ((Date.now() - position.openedAt) / 1000).toFixed(1);
    console.log(`[trade] CLOSED ${position.positionId} hold=${holdSec}s profit=${profit ?? 'n/a'} ` +
      `realized=${realized.toFixed(2)} trades=${this.#risk.tradesOpened}/${this.#config.maxTrades}`);
    this.#position = null;
    this.#slPrice = null;
    this.#tpPrice = null;
    if (this.#risk.realizedPnl <= -this.#config.maxLoss) {
      this.stop('loss limit reached');
    }
  }

  /* ------------------------------------------------------------------ */
  /* Lifecycle                                                           */
  /* ------------------------------------------------------------------ */

  stop(reason) {
    if (this.#stopped) return;
    this.#stopped = true;
    console.log(`[bot] stopping: ${reason}`);
    this.#stopping?.(reason);
  }

  async shutdown(reason) {
    // Leave the account flat: close any open position before exiting.
    const deadline = Date.now() + 20_000;
    while (this.#position !== null && Date.now() < deadline) {
      if (this.#pending === null) {
        await this.#closePosition(`shutdown (${reason})`);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    this.#events?.close();
    this.#ticks?.close();
  }

  #printReport() {
    const m = this.#metrics;
    const runtime = ((Date.now() - this.#startedAt) / 1000).toFixed(1);
    const avg = (list) =>
      list.length === 0 ? '-' : `${(list.reduce((a, b) => a + b, 0) / list.length).toFixed(1)}ms`;
    const wins = m.closeProfits.filter((p) => p > 0).length;
    const total = this.#risk.realizedPnl.toFixed(2);
    console.log('\n================ HFT BOT REPORT ================');
    console.log(`runtime=${runtime}s ticks=${m.ticks} (${(m.ticks / Number(runtime)).toFixed(1)}/s)`);
    console.log(`signals=${m.signals} orders=${m.orders} acks=${m.acks}`);
    console.log(`trades opened=${this.#risk.tradesOpened} closed=${m.tradesClosed} ` +
      `wins=${wins}/${m.closeProfits.length}`);
    console.log(`avg ack latency=${avg(m.ackLatencies)} avg trade round-trip=${avg(m.roundTrips)}`);
    console.log(`realized P/L=${total} open position=${this.#position ? this.#position.positionId : 'none'}`);
    console.log('==================================================\n');
  }

  #warn(message) {
    console.warn(`[warn] ${message}`);
  }
}

const config = loadConfig();
const bot = new HftBot(config);
await bot.run();
