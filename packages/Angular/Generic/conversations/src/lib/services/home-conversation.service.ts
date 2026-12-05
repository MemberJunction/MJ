import { Injectable } from '@angular/core';
import { IMetadataProvider, Metadata, RunView, UserInfo } from '@memberjunction/core';
import { GraphQLConversationClient, GraphQLDataProvider, type HomeConversationResult } from '@memberjunction/graphql-dataprovider';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { BehaviorSubject, Observable } from 'rxjs';

/** Summary of the agent whose home thread a given conversation serves as. */
export interface HomeConversationAgentInfo {
    readonly AgentID: string;
    readonly AgentName: string;
}

interface PolicyHomePointerRow {
    AgentID: string;
    HomeConversationID: string | null;
}

/**
 * Tracks the authenticated user's per-agent durable home conversation pointers
 * (`MJ: AI Agent User Policies.HomeConversationID`) and proxies server-serialized
 * `ResolveOrCreateHomeConversation` / `SetHomeConversation` calls via `GraphQLConversationClient`.
 */
@Injectable({ providedIn: 'root' })
export class HomeConversationService {
    /** Optional provider override for multi-provider browser hosts; falls back to `Metadata.Provider`. */
    public Provider?: IMetadataProvider;

    private readonly _homeByAgentId$ = new BehaviorSubject<ReadonlyMap<string, string>>(new Map());
    private _agentIdByHomeConvId = new Map<string, string>();
    private _loadedForUserId: string | null = null;
    private _inFlightLoad: Promise<void> | null = null;

    /** Observable map of normalized `AgentID -> ConversationID` for the active user. */
    public get HomeByAgentId$(): Observable<ReadonlyMap<string, string>> {
        return this._homeByAgentId$.asObservable();
    }

    /** Current snapshot map of normalized `AgentID -> ConversationID`. */
    public get HomeByAgentId(): ReadonlyMap<string, string> {
        return this._homeByAgentId$.value;
    }

    /**
     * Loads the current user's non-null `HomeConversationID` pointers from `MJ: AI Agent User Policies`.
     * Safe to call repeatedly; deduplicates per user unless `forceRefresh` is true.
     */
    public async LoadUserHomeConversations(
        currentUser: UserInfo | null | undefined,
        forceRefresh: boolean = false
    ): Promise<void> {
        if (!currentUser?.ID) {
            return;
        }
        const normalizedUserId = NormalizeUUID(currentUser.ID);
        if (!forceRefresh && this._loadedForUserId === normalizedUserId) {
            return;
        }
        if (this._inFlightLoad) {
            return this._inFlightLoad;
        }

        let loadPromise: Promise<void> | null = null;
        loadPromise = (async () => {
            try {
                const provider = this.Provider ?? Metadata.Provider;
                if (!provider) {
                    return;
                }
                const rv = RunView.FromMetadataProvider(provider);
                const res = await rv.RunView<PolicyHomePointerRow>({
                    EntityName: 'MJ: AI Agent User Policies',
                    ExtraFilter: `UserID='${currentUser.ID}' AND HomeConversationID IS NOT NULL`,
                    Fields: ['AgentID', 'HomeConversationID'],
                    ResultType: 'simple',
                }, currentUser);

                if (res.Success && Array.isArray(res.Results)) {
                    const next = new Map<string, string>();
                    const reverse = new Map<string, string>();
                    for (const row of res.Results) {
                        if (row.AgentID && row.HomeConversationID) {
                            const normAgent = NormalizeUUID(row.AgentID);
                            next.set(normAgent, row.HomeConversationID);
                            reverse.set(NormalizeUUID(row.HomeConversationID), normAgent);
                        }
                    }
                    this._loadedForUserId = normalizedUserId;
                    this._agentIdByHomeConvId = reverse;
                    this._homeByAgentId$.next(next);
                }
            } catch {
                // Non-fatal: UI degrades gracefully when policy table isn't accessible.
            } finally {
                if (this._inFlightLoad === loadPromise) {
                    this._inFlightLoad = null;
                }
            }
        })();

        this._inFlightLoad = loadPromise;
        return loadPromise;
    }

