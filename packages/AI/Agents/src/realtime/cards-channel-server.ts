/**
 * @fileoverview Server-side channel plugin for the Two-Level `Cards` realtime channel (`Cards`).
 *
 * Guards every persisted card state save ({@link CardsChannelServer.ValidateState} /
 * {@link CardsChannelServer.OnChannelStateSave}) and provides the live link-verification
 * primitive ({@link ValidateRealtimeCardEntityLinks}) used by MJServer's
 * `ValidateRealtimeCardLinks` GraphQL query.
 *
 * Security boundary (anti-prompt-injection & anti-hallucinated-UUID):
 * Every `EntityLink` (and every `'open-entity'` `ProposedAction`) MUST pass all four checks
 * as the session's `contextUser`:
 *  1. `provider.EntityByName(entityName)` resolves to a known entity,
 *  2. `entityInfo.GetUserPermisions(contextUser).CanRead` is `true`,
 *  3. `RealtimeSessionProvenanceRegistry` confirms `(entityInfo.Name, recordID)` was touched
 *     by verified tool/delegation/app-context activity in this session,
 *  4. A live `RunView` (selecting PK fields only, `MaxRows: 1`, `ResultType: 'simple'`) executed
 *     **as `contextUser`** proves RLS and record existence permit read access to `recordID`.
 *
 * Links failing any check are stamped `Verified: false` on live verification and stripped
 * completely from persisted state inside {@link CardsChannelServer.ValidateState}.
 *
 * @module @memberjunction/ai-agents
 */

