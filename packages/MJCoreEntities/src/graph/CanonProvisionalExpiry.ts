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

import { CompositeKey, DatabaseProviderBase, LogError, RunView, ServerOperationScopeManager, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentLearningCycleProposalSourceEntity,
    MJAIAgentNoteEntity,
    MJApplicationEntity,
    MJApplicationSettingEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJUserEntity,
    MJUserRoleEntity,
} from '../generated/entity_subclasses';
import {
    AcquireCanonResourceLockInTx,
    BuildProvisionalTargetLockKey,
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
const NOTES_ENTITY = 'MJ: AI Agent Notes';
const USER_ROLES_ENTITY = 'MJ: User Roles';
const USERS_ENTITY = 'MJ: Users';
const USER_ROLE_PAGE_SIZE = 50; // Page size when scanning MJ: User Roles for an active approver (Finding 790)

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
    /** True when more due Provisional proposals exist beyond this page (Findings 742 & 783). */
    readonly HasMore: boolean;
    /** Next `StartRow` offset to resume scanning when `HasMore` is true (Finding 783). */
    readonly NextStartRow?: number;
    /** Effective per-entity scan cap applied on this run (Finding 742). */
    readonly MaxRowsCap: number;
    /** Non-fatal per-item failures isolated so one bad item never aborts the graph sweep (Opus R12-L2). */
    readonly FailedItemErrors?: ReadonlyArray<{ readonly TargetID: string; readonly Error: string }>;
}

