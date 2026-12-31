/**
 * @fileoverview Token state shared by every TokenManager in the process.
 *
 * @module @memberjunction/ai-mcp-client/oauth/TokenManagerState
 */

import { IMetadataProvider } from '@memberjunction/core';
import { BaseSingleton, NormalizeUUID } from '@memberjunction/global';
import type { OAuthTokenSet, TokenRefreshResult } from './types.js';

/**
 * Locks, epochs and cached tokens shared by every TokenManager in this process. All maps are keyed by
 * {@link StateKey}, so connections of different databases stay apart. Other server processes have their own state.
 */
export class TokenManagerState extends BaseSingleton<TokenManagerState> {
    /** Refresh that runs now, per connection */
    public readonly RefreshLocks: Map<string, Promise<TokenRefreshResult>> = new Map();

    /** Monotonic per-connection state epoch incremented on token store and revocation */
    public readonly ConnectionEpochs: Map<string, number> = new Map();

    /** Monotonic per-connection revocation epoch incremented when credentials are revoked */
    public readonly RevocationEpochs: Map<string, number> = new Map();

    /** Count of active revocation operations per connection */
    public readonly ActiveRevocations: Map<string, number> = new Map();

    /** Wake callbacks for pending retry backoff delays per connection */
    public readonly RetryWakeups: Map<string, Set<() => void>> = new Map();

    /** Token cache, keyed by connection and user, so a hit for one user never skips another user's own lookup */
    public readonly TokenCache: Map<string, OAuthTokenSet> = new Map();

    /** Database keys of providers that have no connection string */
    private readonly providerKeys: WeakMap<IMetadataProvider, string> = new WeakMap();
    private providerKeyCount = 0;

    public constructor() {
        super();
    }

    public static get Instance(): TokenManagerState {
        return TokenManagerState.getInstance<TokenManagerState>();
    }

    /** The key of a connection in the database that `provider` is connected to. */
    public StateKey(connectionId: string, provider: IMetadataProvider | undefined): string {
        return `${this.databaseKey(provider)}|${NormalizeUUID(connectionId)}`;
    }

    private databaseKey(provider: IMetadataProvider | undefined): string {
        if (!provider) {
            return '';
        }
        const connection = this.connectionString(provider);
        if (connection) {
            return connection;
        }
        let key = this.providerKeys.get(provider);
        if (!key) {
            key = `provider-${++this.providerKeyCount}`;
            this.providerKeys.set(provider, key);
        }
        return key;
    }

    /** The provider's connection string, or an empty string when it has none or is not connected yet. */
    private connectionString(provider: IMetadataProvider): string {
        try {
            return provider.InstanceConnectionString ?? '';
        } catch {
            return '';
        }
    }
}
