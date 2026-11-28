/**
 * Basic usage of exness-api-client: account details, trading snapshot,
 * and a market order with operation-status polling.
 *
 * Prerequisites:
 *   export EXNESS_API_KEY=exnsk-...
 *   export EXNESS_PRIVATE_KEY='<PEM or base64 seed>'
 *   export EXNESS_GATEWAY_URL='https://<gateway-host-from-dns-widget>'
 *
 * Run: after publishing/installing the package, compile with tsc or run
 * with a TS loader (e.g. `npx tsx examples/basic-usage.ts`).
 */
import { ExnessClient } from 'exness-api-client';

async function main(): Promise<void> {
  const client = new ExnessClient({
    apiKey: process.env.EXNESS_API_KEY!,
    privateKey: process.env.EXNESS_PRIVATE_KEY!,
    gatewayUrl: process.env.EXNESS_GATEWAY_URL!,
  });

  const accountId = process.argv[2] ?? '123456789';

  const details = await client.getAccountDetails(accountId);
  console.log('Account:', details.account_id, details.settings);

  const snapshot = await client.getTradingSnapshot(accountId);
  console.log(
    'Open positions:',
    snapshot.positions?.length ?? 0,
    'Open orders:',
    snapshot.orders?.length ?? 0,
  );

  const ack = await client.openPosition(accountId, {
    instrument: 'EURUSD',
    side: 'buy',
    volume: '0.01',
  });
  console.log('ACK:', ack.operation_id, ack.status);

  const status = await client.getOperationStatus(accountId, ack.operation_id!);
  console.log('Operation status:', status.status, status.error_message ?? '');
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
