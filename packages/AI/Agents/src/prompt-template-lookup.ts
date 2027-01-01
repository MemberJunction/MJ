/**
 * @fileoverview Shared synchronous lookup and Nunjucks rendering helper for metadata-backed
 * `MJ: AI Prompts` runtime directives, retry guidance, and framing templates.
 *
 * Reads Active `MJ: AI Prompts` records from {@link AIEngine}'s in-memory cache and renders
 * Nunjucks expressions locally without hitting the database or throwing when metadata is absent
 * (such as DB-less unit tests or un-synced deployments), allowing callers to fall back
 * deterministically to their minimal built-in text.
 *
 * @module @memberjunction/ai-agents
 */

import nunjucks from 'nunjucks';
import { HardenNunjucksRuntime } from '@memberjunction/nunjucks-sandbox';
import { AIEngine } from '@memberjunction/aiengine';

HardenNunjucksRuntime();

/** Shared non-escaping Nunjucks environment for rendering runtime prompt templates synchronously. */
const metadataPromptTemplateEnv = new nunjucks.Environment(null, {
    autoescape: false,
    throwOnUndefined: false,
});

/**
 * Resolves the active `TemplateText` of a named `MJ: AI Prompts` record from {@link AIEngine}'s
 * in-memory cache (case/whitespace-insensitive name match, `Status === 'Active'`).
 *
 * Tolerant by contract: returns `null` (never throws) when the prompt is absent, inactive, empty,
 * or {@link AIEngine} has not been configured yet.
 *
 * @param promptName Exact (case-insensitive) name of the `MJ: AI Prompts` record.
 * @returns The non-empty template text, or `null`.
 */
export function ResolveActivePromptTemplate(promptName: string): string | null {
    try {
        const wanted = promptName.trim().toLowerCase();
        if (!wanted) {
            return null;
        }
        const prompt = (AIEngine.Instance.Prompts ?? []).find(
            (p) => p.Name?.trim().toLowerCase() === wanted && p.Status === 'Active',
        );
        const text = prompt?.TemplateText;
        return text && text.trim().length > 0 ? text : null;
    } catch {
        return null;
    }
}

/**
 * Resolves an active `MJ: AI Prompts` template by name and renders it with Nunjucks using the
 * supplied context. Returns `null` (never throws) when the prompt is absent or rendering fails
 * so callers can safely apply their deterministic fallback.
 *
 * @param promptName Exact (case-insensitive) name of the `MJ: AI Prompts` record.
 * @param context Optional Nunjucks template context variables.
 * @returns The rendered prompt text, or `null`.
 */
export function RenderMetadataPromptTemplate(
    promptName: string,
    context?: Record<string, unknown>,
): string | null {
    const templateText = ResolveActivePromptTemplate(promptName);
    if (!templateText) {
        return null;
    }
    if (!context) {
        return templateText;
    }
    try {
        HardenNunjucksRuntime();
        return metadataPromptTemplateEnv.renderString(templateText, context);
    } catch {
        return null;
    }
}