import { BaseRealtimeChannelServer, RealtimeChannelCloseReason } from '@memberjunction/ai';
import {
    ApplyCardLinkVerifications,
    CARDS_CHANNEL_KEY,
    CARDS_CHANNEL_SERVER_PLUGIN_CLASS,
    CanonicalCardEntityLinkKey,
    ExtractCardEntityLinks,
    NormalizeCardsChannelState,
    type CardsChannelState,
    type RealtimeCardLinkReference,
    type RealtimeCardLinkVerificationResult,
} from '@memberjunction/ai-core-plus';
import {
    CompositeKey,
    LogError,
    RunView,
    type EntityInfo,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import type { IRealtimeChannelServerDataAware } from './realtime-channel-server-data-context';
import { RealtimeSessionProvenanceRegistry } from './realtime-session-provenance';

/** Options controlling {@link ValidateRealtimeCardEntityLinks}. */
export interface ValidateRealtimeCardLinksOptions {
    /**
     * Whether each link must appear in {@link RealtimeSessionProvenanceRegistry} for the session.
     * Defaults to `true` (fail-closed against hallucinated/injected UUIDs).
     */
    RequireProvenance?: boolean;
    /** Optional provenance registry override (defaults to singleton {@link RealtimeSessionProvenanceRegistry.Instance}). */
    ProvenanceRegistry?: RealtimeSessionProvenanceRegistry;
}

/**
 * Verifies a batch of `(EntityName, RecordID)` card links against `EntityByName`, `CanRead`,
 * session provenance, and live RLS `RunView` executed as `contextUser`.
 * Never throws — malformed keys or provider errors fail closed (`Verified: false`).
 */
export async function ValidateRealtimeCardEntityLinks(
    links: ReadonlyArray<RealtimeCardLinkReference>,
    agentSessionID: string,
    contextUser: UserInfo | null | undefined,
    provider: IMetadataProvider | null | undefined,
    options: ValidateRealtimeCardLinksOptions = {},
): Promise<RealtimeCardLinkVerificationResult[]> {
    if (links.length === 0) {
        return [];
    }
    const requireProvenance = options.RequireProvenance ?? true;
    const registry = options.ProvenanceRegistry ?? RealtimeSessionProvenanceRegistry.Instance;
    const results: RealtimeCardLinkVerificationResult[] = [];
    const seenCache = new Map<string, RealtimeCardLinkVerificationResult>();

    for (const link of links) {
        const entityName = link.EntityName?.trim() ?? '';
        const recordID = link.RecordID?.trim() ?? '';
        const cacheKey = CanonicalCardEntityLinkKey(entityName, recordID);
        const cached = seenCache.get(cacheKey);
        if (cached) {
            results.push({ ...cached, EntityName: entityName, RecordID: recordID });
            continue;
        }
        const outcome = await verifySingleEntityLink(
            entityName,
            recordID,
            agentSessionID,
            contextUser,
            provider,
            requireProvenance,
            registry,
        );
        seenCache.set(cacheKey, outcome);
        results.push(outcome);
    }

    return results;
}

/** Verifies one `(EntityName, RecordID)` reference fail-closed. */
async function verifySingleEntityLink(
    entityName: string,
    recordID: string,
    agentSessionID: string,
    contextUser: UserInfo | null | undefined,
    provider: IMetadataProvider | null | undefined,
    requireProvenance: boolean,
    registry: RealtimeSessionProvenanceRegistry,
): Promise<RealtimeCardLinkVerificationResult> {
    if (!entityName || !recordID) {
        return { EntityName: entityName, RecordID: recordID, Verified: false, Reason: 'missing-link-fields' };
    }
    if (!contextUser || !provider) {
        return { EntityName: entityName, RecordID: recordID, Verified: false, Reason: 'missing-data-context' };
    }

    const entityInfo = provider.EntityByName(entityName);
    if (!entityInfo) {
        return { EntityName: entityName, RecordID: recordID, Verified: false, Reason: 'unknown-entity' };
    }

    const permissions = entityInfo.GetUserPermisions(contextUser);
    if (!permissions.CanRead) {
        return { EntityName: entityInfo.Name, RecordID: recordID, Verified: false, Reason: 'no-read-permission' };
    }

    if (requireProvenance && !hasMatchingProvenance(registry, agentSessionID, entityInfo, entityName, recordID)) {
        return { EntityName: entityInfo.Name, RecordID: recordID, Verified: false, Reason: 'no-session-provenance' };
    }

    const rlsReadable = await checkLiveRlsRead(entityInfo, recordID, contextUser, provider);
    if (!rlsReadable) {
        return { EntityName: entityInfo.Name, RecordID: recordID, Verified: false, Reason: 'rls-or-not-found' };
    }

    return { EntityName: entityInfo.Name, RecordID: recordID, Verified: true };
}

/** Checks provenance against both the resolved canonical entity name and caller-supplied name. */
function hasMatchingProvenance(
    registry: RealtimeSessionProvenanceRegistry,
    agentSessionID: string,
    entityInfo: EntityInfo,
    rawEntityName: string,
    recordID: string,
): boolean {
    return (
        registry.HasProvenance(agentSessionID, entityInfo.Name, recordID) ||
        registry.HasProvenance(agentSessionID, rawEntityName, recordID)
    );
}

/** Executes a live PK-only RLS `RunView` as `contextUser` to prove the user can read the target record. */
async function checkLiveRlsRead(
    entityInfo: EntityInfo,
    recordID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    try {
        const primaryKeys = entityInfo.PrimaryKeys;
        if (!primaryKeys || primaryKeys.length === 0) {
            return false;
        }
        const key = CompositeKey.FromURLSegment(entityInfo, recordID);
        if (!key.HasValue) {
            return false;
        }
        const whereClause = key.ToWhereClause();
        if (!whereClause || whereClause.trim().length === 0) {
            return false;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const result = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: entityInfo.Name,
                ExtraFilter: whereClause,
                Fields: primaryKeys.map((pk) => pk.Name),
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );
        return result.Success && Array.isArray(result.Results) && result.Results.length > 0;
    } catch (error) {
        LogError(
            `[CardsChannelServer] Live RLS verification failed for '${entityInfo.Name}' / '${recordID}': ` +
                `${error instanceof Error ? error.message : String(error)}`,
        );
        return false;
    }
}

/**
 * Server-side plugin for the `Cards` realtime channel.
 * Implements {@link IRealtimeChannelServerDataAware} so `RealtimeChannelServerHost` supplies the
 * session's `contextUser` and `provider` at session start.
 */
@RegisterClass(BaseRealtimeChannelServer, CARDS_CHANNEL_SERVER_PLUGIN_CLASS)
export class CardsChannelServer extends BaseRealtimeChannelServer implements IRealtimeChannelServerDataAware {
    private contextUser: UserInfo | null = null;
    private provider: IMetadataProvider | null = null;

    public get ChannelName(): string {
        return CARDS_CHANNEL_KEY;
    }

    /** Captures the authenticated session's `contextUser` and request-scoped `provider`. */
    public SetSessionDataContext(contextUser: UserInfo, provider: IMetadataProvider): void {
        this.contextUser = contextUser;
        this.provider = provider;
    }

    /**
     * Live link-verification helper usable by server resolvers and tests for this session.
     * Verifies every `(EntityName, RecordID)` against `EntityByName`, `CanRead`, session provenance,
     * and live RLS `RunView` as `contextUser`.
     */
    public async VerifyLinks(
        links: ReadonlyArray<RealtimeCardLinkReference>,
        options: ValidateRealtimeCardLinksOptions = {},
    ): Promise<RealtimeCardLinkVerificationResult[]> {
        const sessionID = this.Context?.AgentSessionID ?? '';
        return ValidateRealtimeCardEntityLinks(links, sessionID, this.contextUser, this.provider, options);
    }

    /**
     * Validates a serialized `CardsChannelState` JSON payload, stripping any unverified `EntityLink`s
     * and unverified `'open-entity'` `ProposedActions` before persistence.
     * Returns `{ Valid, CanonicalJson, State }` so both `OnChannelStateSave` and unit tests can
     * inspect the sanitized output directly.
     */
    public async ValidateState(
        stateJson: string,
        options: ValidateRealtimeCardLinksOptions = {},
    ): Promise<{ Valid: boolean; CanonicalJson: string | null; State: CardsChannelState | null }> {
        let parsed: unknown;
        try {
            parsed = JSON.parse(stateJson);
        } catch {
            this.logInvalidState('is not valid JSON');
            return { Valid: false, CanonicalJson: null, State: null };
        }
        const normalized = NormalizeCardsChannelState(parsed);
        if (!normalized) {
            this.logInvalidState('is not a valid CardsChannelState object');
            return { Valid: false, CanonicalJson: null, State: null };
        }

        const allLinks = this.collectStateLinks(normalized);
        const verificationMap = new Map<string, boolean>();
        if (allLinks.length > 0) {
            const outcomes = await this.VerifyLinks(allLinks, options);
            for (const outcome of outcomes) {
                verificationMap.set(CanonicalCardEntityLinkKey(outcome.EntityName, outcome.RecordID), outcome.Verified);
            }
            // Also index by the original caller-supplied EntityName casing so ApplyCardLinkVerifications matches.
            for (let i = 0; i < allLinks.length && i < outcomes.length; i++) {
                const raw = allLinks[i];
                verificationMap.set(CanonicalCardEntityLinkKey(raw.EntityName, raw.RecordID), outcomes[i].Verified);
            }
        }

        const sanitizedState = ApplyCardLinkVerifications(normalized, verificationMap, true);
        return {
            Valid: true,
            CanonicalJson: JSON.stringify(sanitizedState),
            State: sanitizedState,
        };
    }

    /** Hook invoked by `RealtimeChannelServerHost` pre-persistence on `SaveSessionChannelState`. */
    public override async OnChannelStateSave(stateJson: string): Promise<string | null> {
        const validated = await this.ValidateState(stateJson);
        if (!validated.Valid || !validated.CanonicalJson) {
            return null;
        }
        return validated.CanonicalJson === stateJson ? null : validated.CanonicalJson;
    }

    /** Releases session-scoped provenance once the session closes. */
    public override async OnSessionClosed(_closeReason: RealtimeChannelCloseReason | null): Promise<void> {
        // Keep provenance until Dispose() so the post-close debounced state save can still verify links!
    }

    /** Releases session-scoped provenance and data-context references on plugin disposal. */
    public override Dispose(): void {
        const sessionID = this.Context?.AgentSessionID;
        if (sessionID) {
            RealtimeSessionProvenanceRegistry.Instance.ClearSession(sessionID);
        }
        this.contextUser = null;
        this.provider = null;
        super.Dispose();
    }

    private collectStateLinks(state: CardsChannelState): RealtimeCardLinkReference[] {
        const links: RealtimeCardLinkReference[] = [];
        const seen = new Set<string>();
        for (const card of state.Cards) {
            for (const ref of ExtractCardEntityLinks(card)) {
                const key = CanonicalCardEntityLinkKey(ref.EntityName, ref.RecordID);
                if (!seen.has(key)) {
                    seen.add(key);
                    links.push(ref);
                }
            }
        }
        return links;
    }

    private logInvalidState(problem: string): void {
        const sessionID = this.Context?.AgentSessionID ?? 'unknown';
        LogError(`[CardsChannelServer] Cards state save for session ${sessionID} ${problem}.`);
    }
}

/**
 * Tree-shaking prevention for {@link CardsChannelServer}'s `@RegisterClass` registration.
 * Called from MJServer's `agentSessions/index.ts` alongside sibling server channel loaders.
 */
export function LoadCardsChannelServer(): void {
    // no-op — static reference ensures bundlers keep the @RegisterClass decorator
}
