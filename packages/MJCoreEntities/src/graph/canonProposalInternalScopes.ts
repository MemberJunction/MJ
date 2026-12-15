/**
 * @fileoverview Package-internal nonce-backed server operation scopes for Canon proposal creation
 * (Findings 695, 698, 706, 708 & 709).
 *
 * Security model (Finding 709): this is **server-code trust** (not a hard module-boundary wall,
 * because `package.json` exports `./dist/*` to in-process server packages). Concurrency isolation
 * relies on `ServerOperationScopeManager`, for which `@memberjunction/generic-database-provider`
 * installs `NodeAsyncServerOperationScopeTracker` (`AsyncLocalStorage`) at module load time on
 * every server host (MJAPI, MJCLI, integration runner, and background workers).
 *
 * @module @memberjunction/core-entities
 */

import { ServerOperationScopeManager } from '@memberjunction/core';
import { GetGlobalObjectStore, UUIDsEqual } from '@memberjunction/global';

const PROPOSAL_LEDGER_ENTITY_NAME = 'MJ: AI Agent Learning Cycle Proposals';

/** Single source of truth for the seeded D43 source-retraction review request type ID (Finding 708). */
export const INTERNAL_SOURCE_RETRACTION_REQUEST_TYPE_ID = '2ECB140B-1350-4F25-9E16-FA58F65AB7F9';

/**
 * Server-only `ResponseSchema` marker stamped onto the frozen, server-created `MJ: AI Agent Requests`
 * row linked to a `DomainProposalWriter` proposal (Findings 698 & 706). Clients cannot set it on
 * create (`MJAIAgentRequestEntityServer` Finding 541 + `StampServerCreatedCanonGovernanceSchema`
 * strips caller values) and cannot mutate `ResponseSchema` after create (`CANON_GOVERNANCE_FROZEN_FIELDS`).
 */
export const INTERNAL_DOMAIN_WRITER_VERIFIED_SCHEMA_KEY = 'canonDomainWriterVerified';

const SOURCE_RETRACTION_SCOPE_KEY = '__MJ_INTERNAL_CANON_SOURCE_RETRACTION_PROPOSAL__';
const DOMAIN_WRITER_SCOPE_KEY = '__MJ_INTERNAL_CANON_DOMAIN_PROPOSAL_WRITER__';
const BACKED_TAXONOMY_RATIFICATION_SCOPE_KEY = '__MJ_INTERNAL_CANON_BACKED_TAXONOMY_RATIFICATION__';
const VERIFIED_NON_TAXONOMY_EDGE_SET_SCOPE_KEY = '__MJ_INTERNAL_CANON_VERIFIED_NON_TAXONOMY_EDGE_SET__';
const CONCEPT_ENTITY_NAME = 'MJ: Graph Concepts';
const EDGE_ENTITY_NAME = 'MJ: Graph Edges';
const GLOBAL_KEY_INTERNAL_PROPOSAL_NONCES = '___MJ_CANON_INTERNAL_PROPOSAL_SCOPES___';
const GLOBAL_KEY_EXTRACTION_READ_MEMO_STORE = '___MJ_CANON_EXTRACTION_READ_MEMO_STORE___';

interface InternalScopeRecord {
    readonly kind: 'sourceRetraction' | 'domainWriter' | 'backedTaxonomyRatification' | 'verifiedNonTaxonomyEdgeSet';
    readonly targetId: string;
    readonly edgeIdsLower?: ReadonlySet<string>;
}

let internalScopeNonceCounter = 0;

function getInternalScopeRegistry(): Map<string, InternalScopeRecord> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_INTERNAL_PROPOSAL_NONCES];
        if (existing instanceof Map) {
            return existing as Map<string, InternalScopeRecord>;
        }
        const created = new Map<string, InternalScopeRecord>();
        store[GLOBAL_KEY_INTERNAL_PROPOSAL_NONCES] = created;
        return created;
    }
    return new Map<string, InternalScopeRecord>();
}

