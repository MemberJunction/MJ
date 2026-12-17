/**
 * @fileoverview Fail-closed initial-provenance endpoint check for newly created `Inferred` `Proposed`
 * concepts inside {@link GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION} (Slice 4.2, Findings 418,
 * 453, 462).
 *
 * Allows a restricted non-Owner Content Pipeline caller with `Use` permission on a graph to attach
 * initial `SourcedFrom` edges (including multi-chunk ingestion of a single concept — Finding 453)
 * from a brand-new `Inferred` + `Proposed` concept created in the SAME server operation frame to
 * chunks/items the caller can read, while guaranteeing that NO pre-existing sourceless or hidden
 * concept can ever be attached to or revealed:
 * 1. Only active inside server-only `GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION` (masked at all
 *    client CRUD boundaries) bound to a valid authenticated `user` and `'MJ: Graph Edges'` carrying
 *    a non-empty server-generated `operationToken` on the `ServerOperationScopeFrame`.
 * 2. When `MJGraphConceptEntityServer.Save()` creates a new `Inferred` + `Proposed` concept inside
 *    the same `GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION` frame, it calls
 *    {@link RecordInitialProvenanceConceptCreation} to bind `concept.ID -> (operationToken, userId)`.
 * 3. `CheckInitialPipelineProvenanceSource` requires BOTH a matching `(concept.ID, operationToken)`
 *    registration with an exact authenticated user match (never passing when `user` is absent,
 *    Finding 462) AND DB verification (as system user) that the concept exists in `GraphID`, has
 *    `Origin === 'Inferred'` and `Status === 'Proposed'`, and had **0** pre-existing `SourcedFrom`
 *    edges before this operation token began attaching its initial provenance edges (Finding 453).
 * 4. Operation tokens are explicitly expired at run/transaction end via
 *    {@link ExpireInitialProvenanceOperationToken} (and via the global cleanup hook registered for
 *    decoupled callers like `EntityGraphOverlayStore`, Finding 462).
 * 5. Never skips checking `TargetRecordID` (the chunk/item) strictly as `user`.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    type IMetadataProvider,
    RunView,
    ServerOperationScopeManager,
    type UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
} from '@memberjunction/core';
import {
    GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
    type MJGraphConceptEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, GetGlobalObjectStore, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GLOBAL_KEY_INITIAL_PROV_TOKENS = '___MJ_INITIAL_PROVENANCE_CONCEPT_TOKENS___';
/** Global store key registering the token expiry callback for decoupled callers (Finding 462). */
export const GLOBAL_KEY_INITIAL_PROV_EXPIRE_FN = '___MJ_EXPIRE_INITIAL_PROVENANCE_TOKEN_FN___';
/** Global store key registering the first-edge-saved callback for decoupled callers (Finding 493). */
export const GLOBAL_KEY_INITIAL_PROV_MARK_SAVED_FN = '___MJ_MARK_INITIAL_PROVENANCE_FIRST_EDGE_SAVED_FN___';
const TOKEN_TTL_MS = 5 * 60 * 1000; // 5-minute TTL bounds in-flight concept-to-edge creation windows
const MAX_TOKEN_ENTRIES = 10_000; // FIFO upper bound preventing unbounded memory growth if frames fail before cleanup

interface RecordedConceptToken {
    readonly Token: string;
    readonly UserId: string;
    readonly RecordedAt: number;
    /** Set when `CheckInitialPipelineProvenanceSource` observes 0 pre-existing `SourcedFrom` edges in DB. */
    ZeroPreexistingChecked: boolean;
    /**
     * Becomes `true` ONLY after the first `SourcedFrom` edge for this `(conceptID, Token)` actually
     * saves via {@link MarkInitialProvenanceFirstEdgeSaved} (Finding 493), allowing additional
     * `SourcedFrom` edges for the same concept under the SAME `operationToken` (multi-chunk ingestion,
     * Finding 453). Never set prematurely during `ValidateAsync`.
     */
    HadZeroPreexistingSourcesVerified: boolean;
}

function getConceptTokenMap(): Map<string, RecordedConceptToken> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_INITIAL_PROV_TOKENS];
        if (existing instanceof Map) {
            return existing as Map<string, RecordedConceptToken>;
        }
        const created = new Map<string, RecordedConceptToken>();
        store[GLOBAL_KEY_INITIAL_PROV_TOKENS] = created;
        return created;
    }
    return new Map<string, RecordedConceptToken>();
}

function pruneExpiredTokens(map: Map<string, RecordedConceptToken>, now: number): void {
    if (map.size < 64) {
        return;
    }
    for (const [k, entry] of map) {
        if (now - entry.RecordedAt > TOKEN_TTL_MS) {
            map.delete(k);
        }
    }
    while (map.size > MAX_TOKEN_ENTRIES) {
        const firstKey = map.keys().next().value;
        if (firstKey === undefined) break;
        map.delete(firstKey);
    }
}

