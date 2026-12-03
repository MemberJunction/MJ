/**
 * @fileoverview Configurable D28 Provisional `ReviewByDate` window, bounds validation,
 * and starvation-proof expired-provisional ratification request generator (Findings 609, 742 & 750).
 *
 * Ratification lifecycle semantics (Finding 742):
 * - **Approved** -> ratifies the expired `'Provisional'` concept or edge to `'Approved'`.
 * - **Provisional** -> extends the `'Provisional'` window with a new future `ReviewByDate`.
 * - **Rejected** -> retires the expired `'Provisional'` item (`'Deprecated'` for concepts,
 *   `'Rejected'` for edges) so it is no longer `'Provisional'` and will never be re-raised.
 *
 * @module @memberjunction/core-entities
 */

import { LogError, RunView, ServerOperationScopeManager, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentLearningCycleProposalSourceEntity,
    MJApplicationEntity,
    MJApplicationSettingEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJUserEntity,
    MJUserRoleEntity,
} from '../generated/entity_subclasses';
import {
    FormatNeutralProposalReviewRequestText,
    GRAPH_PROPOSAL_PROVISIONAL_EXPIRY_OPERATION,
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    RecordCanonProposal,
    type CanonProposalSourceInput,
} from './CanonProposalLedger';
import {
    PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
    RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
} from './CanonProposalOverrule';
import { ResolveAuthoritativeProposalFacts } from './CanonProposalScoringInputsResolver';
import { GraphEngine } from './GraphEngine';

const APPLICATION_SETTINGS_ENTITY = 'MJ: Application Settings';
const APPLICATIONS_ENTITY = 'MJ: Applications';
const KNOWLEDGE_HUB_APP_NAME = 'Knowledge Hub';
const GRAPHS_ENTITY = 'MJ: Graphs';
const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const EDGES_ENTITY = 'MJ: Graph Edges';
const USER_ROLES_ENTITY = 'MJ: User Roles';
const USERS_ENTITY = 'MJ: Users';
const MAX_PROVISIONAL_SCAN_PAGES = 100; // Bounds page iterations during starvation-proof Provisional expiry scan (Finding 760)

/** Payload discriminator for D28 expired-Provisional ratification proposals (Finding 742). */
export const PROVISIONAL_EXPIRY_RATIFICATION_PROPOSAL_KIND = 'ProvisionalExpiryRatification';
/** Host setting key in `MJ: Application Settings` (Knowledge Hub) for D28 Provisional review window days (Finding 609). */
export const PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY = 'canon.provisional.reviewWindowDays';
/** Host setting key for maximum permitted D28 Provisional review window ceiling in days (Finding 750). */
export const PROVISIONAL_MAX_REVIEW_WINDOW_DAYS_SETTING_KEY = 'canon.provisional.maxReviewWindowDays';
/** Host setting key for expired-Provisional target scan page cap (Finding 742). */
export const PROVISIONAL_MAX_EXPIRED_SCAN_ROWS_SETTING_KEY = 'canon.provisional.maxExpiredScanRows';

/** Default provisional review window in days when setting is absent or invalid (D28 / D61). */
export const DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS_VALUE = 30; // Configurable via canon.provisional.reviewWindowDays
/** Minimum permitted D28 Provisional review window in days (Finding 609). */
export const MIN_PROVISIONAL_REVIEW_WINDOW_DAYS = 1; // Rejects past or zero-day ReviewByDate values
/** Default maximum permitted D28 Provisional review window in days (Finding 609 / configurable via canon.provisional.maxReviewWindowDays). */
export const MAX_PROVISIONAL_REVIEW_WINDOW_DAYS = 365; // Default 1-year ceiling, overridable via canon.provisional.maxReviewWindowDays
const MILLIS_PER_DAY = 86_400_000;
const DEFAULT_MAX_EXPIRED_SCAN_ROWS = 100; // Default page cap per entity kind, overridable via canon.provisional.maxExpiredScanRows
const SQL_IN_CHUNK_SIZE = 200; // Bounds SQL IN clause length when loading proposals/sources for Provisional targets

