/**
 * @fileoverview Shared D61 / Q3 / Q4 / 1354 / 1355 ratification guard for targets created by
 * `'Taxonomy Import'` proposals (`MJ: Graph Concepts` and `MJ: Graph Edges`).
 *
 * Ensures an unbacked `'Taxonomy Import'` item remains capped at `'Provisional'` until backed
 * by valid, caller-readable document provenance under an enabled graph-matching `Content Source`
 * (strict taxonomy rules regardless of follow-up proposal `SamplerStrategy`), >= 2 distinct
 * human employee statements, or human (`ApprovalMode = 'Person'`) ratification by a second
 * approver distinct from the initial `Provisional` approver.
 *
 * @module @memberjunction/core-entities
 */

import {
    type IMetadataProvider,
    LogError,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentLearningCycleProposalSourceEntity,
    MJAIAgentRequestEntity,
    MJContentItemChunkEntity,
    MJContentItemEntity,
    MJContentSourceEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJRecordChangeEntity,
} from '../generated/entity_subclasses';
import {
    AGENT_REQUESTS_ENTITY,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    type ProposalJsonObject,
} from './CanonProposalLedger';
import { TAXONOMY_IMPORT_SAMPLER_STRATEGY } from './CanonProposalOverrule';
import {
    MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS,
    ResolveSystemReadUserOrThrow,
    type AuthoritativeProposalFacts,
} from './CanonProposalScoringInputsResolver';
import { ResolveProposalSourceFactsOrThrow } from './CanonProposalSourceFactsResolver';
import {
    IsInBackedTaxonomyRatificationScope,
    IsVerifiedNonTaxonomyEdgeInScope,
} from './canonProposalInternalScopes';
import { ResolveGraphOverlayActivationState, ResolveGraphOverlayTargetGraphIDs } from './GraphOverlayConfig';

const CONCEPT_ENTITY = 'MJ: Graph Concepts';
const EDGE_ENTITY = 'MJ: Graph Edges';
const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';
const CONTENT_ITEM_CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const CONTENT_SOURCES_ENTITY = 'MJ: Content Sources';
const RECORD_CHANGES_ENTITY = 'MJ: Record Changes';
const GRAPHS_ENTITY = 'MJ: Graphs';

/** Page size for uncapped oldest-first `MJ: Record Changes` keyset scans (balances round-trips vs payload size). */
const RECORD_CHANGE_HISTORY_PAGE_SIZE = 100; // Uncapped keyset scan; bounds per-page audit JSON payload size without capping total rows
/** Maximum IDs per SQL `IN (...)` batch when querying `AppliedGraphEdgeID` provenance. */
const TAXONOMY_EDGE_PROVENANCE_BATCH_SIZE = 500; // Bounds SQL IN (...) parameter count below SQL Server 2100-param ceiling

/** Builds a dialect-safe RunView equality predicate for `MJ: Graph Edges` `SourceRecordID`/`TargetRecordID`. */
export function BuildGraphEdgeEndpointMatchExpr(
    provider: IMetadataProvider,
    columnName: 'SourceRecordID' | 'TargetRecordID',
    recordID: string,
): string {
    const platform = (provider as { PlatformKey?: string }).PlatformKey;
    return platform === 'postgresql'
        ? `LOWER([${columnName}]) = '${EscapeSQLString(recordID.trim().toLowerCase())}'`
        : `[${columnName}] = '${EscapeSQLString(recordID.trim())}'`;
}

/** Input to {@link EvaluateUnbackedTaxonomyImportRatificationRefusal}. */
export interface UnbackedTaxonomyRatificationCheckInput {
    readonly TargetKind: 'Concept' | 'Edge';
    readonly TargetID: string;
    /** Human approver performing `'Person'` ratification, or `null` for non-human auto-promotion (`'Policy'` / `'AI Reviewer'`). */
    readonly ActingUser: UserInfo | null | undefined;
    /** Caller whose document read permissions are enforced on backing sources; defaults to `ActingUser`. */
    readonly DocumentReaderUser?: UserInfo | null | undefined;
    readonly ProposalHasExternalD61Backing?: boolean;
    /**
     * Lazy strict verifier checked only after confirming an unbacked `'Taxonomy Import'`
     * origin (1355: follow-up proposals using looser non-taxonomy strategies must still pass
     * strict taxonomy Content Source overlay checks).
     */
    readonly VerifyExternalD61BackingAsync?: () => Promise<boolean>;
    readonly KnownApprovedByUserID?: string | null;
    readonly TargetGraphID?: string | null;
}

/** Input to {@link AssertUnbackedTaxonomyProposalTargetAllowed}. */
export interface UnbackedTaxonomyProposalTargetGuardInput {
    readonly Proposal: Pick<
        MJAIAgentLearningCycleProposalEntity,
        'ID' | 'UserID' | 'SamplerStrategy' | 'AppliedGraphConceptID' | 'AppliedGraphEdgeID'
    >;
    readonly Facts: AuthoritativeProposalFacts;
    /** Human approver performing `'Person'` ratification, or `null` for non-human auto-promotion (`'Policy'` / `'AI Reviewer'`). */
    readonly ActingUser: UserInfo | null | undefined;
    /** Caller whose document read permissions are enforced on backing sources; defaults to `ActingUser`. */
    readonly DocumentReaderUser?: UserInfo | null | undefined;
    /** When true, checks `AppliedGraphConceptID` unconditionally (e.g. non-human auto-promotion where target status might not be in `Facts`). */
    readonly ForceTargetCheck?: boolean;
}

interface AppliedOriginProposalRow {
    readonly ID: string;
    readonly ApprovalRequestID: string | null;
    readonly UserID: string | null;
    readonly PrimaryScopeEntityID: string | null;
    readonly PrimaryScopeRecordID: string | null;
    readonly Status?: MJAIAgentLearningCycleProposalEntity['Status'] | null;
    readonly SamplerStrategy?: MJAIAgentLearningCycleProposalEntity['SamplerStrategy'] | null;
    readonly AppliedAt?: Date | string | null;
    readonly __mj_CreatedAt?: Date | string | null;
}

interface RecordChangeHistoryRow {
    readonly ID?: string | null;
    readonly UserID: string | null;
    readonly Type: MJRecordChangeEntity['Type'] | null;
    readonly ChangedAt?: Date | string | null;
    readonly ChangesJSON: string | null;
    readonly FullRecordJSON: string | null;
}

interface RecordChangeFieldDiff {
    readonly oldValue?: unknown;
    readonly newValue?: unknown;
}

type SourcedFromEdgeRow = Pick<
    MJGraphEdgeEntity,
    | 'ID'
    | 'GraphID'
    | 'TargetEntityID'
    | 'TargetRecordID'
    | 'Status'
    | 'Origin'
    | 'ApprovalMode'
    | 'ApprovedByUserID'
    | 'ApprovedAt'
    | 'Attributes'
    | '__mj_CreatedAt'
    | '__mj_UpdatedAt'
>;

function toTimestampMs(value: unknown): number | null {
    if (value instanceof Date) {
        const ms = value.getTime();
        return Number.isNaN(ms) ? null : ms;
    }
    if (typeof value === 'string' && value.trim().length > 0) {
        const ms = Date.parse(value);
        return Number.isNaN(ms) ? null : ms;
    }
    return null;
}

