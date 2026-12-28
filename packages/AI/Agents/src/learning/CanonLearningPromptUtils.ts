/**
 * @fileoverview Shared managed-prompt execution, A2 prompt-run cost/model aggregation, and
 * D33 proposer/judge model-separation helpers for Canon Wave 6 offline learning services
 * (`CanonDreamingCycleService` and `CanonHarnessRefinerService`).
 *
 * @module @memberjunction/ai-agents
 */

import { type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { type MJAIPromptRunEntity } from '@memberjunction/core-entities';
import { AIPromptParams, type AIPromptRunResult, type MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { CleanAndParseJSON, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { EscapeUntrustedReviewPromptText } from '../canon/CanonProposalAIReviewer';
import { AssertCanonOperationNotAborted, CanonGovernanceError } from '../canon/CanonGovernanceError';

/** Minimal subset of `MJAIPromptRunEntity` inspected for A2 cost and D33 model attribution. */
export type LearningPromptRunSnapshot = Pick<
    MJAIPromptRunEntity,
    'ID' | 'ModelID' | 'VendorID' | 'TotalCost' | 'Cost' | 'DescendantCost'
>;

/** Structured outcome of executing one Canon learning managed prompt through `AIPromptRunner`. */
export interface LearningManagedPromptExecutionResult<T> {
    readonly Parsed: T;
    readonly PromptRun: LearningPromptRunSnapshot | undefined;
    readonly PromptRunID: string | null;
    readonly ModelID: string | null;
    /** Exact USD spend from `MJ: AI Prompt Runs`, or `null` when unknown (A2 fail-closed). */
    readonly CostUSD: number | null;
}

/** Factory creating an `AIPromptRunner` instance (injectable in unit tests; defaults to `new AIPromptRunner()`). */
export type LearningPromptRunnerFactory = () => AIPromptRunner;

/**
 * Typed error thrown by managed Canon prompt executions when the prompt fails or returns
 * malformed output AFTER executing, preserving the exact flushed `PromptRun` and `CostUSD`
 * (including `null` for A2 unknown-cost fail-closed accounting).
 */
export class LearningPromptExecutionError extends Error {
    public readonly PromptRun: LearningPromptRunSnapshot | undefined;
    public readonly PromptRunID: string | null;
    public readonly CostUSD: number | null;
    public readonly ModelID: string | null;

    public constructor(
        message: string,
        meta: {
            readonly PromptRun?: LearningPromptRunSnapshot;
            readonly PromptRunID?: string | null;
            readonly CostUSD?: number | null;
            readonly ModelID?: string | null;
        },
    ) {
        super(message);
        this.name = 'LearningPromptExecutionError';
        this.PromptRun = meta.PromptRun;
        this.PromptRunID = meta.PromptRunID ?? null;
        this.CostUSD = meta.CostUSD ?? null;
        this.ModelID = meta.ModelID ?? null;
    }
}

/**
 * Extracts exact USD cost from a persisted `MJAIPromptRunEntity` following the Canon A2 rule:
 * returns `null` when neither `Cost` nor `DescendantCost` is recorded (never treating unknown
 * cost as `$0`).
 */
export function ExtractLearningPromptRunCostUSD(
    promptRun: Pick<MJAIPromptRunEntity, 'TotalCost' | 'Cost' | 'DescendantCost'> | undefined,
): number | null {
    if (!promptRun) {
        return null;
    }
    if (promptRun.Cost == null && promptRun.DescendantCost == null) {
        // When both underlying DB columns are NULL, SQL Server's computed TotalCost evaluates to 0
        // (unknown, NOT free — Canon A2 fail-closed). Only accept a strictly positive TotalCost.
        if (typeof promptRun.TotalCost === 'number' && Number.isFinite(promptRun.TotalCost) && promptRun.TotalCost > 0) {
            return promptRun.TotalCost;
        }
        return null;
    }
    for (const candidate of [promptRun.TotalCost, promptRun.Cost, promptRun.DescendantCost]) {
        if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0) {
            return candidate;
        }
    }
    return null;
}

/**
 * Enforces D33 strict model separation between a proposing/synthesizing model and an independent
 * falsifier or blind judge model. Refuses whenever `judgeModelId` is empty, matches
 * `proposingModelId`, or (when `requireKnownProposer` is true) `proposingModelId` is empty/unknown.
 */
export function AssertDistinctLearningJudgeModel(
    proposingModelId: string | null | undefined,
    judgeModelId: string | null | undefined,
    contextLabel: string,
    requireKnownProposer = false,
): void {
    const judge = judgeModelId?.trim() ?? '';
    if (judge.length === 0) {
        throw new CanonGovernanceError(
            'MODEL_SEPARATION_VIOLATION',
            `${contextLabel}: judge/falsifier ModelID is required and cannot be empty (D33 strict model separation).`,
        );
    }
    const proposer = proposingModelId?.trim() ?? '';
    if (requireKnownProposer && proposer.length === 0) {
        throw new CanonGovernanceError(
            'MODEL_SEPARATION_VIOLATION',
            `${contextLabel}: proposing ModelID is unknown/empty after Stage 1 — refusing to execute judge/falsifier without verifiable D33 model separation.`,
        );
    }
    if (proposer.length > 0 && UUIDsEqual(proposer, judge)) {
        throw new CanonGovernanceError(
            'MODEL_SEPARATION_VIOLATION',
            `${contextLabel}: judge/falsifier ModelID ('${judge}') must not equal proposing ModelID ('${proposer}') — independent model required with no fallback (D33).`,
        );
    }
}

/** Looks up an active managed prompt by name from `AIEngine`, returning `null` if not configured. */
export async function FindLearningManagedPrompt(
    promptName: string,
    contextUser: UserInfo,
    provider: IMetadataProvider | undefined,
): Promise<MJAIPromptEntityExtended | null> {
    if (!AIEngine.Instance.Loaded) {
        await AIEngine.Instance.Config(false, contextUser, provider);
    }
    const target = promptName.trim().toLowerCase();
    return (
        (AIEngine.Instance.Prompts ?? []).find(
            (p) => (p.Name ?? '').trim().toLowerCase() === target && p.Status === 'Active',
        ) ?? null
    );
}

/** Resolves an active managed prompt by name from `AIEngine`. */
export async function ResolveLearningManagedPrompt(
    promptName: string,
    contextUser: UserInfo,
    provider: IMetadataProvider | undefined,
    contextLabel: string,
): Promise<MJAIPromptEntityExtended> {
    const prompt = await FindLearningManagedPrompt(promptName, contextUser, provider);
    if (!prompt) {
        throw new Error(
            `${contextLabel}: active managed prompt '${promptName}' was not found in AIEngine.`,
        );
    }
    return prompt;
}

/**
 * Checks whether the host has enough distinct usable LLM models configured to execute a D33
 * proposer/falsifier pair without falling back to the same model (smart `$0` no-op guard).
 * When the model catalog and `PreviewModelSelection` are available, only credentialed models
 * (`HasCredentials === true`) count as usable — an empty or failed preview treats readiness as
 * unavailable (`false`) rather than falling back to uncredentialed prompt bindings — and verifies
 * that the primary selected proposer has at least one distinct credentialed falsifier so fresh/dev/CI
 * installs with fewer than 2 distinct credentialed models skip cleanly at `$0` instead of failing.
 */
export function HasSufficientDistinctLearningModels(params: {
    readonly SynthesizerPrompt: MJAIPromptEntityExtended;
    readonly FalsifierPrompt: MJAIPromptEntityExtended | null;
    readonly RequireDistinctPair: boolean;
    readonly ExplicitProposerModelID?: string | null;
    readonly ExplicitFalsifierModelID?: string | null;
    readonly ConfigurationID?: string | null;
    readonly Runner: AIPromptRunner;
}): boolean {
    const hasCatalogPreview =
        Array.isArray(AIEngine.Instance.ModelTypes) &&
        AIEngine.Instance.ModelTypes.length > 0 &&
        typeof params.Runner.PreviewModelSelection === 'function';

    const credentialedProposers = collectOrderedPromptModelIDs(
        params.SynthesizerPrompt,
        params.Runner,
        params.ConfigurationID,
        true,
    );
    const explicitProposer = params.ExplicitProposerModelID?.trim() || null;
    const proposerPool = explicitProposer
        ? hasCatalogPreview && !credentialedProposers.some((id) => UUIDsEqual(id, explicitProposer))
            ? []
            : [explicitProposer]
        : credentialedProposers;

    if (proposerPool.length === 0) {
        return false;
    }
    if (!params.RequireDistinctPair) {
        return true;
    }
    if (!params.FalsifierPrompt) {
        return false;
    }

    const credentialedFalsifiers = collectOrderedPromptModelIDs(
        params.FalsifierPrompt,
        params.Runner,
        params.ConfigurationID,
        true,
    );
    const explicitFalsifier = params.ExplicitFalsifierModelID?.trim() || null;
    const falsifierPool = explicitFalsifier
        ? hasCatalogPreview && !credentialedFalsifiers.some((id) => UUIDsEqual(id, explicitFalsifier))
            ? []
            : [explicitFalsifier]
        : credentialedFalsifiers;

    if (falsifierPool.length === 0) {
        return false;
    }
    // Verify the PRIMARY selected proposer (which ExecutePrompt will pick first) has a distinct falsifier!
    const primaryProposer = proposerPool[0];
    return falsifierPool.some((f) => !UUIDsEqual(primaryProposer, f));
}

/**
 * Selects an active model ID for a judge/falsifier prompt that is strictly distinct from
 * `proposingModelId` (D33). When `explicitJudgeModelId` is supplied, validates it via
 * {@link AssertDistinctLearningJudgeModel}. Throws if no distinct model exists.
 */
export function SelectDistinctLearningJudgeModelID(
    prompt: MJAIPromptEntityExtended,
    proposingModelId: string | null | undefined,
    explicitJudgeModelId: string | null | undefined,
    runner: AIPromptRunner,
    contextLabel: string,
    configurationId?: string | null,
    requireKnownProposer = true,
): string {
    const proposer = proposingModelId?.trim() ?? '';
    if (requireKnownProposer && proposer.length === 0) {
        throw new CanonGovernanceError(
            'MODEL_SEPARATION_VIOLATION',
            `${contextLabel}: proposing ModelID is unknown/empty after Stage 1 — refusing to select a judge/falsifier without verifiable D33 model separation.`,
        );
    }
    if (explicitJudgeModelId?.trim()) {
        const trimmedExplicit = explicitJudgeModelId.trim();
        AssertDistinctLearningJudgeModel(proposer, trimmedExplicit, contextLabel, requireKnownProposer);
        const hasCatalog =
            Array.isArray(AIEngine.Instance.ModelTypes) && AIEngine.Instance.ModelTypes.length > 0;
        if (hasCatalog) {
            const credentialedIds = collectOrderedPromptModelIDs(prompt, runner, configurationId, true);
            if (!credentialedIds.some((id) => UUIDsEqual(id, trimmedExplicit))) {
                throw new CanonGovernanceError(
                    'MODEL_SEPARATION_VIOLATION',
                    `${contextLabel}: explicit judge/falsifier model '${trimmedExplicit}' is not an active credentialed model on prompt '${prompt.Name}' (Astra R3-H6).`,
                );
            }
        }
        return trimmedExplicit;
    }

    // Astra H6: Enforce identical strict credential readiness on falsifier/judge selection
    // when the AI model catalog is populated so selection never degrades to uncredentialed models.
    const orderedIds = collectOrderedPromptModelIDs(prompt, runner, configurationId, true);
    const eligible = proposer.length > 0
        ? orderedIds.filter((id) => !UUIDsEqual(id, proposer))
        : orderedIds;

    if (eligible.length === 0) {
        throw new CanonGovernanceError(
            'MODEL_SEPARATION_VIOLATION',
            `${contextLabel}: no active judge/falsifier model on prompt '${prompt.Name}' is distinct from proposing ModelID '${proposer || 'unknown'}' (D33).`,
        );
    }
    AssertDistinctLearningJudgeModel(proposer, eligible[0], contextLabel, requireKnownProposer);
    return eligible[0];
}

function collectOrderedPromptModelIDs(
    prompt: MJAIPromptEntityExtended,
    runner: AIPromptRunner,
    configurationId?: string | null,
    requireCredentialsWhenPreviewAvailable = false,
): string[] {
    const out: string[] = [];
    const seen = new UUIDSet();
    const addId = (id: string | null | undefined): void => {
        const trimmed = id?.trim() ?? '';
        if (trimmed.length > 0 && !seen.Has(trimmed)) {
            seen.Add(trimmed);
            out.push(trimmed);
        }
    };

    const activePromptModels = (AIEngine.Instance.PromptModels ?? [])
        .filter((pm) => {
            if (!UUIDsEqual(pm.PromptID, prompt.ID) || pm.Status !== 'Active' || !pm.ModelID) {
                return false;
            }
            if (configurationId && pm.ConfigurationID && !UUIDsEqual(pm.ConfigurationID, configurationId)) {
                return false;
            }
            return true;
        })
        .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));
    const configuredIdSet = new UUIDSet(activePromptModels.map((pm) => pm.ModelID));

    const hasCatalog = Array.isArray(AIEngine.Instance.ModelTypes) && AIEngine.Instance.ModelTypes.length > 0;
    if (hasCatalog) {
        if (typeof runner.PreviewModelSelection !== 'function') {
            if (requireCredentialsWhenPreviewAvailable) {
                return [];
            }
        } else {
            try {
                const preview = runner.PreviewModelSelection(prompt, configurationId ?? undefined);
                if (Array.isArray(preview) && preview.length > 0) {
                    const withCreds = preview.filter((c) => c.HasCredentials === true);
                    if (requireCredentialsWhenPreviewAvailable) {
                        for (const item of withCreds) {
                            if (configuredIdSet.Size === 0 || (item.ModelID && configuredIdSet.Has(item.ModelID))) {
                                addId(item.ModelID);
                            }
                        }
                        return out;
                    }
                    const source = withCreds.length > 0 ? withCreds : preview;
                    for (const item of source) {
                        if (configuredIdSet.Size === 0 || (item.ModelID && configuredIdSet.Has(item.ModelID))) {
                            addId(item.ModelID);
                        }
                    }
                    if (out.length > 0) {
                        return out;
                    }
                }
                if (requireCredentialsWhenPreviewAvailable) {
                    return [];
                }
            } catch {
                if (requireCredentialsWhenPreviewAvailable) {
                    return [];
                }
            }
        }
    }

    for (const pm of activePromptModels) {
        addId(pm.ModelID);
    }
    return out;
}

