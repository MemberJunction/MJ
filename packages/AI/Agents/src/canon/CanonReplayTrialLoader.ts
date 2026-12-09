/**
 * @fileoverview Past-decision trial loader for Counterfactual Verification by Replay
 * (Wave 5 Slice 5.5 / D34 / D38 / Findings 606, 1180, 1182, 1184, 1190).
 *
 * Extracted from `CanonReplayVerifierRuntime.ts` to keep every source module well under 1000 lines.
 *
 * @module @memberjunction/ai-agents
 */

import {
    LogError,
    LogStatus,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { ReadKnowledgeHubSettingsWithSystemAuthority } from '@memberjunction/core-entities';
import { CleanAndParseJSON, EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { IsOwnerOrSystemUser } from './CanonGovernanceRequestHelpers';
import {
    DEFAULT_MAX_REPLAY_TRIALS,
    MIN_REPLAY_TRIALS,
    type CanonReplayTrialQuestion,
} from './CanonReplayVerifier';

/** Knowledge Hub `MJ: Application Settings` keys governing counterfactual replay trial loading (Findings 1180, 1201). */
export const CANON_REPLAY_SETTING_KEYS = {
    DefaultTrials: 'canon.replay.defaultTrials',
    MaxTrials: 'canon.replay.maxTrials',
    ScanFactor: 'canon.replay.scanFactor',
    MaxTurnsPerConversation: 'canon.replay.maxTurnsPerConversation',
} as const;

const DEFAULT_REPLAY_TRIALS_REQUESTED = 10; // Default trials per proposal when caller omits MaxTrials
const DEFAULT_REPLAY_SCAN_FACTOR = 10; // Default context-item scan multiplier per trial
const DEFAULT_MAX_TURNS_PER_CONVERSATION = 20; // Default per-conversation user-turn read limit (Finding 1201)
const MAX_CONFIGURABLE_REPLAY_TRIALS = 500; // Hard safety ceiling for misconfigured Knowledge Hub setting
const MAX_CONFIGURABLE_SCAN_FACTOR = 50; // Hard safety ceiling for scan multiplier
const MAX_CONFIGURABLE_TURNS_PER_CONVERSATION = 200; // Hard safety ceiling for per-conversation turn read (Finding 1201)
const RUN_ID_BATCH_SIZE = 50; // SQL IN clause batch size for explicit AgentRunIDs and conversation reads

/** Parameters for {@link LoadPastDecisionReplayTrials} (D34 / D38 / Findings 606, 1180, 1182, 1184, 1190). */
export interface LoadPastDecisionReplayTrialsParams {
    /** Graph whose past agent-run decisions should be loaded from `MJ: AI Agent Context Items` + `MJ: AI Agent Runs`. */
    readonly GraphID: string;
    /** Optional explicit subset of persisted `MJ: AI Agent Runs.ID` values (still graph- and authorization-checked). */
    readonly AgentRunIDs?: readonly string[];
    /** Requested trial count (bounded by Knowledge Hub `canon.replay.maxTrials`; cap hit is reported in result). */
    readonly MaxTrials?: number;
    /**
     * When `true`, allows Owner/system callers to replay runs initiated by other users in the graph.
     * Non-Owner callers are ALWAYS restricted to their own `UserID` runs (Finding 1184); passing `true`
     * as a non-Owner throws an authorization error.
     */
    readonly IncludeOtherUsersRuns?: boolean;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
}

/** Structured result of {@link LoadPastDecisionReplayTrials} exposing cap hits and skip counts (Findings 1180, 1201). */
export interface LoadPastDecisionReplayTrialsResult {
    readonly Trials: readonly CanonReplayTrialQuestion[];
    readonly CapHit: boolean;
    readonly CapReason: 'MaxTrials' | 'ScanLimit' | 'ConversationTurnLimit' | null;
    readonly SettingsClamped: boolean;
    readonly MaxTrialsApplied: number;
    readonly ScanLimitApplied: number;
    readonly MaxTurnsPerConversationApplied: number;
    readonly ScannedContextItemsCount: number;
    readonly SkippedMissingQuestionCount: number;
    readonly SkippedConversationTurnCapCount: number;
    readonly SkippedUnauthorizedOrOtherGraphCount: number;
}

interface ReplayLoaderSettings {
    readonly DefaultTrials: number;
    readonly MaxTrials: number;
    readonly ScanFactor: number;
    readonly MaxTurnsPerConversation: number;
    readonly SettingsClamped: boolean;
}

interface PastContextItemRow {
    readonly AgentRunID?: string | null;
    readonly GraphConceptID?: string | null;
    readonly Details?: string | null;
}

interface PastAgentRunRow {
    readonly ID: string;
    readonly UserID?: string | null;
    readonly ConversationID?: string | null;
    readonly ConversationDetailID?: string | null;
    readonly StartingPayload?: string | null;
    readonly Data?: string | null;
}

interface ConversationRow {
    readonly ID: string;
    readonly UserID?: string | null;
}

interface ConversationDetailRow {
    readonly ID: string;
    readonly ConversationID?: string | null;
    readonly UserID?: string | null;
    readonly Role?: string | null;
    readonly Message?: string | null;
    readonly __mj_CreatedAt?: Date | string | null;
}

function parseBoundedPositiveInt(
    key: string,
    raw: string | undefined,
    fallback: number,
    max: number,
): { readonly Value: number; readonly Clamped: boolean } {
    if (raw == null || raw.trim().length === 0) {
        return { Value: fallback, Clamped: false };
    }
    const n = Number(raw.trim());
    if (!Number.isFinite(n) || n < 1) {
        LogError(
            `LoadPastDecisionReplayTrials: ignoring invalid Knowledge Hub setting '${key}'='${raw}'; falling back to ${fallback} (Finding 1180).`,
        );
        return { Value: fallback, Clamped: false };
    }
    const floored = Math.floor(n);
    if (floored > max) {
        LogStatus(
            `LoadPastDecisionReplayTrials: clamping Knowledge Hub setting '${key}'=${floored} to safety ceiling ${max} (Finding 1180).`,
        );
        return { Value: max, Clamped: true };
    }
    return { Value: floored, Clamped: false };
}

async function readReplayLoaderSettings(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ReplayLoaderSettings> {
    const keys = [
        CANON_REPLAY_SETTING_KEYS.DefaultTrials,
        CANON_REPLAY_SETTING_KEYS.MaxTrials,
        CANON_REPLAY_SETTING_KEYS.ScanFactor,
        CANON_REPLAY_SETTING_KEYS.MaxTurnsPerConversation,
    ];
    const map = await ReadKnowledgeHubSettingsWithSystemAuthority(
        keys,
        contextUser,
        provider,
        'LoadPastDecisionReplayTrials',
    );
    const maxParsed = parseBoundedPositiveInt(
        CANON_REPLAY_SETTING_KEYS.MaxTrials,
        map.get(CANON_REPLAY_SETTING_KEYS.MaxTrials),
        DEFAULT_MAX_REPLAY_TRIALS,
        MAX_CONFIGURABLE_REPLAY_TRIALS,
    );
    const defaultParsed = parseBoundedPositiveInt(
        CANON_REPLAY_SETTING_KEYS.DefaultTrials,
        map.get(CANON_REPLAY_SETTING_KEYS.DefaultTrials),
        DEFAULT_REPLAY_TRIALS_REQUESTED,
        maxParsed.Value,
    );
    const scanParsed = parseBoundedPositiveInt(
        CANON_REPLAY_SETTING_KEYS.ScanFactor,
        map.get(CANON_REPLAY_SETTING_KEYS.ScanFactor),
        DEFAULT_REPLAY_SCAN_FACTOR,
        MAX_CONFIGURABLE_SCAN_FACTOR,
    );
    const turnsParsed = parseBoundedPositiveInt(
        CANON_REPLAY_SETTING_KEYS.MaxTurnsPerConversation,
        map.get(CANON_REPLAY_SETTING_KEYS.MaxTurnsPerConversation),
        DEFAULT_MAX_TURNS_PER_CONVERSATION,
        MAX_CONFIGURABLE_TURNS_PER_CONVERSATION,
    );
    return {
        DefaultTrials: Math.min(maxParsed.Value, defaultParsed.Value),
        MaxTrials: maxParsed.Value,
        ScanFactor: scanParsed.Value,
        MaxTurnsPerConversation: turnsParsed.Value,
        SettingsClamped: maxParsed.Clamped || defaultParsed.Clamped || scanParsed.Clamped || turnsParsed.Clamped,
    };
}

function extractStructuredUserInput(
    rawJson: string | null | undefined,
): { readonly Question: string; readonly ReferenceContext?: string } | null {
    if (!rawJson || rawJson.trim().length === 0) return null;
    const parsed = CleanAndParseJSON<Record<string, unknown>>(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const referenceContext =
        typeof parsed['ReferenceContext'] === 'string' && parsed['ReferenceContext'].trim()
            ? parsed['ReferenceContext'].trim()
            : undefined;
    for (const key of ['Question', 'question', 'Prompt', 'prompt', 'UserMessage', 'userMessage', 'Input', 'input']) {
        const candidate = parsed[key];
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
            return { Question: candidate.trim(), ...(referenceContext ? { ReferenceContext: referenceContext } : {}) };
        }
    }
    const messages = parsed['messages'] ?? parsed['Messages'];
    if (Array.isArray(messages)) {
        for (let i = messages.length - 1; i >= 0; i--) {
            const msg = messages[i];
            if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
                const rec = msg as Record<string, unknown>;
                const role = typeof rec['role'] === 'string' ? rec['role'].trim().toLowerCase() : '';
                const content = typeof rec['content'] === 'string' ? rec['content'].trim() : '';
                if (role === 'user' && content.length > 0) {
                    return { Question: content, ...(referenceContext ? { ReferenceContext: referenceContext } : {}) };
                }
            }
        }
    }
    return null;
}

function chunkIds(ids: readonly string[], size: number): string[][] {
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += size) {
        chunks.push(ids.slice(i, i + size));
    }
    return chunks;
}

interface BatchConversationQuestionResult {
    readonly QuestionsByRunId: UUIDMap<string>;
    readonly TurnCapHitRunIds: UUIDSet;
}

/**
 * Batched lookup of real user questions from `MJ: Conversation Details` (Findings 1182 & 1201):
 * - Batches direct detail and conversation-owner reads.
 * - Verifies conversation ownership (`MJ: Conversations.UserID === run.UserID`) before reading
 *   the immediately preceding `Role='User'` turn for an AI-detail run (never leaks another user's
 *   turn in a shared conversation and never grabs an arbitrary latest turn when `ConversationDetailID`
 *   is absent).
 * - Queries preceding user turns per conversation bounded by `[__mj_CreatedAt] <= <maxDetailIso>`
 *   with `MaxRows = maxTurnsPerConversation`, and records runs where the turn cap truncated history
 *   before the run's timestamp (`TurnCapHitRunIds`) so they are never miscounted as missing questions.
 * - Fails closed with `LogError` on any failed `RunView` instead of masking permission denials.
 */
async function batchResolveConversationUserQuestions(
    runs: readonly PastAgentRunRow[],
    rv: RunView,
    maxTurnsPerConversation: number,
    contextUser: UserInfo,
): Promise<BatchConversationQuestionResult> {
    const resolvedByRunId = new UUIDMap<string>();
    const turnCapHitRunIds = new UUIDSet();
    const detailIdSet = new UUIDSet();
    const detailIds: string[] = [];
    for (const run of runs) {
        if (run.ConversationDetailID && !detailIdSet.Has(run.ConversationDetailID)) {
            detailIdSet.Add(run.ConversationDetailID);
            detailIds.push(run.ConversationDetailID);
        }
    }
    if (detailIds.length === 0) {
        return { QuestionsByRunId: resolvedByRunId, TurnCapHitRunIds: turnCapHitRunIds };
    }

    const detailById = new UUIDMap<ConversationDetailRow>();
    for (const batch of chunkIds(detailIds, RUN_ID_BATCH_SIZE)) {
        const inClause = batch.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const detailRes = await rv.RunView<ConversationDetailRow>(
            {
                EntityName: 'MJ: Conversation Details',
                Fields: ['ID', 'ConversationID', 'UserID', 'Role', 'Message', '__mj_CreatedAt'],
                ExtraFilter: `[ID] IN (${inClause})`,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!detailRes.Success) {
            const errMsg = `LoadPastDecisionReplayTrials: failed querying MJ: Conversation Details: ${detailRes.ErrorMessage ?? 'unknown error'}`;
            LogError(errMsg);
            throw new Error(errMsg);
        }
        for (const row of detailRes.Results ?? []) {
            if (row.ID) detailById.Set(row.ID, row);
        }
    }

    const needsPrecedingTurnRuns: Array<{ readonly Run: PastAgentRunRow; readonly ConvID: string; readonly DetailTs: number }> = [];
    const convIdSet = new UUIDSet();
    const convIdsToCheck: string[] = [];
    for (const run of runs) {
        if (!run.ConversationDetailID) continue;
        const detail = detailById.Get(run.ConversationDetailID);
        if (!detail) continue;
        const isDirectUserTurn = (detail.Role ?? '').trim().toLowerCase() === 'user' && (detail.Message ?? '').trim().length > 0;
        const senderMatchesRun = !detail.UserID || (run.UserID != null && UUIDsEqual(detail.UserID, run.UserID));
        if (isDirectUserTurn && senderMatchesRun) {
            resolvedByRunId.Set(run.ID, detail.Message!.trim());
            continue;
        }
        if (isDirectUserTurn && !senderMatchesRun) {
            continue;
        }
        const convId = detail.ConversationID ?? run.ConversationID;
        if (convId && detail.__mj_CreatedAt) {
            const detailTs = Date.parse(String(detail.__mj_CreatedAt));
            if (Number.isFinite(detailTs)) {
                needsPrecedingTurnRuns.push({ Run: run, ConvID: convId, DetailTs: detailTs });
                if (!convIdSet.Has(convId)) {
                    convIdSet.Add(convId);
                    convIdsToCheck.push(convId);
                }
            }
        }
    }
    if (convIdsToCheck.length === 0) {
        return { QuestionsByRunId: resolvedByRunId, TurnCapHitRunIds: turnCapHitRunIds };
    }

    const convOwnerById = new UUIDMap<string>();
    for (const batch of chunkIds(convIdsToCheck, RUN_ID_BATCH_SIZE)) {
        const inClause = batch.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const convRes = await rv.RunView<ConversationRow>(
            {
                EntityName: 'MJ: Conversations',
                Fields: ['ID', 'UserID'],
                ExtraFilter: `[ID] IN (${inClause})`,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!convRes.Success) {
            const errMsg = `LoadPastDecisionReplayTrials: failed querying MJ: Conversations: ${convRes.ErrorMessage ?? 'unknown error'}`;
            LogError(errMsg);
            throw new Error(errMsg);
        }
        for (const row of convRes.Results ?? []) {
            if (row.ID && row.UserID) convOwnerById.Set(row.ID, row.UserID);
        }
    }

    const ownedConvIdSet = new UUIDSet();
    const ownedConvIds: string[] = [];
    for (const item of needsPrecedingTurnRuns) {
        const convOwner = convOwnerById.Get(item.ConvID);
        if (convOwner && item.Run.UserID && UUIDsEqual(convOwner, item.Run.UserID) && !ownedConvIdSet.Has(item.ConvID)) {
            ownedConvIdSet.Add(item.ConvID);
            ownedConvIds.push(item.ConvID);
        }
    }
    if (ownedConvIds.length === 0) {
        return { QuestionsByRunId: resolvedByRunId, TurnCapHitRunIds: turnCapHitRunIds };
    }

    const runsByOwnedConvId = new UUIDMap<Array<{ readonly Run: PastAgentRunRow; readonly ConvID: string; readonly DetailTs: number }>>();
    for (const item of needsPrecedingTurnRuns) {
        if (!ownedConvIdSet.Has(item.ConvID)) continue;
        const list = runsByOwnedConvId.Get(item.ConvID) ?? [];
        list.push(item);
        runsByOwnedConvId.Set(item.ConvID, list);
    }

    // Findings 1201 & 1219 (D38): read all owned conversations in ONE batched RunViews call
    // (one view per conversation with its own [__mj_CreatedAt] <= maxDetailIso and MaxRows =
    // maxTurnsPerConversation), recording TurnCapHitRunIds whenever a conversation's cap saturates
    // before reaching an earlier run's timestamp.
    const batchEntries: Array<{
        readonly ConvId: string;
        readonly ConvOwner: string | undefined;
        readonly ConvRuns: Array<{ readonly Run: PastAgentRunRow; readonly ConvID: string; readonly DetailTs: number }>;
        readonly Params: {
            readonly EntityName: string;
            readonly Fields: string[];
            readonly ExtraFilter: string;
            readonly OrderBy: string;
            readonly MaxRows: number;
            readonly ResultType: 'simple';
        };
    }> = [];
    for (const convId of ownedConvIds) {
        const convRuns = runsByOwnedConvId.Get(convId) ?? [];
        if (convRuns.length === 0) continue;
        const convOwner = convOwnerById.Get(convId);
        const maxDetailTs = convRuns.reduce((max, item) => Math.max(max, item.DetailTs), Number.NEGATIVE_INFINITY);
        const maxDetailIso = new Date(maxDetailTs).toISOString();
        const senderFilter = convOwner
            ? ` AND ([UserID] IS NULL OR [UserID] = '${EscapeSQLString(convOwner)}')`
            : ' AND [UserID] IS NULL';
        batchEntries.push({
            ConvId: convId,
            ConvOwner: convOwner,
            ConvRuns: convRuns,
            Params: {
                EntityName: 'MJ: Conversation Details',
                Fields: ['ID', 'ConversationID', 'UserID', 'Role', 'Message', '__mj_CreatedAt'],
                ExtraFilter: `[ConversationID] = '${EscapeSQLString(convId)}' AND [Role] = 'User'${senderFilter} AND [__mj_CreatedAt] <= '${EscapeSQLString(maxDetailIso)}'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: maxTurnsPerConversation,
                ResultType: 'simple',
            },
        });
    }
    if (batchEntries.length === 0) {
        return { QuestionsByRunId: resolvedByRunId, TurnCapHitRunIds: turnCapHitRunIds };
    }

    const batchResults = await rv.RunViews<ConversationDetailRow>(
        batchEntries.map((entry) => entry.Params),
        contextUser,
    );

    for (let i = 0; i < batchEntries.length; i++) {
        const entry = batchEntries[i];
        const priorRes = batchResults[i];
        if (!priorRes?.Success) {
            const errMsg = `LoadPastDecisionReplayTrials: failed querying preceding user turns in MJ: Conversation Details: ${priorRes?.ErrorMessage ?? 'unknown error'}`;
            LogError(errMsg);
            throw new Error(errMsg);
        }

        const returnedRows = priorRes.Results ?? [];
        const limitReached = returnedRows.length >= maxTurnsPerConversation;
        const convOwnerNorm = entry.ConvOwner ? NormalizeUUID(entry.ConvOwner) : null;
        const ownerEligibleTurns = returnedRows
            .filter((row) => {
                if (!(row.Message ?? '').trim()) return false;
                return !row.UserID || (convOwnerNorm != null && NormalizeUUID(row.UserID) === convOwnerNorm);
            })
            .sort((a, b) => {
                const aTs = a.__mj_CreatedAt ? Date.parse(String(a.__mj_CreatedAt)) : 0;
                const bTs = b.__mj_CreatedAt ? Date.parse(String(b.__mj_CreatedAt)) : 0;
                return bTs - aTs;
            });

        let oldestReturnedTs = Number.POSITIVE_INFINITY;
        for (const row of returnedRows) {
            const ts = row.__mj_CreatedAt ? Date.parse(String(row.__mj_CreatedAt)) : Number.NaN;
            if (Number.isFinite(ts) && ts < oldestReturnedTs) {
                oldestReturnedTs = ts;
            }
        }

        for (const item of entry.ConvRuns) {
            const preceding = ownerEligibleTurns.find((row) => {
                const rowTs = row.__mj_CreatedAt ? Date.parse(String(row.__mj_CreatedAt)) : Number.NaN;
                return Number.isFinite(rowTs) && rowTs <= item.DetailTs;
            });
            if (preceding?.Message?.trim()) {
                resolvedByRunId.Set(item.Run.ID, preceding.Message.trim());
            } else if (limitReached && (!Number.isFinite(oldestReturnedTs) || item.DetailTs < oldestReturnedTs)) {
                turnCapHitRunIds.Add(item.Run.ID);
            }
        }
    }
    return { QuestionsByRunId: resolvedByRunId, TurnCapHitRunIds: turnCapHitRunIds };
}

async function queryContextItemsForGraph(
    rv: RunView,
    graphId: string,
    requestedRunIds: readonly string[],
    scanLimit: number,
    contextUser: UserInfo,
): Promise<{ readonly Rows: readonly PastContextItemRow[]; readonly ScanSaturated: boolean }> {
    const graphIdLower = graphId.trim().toLowerCase();
    const graphFilterClause = `LOWER([Details]) LIKE '%${EscapeSQLString(graphIdLower)}%'`;

    if (requestedRunIds.length > 0) {
        // Explicit AgentRunIDs path (Finding 1180): chunk by run ID with no artificial context-item
        // MaxRows cutoff so requested runs are never miscounted as unauthorized or other-graph.
        const allRows: PastContextItemRow[] = [];
        for (const batch of chunkIds(requestedRunIds, RUN_ID_BATCH_SIZE)) {
            const reqInList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(',');
            const ctxRes = await rv.RunView<PastContextItemRow>(
                {
                    EntityName: 'MJ: AI Agent Context Items',
                    Fields: ['AgentRunID', 'GraphConceptID', 'Details'],
                    ExtraFilter: `[AgentRunID] IN (${reqInList}) AND ${graphFilterClause}`,
                    OrderBy: '__mj_CreatedAt DESC',
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (!ctxRes.Success) {
                throw new Error(
                    `LoadPastDecisionReplayTrials: failed querying context items: ${ctxRes.ErrorMessage ?? 'unknown error'}`,
                );
            }
            allRows.push(...(ctxRes.Results ?? []));
        }
        return { Rows: allRows, ScanSaturated: false };
    }

    const ctxRes = await rv.RunView<PastContextItemRow>(
        {
            EntityName: 'MJ: AI Agent Context Items',
            Fields: ['AgentRunID', 'GraphConceptID', 'Details'],
            ExtraFilter: `[AgentRunID] IS NOT NULL AND ${graphFilterClause}`,
            OrderBy: '__mj_CreatedAt DESC',
            MaxRows: scanLimit,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!ctxRes.Success) {
        throw new Error(`LoadPastDecisionReplayTrials: failed querying context items: ${ctxRes.ErrorMessage ?? 'unknown error'}`);
    }
    const rows = ctxRes.Results ?? [];
    return { Rows: rows, ScanSaturated: rows.length >= scanLimit };
}

/**
 * Loads persisted past agent-run user questions from `MJ: AI Agent Context Items`, `MJ: AI Agent Runs`,
 * and `MJ: Conversation Details` scoped strictly to `GraphID` and authorized to `ContextUser`
 * (D34 / D38 / Findings 606, 1180, 1182, 1184, 1190).
 */
export async function LoadPastDecisionReplayTrials(
    params: LoadPastDecisionReplayTrialsParams,
): Promise<LoadPastDecisionReplayTrialsResult> {
    const provider = params.Provider ?? params.ContextUser?.OwningProvider;
    if (!provider) {
        throw new Error('LoadPastDecisionReplayTrials: a metadata provider is required.');
    }
    const isOwner = IsOwnerOrSystemUser(params.ContextUser);
    if (params.IncludeOtherUsersRuns === true && !isOwner) {
        throw new Error(
            'LoadPastDecisionReplayTrials: IncludeOtherUsersRuns requires Owner authority; non-Owner callers may only replay their own agent runs (Finding 1184).',
        );
    }

    const settings = await readReplayLoaderSettings(params.ContextUser, provider);
    const requestedMax =
        params.MaxTrials !== undefined ? Math.max(MIN_REPLAY_TRIALS, Math.floor(params.MaxTrials)) : settings.DefaultTrials;
    const maxTrialsApplied = Math.min(settings.MaxTrials, requestedMax);
    let capHit = params.MaxTrials !== undefined && requestedMax > settings.MaxTrials;
    let capReason: 'MaxTrials' | 'ScanLimit' | 'ConversationTurnLimit' | null = capHit ? 'MaxTrials' : null;
    const scanLimit = maxTrialsApplied * settings.ScanFactor;

    const rv = RunView.FromMetadataProvider(provider);
    const requestedRunIds = (params.AgentRunIDs ?? []).map((id) => id.trim()).filter((id) => id.length > 0);
    const { Rows: ctxRows, ScanSaturated: scanSaturated } = await queryContextItemsForGraph(
        rv,
        params.GraphID,
        requestedRunIds,
        scanLimit,
        params.ContextUser,
    );
    const scannedContextItemsCount = ctxRows.length;

    const graphVerifiedRunIds: string[] = [];
    const seenRuns = new UUIDSet();
    for (const row of ctxRows) {
        if (!row.AgentRunID || seenRuns.Has(row.AgentRunID)) continue;
        const parsedDetails = row.Details ? CleanAndParseJSON<Record<string, unknown>>(row.Details) : null;
        const detailGraphId = typeof parsedDetails?.['GraphID'] === 'string' ? parsedDetails['GraphID'] : null;
        if (detailGraphId && UUIDsEqual(detailGraphId, params.GraphID)) {
            seenRuns.Add(row.AgentRunID);
            graphVerifiedRunIds.push(row.AgentRunID);
        }
    }

    let skippedUnauthorizedOrOtherGraphCount = 0;
    if (requestedRunIds.length > 0) {
        for (const reqId of requestedRunIds) {
            if (!seenRuns.Has(reqId)) skippedUnauthorizedOrOtherGraphCount++;
        }
    }
    if (graphVerifiedRunIds.length === 0) {
        if (scanSaturated) {
            capHit = true;
            capReason = capReason ?? 'ScanLimit';
        }
        return {
            Trials: [],
            CapHit: capHit,
            CapReason: capReason,
            SettingsClamped: settings.SettingsClamped,
            MaxTrialsApplied: maxTrialsApplied,
            ScanLimitApplied: scanLimit,
            MaxTurnsPerConversationApplied: settings.MaxTurnsPerConversation,
            ScannedContextItemsCount: scannedContextItemsCount,
            SkippedMissingQuestionCount: 0,
            SkippedConversationTurnCapCount: 0,
            SkippedUnauthorizedOrOtherGraphCount: skippedUnauthorizedOrOtherGraphCount,
        };
    }

    const userScopeClause =
        params.IncludeOtherUsersRuns === true && isOwner
            ? ''
            : ` AND [UserID] = '${EscapeSQLString(params.ContextUser.ID)}'`;
    const returnedRuns: PastAgentRunRow[] = [];
    for (const batch of chunkIds(graphVerifiedRunIds, RUN_ID_BATCH_SIZE)) {
        const inList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const runsRes = await rv.RunView<PastAgentRunRow>(
            {
                EntityName: 'MJ: AI Agent Runs',
                Fields: ['ID', 'UserID', 'ConversationID', 'ConversationDetailID', 'StartingPayload', 'Data'],
                ExtraFilter: `[ID] IN (${inList})${userScopeClause}`,
                OrderBy: '__mj_CreatedAt DESC',
                ResultType: 'simple',
            },
            params.ContextUser,
        );
        if (!runsRes.Success) {
            throw new Error(`LoadPastDecisionReplayTrials: failed querying past agent runs: ${runsRes.ErrorMessage ?? 'unknown error'}`);
        }
        returnedRuns.push(...(runsRes.Results ?? []));
    }

    if (returnedRuns.length < graphVerifiedRunIds.length) {
        skippedUnauthorizedOrOtherGraphCount += graphVerifiedRunIds.length - returnedRuns.length;
    }

    const convLookup = await batchResolveConversationUserQuestions(
        returnedRuns,
        rv,
        settings.MaxTurnsPerConversation,
        params.ContextUser,
    );
    const trials: CanonReplayTrialQuestion[] = [];
    let skippedMissingQuestionCount = 0;
    let skippedConversationTurnCapCount = 0;
    for (const run of returnedRuns) {
        if (trials.length >= maxTrialsApplied) {
            capHit = true;
            capReason = 'MaxTrials';
            break;
        }
        const convQuestion = convLookup.QuestionsByRunId.Get(run.ID) ?? null;
        const structured = extractStructuredUserInput(run.StartingPayload) ?? extractStructuredUserInput(run.Data);
        const question = convQuestion ?? structured?.Question ?? null;
        if (!question) {
            if (convLookup.TurnCapHitRunIds.Has(run.ID)) {
                skippedConversationTurnCapCount++;
            } else {
                skippedMissingQuestionCount++;
            }
            continue;
        }
        trials.push({
            TrialID: `past-run-${run.ID}`,
            Question: question,
            ...(structured?.ReferenceContext ? { ReferenceContext: structured.ReferenceContext } : {}),
            SourceAgentRunID: run.ID,
        });
    }

    // Finding 1180 & 1201: evaluate scan saturation and conversation-turn cap AFTER user filtering &
    // question extraction so truncated runs surface accurately via CapHit/CapReason.
    if (skippedConversationTurnCapCount > 0) {
        capHit = true;
        capReason = capReason ?? 'ConversationTurnLimit';
    }
    if (scanSaturated && trials.length < maxTrialsApplied) {
        capHit = true;
        capReason = capReason ?? 'ScanLimit';
    }

    return {
        Trials: trials,
        CapHit: capHit,
        CapReason: capReason,
        SettingsClamped: settings.SettingsClamped,
        MaxTrialsApplied: maxTrialsApplied,
        ScanLimitApplied: scanLimit,
        MaxTurnsPerConversationApplied: settings.MaxTurnsPerConversation,
        ScannedContextItemsCount: scannedContextItemsCount,
        SkippedMissingQuestionCount: skippedMissingQuestionCount,
        SkippedConversationTurnCapCount: skippedConversationTurnCapCount,
        SkippedUnauthorizedOrOtherGraphCount: skippedUnauthorizedOrOtherGraphCount,
    };
}

