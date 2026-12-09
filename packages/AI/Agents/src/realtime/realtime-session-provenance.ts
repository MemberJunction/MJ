/**
 * @fileoverview Per-session entity-record provenance registry for realtime sessions.
 *
 * Tracks every `(EntityName, RecordID)` touched during a live realtime session via
 * verified server/client paths:
 * - delegated `invoke-target-agent` runs (outputs, payload, and produced artifacts),
 * - direct read actions executed through `RealtimeToolBroker` / `RealtimeClientSessionService`,
 * - verified `AppContextSnapshot` open/selected records (`View.Selection`, `AdditionalContext`).
 *
 * {@link import('./cards-channel-server').CardsChannelServer} consults this registry alongside
 * live `EntityByName` + `CanRead` + RLS `RunView` checks to verify that card `EntityLink`s
 * originated from real session work rather than a voice prompt injection or hallucinated UUID.
 *
 * Scoped strictly to active session lifetimes and cleared deterministically on session close /
 * channel disposal — no arbitrary count caps.
 *
 * @module @memberjunction/ai-agents
 */

import { BaseSingleton, IsPlainObject } from '@memberjunction/global';
import { CanonicalCardEntityLinkKey, type AppContextSnapshot } from '@memberjunction/ai-core-plus';

/** Origin of a verified provenance entry recorded during a realtime session. */
export type RealtimeProvenanceSource = 'tool' | 'delegated-agent' | 'app-context' | 'server';

/** One verified `(EntityName, RecordID)` record touched in a session. */
export interface RealtimeProvenanceRecord {
    EntityName: string;
    RecordID: string;
    Source: RealtimeProvenanceSource;
    RecordedAtMs: number;
}

/** Max recursive nesting depth when scanning structured tool outputs for entity references. */
const MAX_PROVENANCE_SCAN_DEPTH = 6; // bounds recursive JSON traversal on deeply nested tool outputs

/**
 * Process-wide singleton registry (Global Object Store backed via {@link BaseSingleton})
 * tracking verified `(EntityName, RecordID)` provenance per active `agentSessionID`.
 */
export class RealtimeSessionProvenanceRegistry extends BaseSingleton<RealtimeSessionProvenanceRegistry> {
    private readonly sessions = new Map<string, Map<string, RealtimeProvenanceRecord>>();

    protected constructor() {
        super();
    }

    /** Process-wide singleton instance. */
    public static get Instance(): RealtimeSessionProvenanceRegistry {
        return super.getInstance<RealtimeSessionProvenanceRegistry>();
    }

    /** Records one verified `(EntityName, RecordID)` touched in `agentSessionID`. */
    public RecordProvenance(
        agentSessionID: string,
        entityName: string,
        recordID: string,
        source: RealtimeProvenanceSource,
    ): void {
        const sessionKey = this.normalizeSessionKey(agentSessionID);
        const trimmedEntity = entityName.trim();
        const trimmedRecord = recordID.trim();
        if (!sessionKey || !trimmedEntity || !trimmedRecord) {
            return;
        }
        let entries = this.sessions.get(sessionKey);
        if (!entries) {
            entries = new Map<string, RealtimeProvenanceRecord>();
            this.sessions.set(sessionKey, entries);
        }
        const linkKey = CanonicalCardEntityLinkKey(trimmedEntity, trimmedRecord);
        entries.set(linkKey, {
            EntityName: trimmedEntity,
            RecordID: trimmedRecord,
            Source: source,
            RecordedAtMs: Date.now(),
        });
    }

    /**
     * Records verified open/selected records from an {@link AppContextSnapshot}
     * (`View.Selection`, plus optional `AdditionalContext.CurrentRecord`).
     */
    public RecordFromAppContext(agentSessionID: string, appContext: AppContextSnapshot | null | undefined): void {
        if (!appContext || !agentSessionID?.trim()) {
            return;
        }
        const selection = appContext.View?.Selection;
        if (selection?.EntityName && Array.isArray(selection.RecordIDs)) {
            for (const recordID of selection.RecordIDs) {
                if (typeof recordID === 'string' && recordID.trim().length > 0) {
                    this.RecordProvenance(agentSessionID, selection.EntityName, recordID, 'app-context');
                }
            }
        }
        const additional = appContext.AdditionalContext;
        if (IsPlainObject(additional)) {
            this.scanStructuredValue(agentSessionID, additional['CurrentRecord'], 'app-context', undefined, 0);
            this.scanStructuredValue(agentSessionID, additional['currentRecord'], 'app-context', undefined, 0);
        }
    }

