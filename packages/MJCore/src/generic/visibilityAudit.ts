/**
 * @fileoverview Batched visibility audit logging for {@link ResolveVisibility} (U3 / D6).
 *
 * Emits one batched {@link VisibilityAuditEvent} per top-level request without blocking readers
 * on database audit writes, and tracks in-flight background writes so callers/tests can await
 * completion via {@link FlushPendingVisibilityAuditWrites}.
 *
 * @module @memberjunction/core
 */

import { GetGlobalObjectStore, MJGlobal } from '@memberjunction/global';
import { DatabaseProviderBase } from './databaseProviderBase';
import type { EntityInfo } from './entityInfo';
import type { IMetadataProvider } from './interfaces';
import { LogError } from './logging';
import type { UserInfo } from './securityInfo';
import { WellKnownUserSource } from './wellKnownUserSource';
import type { VisibilityDecidingStep, VisibilityDecision, VisibilityOutcome } from './visibility';

/** Per-node summary carried inside a batched {@link VisibilityAuditEvent}. */
export interface VisibilityAuditEntry {
    readonly Key: string;
    readonly EntityName: string;
    readonly RecordID: string;
    readonly Outcome: VisibilityOutcome;
    readonly DecidingStep: VisibilityDecidingStep;
}

/** Batched audit event emitted once per top-level visibility request. */
export interface VisibilityAuditEvent {
    readonly Timestamp: Date;
    readonly Caller: string;
    readonly PrincipalIDs: readonly string[];
    readonly NodeCount: number;
    readonly AllowedCount: number;
    readonly RedactedCount: number;
    readonly HiddenCount: number;
    readonly Decisions: readonly VisibilityAuditEntry[];
}

/** Listener receiving batched {@link VisibilityAuditEvent} records. */
export type VisibilityAuditSink = (
    event: VisibilityAuditEvent,
    provider: IMetadataProvider,
    principals: readonly UserInfo[],
) => void | Promise<void>;

/** Audit log type name seeded in `metadata/audit-log-types/.visibility-audit-types.json`. */
export const VISIBILITY_AUDIT_LOG_TYPE_NAME = 'Visibility Evaluation';

const VISIBILITY_AUDIT_SINKS_STORE_KEY = '___MJ_VISIBILITY_AUDIT_SINKS___';
const VISIBILITY_AUDIT_PENDING_WRITES_KEY = '___MJ_VISIBILITY_AUDIT_PENDING_WRITES___';

/** Registers a process-wide {@link VisibilityAuditSink} listener in `GetGlobalObjectStore()`. */
export function RegisterVisibilityAuditSink(sink: VisibilityAuditSink): () => void {
    const sinks = getVisibilityAuditSinksList();
    if (!sinks.includes(sink)) {
        sinks.push(sink);
    }
    return () => {
        const idx = sinks.indexOf(sink);
        if (idx >= 0) {
            sinks.splice(idx, 1);
        }
    };
}

/** Returns all currently registered {@link VisibilityAuditSink} listeners. */
export function GetVisibilityAuditSinks(): readonly VisibilityAuditSink[] {
    return [...getVisibilityAuditSinksList()];
}

/** Clears all registered {@link VisibilityAuditSink} listeners (intended for tests). */
export function ClearVisibilityAuditSinks(): void {
    getVisibilityAuditSinksList().length = 0;
}

/**
 * Awaits all background visibility audit writes (and any async audit sinks) currently in flight.
 * Readers never block on audit persistence; tests and graceful shutdown paths call this to wait
 * until pending `MJ: Audit Logs` writes settle.
 */
export async function FlushPendingVisibilityAuditWrites(): Promise<void> {
    const pending = getPendingAuditWritesSet();
    while (pending.size > 0) {
        await Promise.allSettled(Array.from(pending));
    }
}

/**
 * Emits one consolidated {@link VisibilityAuditEvent} for a multi-hop request (such as
 * `GraphEngine.Subgraph`/`FindPath` or `SearchEngine.Search`/`FilterForAudience`) that collected
 * decisions across internal hops via `ResolveVisibilityOptions.AuditCollector`.
 *
 * Non-blocking: synchronous in-process sinks run immediately while database audit writes run
 * fire-and-forget and are tracked by {@link FlushPendingVisibilityAuditWrites}.
 */
export function EmitConsolidatedVisibilityAuditEvent(
    caller: string,
    principals: readonly UserInfo[],
    decisions: ReadonlyMap<string, VisibilityDecision>,
    provider: IMetadataProvider,
): void {
    EmitVisibilityAuditEvent(caller, principals, decisions, provider);
}

/**
 * Emits one batched {@link VisibilityAuditEvent} without blocking the caller on DB writes.
 */
