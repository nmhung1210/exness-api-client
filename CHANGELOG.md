# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2025-12-03

### Added

- Initial release.
- Signed REST client (`ExnessClient`) for the Exness Trader API with Ed25519
  `EXN-*` request signing, automatic idempotency keys, and Gateway-based
  Access Point discovery with per-account caching.
- All documented operations: trading (orders, positions, snapshot, operation
  status), history (orders, deals), market data (candles), and configuration
  (account, instruments, conditions, limits).
- Realtime streams with automatic reconnection and resubscription:
  `EventsStream` (transactions, account state, instruments, HMR) and
  `TicksStream`.
- Zero runtime dependencies: built on Node.js `fetch`, `crypto`, and an
  embedded minimal RFC 6455 WebSocket client supporting signed handshakes.
- Full TypeScript types generated from the public OpenAPI specification.
- Typed errors (`ExnessApiError`, `ExnessWsError`) with stable public
  business error codes.
- Unit test suite (`node:test`) covering signing vectors, request execution,
  and the WebSocket protocol against an in-process test server.
- GitHub Actions CI (Node 18/20/22 matrix, typedoc build, `npm pack` check)
  and a tag-triggered npm release workflow with provenance.