/**
 * Executes a managed learning prompt through `AIPromptRunner`, flushes pending prompt-run saves,
 * parses the structured JSON payload, and returns the exact `MJ: AI Prompt Runs` snapshot.
 */
export async function ExecuteLearningManagedPrompt<T>(input: {
    readonly Prompt: MJAIPromptEntityExtended;
    readonly Data: Record<string, unknown>;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly ModelID?: string | null;
    readonly ConfigurationID?: string | null;
    readonly RunnerFactory?: LearningPromptRunnerFactory;
    readonly AbortSignal?: AbortSignal;
    readonly ContextLabel: string;
}): Promise<LearningManagedPromptExecutionResult<T>> {
    AssertCanonOperationNotAborted(input.AbortSignal, input.ContextLabel);
    const promptParams = new AIPromptParams();
    promptParams.prompt = input.Prompt;
    promptParams.contextUser = input.ContextUser;
    if (input.Provider) {
        promptParams.provider = input.Provider;
    }
    if (input.ConfigurationID) {
        promptParams.configurationId = input.ConfigurationID;
    }
    if (input.ModelID?.trim()) {
        promptParams.override = { modelId: input.ModelID.trim() };
    }
    if (input.AbortSignal) {
        promptParams.cancellationToken = input.AbortSignal;
    }
    promptParams.attemptJSONRepair = true;
    promptParams.skipValidation = false;
    promptParams.templateAutoescape = false;
    promptParams.data = input.Data;

    const runner = input.RunnerFactory ? input.RunnerFactory() : new AIPromptRunner();
    let runResult: AIPromptRunResult<T>;
    try {
        runResult = await runner.ExecutePrompt<T>(promptParams);
    } catch (execErr: unknown) {
        if (execErr instanceof CanonGovernanceError || input.AbortSignal?.aborted) {
            throw execErr;
        }
        const detail = execErr instanceof Error ? execErr.message : String(execErr);
        // Astra R3-H3: A thrown ExecutePrompt call may have already incurred remote vendor billing;
        // wrap with CostUSD = null so callers trigger A2 unknown-cost fail-closed termination.
        throw new LearningPromptExecutionError(
            `${input.ContextLabel}: managed prompt '${input.Prompt.Name}' threw during execution: ${detail}`,
            { CostUSD: null, ModelID: input.ModelID ?? null },
        );
    }

    // Astra R3-H3: Capture prompt-run identity and cost IMMEDIATELY after ExecutePrompt returns
    // BEFORE FlushPendingSaves, cancellation checks, or JSON parsing so post-execution failures
    // NEVER lose spend accounting.
    const promptRun = runResult.promptRun;
    const promptRunId = promptRun?.ID?.trim() || null;
    const actualModelId =
        promptRun?.ModelID?.trim() ||
        runResult.modelInfo?.modelId?.trim() ||
        runResult.modelSelectionInfo?.modelSelected?.ID?.trim() ||
        null;
    const preFlushCostUSD = ExtractLearningPromptRunCostUSD(promptRun);

    if (typeof runner.FlushPendingSaves === 'function') {
        try {
            await runner.FlushPendingSaves();
        } catch (flushErr: unknown) {
            const detail = flushErr instanceof Error ? flushErr.message : String(flushErr);
            const postFlushCostUSD = ExtractLearningPromptRunCostUSD(promptRun) ?? preFlushCostUSD;
            throw new LearningPromptExecutionError(
                `${input.ContextLabel}: FlushPendingSaves failed after managed prompt '${input.Prompt.Name}' (promptRunId=${promptRunId ?? 'none'}): ${detail}`,
                {
                    PromptRun: promptRun,
                    PromptRunID: promptRunId,
                    CostUSD: postFlushCostUSD,
                    ModelID: actualModelId,
                },
            );
        }
    }
    const costUSD = ExtractLearningPromptRunCostUSD(promptRun) ?? preFlushCostUSD;
    if (input.AbortSignal?.aborted) {
        throw new LearningPromptExecutionError(
            `${input.ContextLabel}: cancelled after managed prompt '${input.Prompt.Name}' executed (promptRunId=${promptRunId ?? 'none'}).`,
            {
                PromptRun: promptRun,
                PromptRunID: promptRunId,
                CostUSD: costUSD,
                ModelID: actualModelId,
            },
        );
    }

    if (!runResult.success) {
        throw new LearningPromptExecutionError(
            `${input.ContextLabel}: managed prompt '${input.Prompt.Name}' failed (promptRunId=${promptRunId ?? 'none'}): ${runResult.errorMessage ?? 'unknown error'}`,
            {
                PromptRun: promptRun,
                PromptRunID: promptRunId,
                CostUSD: costUSD,
                ModelID: actualModelId,
            },
        );
    }

    const parsed: T | null =
        typeof runResult.result === 'string'
            ? CleanAndParseJSON<T>(runResult.result)
            : runResult.result != null
              ? runResult.result
              : typeof runResult.rawResult === 'string'
                ? CleanAndParseJSON<T>(runResult.rawResult)
                : null;

    if (!parsed || typeof parsed !== 'object') {
        throw new LearningPromptExecutionError(
            `${input.ContextLabel}: managed prompt '${input.Prompt.Name}' returned empty or non-JSON output (promptRunId=${promptRunId ?? 'none'}).`,
            {
                PromptRun: promptRun,
                PromptRunID: promptRunId,
                CostUSD: costUSD,
                ModelID: actualModelId,
            },
        );
    }

    return {
        Parsed: parsed,
        PromptRun: promptRun,
        PromptRunID: promptRunId,
        ModelID: actualModelId,
        CostUSD: costUSD,
    };
}

/** Escapes untrusted text before embedding it inside `<<<BEGIN_UNTRUSTED_*>>>` prompt blocks. */
export function EscapeLearningPromptUntrustedText(value: string | null | undefined): string {
    return EscapeUntrustedReviewPromptText(value);
}

/** Rounds accumulated USD totals to 6 decimal places to eliminate floating-point drift. */
export function RoundCostUSD(amount: number): number {
    return Math.round(amount * 1_000_000) / 1_000_000;
}
