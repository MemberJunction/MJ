/**
 * @fileoverview Model selection, D33 strict model separation, and untrusted prompt-text
 * escaping helpers for {@link ReviewCanonProposalWithAI}.
 *
 * @module @memberjunction/ai-agents
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { GetProviderScopedAIEngine, IsEngineBoundToProvider } from '../learning/CanonLearningPromptUtils';
import {
    IsProviderPromptOverrideCompatible,
    MatchPreviewSelectionToProviderCatalog,
    type ProviderScopedModelSelection,
} from '../learning/CanonProviderModelBinding';

/** Managed prompt name executed by {@link ManagedPromptCanonAIReviewerModel}. */
export const CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME = 'Canon Proposal AI Review';
/** Dedicated cross-vendor AI Configuration name for independent Canon AI reviews (Finding 594). */
export const CANON_PROPOSAL_REVIEWER_CONFIG_NAME = 'Canon Proposal Reviewer';

/**
 * Thrown when the AI model catalog is populated and `PreviewModelSelection` reports ZERO
 * credentialed independent reviewer models distinct from `ProposingModelID` (`R2-H5`).
 * Batch callers skip the proposal at `$0` without consuming a retry attempt or marking it `'Failed'`.
 */
export class NoCredentialedReviewerModelError extends Error {
    public constructor(message: string) {
        super(message);
        this.name = 'NoCredentialedReviewerModelError';
    }
}

/**
 * Escapes untrusted prompt text so inserted proposal content cannot prematurely close
 * `<<<BEGIN_UNTRUSTED_*>>>` / `<<<END_UNTRUSTED_*>>>` data fences (Finding 748).
 */
export function EscapeUntrustedReviewPromptText(text: string | null | undefined): string {
    if (!text) {
        return '';
    }
    return text.replace(/<<</g, '< < <').replace(/>>>/g, '> > >');
}

/**
 * Enforces strict D33 / A7 model separation between the proposing model and AI reviewer model
 * (Findings 594 & 730):
 * - Always requires a non-empty `reviewerModelId`.
 * - When `proposingModelId` is present (any model-authored proposal), throws whenever the two IDs
 *   match — NEVER falls back to the proposing model.
 * - When `proposingModelId` is null/empty (human-authored, deterministic domain discovery, source
 *   retraction, or provisional expiry proposals), any configured reviewer model is permitted.
 */
export function AssertDistinctReviewerModel(
    proposingModelId: string | null | undefined,
    reviewerModelId: string | null | undefined,
): void {
    const reviewer = reviewerModelId?.trim() ?? '';
    if (reviewer.length === 0) {
        throw new Error(
            'CanonProposalAIReviewer: AIReviewerModelID is required and cannot be empty (strict model separation, D33/A7).',
        );
    }
    const proposer = proposingModelId?.trim() ?? '';
    if (proposer.length > 0 && UUIDsEqual(proposer, reviewer)) {
        throw new Error(
            `CanonProposalAIReviewer: AIReviewerModelID ('${reviewer}') must not equal ProposingModelID ('${proposer}') — independent reviewer model required with no fallback (D33/A7).`,
        );
    }
}

/**
 * Returns the priority-ordered active model IDs bound to `'Canon Proposal AI Review'` under the
 * `'Canon Proposal Reviewer'` AI configuration (Finding 734).
 */
export async function GetConfiguredCanonReviewerModelIDs(
    contextUser: UserInfo,
    options?: { readonly PromptName?: string; readonly ConfigurationName?: string; readonly Provider?: IMetadataProvider },
): Promise<string[]> {
    const aiEngine = GetProviderScopedAIEngine(options?.Provider, contextUser);
    if (!aiEngine.Loaded) {
        await aiEngine.Config(false, contextUser, options?.Provider);
    }
    const promptName = (options?.PromptName?.trim() || CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME).toLowerCase();
    const configName = (options?.ConfigurationName?.trim() || CANON_PROPOSAL_REVIEWER_CONFIG_NAME).toLowerCase();
    const prompt = (aiEngine.Prompts ?? []).find(
        (p) => (p.Name ?? '').trim().toLowerCase() === promptName,
    );
    if (!prompt) {
        throw new NoCredentialedReviewerModelError(
            `GetConfiguredCanonReviewerModelIDs: prompt '${options?.PromptName ?? CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME}' not found in AIEngine.`,
        );
    }
    const config = (aiEngine.Configurations ?? []).find(
        (c) => (c.Name ?? '').trim().toLowerCase() === configName,
    );
    // Finding 768 + Astra R3-H6: fail CLOSED as pre-execution unavailability when the dedicated
    // reviewer configuration is missing (never fall back to unfiltered models, never burn review attempts).
    if (!config) {
        throw new NoCredentialedReviewerModelError(
            `GetConfiguredCanonReviewerModelIDs: AI Configuration '${options?.ConfigurationName ?? CANON_PROPOSAL_REVIEWER_CONFIG_NAME}' not found in AIEngine (Finding 768).`,
        );
    }
    return (aiEngine.PromptModels ?? [])
        .filter((pm) => {
            if (!UUIDsEqual(pm.PromptID, prompt.ID) || pm.Status !== 'Active' || !pm.ModelID) {
                return false;
            }
            if (pm.ConfigurationID && !UUIDsEqual(pm.ConfigurationID, config.ID)) {
                return false;
            }
            return true;
        })
        .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0))
        .map((pm) => pm.ModelID);
}

