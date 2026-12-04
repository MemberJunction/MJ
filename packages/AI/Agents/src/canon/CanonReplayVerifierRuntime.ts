/**
 * @fileoverview Production past-decision trial loader, managed-prompt counterfactual responder,
 * cross-vendor pairwise judge, and end-to-end proposal replay orchestration (Wave 5 Slice 5.5 /
 * D34 / D38 / Findings 606, 1179–1182, 1184).
 *
 * @module @memberjunction/ai-agents
 */

import {
    CompositeKey,
    RunView,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import {
    PROPOSAL_LEDGER_ENTITY,
    ReadKnowledgeHubSettingsWithSystemAuthority,
    type MJAIAgentLearningCycleProposalEntity,
    type MJGraphEntity,
} from '@memberjunction/core-entities';
import { AIPromptParams, type AIPromptRunResult } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { CleanAndParseJSON, EscapeSQLString, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { CanonContextResolver } from './CanonContextResolver';
import { EscapeUntrustedReviewPromptText } from './CanonProposalAIReviewer';
import {
    CANON_REPLAY_JUDGE_PROMPT_NAME,
    CANON_REPLAY_RESPONDER_PROMPT_NAME,
    DEFAULT_MAX_REPLAY_TRIALS,
    MIN_REPLAY_TRIALS,
    VerifyProposalByReplay,
    type CanonReplayJudgeChoice,
    type CanonReplayJudgeInput,
    type CanonReplayJudgeOutput,
    type CanonReplayResponderInput,
    type CanonReplayResponderOutput,
    type CanonReplayTrialQuestion,
    type ICanonReplayJudge,
    type ICanonReplayResponder,
    type VerifyProposalByReplayResult,
} from './CanonReplayVerifier';

/** Knowledge Hub `MJ: Application Settings` keys governing counterfactual replay trial loading (Finding 1180). */
export const CANON_REPLAY_SETTING_KEYS = {
    DefaultTrials: 'canon.replay.defaultTrials',
    MaxTrials: 'canon.replay.maxTrials',
    ScanFactor: 'canon.replay.scanFactor',
} as const;

const DEFAULT_REPLAY_TRIALS_REQUESTED = 10; // Default trials per proposal when caller omits MaxTrials
const DEFAULT_REPLAY_SCAN_FACTOR = 10; // Default context-item scan multiplier per trial
const MAX_CONFIGURABLE_REPLAY_TRIALS = 500; // Hard safety ceiling for misconfigured Knowledge Hub setting
const MAX_CONFIGURABLE_SCAN_FACTOR = 50; // Hard safety ceiling for scan multiplier

/** Parameters for {@link LoadPastDecisionReplayTrials} (D34 / D38 / Findings 606, 1180, 1182, 1184). */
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

/** Structured result of {@link LoadPastDecisionReplayTrials} exposing cap hits and skip counts (Finding 1180). */
export interface LoadPastDecisionReplayTrialsResult {
    readonly Trials: readonly CanonReplayTrialQuestion[];
    readonly CapHit: boolean;
    readonly CapReason: 'MaxTrials' | 'ScanLimit' | null;
    readonly MaxTrialsApplied: number;
    readonly ScanLimitApplied: number;
    readonly ScannedContextItemsCount: number;
    readonly SkippedMissingQuestionCount: number;
    readonly SkippedUnauthorizedOrOtherGraphCount: number;
}

interface ReplayLoaderSettings {
    readonly DefaultTrials: number;
    readonly MaxTrials: number;
    readonly ScanFactor: number;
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

interface ConversationDetailRow {
    readonly ID: string;
    readonly ConversationID?: string | null;
    readonly Role?: string | null;
    readonly Message?: string | null;
    readonly __mj_CreatedAt?: Date | string | null;
}

function normalizeVendor(vendor: string | null | undefined): string {
    return (vendor ?? '').trim().toLowerCase();
}

function parseBoundedPositiveInt(raw: string | undefined, fallback: number, max: number): number {
    if (raw == null || raw.trim().length === 0) return fallback;
    const n = Number(raw.trim());
    if (!Number.isFinite(n) || n < 1) return fallback;
    return Math.min(max, Math.floor(n));
}

async function readReplayLoaderSettings(
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ReplayLoaderSettings> {
    const keys = [
        CANON_REPLAY_SETTING_KEYS.DefaultTrials,
        CANON_REPLAY_SETTING_KEYS.MaxTrials,
        CANON_REPLAY_SETTING_KEYS.ScanFactor,
    ];
    const map = await ReadKnowledgeHubSettingsWithSystemAuthority(
        keys,
        contextUser,
        provider,
        'LoadPastDecisionReplayTrials',
    );
    const maxTrials = parseBoundedPositiveInt(
        map.get(CANON_REPLAY_SETTING_KEYS.MaxTrials),
        DEFAULT_MAX_REPLAY_TRIALS,
        MAX_CONFIGURABLE_REPLAY_TRIALS,
    );
    const defaultTrials = Math.min(
        maxTrials,
        parseBoundedPositiveInt(
            map.get(CANON_REPLAY_SETTING_KEYS.DefaultTrials),
            DEFAULT_REPLAY_TRIALS_REQUESTED,
            maxTrials,
        ),
    );
    const scanFactor = parseBoundedPositiveInt(
        map.get(CANON_REPLAY_SETTING_KEYS.ScanFactor),
        DEFAULT_REPLAY_SCAN_FACTOR,
        MAX_CONFIGURABLE_SCAN_FACTOR,
    );
    return { DefaultTrials: defaultTrials, MaxTrials: maxTrials, ScanFactor: scanFactor };
}

function extractStructuredUserInput(rawJson: string | null | undefined): { readonly Question: string; readonly ReferenceContext?: string } | null {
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

async function resolveConversationUserQuestion(
    run: PastAgentRunRow,
    rv: RunView,
    contextUser: UserInfo,
): Promise<string | null> {
    if (!run.ConversationDetailID && !run.ConversationID) return null;
    if (run.ConversationDetailID) {
        const detailRes = await rv.RunView<ConversationDetailRow>(
            {
                EntityName: 'MJ: Conversation Details',
                Fields: ['ID', 'ConversationID', 'Role', 'Message', '__mj_CreatedAt'],
                ExtraFilter: `[ID] = '${EscapeSQLString(run.ConversationDetailID)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (detailRes.Success && detailRes.Results.length > 0) {
            const detail = detailRes.Results[0];
            if ((detail.Role ?? '').trim().toLowerCase() === 'user' && (detail.Message ?? '').trim().length > 0) {
                return detail.Message!.trim();
            }
            const convId = detail.ConversationID ?? run.ConversationID;
            if (convId) {
                const priorRes = await rv.RunView<ConversationDetailRow>(
                    {
                        EntityName: 'MJ: Conversation Details',
                        Fields: ['ID', 'Role', 'Message', '__mj_CreatedAt'],
                        ExtraFilter: `[ConversationID] = '${EscapeSQLString(convId)}' AND [Role] = 'User'`,
                        OrderBy: '__mj_CreatedAt DESC',
                        MaxRows: 10,
                        ResultType: 'simple',
                    },
                    contextUser,
                );
                if (priorRes.Success && priorRes.Results.length > 0) {
                    const detailTs = detail.__mj_CreatedAt ? Date.parse(String(detail.__mj_CreatedAt)) : Number.POSITIVE_INFINITY;
                    const prior = priorRes.Results.find((row) => {
                        if (!(row.Message ?? '').trim()) return false;
                        const rowTs = row.__mj_CreatedAt ? Date.parse(String(row.__mj_CreatedAt)) : 0;
                        return rowTs <= detailTs;
                    });
                    if (prior?.Message?.trim()) return prior.Message.trim();
                }
            }
        }
    }
    if (run.ConversationID) {
        const convRes = await rv.RunView<ConversationDetailRow>(
            {
                EntityName: 'MJ: Conversation Details',
                Fields: ['ID', 'Role', 'Message'],
                ExtraFilter: `[ConversationID] = '${EscapeSQLString(run.ConversationID)}' AND [Role] = 'User'`,
                OrderBy: '__mj_CreatedAt DESC',
                MaxRows: 1,
                ResultType: 'simple',
            },
            contextUser,
        );
        const msg = convRes.Success ? (convRes.Results[0]?.Message ?? '').trim() : '';
        if (msg.length > 0) return msg;
    }
    return null;
}

/**
 * Loads persisted past agent-run user questions from `MJ: AI Agent Context Items`, `MJ: AI Agent Runs`,
 * and `MJ: Conversation Details` scoped strictly to `GraphID` and authorized to `ContextUser`
 * (D34 / D38 / Findings 606, 1180, 1182, 1184).
 *
 * - Never falls back to `run.Message` (which holds the agent's final reply); skips runs lacking a user question.
 * - Filters `GraphID` in SQL and enforces `GraphID` even when `AgentRunIDs` is explicitly supplied.
 * - Restricts `MJ: AI Agent Runs` to `UserID = ContextUser.ID` unless `ContextUser.Type === 'Owner'` and
 *   `IncludeOtherUsersRuns === true` (Finding 1184).
 * - Reports `CapHit` and `CapReason` whenever configured Knowledge Hub caps truncate results (Finding 1180).
 */
export async function LoadPastDecisionReplayTrials(
    params: LoadPastDecisionReplayTrialsParams,
): Promise<LoadPastDecisionReplayTrialsResult> {
    const provider = params.Provider ?? params.ContextUser?.OwningProvider;
    if (!provider) {
        throw new Error('LoadPastDecisionReplayTrials: a metadata provider is required.');
    }
    const isOwner = params.ContextUser.Type === 'Owner';
    if (params.IncludeOtherUsersRuns === true && !isOwner) {
        throw new Error(
            'LoadPastDecisionReplayTrials: IncludeOtherUsersRuns requires Owner authority; non-Owner callers may only replay their own agent runs (Finding 1184).',
        );
    }

    const settings = await readReplayLoaderSettings(params.ContextUser, provider);
    const requestedMax = params.MaxTrials !== undefined ? Math.max(MIN_REPLAY_TRIALS, Math.floor(params.MaxTrials)) : settings.DefaultTrials;
    const maxTrialsApplied = Math.min(settings.MaxTrials, requestedMax);
    let capHit = params.MaxTrials !== undefined && requestedMax > settings.MaxTrials;
    let capReason: 'MaxTrials' | 'ScanLimit' | null = capHit ? 'MaxTrials' : null;
    const scanLimit = maxTrialsApplied * settings.ScanFactor;

    const rv = RunView.FromMetadataProvider(provider);
    const graphIdLower = params.GraphID.trim().toLowerCase();
    const graphFilterClause = `LOWER([Details]) LIKE '%${EscapeSQLString(graphIdLower)}%'`;

    const requestedRunIds = (params.AgentRunIDs ?? []).map((id) => id.trim()).filter((id) => id.length > 0);
    let skippedUnauthorizedOrOtherGraphCount = 0;
    let ctxFilter = `[AgentRunID] IS NOT NULL AND ${graphFilterClause}`;
    if (requestedRunIds.length > 0) {
        const reqInList = requestedRunIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        ctxFilter = `[AgentRunID] IN (${reqInList}) AND ${graphFilterClause}`;
    }

    const ctxRes = await rv.RunView<PastContextItemRow>(
        {
            EntityName: 'MJ: AI Agent Context Items',
            Fields: ['AgentRunID', 'GraphConceptID', 'Details'],
            ExtraFilter: ctxFilter,
            OrderBy: '__mj_CreatedAt DESC',
            MaxRows: requestedRunIds.length > 0 ? Math.max(scanLimit, requestedRunIds.length * 4) : scanLimit,
            ResultType: 'simple',
        },
        params.ContextUser,
    );
    if (!ctxRes.Success) {
        throw new Error(`LoadPastDecisionReplayTrials: failed querying context items: ${ctxRes.ErrorMessage ?? 'unknown error'}`);
    }
    const scannedContextItemsCount = (ctxRes.Results ?? []).length;

    const graphVerifiedRunIds: string[] = [];
    const seenRuns = new UUIDSet();
    for (const row of ctxRes.Results ?? []) {
        if (!row.AgentRunID || seenRuns.Has(row.AgentRunID)) continue;
        const parsedDetails = row.Details ? CleanAndParseJSON<Record<string, unknown>>(row.Details) : null;
        const detailGraphId = typeof parsedDetails?.['GraphID'] === 'string' ? parsedDetails['GraphID'] : null;
        if (detailGraphId && UUIDsEqual(detailGraphId, params.GraphID)) {
            seenRuns.Add(row.AgentRunID);
            graphVerifiedRunIds.push(row.AgentRunID);
        }
    }

    if (requestedRunIds.length > 0) {
        for (const reqId of requestedRunIds) {
            if (!seenRuns.Has(reqId)) skippedUnauthorizedOrOtherGraphCount++;
        }
    }
    if (requestedRunIds.length === 0 && scannedContextItemsCount >= scanLimit && graphVerifiedRunIds.length < maxTrialsApplied) {
        capHit = true;
        capReason = capReason ?? 'ScanLimit';
    }
    if (graphVerifiedRunIds.length === 0) {
        return {
            Trials: [],
            CapHit: capHit,
            CapReason: capReason,
            MaxTrialsApplied: maxTrialsApplied,
            ScanLimitApplied: scanLimit,
            ScannedContextItemsCount: scannedContextItemsCount,
            SkippedMissingQuestionCount: 0,
            SkippedUnauthorizedOrOtherGraphCount: skippedUnauthorizedOrOtherGraphCount,
        };
    }

    const inList = graphVerifiedRunIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const userScopeClause =
        params.IncludeOtherUsersRuns === true && isOwner
            ? ''
            : ` AND [UserID] = '${EscapeSQLString(params.ContextUser.ID)}'`;
    const runsRes = await rv.RunView<PastAgentRunRow>(
        {
            EntityName: 'MJ: AI Agent Runs',
            Fields: ['ID', 'UserID', 'ConversationID', 'ConversationDetailID', 'StartingPayload', 'Data'],
            ExtraFilter: `[ID] IN (${inList})${userScopeClause}`,
            OrderBy: '__mj_CreatedAt DESC',
            MaxRows: graphVerifiedRunIds.length,
            ResultType: 'simple',
        },
        params.ContextUser,
    );
    if (!runsRes.Success) {
        throw new Error(`LoadPastDecisionReplayTrials: failed querying past agent runs: ${runsRes.ErrorMessage ?? 'unknown error'}`);
    }

    const returnedRuns = runsRes.Results ?? [];
    if (returnedRuns.length < graphVerifiedRunIds.length) {
        skippedUnauthorizedOrOtherGraphCount += graphVerifiedRunIds.length - returnedRuns.length;
    }

    const trials: CanonReplayTrialQuestion[] = [];
    let skippedMissingQuestionCount = 0;
    for (const run of returnedRuns) {
        if (trials.length >= maxTrialsApplied) {
            capHit = true;
            capReason = 'MaxTrials';
            break;
        }
        const convQuestion = await resolveConversationUserQuestion(run, rv, params.ContextUser);
        const structured = extractStructuredUserInput(run.StartingPayload) ?? extractStructuredUserInput(run.Data);
        const question = convQuestion ?? structured?.Question ?? null;
        if (!question) {
            skippedMissingQuestionCount++;
            continue;
        }
        trials.push({
            TrialID: `past-run-${run.ID}`,
            Question: question,
            ...(structured?.ReferenceContext ? { ReferenceContext: structured.ReferenceContext } : {}),
            SourceAgentRunID: run.ID,
        });
    }

    return {
        Trials: trials,
        CapHit: capHit,
        CapReason: capReason,
        MaxTrialsApplied: maxTrialsApplied,
        ScanLimitApplied: scanLimit,
        ScannedContextItemsCount: scannedContextItemsCount,
        SkippedMissingQuestionCount: skippedMissingQuestionCount,
        SkippedUnauthorizedOrOtherGraphCount: skippedUnauthorizedOrOtherGraphCount,
    };
}

function resolveVendorFromAIEngine(modelId: string | null | undefined, vendorId?: string | null): string {
    const vendorNameById = new UUIDMap<string>();
    for (const v of AIEngine.Instance.Vendors ?? []) {
        if (v.ID && v.Name) vendorNameById.Set(v.ID, v.Name);
    }
    if (vendorId) {
        const direct = vendorNameById.Get(vendorId);
        if (direct) return direct;
    }
    if (modelId) {
        const mv = (AIEngine.Instance.ModelVendors ?? []).find(
            (m) => UUIDsEqual(m.ModelID, modelId) && m.Status === 'Active',
        );
        if (mv?.Vendor) return mv.Vendor;
        if (mv?.VendorID) {
            const byMv = vendorNameById.Get(mv.VendorID);
            if (byMv) return byMv;
        }
    }
    return '';
}

function resolveActualExecutedModelAndVendor<T>(
    runResult: AIPromptRunResult<T>,
    contextLabel: string,
): { readonly ModelID: string; readonly VendorName: string } {
    const actualModelId =
        runResult.promptRun?.ModelID?.trim() ||
        runResult.modelInfo?.modelId?.trim() ||
        runResult.modelSelectionInfo?.modelSelected?.ID?.trim() ||
        '';
    const actualVendorId = runResult.promptRun?.VendorID?.trim() || null;
    if (!actualModelId) {
        throw new Error(
            `${contextLabel}: prompt run did not report an actual executed ModelID; refusing to trust planned model for cross-vendor separation (Finding 1181).`,
        );
    }
    const vendorName = resolveVendorFromAIEngine(actualModelId, actualVendorId);
    if (!vendorName) {
        throw new Error(
            `${contextLabel}: could not resolve actual AI Vendor for executed ModelID '${actualModelId}' (Finding 1181).`,
        );
    }
    return { ModelID: actualModelId, VendorName: vendorName };
}

async function resolvePromptAndCandidateModels(
    promptName: string,
    contextUser: UserInfo,
    options?: { readonly ModelID?: string; readonly ExcludedVendors?: readonly string[] },
): Promise<{
    readonly Prompt: NonNullable<(typeof AIEngine.Instance.Prompts)[number]>;
    readonly CandidateModelIDs: readonly string[];
}> {
    if (!AIEngine.Instance.Loaded) {
        await AIEngine.Instance.Config(false, contextUser);
    }
    const prompt = (AIEngine.Instance.Prompts ?? []).find(
        (p) => (p.Name ?? '').trim().toLowerCase() === promptName.trim().toLowerCase(),
    );
    if (!prompt) {
        throw new Error(`CanonReplayVerifier: managed prompt '${promptName}' not found in AIEngine.`);
    }
    const excluded = new Set((options?.ExcludedVendors ?? []).map(normalizeVendor).filter((v) => v.length > 0));

    if (options?.ModelID) {
        const vendor = resolveVendorFromAIEngine(options.ModelID);
        if (!vendor) {
            throw new Error(`CanonReplayVerifier: could not resolve AI Vendor for ModelID '${options.ModelID}'.`);
        }
        if (excluded.has(normalizeVendor(vendor))) {
            throw new Error(`CanonReplayVerifier: ModelID '${options.ModelID}' belongs to excluded vendor '${vendor}'.`);
        }
        return { Prompt: prompt, CandidateModelIDs: [options.ModelID] };
    }

    const activePromptModels = (AIEngine.Instance.PromptModels ?? [])
        .filter((pm) => UUIDsEqual(pm.PromptID, prompt.ID) && pm.Status === 'Active' && Boolean(pm.ModelID))
        .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));

    const eligibleModelIds: string[] = [];
    for (const pm of activePromptModels) {
        const vendor = resolveVendorFromAIEngine(pm.ModelID, pm.VendorID);
        if (!vendor || excluded.has(normalizeVendor(vendor))) {
            continue;
        }
        if (!eligibleModelIds.some((id) => UUIDsEqual(id, pm.ModelID))) {
            eligibleModelIds.push(pm.ModelID);
        }
    }

    if (eligibleModelIds.length > 0) {
        return { Prompt: prompt, CandidateModelIDs: eligibleModelIds };
    }

    throw new Error(
        `CanonReplayVerifier: no active model on prompt '${promptName}' satisfies cross-vendor separation (excluded: ${Array.from(excluded).join(', ') || 'none'}).`,
    );
}

/** Options for {@link ManagedPromptCanonReplayResponder} (D34 / Findings 606, 1179, 1181). */
export interface ManagedPromptCanonReplayResponderOptions {
    readonly GraphName?: string;
    readonly GraphNames?: readonly string[];
    readonly PromptName?: string;
    readonly ModelID?: string;
    readonly Resolver?: CanonContextResolver;
    readonly RunnerFactory?: () => AIPromptRunner;
    readonly Provider?: IMetadataProvider;
}

/**
 * Production {@link ICanonReplayResponder}: resolves ONLY Approved Canon concepts via
 * {@link CanonContextResolver.Resolve} (`IncludeProposed: false`, never admitting unrelated
 * pending proposals per Finding 1179), appends ONLY `input.CandidateConceptText` when
 * `input.IncludeCandidate === true`, executes `'Canon Replay Responder'`, and returns the
 * ACTUAL executed model/vendor from `promptRun` (Finding 1181).
 */
export class ManagedPromptCanonReplayResponder implements ICanonReplayResponder {
    private readonly options: ManagedPromptCanonReplayResponderOptions;

    public constructor(options: ManagedPromptCanonReplayResponderOptions = {}) {
        this.options = options;
    }

    public async ProduceAnswer(input: CanonReplayResponderInput): Promise<CanonReplayResponderOutput> {
        const resolver = this.options.Resolver ?? new CanonContextResolver();
        const provider = this.options.Provider ?? input.ContextUser?.OwningProvider;
        // Finding 1179 (D34): ALWAYS resolve strictly Approved concepts (IncludeProposed: false)
        // so unrelated pending proposals never contaminate the counterfactual comparison.
        const resolved = await resolver.Resolve({
            Question: input.Trial.Question,
            GraphName: this.options.GraphName,
            GraphNames: this.options.GraphNames,
            IncludeProposed: false,
            EmitGapAlerts: false,
            ContextUser: input.ContextUser,
            Provider: provider,
        });

        let canonContext = resolved.PromptText.trim();
        if (input.IncludeCandidate && input.CandidateConceptText) {
            const candidateSnippet = input.CandidateConceptText.trim();
            if (candidateSnippet) {
                canonContext = canonContext
                    ? `${canonContext}\n\n### Candidate Canon Concept\n${candidateSnippet}`
                    : `### Candidate Canon Concept\n${candidateSnippet}`;
            }
        }

        const promptName = this.options.PromptName ?? CANON_REPLAY_RESPONDER_PROMPT_NAME;
        const { Prompt, CandidateModelIDs } = await resolvePromptAndCandidateModels(promptName, input.ContextUser, {
            ModelID: this.options.ModelID,
        });
        const promptData = {
            question: EscapeUntrustedReviewPromptText(input.Trial.Question),
            canonContext: EscapeUntrustedReviewPromptText(canonContext),
            referenceContext: EscapeUntrustedReviewPromptText(input.Trial.ReferenceContext ?? ''),
        };

        let lastError = 'empty response';
        for (const modelId of CandidateModelIDs) {
            const promptParams = new AIPromptParams();
            promptParams.prompt = Prompt;
            promptParams.contextUser = input.ContextUser;
            promptParams.override = { modelId };
            promptParams.data = promptData;

            const runner = this.options.RunnerFactory ? this.options.RunnerFactory() : new AIPromptRunner();
            const res = await runner.ExecutePrompt(promptParams);
            if (!res.success || !res.rawResult?.trim()) {
                lastError = res.errorMessage ?? 'empty response';
                continue;
            }
            const executed = resolveActualExecutedModelAndVendor(res, 'ManagedPromptCanonReplayResponder');
            return {
                Answer: res.rawResult.trim(),
                ModelID: executed.ModelID,
                Vendor: executed.VendorName,
                PromptRunID: res.promptRun?.ID ?? null,
            };
        }
        throw new Error(`ManagedPromptCanonReplayResponder: prompt execution failed (${lastError}).`);
    }
}

/** Options for {@link ManagedPromptCanonReplayJudge} (D34 / Findings 606, 1181). */
export interface ManagedPromptCanonReplayJudgeOptions {
    /** Vendors that MUST NOT be selected as the judge (merged with `input.ExcludedVendors`). */
    readonly ExcludedVendors?: readonly string[];
    readonly PromptName?: string;
    readonly ModelID?: string;
    readonly RunnerFactory?: () => AIPromptRunner;
}

interface ParsedReplayJudgePayload {
    readonly winner?: string;
    readonly Winner?: string;
    readonly rationale?: string;
    readonly Rationale?: string;
}

/**
 * Production cross-vendor {@link ICanonReplayJudge}: requires at least one excluded vendor
 * (responder/proposer), filters candidate models BEFORE executing `'Canon Replay Pairwise Judge'`,
 * and derives `JudgeVendor` from the ACTUAL executed `promptRun` model (Finding 1181).
 */
export class ManagedPromptCanonReplayJudge implements ICanonReplayJudge {
    private readonly options: ManagedPromptCanonReplayJudgeOptions;

    public constructor(options: ManagedPromptCanonReplayJudgeOptions = {}) {
        this.options = options;
    }

    public async JudgePair(input: CanonReplayJudgeInput): Promise<CanonReplayJudgeOutput> {
        const mergedExcluded = Array.from(
            new Set([
                ...(this.options.ExcludedVendors ?? []),
                ...(input.ExcludedVendors ?? []),
            ].map((v) => v.trim()).filter((v) => v.length > 0)),
        );
        if (mergedExcluded.length === 0) {
            throw new Error(
                'ManagedPromptCanonReplayJudge: at least one excluded vendor (responder/proposer) is required before selecting a judge model (Finding 1181).',
            );
        }

        const promptName = this.options.PromptName ?? CANON_REPLAY_JUDGE_PROMPT_NAME;
        const { Prompt, CandidateModelIDs } = await resolvePromptAndCandidateModels(promptName, input.ContextUser, {
            ModelID: this.options.ModelID,
            ExcludedVendors: mergedExcluded,
        });
        const promptData = {
            question: EscapeUntrustedReviewPromptText(input.Trial.Question),
            referenceContext: EscapeUntrustedReviewPromptText(input.Trial.ReferenceContext ?? ''),
            answerA: EscapeUntrustedReviewPromptText(input.AnswerA),
            answerB: EscapeUntrustedReviewPromptText(input.AnswerB),
            presentationOrder: input.Order,
        };

        let res: AIPromptRunResult<ParsedReplayJudgePayload> | null = null;
        let lastError = 'unknown error';
        for (const modelId of CandidateModelIDs) {
            const promptParams = new AIPromptParams();
            promptParams.prompt = Prompt;
            promptParams.contextUser = input.ContextUser;
            promptParams.override = { modelId };
            promptParams.data = promptData;

            const runner = this.options.RunnerFactory ? this.options.RunnerFactory() : new AIPromptRunner();
            const attempt = await runner.ExecutePrompt<ParsedReplayJudgePayload>(promptParams);
            if (attempt.success) {
                res = attempt;
                break;
            }
            lastError = attempt.errorMessage ?? 'unknown error';
        }
        if (!res) {
            throw new Error(`ManagedPromptCanonReplayJudge: judge execution failed (${lastError}).`);
        }
        const executed = resolveActualExecutedModelAndVendor(res, 'ManagedPromptCanonReplayJudge');
        const excludedNorm = new Set(mergedExcluded.map(normalizeVendor));
        if (excludedNorm.has(normalizeVendor(executed.VendorName))) {
            throw new Error(
                `ManagedPromptCanonReplayJudge: actual executed judge vendor '${executed.VendorName}' (ModelID '${executed.ModelID}') violates cross-vendor exclusion [${mergedExcluded.join(', ')}] (Finding 1181).`,
            );
        }

        const parsed: ParsedReplayJudgePayload | null =
            res.result && typeof res.result === 'object'
                ? res.result
                : CleanAndParseJSON<ParsedReplayJudgePayload>(res.rawResult ?? '');
        const rawWinner = (parsed?.winner ?? parsed?.Winner ?? '').trim();
        let winner: CanonReplayJudgeChoice;
        if (rawWinner === 'A' || rawWinner === 'B' || rawWinner === 'Tie') {
            winner = rawWinner;
        } else {
            throw new Error(
                `ManagedPromptCanonReplayJudge: invalid winner '${rawWinner}' in judge response (expected 'A', 'B', or 'Tie').`,
            );
        }
        return {
            Winner: winner,
            Rationale: (parsed?.rationale ?? parsed?.Rationale ?? '').trim(),
            JudgeModelID: executed.ModelID,
            JudgeVendor: executed.VendorName,
            PromptRunID: res.promptRun?.ID ?? null,
        };
    }
}

/** Input for production orchestration {@link RunCanonProposalReplayVerification} (Finding 606). */
export interface RunCanonProposalReplayVerificationParams {
    readonly ProposalID: string;
    readonly GraphID: string;
    readonly MaxTrials?: number;
    readonly AgentRunIDs?: readonly string[];
    readonly IncludeOtherUsersRuns?: boolean;
    readonly Responder?: ICanonReplayResponder;
    readonly Judge?: ICanonReplayJudge;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
}

/** Result returned by {@link RunCanonProposalReplayVerification}. */
export interface RunCanonProposalReplayVerificationResult {
    readonly Skipped: boolean;
    readonly SkipReason: string | null;
    readonly LoaderSummary: LoadPastDecisionReplayTrialsResult;
    readonly VerificationResult: VerifyProposalByReplayResult | null;
}

/**
 * End-to-end production entry point wired by `Review Canon Proposals` (`RunCounterfactualReplay=true`)
 * to load persisted past decisions for a graph and verify a candidate proposal via
 * {@link VerifyProposalByReplay} (D34 / Finding 606).
 */
export async function RunCanonProposalReplayVerification(
    params: RunCanonProposalReplayVerificationParams,
): Promise<RunCanonProposalReplayVerificationResult> {
    const proposal = await params.Provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
        PROPOSAL_LEDGER_ENTITY,
        params.ContextUser,
    );
    if (!(await proposal.InnerLoad(CompositeKey.FromID(params.ProposalID)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        throw new Error(`RunCanonProposalReplayVerification: proposal '${params.ProposalID}' not found.`);
    }
    const graph = await params.Provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', params.ContextUser);
    const graphLoaded = await graph.InnerLoad(CompositeKey.FromID(params.GraphID)); // first-pk-ok: MJ: Graphs single PK ID
    const graphName = graphLoaded ? graph.Name : undefined;

    const loaderSummary = await LoadPastDecisionReplayTrials({
        GraphID: params.GraphID,
        AgentRunIDs: params.AgentRunIDs,
        MaxTrials: params.MaxTrials,
        IncludeOtherUsersRuns: params.IncludeOtherUsersRuns,
        ContextUser: params.ContextUser,
        Provider: params.Provider,
    });
    if (loaderSummary.Trials.length === 0) {
        return {
            Skipped: true,
            SkipReason: 'No eligible past agent-run user questions found for counterfactual replay.',
            LoaderSummary: loaderSummary,
            VerificationResult: null,
        };
    }

    if (!AIEngine.Instance.Loaded) {
        await AIEngine.Instance.Config(false, params.ContextUser);
    }
    const proposingModelVendor = proposal.ProposingModelID
        ? resolveVendorFromAIEngine(proposal.ProposingModelID) || null
        : null;

    const candidateText = [proposal.Title, proposal.Claim].filter((s) => Boolean(s && s.trim())).join(': ').trim();
    const responder =
        params.Responder ??
        new ManagedPromptCanonReplayResponder({
            GraphName: graphName,
            Provider: params.Provider,
        });
    const judge =
        params.Judge ??
        new ManagedPromptCanonReplayJudge({
            ExcludedVendors: proposingModelVendor ? [proposingModelVendor] : [],
        });

    const verificationResult = await VerifyProposalByReplay({
        Proposal: proposal,
        CandidateConceptText: candidateText,
        Trials: loaderSummary.Trials,
        Responder: responder,
        Judge: judge,
        ProposingModelVendor: proposingModelVendor,
        MaxTrials: loaderSummary.MaxTrialsApplied,
        ContextUser: params.ContextUser,
    });
    return {
        Skipped: false,
        SkipReason: null,
        LoaderSummary: loaderSummary,
        VerificationResult: verificationResult,
    };
}