    /** Returns the configured home conversation ID for `agentId`, or null. */
    public GetHomeConversationIdForAgent(agentId: string | null | undefined): string | null {
        if (!agentId) {
            return null;
        }
        return this._homeByAgentId$.value.get(NormalizeUUID(agentId)) ?? null;
    }

    /**
     * If `conversationId` is the current user's home conversation for an agent, returns
     * that agent's ID and display name; otherwise returns null.
     */
    public GetHomeAgentForConversation(
        conversationId: string | null | undefined
    ): HomeConversationAgentInfo | null {
        if (!conversationId) {
            return null;
        }
        const normAgentId = this._agentIdByHomeConvId.get(NormalizeUUID(conversationId));
        if (!normAgentId) {
            return null;
        }
        const agent = AIEngineBase.Instance.GetAgentByID(normAgentId);
        return {
            AgentID: agent?.ID ?? normAgentId,
            AgentName: agent?.Name?.trim() || 'Agent',
        };
    }

    /** True when `conversationId` is the home conversation for `agentId`. */
    public IsHomeConversationForAgent(
        conversationId: string | null | undefined,
        agentId: string | null | undefined
    ): boolean {
        if (!conversationId || !agentId) {
            return false;
        }
        const homeId = this.GetHomeConversationIdForAgent(agentId);
        return homeId != null && UUIDsEqual(homeId, conversationId);
    }

    /**
     * Resolves (or lazily creates on the server) the authenticated user's durable home
     * conversation for `agentId`. Updates local reactive state immediately on success.
     */
    public async ResolveOrCreateHomeConversation(
        agentId: string,
        environmentId?: string | null,
        conversationName?: string | null
    ): Promise<HomeConversationResult> {
        const client = this.createClient();
        if (!client) {
            return {
                Success: false,
                Message: 'GraphQL data provider is unavailable.',
                ConversationID: null,
                AgentID: agentId,
                Created: false,
            };
        }
        const res = await client.ResolveOrCreateHomeConversation(agentId, environmentId, conversationName);
        if (res.Success && res.ConversationID) {
            this.updateLocalPointer(agentId, res.ConversationID);
        }
        return res;
    }

    /**
     * Sets (or clears when `conversationId` is null) the authenticated user's home
     * conversation pointer for `agentId`. Redirects future activity only.
     */
    public async SetHomeConversation(
        agentId: string,
        conversationId: string | null
    ): Promise<HomeConversationResult> {
        const client = this.createClient();
        if (!client) {
            return {
                Success: false,
                Message: 'GraphQL data provider is unavailable.',
                ConversationID: null,
                AgentID: agentId,
            };
        }
        const res = await client.SetHomeConversation(agentId, conversationId);
        if (res.Success) {
            this.updateLocalPointer(agentId, res.ConversationID ?? null);
        }
        return res;
    }

    /** Resets cached pointers (e.g., on user sign-out or test teardown). */
    public Clear(): void {
        this._loadedForUserId = null;
        this._agentIdByHomeConvId = new Map();
        this._homeByAgentId$.next(new Map());
    }

    private updateLocalPointer(agentId: string, conversationId: string | null): void {
        const next = new Map(this._homeByAgentId$.value);
        const key = NormalizeUUID(agentId);
        const prevConvId = next.get(key);
        if (prevConvId) {
            this._agentIdByHomeConvId.delete(NormalizeUUID(prevConvId));
        }
        if (conversationId) {
            next.set(key, conversationId);
            this._agentIdByHomeConvId.set(NormalizeUUID(conversationId), key);
        } else {
            next.delete(key);
        }
        this._homeByAgentId$.next(next);
    }

    private createClient(): GraphQLConversationClient | null {
        const provider = this.Provider ?? Metadata.Provider;
        if (provider instanceof GraphQLDataProvider) {
            return new GraphQLConversationClient(provider);
        }
        return null;
    }
}