/** Result returned by {@link ProcessExpiredProvisionalProposals} (Findings 609 & 742). */
export interface ExpiredProvisionalProcessingResult {
    readonly GraphID: string;
    readonly CheckedCount: number;
    readonly ExpiredCount: number;
    readonly RaisedProposalIDs: readonly string[];
    readonly RaisedApprovalRequestIDs: readonly string[];
    readonly SkippedAlreadyOpenCount: number;
    /** True when more still-Provisional targets exist beyond `StartRow + MaxRowsCap` (Finding 742). */
    readonly HasMore: boolean;
    /** Effective per-entity scan cap applied on this run (Finding 742). */
    readonly MaxRowsCap: number;
}

/** Options controlling {@link ProcessExpiredProvisionalProposals}. */
export interface ProcessExpiredProvisionalOptions {
    readonly Now?: Date;
    readonly MaxRows?: number;
    /** Optional 0-based page offset into still-Provisional targets (Finding 742). */
    readonly StartRow?: number;
}

async function readPositiveIntKnowledgeHubSetting(
    settingKey: string,
    defaultValue: number,
    minValue: number,
    maxValue: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<number> {
    if (!provider || !provider.EntityByName?.(APPLICATION_SETTINGS_ENTITY) || !provider.EntityByName?.(APPLICATIONS_ENTITY)) {
        return defaultValue;
    }
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const appRes = await rv.RunView<Pick<MJApplicationEntity, 'ID'>>(
            {
                EntityName: APPLICATIONS_ENTITY,
                Fields: ['ID'],
                ExtraFilter: `[Name] = '${EscapeSQLString(KNOWLEDGE_HUB_APP_NAME)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        const appId = appRes.Success ? appRes.Results?.[0]?.ID?.trim() || null : null;
        if (!appId) {
            LogError(
                `CanonProvisionalExpiry: '${KNOWLEDGE_HUB_APP_NAME}' application not resolved while reading '${settingKey}'; using default ${defaultValue}.`,
            );
            return defaultValue;
        }
        const res = await rv.RunView<Pick<MJApplicationSettingEntity, 'Name' | 'Value'>>(
            {
                EntityName: APPLICATION_SETTINGS_ENTITY,
                Fields: ['Name', 'Value'],
                ExtraFilter: `[Name] = '${EscapeSQLString(settingKey)}' AND [ApplicationID] = '${EscapeSQLString(appId)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            LogError(
                `CanonProvisionalExpiry: failed reading setting '${settingKey}'; using default ${defaultValue}: ${res.ErrorMessage ?? 'unknown error'}`,
            );
            return defaultValue;
        }
        if (!res.Results || res.Results.length === 0) {
            return defaultValue;
        }
        const rawValue = res.Results[0].Value;
        const parsed = Number(rawValue);
        if (Number.isFinite(parsed) && parsed >= minValue) {
            if (parsed > maxValue) {
                LogError(
                    `CanonProvisionalExpiry: clamping '${settingKey}' value '${String(rawValue)}' to maximum ${maxValue} (Finding 770).`,
                );
                return maxValue;
            }
            return Math.floor(parsed);
        }
        LogError(
            `CanonProvisionalExpiry: ignoring out-of-range '${settingKey}' value '${String(rawValue)}' (must be >= ${minValue}); using default ${defaultValue}.`,
        );
        return defaultValue;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`CanonProvisionalExpiry: error reading setting '${settingKey}'; using default ${defaultValue}: ${msg}`);
        return defaultValue;
    }
}

/**
 * Reads `canon.provisional.maxReviewWindowDays` scoped strictly to `Knowledge Hub` in
 * `MJ: Application Settings`, defaulting to 365 days (Finding 750).
 */