/**
 * Records that `conceptID` was just created inside the active
 * {@link GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION} authority frame (Finding 418).
 * Called by `MJGraphConceptEntityServer.Save()` immediately after inserting a brand-new
 * `Inferred` + `Proposed` concept. No-op when no matching frame with an `operationToken` is active.
 */
export function RecordInitialProvenanceConceptCreation(
    conceptID: string | null | undefined,
    user: UserInfo | undefined,
): void {
    if (!conceptID || !conceptID.trim() || !user?.ID || !user.ID.trim()) {
        return;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION],
        GRAPH_CONCEPTS_ENTITY,
        user,
    );
    const token = frame?.operationToken?.trim();
    if (!token) {
        return;
    }
    const now = Date.now();
    const map = getConceptTokenMap();
    pruneExpiredTokens(map, now);
    map.set(NormalizeUUID(conceptID), {
        Token: token,
        UserId: NormalizeUUID(user.ID),
        RecordedAt: now,
        ZeroPreexistingChecked: false,
        HadZeroPreexistingSourcesVerified: false,
    });
}

/**
 * Marks that the first `SourcedFrom` edge for `conceptID` actually saved/persisted under the active
 * {@link GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION} frame (Finding 493). Must be called ONLY after
 * `edgeEntity.Save()` returns `true` — never during `ValidateAsync` — so subsequent multi-chunk
 * `SourcedFrom` edges under the same `operationToken` succeed without letting a failed/aborted
 * validation prematurely flip the flag.
 */
export function MarkInitialProvenanceFirstEdgeSaved(
    conceptID: string | null | undefined,
    user: UserInfo | undefined,
): void {
    if (!conceptID || !conceptID.trim() || !user?.ID || !user.ID.trim()) {
        return;
    }
    const frame =
        ServerOperationScopeManager.Instance.GetActiveOperationFrame(
            [GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION],
            GRAPH_EDGES_ENTITY,
            user,
        ) ??
        ServerOperationScopeManager.Instance.GetActiveOperationFrame(
            [GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION],
            GRAPH_CONCEPTS_ENTITY,
            user,
        );
    const activeToken = frame?.operationToken?.trim();
    if (!activeToken) {
        return;
    }
    const recorded = getConceptTokenMap().get(NormalizeUUID(conceptID));
    if (
        recorded &&
        recorded.Token === activeToken &&
        UUIDsEqual(recorded.UserId, user.ID) &&
        Date.now() - recorded.RecordedAt <= TOKEN_TTL_MS &&
        recorded.ZeroPreexistingChecked
    ) {
        recorded.HadZeroPreexistingSourcesVerified = true;
    }
}

/**
 * Immediately expires all concept provenance registrations bound to `operationToken` (Finding 462).
 * Called when the owning concept-creation transaction or GraphStage item run completes.
 */
export function ExpireInitialProvenanceOperationToken(operationToken: string | null | undefined): void {
    const trimmed = operationToken?.trim();
    if (!trimmed) {
        return;
    }
    const map = getConceptTokenMap();
    for (const [conceptKey, entry] of map) {
        if (entry.Token === trimmed) {
            map.delete(conceptKey);
        }
    }
}

/** Clears all recorded initial-provenance concept creation tokens (for unit tests). */
export function ClearInitialProvenanceConceptTokens(): void {
    getConceptTokenMap().clear();
}

// Register decoupled hooks on the global object store so @memberjunction/content-pipeline
// can mark first-edge save and expire operation tokens without a direct dependency on core-entities-server.
(function registerGlobalProvenanceHooks(): void {
    const store = GetGlobalObjectStore();
    if (store) {
        store[GLOBAL_KEY_INITIAL_PROV_EXPIRE_FN] = ExpireInitialProvenanceOperationToken;
        store[GLOBAL_KEY_INITIAL_PROV_MARK_SAVED_FN] = MarkInitialProvenanceFirstEdgeSaved;
    }
})();

export interface InitialPipelineProvenanceInput {
    readonly IsSaved: boolean;
    readonly GraphID: string | null | undefined;
    readonly EdgeTypeName: string | null | undefined;
    readonly Origin: string | null | undefined;
    readonly Status: string | null | undefined;
    readonly SourceEntityID: string | null | undefined;
    readonly SourceRecordID: string | null | undefined;
}

/** True when this edge save is eligible for the narrow initial-provenance source concept check. */
export function IsInitialPipelineProvenanceEdge(
    input: InitialPipelineProvenanceInput,
    provider: IMetadataProvider,
    user: UserInfo | undefined,
): boolean {
    if (!user?.ID || input.IsSaved || input.Origin !== 'Inferred' || input.Status !== 'Proposed') {
        return false;
    }
    if (input.EdgeTypeName?.trim().toLowerCase() !== 'sourcedfrom') {
        return false;
    }
    if (!input.GraphID || !input.SourceEntityID || !input.SourceRecordID?.trim()) {
        return false;
    }
    const sourceEntity = provider.EntityByID(input.SourceEntityID);
    if (!sourceEntity || sourceEntity.Name !== GRAPH_CONCEPTS_ENTITY) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION],
        GRAPH_EDGES_ENTITY,
        user,
    );
    return Boolean(frame?.operationToken && frame.operationToken.trim().length > 0);
}

