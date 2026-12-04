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
const EXTRACTION_READ_MEMO_SCOPE_KEY = '__MJ_INTERNAL_CANON_EXTRACTION_READ_MEMO__';
const GLOBAL_KEY_INTERNAL_PROPOSAL_NONCES = '___MJ_CANON_INTERNAL_PROPOSAL_SCOPES___';
const GLOBAL_KEY_EXTRACTION_READ_MEMO_REGISTRY = '___MJ_CANON_EXTRACTION_READ_MEMO_REGISTRY___';

interface InternalScopeRecord {
    readonly kind: 'sourceRetraction' | 'domainWriter';
    readonly targetId: string;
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
 * Short-lived, per-`GraphStage.Run` read-only memo (Finding 1236) caching immutable-for-the-run
 * governance lookups (`Graph:ExternalAudience` policy by graph ID and pure document-source facts
 * by `(proposerUserID, ordered pending doc refs)`) across the multiple concept/edge proposals
 * emitted for the same document section. Strictly scoped via `ServerOperationScopeManager` and
 * cleared in `finally`; inactive outside `EntityGraphOverlayStore.RunWithTrackingScope`.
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
    readonly PendingDocSourceFactsByKey: Map<string, unknown>;
}

const fallbackExtractionMemoRegistry = new Map<string, CanonExtractionReadMemo>();

function getExtractionMemoRegistry(): Map<string, CanonExtractionReadMemo> {
    const store = GetGlobalObjectStore();
    if (!store) {
        return fallbackExtractionMemoRegistry;
    }
    const existing = store[GLOBAL_KEY_EXTRACTION_READ_MEMO_REGISTRY];
    if (existing instanceof Map) {
        return existing as Map<string, CanonExtractionReadMemo>;
    }
    const created = new Map<string, CanonExtractionReadMemo>();
    store[GLOBAL_KEY_EXTRACTION_READ_MEMO_REGISTRY] = created;
    return created;
}

/** Opens a short-lived read memo scoped strictly to a single `GraphStage.Run` execution (Finding 1236). */
export async function RunWithCanonExtractionReadMemo<T>(fn: () => Promise<T>): Promise<T> {
    const token = `canon-extract-memo-${++internalScopeNonceCounter}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const registry = getExtractionMemoRegistry();
    registry.set(token, {
        ExternalAudienceByGraphId: new Map(),
        PendingDocSourceFactsByKey: new Map(),
    });
    try {
        return await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: EXTRACTION_READ_MEMO_SCOPE_KEY,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY_NAME],
                operationToken: token,
            },
            fn,
        );
    } finally {
        registry.delete(token);
    }
}

/** Returns the active per-extraction-run read memo, or `null` outside `RunWithCanonExtractionReadMemo`. */
export function GetActiveCanonExtractionReadMemo(): CanonExtractionReadMemo | null {
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [EXTRACTION_READ_MEMO_SCOPE_KEY],
        PROPOSAL_LEDGER_ENTITY_NAME,
    );
    if (!frame || frame.source !== 'ServerEngine' || !frame.operationToken) {
        return null;
    }
    return getExtractionMemoRegistry().get(frame.operationToken) ?? null;
}