/**
 * Index-friendly `MJ: Record Changes.RecordID` filter matching stored `ID|<uuid>` / bare `<uuid>`
 * shapes without wrapping `[RecordID]` in SQL `LOWER(...)` (Finding 1366).
 */
function buildRecordChangeRecordIdExpr(provider: IMetadataProvider, recordId: string): string {
    const trimmed = recordId.trim();
    const platform = (provider as { PlatformKey?: string }).PlatformKey;
    const candidates = new Set<string>();
    if (platform === 'postgresql') {
        const lower = trimmed.toLowerCase();
        const upper = trimmed.toUpperCase();
        for (const base of [trimmed, lower, upper]) {
            candidates.add(base);
            candidates.add(`ID|${base}`);
            candidates.add(`id|${base}`);
        }
    } else {
        candidates.add(trimmed);
        candidates.add(`ID|${trimmed}`);
    }
    const literals = Array.from(candidates)
        .map((c) => `'${EscapeSQLString(c)}'`)
        .join(', ');
    return `[RecordID] IN (${literals})`;
}

/**
 * Uncapped oldest-first keyset scan over `MJ: Record Changes` (`OrderBy: ChangedAt ASC, ID ASC`),
 * advancing with `[ChangedAt] >= lookbackIso` (1ms sub-ms safety overlap) + `[ID] NOT IN (...)`
 * so `1366` never drops the oldest `Create` / `Provisional` rows after 500+ edits.
 */
