/**
 * @fileoverview Persisted & in-memory mint-snapshot types, LRU registry, and helper functions
 * for client-direct realtime credential refreshes.
 *
 * Extracted from `realtime-client-session-service.ts` to keep that module within its line budget.
 */

import {
    BaseRealtimeModel,
    REALTIME_RELAY_PATH,
    type AIAPIKey,
    type AICredentialScope,
    type ClientRealtimeCredentialRefreshResult,
    type JSONObject,
    type RealtimeOutputMode,
    type RealtimeSessionParams,
} from '@memberjunction/ai';
import type {
    MJAIAgentEntityExtended,
    RealtimeHostNarrowing,
    RealtimeToolPolicy,
} from '@memberjunction/ai-core-plus';
import { BaseSingleton, MJLruCache, NormalizeUUID } from '@memberjunction/global';

/**
 * The copy of a mint snapshot persisted on `MJ: AI Agent Sessions.Config_` under the server-protected
 * `realtimeMintSnapshot` key, so a credential refresh for a direct session can still succeed after the
 * request lands on another MJAPI instance or after a restart.
 */
export interface PersistedRealtimeMintSnapshot {
    coAgentID?: string;
    /** The agent the session was minted to voice. A refresh re-checks `CanRun` on it, never on the owner-editable `targetAgentID`. */
    targetAgentID?: string;
    modelID: string;
    vendorID?: string;
    modelVendorID?: string;
    driverClass: string;
    credentialScope: AICredentialScope;
    connectionMaxSeconds?: number;
    /** `'relay'` for a relay session: its session params stay on the instance that minted it. */
    transport?: 'relay';
    /** The session's config stays on the instance that minted it ({@link ClientRealtimeSessionConfig.ServerHeldConfig}). */
    serverHeld?: true;
    /** The params a re-mint needs. Absent from the persisted copy of a relay or server-held session. */
    sessionParams?: RealtimeSessionParams;
    /** The minted provider config. Persisted only for a driver whose refresh reads it. */
    existingSessionConfig?: JSONObject;
    /** Protected effective output modality locked at mint (refresh never widens `'listen-only'`). */
    outputMode?: RealtimeOutputMode;
    /** Protected effective tool policy locked at mint (refresh never widens `'read-only'`). */
    toolPolicy?: RealtimeToolPolicy;
    /** Protected host narrowing constraints locked at mint (re-applied identically on refresh). */
    hostNarrowing?: RealtimeHostNarrowing;
}

/**
 * The full mint snapshot, stored in {@link RealtimeMintSnapshotRegistry} on the instance that minted the session (or
 * re-minted it from the persisted copy), including `relayTicketId` for in-place relay lifetime extension.
 */
export interface InMemoryRealtimeMintSnapshot extends PersistedRealtimeMintSnapshot {
    sessionParams: RealtimeSessionParams;
    relayTicketId?: string;
    relayUrl?: string;
}

/** Input for {@link RealtimeClientSessionService.RefreshClientSessionCredential}. */
export interface RefreshClientSessionCredentialInput {
    AgentSessionID: string;
    CoAgent?: MJAIAgentEntityExtended;
    CoAgentID?: string;
    PersistedMintSnapshot?: PersistedRealtimeMintSnapshot;
    RemainingSessionSeconds?: number;
    AllowFreshReopen?: boolean;
    APIKeys?: AIAPIKey[];
}

/** Result of {@link RealtimeClientSessionService.RefreshClientSessionCredential}. */
export interface RefreshClientSessionCredentialResult {
    Success: boolean;
    /** Discriminator for the refreshed credential: `'token'` or `'relay'`. */
    Kind?: 'token' | 'relay';
    /** Typed discriminated-union refresh payload (`Kind: 'token' | 'relay'`). */
    Credential?: ClientRealtimeCredentialRefreshResult;
    EphemeralToken?: string;
    ExpiresAt?: string;
    RelayUrl?: string;
    SessionConfigJson?: string;
    /** Catalog timing re-stamped on a re-minted credential (the same rules as at mint). */
    ConnectionMaxSeconds?: number;
    SessionMaxSeconds?: number;
    ReconnectBufferSeconds?: number;
    TrustNativeResumption?: boolean;
    ErrorMessage?: string;
}

/** Bounds in-memory mint snapshots per MJAPI process so abandoned sessions cannot leak RAM. */
const MINT_SNAPSHOT_MAX_ENTRIES = 2000;
/** 4-hour TTL covers long live calls plus reconnect margins before auto-eviction. */
const MINT_SNAPSHOT_TTL_MS = 4 * 60 * 60 * 1000;

