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
 * Extracts exact USD cost from a persisted `MJAIPromptRunEntity` following the Canon A2 rule:
 * returns `null` when neither `Cost` nor `DescendantCost` is recorded (never treating unknown
 * cost as `$0`).
 */
export function ExtractLearningPromptRunCostUSD(
    promptRun: Pick<MJAIPromptRunEntity, 'TotalCost' | 'Cost' | 'DescendantCost'> | undefined,
): number | null {
    if (!promptRun || (promptRun.Cost == null && promptRun.DescendantCost == null)) {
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
        throw new Error(
            `${contextLabel}: judge/falsifier ModelID is required and cannot be empty (D33 strict model separation).`,
        );
    }
    const proposer = proposingModelId?.trim() ?? '';
    if (requireKnownProposer && proposer.length === 0) {
        throw new Error(
            `${contextLabel}: proposing ModelID is unknown/empty after Stage 1 — refusing to execute judge/falsifier without verifiable D33 model separation.`,
        );
    }
    if (proposer.length > 0 && UUIDsEqual(proposer, judge)) {
        throw new Error(
            `${contextLabel}: judge/falsifier ModelID ('${judge}') must not equal proposing ModelID ('${proposer}') — independent model required with no fallback (D33).`,
        );
    }
}

/** Resolves an active managed prompt by name from `AIEngine`. */
export async function ResolveLearningManagedPrompt(
    promptName: string,
    contextUser: UserInfo,
    provider: IMetadataProvider | undefined,
    contextLabel: string,
): Promise<MJAIPromptEntityExtended> {
    if (!AIEngine.Instance.Loaded) {
        await AIEngine.Instance.Config(false, contextUser, provider);
    }
    const target = promptName.trim().toLowerCase();
    const prompt = (AIEngine.Instance.Prompts ?? []).find(
        (p) => (p.Name ?? '').trim().toLowerCase() === target && p.Status === 'Active',
    );
    if (!prompt) {
        throw new Error(
            `${contextLabel}: active managed prompt '${promptName}' was not found in AIEngine.`,
        );
    }
    return prompt;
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
        throw new Error(
            `${contextLabel}: proposing ModelID is unknown/empty after Stage 1 — refusing to select a judge/falsifier without verifiable D33 model separation.`,
        );
    }
    if (explicitJudgeModelId?.trim()) {
        AssertDistinctLearningJudgeModel(proposer, explicitJudgeModelId, contextLabel, requireKnownProposer);
        return explicitJudgeModelId.trim();
    }

    const orderedIds = collectOrderedPromptModelIDs(prompt, runner, configurationId);
    const eligible = proposer.length > 0
        ? orderedIds.filter((id) => !UUIDsEqual(id, proposer))
        : orderedIds;

    if (eligible.length === 0) {
        throw new Error(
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

    const hasCatalog = Array.isArray(AIEngine.Instance.ModelTypes) && AIEngine.Instance.ModelTypes.length > 0;
    if (hasCatalog && typeof runner.PreviewModelSelection === 'function') {
        try {
            const preview = runner.PreviewModelSelection(prompt, configurationId ?? undefined);
            if (Array.isArray(preview) && preview.length > 0) {
                const withCreds = preview.filter((c) => c.HasCredentials === true);
                const source = withCreds.length > 0 ? withCreds : preview;
                for (const item of source) {
                    addId(item.ModelID);
                }
                if (out.length > 0) {
                    return out;
                }
            }
        } catch {
            // Fall back to AIEngine.PromptModels catalog below when PreviewModelSelection cannot resolve.
        }
    }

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
    readonly ContextLabel: string;
}): Promise<LearningManagedPromptExecutionResult<T>> {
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
    promptParams.attemptJSONRepair = true;
    promptParams.skipValidation = false;
    promptParams.templateAutoescape = false;
    promptParams.data = input.Data;

    const runner = input.RunnerFactory ? input.RunnerFactory() : new AIPromptRunner();
    const runResult: AIPromptRunResult<T> = await runner.ExecutePrompt<T>(promptParams);
    if (typeof runner.FlushPendingSaves === 'function') {
        await runner.FlushPendingSaves();
    }

    const promptRun = runResult.promptRun;
    const promptRunId = promptRun?.ID?.trim() || null;
    const actualModelId =
        promptRun?.ModelID?.trim() ||
        runResult.modelInfo?.modelId?.trim() ||
        runResult.modelSelectionInfo?.modelSelected?.ID?.trim() ||
        null;
    const costUSD = ExtractLearningPromptRunCostUSD(promptRun);

    if (!runResult.success) {
        throw new Error(
            `${input.ContextLabel}: managed prompt '${input.Prompt.Name}' failed (promptRunId=${promptRunId ?? 'none'}): ${runResult.errorMessage ?? 'unknown error'}`,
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
        throw new Error(
            `${input.ContextLabel}: managed prompt '${input.Prompt.Name}' returned empty or non-JSON output (promptRunId=${promptRunId ?? 'none'}).`,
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
