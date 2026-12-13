/**
 * Shared WebSocket timing constants and connection state type used by both
 * `GraphQLDataProvider` (main thread) and `SharedTabKernelHost` (SharedWorker).
 *
 * Kept in a zero-dependency leaf module so the lightweight `@memberjunction/graphql-dataprovider/worker`
 * subpath never pulls in `GraphQLDataProvider`, `@memberjunction/core-entities`, or AI packages.
 */

/** Connection state of the GraphQL WebSocket client. */
export type SocketConnectionState = 'connected' | 'disconnected' | 'unknown';

/** Interval between WebSocket keep-alive pings (10s) to detect half-open connections. */
export const WS_KEEPALIVE_MS = 10_000;

/** Maximum wait (10s) for a pong reply before forcing a half-open socket recycle. */
export const WS_PONG_TIMEOUT_MS = 10_000;

/** Maximum wait (10s) for `connection_ack` after WebSocket open before failing the handshake. */
export const WS_CONNECTION_ACK_TIMEOUT_MS = 10_000;