/**
 * Resolves the highest-priority active model bound to the `'Canon Proposal AI Review'` prompt
 * under the `'Canon Proposal Reviewer'` AI configuration that is strictly distinct from
 * `proposingModelId` when `proposingModelId` is set (Findings 594 & 730). When `proposingModelId`
 * is null/empty (non-LLM proposal), selects the top-priority configured reviewer model.
 * Throws if none is available — NEVER falls back to `proposingModelId`.
 */
export async function ResolveIndependentReviewerModelID(
    proposingModelId: string | null | undefined,
    contextUser: UserInfo,
    options?: {
        readonly PromptName?: string;
        readonly ConfigurationName?: string;
        readonly PreviewRunner?: AIPromptRunner;
        readonly Provider?: IMetadataProvider;
        readonly ExplicitReviewerModelID?: string | null;
    },
): Promise<string> {
    const selection = await ResolveIndependentReviewerModelSelection(proposingModelId, contextUser, options);
    return selection.ModelID;
}

/**
 * Resolves the highest-priority independent reviewer `(ModelID, VendorID)` pair bound to
 * `'Canon Proposal AI Review'` under `'Canon Proposal Reviewer'`, intersecting credential preview
 * results by BOTH `ModelID` and provider-scoped `VendorID`/`VendorName` (Astra R9-H4).
 */
