/**
 * Lean SharedWorker entry point (`@memberjunction/graphql-dataprovider/worker`).
 *
 * Intentionally exports ONLY the browser SharedWorker kernel host, IndexedDB/memory storage,
 * and wire protocol helpers — zero `@memberjunction/core`, `@memberjunction/core-entities`,
 * `@memberjunction/ai-*`, `graphql-request`, or `rxjs` runtime imports — shrinking the built
 * `SharedTabKernel` worker bundle from ~5.74 MB down to <200 KB.
 */
export {
    SharedTabKernelHost,
    ComputeKernelContentDigest,
    StartSharedTabKernelWorker,
} from './SharedTabKernelHost';

export {
    BrowserStorageProviderBase,
    BrowserIndexedDBStorageProvider,
} from './storage-providers';

export {
    WS_KEEPALIVE_MS,
    WS_PONG_TIMEOUT_MS,
    WS_CONNECTION_ACK_TIMEOUT_MS,
} from './wsConstants';
export type { SocketConnectionState } from './wsConstants';

export {
    WrapNativeMessagePortForKernel,
    WrapNativeSharedWorkerForKernel,
    WrapNativeSharedWorkerGlobalScope,
    WrapGraphQLWsClient,
    AttachTabPortMessageListener,
    CloneKernelValue,
    CanonicalizeKernelRequestKey,
    IsLegacyTabInvalidationMessage,
} from './SharedTabKernelProtocol';
export type {
    KernelPortMessageEventLike,
    TabPortLike,
    TabKernelWorkerLike,
    SharedWorkerConnectEventLike,
    SharedWorkerGlobalScopeLike,
    KernelWsSink,
    KernelWsSubscribePayload,
    KernelWsClientConfig,
    KernelWsClientLike,
    SharedTabKernelEnvironment,
    SharedTabKernelHostOptions,
    SharedTabKernelStats,
    KernelSubscriptionKind,
    KernelStorageOperation,
    KernelClientToHostMessage,
    KernelHostToClientMessage,
} from './SharedTabKernelProtocol';