async function runWithInternalScope<T>(
    scopeKey: string,
    kind: InternalScopeRecord['kind'],
    targetId: string,
    userId: string,
    fn: () => Promise<T>,
): Promise<T> {
    const nonce = `canon-${kind}-${++internalScopeNonceCounter}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const registry = getInternalScopeRegistry();
    registry.set(nonce, { kind, targetId });
    try {
        return await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: scopeKey,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY_NAME],
                userId,
                operationToken: nonce,
                targetRecordId: targetId,
            },
            fn,
        );
    } finally {
        registry.delete(nonce);
    }
}

function isInternalScopeActive(
    scopeKey: string,
    kind: InternalScopeRecord['kind'],
    targetId: string | null | undefined,
): boolean {
    if (!targetId?.trim()) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [scopeKey],
        PROPOSAL_LEDGER_ENTITY_NAME,
    );
    if (!frame || frame.source !== 'ServerEngine' || !frame.operationToken) {
        return false;
    }
    const record = getInternalScopeRegistry().get(frame.operationToken);
    if (!record || record.kind !== kind) {
        return false;
    }
    return UUIDsEqual(record.targetId, targetId.trim());
}

/**
 * Opens the server-only scope signaling that `SettleCanonProposal` already verified external D61
 * backing (verified document source or >= 2 distinct EmployeeStatement users) on a follow-up proposal
 * ratifying an unbacked Taxonomy Import target from `Provisional` -> `Approved` (D61 / Slice 5).
 */
export async function RunInBackedTaxonomyRatificationScope<T>(
    targetKind: 'Concept' | 'Edge',
    targetId: string,
    userId: string,
    fn: () => Promise<T>,
): Promise<T> {
    const allowedEntity = targetKind === 'Concept' ? CONCEPT_ENTITY_NAME : EDGE_ENTITY_NAME;
    const nonce = `canon-backed-ratification-${++internalScopeNonceCounter}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const registry = getInternalScopeRegistry();
    registry.set(nonce, { kind: 'backedTaxonomyRatification', targetId });
    try {
        return await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: BACKED_TAXONOMY_RATIFICATION_SCOPE_KEY,
                source: 'ServerEngine',
                allowedEntities: [allowedEntity],
                userId,
                operationToken: nonce,
                targetRecordId: targetId,
            },
            fn,
        );
    } finally {
        registry.delete(nonce);
    }
}

/**
 * True ONLY while inside {@link RunInBackedTaxonomyRatificationScope} for the exact `(targetKind, targetId)`
 * and matching `userId`.
 */
export function IsInBackedTaxonomyRatificationScope(
    targetKind: 'Concept' | 'Edge',
    targetId: string | null | undefined,
    userId?: string | null,
): boolean {
    if (!targetId?.trim()) {
        return false;
    }
    const entityName = targetKind === 'Concept' ? CONCEPT_ENTITY_NAME : EDGE_ENTITY_NAME;
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [BACKED_TAXONOMY_RATIFICATION_SCOPE_KEY],
        entityName,
    );
    if (!frame || frame.source !== 'ServerEngine' || !frame.operationToken) {
        return false;
    }
    if (frame.userId && (!userId || !UUIDsEqual(frame.userId, userId))) {
        return false;
    }
    const record = getInternalScopeRegistry().get(frame.operationToken);
    if (!record || record.kind !== 'backedTaxonomyRatification') {
        return false;
    }
    return UUIDsEqual(record.targetId, targetId.trim());
}

/**
 * Opens a server-only scope carrying the exact set of `MJ: Graph Edges` IDs already verified in one
 * batched `AppliedGraphEdgeID IN (...)` query not to originate from an `'Applied'` `'Taxonomy Import'`
 * proposal (Should-fix #2 in `promoteConceptSourcedFromEdges`).
 */
