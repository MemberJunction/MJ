/**
 * @fileoverview Model selection, D33 strict model separation, and untrusted prompt-text
 * escaping helpers for {@link ReviewCanonProposalWithAI}.
 *
 * @module @memberjunction/ai-agents
 */

import type { UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';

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
    options?: { readonly PromptName?: string; readonly ConfigurationName?: string },
): Promise<string[]> {
    if (!AIEngine.Instance.Loaded) {
        await AIEngine.Instance.Config(false, contextUser);
    }
    const promptName = (options?.PromptName?.trim() || CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME).toLowerCase();
    const configName = (options?.ConfigurationName?.trim() || CANON_PROPOSAL_REVIEWER_CONFIG_NAME).toLowerCase();
    const prompt = (AIEngine.Instance.Prompts ?? []).find(
        (p) => (p.Name ?? '').trim().toLowerCase() === promptName,
    );
    if (!prompt) {
        throw new NoCredentialedReviewerModelError(
            `GetConfiguredCanonReviewerModelIDs: prompt '${options?.PromptName ?? CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME}' not found in AIEngine.`,
        );
    }
    const config = (AIEngine.Instance.Configurations ?? []).find(
        (c) => (c.Name ?? '').trim().toLowerCase() === configName,
    );
    // Finding 768 + Astra R3-H6: fail CLOSED as pre-execution unavailability when the dedicated
    // reviewer configuration is missing (never fall back to unfiltered models, never burn review attempts).
    if (!config) {
        throw new NoCredentialedReviewerModelError(
            `GetConfiguredCanonReviewerModelIDs: AI Configuration '${options?.ConfigurationName ?? CANON_PROPOSAL_REVIEWER_CONFIG_NAME}' not found in AIEngine (Finding 768).`,
        );
    }
    return (AIEngine.Instance.PromptModels ?? [])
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
    },
): Promise<string> {
    const proposer = proposingModelId?.trim() ?? '';
    const promptName = options?.PromptName ?? CANON_PROPOSAL_AI_REVIEW_PROMPT_NAME;
    const configName = options?.ConfigurationName ?? CANON_PROPOSAL_REVIEWER_CONFIG_NAME;
    const configuredModelIds = await GetConfiguredCanonReviewerModelIDs(contextUser, options);
    const eligible =
        proposer.length > 0 ? configuredModelIds.filter((id) => !UUIDsEqual(id, proposer)) : configuredModelIds;

    if (eligible.length === 0) {
        throw new NoCredentialedReviewerModelError(
            `ResolveIndependentReviewerModelID: no active independent reviewer model configured on '${promptName}' (config '${configName}')${proposer ? ` distinct from ProposingModelID '${proposer}'` : ''}.`,
        );
    }

    // R2-H5 / Astra R3-H6 / Opus LOW-8: Check credential readiness whenever PreviewRunner is
    // provided OR the AI model catalog is populated (including Models/ModelVendors when ModelTypes
    // is empty), intersecting verified HasCredentials===true candidates with configured models.
    const hasEngineCatalog =
        (Array.isArray(AIEngine.Instance.ModelTypes) && AIEngine.Instance.ModelTypes.length > 0) ||
        (Array.isArray(AIEngine.Instance.Models) && AIEngine.Instance.Models.length > 0);
    const shouldCheckCredentials = Boolean(options?.PreviewRunner) || hasEngineCatalog;
    if (shouldCheckCredentials) {
        const prompt = (AIEngine.Instance.Prompts ?? []).find(
            (p) => (p.Name ?? '').trim().toLowerCase() === promptName.trim().toLowerCase(),
        );
        const reviewerConfig = (AIEngine.Instance.Configurations ?? []).find(
            (c) => (c.Name ?? '').trim().toLowerCase() === configName.trim().toLowerCase(),
        );
        const runner = options?.PreviewRunner ?? new AIPromptRunner();
        if (!prompt || typeof runner.PreviewModelSelection !== 'function') {
            throw new NoCredentialedReviewerModelError(
                `ResolveIndependentReviewerModelID: credential readiness preview unavailable on '${promptName}' (config '${configName}').`,
            );
        }
        const eligibleSet = new UUIDSet(eligible);
        try {
            const preview = runner.PreviewModelSelection(prompt, reviewerConfig?.ID);
            if (!Array.isArray(preview)) {
                throw new NoCredentialedReviewerModelError(
                    `ResolveIndependentReviewerModelID: credential preview returned invalid selection for '${promptName}' (config '${configName}').`,
                );
            }
            const credentialedEligible = preview
                .filter(
                    (item) =>
                        item.HasCredentials === true &&
                        Boolean(item.ModelID) &&
                        eligibleSet.Has(item.ModelID) &&
                        (proposer.length === 0 || !UUIDsEqual(item.ModelID, proposer)),
                )
                .map((item) => item.ModelID);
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

    return eligible[0];
}