export async function ReadProvisionalMaxReviewWindowDays(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<number> {
    return readPositiveIntKnowledgeHubSetting(
        PROVISIONAL_MAX_REVIEW_WINDOW_DAYS_SETTING_KEY,
        MAX_PROVISIONAL_REVIEW_WINDOW_DAYS,
        MIN_PROVISIONAL_REVIEW_WINDOW_DAYS,
        3650, // Hard sanity ceiling (10 years) on admin-configured review window cap
        contextUser,
        provider,
    );
}

/**
 * Reads `canon.provisional.reviewWindowDays` scoped strictly to the `Knowledge Hub` application
 * in `MJ: Application Settings`, logging errors or out-of-range values and defaulting to 30 days
 * (Finding 609).
 */
export async function ReadProvisionalReviewWindowDays(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<number> {
    const maxDays = await ReadProvisionalMaxReviewWindowDays(contextUser, provider);
    return readPositiveIntKnowledgeHubSetting(
        PROVISIONAL_REVIEW_WINDOW_DAYS_SETTING_KEY,
        DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS_VALUE,
        MIN_PROVISIONAL_REVIEW_WINDOW_DAYS,
        maxDays,
        contextUser,
        provider,
    );
}

/**
 * Reads `canon.provisional.maxExpiredScanRows` scoped strictly to `Knowledge Hub` in
 * `MJ: Application Settings`, defaulting to 100 (Finding 742).
 */
export async function ReadProvisionalMaxExpiredScanRows(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<number> {
    return readPositiveIntKnowledgeHubSetting(
        PROVISIONAL_MAX_EXPIRED_SCAN_ROWS_SETTING_KEY,
        DEFAULT_MAX_EXPIRED_SCAN_ROWS,
        1,
        1000, // Hard sanity ceiling on targets scanned per page
        contextUser,
        provider,
    );
}

/**
 * Validates a caller-supplied `reviewByDate` string on Provisional settlement (Findings 609 & 750):
 * must parse to a valid Date strictly in the future (`> now`) and no more than `maxWindowDays`
 * (default {@link MAX_PROVISIONAL_REVIEW_WINDOW_DAYS}) ahead.
 */
export function ValidateProvisionalReviewByDate(
    rawValue: string,
    now: Date = new Date(),
    maxWindowDays: number = MAX_PROVISIONAL_REVIEW_WINDOW_DAYS,
): Date {
    const effectiveMaxDays =
        Number.isFinite(maxWindowDays) && maxWindowDays >= MIN_PROVISIONAL_REVIEW_WINDOW_DAYS
            ? Math.floor(maxWindowDays)
            : MAX_PROVISIONAL_REVIEW_WINDOW_DAYS;
    const trimmed = rawValue.trim();
    const parsedMs = Date.parse(trimmed);
    if (!trimmed || Number.isNaN(parsedMs)) {
        throw new Error(
            `Invalid reviewByDate '${rawValue}': must be a valid ISO-8601 date strictly in the future and within ${effectiveMaxDays} days (D28).`,
        );
    }
    const maxMs = now.getTime() + effectiveMaxDays * MILLIS_PER_DAY;
    if (parsedMs <= now.getTime()) {
        throw new Error(
            `Invalid reviewByDate '${trimmed}': must be strictly in the future (after ${now.toISOString()}, D28).`,
        );
    }
    if (parsedMs > maxMs) {
        throw new Error(
            `Invalid reviewByDate '${trimmed}': exceeds maximum Provisional review window of ${effectiveMaxDays} days (D28).`,
        );
    }
    return new Date(parsedMs);
}

interface ProposalExpiryCandidate {
    readonly ID: string;
    readonly Title: string;
    readonly Claim: string;
    readonly ReviewByDate: Date;
    readonly IsConcept: boolean;
    readonly TargetID: string;
}

/**
 * Starvation-proof D28 expired-Provisional scanner (Findings 609 & 742):
 * 1. Verifies `Use` permission on `graphId` (A36).
 * 2. Queries STILL-`'Provisional'` concepts & edges directly in SQL (`[Status] = 'Provisional'`),
 *    paged by `StartRow` + `MaxRows` (configured via `canon.provisional.maxExpiredScanRows`) and
 *    reporting `HasMore` so ratified/retired historical items can NEVER starve newer expiries.
 * 3. Loads `Applied` proposals with `ReviewByDate IS NOT NULL` for those Provisional targets, takes
 *    the latest `ReviewByDate` per target (so a newer window extension supersedes an older date),
 *    and selects targets whose latest `ReviewByDate <= now`.
 * 4. Throws on EVERY failed database read (zero silent empty fallbacks).
 * 5. Raises idempotent non-waking `Workflow Telemetry` ratification proposals addressed to the
 *    source's D61 configured approver (`SourceApproverUserID`) when present.
 */
export async function ProcessExpiredProvisionalProposals(
    graphId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: ProcessExpiredProvisionalOptions,
): Promise<ExpiredProvisionalProcessingResult> {
    const trimmedGraphId = (graphId ?? '').trim();
    if (!trimmedGraphId) {
        throw new Error('ProcessExpiredProvisionalProposals requires a non-empty graphId.');
    }
    const canUse = await GraphEngine.Instance.CanUserUseGraph(contextUser, trimmedGraphId, provider);
    if (!canUse) {
        throw new Error(
            `User '${contextUser.Name || contextUser.ID}' lacks Use permission on graph '${trimmedGraphId}' to process expired Provisional items (A36).`,
        );
    }
    const now = options?.Now ?? new Date();
    const configuredCap = await ReadProvisionalMaxExpiredScanRows(contextUser, provider);
    const maxRows =
        typeof options?.MaxRows === 'number' && Number.isFinite(options.MaxRows) && options.MaxRows > 0
            ? Math.min(1000, Math.floor(options.MaxRows))
            : configuredCap;
    const startRow =
        typeof options?.StartRow === 'number' && Number.isFinite(options.StartRow) && options.StartRow > 0
            ? Math.floor(options.StartRow)
            : 0;

    const graphsEntityId = provider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;
    // Finding 760: page across ALL still-Provisional targets until maxRows expired items are found
    // or all pages are exhausted so non-expired Provisional items on earlier pages can NEVER starve expiries.
    // Finding 760: load open expiry keys up front so targets that ALREADY have an open ratification
    // proposal cannot starve expired targets on later pages either!
    const openProblemKeys = await loadOpenExpiryProblemKeys(trimmedGraphId, graphsEntityId, contextUser, provider);
    const seenOpenSkipKeys = new Set<string>();
    let checkedCount = 0;
    let skippedAlreadyOpen = 0;
    let currentStart = startRow;
    let hasMore = false;
    const expiredCandidates: ProposalExpiryCandidate[] = [];
    const seenExpiredKeys = new Set<string>();

    for (let pageIndex = 0; pageIndex < MAX_PROVISIONAL_SCAN_PAGES; pageIndex++) {
        const page = await loadStillProvisionalTargetsPage(
            trimmedGraphId,
            currentStart,
            maxRows,
            contextUser,
            provider,
        );
        const pageChecked = page.conceptIds.length + page.edgeIds.length;
        checkedCount += pageChecked;
        hasMore = page.hasMore;
        if (pageChecked === 0) {
            break;
        }
        const pageExpired = await loadExpiredProposalsForProvisionalTargets(
            trimmedGraphId,
            graphsEntityId,
            page.conceptIds,
            page.edgeIds,
            now,
            contextUser,
            provider,
        );
        for (const cand of pageExpired) {
            const key = `${cand.IsConcept ? 'c' : 'e'}:${NormalizeUUID(cand.TargetID)}`;
            const problemKey = `canon:provisional-expiry:${cand.IsConcept ? 'concept' : 'edge'}:${NormalizeUUID(cand.TargetID)}`;
            if (openProblemKeys.has(problemKey)) {
                if (!seenOpenSkipKeys.has(key)) {
                    seenOpenSkipKeys.add(key);
                    skippedAlreadyOpen++;
                }
                continue;
            }
            if (!seenExpiredKeys.has(key)) {
                seenExpiredKeys.add(key);
                expiredCandidates.push(cand);
            }
        }
        if (expiredCandidates.length >= maxRows || !page.hasMore) {
            break;
        }
        currentStart += maxRows;
    }

    const boundedExpired = expiredCandidates
        .sort((a, b) => a.ReviewByDate.getTime() - b.ReviewByDate.getTime())
        .slice(0, maxRows);
    if (expiredCandidates.length > maxRows) {
        hasMore = true;
    }
    if (boundedExpired.length === 0) {
        return {
            GraphID: trimmedGraphId,
            CheckedCount: checkedCount,
            ExpiredCount: skippedAlreadyOpen,
            RaisedProposalIDs: [],
            RaisedApprovalRequestIDs: [],
            SkippedAlreadyOpenCount: skippedAlreadyOpen,
            HasMore: hasMore,
            MaxRowsCap: maxRows,
        };
    }

    const sourcesByProposalId = await loadOriginalProposalSources(
        boundedExpired.map((c) => c.ID),
        contextUser,
        provider,
    );

    const raisedProposalIDs: string[] = [];
    const raisedApprovalRequestIDs: string[] = [];

    for (const item of boundedExpired) {
        const problemKey = `canon:provisional-expiry:${item.IsConcept ? 'concept' : 'edge'}:${NormalizeUUID(item.TargetID)}`;
        openProblemKeys.add(problemKey);
        const copiedSources = sourcesByProposalId.Get(item.ID) ?? [];
        const reviewByIso = item.ReviewByDate.toISOString();
        const approver = await resolveD61SourceApproverForOriginProposal(
            item,
            trimmedGraphId,
            RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
            contextUser,
            provider,
        );
        // Finding 763: when D61 approver is a role without a specific user, resolve an active user in that role.
        const requestForUserID =
            approver.SourceApproverUserID ??
            (approver.SourceApproverRoleID
                ? await resolveActiveUserForRole(approver.SourceApproverRoleID, contextUser, provider)
                : null);

        const baseRequestText = FormatNeutralProposalReviewRequestText({
            ProposalType: RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
            GraphID: trimmedGraphId,
            ...(item.IsConcept ? { ConceptID: item.TargetID } : { EdgeID: item.TargetID }),
        });
        // Finding 764: state in plain words what Reject and Provisional extension will do before the steward decides.
        const ratificationRequestText =
            `${baseRequestText}\n\n` +
            `Provisional review window expired on ${reviewByIso}.\n` +
            `- Approving ratifies this ${item.IsConcept ? 'concept' : 'edge'} from Provisional to Approved.\n` +
            `- Rejecting this request will retire the provisional item (${item.IsConcept ? 'concept becomes Deprecated' : 'edge becomes Rejected'}).\n` +
            `- Choosing Provisional extends the review window and requires a written reason (extensionReason).` +
            (approver.SourceApproverRoleID ? `\n- Designated D61 approver role ID: ${approver.SourceApproverRoleID}.` : '');

        const recorded = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_PROVISIONAL_EXPIRY_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: contextUser.ID,
            },
            () =>
                RecordCanonProposal(
                    {
                        ProposalType: RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
                        SamplerStrategy: PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
                        GraphID: trimmedGraphId,
                        Title: `Ratify expired Provisional item (${item.Title})`.slice(0, 255),
                        Claim: `Provisional review window expired on ${reviewByIso}; steward ratification or retirement required (D28). Original claim: ${item.Claim}`,
                        Rationale: `D28 Provisional ReviewByDate (${reviewByIso}) passed while target remained Provisional. Approving ratifies to Approved; rejecting retires the Provisional target; extending Provisional requires a written reason.`,
                        ProblemKey: problemKey,
                        AppliedGraphConceptID: item.IsConcept ? item.TargetID : null,
                        AppliedGraphEdgeID: item.IsConcept ? null : item.TargetID,
                        ProposedPayload: {
                            proposalKind: PROVISIONAL_EXPIRY_RATIFICATION_PROPOSAL_KIND,
                            graphId: trimmedGraphId,
                            ...(item.IsConcept ? { conceptId: item.TargetID } : { edgeId: item.TargetID }),
                            originProposalId: item.ID,
                            expiredReviewByDate: reviewByIso,
                            ...(approver.SourceApproverUserID ? { sourceApproverUserId: approver.SourceApproverUserID } : {}),
                            ...(approver.SourceApproverRoleID ? { sourceApproverRoleId: approver.SourceApproverRoleID } : {}),
                        },
                        Sources: copiedSources,
                        ReviewRequest: {
                            RequestTypeName: LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME,
                            RequestText: ratificationRequestText,
                            RequestForUserID: requestForUserID,
                        },
                    },
                    contextUser,
                    provider,
                ),
        );
        raisedProposalIDs.push(recorded.ProposalID);
        if (recorded.ApprovalRequestID) {
            raisedApprovalRequestIDs.push(recorded.ApprovalRequestID);
        }
    }

    return {
        GraphID: trimmedGraphId,
        CheckedCount: checkedCount,
        ExpiredCount: boundedExpired.length,
        RaisedProposalIDs: raisedProposalIDs,
        RaisedApprovalRequestIDs: raisedApprovalRequestIDs,
        SkippedAlreadyOpenCount: skippedAlreadyOpen,
        HasMore: hasMore,
        MaxRowsCap: maxRows,
    };
}

async function resolveActiveUserForRole(
    roleId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    if (!provider.EntityByName?.(USER_ROLES_ENTITY)) {
        return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const urRes = await rv.RunView<Pick<MJUserRoleEntity, 'UserID'>>(
        {
            EntityName: USER_ROLES_ENTITY,
            Fields: ['UserID'],
            ExtraFilter: `[RoleID] = '${EscapeSQLString(roleId)}'`,
            OrderBy: 'UserID ASC',
            MaxRows: 50,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!urRes.Success) {
        throw new Error(
            `ProcessExpiredProvisionalProposals failed resolving users for approver role '${roleId}': ${urRes.ErrorMessage ?? 'unknown error'}`,
        );
    }
    const candidateUserIds = Array.from(new UUIDSet((urRes.Results ?? []).map((r) => r.UserID).filter((id): id is string => Boolean(id))));
    if (candidateUserIds.length === 0) {
        return null;
    }
    if (!provider.EntityByName?.(USERS_ENTITY)) {
        return candidateUserIds[0];
    }
    const userRes = await rv.RunView<Pick<MJUserEntity, 'ID' | 'IsActive'>>(
        {
            EntityName: USERS_ENTITY,
            Fields: ['ID', 'IsActive'],
            ExtraFilter: `[ID] IN (${candidateUserIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')}) AND [IsActive] = 1`,
            OrderBy: 'ID ASC',
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!userRes.Success) {
        throw new Error(
            `ProcessExpiredProvisionalProposals failed checking active users for approver role '${roleId}': ${userRes.ErrorMessage ?? 'unknown error'}`,
        );
    }
    return userRes.Results?.[0]?.ID ?? null;
}

async function resolveD61SourceApproverForOriginProposal(
    item: ProposalExpiryCandidate,
    graphId: string,
    proposalType: MJAIAgentLearningCycleProposalEntity['ProposalType'],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly SourceApproverUserID: string | null; readonly SourceApproverRoleID: string | null }> {
    const facts = await ResolveAuthoritativeProposalFacts(
        {
            ProposalID: item.ID,
            ProposalType: proposalType,
            GraphID: graphId,
            AppliedGraphConceptID: item.IsConcept ? item.TargetID : null,
            AppliedGraphEdgeID: item.IsConcept ? null : item.TargetID,
            ProposerUserID: contextUser.ID,
        },
        provider,
    );
    return {
        SourceApproverUserID: facts.SourceApproverUserID ?? null,
        SourceApproverRoleID: facts.SourceApproverRoleID ?? null,
    };
}

async function loadStillProvisionalTargetsPage(
    graphId: string,
    startRow: number,
    maxRows: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly conceptIds: string[]; readonly edgeIds: string[]; readonly hasMore: boolean }> {
    const rv = RunView.FromMetadataProvider(provider);
    const escapedGraph = EscapeSQLString(graphId);
    const [conceptRes, edgeRes] = await Promise.all([
        rv.RunView<Pick<MJGraphConceptEntity, 'ID'>>(
            {
                EntityName: CONCEPTS_ENTITY,
                Fields: ['ID'],
                ExtraFilter: `[GraphID] = '${escapedGraph}' AND [Status] = 'Provisional'`,
                OrderBy: 'ID ASC',
                StartRow: startRow,
                MaxRows: maxRows + 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        ),
        rv.RunView<Pick<MJGraphEdgeEntity, 'ID'>>(
            {
                EntityName: EDGES_ENTITY,
                Fields: ['ID'],
                ExtraFilter: `[GraphID] = '${escapedGraph}' AND [Status] = 'Provisional'`,
                OrderBy: 'ID ASC',
                StartRow: startRow,
                MaxRows: maxRows + 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        ),
    ]);
    if (!conceptRes.Success) {
        throw new Error(
            `ProcessExpiredProvisionalProposals failed querying Provisional concepts: ${conceptRes.ErrorMessage ?? 'unknown error'}`,
        );
    }
    if (!edgeRes.Success) {
        throw new Error(
            `ProcessExpiredProvisionalProposals failed querying Provisional edges: ${edgeRes.ErrorMessage ?? 'unknown error'}`,
        );
    }
    const rawConcepts = (conceptRes.Results ?? []).map((r) => r.ID).filter((id): id is string => Boolean(id));
    const rawEdges = (edgeRes.Results ?? []).map((r) => r.ID).filter((id): id is string => Boolean(id));
    const hasMore = rawConcepts.length > maxRows || rawEdges.length > maxRows;
    return {
        conceptIds: rawConcepts.slice(0, maxRows),
        edgeIds: rawEdges.slice(0, maxRows),
        hasMore,
    };
}

async function loadExpiredProposalsForProvisionalTargets(
    graphId: string,
    graphsEntityId: string | null,
    conceptIds: readonly string[],
    edgeIds: readonly string[],
    now: Date,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ProposalExpiryCandidate[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
    const escapedGraph = EscapeSQLString(graphId);
    type RowShape = Pick<
        MJAIAgentLearningCycleProposalEntity,
        'ID' | 'Title' | 'Claim' | 'ReviewByDate' | 'AppliedGraphConceptID' | 'AppliedGraphEdgeID'
    >;

    const latestByTarget = new Map<string, ProposalExpiryCandidate>();
    const ingestRows = (rows: readonly RowShape[], isConcept: boolean): void => {
        for (const p of rows) {
            const targetId = isConcept ? p.AppliedGraphConceptID : p.AppliedGraphEdgeID;
            if (!targetId || !p.ReviewByDate) continue;
            const reviewMs = p.ReviewByDate instanceof Date ? p.ReviewByDate.getTime() : Date.parse(String(p.ReviewByDate));
            if (!Number.isFinite(reviewMs)) continue;
            const key = `${isConcept ? 'c' : 'e'}:${NormalizeUUID(targetId)}`;
            const existing = latestByTarget.get(key);
            if (!existing || reviewMs > existing.ReviewByDate.getTime()) {
                latestByTarget.set(key, {
                    ID: p.ID,
                    Title: p.Title,
                    Claim: p.Claim,
                    ReviewByDate: new Date(reviewMs),
                    IsConcept: isConcept,
                    TargetID: targetId,
                });
            }
        }
    };

    const queryTargetBatch = async (ids: readonly string[], column: 'AppliedGraphConceptID' | 'AppliedGraphEdgeID', isConcept: boolean): Promise<void> => {
        for (let offset = 0; offset < ids.length; offset += SQL_IN_CHUNK_SIZE) {
            const chunk = ids.slice(offset, offset + SQL_IN_CHUNK_SIZE);
            const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const res = await rv.RunView<RowShape>(
                {
                    EntityName: PROPOSAL_LEDGER_ENTITY,
                    Fields: ['ID', 'Title', 'Claim', 'ReviewByDate', 'AppliedGraphConceptID', 'AppliedGraphEdgeID'],
                    ExtraFilter:
                        `${scopeClause}[PrimaryScopeRecordID] = '${escapedGraph}' AND [Status] = 'Applied' ` +
                        `AND [ReviewByDate] IS NOT NULL AND [${column}] IN (${inList})`,
                    OrderBy: 'ReviewByDate DESC',
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
                contextUser,
            );
            if (!res.Success) {
                throw new Error(
                    `ProcessExpiredProvisionalProposals failed querying Applied proposals by ${column}: ${res.ErrorMessage ?? 'unknown error'}`,
                );
            }
            ingestRows(res.Results ?? [], isConcept);
        }
    };

    await queryTargetBatch(conceptIds, 'AppliedGraphConceptID', true);
    await queryTargetBatch(edgeIds, 'AppliedGraphEdgeID', false);

    const nowMs = now.getTime();
    return Array.from(latestByTarget.values())
        .filter((c) => c.ReviewByDate.getTime() <= nowMs)
        .sort((a, b) => a.ReviewByDate.getTime() - b.ReviewByDate.getTime());
}

async function loadOpenExpiryProblemKeys(
    graphId: string,
    graphsEntityId: string | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<Set<string>> {
    const rv = RunView.FromMetadataProvider(provider);
    const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
    const res = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ProblemKey'>>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ProblemKey'],
            ExtraFilter: `${scopeClause}[PrimaryScopeRecordID] = '${EscapeSQLString(graphId)}' AND [Status] IN ('Draft', 'Awaiting Approval') AND [ProblemKey] LIKE 'canon:provisional-expiry:%'`,
            IgnoreMaxRows: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(
            `ProcessExpiredProvisionalProposals failed querying open expiry problem keys: ${res.ErrorMessage ?? 'unknown error'}`,
        );
    }
    const keys = new Set<string>();
    for (const row of res.Results ?? []) {
        if (row.ProblemKey) keys.add(row.ProblemKey);
    }
    return keys;
}

async function loadOriginalProposalSources(
    proposalIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDMap<CanonProposalSourceInput[]>> {
    const map = new UUIDMap<CanonProposalSourceInput[]>();
    const uniqueIds = Array.from(new UUIDSet(proposalIds));
    if (uniqueIds.length === 0) return map;
    const rv = RunView.FromMetadataProvider(provider);
    for (let offset = 0; offset < uniqueIds.length; offset += SQL_IN_CHUNK_SIZE) {
        const chunk = uniqueIds.slice(offset, offset + SQL_IN_CHUNK_SIZE);
        const res = await rv.RunView<
            Pick<
                MJAIAgentLearningCycleProposalSourceEntity,
                | 'ProposalID'
                | 'SourceNoteID'
                | 'SourceAgentRunID'
                | 'SourceConversationDetailID'
                | 'SourceGraphConceptID'
                | 'SourceGraphEdgeID'
                | 'SourceEntityID'
                | 'SourceRecordID'
                | 'Role'
                | 'TrustTierAtSnapshot'
            >
        >(
            {
                EntityName: PROPOSAL_SOURCE_ENTITY,
                Fields: [
                    'ProposalID',
                    'SourceNoteID',
                    'SourceAgentRunID',
                    'SourceConversationDetailID',
                    'SourceGraphConceptID',
                    'SourceGraphEdgeID',
                    'SourceEntityID',
                    'SourceRecordID',
                    'Role',
                    'TrustTierAtSnapshot',
                ],
                ExtraFilter: `[ProposalID] IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(
                `ProcessExpiredProvisionalProposals failed querying origin proposal sources: ${res.ErrorMessage ?? 'unknown error'}`,
            );
        }
        for (const s of res.Results ?? []) {
            const list = map.Get(s.ProposalID) ?? [];
            if (s.SourceEntityID && s.SourceRecordID) {
                list.push({ Kind: 'Record', EntityID: s.SourceEntityID, RecordID: s.SourceRecordID, Role: s.Role, TrustTier: s.TrustTierAtSnapshot });
            } else if (s.SourceGraphConceptID) {
                list.push({ Kind: 'GraphConcept', GraphConceptID: s.SourceGraphConceptID, Role: s.Role, TrustTier: s.TrustTierAtSnapshot });
            } else if (s.SourceGraphEdgeID) {
                list.push({ Kind: 'GraphEdge', GraphEdgeID: s.SourceGraphEdgeID, Role: s.Role, TrustTier: s.TrustTierAtSnapshot });
            } else if (s.SourceNoteID) {
                list.push({ Kind: 'Note', NoteID: s.SourceNoteID, Role: s.Role, TrustTier: s.TrustTierAtSnapshot });
            } else if (s.SourceAgentRunID) {
                list.push({ Kind: 'AgentRun', AgentRunID: s.SourceAgentRunID, Role: s.Role, TrustTier: s.TrustTierAtSnapshot });
            } else if (s.SourceConversationDetailID) {
                list.push({ Kind: 'ConversationDetail', ConversationDetailID: s.SourceConversationDetailID, Role: s.Role, TrustTier: s.TrustTierAtSnapshot });
            }
            map.Set(s.ProposalID, list);
        }
    }
    return map;
}
