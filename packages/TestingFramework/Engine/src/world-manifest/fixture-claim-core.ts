/**
 * @fileoverview Shared types, error classes, validation helpers, and client facade
 * for atomic mutex-style world fixture claiming.
 * @module @memberjunction/testing-engine
 */

import { randomUUID } from 'node:crypto';
import { IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import type {
    WorldClaimClient,
    WorldClaimFieldMap,
    WorldClaimGraphNodeSpec,
    WorldClaimHandle,
    WorldClaimOptions,
    WorldClaimPredicates,
    WorldClaimRecord,
    WorldClaimScalarValue,
    WorldClaimStatus,
} from '@memberjunction/testing-engine-base';

/** Default claim lease duration before an abandoned un-mutated claim can be reclaimed. */
export const DEFAULT_WORLD_CLAIM_LEASE_MS = 5 * 60 * 1000; // 5 minute fallback lease when callers omit LeaseMs

/** Default owner identifier applied when callers omit `OwnerId`. */
export const DEFAULT_WORLD_CLAIM_OWNER_ID = 'anonymous-worker';

const VALID_CLAIM_STATUSES: ReadonlySet<string> = new Set<WorldClaimStatus>([
    'available',
    'claimed',
    'mutated',
    'released',
]);

// ============================================================================
// ERRORS
// ============================================================================

/** Error thrown when no eligible mutable pool record matches the requested predicates. */
export class WorldPoolExhaustedError extends Error {
    public readonly EntityName: string;
    public readonly Predicates: WorldClaimPredicates;
    public readonly PoolSize: number;

    constructor(entityName: string, predicates: WorldClaimPredicates, poolSize: number, message?: string) {
        const defaultMsg =
            `World fixture pool exhausted for entity '${entityName}' ` +
            `(mutable pool size: ${poolSize}, predicates: ${JSON.stringify(predicates)}).`;
        super(message ?? defaultMsg);
        this.name = 'WorldPoolExhaustedError';
        this.EntityName = entityName;
        this.Predicates = { ...predicates };
        this.PoolSize = poolSize;
    }
}

/** Error thrown when code attempts to mutably claim, mutate, or mis-register a canonical read-only record. */
export class WorldReadOnlyFixtureError extends Error {
    public readonly EntityName: string;
    public readonly PrimaryKeyID: string;

    constructor(entityName: string, primaryKeyId: string, message?: string) {
        const defaultMsg =
            `Cannot mutably claim or modify canonical read-only fixture ` +
            `'${entityName}' (${primaryKeyId}). Canonical Scratch: false fixtures are immutable.`;
        super(message ?? defaultMsg);
        this.name = 'WorldReadOnlyFixtureError';
        this.EntityName = entityName;
        this.PrimaryKeyID = primaryKeyId;
    }
}

/** Error thrown when a claim token is invalid, stale, or does not match the current lease holder. */
export class WorldClaimTokenError extends Error {
    public readonly EntityName: string;
    public readonly PrimaryKeyID: string;

    constructor(entityName: string, primaryKeyId: string, message?: string) {
        super(message ?? `Invalid or stale claim token for '${entityName}' (${primaryKeyId}).`);
        this.name = 'WorldClaimTokenError';
        this.EntityName = entityName;
        this.PrimaryKeyID = primaryKeyId;
    }
}

// ============================================================================
// STORE CONTRACT
// ============================================================================

/** Backing store abstraction supporting atomic world fixture claiming across processes or DBs. */
export interface WorldFixtureClaimStore {
    /** Registers a fixture record into the store's pool. */
    RegisterPoolRecord(record: WorldClaimRecord): Promise<void>;

    /** Atomically claims a single mutable record matching `entityName` and `predicates`. */
    Claim(
        entityName: string,
        predicates: WorldClaimPredicates,
        options?: WorldClaimOptions
    ): Promise<WorldClaimHandle>;

    /** Atomically claims an interconnected graph of records, rolling back on any failure. */
    ClaimGraph(
        nodes: ReadonlyArray<WorldClaimGraphNodeSpec>,
        options?: WorldClaimOptions
    ): Promise<Readonly<Record<string, WorldClaimHandle>>>;

    /** Marks a claimed record as `'mutated'` and merges optional updated field values. */
    MarkMutated(
        entityName: string,
        primaryKeyId: string,
        claimToken: string,
        updatedFields?: WorldClaimPredicates
    ): Promise<void>;

    /** Releases a claimed record back to `'released'` and merges optional updated field values. */
    Release(
        entityName: string,
        primaryKeyId: string,
        claimToken: string,
        updatedFields?: WorldClaimPredicates
    ): Promise<void>;

    /** Returns a cloned snapshot of a tracked record, or `undefined` if not present. */
    GetRecord(entityName: string, primaryKeyId: string): Promise<WorldClaimRecord | undefined>;
}

// ============================================================================
// SHARED INTERNAL HELPERS
// ============================================================================

export function IdsEqual(a: string, b: string): boolean {
    if (IsValidUUID(a) && IsValidUUID(b)) {
        return UUIDsEqual(a, b);
    }
    return a === b;
}

export function NormalizeIdForKey(id: string): string {
    return IsValidUUID(id) ? id.toLowerCase() : id;
}

export function MakeRecordKey(entityName: string, primaryKeyId: string): string {
    return `${entityName}\0${NormalizeIdForKey(primaryKeyId)}`;
}

export function CloneRecord(record: WorldClaimRecord): WorldClaimRecord {
    const cloned: WorldClaimRecord = {
        EntityName: record.EntityName,
        PrimaryKeyID: record.PrimaryKeyID,
        Fields: { ...record.Fields },
        Status: record.Status,
        CanonicalReadOnly: record.CanonicalReadOnly,
    };
    if (record.ClaimedBy !== undefined) {
        cloned.ClaimedBy = record.ClaimedBy;
    }
    if (record.ClaimToken !== undefined) {
        cloned.ClaimToken = record.ClaimToken;
    }
    if (record.ClaimedAt !== undefined) {
        cloned.ClaimedAt = record.ClaimedAt;
    }
    if (record.LeaseExpiresAt !== undefined) {
        cloned.LeaseExpiresAt = record.LeaseExpiresAt;
    }
    return cloned;
}

export function ValidateCanonicalRegistration(record: WorldClaimRecord): void {
    if (!VALID_CLAIM_STATUSES.has(record.Status)) {
        throw new Error(`Invalid WorldClaimStatus '${String(record.Status)}' for '${record.EntityName}' (${record.PrimaryKeyID}).`);
    }
    if (record.CanonicalReadOnly) {
        const hasLeaseState =
            record.Status !== 'available' ||
            record.ClaimToken !== undefined ||
            record.ClaimedBy !== undefined;
        if (hasLeaseState) {
            throw new WorldReadOnlyFixtureError(
                record.EntityName,
                record.PrimaryKeyID,
                `Cannot register canonical read-only fixture '${record.EntityName}' (${record.PrimaryKeyID}) with mutable status '${record.Status}' or active lease state.`
            );
        }
    }
}

/**
 * Applies insert-if-absent pool registration semantics:
 * - Throws {@link WorldReadOnlyFixtureError} if an attempt is made to downgrade a canonical
 *   read-only record or register a canonical read-only record over an existing mutable record.
 * - Never overwrites existing `'claimed'`, `'mutated'`, `'released'`, or `'available'` records.
 * Returns a cloned record to insert when absent, or `undefined` when the existing row must be preserved.
 */
export function MergePoolRegistration(
    existing: WorldClaimRecord | undefined,
    incoming: WorldClaimRecord
): WorldClaimRecord | undefined {
    ValidateCanonicalRegistration(incoming);
    if (!existing) {
        return CloneRecord(incoming);
    }
    if (existing.CanonicalReadOnly !== incoming.CanonicalReadOnly) {
        throw new WorldReadOnlyFixtureError(
            incoming.EntityName,
            incoming.PrimaryKeyID,
            existing.CanonicalReadOnly
                ? `Cannot downgrade canonical read-only fixture '${incoming.EntityName}' (${incoming.PrimaryKeyID}) to a mutable pool record.`
                : `Cannot register canonical read-only fixture '${incoming.EntityName}' (${incoming.PrimaryKeyID}) over an existing mutable pool record.`
        );
    }
    return undefined;
}

function scalarValuesEqual(actual: WorldClaimScalarValue | undefined, expected: WorldClaimScalarValue): boolean {
    if (actual === undefined) {
        return false;
    }
    if (typeof actual === 'string' && typeof expected === 'string') {
        return IdsEqual(actual, expected);
    }
    return actual === expected;
}

export function MatchesPredicates(fields: WorldClaimFieldMap, predicates: WorldClaimPredicates): boolean {
    for (const [key, expected] of Object.entries(predicates)) {
        const hasKey = Object.prototype.hasOwnProperty.call(fields, key);
        if (!hasKey) {
            if (expected === null) {
                continue;
            }
            return false;
        }
        if (!scalarValuesEqual(fields[key], expected)) {
            return false;
        }
    }
    return true;
}

function isLeaseExpired(record: WorldClaimRecord, nowMs: number): boolean {
    if (record.LeaseExpiresAt === undefined) {
        return false;
    }
    const expiresMs = Date.parse(record.LeaseExpiresAt);
    return Number.isFinite(expiresMs) && expiresMs <= nowMs;
}

export function IsRecordEligible(
    record: WorldClaimRecord,
    entityName: string,
    predicates: WorldClaimPredicates,
    nowMs: number
): boolean {
    if (record.EntityName !== entityName || record.CanonicalReadOnly) {
        return false;
    }
    const statusEligible =
        record.Status === 'available' ||
        record.Status === 'released' ||
        (record.Status === 'claimed' && isLeaseExpired(record, nowMs));
    if (!statusEligible) {
        return false;
    }
    return MatchesPredicates(record.Fields, predicates);
}

export function CountMutablePoolSize(records: Iterable<WorldClaimRecord>, entityName: string): number {
    let count = 0;
    for (const record of records) {
        if (record.EntityName === entityName && !record.CanonicalReadOnly) {
            count++;
        }
    }
    return count;
}

export function ApplyClaimTransition(
    record: WorldClaimRecord,
    ownerId: string,
    leaseMs: number,
    nowMs: number
): { Updated: WorldClaimRecord; ClaimToken: string } {
    if (record.CanonicalReadOnly) {
        throw new WorldReadOnlyFixtureError(record.EntityName, record.PrimaryKeyID);
    }
    const claimToken = randomUUID();
    const updated: WorldClaimRecord = {
        EntityName: record.EntityName,
        PrimaryKeyID: record.PrimaryKeyID,
        Fields: { ...record.Fields },
        Status: 'claimed',
        CanonicalReadOnly: false,
        ClaimedBy: ownerId,
        ClaimToken: claimToken,
        ClaimedAt: new Date(nowMs).toISOString(),
        LeaseExpiresAt: new Date(nowMs + leaseMs).toISOString(),
    };
    return { Updated: updated, ClaimToken: claimToken };
}

export function ApplyTerminalTransition(
    record: WorldClaimRecord | undefined,
    entityName: string,
    primaryKeyId: string,
    claimToken: string,
    nextStatus: 'mutated' | 'released',
    updatedFields?: WorldClaimPredicates
): WorldClaimRecord {
    if (!record) {
        throw new WorldClaimTokenError(
            entityName,
            primaryKeyId,
            `Fixture record '${entityName}' (${primaryKeyId}) was not found in the claim store.`
        );
    }
    if (record.CanonicalReadOnly) {
        throw new WorldReadOnlyFixtureError(entityName, primaryKeyId);
    }
    if (record.Status !== 'claimed' || record.ClaimToken !== claimToken) {
        throw new WorldClaimTokenError(
            entityName,
            primaryKeyId,
            `Claim token mismatch or invalid status '${record.Status}' for '${entityName}' (${primaryKeyId}).`
        );
    }
    const mergedFields: WorldClaimFieldMap = updatedFields
        ? { ...record.Fields, ...updatedFields }
        : { ...record.Fields };
    return {
        EntityName: record.EntityName,
        PrimaryKeyID: record.PrimaryKeyID,
        Fields: mergedFields,
        Status: nextStatus,
        CanonicalReadOnly: false,
    };
}

export function BuildClaimHandle(
    store: WorldFixtureClaimStore,
    claimedRecord: WorldClaimRecord,
    claimToken: string
): WorldClaimHandle {
    let snapshot = CloneRecord(claimedRecord);
    return {
        get Record(): WorldClaimRecord {
            return snapshot;
        },
        ClaimToken: claimToken,
        async MarkMutated(updatedFields?: WorldClaimPredicates): Promise<void> {
            await store.MarkMutated(snapshot.EntityName, snapshot.PrimaryKeyID, claimToken, updatedFields);
            snapshot = {
                EntityName: snapshot.EntityName,
                PrimaryKeyID: snapshot.PrimaryKeyID,
                Fields: updatedFields ? { ...snapshot.Fields, ...updatedFields } : { ...snapshot.Fields },
                Status: 'mutated',
                CanonicalReadOnly: false,
            };
        },
        async Release(updatedFields?: WorldClaimPredicates): Promise<void> {
            await store.Release(snapshot.EntityName, snapshot.PrimaryKeyID, claimToken, updatedFields);
            snapshot = {
                EntityName: snapshot.EntityName,
                PrimaryKeyID: snapshot.PrimaryKeyID,
                Fields: updatedFields ? { ...snapshot.Fields, ...updatedFields } : { ...snapshot.Fields },
                Status: 'released',
                CanonicalReadOnly: false,
            };
        },
    };
}

export function ResolveGraphOrder(nodes: ReadonlyArray<WorldClaimGraphNodeSpec>): WorldClaimGraphNodeSpec[] {
    const byAlias = new Map<string, WorldClaimGraphNodeSpec>();
    for (const node of nodes) {
        if (!node.Alias || byAlias.has(node.Alias)) {
            throw new Error(`Invalid or duplicate ClaimGraph node alias '${node.Alias}'.`);
        }
        if (node.ParentAlias !== undefined && !node.ForeignKeyField) {
            throw new Error(`ClaimGraph node '${node.Alias}' specifies ParentAlias '${node.ParentAlias}' without ForeignKeyField.`);
        }
        byAlias.set(node.Alias, node);
    }

    const ordered: WorldClaimGraphNodeSpec[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();

    const visit = (node: WorldClaimGraphNodeSpec): void => {
        if (visited.has(node.Alias)) {
            return;
        }
        if (visiting.has(node.Alias)) {
            throw new Error(`Cycle detected in ClaimGraph involving alias '${node.Alias}'.`);
        }
        visiting.add(node.Alias);
        if (node.ParentAlias !== undefined) {
            const parent = byAlias.get(node.ParentAlias);
            if (!parent) {
                throw new Error(`ClaimGraph node '${node.Alias}' references unknown ParentAlias '${node.ParentAlias}'.`);
            }
            visit(parent);
        }
        visiting.delete(node.Alias);
        visited.add(node.Alias);
        ordered.push(node);
    };

    for (const node of nodes) {
        visit(node);
    }
    return ordered;
}

export function BuildNodePredicates(
    node: WorldClaimGraphNodeSpec,
    claimedByAlias: Readonly<Record<string, WorldClaimRecord>>
): WorldClaimPredicates {
    if (node.ParentAlias === undefined || node.ForeignKeyField === undefined) {
        return { ...node.Predicates };
    }
    const parentRecord = claimedByAlias[node.ParentAlias];
    return {
        ...node.Predicates,
        [node.ForeignKeyField]: parentRecord.PrimaryKeyID,
    };
}

export function FindEligibleInMap(
    records: Map<string, WorldClaimRecord>,
    entityName: string,
    predicates: WorldClaimPredicates,
    nowMs: number,
    excludedKeys?: ReadonlySet<string>
): { Key: string; Record: WorldClaimRecord } | undefined {
    for (const [key, record] of records.entries()) {
        if (excludedKeys?.has(key)) {
            continue;
        }
        if (IsRecordEligible(record, entityName, predicates, nowMs)) {
            return { Key: key, Record: record };
        }
    }
    return undefined;
}

interface GraphSearchState {
    Records: Map<string, WorldClaimRecord>;
    Ordered: ReadonlyArray<WorldClaimGraphNodeSpec>;
    OwnerId: string;
    LeaseMs: number;
    NowMs: number;
    ClaimedKeys: Set<string>;
    ClaimedByAlias: Record<string, WorldClaimRecord>;
    Results: Array<{ Alias: string; Key: string; Record: WorldClaimRecord; ClaimToken: string }>;
    DeepestFailure?: { Depth: number; EntityName: string; Predicates: WorldClaimPredicates };
}

function buildExcludedKeys(active: ReadonlySet<string>, tried: ReadonlySet<string>): Set<string> {
    const combined = new Set<string>(active);
    for (const key of tried) {
        combined.add(key);
    }
    return combined;
}

function recordDeepestFailure(
    state: GraphSearchState,
    depth: number,
    entityName: string,
    predicates: WorldClaimPredicates
): void {
    if (!state.DeepestFailure || depth >= state.DeepestFailure.Depth) {
        state.DeepestFailure = { Depth: depth, EntityName: entityName, Predicates: predicates };
    }
}

function tryClaimGraphAtIndex(state: GraphSearchState, idx: number): boolean {
    if (idx === state.Ordered.length) {
        return true;
    }
    const node = state.Ordered[idx];
    const predicates = BuildNodePredicates(node, state.ClaimedByAlias);
    const triedKeys = new Set<string>();

    while (true) {
        const excluded = buildExcludedKeys(state.ClaimedKeys, triedKeys);
        const match = FindEligibleInMap(state.Records, node.EntityName, predicates, state.NowMs, excluded);
        if (!match) {
            recordDeepestFailure(state, idx, node.EntityName, predicates);
            return false;
        }
        triedKeys.add(match.Key);
        const { Updated, ClaimToken } = ApplyClaimTransition(match.Record, state.OwnerId, state.LeaseMs, state.NowMs);
        state.ClaimedKeys.add(match.Key);
        state.ClaimedByAlias[node.Alias] = Updated;
        state.Results.push({ Alias: node.Alias, Key: match.Key, Record: Updated, ClaimToken });

        if (tryClaimGraphAtIndex(state, idx + 1)) {
            return true;
        }
        state.Results.pop();
        delete state.ClaimedByAlias[node.Alias];
        state.ClaimedKeys.delete(match.Key);
    }
}

export function ClaimGraphFromMap(
    records: Map<string, WorldClaimRecord>,
    nodes: ReadonlyArray<WorldClaimGraphNodeSpec>,
    ownerId: string,
    leaseMs: number,
    nowMs: number
): Array<{ Alias: string; Record: WorldClaimRecord; ClaimToken: string }> {
    const ordered = ResolveGraphOrder(nodes);
    const state: GraphSearchState = {
        Records: records,
        Ordered: ordered,
        OwnerId: ownerId,
        LeaseMs: leaseMs,
        NowMs: nowMs,
        ClaimedKeys: new Set<string>(),
        ClaimedByAlias: {},
        Results: [],
    };

    if (!tryClaimGraphAtIndex(state, 0)) {
        const failure = state.DeepestFailure ?? {
            Depth: 0,
            EntityName: ordered[0].EntityName,
            Predicates: ordered[0].Predicates,
        };
        throw new WorldPoolExhaustedError(
            failure.EntityName,
            failure.Predicates,
            CountMutablePoolSize(records.values(), failure.EntityName)
        );
    }

    for (const item of state.Results) {
        records.set(item.Key, item.Record);
    }
    return state.Results.map(({ Alias, Record, ClaimToken }) => ({ Alias, Record, ClaimToken }));
}

export function ResolveClaimOptions(
    options?: WorldClaimOptions,
    fallbackOwner?: string,
    fallbackLeaseMs?: number
): { OwnerId: string; LeaseMs: number } {
    return {
        OwnerId: options?.OwnerId ?? fallbackOwner ?? DEFAULT_WORLD_CLAIM_OWNER_ID,
        LeaseMs: options?.LeaseMs ?? fallbackLeaseMs ?? DEFAULT_WORLD_CLAIM_LEASE_MS,
    };
}

// ============================================================================
// CLIENT FACADE FOR SuiteFixtureContext.World
// ============================================================================

/**
 * Wraps a {@link WorldFixtureClaimStore} into a {@link WorldClaimClient} suitable
 * for wiring onto {@link SuiteFixtureContext.World}.
 */
export function CreateWorldClaimClient(
    store: WorldFixtureClaimStore,
    defaultOwnerId?: string
): WorldClaimClient {
    const mergeOwner = (options?: WorldClaimOptions): WorldClaimOptions | undefined => {
        if (options?.OwnerId !== undefined || defaultOwnerId === undefined) {
            return options;
        }
        return { ...options, OwnerId: defaultOwnerId };
    };

    return {
        Claim(
            entityName: string,
            predicates: WorldClaimPredicates,
            options?: WorldClaimOptions
        ): Promise<WorldClaimHandle> {
            return store.Claim(entityName, predicates, mergeOwner(options));
        },
        ClaimGraph(
            nodes: ReadonlyArray<WorldClaimGraphNodeSpec>,
            options?: WorldClaimOptions
        ): Promise<Readonly<Record<string, WorldClaimHandle>>> {
            return store.ClaimGraph(nodes, mergeOwner(options));
        },
    };
}
