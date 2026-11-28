/**
 * Realtime streams: transaction events and ticks with automatic
 * reconnection.
 *
 * Prerequisites: same env vars as basic-usage.ts.
 */
import { ExnessClient } from 'exness-api-client';

async function main(): Promise<void> {
  const client = new ExnessClient({
    apiKey: process.env.EXNESS_API_KEY!,
    privateKey: process.env.EXNESS_PRIVATE_KEY!,
    gatewayUrl: process.env.EXNESS_GATEWAY_URL!,
  });

  const accountId = process.argv[2] ?? '123456789';

  const events = await client.events(accountId);
  events.on('event', (event) => {
    if (event.event_type === 'transaction_event') {
      console.log(
        `[tx] ${event.status ?? ''} op=${event.operation_id ?? '-'} ` +
          (event.error_message ? `error=${event.error_message}` : ''),
      );
    }
  });
  events.on('reconnect', (info) =>
    console.warn(`[ws] reconnecting, attempt ${info.attempt}: ${info.reason.message}`),
  );
  events.on('error', (err) => console.error('[ws] error:', err.message));
  await events.connect();
  events.subscribeTransactions();

  const ticks = await client.ticks(accountId);
  ticks.on('tick', (tick) =>
    console.log(`[tick] ${tick.instrument} bid=${tick.bid} ask=${tick.ask}`),
  );
  ticks.on('error', (err) => console.error('[ticks] error:', err.message));
  await ticks.connect();
  ticks.subscribe(['XAUUSD']);

  process.on('SIGINT', () => {
    events.close();
    ticks.close();
    process.exit(0);
  });
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