/**
 * Process-wide singleton registry of mint snapshots for active client-direct realtime sessions,
 * backed by `BaseSingleton` (`GetGlobalObjectStore()`) with bounded LRU/TTL eviction.
 */
export class RealtimeMintSnapshotRegistry extends BaseSingleton<RealtimeMintSnapshotRegistry> {
    private readonly _snapshots = new MJLruCache<string, InMemoryRealtimeMintSnapshot>({
        maxSize: MINT_SNAPSHOT_MAX_ENTRIES,
        ttlMs: MINT_SNAPSHOT_TTL_MS,
    });

    protected constructor() {
        super();
    }

    public static get Instance(): RealtimeMintSnapshotRegistry {
        return super.getInstance<RealtimeMintSnapshotRegistry>();
    }

    public Set(agentSessionID: string, snapshot: InMemoryRealtimeMintSnapshot): void {
        const key = NormalizeUUID(agentSessionID);
        if (!key) {
            return;
        }
        this._snapshots.Set(key, snapshot);
    }

    public Get(agentSessionID: string): InMemoryRealtimeMintSnapshot | undefined {
        const key = NormalizeUUID(agentSessionID);
        return key ? this._snapshots.Get(key) : undefined;
    }

    public Delete(agentSessionID: string): void {
        const key = NormalizeUUID(agentSessionID);
        if (key) {
            this._snapshots.Delete(key);
        }
    }

    public Clear(): void {
        this._snapshots.Clear();
    }
}

/**
 * Projects an in-memory mint snapshot down to the owner-readable persisted copy stored under
 * `MJ: AI Agent Sessions.Config_.realtimeMintSnapshot`.
 */
export function ToPersistedMintSnapshot(
    snapshot: InMemoryRealtimeMintSnapshot,
    model: BaseRealtimeModel
): PersistedRealtimeMintSnapshot {
    const routing: PersistedRealtimeMintSnapshot = {
        coAgentID: snapshot.coAgentID,
        targetAgentID: snapshot.targetAgentID,
        modelID: snapshot.modelID,
        vendorID: snapshot.vendorID,
        modelVendorID: snapshot.modelVendorID,
        driverClass: snapshot.driverClass,
        credentialScope: snapshot.credentialScope,
        connectionMaxSeconds: snapshot.connectionMaxSeconds,
        ...(snapshot.outputMode ? { outputMode: snapshot.outputMode } : {}),
        ...(snapshot.toolPolicy ? { toolPolicy: snapshot.toolPolicy } : {}),
        ...(snapshot.hostNarrowing ? { hostNarrowing: snapshot.hostNarrowing } : {}),
    };
    if (snapshot.transport === 'relay') {
        return { ...routing, transport: 'relay' };
    }
    if (snapshot.serverHeld) {
        return { ...routing, serverHeld: true };
    }
    // Check the prototype chain rather than the instance property, because BaseModel's constructor
    // installs an own-property L0 privacy-guard wrapper around RefreshClientSessionCredential on
    // every instance even when the subclass inherits BaseRealtimeModel's default implementation.
    const proto = Object.getPrototypeOf(model) as Partial<BaseRealtimeModel> | null;
    const refreshReadsSessionConfig =
        proto?.RefreshClientSessionCredential !== BaseRealtimeModel.prototype.RefreshClientSessionCredential;
    return {
        ...routing,
        sessionParams: snapshot.sessionParams,
        ...(refreshReadsSessionConfig && snapshot.existingSessionConfig
            ? { existingSessionConfig: snapshot.existingSessionConfig }
            : {}),
    };
}

/** Returns `'relay'` or `'server-held'` when only the minting instance holds the session's params; else `null`. */
export function InstanceBoundMintSnapshotKind(
    candidate: unknown
): 'relay' | 'server-held' | null {
    if (typeof candidate !== 'object' || candidate === null) {
        return null;
    }
    const snapshot = candidate as Partial<PersistedRealtimeMintSnapshot>;
    if (snapshot.transport === 'relay') {
        return 'relay';
    }
    return snapshot.serverHeld === true ? 'server-held' : null;
}

/** Extracts the relay ticket ID segment from a server-built MJAPI relay WebSocket URL. */
export function ExtractRelayTicketId(relayUrl: string | undefined): string | undefined {
    if (!relayUrl) {
        return undefined;
    }
    const marker = `${REALTIME_RELAY_PATH}/`;
    const idx = relayUrl.indexOf(marker);
    if (idx < 0) {
        return undefined;
    }
    const tail = relayUrl.slice(idx + marker.length);
    const slash = tail.indexOf('/');
    const raw = slash >= 0 ? tail.slice(0, slash) : tail;
    try {
        return decodeURIComponent(raw) || undefined;
    } catch {
        return raw || undefined;
    }
}