/**
 * Verifies BOTH that `input.SourceRecordID` was created in this exact authority frame (matching
 * `operationToken` + valid authenticated acting user, Findings 418 & 462) AND via the system user
 * that the source concept is a brand-new `Inferred` `Proposed` concept in `input.GraphID` that had
 * 0 pre-existing `SourcedFrom` edges before this token began attaching initial edges (allowing
 * multiple `SourcedFrom` edges for multi-chunk ingestion under the same token, Finding 453).
 * Fails closed on any error, missing user, or mismatch.
 */
export async function CheckInitialPipelineProvenanceSource(
    input: InitialPipelineProvenanceInput,
    provider: IMetadataProvider,
    user?: UserInfo,
): Promise<ValidationErrorInfo[]> {
    const recordID = input.SourceRecordID?.trim() ?? '';
    // Finding 462: require an authenticated user — never pass when user is absent.
    if (!user?.ID || user.ID.trim().length === 0) {
        return [refusal(recordID, `Endpoint record "${recordID}" in entity "${GRAPH_CONCEPTS_ENTITY}" does not exist or is not readable by the caller.`)];
    }

    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION],
        GRAPH_EDGES_ENTITY,
        user,
    );
    const activeToken = frame?.operationToken?.trim();
    if (!activeToken || !recordID) {
        return [refusal(recordID, `Endpoint record "${recordID}" in entity "${GRAPH_CONCEPTS_ENTITY}" does not exist or is not readable by the caller.`)];
    }

    const recorded = getConceptTokenMap().get(NormalizeUUID(recordID));
    const userMatches =
        recorded != null &&
        recorded.UserId.trim().length > 0 &&
        UUIDsEqual(recorded.UserId, user.ID);
    const tokenValid =
        recorded != null &&
        recorded.Token === activeToken &&
        userMatches &&
        Date.now() - recorded.RecordedAt <= TOKEN_TTL_MS;
    if (!tokenValid) {
        return [refusal(recordID, `Endpoint record "${recordID}" in entity "${GRAPH_CONCEPTS_ENTITY}" does not exist or is not readable by the caller.`)];
    }

    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser || !input.GraphID || !input.SourceEntityID) {
        return [refusal(recordID, `Endpoint record "${recordID}" in entity "${GRAPH_CONCEPTS_ENTITY}" could not be verified for initial provenance.`)];
    }

    const rv = RunView.FromMetadataProvider(provider);
    const conceptRes = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'Origin' | 'Status'>>(
        {
            EntityName: GRAPH_CONCEPTS_ENTITY,
            Fields: ['ID', 'GraphID', 'Origin', 'Status'],
            ExtraFilter: `[ID] = '${EscapeSQLString(recordID)}'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        systemUser,
    );
    if (!conceptRes.Success || !conceptRes.Results?.[0]) {
        return [refusal(recordID, `Endpoint record "${recordID}" in entity "${GRAPH_CONCEPTS_ENTITY}" does not exist or is not readable by the caller.`)];
    }
    const concept = conceptRes.Results[0];
    if (!UUIDsEqual(concept.GraphID, input.GraphID) || concept.Origin !== 'Inferred' || concept.Status !== 'Proposed') {
        return [refusal(recordID, `Endpoint record "${recordID}" in entity "${GRAPH_CONCEPTS_ENTITY}" is not a newly proposed Inferred concept in this graph.`)];
    }

    // Findings 453 & 493: verify 0 pre-existing SourcedFrom edges until the first edge has actually
    // persisted (marked via MarkInitialProvenanceFirstEdgeSaved after edgeEntity.Save() returns true).
    // Never flip HadZeroPreexistingSourcesVerified during ValidateAsync so a failed or aborted first
    // edge can never bypass the 0-preexisting-sources check on later attempts.
    if (!recorded.HadZeroPreexistingSourcesVerified) {
        const existingSourcesRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: GRAPH_EDGES_ENTITY,
                Fields: ['ID'],
                ExtraFilter:
                    `[SourceEntityID] = '${EscapeSQLString(input.SourceEntityID)}' ` +
                    `AND [SourceRecordID] = '${EscapeSQLString(recordID)}' ` +
                    `AND [EdgeType] = 'SourcedFrom'`,
                ResultType: 'count_only',
                BypassCache: true,
            },
            systemUser,
        );
        if (!existingSourcesRes.Success || existingSourcesRes.TotalRowCount > 0) {
            return [refusal(recordID, `Endpoint record "${recordID}" in entity "${GRAPH_CONCEPTS_ENTITY}" does not exist or is not readable by the caller.`)];
        }
        recorded.ZeroPreexistingChecked = true;
    }

    return [];
}

function refusal(recordID: string, message: string): ValidationErrorInfo {
    return new ValidationErrorInfo('SourceRecordID', message, recordID, ValidationErrorType.Failure);
}