async function scanRecordChangeHistoryOldestFirst(
    entityId: string,
    targetId: string,
    targetLabel: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
    options?: { readonly ProvisionalMentionOnly?: boolean },
): Promise<RecordChangeHistoryRow[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const provisionalClause = options?.ProvisionalMentionOnly
        ? ` AND ([ChangesJSON] LIKE '%Provisional%' OR [FullRecordJSON] LIKE '%Provisional%')`
        : '';
    const baseFilter =
        `[EntityID] = '${EscapeSQLString(entityId)}' ` +
        `AND ${buildRecordChangeRecordIdExpr(provider, targetId)}` +
        provisionalClause;

    const results: RecordChangeHistoryRow[] = [];
    const seenRowKeys = new Set<string>();
    const windowRows: Array<{ readonly id: string; readonly ms: number }> = [];
    let cursorPredicate: string | null = null;

    for (;;) {
        const filter = cursorPredicate ? `(${baseFilter}) AND (${cursorPredicate})` : baseFilter;
        const rcRes = await rv.RunView<RecordChangeHistoryRow>(
            {
                EntityName: RECORD_CHANGES_ENTITY,
                Fields: ['ID', 'UserID', 'Type', 'ChangedAt', 'ChangesJSON', 'FullRecordJSON'],
                ExtraFilter: filter,
                OrderBy: 'ChangedAt ASC, ID ASC',
                MaxRows: RECORD_CHANGE_HISTORY_PAGE_SIZE,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!rcRes.Success) {
            const msg = `Failed reading audit history for ${targetLabel} '${targetId}': ${rcRes.ErrorMessage ?? 'unknown error'}`;
            LogError(`CanonTaxonomyRatificationGuard: ${msg}`);
            throw new Error(msg);
        }
        const pageRows = rcRes.Results ?? [];
        let unseenCount = 0;
        for (const row of pageRows) {
            const rawId = row.ID?.trim();
            const key = rawId ? rawId.toLowerCase() : null;
            if (key) {
                if (seenRowKeys.has(key)) {
                    continue;
                }
                seenRowKeys.add(key);
            }
            results.push(row);
            unseenCount++;
        }

        if (pageRows.length < RECORD_CHANGE_HISTORY_PAGE_SIZE) {
            break;
        }
        if (unseenCount === 0) {
            const stallMsg =
                `Audit history keyset scan stalled for ${targetLabel} '${targetId}' after ${results.length} row(s); failing closed.`;
            LogError(`CanonTaxonomyRatificationGuard: ${stallMsg}`);
            throw new Error(stallMsg);
        }

        for (const row of pageRows) {
            const rowId = row.ID?.trim();
            const rowMs = toTimestampMs(row.ChangedAt);
            if (!rowId || rowMs === null) {
                const missingCursorMsg =
                    `Audit history keyset pagination requires 'ID' and 'ChangedAt' on every full page for ${targetLabel} '${targetId}'; failing closed.`;
                LogError(`CanonTaxonomyRatificationGuard: ${missingCursorMsg}`);
                throw new Error(missingCursorMsg);
            }
            windowRows.push({ id: rowId, ms: rowMs });
        }

        const lastMs = toTimestampMs(pageRows[pageRows.length - 1]?.ChangedAt);
        if (lastMs === null) {
            const missingTsMsg =
                `Audit history keyset pagination encountered invalid trailing ChangedAt for ${targetLabel} '${targetId}'; failing closed.`;
            LogError(`CanonTaxonomyRatificationGuard: ${missingTsMsg}`);
            throw new Error(missingTsMsg);
        }

        const lookbackMs = Math.max(0, lastMs - 1);
        const lookbackIso = new Date(lookbackMs).toISOString();
        const activeWindowIds = new Set<string>();
        let writeIdx = 0;
        for (const entry of windowRows) {
            if (entry.ms >= lookbackMs) {
                windowRows[writeIdx++] = entry;
                activeWindowIds.add(entry.id);
            }
        }
        windowRows.length = writeIdx;

        if (activeWindowIds.size === 0) {
            const cursorMsg =
                `Audit history keyset pagination produced empty exclusion set for ${targetLabel} '${targetId}'; failing closed.`;
            LogError(`CanonTaxonomyRatificationGuard: ${cursorMsg}`);
            throw new Error(cursorMsg);
        }
        const excludeIn = Array.from(activeWindowIds)
            .map((id) => `'${EscapeSQLString(id)}'`)
            .join(', ');
        cursorPredicate = `[ChangedAt] >= '${EscapeSQLString(lookbackIso)}' AND [ID] NOT IN (${excludeIn})`;
    }

    return results;
}

async function loadAppliedTaxonomyImportOriginProposals(
    targetKind: 'Concept' | 'Edge',
    targetId: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<AppliedOriginProposalRow[]> {
    const rv = RunView.FromMetadataProvider(provider);
    if (typeof rv.RunView !== 'function' || !provider.EntityByName?.(PROPOSAL_LEDGER_ENTITY)) {
        return [];
    }
    const targetCol = targetKind === 'Concept' ? 'AppliedGraphConceptID' : 'AppliedGraphEdgeID';
    const res = await rv.RunView<AppliedOriginProposalRow>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: [
                'ID',
                'ApprovalRequestID',
                'UserID',
                'PrimaryScopeEntityID',
                'PrimaryScopeRecordID',
                'Status',
                'SamplerStrategy',
                'AppliedAt',
                '__mj_CreatedAt',
            ],
            ExtraFilter:
                `[${targetCol}] = '${EscapeSQLString(targetId)}' AND [Status] = 'Applied' ` +
                `AND [SamplerStrategy] = '${EscapeSQLString(TAXONOMY_IMPORT_SAMPLER_STRATEGY)}' ` +
                `AND [ProposalType] IN ('Create Canon Concept', 'Create Graph Edge')`,
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    if (!res.Success) {
        throw new Error(
            `Failed checking Taxonomy Import provenance for ${targetKind.toLowerCase()} '${targetId}': ${res.ErrorMessage ?? 'unknown error'}`,
        );
    }
    return (res.Results ?? []).filter(
        (r): r is AppliedOriginProposalRow =>
            Boolean(r.ID) &&
            (!r.Status || r.Status === 'Applied') &&
            (!r.SamplerStrategy || r.SamplerStrategy === TAXONOMY_IMPORT_SAMPLER_STRATEGY),
    );
}

async function runAppliedGraphEdgeProposalBatches<TRow>(
    edgeIds: readonly string[],
    fields: readonly string[],
    extraWhereClause: string | null,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<TRow[]> {
    const uniqueEdgeIds = Array.from(
        new UUIDSet(edgeIds.map((id) => id?.trim()).filter((id): id is string => Boolean(id && id.length > 0))),
    );
    if (uniqueEdgeIds.length === 0) {
        return [];
    }
    const rv = RunView.FromMetadataProvider(provider);
    if (typeof rv.RunView !== 'function' || !provider.EntityByName?.(PROPOSAL_LEDGER_ENTITY)) {
        throw new Error(`'${PROPOSAL_LEDGER_ENTITY}' metadata or RunView unavailable; failing closed.`);
    }
    const rows: TRow[] = [];
    for (let i = 0; i < uniqueEdgeIds.length; i += TAXONOMY_EDGE_PROVENANCE_BATCH_SIZE) {
        const batch = uniqueEdgeIds.slice(i, i + TAXONOMY_EDGE_PROVENANCE_BATCH_SIZE);
        const edgeIn = batch.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const extraFilter = extraWhereClause
            ? `[AppliedGraphEdgeID] IN (${edgeIn}) AND ${extraWhereClause}`
            : `[AppliedGraphEdgeID] IN (${edgeIn})`;
        const res = await rv.RunView<TRow>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                Fields: [...fields],
                ExtraFilter: extraFilter,
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!res.Success) {
            throw new Error(res.ErrorMessage ?? 'unknown error');
        }
        for (const row of res.Results ?? []) {
            rows.push(row);
        }
    }
    return rows;
}

/**
 * Batched provenance query returning the subset of `edgeIds` created by an `'Applied'`
 * `'Taxonomy Import'` proposal (`AppliedGraphEdgeID IN (...)`) so `promoteConceptSourcedFromEdges`
 * avoids N per-edge ledger queries during settlement (Should-fix #2).
 */
export async function FindAppliedTaxonomyImportProposalEdgeIDs(
    edgeIds: readonly string[],
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    const matches = new UUIDSet();
    if (edgeIds.length === 0) {
        return matches;
    }
    const readUser = await ResolveSystemReadUserOrThrow(provider);
    let rows: Array<
        Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'AppliedGraphEdgeID' | 'Status' | 'SamplerStrategy'>
    >;
    try {
        rows = await runAppliedGraphEdgeProposalBatches<
            Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'AppliedGraphEdgeID' | 'Status' | 'SamplerStrategy'>
        >(
            edgeIds,
            ['ID', 'AppliedGraphEdgeID', 'Status', 'SamplerStrategy'],
            `[Status] = 'Applied' AND [SamplerStrategy] = '${EscapeSQLString(TAXONOMY_IMPORT_SAMPLER_STRATEGY)}' ` +
                `AND [ProposalType] IN ('Create Canon Concept', 'Create Graph Edge')`,
            readUser,
            provider,
        );
    } catch (err) {
        const msg = `FindAppliedTaxonomyImportProposalEdgeIDs: batched lookup failed: ${err instanceof Error ? err.message : String(err)}`;
        LogError(msg);
        throw new Error(msg);
    }
    for (const row of rows) {
        if (
            row.AppliedGraphEdgeID?.trim() &&
            (!row.Status || row.Status === 'Applied') &&
            (!row.SamplerStrategy || row.SamplerStrategy === TAXONOMY_IMPORT_SAMPLER_STRATEGY)
        ) {
            matches.Add(row.AppliedGraphEdgeID.trim());
        }
    }
    return matches;
}

async function isContentSourceEnabledForGraph(
    contentSourceId: string | null | undefined,
    graphId: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const trimmedId = contentSourceId?.trim();
    if (!trimmedId) {
        return false;
    }
    if (!provider.EntityByName?.(CONTENT_SOURCES_ENTITY)) {
        LogError(
            `CanonTaxonomyRatificationGuard: entity metadata '${CONTENT_SOURCES_ENTITY}' unavailable while checking GraphOverlay for Content Source '${trimmedId}'; failing closed.`,
        );
        return false;
    }
    const csRes = await RunView.FromMetadataProvider(provider).RunView<
        Pick<MJContentSourceEntity, 'ID' | 'GraphID' | 'Configuration'>
    >(
        {
            EntityName: CONTENT_SOURCES_ENTITY,
            Fields: ['ID', 'GraphID', 'Configuration'],
            ExtraFilter: `[ID] = '${EscapeSQLString(trimmedId)}'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    if (!csRes.Success) {
        throw new Error(
            `Failed verifying Content Source '${trimmedId}' GraphOverlay activation: ${csRes.ErrorMessage ?? 'unknown error'}`,
        );
    }
    const cs = csRes.Results?.[0];
    if (!cs || ResolveGraphOverlayActivationState(cs.Configuration) !== 'enabled') {
        return false;
    }
    const targetGraphs = ResolveGraphOverlayTargetGraphIDs(cs.GraphID, cs.Configuration);
    if (targetGraphs.length > 0 && !targetGraphs.some((gid) => UUIDsEqual(gid, graphId))) {
        return false;
    }
    return true;
}

async function isSourcedFromEdgeReadableBackedDocument(
    edge: Pick<MJGraphEdgeEntity, 'ID' | 'GraphID' | 'TargetEntityID' | 'TargetRecordID'>,
    docReaderUser: UserInfo,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const targetEntityId = edge.TargetEntityID?.trim();
    const targetRecordId = edge.TargetRecordID?.trim();
    if (!targetEntityId || !targetRecordId || !edge.GraphID?.trim()) {
        return false;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const contentItemsEntityId = provider.EntityByName?.(CONTENT_ITEMS_ENTITY)?.ID ?? null;
    const contentChunksEntityId = provider.EntityByName?.(CONTENT_ITEM_CHUNKS_ENTITY)?.ID ?? null;

    if (contentItemsEntityId && UUIDsEqual(targetEntityId, contentItemsEntityId)) {
        const itemRes = await rv.RunView<Pick<MJContentItemEntity, 'ID' | 'ContentSourceID'>>(
            {
                EntityName: CONTENT_ITEMS_ENTITY,
                Fields: ['ID', 'ContentSourceID'],
                ExtraFilter: `[ID] = '${EscapeSQLString(targetRecordId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            docReaderUser,
        );
        if (!itemRes.Success) {
            LogError(
                `CanonTaxonomyRatificationGuard: failed verifying readability of content item '${targetRecordId}' for SourcedFrom edge '${edge.ID}': ${itemRes.ErrorMessage ?? 'unknown error'}`,
            );
            return false;
        }
        if (!itemRes.Results?.length) {
            return false;
        }
        return isContentSourceEnabledForGraph(itemRes.Results[0].ContentSourceID, edge.GraphID, readUser, provider);
    }

    if (contentChunksEntityId && UUIDsEqual(targetEntityId, contentChunksEntityId)) {
        const chunkRes = await rv.RunView<Pick<MJContentItemChunkEntity, 'ID' | 'ContentItemID'>>(
            {
                EntityName: CONTENT_ITEM_CHUNKS_ENTITY,
                Fields: ['ID', 'ContentItemID'],
                ExtraFilter: `[ID] = '${EscapeSQLString(targetRecordId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            docReaderUser,
        );
        if (!chunkRes.Success) {
            LogError(
                `CanonTaxonomyRatificationGuard: failed verifying readability of content chunk '${targetRecordId}' for SourcedFrom edge '${edge.ID}': ${chunkRes.ErrorMessage ?? 'unknown error'}`,
            );
            return false;
        }
        const contentItemId = chunkRes.Results?.[0]?.ContentItemID?.trim() ?? null;
        if (!contentItemId) {
            return false;
        }
        // Check parent Content Item readability directly as docReaderUser rather than trusting chunk RLS alone.
        const itemRes = await rv.RunView<Pick<MJContentItemEntity, 'ID' | 'ContentSourceID'>>(
            {
                EntityName: CONTENT_ITEMS_ENTITY,
                Fields: ['ID', 'ContentSourceID'],
                ExtraFilter: `[ID] = '${EscapeSQLString(contentItemId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            docReaderUser,
        );
        if (!itemRes.Success) {
            LogError(
                `CanonTaxonomyRatificationGuard: failed verifying readability of parent content item '${contentItemId}' for chunk '${targetRecordId}' on SourcedFrom edge '${edge.ID}': ${itemRes.ErrorMessage ?? 'unknown error'}`,
            );
            return false;
        }
        if (!itemRes.Results?.length) {
            return false;
        }
        return isContentSourceEnabledForGraph(itemRes.Results[0].ContentSourceID, edge.GraphID, readUser, provider);
    }

    return false;
}

function resolveEarliestOriginTimestampMs(originProposals: readonly AppliedOriginProposalRow[]): number | null {
    let earliestMs: number | null = null;
    for (const orig of originProposals) {
        for (const candidate of [orig.AppliedAt, orig.__mj_CreatedAt]) {
            const ms = toTimestampMs(candidate);
            if (ms !== null && (earliestMs === null || ms < earliestMs)) {
                earliestMs = ms;
            }
        }
    }
    return earliestMs;
}

function extractEdgeAttributesReviewedBy(attributesJson: string | null | undefined): string | null {
    if (!attributesJson?.trim()) {
        return null;
    }
    const parsed = SafeJSONParse<ProposalJsonObject>(attributesJson);
    const val = findJsonPropCaseInsensitive(parsed, 'reviewedbyuserid');
    return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

function extractEdgeChangeStampMetadata(
    row: RecordChangeHistoryRow,
): {
    readonly actors: string[];
    readonly sawPersonApproval: boolean;
} {
    const actors: string[] = [];
    const addActor = (val: unknown): void => {
        if (typeof val === 'string' && val.trim().length > 0) {
            actors.push(val.trim());
        }
    };
    const changesObj = row.ChangesJSON?.trim() ? SafeJSONParse<ProposalJsonObject>(row.ChangesJSON) : null;
    const fullRecordObj = row.FullRecordJSON?.trim() ? SafeJSONParse<ProposalJsonObject>(row.FullRecordJSON) : null;

    const approvedByDiff = toRecordChangeDiff(findJsonPropCaseInsensitive(changesObj, 'approvedbyuserid'));
    const approvalModeDiff = toRecordChangeDiff(findJsonPropCaseInsensitive(changesObj, 'approvalmode'));
    const attributesDiff = toRecordChangeDiff(findJsonPropCaseInsensitive(changesObj, 'attributes'));
    const fullApprovedBy = findJsonPropCaseInsensitive(fullRecordObj, 'approvedbyuserid');
    const fullApprovalMode = findJsonPropCaseInsensitive(fullRecordObj, 'approvalmode');
    const fullAttributes = findJsonPropCaseInsensitive(fullRecordObj, 'attributes');

    addActor(approvedByDiff?.oldValue);
    addActor(approvedByDiff?.newValue);
    addActor(fullApprovedBy);
    if (typeof attributesDiff?.newValue === 'string') {
        addActor(extractEdgeAttributesReviewedBy(attributesDiff.newValue));
    }
    if (typeof fullAttributes === 'string') {
        addActor(extractEdgeAttributesReviewedBy(fullAttributes));
    }

    const modeNew = approvalModeDiff?.newValue ?? fullApprovalMode;
    const modeOld = approvalModeDiff?.oldValue;
    const sawPersonApproval = modeNew === 'Person' || modeOld === 'Person';

    const isAutoMode = (modeNew === 'Policy' || modeNew === 'AI Reviewer') && !sawPersonApproval;
    if (!isAutoMode) {
        addActor(row.UserID);
    }

    return { actors, sawPersonApproval };
}

async function isPipelineAutoSourcedFromValid(
    edge: SourcedFromEdgeRow,
    disallowedAuthors: UUIDSet,
    edgeEntityId: string | null,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    if (!edgeEntityId || !provider.EntityByName?.(RECORD_CHANGES_ENTITY)) {
        LogError(
            `CanonTaxonomyRatificationGuard: '${RECORD_CHANGES_ENTITY}' or '${EDGE_ENTITY}' metadata unavailable while verifying pipeline SourcedFrom edge '${edge.ID}'; failing closed.`,
        );
        return false;
    }
    const history = await scanRecordChangeHistoryOldestFirst(
        edgeEntityId,
        edge.ID,
        'SourcedFrom edge',
        readUser,
        provider,
    );
    if (!history.some((row) => row.Type === 'Create')) {
        return false;
    }
    for (const row of history) {
        const { actors, sawPersonApproval } = extractEdgeChangeStampMetadata(row);
        if (sawPersonApproval) {
            return false;
        }
        for (const actor of actors) {
            if (disallowedAuthors.Has(actor)) {
                return false;
            }
        }
    }
    return true;
}

async function isHumanPreImportSourcedFromValid(
    edge: SourcedFromEdgeRow,
    disallowedAuthors: UUIDSet,
    earliestOriginTimestampMs: number | null,
    edgeEntityId: string | null,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const approvedBy = edge.ApprovedByUserID?.trim() || null;
    if (edge.ApprovalMode !== 'Person' || !approvedBy || disallowedAuthors.Has(approvedBy)) {
        return false;
    }
    if (earliestOriginTimestampMs === null) {
        return false;
    }
    const edgeApprovedAtMs = toTimestampMs(edge.ApprovedAt);
    if (edgeApprovedAtMs === null || edgeApprovedAtMs > earliestOriginTimestampMs) {
        return false;
    }
    const edgeCreatedAtMs = toTimestampMs(edge.__mj_CreatedAt);
    if (edge.__mj_CreatedAt != null && (edgeCreatedAtMs === null || edgeCreatedAtMs > earliestOriginTimestampMs)) {
        return false;
    }
    const edgeUpdatedAtMs = toTimestampMs(edge.__mj_UpdatedAt);
    if (edge.__mj_UpdatedAt != null && (edgeUpdatedAtMs === null || edgeUpdatedAtMs > earliestOriginTimestampMs)) {
        return false;
    }
    if (!edgeEntityId || !provider.EntityByName?.(RECORD_CHANGES_ENTITY)) {
        LogError(
            `CanonTaxonomyRatificationGuard: '${RECORD_CHANGES_ENTITY}' or '${EDGE_ENTITY}' metadata unavailable while verifying human SourcedFrom edge '${edge.ID}'; failing closed.`,
        );
        return false;
    }

    const history = await scanRecordChangeHistoryOldestFirst(
        edgeEntityId,
        edge.ID,
        'SourcedFrom edge',
        readUser,
        provider,
    );
    const createRow = history.find((row) => row.Type === 'Create');
    if (!createRow) {
        return false;
    }
    const creatorId = createRow.UserID?.trim() || null;
    if (!creatorId || disallowedAuthors.Has(creatorId)) {
        return false;
    }
    const createMs = toTimestampMs(createRow.ChangedAt);
    if (createMs === null || createMs > earliestOriginTimestampMs) {
        return false;
    }
    for (const row of history) {
        const rowMs = toTimestampMs(row.ChangedAt);
        if (rowMs === null || rowMs > earliestOriginTimestampMs) {
            return false;
        }
        if (row.UserID?.trim() && disallowedAuthors.Has(row.UserID.trim())) {
            return false;
        }
        const { actors } = extractEdgeChangeStampMetadata(row);
        for (const actor of actors) {
            if (disallowedAuthors.Has(actor)) {
                return false;
            }
        }
    }
    return true;
}

/**
 * Batched lookup returning the subset of `edgeIds` linked via `[AppliedGraphEdgeID] IN (...)` to a
 * ledger proposal authored by any user in `disallowedAuthors` (failing closed if proposal metadata is
 * unavailable or any batch query fails).
 *
 * `MJ: AI Agent Learning Cycle Proposals` records the proposal author in `UserID` (there is no
 * separate `CreatedByUserID` or `SubmittedByUserID` column on this entity). Checking `UserID` closes
 * the gap where `applyCreateEdgeProposal` (`LearningCycleProposalMaterializer.ts`) creates an edge
 * with `Origin = 'Inferred'` and `ApplyAutomaticProposalPromotion` saves it as the system user with
 * `ApprovalMode = 'AI Reviewer'`, leaving the proposal author absent from `MJ: Graph Edges` and
 * `MJ: Record Changes`.
 */
async function findDisallowedLinkedProposalEdgeIDs(
    edgeIds: readonly string[],
    disallowedAuthors: UUIDSet,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Success: boolean; readonly DisallowedEdgeIds: UUIDSet }> {
    const disallowedEdgeIds = new UUIDSet();
    let rows: Array<Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'AppliedGraphEdgeID' | 'UserID'>>;
    try {
        rows = await runAppliedGraphEdgeProposalBatches<
            Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'AppliedGraphEdgeID' | 'UserID'>
        >(edgeIds, ['ID', 'AppliedGraphEdgeID', 'UserID'], null, readUser, provider);
    } catch (err) {
        LogError(
            `CanonTaxonomyRatificationGuard: failed checking linked proposal author for SourcedFrom edge batch: ${err instanceof Error ? err.message : String(err)}; failing closed.`,
        );
        return { Success: false, DisallowedEdgeIds: disallowedEdgeIds };
    }
    for (const row of rows) {
        const edgeId = row.AppliedGraphEdgeID?.trim();
        const proposerId = row.UserID?.trim();
        if (edgeId && proposerId && disallowedAuthors.Has(proposerId)) {
            disallowedEdgeIds.Add(edgeId);
        }
    }
    return { Success: true, DisallowedEdgeIds: disallowedEdgeIds };
}

/**
 * Verifies SourcedFrom edge provenance for unbacked Taxonomy Import concepts (1367):
 * rejects any SourcedFrom edge authored (directly or via a linked ledger proposal), edited,
 * or approved by a prior/acting approver or added, modified, or approved after the origin
 * Taxonomy Import unless it is a valid non-human Content Pipeline / AI-Reviewer edge.
 */
async function isSourcedFromEdgeIndependentProvenanceValid(
    edge: SourcedFromEdgeRow,
    disallowedAuthors: UUIDSet,
    disallowedLinkedProposalEdgeIds: UUIDSet,
    earliestOriginTimestampMs: number | null,
    edgeEntityId: string | null,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    if (disallowedLinkedProposalEdgeIds.Has(edge.ID)) {
        return false;
    }
    const reviewedBy = extractEdgeAttributesReviewedBy(edge.Attributes);
    if (reviewedBy && disallowedAuthors.Has(reviewedBy)) {
        return false;
    }
    const approvedBy = edge.ApprovedByUserID?.trim() || null;
    if (approvedBy && disallowedAuthors.Has(approvedBy)) {
        return false;
    }

    const isPipelineAutoEdge =
        edge.Origin === 'Inferred' &&
        (edge.ApprovalMode === 'Policy' || edge.ApprovalMode === 'AI Reviewer') &&
        !approvedBy;
    if (isPipelineAutoEdge) {
        return isPipelineAutoSourcedFromValid(edge, disallowedAuthors, edgeEntityId, readUser, provider);
    }
    return isHumanPreImportSourcedFromValid(
        edge,
        disallowedAuthors,
        earliestOriginTimestampMs,
        edgeEntityId,
        readUser,
        provider,
    );
}

async function originProposalsDirectSourcesHaveBacking(
    originProposals: readonly AppliedOriginProposalRow[],
    targetKind: 'Concept' | 'Edge',
    targetId: string,
    readUser: UserInfo,
    docReaderUser: UserInfo | null | undefined,
    provider: IMetadataProvider,
): Promise<boolean> {
    const rv = RunView.FromMetadataProvider(provider);
    if (provider.EntityByName?.(PROPOSAL_SOURCE_ENTITY) && originProposals.length > 0) {
        const idIn = originProposals.map((p) => `'${EscapeSQLString(p.ID)}'`).join(', ');
        const srcRes = await rv.RunView<Pick<MJAIAgentLearningCycleProposalSourceEntity, 'ID' | 'ProposalID'>>(
            {
                EntityName: PROPOSAL_SOURCE_ENTITY,
                Fields: ['ID', 'ProposalID'],
                ExtraFilter: `[ProposalID] IN (${idIn})`,
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!srcRes.Success) {
            throw new Error(
                `Failed verifying proposal sources for ${targetKind.toLowerCase()} '${targetId}': ${srcRes.ErrorMessage ?? 'unknown error'}`,
            );
        }
        const originIdsWithSources = new UUIDSet(
            (srcRes.Results ?? []).map((r) => r.ProposalID).filter((id): id is string => Boolean(id?.trim())),
        );
        if (originIdsWithSources.Size > 0) {
            const graphsEntityId = provider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;
            const readerUserId = docReaderUser?.ID?.trim() || null;
            for (const orig of originProposals) {
                if (!originIdsWithSources.Has(orig.ID)) {
                    continue;
                }
                const origGraphId =
                    graphsEntityId &&
                    orig.PrimaryScopeEntityID &&
                    UUIDsEqual(orig.PrimaryScopeEntityID, graphsEntityId) &&
                    orig.PrimaryScopeRecordID?.trim()
                        ? orig.PrimaryScopeRecordID.trim()
                        : null;
                const strictOrigFacts = await ResolveProposalSourceFactsOrThrow(
                    {
                        ProposalID: orig.ID,
                        SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
                        TargetGraphID: origGraphId,
                        AppliedGraphConceptID: targetKind === 'Concept' ? targetId : null,
                        AppliedGraphEdgeID: targetKind === 'Edge' ? targetId : null,
                        // Enforce caller readability on origin document sources; never fall back to orig.UserID.
                        ProposerUser: docReaderUser ?? null,
                        ProposerUserID: readerUserId,
                        RequireStrictTaxonomyBacking: true,
                    },
                    readUser,
                    provider,
                );
                if (
                    strictOrigFacts.HasDocumentSource ||
                    strictOrigFacts.DerivedDistinctUserCount >= MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS
                ) {
                    return true;
                }
            }
        }
    }
    return false;
}

async function conceptHasIndependentBackedSourcedFromEdge(
    targetId: string,
    conceptGraphId: string | null | undefined,
    originProposals: readonly AppliedOriginProposalRow[],
    disallowedSourceAuthors: UUIDSet,
    readUser: UserInfo,
    docReaderUser: UserInfo | null | undefined,
    provider: IMetadataProvider,
): Promise<boolean> {
    const cleanGraphId = conceptGraphId?.trim() || null;
    if (!cleanGraphId) {
        LogError(
            `CanonTaxonomyRatificationGuard: unable to determine GraphID for concept '${targetId}' when verifying SourcedFrom edge provenance; failing closed.`,
        );
        return false;
    }
    if (!docReaderUser?.ID?.trim() || !provider.EntityByName?.(EDGE_ENTITY)) {
        return false;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const conceptEntityId = provider.EntityByName?.(CONCEPT_ENTITY)?.ID ?? null;
    const edgeEntityId = provider.EntityByName?.(EDGE_ENTITY)?.ID ?? null;
    const sourceEntityClause = conceptEntityId ? `[SourceEntityID] = '${EscapeSQLString(conceptEntityId)}' AND ` : '';
    const edgeRes = await rv.RunView<SourcedFromEdgeRow>(
        {
            EntityName: EDGE_ENTITY,
            Fields: [
                'ID',
                'GraphID',
                'TargetEntityID',
                'TargetRecordID',
                'Status',
                'Origin',
                'ApprovalMode',
                'ApprovedByUserID',
                'ApprovedAt',
                'Attributes',
                '__mj_CreatedAt',
                '__mj_UpdatedAt',
            ],
            ExtraFilter:
                `[GraphID] = '${EscapeSQLString(cleanGraphId)}' AND ` +
                `${sourceEntityClause}${BuildGraphEdgeEndpointMatchExpr(provider, 'SourceRecordID', targetId)} ` +
                `AND [EdgeType] = 'SourcedFrom' AND [Status] IN ('Approved', 'Provisional')`,
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        docReaderUser,
    );
    if (!edgeRes.Success) {
        throw new Error(
            `Failed checking SourcedFrom provenance on concept '${targetId}': ${edgeRes.ErrorMessage ?? 'unknown error'}`,
        );
    }
    const earliestOriginTimestampMs = resolveEarliestOriginTimestampMs(originProposals);
    const sameGraphEdges = (edgeRes.Results ?? []).filter(
        (edge) => Boolean(edge.GraphID?.trim() && UUIDsEqual(edge.GraphID, cleanGraphId)),
    );
    if (sameGraphEdges.length === 0) {
        return false;
    }
    const linkedProposalCheck = await findDisallowedLinkedProposalEdgeIDs(
        sameGraphEdges.map((edge) => edge.ID),
        disallowedSourceAuthors,
        readUser,
        provider,
    );
    if (!linkedProposalCheck.Success) {
        return false;
    }
    for (const edge of sameGraphEdges) {
        if (linkedProposalCheck.DisallowedEdgeIds.Has(edge.ID)) {
            continue;
        }
        if (!(await isSourcedFromEdgeReadableBackedDocument(edge, docReaderUser, readUser, provider))) {
            continue;
        }
        if (
            await isSourcedFromEdgeIndependentProvenanceValid(
                edge,
                disallowedSourceAuthors,
                linkedProposalCheck.DisallowedEdgeIds,
                earliestOriginTimestampMs,
                edgeEntityId,
                readUser,
                provider,
            )
        ) {
            return true;
        }
    }
    return false;
}

function findJsonPropCaseInsensitive(obj: ProposalJsonObject | null | undefined, targetKeyLower: string): unknown {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return undefined;
    }
    for (const [key, value] of Object.entries(obj)) {
        if (key.trim().toLowerCase() === targetKeyLower) {
            return value;
        }
    }
    return undefined;
}

function toRecordChangeDiff(raw: unknown): RecordChangeFieldDiff | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return null;
    }
    return raw as RecordChangeFieldDiff;
}

function extractProvisionalApproversFromRecordChangeRow(
    row: Pick<MJRecordChangeEntity, 'UserID' | 'Type' | 'ChangesJSON' | 'FullRecordJSON'>,
): string[] {
    const recovered: string[] = [];
    const addId = (val: unknown): void => {
        if (typeof val === 'string' && val.trim().length > 0) {
            recovered.push(val.trim());
        }
    };
    const changesObj = row.ChangesJSON?.trim() ? SafeJSONParse<ProposalJsonObject>(row.ChangesJSON) : null;
    const fullRecordObj = row.FullRecordJSON?.trim() ? SafeJSONParse<ProposalJsonObject>(row.FullRecordJSON) : null;

    const statusDiff = toRecordChangeDiff(findJsonPropCaseInsensitive(changesObj, 'status'));
    const approvedByDiff = toRecordChangeDiff(findJsonPropCaseInsensitive(changesObj, 'approvedbyuserid'));
    const approvalModeDiff = toRecordChangeDiff(findJsonPropCaseInsensitive(changesObj, 'approvalmode'));
    const fullStatus = findJsonPropCaseInsensitive(fullRecordObj, 'status');
    const fullApprovedBy = findJsonPropCaseInsensitive(fullRecordObj, 'approvedbyuserid');
    const fullApprovalMode = findJsonPropCaseInsensitive(fullRecordObj, 'approvalmode');

    // Leaving Provisional (e.g. Provisional -> Proposed) clears ApprovedByUserID on the row,
    // so ChangesJSON.ApprovedByUserID.oldValue directly reveals who approved Provisional.
    if (statusDiff?.oldValue === 'Provisional') {
        addId(approvedByDiff?.oldValue);
    }

    const enteredProvisional =
        statusDiff?.newValue === 'Provisional' || (row.Type === 'Create' && fullStatus === 'Provisional');
    const editedWhileProvisional = !statusDiff && fullStatus === 'Provisional';
    if (enteredProvisional || editedWhileProvisional) {
        addId(approvedByDiff?.newValue);
        addId(fullApprovedBy);
        const mode = approvalModeDiff?.newValue ?? fullApprovalMode;
        if (mode !== 'Policy' && mode !== 'AI Reviewer') {
            addId(row.UserID);
        }
    }

    return recovered;
}

async function collectInitialProvisionalApprovers(
    targetKind: 'Concept' | 'Edge',
    targetId: string,
    knownApprovedByUserId: string | null | undefined,
    knownTargetGraphId: string | null | undefined,
    originProposals: readonly AppliedOriginProposalRow[],
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly priorApprovers: UUIDSet; readonly targetGraphId: string | null }> {
    const priorApprovers = new UUIDSet();
    if (knownApprovedByUserId?.trim()) {
        priorApprovers.Add(knownApprovedByUserId.trim());
    }
    let resolvedGraphId = knownTargetGraphId?.trim() || null;
    if (!resolvedGraphId) {
        const graphsEntityId = provider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;
        for (const orig of originProposals) {
            if (
                graphsEntityId &&
                orig.PrimaryScopeEntityID &&
                UUIDsEqual(orig.PrimaryScopeEntityID, graphsEntityId) &&
                orig.PrimaryScopeRecordID?.trim()
            ) {
                resolvedGraphId = orig.PrimaryScopeRecordID.trim();
                break;
            }
        }
    }
    const rv = RunView.FromMetadataProvider(provider);
    const targetEntity = targetKind === 'Concept' ? CONCEPT_ENTITY : EDGE_ENTITY;
    const targetEntityInfo = provider.EntityByName?.(targetEntity);
    if (targetEntityInfo && (priorApprovers.Size === 0 || (targetKind === 'Concept' && !resolvedGraphId))) {
        const targetRes = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'GraphID' | 'ApprovedByUserID'>>(
            {
                EntityName: targetEntity,
                Fields: ['ID', 'GraphID', 'ApprovedByUserID'],
                ExtraFilter: `[ID] = '${EscapeSQLString(targetId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!targetRes.Success) {
            throw new Error(
                `Failed resolving initial Provisional approver for ${targetKind.toLowerCase()} '${targetId}': ${targetRes.ErrorMessage ?? 'unknown error'}`,
            );
        }
        const targetRow = targetRes.Results?.[0];
        const rowApprover = targetRow?.ApprovedByUserID?.trim();
        if (rowApprover) {
            priorApprovers.Add(rowApprover);
        }
        if (!resolvedGraphId && targetRow?.GraphID?.trim()) {
            resolvedGraphId = targetRow.GraphID.trim();
        }
    }
    const reqIds = Array.from(
        new UUIDSet(originProposals.map((p) => p.ApprovalRequestID).filter((id): id is string => Boolean(id?.trim()))),
    );
    if (reqIds.length > 0 && provider.EntityByName?.(AGENT_REQUESTS_ENTITY)) {
        const reqIn = reqIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const reqRes = await rv.RunView<Pick<MJAIAgentRequestEntity, 'ID' | 'ResponseByUserID'>>(
            {
                EntityName: AGENT_REQUESTS_ENTITY,
                Fields: ['ID', 'ResponseByUserID'],
                ExtraFilter: `[ID] IN (${reqIn})`,
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!reqRes.Success) {
            throw new Error(
                `Failed reading origin approval request approvers for ${targetKind.toLowerCase()} '${targetId}': ${reqRes.ErrorMessage ?? 'unknown error'}`,
            );
        }
        for (const req of reqRes.Results ?? []) {
            if (req.ResponseByUserID?.trim()) {
                priorApprovers.Add(req.ResponseByUserID.trim());
            }
        }
    }
    // 1354 & 1366: Scan MJ: Record Changes oldest-first with uncapped keyset paging and an
    // index-friendly RecordID predicate so 500+ edits cannot evict the initial Provisional stamp.
    if (targetEntityInfo?.ID && provider.EntityByName?.(RECORD_CHANGES_ENTITY)) {
        const rows = await scanRecordChangeHistoryOldestFirst(
            targetEntityInfo.ID,
            targetId,
            targetKind.toLowerCase(),
            readUser,
            provider,
            { ProvisionalMentionOnly: true },
        );
        for (const row of rows) {
            for (const id of extractProvisionalApproversFromRecordChangeRow(row)) {
                priorApprovers.Add(id);
            }
        }
    }
    return { priorApprovers, targetGraphId: resolvedGraphId };
}

/**
 * Enforces D61 second-human / document-backing ratification for targets created by an unbacked
 * `'Taxonomy Import'` proposal across direct entity saves, `SettleCanonProposal`, and
 * `ApplyAutomaticProposalPromotion` (Findings 1332, 1354, 1355, 1366, 1367).
 *
 * Returns `null` when transitioning to `'Approved'` is permitted, or a user-facing refusal message.
 */
export async function EvaluateUnbackedTaxonomyImportRatificationRefusal(
    input: UnbackedTaxonomyRatificationCheckInput,
    provider: IMetadataProvider,
): Promise<string | null> {
    if (
        input.ProposalHasExternalD61Backing ||
        (input.ActingUser?.ID && IsInBackedTaxonomyRatificationScope(input.TargetKind, input.TargetID, input.ActingUser.ID)) ||
        (input.TargetKind === 'Edge' && IsVerifiedNonTaxonomyEdgeInScope(input.TargetID, input.ActingUser?.ID))
    ) {
        return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    if (typeof rv.RunView !== 'function' || !provider.EntityByName?.(PROPOSAL_LEDGER_ENTITY)) {
        LogError(
            `EvaluateUnbackedTaxonomyImportRatificationRefusal: entity metadata '${PROPOSAL_LEDGER_ENTITY}' unavailable for ${input.TargetKind.toLowerCase()} '${input.TargetID}'; refusing unbacked-taxonomy ratification check (fail closed).`,
        );
        return (
            `Unbacked Taxonomy Import ${input.TargetKind.toLowerCase()} '${input.TargetID}' cannot be ratified to 'Approved' ` +
            `because '${PROPOSAL_LEDGER_ENTITY}' metadata or RunView is unavailable (fail closed).`
        );
    }
    const readUser = await ResolveSystemReadUserOrThrow(provider);
    const originProposals = await loadAppliedTaxonomyImportOriginProposals(
        input.TargetKind,
        input.TargetID,
        readUser,
        provider,
    );
    if (originProposals.length === 0) {
        return null;
    }
    const docReaderUser = input.DocumentReaderUser !== undefined ? input.DocumentReaderUser : input.ActingUser;
    const label = input.TargetKind.toLowerCase();
    if (!input.ActingUser?.ID?.trim() && !docReaderUser?.ID?.trim()) {
        return (
            `Unbacked Taxonomy Import ${label} '${input.TargetID}' cannot be ratified to 'Approved' without an ` +
            `authenticated caller to verify document backing or second-person ratification (D61).`
        );
    }
    if (
        await originProposalsDirectSourcesHaveBacking(
            originProposals,
            input.TargetKind,
            input.TargetID,
            readUser,
            docReaderUser,
            provider,
        )
    ) {
        return null;
    }
    const { priorApprovers, targetGraphId } = await collectInitialProvisionalApprovers(
        input.TargetKind,
        input.TargetID,
        input.KnownApprovedByUserID,
        input.TargetGraphID,
        originProposals,
        readUser,
        provider,
    );
    const actingUserId = input.ActingUser?.ID?.trim();
    const disallowedSourceAuthors = new UUIDSet();
    for (const priorId of priorApprovers) {
        disallowedSourceAuthors.Add(priorId);
    }
    if (actingUserId) {
        disallowedSourceAuthors.Add(actingUserId);
    }
    if (docReaderUser?.ID?.trim()) {
        disallowedSourceAuthors.Add(docReaderUser.ID.trim());
    }
    if (
        input.TargetKind === 'Concept' &&
        (await conceptHasIndependentBackedSourcedFromEdge(
            input.TargetID,
            targetGraphId,
            originProposals,
            disallowedSourceAuthors,
            readUser,
            docReaderUser,
            provider,
        ))
    ) {
        return null;
    }
    if (input.VerifyExternalD61BackingAsync && (await input.VerifyExternalD61BackingAsync())) {
        return null;
    }
    if (!actingUserId) {
        return (
            `Unbacked Taxonomy Import ${label} '${input.TargetID}' is capped at 'Provisional' until backed by a ` +
            `document or ratified to 'Approved' by a second person distinct from the initial approver (D61).`
        );
    }
    if (priorApprovers.Size === 0) {
        return (
            `Unbacked Taxonomy Import ${label} '${input.TargetID}' cannot be ratified to 'Approved' because ` +
            `the initial Provisional approver could not be verified and no document backing exists (D61).`
        );
    }
    if (priorApprovers.Has(actingUserId)) {
        return (
            `Unbacked Taxonomy Import ${label} '${input.TargetID}' is capped at 'Provisional' until backed by a ` +
            `document or ratified to 'Approved' by a second person distinct from the initial approver (D61).`
        );
    }
    return null;
}

/**
 * Evaluates whether a follow-up proposal targeting a Concept and/or Edge created by an unbacked
 * `'Taxonomy Import'` is allowed to transition it to `'Approved'`, enforcing strict taxonomy
 * backing rules (`RequireStrictTaxonomyBacking: true`) and caller readability regardless of
 * `proposal.SamplerStrategy` (Findings 1354 & 1355).
 *
 * Throws if refused, and returns `true` when verified external D61 backing exists.
 */
export async function AssertUnbackedTaxonomyProposalTargetAllowed(
    input: UnbackedTaxonomyProposalTargetGuardInput,
    provider: IMetadataProvider,
): Promise<boolean> {
    const { Proposal: proposal, Facts: facts, ActingUser: actingUser } = input;
    const docReaderUser = input.DocumentReaderUser !== undefined ? input.DocumentReaderUser : actingUser;
    const hasAuthoritativeEmployeeCorroboration =
        facts.DerivedDistinctUserCount >= MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS;

    let lazyStrictBackingPromise: Promise<boolean> | null = null;
    const verifyStrictBackingAsync =
        !hasAuthoritativeEmployeeCorroboration && facts.HasDocumentSource
            ? (): Promise<boolean> => {
                  if (!lazyStrictBackingPromise) {
                      lazyStrictBackingPromise = (async (): Promise<boolean> => {
                          if (!docReaderUser?.ID?.trim()) {
                              return false;
                          }
                          const readUser = await ResolveSystemReadUserOrThrow(provider);
                          const strictForReader = await ResolveProposalSourceFactsOrThrow(
                              {
                                  ProposalID: proposal.ID,
                                  SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
                                  TargetGraphID: facts.GraphID,
                                  AppliedGraphConceptID: proposal.AppliedGraphConceptID,
                                  AppliedGraphEdgeID: proposal.AppliedGraphEdgeID,
                                  ProposerUser: docReaderUser,
                                  ProposerUserID: docReaderUser.ID,
                                  RequireStrictTaxonomyBacking: true,
                              },
                              readUser,
                              provider,
                          );
                          const readerBacked =
                              strictForReader.HasDocumentSource ||
                              strictForReader.DerivedDistinctUserCount >= MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS;
                          if (!readerBacked) {
                              return false;
                          }
                          if (!actingUser?.ID?.trim() && strictForReader.DerivedSourceTrustCeiling === 'Untrusted External') {
                              // D32 hard floor: automatic non-human promotion never proceeds when any strict source is Untrusted External (mixed-source guard).
                              return false;
                          }
                          const proposerId = proposal.UserID?.trim() || null;
                          const isSameOrSystemProposer =
                              !proposerId ||
                              UUIDsEqual(proposerId, readUser.ID) ||
                              UUIDsEqual(proposerId, docReaderUser.ID);
                          if (isSameOrSystemProposer) {
                              return true;
                          }
                          const strictForProposer = await ResolveProposalSourceFactsOrThrow(
                              {
                                  ProposalID: proposal.ID,
                                  SamplerStrategy: TAXONOMY_IMPORT_SAMPLER_STRATEGY,
                                  TargetGraphID: facts.GraphID,
                                  AppliedGraphConceptID: proposal.AppliedGraphConceptID,
                                  AppliedGraphEdgeID: proposal.AppliedGraphEdgeID,
                                  ProposerUserID: proposerId,
                                  RequireStrictTaxonomyBacking: true,
                              },
                              readUser,
                              provider,
                          );
                          if (!actingUser?.ID?.trim() && strictForProposer.DerivedSourceTrustCeiling === 'Untrusted External') {
                              return false;
                          }
                          return (
                              strictForProposer.HasDocumentSource ||
                              strictForProposer.DerivedDistinctUserCount >= MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS
                          );
                      })();
                  }
                  return lazyStrictBackingPromise;
              }
            : undefined;

    const shouldCheckConcept =
        Boolean(proposal.AppliedGraphConceptID) &&
        (input.ForceTargetCheck || (facts.TargetConceptStatus != null && facts.TargetConceptStatus !== 'Approved'));
    if (shouldCheckConcept && proposal.AppliedGraphConceptID) {
        const refusal = await EvaluateUnbackedTaxonomyImportRatificationRefusal(
            {
                TargetKind: 'Concept',
                TargetID: proposal.AppliedGraphConceptID,
                TargetGraphID: facts.GraphID,
                ActingUser: actingUser,
                DocumentReaderUser: docReaderUser,
                ProposalHasExternalD61Backing: hasAuthoritativeEmployeeCorroboration,
                VerifyExternalD61BackingAsync: verifyStrictBackingAsync,
            },
            provider,
        );
        if (refusal) {
            throw new Error(refusal);
        }
    }

    const shouldCheckEdge =
        Boolean(proposal.AppliedGraphEdgeID) &&
        (input.ForceTargetCheck || (facts.TargetEdgeStatus != null && facts.TargetEdgeStatus !== 'Approved'));
    if (shouldCheckEdge && proposal.AppliedGraphEdgeID) {
        const refusal = await EvaluateUnbackedTaxonomyImportRatificationRefusal(
            {
                TargetKind: 'Edge',
                TargetID: proposal.AppliedGraphEdgeID,
                ActingUser: actingUser,
                DocumentReaderUser: docReaderUser,
                ProposalHasExternalD61Backing: hasAuthoritativeEmployeeCorroboration,
                VerifyExternalD61BackingAsync: verifyStrictBackingAsync,
            },
            provider,
        );
        if (refusal) {
            throw new Error(refusal);
        }
    }

    if (hasAuthoritativeEmployeeCorroboration) {
        return true;
    }
    return lazyStrictBackingPromise ? await lazyStrictBackingPromise : false;
}