export async function ResolveIndependentReviewerModelSelection(
    proposingModelId: string | null | undefined,
    contextUser: UserInfo,
    options?: {
        readonly PromptName?: string;
        readonly ConfigurationName?: string;
        readonly PreviewRunner?: AIPromptRunner;
        readonly Provider?: IMetadataProvider;
        readonly ExplicitReviewerModelID?: string | null;
    },
): Promise<ProviderScopedModelSelection> {
    const isSecondary = Boolean(options?.Provider && !IsEngineBoundToProvider(AIEngine.Instance, options.Provider));
    const aiEngine = GetProviderScopedAIEngine(options?.Provider, contextUser);
    const proposer = proposingModelId?.trim() ?? '';
    const promptName = options?.PromptName ?? CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME;
    const configName = options?.ConfigurationName ?? CANON_PROPOSAL_REVIEWER_CONFIG_NAME;
    const explicitModelId = options?.ExplicitReviewerModelID?.trim() || null;
    if (explicitModelId) {
        AssertDistinctReviewerModel(proposer, explicitModelId);
    }
    const configuredModelIds = explicitModelId
        ? [explicitModelId]
        : await GetConfiguredCanonReviewerModelIDs(contextUser, options);
    const eligible =
        proposer.length > 0 ? configuredModelIds.filter((id) => !UUIDsEqual(id, proposer)) : configuredModelIds;

    if (eligible.length === 0) {
        throw new NoCredentialedReviewerModelError(
            `ResolveIndependentReviewerModelID: no active independent reviewer model configured on '${promptName}' (config '${configName}')${proposer ? ` distinct from ProposingModelID '${proposer}'` : ''}.`,
        );
    }

    // R2-H5 / Astra R3-H6 / Opus R4-L15 / Astra R9-H4: Check credential AND vendor readiness
    // whenever PreviewRunner is provided OR the AI model catalog is populated.
    const hasEngineCatalog =
        (Array.isArray(aiEngine.ModelTypes) && aiEngine.ModelTypes.length > 0) ||
        (Array.isArray(aiEngine.Models) && aiEngine.Models.length > 0);
    const shouldCheckCredentials = Boolean(options?.PreviewRunner) || hasEngineCatalog;
    if (shouldCheckCredentials) {
        if (!aiEngine.Loaded) {
            await aiEngine.Config(false, contextUser, options?.Provider);
        }
        const prompt = (aiEngine.Prompts ?? []).find(
            (p) => (p.Name ?? '').trim().toLowerCase() === promptName.trim().toLowerCase(),
        );
        const reviewerConfig = (aiEngine.Configurations ?? []).find(
            (c) => (c.Name ?? '').trim().toLowerCase() === configName.trim().toLowerCase(),
        );
        const runner = options?.PreviewRunner ?? new AIPromptRunner();
        if (!prompt || typeof runner.PreviewModelSelection !== 'function') {
            throw new NoCredentialedReviewerModelError(
                `ResolveIndependentReviewerModelID: credential readiness preview unavailable on '${promptName}' (config '${configName}').`,
            );
        }
        try {
            const preview = runner.PreviewModelSelection(prompt, reviewerConfig?.ID);
            if (!Array.isArray(preview)) {
                throw new NoCredentialedReviewerModelError(
                    `ResolveIndependentReviewerModelID: credential preview returned invalid selection for '${promptName}' (config '${configName}').`,
                );
            }
            const credentialedEligible = MatchPreviewSelectionToProviderCatalog({
                Preview: preview,
                Prompt: prompt,
                ConfigurationID: reviewerConfig?.ID ?? null,
                AIEngineCatalog: aiEngine,
                AllowedModelIDs: eligible,
                RequireCredentials: true,
                IsSecondaryProvider: isSecondary,
            }).filter(
                (sel) =>
                    (proposer.length === 0 || !UUIDsEqual(sel.ModelID, proposer)) &&
                    IsProviderPromptOverrideCompatible({
                        Prompt: prompt,
                        ModelID: sel.ModelID,
                        VendorID: sel.VendorID,
                        ConfigurationID: reviewerConfig?.ID ?? null,
                        Provider: options?.Provider,
                        AIEngineCatalog: aiEngine,
                        IsSecondaryProvider: isSecondary,
                    }),
            );
            if (credentialedEligible.length > 0) {
                return credentialedEligible[0];
            }
            throw new NoCredentialedReviewerModelError(
                `ResolveIndependentReviewerModelID: no credentialed independent reviewer model available on '${promptName}' (config '${configName}')${proposer ? ` distinct from ProposingModelID '${proposer}'` : ''}.`,
            );
        } catch (previewErr: unknown) {
            if (previewErr instanceof NoCredentialedReviewerModelError) {
                throw previewErr;
            }
            const detail = previewErr instanceof Error ? previewErr.message : String(previewErr);
            throw new NoCredentialedReviewerModelError(
                `ResolveIndependentReviewerModelID: credential readiness preview failed on '${promptName}' (config '${configName}'): ${detail}`,
            );
        }
    }

    const fallbackPrompt = (aiEngine.Prompts ?? []).find(
        (p) => (p.Name ?? '').trim().toLowerCase() === promptName.trim().toLowerCase(),
    );
    const fallbackConfig = (aiEngine.Configurations ?? []).find(
        (c) => (c.Name ?? '').trim().toLowerCase() === configName.trim().toLowerCase(),
    );
    const matchingRowByModelId = new UUIDMap<(typeof aiEngine.PromptModels)[number]>();
    if (fallbackPrompt) {
        for (const pm of aiEngine.PromptModels ?? []) {
            if (
                UUIDsEqual(pm.PromptID, fallbackPrompt.ID) &&
                pm.Status === 'Active' &&
                (!fallbackConfig || !pm.ConfigurationID || UUIDsEqual(pm.ConfigurationID, fallbackConfig.ID)) &&
                !matchingRowByModelId.Has(pm.ModelID)
            ) {
                matchingRowByModelId.Set(pm.ModelID, pm);
            }
        }
    }
    for (const candidateModelId of eligible) {
        const matchingRow = matchingRowByModelId.Get(candidateModelId);
        const candidateSel: ProviderScopedModelSelection = {
            ModelID: candidateModelId,
            VendorID: matchingRow?.VendorID?.trim() || null,
        };
        if (
            !fallbackPrompt ||
            IsProviderPromptOverrideCompatible({
                Prompt: fallbackPrompt,
                ModelID: candidateSel.ModelID,
                VendorID: candidateSel.VendorID,
                ConfigurationID: fallbackConfig?.ID ?? null,
                Provider: options?.Provider,
                AIEngineCatalog: aiEngine,
                IsSecondaryProvider: isSecondary,
            })
        ) {
            return candidateSel;
        }
    }
    throw new NoCredentialedReviewerModelError(
        `ResolveIndependentReviewerModelID: no provider-compatible independent reviewer model available on '${promptName}' (config '${configName}').`,
    );
}