export function EmitVisibilityAuditEvent(
    caller: string,
    principals: readonly UserInfo[],
    decisions: ReadonlyMap<string, VisibilityDecision>,
    provider: IMetadataProvider,
): void {
    if (decisions.size === 0) {
        return;
    }
    let allowedCount = 0;
    let redactedCount = 0;
    let hiddenCount = 0;
    const entries: VisibilityAuditEntry[] = [];
    for (const d of decisions.values()) {
        if (d.Outcome === 'Allowed') allowedCount++;
        else if (d.Outcome === 'Redacted') redactedCount++;
        else hiddenCount++;
        entries.push({
            Key: d.Key,
            EntityName: d.Ref.EntityName,
            RecordID: d.Ref.RecordID,
            Outcome: d.Outcome,
            DecidingStep: d.DecidingStep,
        });
    }

    const event: VisibilityAuditEvent = {
        Timestamp: new Date(),
        Caller: caller,
        PrincipalIDs: principals.map((p) => p.ID),
        NodeCount: entries.length,
        AllowedCount: allowedCount,
        RedactedCount: redactedCount,
        HiddenCount: hiddenCount,
        Decisions: entries,
    };

    // 1. Notify all in-process audit sinks (never throws out to caller; async sinks tracked in background)
    for (const sink of getVisibilityAuditSinksList()) {
        try {
            const maybePromise = sink(event, provider, principals);
            if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
                trackBackgroundAuditPromise(
                    Promise.resolve(maybePromise).catch((err: unknown) => {
                        LogError(`ResolveVisibility: visibility audit sink threw: ${err instanceof Error ? err.message : String(err)}`);
                    }),
                );
            }
        } catch (err: unknown) {
            LogError(`ResolveVisibility: visibility audit sink threw: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    // 2. Fire-and-forget batched DB AuditLog write when on a DatabaseProviderBase with the seeded type
    if (provider instanceof DatabaseProviderBase) {
        const hasType = provider.AuditLogTypes?.some(
            (a) => a?.Name?.trim().toLowerCase() === VISIBILITY_AUDIT_LOG_TYPE_NAME.toLowerCase(),
        );
        if (hasType) {
            trackBackgroundAuditPromise(persistVisibilityAuditLog(provider, event, principals));
        }
    }
}

function trackBackgroundAuditPromise(promise: Promise<void>): void {
    const pending = getPendingAuditWritesSet();
    const tracked = promise.finally(() => {
        pending.delete(tracked);
    });
    pending.add(tracked);
}

async function persistVisibilityAuditLog(
    provider: DatabaseProviderBase,
    event: VisibilityAuditEvent,
    principals: readonly UserInfo[],
): Promise<void> {
    try {
        if (event.Decisions.length === 0) {
            return;
        }
        const distinctEntityNames = new Set<string>();
        let singleEntityName: string | null = null;
        for (const d of event.Decisions) {
            const norm = d.EntityName?.trim().toLowerCase();
            if (norm) {
                distinctEntityNames.add(norm);
                if (singleEntityName === null) {
                    singleEntityName = d.EntityName.trim();
                }
            }
        }
        if (distinctEntityNames.size === 1 && distinctEntityNames.has('mj: audit logs')) {
            return;
        }

        // Only stamp EntityID when every decision in the batch belongs to the same entity;
        // mixed-entity batches leave EntityID and RecordID null (Finding 352).
        let entityId: string | null = null;
        let recordId: string | null = null;
        if (distinctEntityNames.size === 1 && singleEntityName) {
            const entity = lookupEntityLogged(provider, singleEntityName);
            entityId = entity?.ID ?? null;
            recordId = entityId && event.Decisions.length === 1 ? event.Decisions[0].RecordID : null;
        }

        const systemUser = await resolveSystemUser(provider);
        const writerUser = systemUser ?? principals[0];
        if (!writerUser) {
            return;
        }
        const summary = `Visibility evaluated ${event.NodeCount} node(s) for ${event.PrincipalIDs.length} principal(s) via ${event.Caller}: ${event.AllowedCount} allowed, ${event.RedactedCount} redacted, ${event.HiddenCount} hidden.`;
        await provider.CreateAuditLogRecord(
            writerUser,
            null,
            VISIBILITY_AUDIT_LOG_TYPE_NAME,
            'Success',
            JSON.stringify({
                caller: event.Caller,
                principalIds: event.PrincipalIDs,
                nodeCount: event.NodeCount,
                allowedCount: event.AllowedCount,
                redactedCount: event.RedactedCount,
                hiddenCount: event.HiddenCount,
                decisions: event.Decisions.slice(0, 200), // Bound audit payload size for large batches
            }),
            entityId,
            recordId,
            summary,
            null,
        );
    } catch (err: unknown) {
        LogError(`ResolveVisibility: failed writing visibility audit log: ${err instanceof Error ? err.message : String(err)}`);
    }
}

async function resolveSystemUser(provider: IMetadataProvider): Promise<UserInfo | null> {
    try {
        const source = MJGlobal.Instance.ClassFactory.CreateInstance<WellKnownUserSource>(WellKnownUserSource);
        return (await source?.GetSystemUser(provider)) ?? null;
    } catch (err: unknown) {
        LogError(`ResolveVisibility: failed resolving system user for visibility audit log: ${err instanceof Error ? err.message : String(err)}`);
        return null;
    }
}

function lookupEntityLogged(provider: IMetadataProvider, entityName: string): EntityInfo | undefined {
    try {
        return provider.EntityByName(entityName) ?? undefined;
    } catch (err: unknown) {
        LogError(`ResolveVisibility: EntityByName("${entityName}") failed while writing audit log: ${err instanceof Error ? err.message : String(err)}`);
        return undefined;
    }
}

function getVisibilityAuditSinksList(): VisibilityAuditSink[] {
    const store = GetGlobalObjectStore();
    if (!Array.isArray(store[VISIBILITY_AUDIT_SINKS_STORE_KEY])) {
        store[VISIBILITY_AUDIT_SINKS_STORE_KEY] = [];
    }
    return store[VISIBILITY_AUDIT_SINKS_STORE_KEY] as VisibilityAuditSink[];
}

function getPendingAuditWritesSet(): Set<Promise<void>> {
    const store = GetGlobalObjectStore();
    if (!(store[VISIBILITY_AUDIT_PENDING_WRITES_KEY] instanceof Set)) {
        store[VISIBILITY_AUDIT_PENDING_WRITES_KEY] = new Set<Promise<void>>();
    }
    return store[VISIBILITY_AUDIT_PENDING_WRITES_KEY] as Set<Promise<void>>;
}