    /**
     * Extracts and records entity record references from a tool output, action result, or
     * delegated agent payload (accepts JSON strings, plain objects, or arrays).
     */
    public RecordFromStructuredOutput(
        agentSessionID: string,
        output: unknown,
        source: RealtimeProvenanceSource,
        fallbackEntityName?: string,
    ): void {
        if (!agentSessionID?.trim() || output === null || output === undefined) {
            return;
        }
        if (typeof output === 'string') {
            const trimmed = output.trim();
            if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
                try {
                    const parsed: unknown = JSON.parse(trimmed);
                    this.scanStructuredValue(agentSessionID, parsed, source, fallbackEntityName, 0);
                } catch {
                    // Non-JSON plain prose output — nothing structured to extract.
                }
            }
            return;
        }
        this.scanStructuredValue(agentSessionID, output, source, fallbackEntityName, 0);
    }

    /** Returns `true` when `(entityName, recordID)` has verified provenance in `agentSessionID`. */
    public HasProvenance(agentSessionID: string, entityName: string, recordID: string): boolean {
        const sessionKey = this.normalizeSessionKey(agentSessionID);
        if (!sessionKey) {
            return false;
        }
        const entries = this.sessions.get(sessionKey);
        if (!entries) {
            return false;
        }
        return entries.has(CanonicalCardEntityLinkKey(entityName, recordID));
    }

    /** Returns all provenance records currently tracked for `agentSessionID`. */
    public GetSessionRecords(agentSessionID: string): RealtimeProvenanceRecord[] {
        const sessionKey = this.normalizeSessionKey(agentSessionID);
        if (!sessionKey) {
            return [];
        }
        const entries = this.sessions.get(sessionKey);
        return entries ? [...entries.values()] : [];
    }

    /** Deterministically releases all provenance records for a closed/disposed session. */
    public ClearSession(agentSessionID: string): void {
        const sessionKey = this.normalizeSessionKey(agentSessionID);
        if (sessionKey) {
            this.sessions.delete(sessionKey);
        }
    }

    private scanStructuredValue(
        agentSessionID: string,
        value: unknown,
        source: RealtimeProvenanceSource,
        inheritedEntityName: string | undefined,
        depth: number,
    ): void {
        if (depth > MAX_PROVENANCE_SCAN_DEPTH || value === null || value === undefined) {
            return;
        }
        if (Array.isArray(value)) {
            for (const item of value) {
                this.scanStructuredValue(agentSessionID, item, source, inheritedEntityName, depth + 1);
            }
            return;
        }
        if (!IsPlainObject(value)) {
            return;
        }

        const explicitEntity = this.readString(value, 'EntityName', 'entityName', 'Entity', 'entity');
        const effectiveEntity = explicitEntity ?? inheritedEntityName;
        const explicitRecordID = this.readString(value, 'RecordID', 'recordID', 'recordId', 'PrimaryKey');
        const idField = explicitEntity ? this.readString(value, 'ID', 'id') : undefined;
        const fallbackID = !explicitEntity && inheritedEntityName ? this.readString(value, 'ID', 'id') : undefined;

        const resolvedID = explicitRecordID ?? idField ?? fallbackID;
        if (effectiveEntity && resolvedID) {
            this.RecordProvenance(agentSessionID, effectiveEntity, resolvedID, source);
        }

        const artifactID = this.readString(value, 'ArtifactID', 'artifactID', 'artifactId');
        if (artifactID) {
            this.RecordProvenance(agentSessionID, 'MJ: Artifacts', artifactID, source);
        }

        for (const child of Object.values(value)) {
            if (Array.isArray(child) || IsPlainObject(child)) {
                this.scanStructuredValue(agentSessionID, child, source, effectiveEntity, depth + 1);
            }
        }
    }

    private readString(obj: Record<string, unknown>, ...keys: string[]): string | undefined {
        for (const key of keys) {
            const val = obj[key];
            if (typeof val === 'string' && val.trim().length > 0) {
                return val.trim();
            }
        }
        return undefined;
    }

    private normalizeSessionKey(agentSessionID: string | null | undefined): string {
        return typeof agentSessionID === 'string' ? agentSessionID.trim().toLowerCase() : '';
    }
}