export async function RunWithVerifiedNonTaxonomyEdgeSetScope<T>(
    edgeIds: readonly string[],
    userId: string,
    fn: () => Promise<T>,
): Promise<T> {
    if (edgeIds.length === 0) {
        return fn();
    }
    const edgeIdsLower = new Set(edgeIds.map((id) => id.trim().toLowerCase()).filter((id) => id.length > 0));
    if (edgeIdsLower.size === 0) {
        return fn();
    }
    const nonce = `canon-non-tax-edges-${++internalScopeNonceCounter}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const registry = getInternalScopeRegistry();
    registry.set(nonce, { kind: 'verifiedNonTaxonomyEdgeSet', targetId: '', edgeIdsLower });
    try {
        return await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: VERIFIED_NON_TAXONOMY_EDGE_SET_SCOPE_KEY,
                source: 'ServerEngine',
                allowedEntities: [EDGE_ENTITY_NAME],
                userId,
                operationToken: nonce,
            },
            fn,
        );
    } finally {
        registry.delete(nonce);
    }
}

/**
 * True ONLY while inside {@link RunWithVerifiedNonTaxonomyEdgeSetScope} for an `edgeId` included in
 * the batch-verified non-taxonomy set and matching `userId`.
 */
export function IsVerifiedNonTaxonomyEdgeInScope(
    edgeId: string | null | undefined,
    userId?: string | null,
): boolean {
    const cleanId = edgeId?.trim().toLowerCase();
    if (!cleanId) {
        return false;
    }
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [VERIFIED_NON_TAXONOMY_EDGE_SET_SCOPE_KEY],
        EDGE_ENTITY_NAME,
    );
    if (!frame || frame.source !== 'ServerEngine' || !frame.operationToken) {
        return false;
    }
    if (frame.userId && (!userId || !UUIDsEqual(frame.userId, userId))) {
        return false;
    }
    const record = getInternalScopeRegistry().get(frame.operationToken);
    if (!record || record.kind !== 'verifiedNonTaxonomyEdgeSet' || !record.edgeIdsLower) {
        return false;
    }
    return record.edgeIdsLower.has(cleanId);
}

/**
 * Opens the server-only D43 source-retraction review creation scope bound to `conceptId`
 * (called ONLY by `RaiseCanonSourceRetractionReviews`, Finding 695).
 */
export function RunInSourceRetractionReviewScope<T>(
    conceptId: string,
    userId: string,
    fn: () => Promise<T>,
): Promise<T> {
    return runWithInternalScope(SOURCE_RETRACTION_SCOPE_KEY, 'sourceRetraction', conceptId, userId, fn);
}

/** True ONLY while inside {@link RunInSourceRetractionReviewScope} for the exact `conceptId` (Finding 695). */
export function IsInSourceRetractionReviewScope(conceptId: string | null | undefined): boolean {
    return isInternalScopeActive(SOURCE_RETRACTION_SCOPE_KEY, 'sourceRetraction', conceptId);
}

/**
 * Opens the server-only `DomainProposalWriter` creation scope bound to `targetId`
 * (called ONLY by `SaveDomainProposals`, Findings 698 & 706).
 */
export function RunInDomainProposalWriterScope<T>(
    targetId: string,
    userId: string,
    fn: () => Promise<T>,
): Promise<T> {
    return runWithInternalScope(DOMAIN_WRITER_SCOPE_KEY, 'domainWriter', targetId, userId, fn);
}

/** True ONLY while inside {@link RunInDomainProposalWriterScope} for the exact `targetId` (Findings 698 & 706). */
export function IsInDomainProposalWriterScope(targetId: string | null | undefined): boolean {
    return isInternalScopeActive(DOMAIN_WRITER_SCOPE_KEY, 'domainWriter', targetId);
}

/**
 * True ONLY while any active {@link RunInDomainProposalWriterScope} nonce frame is on the call stack
 * (Findings 706 & 721). Not binding to a specific target ID here is safe because
 * `StampServerCreatedCanonGovernanceSchema` only sets `canonDomainWriterVerified` on the request row
 * created synchronously inside `SaveDomainProposals`, and `CanonProposalSourceFactsResolver` still
 * requires `SamplerStrategy === 'DBAutoDoc'`, `ProposalType IN ('Create Canon Concept', 'Create Graph Edge')`,
 * `serverCreated === true`, and the proposal's own ledger-bound `ApprovalRequestID`.
 */
export function HasActiveDomainProposalWriterScope(): boolean {
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [DOMAIN_WRITER_SCOPE_KEY],
        PROPOSAL_LEDGER_ENTITY_NAME,
    );
    if (!frame || frame.source !== 'ServerEngine' || !frame.operationToken) {
        return false;
    }
    const record = getInternalScopeRegistry().get(frame.operationToken);
    return Boolean(record && record.kind === 'domainWriter');
}

/**
 * Minimal `AsyncLocalStorage`-compatible interface for the per-`GraphStage.Run` read-only memo
 * (Finding 1242). Using a plain `AsyncLocalStorage` instead of `ServerOperationScopeManager`
 * guarantees zero server-authority elevation and leaves `IsInDirectClientCrud()` untouched.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface CanonExtractionReadMemoContextStore {
    run<T>(store: CanonExtractionReadMemo, callback: () => T): T;
    getStore(): CanonExtractionReadMemo | undefined;
}

/**
 * Short-lived, per-`GraphStage.Run` read-only memo (Findings 1236, 1242 & 1243) caching
 * immutable-for-the-run, provider-scoped governance lookups (`Graph:ExternalAudience` policy,
 * concept types, authority tiers, and pure pending document-source facts) across proposals
 * emitted for the same document section. Backed by a plain `AsyncLocalStorage` store registered
 * on Node hosts by `@memberjunction/core-entities-server` (browser-safe no-op when unregistered).
 */
export interface CanonExtractionReadMemo {
    readonly ExternalAudienceByGraphId: Map<
        string,
        {
            readonly ExternalAudienceGraph: boolean;
            readonly AllowAutoApprovalForExternalAudience: boolean;
            readonly ExplicitExternalAudienceGraph: boolean;
        }
    >;
    readonly ConceptTypeNameByProviderKey: Map<string, string>;
    readonly AuthorityTierByProviderKey: Map<string, { readonly ID?: string | null; readonly Name: string; readonly Rank: number | null }>;
    readonly ReadabilityByKey: Map<string, boolean>;
    readonly ContentSourceFactsByKey: Map<string, unknown>;
    readonly VerifiedUnreviewedProposalKeys: Set<string>;
    readonly PendingDocSourceFactsByKey: Map<string, unknown>;
}

let fallbackExtractionMemoContextStore: CanonExtractionReadMemoContextStore | null = null;

/**
 * Registers the Node `AsyncLocalStorage<CanonExtractionReadMemo>` context store (called once at
 * module load time by `@memberjunction/core-entities-server`, matching `AgentUserPolicyEngine`).
 */
export function RegisterCanonExtractionReadMemoContextStore(store: CanonExtractionReadMemoContextStore): void {
    const globalStore = GetGlobalObjectStore();
    if (globalStore) {
        globalStore[GLOBAL_KEY_EXTRACTION_READ_MEMO_STORE] = store;
    } else {
        fallbackExtractionMemoContextStore = store;
    }
}

function getExtractionMemoContextStore(): CanonExtractionReadMemoContextStore | null {
    const globalStore = GetGlobalObjectStore();
    if (globalStore) {
        const candidate = globalStore[GLOBAL_KEY_EXTRACTION_READ_MEMO_STORE];
        if (
            candidate &&
            typeof candidate === 'object' &&
            typeof (candidate as CanonExtractionReadMemoContextStore).run === 'function' &&
            typeof (candidate as CanonExtractionReadMemoContextStore).getStore === 'function'
        ) {
            return candidate as CanonExtractionReadMemoContextStore;
        }
        return null;
    }
    return fallbackExtractionMemoContextStore;
}

/**
 * Opens a short-lived read memo scoped strictly to a single `GraphStage.Run` execution via a plain
 * `AsyncLocalStorage` store (Findings 1236 & 1242 — zero `ServerOperationScopeManager` frame).
 */
export function RunWithCanonExtractionReadMemo<T>(fn: () => Promise<T>): Promise<T> {
    const contextStore = getExtractionMemoContextStore();
    if (!contextStore) {
        return fn();
    }
    const memo: CanonExtractionReadMemo = {
        ExternalAudienceByGraphId: new Map(),
        ConceptTypeNameByProviderKey: new Map(),
        AuthorityTierByProviderKey: new Map(),
        ReadabilityByKey: new Map(),
        ContentSourceFactsByKey: new Map(),
        VerifiedUnreviewedProposalKeys: new Set(),
        PendingDocSourceFactsByKey: new Map(),
    };
    return contextStore.run(memo, fn);
}

const extractionMemoProviderIds = new WeakMap<object, number>();
let nextExtractionMemoProviderId = 0;

/** Returns a stable per-provider key prefix so memo entries are strictly isolated by `IMetadataProvider` (Finding 1243). */
export function GetExtractionMemoProviderPrefix(provider: object): string {
    let id = extractionMemoProviderIds.get(provider);
    if (id === undefined) {
        id = ++nextExtractionMemoProviderId;
        extractionMemoProviderIds.set(provider, id);
    }
    return `p${id}:`;
}

/** Returns the active per-extraction-run read memo, or `null` outside `RunWithCanonExtractionReadMemo`. */
export function GetActiveCanonExtractionReadMemo(): CanonExtractionReadMemo | null {
    return getExtractionMemoContextStore()?.getStore() ?? null;
}
