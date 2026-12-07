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
import { IsInBackedTaxonomyRatificationScope } from './canonProposalInternalScopes';
import { ResolveGraphOverlayActivationState, ResolveGraphOverlayTargetGraphIDs } from './GraphOverlayConfig';

const CONCEPT_ENTITY = 'MJ: Graph Concepts';
const EDGE_ENTITY = 'MJ: Graph Edges';
const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';
const CONTENT_ITEM_CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const CONTENT_SOURCES_ENTITY = 'MJ: Content Sources';
const RECORD_CHANGES_ENTITY = 'MJ: Record Changes';
const GRAPHS_ENTITY = 'MJ: Graphs';

/** Page size when scanning `MJ: Record Changes` for prior Provisional approvers (balances round-trips vs payload size). */
const INITIAL_PROVISIONAL_APPROVER_HISTORY_PAGE_SIZE = 50;
/** Maximum pages scanned (500 newest rows) when recovering prior Provisional approvers across status downgrades (1354). */
const MAX_INITIAL_PROVISIONAL_APPROVER_HISTORY_PAGES = 10;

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
}

interface RecordChangeFieldDiff {
    readonly oldValue?: unknown;
    readonly newValue?: unknown;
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
            Fields: ['ID', 'ApprovalRequestID', 'UserID', 'PrimaryScopeEntityID', 'PrimaryScopeRecordID', 'Status', 'SamplerStrategy'],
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

async function isContentSourceEnabledForGraph(
    contentSourceId: string | null | undefined,
    graphId: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const trimmedId = contentSourceId?.trim();
    if (!trimmedId || !provider.EntityByName?.(CONTENT_SOURCES_ENTITY)) {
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
        if (!itemRes.Success || !itemRes.Results?.length) {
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
        const contentItemId = chunkRes.Success ? chunkRes.Results?.[0]?.ContentItemID?.trim() : null;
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
        if (!itemRes.Success || !itemRes.Results?.length) {
            return false;
        }
        return isContentSourceEnabledForGraph(itemRes.Results[0].ContentSourceID, edge.GraphID, readUser, provider);
    }

    return false;
}

async function originTaxonomyProposalsHaveSourceBacking(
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
    // Should-fix #1: only count Approved or Provisional SourcedFrom edges whose document target
    // exists, is backed by an enabled graph-matching Content Source, and is readable by the caller.
    if (targetKind === 'Concept' && docReaderUser?.ID?.trim() && provider.EntityByName?.(EDGE_ENTITY)) {
        const conceptEntityId = provider.EntityByName?.(CONCEPT_ENTITY)?.ID ?? null;
        const sourceEntityClause = conceptEntityId ? `[SourceEntityID] = '${EscapeSQLString(conceptEntityId)}' AND ` : '';
        const edgeRes = await rv.RunView<
            Pick<MJGraphEdgeEntity, 'ID' | 'GraphID' | 'TargetEntityID' | 'TargetRecordID' | 'Status'>
        >(
            {
                EntityName: EDGE_ENTITY,
                Fields: ['ID', 'GraphID', 'TargetEntityID', 'TargetRecordID', 'Status'],
                ExtraFilter:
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
        for (const edge of edgeRes.Results ?? []) {
            if (await isSourcedFromEdgeReadableBackedDocument(edge, docReaderUser, readUser, provider)) {
                return true;
            }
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
    originProposals: readonly AppliedOriginProposalRow[],
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    const priorApprovers = new UUIDSet();
    if (knownApprovedByUserId?.trim()) {
        priorApprovers.Add(knownApprovedByUserId.trim());
    }
    const rv = RunView.FromMetadataProvider(provider);
    const targetEntity = targetKind === 'Concept' ? CONCEPT_ENTITY : EDGE_ENTITY;
    const targetEntityInfo = provider.EntityByName?.(targetEntity);
    if (priorApprovers.Size === 0 && targetEntityInfo) {
        const targetRes = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'ApprovedByUserID'>>(
            {
                EntityName: targetEntity,
                Fields: ['ID', 'ApprovedByUserID'],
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
        const rowApprover = targetRes.Results?.[0]?.ApprovedByUserID?.trim();
        if (rowApprover) {
            priorApprovers.Add(rowApprover);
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
    // 1354: Always scan MJ: Record Changes so downgrading Provisional -> Proposed -> Approved
    // (which clears ApprovedByUserID on the current row) cannot erase the initial Provisional approver.
    if (targetEntityInfo?.ID && provider.EntityByName?.(RECORD_CHANGES_ENTITY)) {
        const lowerId = EscapeSQLString(targetId.trim().toLowerCase());
        const rcFilter =
            `[EntityID] = '${EscapeSQLString(targetEntityInfo.ID)}' ` +
            `AND LOWER([RecordID]) IN ('${lowerId}', 'id|${lowerId}')`;
        for (let page = 0; page < MAX_INITIAL_PROVISIONAL_APPROVER_HISTORY_PAGES; page++) {
            const rcRes = await rv.RunView<
                Pick<MJRecordChangeEntity, 'UserID' | 'Type' | 'ChangesJSON' | 'FullRecordJSON'>
            >(
                {
                    EntityName: RECORD_CHANGES_ENTITY,
                    Fields: ['UserID', 'Type', 'ChangesJSON', 'FullRecordJSON'],
                    ExtraFilter: rcFilter,
                    // Tiebreak by ID DESC so concurrent same-timestamp rows never duplicate/skip across pages.
                    OrderBy: 'ChangedAt DESC, ID DESC',
                    StartRow: page * INITIAL_PROVISIONAL_APPROVER_HISTORY_PAGE_SIZE,
                    MaxRows: INITIAL_PROVISIONAL_APPROVER_HISTORY_PAGE_SIZE,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                readUser,
            );
            if (!rcRes.Success) {
                throw new Error(
                    `Failed reading audit history for ${targetKind.toLowerCase()} '${targetId}': ${rcRes.ErrorMessage ?? 'unknown error'}`,
                );
            }
            const rows = rcRes.Results ?? [];
            for (const row of rows) {
                for (const id of extractProvisionalApproversFromRecordChangeRow(row)) {
                    priorApprovers.Add(id);
                }
            }
            if (rows.length < INITIAL_PROVISIONAL_APPROVER_HISTORY_PAGE_SIZE) {
                break;
            }
        }
    }
    return priorApprovers;
}

/**
 * Enforces D61 second-human / document-backing ratification for targets created by an unbacked
 * `'Taxonomy Import'` proposal across direct entity saves, `SettleCanonProposal`, and
 * `ApplyAutomaticProposalPromotion` (Findings 1332, 1354, 1355).
 *
 * Returns `null` when transitioning to `'Approved'` is permitted, or a user-facing refusal message.
 */
export async function EvaluateUnbackedTaxonomyImportRatificationRefusal(
    input: UnbackedTaxonomyRatificationCheckInput,
    provider: IMetadataProvider,
): Promise<string | null> {
    if (
        input.ProposalHasExternalD61Backing ||
        (input.ActingUser?.ID && IsInBackedTaxonomyRatificationScope(input.TargetKind, input.TargetID, input.ActingUser.ID))
    ) {
        return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    if (typeof rv.RunView !== 'function' || !provider.EntityByName?.(PROPOSAL_LEDGER_ENTITY)) {
        if (typeof rv.RunView === 'function') {
            LogError(
                `EvaluateUnbackedTaxonomyImportRatificationRefusal: entity metadata '${PROPOSAL_LEDGER_ENTITY}' unavailable for ${input.TargetKind.toLowerCase()} '${input.TargetID}'; skipping unbacked-taxonomy ratification lookup.`,
            );
        }
        return null;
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
        await originTaxonomyProposalsHaveSourceBacking(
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
    if (input.VerifyExternalD61BackingAsync && (await input.VerifyExternalD61BackingAsync())) {
        return null;
    }
    const actingUserId = input.ActingUser?.ID?.trim();
    if (!actingUserId) {
        return (
            `Unbacked Taxonomy Import ${label} '${input.TargetID}' is capped at 'Provisional' until backed by a ` +
            `document or ratified to 'Approved' by a second person distinct from the initial approver (D61).`
        );
    }
    const priorApprovers = await collectInitialProvisionalApprovers(
        input.TargetKind,
        input.TargetID,
        input.KnownApprovedByUserID,
        originProposals,
        readUser,
        provider,
    );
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