/** Options controlling {@link ProcessExpiredProvisionalProposals}. */
export interface ProcessExpiredProvisionalOptions {
    readonly Now?: Date;
    readonly MaxRows?: number;
    /** Optional 0-based page offset into still-Provisional targets (Finding 742). */
    readonly StartRow?: number;
    /** Optional cooperative cancellation signal checked before each target and write (Astra R15-M13). */
    readonly AbortSignal?: AbortSignal;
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

type ProvisionalTargetKind = 'Concept' | 'Edge' | 'Note';

interface ProposalExpiryCandidate {
    readonly ID: string;
    readonly RootOriginProposalID?: string | null;
    readonly Title: string;
    readonly Claim: string;
    readonly ReviewByDate: Date;
    readonly TargetKind: ProvisionalTargetKind;
    readonly IsConcept: boolean;
    readonly TargetID: string;
    readonly TargetAgentID?: string | null;
    readonly CompanyID?: string | null;
    readonly UserID?: string | null;
}

/** Sentinel graph label returned in {@link ExpiredProvisionalProcessingResult.GraphID} for graphless Provisional note sweeps. */
export const PROVISIONAL_NOTES_SWEEP_SCOPE_ID = 'notes';

/**
 * D28 expired-Provisional scanner for non-graph-scoped Provisional `MJ: AI Agent Notes`
 * (e.g., `Supersede Notes` and `Create Note` proposals capped at `Provisional` by the
 * monotonic trust ceiling — Opus R12-M9).
 */
export async function ProcessExpiredProvisionalNoteProposals(
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: ProcessExpiredProvisionalOptions,
): Promise<ExpiredProvisionalProcessingResult> {
    if (!provider.EntityByName?.(NOTES_ENTITY)) {
        return {
            GraphID: PROVISIONAL_NOTES_SWEEP_SCOPE_ID,
            CheckedCount: 0,
            ExpiredCount: 0,
            RaisedProposalIDs: [],
            RaisedApprovalRequestIDs: [],
            SkippedAlreadyOpenCount: 0,
            HasMore: false,
            NextStartRow: 0,
            MaxRowsCap: DEFAULT_MAX_EXPIRED_SCAN_ROWS,
        };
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
    const openProblemKeys = await loadOpenExpiryProblemKeys(null, graphsEntityId, contextUser, provider);
    const scan = await collectExpiredProvisionalCandidates({
        GraphID: null,
        GraphsEntityID: graphsEntityId,
        Now: now,
        StartRow: startRow,
        MaxRows: maxRows,
        OpenProblemKeys: openProblemKeys,
        ContextUser: contextUser,
        Provider: provider,
    });
    if (scan.Candidates.length === 0) {
        return {
            GraphID: PROVISIONAL_NOTES_SWEEP_SCOPE_ID,
            CheckedCount: scan.CheckedCount,
            ExpiredCount: scan.SkippedAlreadyOpenCount,
            RaisedProposalIDs: [],
            RaisedApprovalRequestIDs: [],
            SkippedAlreadyOpenCount: scan.SkippedAlreadyOpenCount,
            HasMore: scan.HasMore,
            NextStartRow: scan.NextStartRow,
            MaxRowsCap: maxRows,
        };
    }
    const sourcesByProposalId = await loadOriginalProposalSources(
        scan.Candidates.map((c) => c.ID),
        contextUser,
        provider,
    );
    const raisedProposalIDs: string[] = [];
    const raisedApprovalRequestIDs: string[] = [];
    const failedItemErrors: Array<{ readonly TargetID: string; readonly Error: string }> = [];
    let skippedAlreadyOpenCount = scan.SkippedAlreadyOpenCount;
    for (const item of scan.Candidates) {
        if (options?.AbortSignal?.aborted) {
            throw new Error('ProcessExpiredProvisionalNoteProposals: cancelled while processing expired Provisional notes.');
        }
        try {
            const raised = await raiseRatificationProposalForExpiredItem(
                item,
                null,
                graphsEntityId,
                sourcesByProposalId.Get(item.ID) ?? [],
                now,
                contextUser,
                provider,
                options?.AbortSignal,
            );
            if (raised.SkippedConcurrentOrStale) {
                if (raised.AlreadyOpen) skippedAlreadyOpenCount++;
                continue;
            }
            raisedProposalIDs.push(raised.ProposalID!);
            if (raised.ApprovalRequestID) {
                raisedApprovalRequestIDs.push(raised.ApprovalRequestID);
            }
        } catch (itemErr: unknown) {
            const detail = itemErr instanceof Error ? itemErr.message : String(itemErr);
            LogError(`ProcessExpiredProvisionalNoteProposals: failed raising ratification for Note '${item.TargetID}': ${detail}`);
            failedItemErrors.push({ TargetID: item.TargetID, Error: detail });
        }
    }
    return {
        GraphID: PROVISIONAL_NOTES_SWEEP_SCOPE_ID,
        CheckedCount: scan.CheckedCount,
        ExpiredCount: raisedProposalIDs.length + skippedAlreadyOpenCount,
        RaisedProposalIDs: raisedProposalIDs,
        RaisedApprovalRequestIDs: raisedApprovalRequestIDs,
        SkippedAlreadyOpenCount: skippedAlreadyOpenCount,
        HasMore: scan.HasMore,
        NextStartRow: scan.NextStartRow,
        MaxRowsCap: maxRows,
        ...(failedItemErrors.length > 0 ? { FailedItemErrors: failedItemErrors } : {}),
    };
}

/**
 * Starvation-proof D28 expired-Provisional scanner (Findings 609, 742, 783 & 784):
 * 1. Verifies `Use` permission on `graphId` (A36).
 * 2. Queries `MJ: AI Agent Learning Cycle Proposals` directly in SQL with
 *    `[Status] = 'Applied' AND [ReviewByDate] IS NOT NULL AND [ReviewByDate] <= '<now>'` (Finding 783),
 *    verifying in bulk that each target concept/edge is still `Status = 'Provisional'` and has no
 *    newer `Applied` proposal extending `ReviewByDate > now`, so non-expired Provisional items can
 *    NEVER starve expired items even at D38 scale.
 * 3. Throws on EVERY failed database read (zero silent empty fallbacks).
 * 4. Raises idempotent non-waking `Provisional Expiry` ratification proposals addressed to the
 *    source's D61 configured approver when present.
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
    const openProblemKeys = await loadOpenExpiryProblemKeys(trimmedGraphId, graphsEntityId, contextUser, provider);
    const scan = await collectExpiredProvisionalCandidates({
        GraphID: trimmedGraphId,
        GraphsEntityID: graphsEntityId,
        Now: now,
        StartRow: startRow,
        MaxRows: maxRows,
        OpenProblemKeys: openProblemKeys,
        ContextUser: contextUser,
        Provider: provider,
    });

    if (scan.Candidates.length === 0) {
        return {
            GraphID: trimmedGraphId,
            CheckedCount: scan.CheckedCount,
            ExpiredCount: scan.SkippedAlreadyOpenCount,
            RaisedProposalIDs: [],
            RaisedApprovalRequestIDs: [],
            SkippedAlreadyOpenCount: scan.SkippedAlreadyOpenCount,
            HasMore: scan.HasMore,
            NextStartRow: scan.NextStartRow,
            MaxRowsCap: maxRows,
        };
    }

    const sourcesByProposalId = await loadOriginalProposalSources(
        scan.Candidates.map((c) => c.ID),
        contextUser,
        provider,
    );

    const raisedProposalIDs: string[] = [];
    const raisedApprovalRequestIDs: string[] = [];
    const failedItemErrors: Array<{ readonly TargetID: string; readonly Error: string }> = [];
    let skippedAlreadyOpenCount = scan.SkippedAlreadyOpenCount;
    for (const item of scan.Candidates) {
        if (options?.AbortSignal?.aborted) {
            throw new Error('ProcessExpiredProvisionalProposals: cancelled while processing expired Provisional proposals.');
        }
        try {
            const raised = await raiseRatificationProposalForExpiredItem(
                item,
                trimmedGraphId,
                graphsEntityId,
                sourcesByProposalId.Get(item.ID) ?? [],
                now,
                contextUser,
                provider,
                options?.AbortSignal,
            );
            if (raised.SkippedConcurrentOrStale) {
                if (raised.AlreadyOpen) {
                    skippedAlreadyOpenCount++;
                }
                continue;
            }
            raisedProposalIDs.push(raised.ProposalID!);
            if (raised.ApprovalRequestID) {
                raisedApprovalRequestIDs.push(raised.ApprovalRequestID);
            }
        } catch (itemErr: unknown) {
            // Opus R12-L2: Isolate unexpected per-item failures so one bad target never aborts the graph sweep.
            const detail = itemErr instanceof Error ? itemErr.message : String(itemErr);
            LogError(`ProcessExpiredProvisionalProposals: failed raising ratification for ${item.TargetKind} '${item.TargetID}': ${detail}`);
            failedItemErrors.push({ TargetID: item.TargetID, Error: detail });
        }
    }

    return {
        GraphID: trimmedGraphId,
        CheckedCount: scan.CheckedCount,
        ExpiredCount: raisedProposalIDs.length + skippedAlreadyOpenCount,
        RaisedProposalIDs: raisedProposalIDs,
        RaisedApprovalRequestIDs: raisedApprovalRequestIDs,
        SkippedAlreadyOpenCount: skippedAlreadyOpenCount,
        HasMore: scan.HasMore,
        NextStartRow: scan.NextStartRow,
        MaxRowsCap: maxRows,
        ...(failedItemErrors.length > 0 ? { FailedItemErrors: failedItemErrors } : {}),
    };
}

/**
 * Collects up to `MaxRows` actionable expired Provisional candidates by pushing
 * `[ReviewByDate] <= '<now>'` directly into SQL (Findings 783 & 784).
 */
async function collectExpiredProvisionalCandidates(input: {
    readonly GraphID: string | null;
    readonly GraphsEntityID: string | null;
    readonly Now: Date;
    readonly StartRow: number;
    readonly MaxRows: number;
    readonly OpenProblemKeys: Set<string>;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<{
    readonly Candidates: ProposalExpiryCandidate[];
    readonly CheckedCount: number;
    readonly SkippedAlreadyOpenCount: number;
    readonly HasMore: boolean;
    readonly NextStartRow: number;
}> {
    const seenOpenSkipKeys = new Set<string>();
    const seenTargetKeys = new Set<string>();
    const candidates: ProposalExpiryCandidate[] = [];
    let checkedCount = 0;
    let skippedAlreadyOpen = 0;
    let currentStart = input.StartRow;
    let hasMore = false;

    for (;;) {
        const pageStart = currentStart;
        const page = await loadDueAppliedProvisionalProposalsPage(
            input.GraphID,
            input.GraphsEntityID,
            input.Now,
            pageStart,
            input.MaxRows,
            input.ContextUser,
            input.Provider,
        );
        checkedCount += page.rows.length;
        hasMore = page.hasMore;
        if (page.rows.length === 0) {
            break;
        }

        const stillProvisional = await filterTargetsStillProvisionalAndUnextended(
            input.GraphID,
            input.GraphsEntityID,
            page.rows,
            input.Now,
            input.ContextUser,
            input.Provider,
        );
        // Finding 834: map verified candidates back to their exact source row index so if
        // candidates reach MaxRows mid-page, NextStartRow points to the FIRST unconsumed row
        // (zero due items skipped between pages!).
        const verifiedByProposalId = new Map<string, ProposalExpiryCandidate>();
        for (const cand of stillProvisional) {
            verifiedByProposalId.set(NormalizeUUID(cand.ID), cand);
        }

        let consumedRows = page.rows.length;
        for (let i = 0; i < page.rows.length; i++) {
            const cand = verifiedByProposalId.get(NormalizeUUID(page.rows[i].ID));
            if (!cand) {
                continue;
            }
            const kindSlug = cand.TargetKind === 'Concept' ? 'concept' : cand.TargetKind === 'Edge' ? 'edge' : 'note';
            const key = `${kindSlug[0]}:${NormalizeUUID(cand.TargetID)}`;
            const problemKey = `canon:provisional-expiry:${kindSlug}:${NormalizeUUID(cand.TargetID)}`;
            if (input.OpenProblemKeys.has(problemKey)) {
                if (!seenOpenSkipKeys.has(key)) {
                    seenOpenSkipKeys.add(key);
                    skippedAlreadyOpen++;
                }
                continue;
            }
            if (!seenTargetKeys.has(key)) {
                if (candidates.length >= input.MaxRows) {
                    consumedRows = i;
                    hasMore = true;
                    break;
                }
                seenTargetKeys.add(key);
                candidates.push(cand);
            }
        }
        currentStart = pageStart + consumedRows;
        if (candidates.length >= input.MaxRows || !page.hasMore) {
            break;
        }
    }

    const sorted = candidates.sort((a, b) => a.ReviewByDate.getTime() - b.ReviewByDate.getTime());
    return {
        Candidates: sorted,
        CheckedCount: checkedCount,
        SkippedAlreadyOpenCount: skippedAlreadyOpen,
        HasMore: hasMore,
        NextStartRow: currentStart,
    };
}

const STALE_PROVISIONAL_TARGET_SENTINEL = '__PROVISIONAL_TARGET_NO_LONGER_EXPIRED__';
const OPEN_PROVISIONAL_RATIFICATION_SENTINEL = '__PROVISIONAL_RATIFICATION_ALREADY_OPEN__';

async function raiseRatificationProposalForExpiredItem(
    item: ProposalExpiryCandidate,
    graphId: string | null,
    graphsEntityId: string | null,
    copiedSources: CanonProposalSourceInput[],
    now: Date,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    abortSignal?: AbortSignal,
): Promise<{
    readonly ProposalID: string | null;
    readonly ApprovalRequestID: string | null;
    readonly SkippedConcurrentOrStale?: boolean;
    readonly AlreadyOpen?: boolean;
}> {
    const kindSlug = item.TargetKind === 'Concept' ? 'concept' : item.TargetKind === 'Edge' ? 'edge' : 'note';
    const problemKey = `canon:provisional-expiry:${kindSlug}:${NormalizeUUID(item.TargetID)}`;
    const reviewByIso = item.ReviewByDate.toISOString();
    const approver = await resolveD61SourceApproverForOriginProposal(
        item,
        graphId,
        RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
        contextUser,
        provider,
    );
    const requestForUserID =
        approver.SourceApproverUserID ??
        (approver.SourceApproverRoleID
            ? await resolveActiveUserForRole(approver.SourceApproverRoleID, contextUser, provider)
            : null);

    const baseRequestText = FormatNeutralProposalReviewRequestText({
        ProposalType: RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
        ...(graphId ? { GraphID: graphId } : {}),
        ...(item.TargetKind === 'Concept'
            ? { ConceptID: item.TargetID }
            : item.TargetKind === 'Edge'
              ? { EdgeID: item.TargetID }
              : {}),
    });
    const retireDesc =
        item.TargetKind === 'Concept'
            ? 'concept becomes Deprecated'
            : item.TargetKind === 'Edge'
              ? 'edge becomes Rejected'
              : 'provisional note becomes Archived';
    const approveDesc =
        item.TargetKind === 'Note'
            ? 'Approving ratifies this note from Provisional to Active (and retires any superseded originals).'
            : `Approving ratifies this ${kindSlug} from Provisional to Approved.`;
    const ratificationRequestText =
        `${baseRequestText}\n\n` +
        `Provisional review window expired on ${reviewByIso}.\n` +
        `- ${approveDesc}\n` +
        `- Rejecting this request will retire the provisional item (${retireDesc}).\n` +
        `- Choosing Provisional extends the review window and requires a written reason (extensionReason).` +
        (approver.SourceApproverRoleID ? `\n- Designated D61 approver role ID: ${approver.SourceApproverRoleID}.` : '');

    try {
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
                        GraphID: graphId,
                        ...(item.TargetAgentID ? { TargetAgentID: item.TargetAgentID } : {}),
                        ...(item.CompanyID ? { CompanyID: item.CompanyID } : {}),
                        ...(item.UserID ? { UserID: item.UserID } : {}),
                        Title: `Ratify expired Provisional item (${item.Title})`.slice(0, 255),
                        Claim: `Provisional review window expired on ${reviewByIso}; steward ratification or retirement required (D28). Original claim: ${item.Claim}`,
                        Rationale: `D28 Provisional ReviewByDate (${reviewByIso}) passed while target remained Provisional. Approving ratifies; rejecting retires the Provisional target; extending Provisional requires a written reason.`,
                        ProblemKey: problemKey,
                        AppliedGraphConceptID: item.TargetKind === 'Concept' ? item.TargetID : null,
                        AppliedGraphEdgeID: item.TargetKind === 'Edge' ? item.TargetID : null,
                        AppliedNoteID: item.TargetKind === 'Note' ? item.TargetID : null,
                        ProposedPayload: {
                            proposalKind: PROVISIONAL_EXPIRY_RATIFICATION_PROPOSAL_KIND,
                            ...(graphId ? { graphId: graphId } : {}),
                            ...(item.TargetKind === 'Concept'
                                ? { conceptId: item.TargetID }
                                : item.TargetKind === 'Edge'
                                  ? { edgeId: item.TargetID }
                                  : { noteId: item.TargetID }),
                            // Opus R16-H2: For Notes keep root originProposalId (matching Note.OriginProposalID),
                            // while for Concepts/Edges record immediate originProposalId AND rootOriginProposalId
                            // so ratification walks every extension AND pins the original creating proposal!
                            originProposalId: item.TargetKind === 'Note' ? (item.RootOriginProposalID ?? item.ID) : item.ID,
                            ...(item.RootOriginProposalID && !UUIDsEqual(item.RootOriginProposalID, item.ID)
                                ? { rootOriginProposalId: item.RootOriginProposalID }
                                : {}),
                            expiredReviewByDate: reviewByIso,
                            ...(approver.SourceApproverUserID ? { sourceApproverUserId: approver.SourceApproverUserID } : {}),
                            ...(approver.SourceApproverRoleID ? { sourceApproverRoleId: approver.SourceApproverRoleID } : {}),
                        },
                        Sources: copiedSources,
                        // Astra R11-M9 / R12-M9 / Opus R12-L2: Serialize concurrent expiry sweeps via
                        // atomic ClaimHash lock & revalidate BOTH target status AND applied ledger
                        // ReviewByDate extensions inside the transaction!
                        RejectOpenDuplicate: true,
                        BeforeCreateProposalInTx: async () => {
                            if (abortSignal?.aborted) {
                                throw new Error('ProcessExpiredProvisionalProposals: cancelled before creating ratification proposal.');
                            }
                            // Astra R13-M8: Acquire the shared target lock also taken by extension &
                            // ratification settlement so an extension committed concurrently cannot
                            // race past our final ledger check.
                            await AcquireCanonResourceLockInTx(
                                BuildProvisionalTargetLockKey(item.TargetKind, item.TargetID),
                                contextUser,
                                provider,
                                'ProcessExpiredProvisionalProposals',
                            );
                            if (abortSignal?.aborted) {
                                throw new Error('ProcessExpiredProvisionalProposals: cancelled after acquiring provisional target lock.');
                            }
                            const targetEntityName =
                                item.TargetKind === 'Concept'
                                    ? CONCEPTS_ENTITY
                                    : item.TargetKind === 'Edge'
                                      ? EDGES_ENTITY
                                      : NOTES_ENTITY;
                            if (
                                typeof provider.GetEntityObject === 'function' &&
                                provider.EntityByName?.(targetEntityName)
                            ) {
                                const targetRow = await provider.GetEntityObject<
                                    MJGraphConceptEntity | MJGraphEdgeEntity | MJAIAgentNoteEntity
                                >(targetEntityName, contextUser);
                                const loaded = await targetRow.InnerLoad(CompositeKey.FromID(item.TargetID)); // first-pk-ok: Graph Concepts/Edges/Agent Notes single PK ID
                                if (!loaded || targetRow.Status !== 'Provisional') {
                                    throw new Error(STALE_PROVISIONAL_TARGET_SENTINEL);
                                }
                            }
                            // Astra R12-M9 / R15-M10 / Opus R12-L2: Under the held target lock, recheck BOTH
                            // (a) any applied future ReviewByDate extension AND (b) any already-open ratification
                            // proposal for the same target/ProblemKey so concurrent sweeps with different
                            // expiredReviewByDate values never open duplicate ratifications.
                            const proposalCol =
                                item.TargetKind === 'Concept'
                                    ? 'AppliedGraphConceptID'
                                    : item.TargetKind === 'Edge'
                                      ? 'AppliedGraphEdgeID'
                                      : 'AppliedNoteID';
                            const scopePrefix = graphId
                                ? `${graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : ''}[PrimaryScopeRecordID] = '${EscapeSQLString(graphId)}' AND `
                                : '';
                            const [extRes, openRatifyRes] = await Promise.all([
                                RunView.FromMetadataProvider(provider).RunView<
                                    Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'ReviewByDate'>
                                >(
                                    {
                                        EntityName: PROPOSAL_LEDGER_ENTITY,
                                        Fields: ['ID', 'ReviewByDate'],
                                        ExtraFilter:
                                            `${scopePrefix}[Status] = 'Applied' ` +
                                            `AND [ReviewByDate] > '${EscapeSQLString(now.toISOString())}' AND [${proposalCol}] = '${EscapeSQLString(item.TargetID)}'`,
                                        MaxRows: 1,
                                        ResultType: 'simple',
                                        BypassCache: true,
                                    },
                                    contextUser,
                                ),
                                RunView.FromMetadataProvider(provider).RunView<
                                    Pick<MJAIAgentLearningCycleProposalEntity, 'ID'>
                                >(
                                    {
                                        EntityName: PROPOSAL_LEDGER_ENTITY,
                                        Fields: ['ID'],
                                        ExtraFilter:
                                            `${scopePrefix}[Status] IN ('Draft', 'Awaiting Approval') ` +
                                            `AND ([ProblemKey] = '${EscapeSQLString(problemKey)}' ` +
                                            `OR ([ProposalType] = '${EscapeSQLString(RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE)}' AND [${proposalCol}] = '${EscapeSQLString(item.TargetID)}'))`,
                                        MaxRows: 1,
                                        ResultType: 'simple',
                                        BypassCache: true,
                                    },
                                    contextUser,
                                ),
                            ]);
                            if (!extRes.Success) {
                                throw new Error(
                                    `ProcessExpiredProvisionalProposals failed rechecking applied ReviewByDate extensions in tx: ${extRes.ErrorMessage ?? 'unknown error'}`,
                                );
                            }
                            if (!openRatifyRes.Success) {
                                throw new Error(
                                    `ProcessExpiredProvisionalProposals failed rechecking open ratifications in tx: ${openRatifyRes.ErrorMessage ?? 'unknown error'}`,
                                );
                            }
                            if ((openRatifyRes.Results ?? []).length > 0) {
                                throw new Error(OPEN_PROVISIONAL_RATIFICATION_SENTINEL);
                            }
                            const hasFutureExtension = (extRes.Results ?? []).some((row) => {
                                if (!row.ReviewByDate) return true;
                                const ms = new Date(row.ReviewByDate).getTime();
                                return !Number.isFinite(ms) || ms > now.getTime();
                            });
                            if (hasFutureExtension) {
                                throw new Error(STALE_PROVISIONAL_TARGET_SENTINEL);
                            }
                            return undefined;
                        },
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
        return {
            ProposalID: recorded.ProposalID,
            ApprovalRequestID: recorded.ApprovalRequestID ?? null,
        };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('Duplicate ClaimHash suppression:') || msg.includes(OPEN_PROVISIONAL_RATIFICATION_SENTINEL)) {
            return { ProposalID: null, ApprovalRequestID: null, SkippedConcurrentOrStale: true, AlreadyOpen: true };
        }
        if (msg.includes(STALE_PROVISIONAL_TARGET_SENTINEL)) {
            return { ProposalID: null, ApprovalRequestID: null, SkippedConcurrentOrStale: true, AlreadyOpen: false };
        }
        throw err;
    }
}

/**
 * Pages across `MJ: User Roles` in batches of 50 until an active user in `roleId` is found
 * or all memberships are exhausted (Findings 763 & 790).
 */
async function resolveActiveUserForRole(
    roleId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    if (!provider.EntityByName?.(USER_ROLES_ENTITY)) {
        return null;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const hasUsersEntity = Boolean(provider.EntityByName?.(USERS_ENTITY));
    let startRow = 0;

    for (;;) {
        const urRes = await rv.RunView<Pick<MJUserRoleEntity, 'UserID'>>(
            {
                EntityName: USER_ROLES_ENTITY,
                Fields: ['UserID'],
                ExtraFilter: `[RoleID] = '${EscapeSQLString(roleId)}'`,
                OrderBy: 'UserID ASC',
                StartRow: startRow,
                MaxRows: USER_ROLE_PAGE_SIZE,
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
        const rawRows = urRes.Results ?? [];
        const candidateUserIds = Array.from(
            new UUIDSet(rawRows.map((r) => r.UserID).filter((id): id is string => Boolean(id))),
        );
        if (candidateUserIds.length > 0) {
            if (!hasUsersEntity) {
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
            if (userRes.Results?.[0]?.ID) {
                return userRes.Results[0].ID;
            }
        }
        if (rawRows.length < USER_ROLE_PAGE_SIZE) {
            return null;
        }
        startRow += rawRows.length;
    }
}

async function resolveD61SourceApproverForOriginProposal(
    item: ProposalExpiryCandidate,
    graphId: string | null,
    proposalType: MJAIAgentLearningCycleProposalEntity['ProposalType'],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly SourceApproverUserID: string | null; readonly SourceApproverRoleID: string | null }> {
    const facts = await ResolveAuthoritativeProposalFacts(
        {
            ProposalID: item.ID,
            ProposalType: proposalType,
            GraphID: graphId,
            AppliedGraphConceptID: item.TargetKind === 'Concept' ? item.TargetID : null,
            AppliedGraphEdgeID: item.TargetKind === 'Edge' ? item.TargetID : null,
            ProposerUserID: contextUser.ID,
        },
        provider,
    );
    return {
        SourceApproverUserID: facts.SourceApproverUserID ?? null,
        SourceApproverRoleID: facts.SourceApproverRoleID ?? null,
    };
}

type DueProposalRow = Pick<
    MJAIAgentLearningCycleProposalEntity,
    | 'ID'
    | 'Title'
    | 'Claim'
    | 'ReviewByDate'
    | 'AppliedGraphConceptID'
    | 'AppliedGraphEdgeID'
    | 'AppliedNoteID'
    | 'TargetAgentID'
    | 'CompanyID'
    | 'UserID'
>;

/**
 * Queries `MJ: AI Agent Learning Cycle Proposals` with `[ReviewByDate] <= '<now>'` pushed directly
 * into SQL so non-expired Provisional items are never scanned (Finding 783; Opus R12-M9 adds
 * `AppliedNoteID` Provisional notes alongside concepts and edges, including graphless note scopes).
 */
async function loadDueAppliedProvisionalProposalsPage(
    graphId: string | null,
    graphsEntityId: string | null,
    now: Date,
    startRow: number,
    maxRows: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly rows: DueProposalRow[]; readonly hasMore: boolean }> {
    const rv = RunView.FromMetadataProvider(provider);
    const escapedNow = EscapeSQLString(now.toISOString());

    let extraFilter: string;
    if (graphId === null) {
        const nonGraphClause = graphsEntityId
            ? `([PrimaryScopeEntityID] IS NULL OR [PrimaryScopeRecordID] IS NULL OR [PrimaryScopeEntityID] <> '${EscapeSQLString(graphsEntityId)}')`
            : `[PrimaryScopeRecordID] IS NULL`;
        let noteStillProvisionalClause = `[AppliedNoteID] IS NOT NULL`;
        if (provider instanceof DatabaseProviderBase) {
            const noteEnt = provider.EntityByName(NOTES_ENTITY);
            if (noteEnt?.BaseView && noteEnt.SchemaName) {
                const nView = provider.QuoteSchemaAndView(noteEnt.SchemaName, noteEnt.BaseView);
                const qId = provider.QuoteIdentifier('ID');
                const qStatus = provider.QuoteIdentifier('Status');
                const qNoteId = provider.QuoteIdentifier('AppliedNoteID');
                noteStillProvisionalClause = `(${qNoteId} IS NOT NULL AND EXISTS (SELECT 1 FROM ${nView} gn WHERE gn.${qId} = ${qNoteId} AND gn.${qStatus} = 'Provisional'))`;
            }
        }
        extraFilter =
            `${nonGraphClause} AND [Status] = 'Applied' AND [ReviewByDate] IS NOT NULL ` +
            `AND [ReviewByDate] <= '${escapedNow}' AND ${noteStillProvisionalClause}`;
    } else {
        const scopeClause = graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : '';
        const escapedGraph = EscapeSQLString(graphId);
        const hasNotesEntity = Boolean(provider.EntityByName?.(NOTES_ENTITY));

        // Finding 843 + Opus R12-M9: on SQL database providers, push target Status = 'Provisional' into
        // the due query so already-ratified or retired Applied proposals are not rescanned on every batch.
        let targetStillProvisionalClause = hasNotesEntity
            ? `([AppliedGraphConceptID] IS NOT NULL OR [AppliedGraphEdgeID] IS NOT NULL OR [AppliedNoteID] IS NOT NULL)`
            : `([AppliedGraphConceptID] IS NOT NULL OR [AppliedGraphEdgeID] IS NOT NULL)`;
        if (provider instanceof DatabaseProviderBase) {
            const conceptEnt = provider.EntityByName(CONCEPTS_ENTITY);
            const edgeEnt = provider.EntityByName(EDGES_ENTITY);
            const noteEnt = provider.EntityByName(NOTES_ENTITY);
            if (conceptEnt?.BaseView && conceptEnt.SchemaName && edgeEnt?.BaseView && edgeEnt.SchemaName) {
                const cView = provider.QuoteSchemaAndView(conceptEnt.SchemaName, conceptEnt.BaseView);
                const eView = provider.QuoteSchemaAndView(edgeEnt.SchemaName, edgeEnt.BaseView);
                const qId = provider.QuoteIdentifier('ID');
                const qGraphId = provider.QuoteIdentifier('GraphID');
                const qStatus = provider.QuoteIdentifier('Status');
                const qConceptId = provider.QuoteIdentifier('AppliedGraphConceptID');
                const qEdgeId = provider.QuoteIdentifier('AppliedGraphEdgeID');
                const qNoteId = provider.QuoteIdentifier('AppliedNoteID');
                const noteExistsClause =
                    noteEnt?.BaseView && noteEnt.SchemaName
                        ? ` OR (${qNoteId} IS NOT NULL AND EXISTS (SELECT 1 FROM ${provider.QuoteSchemaAndView(noteEnt.SchemaName, noteEnt.BaseView)} gn WHERE gn.${qId} = ${qNoteId} AND gn.${qStatus} = 'Provisional'))`
                        : '';
                targetStillProvisionalClause =
                    `((${qConceptId} IS NOT NULL AND EXISTS (SELECT 1 FROM ${cView} gc WHERE gc.${qId} = ${qConceptId} AND gc.${qGraphId} = '${escapedGraph}' AND gc.${qStatus} = 'Provisional')) ` +
                    `OR (${qEdgeId} IS NOT NULL AND EXISTS (SELECT 1 FROM ${eView} ge WHERE ge.${qId} = ${qEdgeId} AND ge.${qGraphId} = '${escapedGraph}' AND ge.${qStatus} = 'Provisional'))${noteExistsClause})`;
            }
        }
        extraFilter =
            `${scopeClause}[PrimaryScopeRecordID] = '${escapedGraph}' AND [Status] = 'Applied' ` +
            `AND [ReviewByDate] IS NOT NULL AND [ReviewByDate] <= '${escapedNow}' ` +
            `AND ${targetStillProvisionalClause}`;
    }

    const res = await rv.RunView<DueProposalRow>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: [
                'ID',
                'Title',
                'Claim',
                'ReviewByDate',
                'AppliedGraphConceptID',
                'AppliedGraphEdgeID',
                'AppliedNoteID',
                'TargetAgentID',
                'CompanyID',
                'UserID',
            ],
            ExtraFilter: extraFilter,
            OrderBy: 'ReviewByDate DESC, ID ASC',
            StartRow: startRow,
            MaxRows: maxRows + 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(
            `ProcessExpiredProvisionalProposals failed querying due Applied proposals: ${res.ErrorMessage ?? 'unknown error'}`,
        );
    }
    const raw = res.Results ?? [];
    return {
        rows: raw.slice(0, maxRows),
        hasMore: raw.length > maxRows,
    };
}

/**
 * Verifies in bulk that each due proposal's target concept/edge is STILL `Status = 'Provisional'`
 * AND has no newer `Applied` proposal extending its `ReviewByDate > now` (Finding 783).
 */
async function filterTargetsStillProvisionalAndUnextended(
    graphId: string | null,
    graphsEntityId: string | null,
    dueRows: readonly DueProposalRow[],
    now: Date,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ProposalExpiryCandidate[]> {
    const latestDueByTarget = new Map<string, ProposalExpiryCandidate>();
    const conceptIds = new UUIDSet();
    const edgeIds = new UUIDSet();
    const noteIds = new UUIDSet();

    for (const p of dueRows) {
        const targetKind: ProvisionalTargetKind | null =
            graphId === null
                ? p.AppliedNoteID
                    ? 'Note'
                    : null
                : p.AppliedGraphConceptID
                  ? 'Concept'
                  : p.AppliedGraphEdgeID
                    ? 'Edge'
                    : p.AppliedNoteID
                      ? 'Note'
                      : null;
        const targetId =
            targetKind === 'Note'
                ? p.AppliedNoteID
                : (p.AppliedGraphConceptID ?? p.AppliedGraphEdgeID ?? p.AppliedNoteID);
        if (!targetKind || !targetId || !p.ReviewByDate) continue;
        const reviewMs = p.ReviewByDate instanceof Date ? p.ReviewByDate.getTime() : Date.parse(String(p.ReviewByDate));
        if (!Number.isFinite(reviewMs) || reviewMs > now.getTime()) continue;
        if (targetKind === 'Concept') conceptIds.Add(targetId);
        else if (targetKind === 'Edge') edgeIds.Add(targetId);
        else noteIds.Add(targetId);
        const keyPrefix = targetKind === 'Concept' ? 'c' : targetKind === 'Edge' ? 'e' : 'n';
        const key = `${keyPrefix}:${NormalizeUUID(targetId)}`;
        const existing = latestDueByTarget.get(key);
        if (!existing || reviewMs > existing.ReviewByDate.getTime()) {
            latestDueByTarget.set(key, {
                ID: p.ID,
                Title: p.Title,
                Claim: p.Claim,
                ReviewByDate: new Date(reviewMs),
                TargetKind: targetKind,
                IsConcept: targetKind === 'Concept',
                TargetID: targetId,
                TargetAgentID: p.TargetAgentID ?? null,
                CompanyID: p.CompanyID ?? null,
                // Astra R15-M9 / Opus R15-M13: Never copy the origin proposal's proposer UserID into
                // the ratification target scope; note target scope is hydrated from MJ: AI Agent Notes below.
                UserID: null,
            });
        }
    }

    const rv = RunView.FromMetadataProvider(provider);
    const escapedGraph = graphId ? EscapeSQLString(graphId) : '';
    const escapedNow = EscapeSQLString(now.toISOString());
    const scopePrefix = graphId
        ? `${graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : ''}[PrimaryScopeRecordID] = '${escapedGraph}' AND `
        : '';
    const stillProvisionalConcepts = new UUIDSet();
    const stillProvisionalEdges = new UUIDSet();
    const stillProvisionalNotes = new UUIDSet();
    const extendedConcepts = new UUIDSet();
    const extendedEdges = new UUIDSet();
    const extendedNotes = new UUIDSet();
    const noteOriginProposalById = new UUIDMap<string>();
    const conceptOriginProposalById = new UUIDMap<string>();
    const edgeOriginProposalById = new UUIDMap<string>();
    const noteScopeById = new UUIDMap<{ readonly UserID: string | null; readonly AgentID: string | null; readonly CompanyID: string | null }>();

    const checkTargetChunk = async (
        ids: readonly string[],
        entityName: typeof CONCEPTS_ENTITY | typeof EDGES_ENTITY | typeof NOTES_ENTITY,
        proposalCol: 'AppliedGraphConceptID' | 'AppliedGraphEdgeID' | 'AppliedNoteID',
        provisionalOut: UUIDSet,
        extendedOut: UUIDSet,
    ): Promise<void> => {
        if (ids.length === 0) return;
        const graphScopePrefix = entityName === NOTES_ENTITY || !graphId ? '' : `[GraphID] = '${escapedGraph}' AND `;
        const fields = entityName === NOTES_ENTITY ? ['ID', 'OriginProposalID', 'UserID', 'AgentID', 'CompanyID'] : ['ID']; // pk-filter-ok: entityName is strictly single PK ID
        for (let offset = 0; offset < ids.length; offset += SQL_IN_CHUNK_SIZE) {
            const chunk = ids.slice(offset, offset + SQL_IN_CHUNK_SIZE);
            const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const rootOriginPromise =
                entityName === CONCEPTS_ENTITY || entityName === EDGES_ENTITY
                    ? rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'AppliedGraphConceptID' | 'AppliedGraphEdgeID'>>(
                          {
                              EntityName: PROPOSAL_LEDGER_ENTITY,
                              Fields: ['ID', proposalCol],
                              ExtraFilter:
                                  `${scopePrefix}[Status] = 'Applied' ` +
                                  `AND [ProposalType] <> '${EscapeSQLString(RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE)}' ` +
                                  `AND [${proposalCol}] IN (${inList})`,
                              OrderBy: '[__mj_CreatedAt] ASC, [ID] ASC',
                              ResultType: 'simple',
                              IgnoreMaxRows: true,
                              BypassCache: true,
                          },
                          contextUser,
                      )
                    : Promise.resolve(null);
            const [targetRes, futureRes, rootOriginRes] = await Promise.all([
                rv.RunView<{ ID: string; OriginProposalID?: string | null; UserID?: string | null; AgentID?: string | null; CompanyID?: string | null }>(
                    {
                        EntityName: entityName,
                        Fields: fields,
                        ExtraFilter: `${graphScopePrefix}[Status] = 'Provisional' AND [ID] IN (${inList})`, // pk-filter-ok: entityName is strictly single PK ID
                        ResultType: 'simple',
                        MaxRows: chunk.length,
                        BypassCache: true,
                    },
                    contextUser,
                ),
                rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'AppliedGraphConceptID' | 'AppliedGraphEdgeID' | 'AppliedNoteID'>>(
                    {
                        EntityName: PROPOSAL_LEDGER_ENTITY,
                        Fields: [proposalCol],
                        ExtraFilter:
                            `${scopePrefix}[Status] = 'Applied' ` +
                            `AND [ReviewByDate] > '${escapedNow}' AND [${proposalCol}] IN (${inList})`,
                        ResultType: 'simple',
                        IgnoreMaxRows: true,
                        BypassCache: true,
                    },
                    contextUser,
                ),
                rootOriginPromise,
            ]);
            if (rootOriginRes && !rootOriginRes.Success) {
                throw new Error(
                    `ProcessExpiredProvisionalProposals failed resolving root creating proposal for ${proposalCol}: ${rootOriginRes.ErrorMessage ?? 'unknown error'}`,
                );
            }
            if (rootOriginRes?.Success) {
                const originMap = entityName === CONCEPTS_ENTITY ? conceptOriginProposalById : edgeOriginProposalById;
                for (const row of rootOriginRes.Results ?? []) {
                    const tId = entityName === CONCEPTS_ENTITY ? row.AppliedGraphConceptID : row.AppliedGraphEdgeID;
                    if (tId && row.ID && !originMap.Has(tId)) {
                        originMap.Set(tId, row.ID);
                    }
                }
            }
            if (!targetRes.Success) {
                throw new Error(
                    `ProcessExpiredProvisionalProposals failed verifying Provisional status in '${entityName}': ${targetRes.ErrorMessage ?? 'unknown error'}`,
                );
            }
            if (!futureRes.Success) {
                throw new Error(
                    `ProcessExpiredProvisionalProposals failed checking extended ReviewByDate for ${proposalCol}: ${futureRes.ErrorMessage ?? 'unknown error'}`,
                );
            }
            for (const r of targetRes.Results ?? []) {
                if (r.ID) {
                    provisionalOut.Add(r.ID);
                    if (entityName === NOTES_ENTITY) {
                        if (typeof r.OriginProposalID === 'string' && r.OriginProposalID.trim().length > 0) {
                            noteOriginProposalById.Set(r.ID, r.OriginProposalID.trim());
                        }
                        noteScopeById.Set(r.ID, {
                            UserID: typeof r.UserID === 'string' && r.UserID.trim().length > 0 ? r.UserID.trim() : null,
                            AgentID: typeof r.AgentID === 'string' && r.AgentID.trim().length > 0 ? r.AgentID.trim() : null,
                            CompanyID: typeof r.CompanyID === 'string' && r.CompanyID.trim().length > 0 ? r.CompanyID.trim() : null,
                        });
                    }
                }
            }
            for (const f of futureRes.Results ?? []) {
                const extId =
                    proposalCol === 'AppliedGraphConceptID'
                        ? f.AppliedGraphConceptID
                        : proposalCol === 'AppliedGraphEdgeID'
                          ? f.AppliedGraphEdgeID
                          : f.AppliedNoteID;
                if (extId) extendedOut.Add(extId);
            }
        }
    };

    await checkTargetChunk(Array.from(conceptIds), CONCEPTS_ENTITY, 'AppliedGraphConceptID', stillProvisionalConcepts, extendedConcepts);
    await checkTargetChunk(Array.from(edgeIds), EDGES_ENTITY, 'AppliedGraphEdgeID', stillProvisionalEdges, extendedEdges);
    if (noteIds.Size > 0 && provider.EntityByName?.(NOTES_ENTITY)) {
        await checkTargetChunk(Array.from(noteIds), NOTES_ENTITY, 'AppliedNoteID', stillProvisionalNotes, extendedNotes);
    }

    return Array.from(latestDueByTarget.values())
        .filter((c) =>
            c.TargetKind === 'Concept'
                ? stillProvisionalConcepts.Has(c.TargetID) && !extendedConcepts.Has(c.TargetID)
                : c.TargetKind === 'Edge'
                  ? stillProvisionalEdges.Has(c.TargetID) && !extendedEdges.Has(c.TargetID)
                  : stillProvisionalNotes.Has(c.TargetID) && !extendedNotes.Has(c.TargetID),
        )
        .map((c) => {
            if (c.TargetKind === 'Concept') {
                return {
                    ...c,
                    RootOriginProposalID: conceptOriginProposalById.Get(c.TargetID) ?? null,
                };
            }
            if (c.TargetKind === 'Edge') {
                return {
                    ...c,
                    RootOriginProposalID: edgeOriginProposalById.Get(c.TargetID) ?? null,
                };
            }
            const noteScope = noteScopeById.Get(c.TargetID);
            return {
                ...c,
                RootOriginProposalID: noteOriginProposalById.Get(c.TargetID) ?? null,
                UserID: noteScope?.UserID ?? null,
                TargetAgentID: noteScope?.AgentID ?? c.TargetAgentID ?? null,
                CompanyID: noteScope?.CompanyID ?? c.CompanyID ?? null,
            };
        });
}

async function loadOpenExpiryProblemKeys(
    graphId: string | null,
    graphsEntityId: string | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<Set<string>> {
    const rv = RunView.FromMetadataProvider(provider);
    const scopePrefix = graphId
        ? `${graphsEntityId ? `[PrimaryScopeEntityID] = '${EscapeSQLString(graphsEntityId)}' AND ` : ''}[PrimaryScopeRecordID] = '${EscapeSQLString(graphId)}' AND `
        : '';
    const problemKeyPattern = graphId ? 'canon:provisional-expiry:%' : 'canon:provisional-expiry:note:%';
    const res = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ProblemKey'>>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ProblemKey'],
            ExtraFilter: `${scopePrefix}[Status] IN ('Draft', 'Awaiting Approval') AND [ProblemKey] LIKE '${problemKeyPattern}'`,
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
