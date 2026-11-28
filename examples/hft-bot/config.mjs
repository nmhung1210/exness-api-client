/**
 * Shared configuration and .env loading for the HFT bot.
 * No external dependencies: a tiny KEY=VALUE parser reads .env from the
 * repo root without overriding real environment variables.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Loads KEY=VALUE lines from .env without overriding real env vars. */
export function loadDotEnv() {
  const file = path.resolve(import.meta.dirname, '../../.env');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of text.split('\n')) {
    if (line.trim().startsWith('#')) continue;
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    const [, name, raw] = match;
    const value = raw.replace(/^["']|["']$/g, '');
    if (process.env[name] === undefined && value !== '') {
      process.env[name] = value;
    }
  }
}

const num = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

/** Bot configuration, with defaults tuned for the Exness demo account. */
export function loadConfig() {
  loadDotEnv();
  const config = {
    // Exness credentials (same as scripts/smoke-live.mjs)
    apiKey: process.env.EXNESS_API_KEY,
    privateKey: process.env.EXNESS_PRIVATE_KEY,
    gatewayUrl: process.env.EXNESS_GATEWAY_URL,
    accountId: process.env.EXNESS_ACCOUNT_ID,

    // Strategy
    instrument: process.env.BOT_INSTRUMENT ?? 'BTCUSD',
    volume: process.env.BOT_VOLUME ?? '0.01',
    fastEma: num('BOT_FAST_EMA', 10),
    slowEma: num('BOT_SLOW_EMA', 40),
    /** Minimum |EMA fast-slow| gap in basis points of mid price. */
    minSignalBps: num('BOT_MIN_SIGNAL_BPS', 1),
    /** Ticks required before the strategy is warm. */
    warmupTicks: num('BOT_WARMUP_TICKS', 40),

    // Risk management
    stopLossBps: num('BOT_SL_BPS', 20),
    takeProfitBps: num('BOT_TP_BPS', 40),
    maxTrades: num('BOT_MAX_TRADES', 10),
    maxHoldMs: num('BOT_MAX_HOLD_MS', 120_000),
    cooldownMs: num('BOT_COOLDOWN_MS', 1_500),
    /** Abort when realized loss exceeds this amount (account currency). */
    maxLoss: num('BOT_MAX_LOSS', 50),
    maxRuntimeMs: num('BOT_MAX_RUNTIME_MS', 360_000),
  };
  for (const [name, value] of Object.entries({
    apiKey: config.apiKey,
    privateKey: config.privateKey,
    gatewayUrl: config.gatewayUrl,
    accountId: config.accountId,
  })) {
    if (!value) {
      console.error(`Missing env var: ${name}`);
      process.exit(2);
    }
  }
  return config;
}
