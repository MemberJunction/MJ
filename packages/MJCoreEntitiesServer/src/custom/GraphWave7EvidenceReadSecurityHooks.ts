/**
 * @fileoverview Server-side `PreRunView`/`PostRunView` and `InnerLoad` read-security hooks for
 * Canon Wave 7 graph-scoped evidence tables (Decision A55 & Slice 7.1):
 *
 * 1. `MJ: Graph Scorecard Runs`: requires per-graph `Read` on `GraphID` (honoring direct `'None'` deny).
 * 2. `MJ: Graph Scorecard Measures`: resolves parent `ScorecardRunID -> GraphID` and requires per-graph `Read`.
 * 3. `MJ: Graph Extraction Evaluation Runs`: requires per-graph `Read` on `GraphID`, or `Read` on at least
 *    one active Canon graph for corpus-wide (`GraphID IS NULL`) runs.
 * 4. `MJ: Graph Extraction Evaluation Items`: enforces BOTH parent evaluation-run graph readability AND
 *    Slice 7.1's prompt-run gate ("Only users who may read prompt runs see the per-item rows"):
 *    - Caller must hold `EntityPermissionType.Read` on `MJ: AI Prompt Runs`.
 *    - Rows carrying a `PromptRunID` are kept ONLY if querying `MJ: AI Prompt Runs` AS THE CALLER
 *      returns that `PromptRunID` (honoring `MJ: AI Prompt Runs` RLS own-runs filter).
 *    - Rows with `PromptRunID === null` (e.g., missed gold items) are kept ONLY if the caller is
 *      RLS-exempt on `MJ: AI Prompt Runs` OR can read at least one prompt run linked in the parent
 *      evaluation run's `Details.promptRunIds`.
 *
 * Built on {@link CreateProtectedEntityReadHooks} so narrow `Fields`, `count_only`, paged
 * `TotalRowCount`, direct `InnerLoad`, and saved-query gates all enforce the exact same decision
 * and fail closed on any lookup error.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    EntityPermissionType,
    LogError,
    RunView,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, SafeJSONParse, UUIDMap, UUIDSet } from '@memberjunction/global';
import { GetGraphPermissionProvider, GraphEngine } from '@memberjunction/core-entities';
import {
    CreateProtectedEntityReadHooks,
    type ProtectedRowDecision,
    ReadProtectedRowStringField,
} from './ProtectedEntityReadHookHelper';
import {
    GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY,
    GRAPH_EXTRACTION_EVAL_RUNS_ENTITY,
    GRAPH_SCORECARD_MEASURES_ENTITY,
    GRAPH_SCORECARD_RUNS_ENTITY,
} from './GraphWave7EvidenceGuards.server';

const AI_PROMPT_RUNS_ENTITY = 'MJ: AI Prompt Runs';
const GRAPH_PERMISSIONS_ENTITY = 'MJ: Graph Permissions';
const GRAPHS_ENTITY = 'MJ: Graphs';
const GRAPH_TYPES_ENTITY = 'MJ: Graph Types';

interface UserGraphReadContext {
    readonly IsAdminRole: boolean;
    readonly ReadableGraphIds: UUIDSet | null;
    readonly AdminDeniedGraphIds: UUIDSet;
}

async function resolveUserGraphReadContext(
    candidateGraphIds: readonly string[],
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<UserGraphReadContext> {
    const isAdminRole = GraphEngine.Instance.IsGraphAdminUser(user);
    if (!provider.EntityByName(GRAPH_PERMISSIONS_ENTITY)) {
        return {
            IsAdminRole: isAdminRole,
            ReadableGraphIds: isAdminRole ? null : new UUIDSet(),
            AdminDeniedGraphIds: new UUIDSet(),
        };
    }
    const permProvider = GetGraphPermissionProvider();
    if (isAdminRole) {
        const distinct = Array.from(new UUIDSet(candidateGraphIds.filter((id) => id.trim().length > 0)));
        if (distinct.length === 0) {
            return { IsAdminRole: true, ReadableGraphIds: null, AdminDeniedGraphIds: new UUIDSet() };
        }
        try {
            const denied = await permProvider.GetDirectUserDeniedGraphIds(user, distinct, provider);
            return { IsAdminRole: true, ReadableGraphIds: null, AdminDeniedGraphIds: denied };
        } catch (err: unknown) {
            LogError(`GraphWave7EvidenceReadSecurityHooks: admin deny lookup failed; failing closed: ${err instanceof Error ? err.message : String(err)}`);
            return { IsAdminRole: true, ReadableGraphIds: null, AdminDeniedGraphIds: new UUIDSet(distinct) };
        }
    }
    try {
        const resources = await permProvider.GetUserResources(user, 'Graphs', provider);
        const readable = new UUIDSet(
            resources.filter((r) => r.Actions.includes('Read')).map((r) => r.ResourceID),
        );
        return { IsAdminRole: false, ReadableGraphIds: readable, AdminDeniedGraphIds: new UUIDSet() };
    } catch (err: unknown) {
        LogError(`GraphWave7EvidenceReadSecurityHooks: graph permission lookup failed; failing closed: ${err instanceof Error ? err.message : String(err)}`);
        return { IsAdminRole: false, ReadableGraphIds: new UUIDSet(), AdminDeniedGraphIds: new UUIDSet() };
    }
}

function canReadGraphId(ctx: UserGraphReadContext, graphId: string): boolean {
    if (ctx.ReadableGraphIds !== null) {
        return ctx.ReadableGraphIds.Has(graphId);
    }
    return !ctx.AdminDeniedGraphIds.Has(graphId);
}

async function canReadCorpusWideEvalRun(
    user: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<boolean> {
    if (GraphEngine.Instance.IsGraphAdminUser(user)) {
        return true;
    }
    const permCtx = await resolveUserGraphReadContext([], user, provider);
    if (!permCtx.ReadableGraphIds || permCtx.ReadableGraphIds.Size === 0) {
        return false;
    }
    // Check whether at least one readable graph is an active Canon graph
    try {
        const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? user;
        const typesParams: RunViewParams = {
            EntityName: GRAPH_TYPES_ENTITY,
            Fields: ['ID', 'IsCanon'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
        };
        markInternal(typesParams);
        const typesRes = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; IsCanon: boolean }>(
            typesParams,
            systemUser,
        );
        if (!typesRes.Success || !Array.isArray(typesRes.Results)) {
            return false;
        }
        const canonTypeIds = new UUIDSet(typesRes.Results.filter((t) => Boolean(t.IsCanon)).map((t) => t.ID));
        if (canonTypeIds.Size === 0) {
            return false;
        }
        const readableList = Array.from(permCtx.ReadableGraphIds)
            .map((id) => `'${EscapeSQLString(id)}'`)
            .join(',');
        const graphsParams: RunViewParams = {
            EntityName: GRAPHS_ENTITY,
            ExtraFilter: `[ID] IN (${readableList}) AND [Status] = 'Active'`,
            Fields: ['ID', 'GraphTypeID'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
        };
        markInternal(graphsParams);
        const graphsRes = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; GraphTypeID: string }>(
            graphsParams,
            systemUser,
        );
        if (!graphsRes.Success || !Array.isArray(graphsRes.Results)) {
            return false;
        }
        return graphsRes.Results.some((g) => canonTypeIds.Has(g.GraphTypeID));
    } catch (err: unknown) {
        LogError(`GraphWave7EvidenceReadSecurityHooks: corpus-wide eval check failed; failing closed: ${err instanceof Error ? err.message : String(err)}`);
        return false;
    }
}

async function lookupScorecardRunGraphIds(
    scorecardRunIds: readonly string[],
    user: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<UUIDMap<string>> {
    const out = new UUIDMap<string>();
    const unique = Array.from(new UUIDSet(scorecardRunIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0) {
        return out;
    }
    try {
        const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? user;
        const params: RunViewParams = {
            EntityName: GRAPH_SCORECARD_RUNS_ENTITY,
            ExtraFilter: `[ID] IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            Fields: ['ID', 'GraphID'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
        };
        markInternal(params);
        const res = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; GraphID: string }>(params, systemUser);
        if (res.Success && Array.isArray(res.Results)) {
            for (const row of res.Results) {
                if (row.ID && row.GraphID) {
                    out.Set(row.ID, row.GraphID);
                }
            }
        }
    } catch (err: unknown) {
        LogError(`GraphWave7EvidenceReadSecurityHooks: parent scorecard lookup failed; failing closed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return out;
}

interface ParentEvalRunInfo {
    readonly GraphID: string | null;
    readonly PromptRunIDs: readonly string[];
}

function extractPromptRunIdsFromEvalDetails(rawDetails: string | null | undefined): string[] {
    if (!rawDetails || rawDetails.trim().length === 0) {
        return [];
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(rawDetails);
    if (!parsed || typeof parsed !== 'object') {
        return [];
    }
    const rawList = parsed['promptRunIds'] ?? parsed['PromptRunIDs'];
    if (!Array.isArray(rawList)) {
        return [];
    }
    return rawList.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
}

async function lookupParentEvalRuns(
    evalRunIds: readonly string[],
    user: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<UUIDMap<ParentEvalRunInfo>> {
    const out = new UUIDMap<ParentEvalRunInfo>();
    const unique = Array.from(new UUIDSet(evalRunIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0) {
        return out;
    }
    try {
        const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? user;
        const params: RunViewParams = {
            EntityName: GRAPH_EXTRACTION_EVAL_RUNS_ENTITY,
            ExtraFilter: `[ID] IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            Fields: ['ID', 'GraphID', 'Details'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
        };
        markInternal(params);
        const res = await RunView.FromMetadataProvider(provider).RunView<{
            ID: string;
            GraphID: string | null;
            Details: string | null;
        }>(params, systemUser);
        if (res.Success && Array.isArray(res.Results)) {
            for (const row of res.Results) {
                if (row.ID) {
                    out.Set(row.ID, {
                        GraphID: row.GraphID ? row.GraphID.trim() : null,
                        PromptRunIDs: extractPromptRunIdsFromEvalDetails(row.Details),
                    });
                }
            }
        }
    } catch (err: unknown) {
        LogError(`GraphWave7EvidenceReadSecurityHooks: parent evaluation run lookup failed; failing closed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return out;
}

async function loadCallerReadablePromptRunIds(
    candidatePromptRunIds: readonly string[],
    user: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<UUIDSet> {
    const out = new UUIDSet();
    const unique = Array.from(new UUIDSet(candidatePromptRunIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0) {
        return out;
    }
    try {
        // Query strictly AS THE CALLER so entity Read permission AND MJ: AI Prompt Runs RLS apply!
        const params: RunViewParams = {
            EntityName: AI_PROMPT_RUNS_ENTITY,
            ExtraFilter: `[ID] IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            Fields: ['ID'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
        };
        markInternal(params);
        const res = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(params, user);
        if (res.Success && Array.isArray(res.Results)) {
            for (const row of res.Results) {
                if (row.ID) {
                    out.Add(row.ID);
                }
            }
        }
    } catch (err: unknown) {
        LogError(`GraphWave7EvidenceReadSecurityHooks: caller prompt-run readability probe failed; failing closed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return out;
}

const scorecardRunHooks = CreateProtectedEntityReadHooks({
    EntityName: GRAPH_SCORECARD_RUNS_ENTITY,
    LogTag: 'GraphScorecardRunReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => ['ID', 'GraphID'],
    EvaluateRows: async (rows, _params, contextUser, provider): Promise<ProtectedRowDecision[]> => {
        const graphIds = rows
            .map((r) => ReadProtectedRowStringField(r, 'GraphID'))
            .filter((id): id is string => Boolean(id));
        const permCtx = await resolveUserGraphReadContext(graphIds, contextUser, provider);
        return rows.map((row) => {
            const graphId = ReadProtectedRowStringField(row, 'GraphID');
            if (!graphId || !canReadGraphId(permCtx, graphId)) {
                return { Action: 'Drop' };
            }
            return { Action: 'Keep' };
        });
    },
});

const scorecardMeasureHooks = CreateProtectedEntityReadHooks({
    EntityName: GRAPH_SCORECARD_MEASURES_ENTITY,
    LogTag: 'GraphScorecardMeasureReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => ['ID', 'ScorecardRunID'],
    EvaluateRows: async (rows, _params, contextUser, provider): Promise<ProtectedRowDecision[]> => {
        const runIds = rows
            .map((r) => ReadProtectedRowStringField(r, 'ScorecardRunID'))
            .filter((id): id is string => Boolean(id));
        const graphByRunId = await lookupScorecardRunGraphIds(runIds, contextUser, provider, (p) =>
            scorecardRunHooks.MarkInternalParams(p),
        );
        const permCtx = await resolveUserGraphReadContext(Array.from(graphByRunId.Values()), contextUser, provider);
        return rows.map((row) => {
            const runId = ReadProtectedRowStringField(row, 'ScorecardRunID');
            const graphId = runId ? graphByRunId.Get(runId) : undefined;
            if (!graphId || !canReadGraphId(permCtx, graphId)) {
                return { Action: 'Drop' };
            }
            return { Action: 'Keep' };
        });
    },
});

const extractionEvalRunHooks = CreateProtectedEntityReadHooks({
    EntityName: GRAPH_EXTRACTION_EVAL_RUNS_ENTITY,
    LogTag: 'GraphExtractionEvalRunReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => ['ID', 'GraphID'],
    EvaluateRows: async (rows, _params, contextUser, provider): Promise<ProtectedRowDecision[]> => {
        const graphIds = rows
            .map((r) => ReadProtectedRowStringField(r, 'GraphID'))
            .filter((id): id is string => Boolean(id));
        const hasNullGraph = rows.some((r) => !ReadProtectedRowStringField(r, 'GraphID'));
        const [permCtx, canReadCorpus] = await Promise.all([
            resolveUserGraphReadContext(graphIds, contextUser, provider),
            hasNullGraph
                ? canReadCorpusWideEvalRun(contextUser, provider, (p) => extractionEvalRunHooks.MarkInternalParams(p))
                : Promise.resolve(false),
        ]);
        return rows.map((row) => {
            const graphId = ReadProtectedRowStringField(row, 'GraphID');
            if (!graphId) {
                return canReadCorpus ? { Action: 'Keep' } : { Action: 'Drop' };
            }
            return canReadGraphId(permCtx, graphId) ? { Action: 'Keep' } : { Action: 'Drop' };
        });
    },
});

const extractionEvalItemHooks = CreateProtectedEntityReadHooks({
    EntityName: GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY,
    LogTag: 'GraphExtractionEvalItemReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => ['ID', 'EvaluationRunID', 'PromptRunID'],
    EvaluateRows: async (rows, _params, contextUser, provider): Promise<ProtectedRowDecision[]> => {
        // Slice 7.1 gate: ONLY users who may read MJ: AI Prompt Runs see per-item rows.
        const promptRunsEntity = provider.EntityByName(AI_PROMPT_RUNS_ENTITY);
        if (!promptRunsEntity) {
            LogError('GraphExtractionEvalItemReadSecurityHook: MJ: AI Prompt Runs metadata missing; failing closed.');
            return rows.map(() => ({ Action: 'Drop' }));
        }
        const promptRunPerms = promptRunsEntity.GetUserPermisions(contextUser);
        if (!promptRunPerms?.CanRead) {
            return rows.map(() => ({ Action: 'Drop' }));
        }
        const promptRunRlsExempt = promptRunsEntity.UserExemptFromRowLevelSecurity(
            contextUser,
            EntityPermissionType.Read,
        );

        const evalRunIds = rows
            .map((r) => ReadProtectedRowStringField(r, 'EvaluationRunID'))
            .filter((id): id is string => Boolean(id));
        const parentRuns = await lookupParentEvalRuns(evalRunIds, contextUser, provider, (p) =>
            extractionEvalRunHooks.MarkInternalParams(p),
        );

        const candidateGraphIds: string[] = [];
        let hasCorpusWideParent = false;
        const candidatePromptRunIds: string[] = [];

        for (const row of rows) {
            const evalRunId = ReadProtectedRowStringField(row, 'EvaluationRunID');
            const parent = evalRunId ? parentRuns.Get(evalRunId) : undefined;
            if (parent) {
                if (parent.GraphID) {
                    candidateGraphIds.push(parent.GraphID);
                } else {
                    hasCorpusWideParent = true;
                }
                if (!promptRunRlsExempt) {
                    for (const pid of parent.PromptRunIDs) {
                        candidatePromptRunIds.push(pid);
                    }
                }
            }
            const itemPromptRunId = ReadProtectedRowStringField(row, 'PromptRunID');
            if (itemPromptRunId && !promptRunRlsExempt) {
                candidatePromptRunIds.push(itemPromptRunId);
            }
        }

        const [permCtx, canReadCorpus, readablePromptRunIds] = await Promise.all([
            resolveUserGraphReadContext(candidateGraphIds, contextUser, provider),
            hasCorpusWideParent
                ? canReadCorpusWideEvalRun(contextUser, provider, (p) => extractionEvalRunHooks.MarkInternalParams(p))
                : Promise.resolve(false),
            promptRunRlsExempt
                ? Promise.resolve(new UUIDSet())
                : loadCallerReadablePromptRunIds(candidatePromptRunIds, contextUser, provider, (p) =>
                    extractionEvalItemHooks.MarkInternalParams(p),
                ),
        ]);

        return rows.map((row) => {
            const evalRunId = ReadProtectedRowStringField(row, 'EvaluationRunID');
            const parent = evalRunId ? parentRuns.Get(evalRunId) : undefined;
            if (!parent) {
                return { Action: 'Drop' };
            }
            const graphAllowed = parent.GraphID
                ? canReadGraphId(permCtx, parent.GraphID)
                : canReadCorpus;
            if (!graphAllowed) {
                return { Action: 'Drop' };
            }
            if (promptRunRlsExempt) {
                return { Action: 'Keep' };
            }
            const itemPromptRunId = ReadProtectedRowStringField(row, 'PromptRunID');
            if (itemPromptRunId) {
                return readablePromptRunIds.Has(itemPromptRunId) ? { Action: 'Keep' } : { Action: 'Drop' };
            }
            // Item has no individual PromptRunID (e.g. missed gold item): require caller to be able to read
            // at least one prompt run recorded on the parent evaluation run.
            if (parent.PromptRunIDs.length > 0 && parent.PromptRunIDs.some((pid) => readablePromptRunIds.Has(pid))) {
                return { Action: 'Keep' };
            }
            return { Action: 'Drop' };
        });
    },
});

export const GraphScorecardRunPreRunViewHook = scorecardRunHooks.PreRunViewHook;
export const GraphScorecardRunPostRunViewHook = scorecardRunHooks.PostRunViewHook;
export const GraphScorecardMeasurePreRunViewHook = scorecardMeasureHooks.PreRunViewHook;
export const GraphScorecardMeasurePostRunViewHook = scorecardMeasureHooks.PostRunViewHook;
export const GraphExtractionEvalRunPreRunViewHook = extractionEvalRunHooks.PreRunViewHook;
export const GraphExtractionEvalRunPostRunViewHook = extractionEvalRunHooks.PostRunViewHook;
export const GraphExtractionEvalItemPreRunViewHook = extractionEvalItemHooks.PreRunViewHook;
export const GraphExtractionEvalItemPostRunViewHook = extractionEvalItemHooks.PostRunViewHook;

/** Registers all Wave 7 graph-evidence read-security hooks idempotently. */
export function EnsureGraphWave7EvidenceReadSecurityRegistered(): void {
    scorecardRunHooks.EnsureRegistered();
    scorecardMeasureHooks.EnsureRegistered();
    extractionEvalRunHooks.EnsureRegistered();
    extractionEvalItemHooks.EnsureRegistered();
}

EnsureGraphWave7EvidenceReadSecurityRegistered();
