/**
 * @fileoverview Structured Canon Proposal Review Brief builder & Markdown renderer
 * (Wave 5 Slice 5.2 / D33 / D41).
 *
 * Produces a deterministic {@link CanonReviewBrief} JSON structure and matching Markdown
 * brief (for `MJ: AI Agent Requests.Request`) including:
 * - What is proposed (`ProposalID`, `ProposalType`, `Title`, `Claim`, `TargetSummary`)
 * - Evidence links with authority tiers & excerpts
 * - Downstream dependents
 * - Structured Case For / Case Against arguments
 * - Rule 6 `ImpactLevel` and `ConfidenceScore`
 * - Independent AI reviewer `Recommendation` paired with D41 deterministic blind-recommendation
 *   sampling (`ShouldHideRecommendationForBlindSample`, default 10%) so `DisplayedRecommendation`
 *   is `null` and omitted from rendered markdown on sampled reviews.
 *
 * @module @memberjunction/ai-agents
 */

import { createHash } from 'node:crypto';
import type { MJAIAgentLearningCycleProposalEntity } from '@memberjunction/core-entities';
import { NormalizeUUID } from '@memberjunction/global';

/** Derived proposal type union from generated `MJAIAgentLearningCycleProposalEntity`. */
export type CanonReviewProposalType = MJAIAgentLearningCycleProposalEntity['ProposalType'];

/** Derived impact level union from generated `MJAIAgentLearningCycleProposalEntity`. */
export type CanonReviewImpactLevel = MJAIAgentLearningCycleProposalEntity['ImpactLevel'];

/** Derived non-null AI reviewer decision union from generated `MJAIAgentLearningCycleProposalEntity`. */
export type CanonAIReviewerDecisionValue = NonNullable<MJAIAgentLearningCycleProposalEntity['AIReviewerDecision']>;

/** D41 default 10% blind-recommendation sample rate to calibrate human reviewer independence. */
export const DEFAULT_BLIND_RECOMMENDATION_SAMPLE_RATE = 0.10; // D41 default 10% blind-sample guard against reviewer rubber-stamping
/** Lower bound on blind-recommendation sample rate (0% = never hidden). */
export const MIN_BLIND_RECOMMENDATION_SAMPLE_RATE = 0.0; // Lower bound disabling blind-recommendation hiding
/** Upper bound on blind-recommendation sample rate (100% = always hidden). */
export const MAX_BLIND_RECOMMENDATION_SAMPLE_RATE = 1.0; // Upper bound hiding recommendation on every review
/** Hash bucket modulus providing 0.01% sampling granularity from SHA-256 digest. */
const BLIND_SAMPLE_HASH_MODULO = 10_000;
/** Default maximum character length for evidence excerpts rendered into markdown briefs. */
export const DEFAULT_MAX_REVIEW_BRIEF_EXCERPT_CHARS = 400; // Bounds evidence excerpt length in rendered markdown briefs

/** Summary of the proposed Canon change inside {@link CanonReviewBrief}. */
export interface CanonReviewBriefProposalSummary {
    readonly ProposalID: string;
    readonly ProposalType: CanonReviewProposalType;
    readonly Title: string;
    readonly Claim: string;
    readonly TargetSummary: string;
}

/**
 * The passage of a cited chunk that the extraction's verbatim evidence quote was located in, split so a viewer
 * can highlight {@link Match} between its surrounding context. Built only from chunk text the reviewer may read.
 */
export interface CanonReviewBriefEvidenceHighlight {
    /** How the quote was located at extraction time: `Exact`, `Normalized` or `Fuzzy`. */
    readonly Status: string;
    /** The quote as the model gave it. */
    readonly Quote: string | null;
    /** Context before the match (may start with `…`). */
    readonly Before: string;
    /** The matching passage, copied from the chunk text. */
    readonly Match: string;
    /** Context after the match (may end with `…`). */
    readonly After: string;
}

/** One provenance/evidence link supporting or informing a Canon proposal. */
export interface CanonReviewBriefEvidenceLink {
    readonly SourceEntityName: string;
    readonly SourceRecordID: string;
    readonly Label: string;
    readonly AuthorityTier: string | null;
    readonly Excerpt: string | null;
    /** The supporting passage inside this chunk, when the extraction recorded a located evidence quote. */
    readonly Highlight?: CanonReviewBriefEvidenceHighlight | null;
}

/** One downstream dependent affected by approving or modifying the proposed Canon item. */
export interface CanonReviewBriefDependent {
    readonly Kind: string;
    readonly ID: string;
    readonly Name: string;
    readonly Relationship: string;
}

/** Independent AI reviewer recommendation attached to a {@link CanonReviewBrief}. */
export interface CanonReviewBriefRecommendation {
    readonly Decision: CanonAIReviewerDecisionValue;
    readonly Rationale: string;
    readonly Confidence: number;
    readonly ReviewerModelID: string;
    readonly CalibratedConfidence: number;
}

/**
 * Structured D33/D41 Canon Proposal Review Brief persisted to
 * `MJ: AI Agent Learning Cycle Proposals.ReviewBrief` and rendered into review requests.
 */
export interface CanonReviewBrief {
    readonly WhatIsProposed: CanonReviewBriefProposalSummary;
    readonly EvidenceLinks: readonly CanonReviewBriefEvidenceLink[];
    readonly Dependents: readonly CanonReviewBriefDependent[];
    readonly CaseFor: readonly string[];
    readonly CaseAgainst: readonly string[];
    readonly ImpactLevel: CanonReviewImpactLevel;
    readonly ConfidenceScore: number | null;
    /** Underlying AI reviewer recommendation (retained for audit & calibration even when hidden). */
    readonly Recommendation: CanonReviewBriefRecommendation | null;
    /** D41 blind-recommendation sample flag — when `true`, the reviewer UI & markdown hide the AI recommendation. */
    readonly IsRecommendationHidden: boolean;
    /** D41 blind-recommendation sample rate active when this brief was generated (Finding 739). */
    readonly BlindSampleRate?: number;
    /** True when the evidence links list was truncated at the configured cap (Finding 733). */
    readonly EvidenceLinksTruncated?: boolean;
    /** Total evidence links before cap truncation, when known (Finding 733). */
    readonly TotalEvidenceLinksCount?: number;
    /** True when one or more evidence excerpts were withheld due to graph/proposer access policy (Finding 837). */
    readonly ExcerptsWithheld?: boolean;
    /** Reason evidence excerpts were withheld, surfaced to the reviewer (Finding 837). */
    readonly ExcerptsWithheldReason?: string | null;
    /** True when the downstream dependents list was truncated at the configured cap (Finding 733). */
    readonly DependentsTruncated?: boolean;
    /** Total downstream dependents before cap truncation, when known (Finding 733). */
    readonly TotalDependentsCount?: number;
    /** Recommendation surfaced to the human reviewer (`null` whenever `IsRecommendationHidden === true`). */
    readonly DisplayedRecommendation: CanonReviewBriefRecommendation | null;
}

/** Input contract for {@link BuildCanonReviewBrief}. */
export interface BuildCanonReviewBriefInput {
    readonly ProposalID: string;
    readonly ProposalType: CanonReviewProposalType;
    readonly Title: string;
    readonly Claim: string;
    readonly TargetSummary: string;
    readonly EvidenceLinks?: readonly CanonReviewBriefEvidenceLink[];
    readonly EvidenceLinksTruncated?: boolean;
    readonly TotalEvidenceLinksCount?: number;
    readonly ExcerptsWithheld?: boolean;
    readonly ExcerptsWithheldReason?: string | null;
    readonly Dependents?: readonly CanonReviewBriefDependent[];
    readonly DependentsTruncated?: boolean;
    readonly TotalDependentsCount?: number;
    readonly CaseFor?: readonly string[];
    readonly CaseAgainst?: readonly string[];
    readonly ImpactLevel?: CanonReviewImpactLevel;
    readonly ConfidenceScore?: number | null;
    readonly Recommendation?: CanonReviewBriefRecommendation | null;
    /** D41 blind-recommendation sampling rate in `[0, 1]` (defaults to `0.10`). */
    readonly BlindSampleRate?: number;
    /** Optional explicit override bypassing deterministic blind sampling. */
    readonly ForceHideRecommendation?: boolean;
}

/** Options controlling {@link RenderCanonReviewBriefMarkdown}. */
export interface RenderCanonReviewBriefOptions {
    /** Maximum characters shown per evidence excerpt (default `400`). */
    readonly MaxExcerptChars?: number;
}

/** Clamps a blind-recommendation sample rate to `[0, 1]` with fallback `0.10`. */
export function ClampBlindRecommendationSampleRate(
    rate: number | undefined,
    fallback: number = DEFAULT_BLIND_RECOMMENDATION_SAMPLE_RATE,
): number {
    if (typeof rate !== 'number' || !Number.isFinite(rate)) {
        return fallback;
    }
    return Math.max(
        MIN_BLIND_RECOMMENDATION_SAMPLE_RATE,
        Math.min(MAX_BLIND_RECOMMENDATION_SAMPLE_RATE, rate),
    );
}

/**
 * Deterministic D41 blind-recommendation sampling guard.
 *
 * Uses a SHA-256 hash of the normalized `proposalId` modulo `10,000` so the exact same
 * proposal always produces the same blind/visible decision across retries and re-renders.
 */
export function ShouldHideRecommendationForBlindSample(
    proposalId: string,
    blindSampleRate: number = DEFAULT_BLIND_RECOMMENDATION_SAMPLE_RATE,
): boolean {
    const rate = ClampBlindRecommendationSampleRate(blindSampleRate);
    if (rate <= MIN_BLIND_RECOMMENDATION_SAMPLE_RATE) {
        return false;
    }
    if (rate >= MAX_BLIND_RECOMMENDATION_SAMPLE_RATE) {
        return true;
    }
    const normalizedId = NormalizeUUID(proposalId ?? '').trim();
    const digest = createHash('sha256')
        .update(`canon:review-brief:blind-sample:v1:${normalizedId}`, 'utf8')
        .digest();
    const bucket = digest.readUInt32BE(0) % BLIND_SAMPLE_HASH_MODULO;
    const threshold = Math.round(rate * BLIND_SAMPLE_HASH_MODULO);
    return bucket < threshold;
}

function clampUnitScore(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return null;
    }
    const clamped = Math.max(0, Math.min(1, value));
    return Math.round(clamped * 10_000) / 10_000;
}

function sanitizeStringList(items: readonly string[] | undefined): string[] {
    if (!items || items.length === 0) {
        return [];
    }
    const out: string[] = [];
    for (const raw of items) {
        const trimmed = (raw ?? '').trim();
        if (trimmed.length > 0) {
            out.push(trimmed);
        }
    }
    return out;
}

function normalizeRecommendation(
    rec: CanonReviewBriefRecommendation | null | undefined,
): CanonReviewBriefRecommendation | null {
    if (!rec) {
        return null;
    }
    return {
        Decision: rec.Decision,
        Rationale: (rec.Rationale ?? '').trim(),
        Confidence: clampUnitScore(rec.Confidence) ?? 0,
        ReviewerModelID: (rec.ReviewerModelID ?? '').trim(),
        CalibratedConfidence: clampUnitScore(rec.CalibratedConfidence) ?? 0,
    };
}

/**
 * Constructs a validated, deterministic {@link CanonReviewBrief} with D41 blind-recommendation
 * gating (`DisplayedRecommendation = null` whenever `IsRecommendationHidden === true`).
 */
export function BuildCanonReviewBrief(input: BuildCanonReviewBriefInput): CanonReviewBrief {
    const recommendation = normalizeRecommendation(input.Recommendation);
    const isHidden =
        input.ForceHideRecommendation === true
            ? true
            : input.ForceHideRecommendation === false
              ? false
              : ShouldHideRecommendationForBlindSample(input.ProposalID, input.BlindSampleRate);

    const evidenceLinks: CanonReviewBriefEvidenceLink[] = (input.EvidenceLinks ?? []).map((link) => ({
        SourceEntityName: (link.SourceEntityName ?? '').trim(),
        SourceRecordID: (link.SourceRecordID ?? '').trim(),
        Label: (link.Label ?? '').trim(),
        AuthorityTier: link.AuthorityTier?.trim() ? link.AuthorityTier.trim() : null,
        Excerpt: link.Excerpt?.trim() ? link.Excerpt.trim() : null,
        ...(link.Highlight ? { Highlight: link.Highlight } : {}),
    }));

    const dependents: CanonReviewBriefDependent[] = (input.Dependents ?? []).map((dep) => ({
        Kind: (dep.Kind ?? '').trim(),
        ID: (dep.ID ?? '').trim(),
        Name: (dep.Name ?? '').trim(),
        Relationship: (dep.Relationship ?? '').trim(),
    }));

    const effectiveBlindSampleRate = ClampBlindRecommendationSampleRate(input.BlindSampleRate);
    return {
        WhatIsProposed: {
            ProposalID: (input.ProposalID ?? '').trim(),
            ProposalType: input.ProposalType,
            Title: (input.Title ?? '').trim(),
            Claim: (input.Claim ?? '').trim(),
            TargetSummary: (input.TargetSummary ?? '').trim(),
        },
        EvidenceLinks: evidenceLinks,
        ...(input.EvidenceLinksTruncated !== undefined ? { EvidenceLinksTruncated: input.EvidenceLinksTruncated } : {}),
        ...(input.TotalEvidenceLinksCount !== undefined ? { TotalEvidenceLinksCount: input.TotalEvidenceLinksCount } : {}),
        ...(input.ExcerptsWithheld !== undefined ? { ExcerptsWithheld: input.ExcerptsWithheld } : {}),
        ...(input.ExcerptsWithheldReason !== undefined ? { ExcerptsWithheldReason: input.ExcerptsWithheldReason } : {}),
        Dependents: dependents,
        ...(input.DependentsTruncated !== undefined ? { DependentsTruncated: input.DependentsTruncated } : {}),
        ...(input.TotalDependentsCount !== undefined ? { TotalDependentsCount: input.TotalDependentsCount } : {}),
        CaseFor: sanitizeStringList(input.CaseFor),
        CaseAgainst: sanitizeStringList(input.CaseAgainst),
        ImpactLevel: input.ImpactLevel ?? null,
        ConfidenceScore: clampUnitScore(input.ConfidenceScore),
        Recommendation: recommendation,
        IsRecommendationHidden: isHidden,
        BlindSampleRate: effectiveBlindSampleRate,
        DisplayedRecommendation: isHidden ? null : recommendation,
    };
}

function formatScorePercent(score: number | null): string {
    if (score == null || !Number.isFinite(score)) {
        return 'N/A';
    }
    return `${(score * 100).toFixed(1)}% (${score.toFixed(4)})`;
}

/** Escapes Markdown backslashes and asterisks so inline bold spans cannot be broken by source text. */
function escapeHighlightMarkdown(text: string): string {
    return text.replace(/\\/g, '\\\\').replace(/\*/g, '\\*');
}

/**
 * Clips `Before`, `Match`, and `After` to fit within `maxExcerptChars` while preserving as much
 * balanced surrounding context around `Match` as the budget allows.
 */
function budgetHighlightWindow(
    before: string,
    match: string,
    after: string,
    maxExcerptChars: number,
): { Before: string; Match: string; After: string } {
    if (maxExcerptChars <= 0) {
        return { Before: before, Match: match, After: after };
    }
    if (match.length > maxExcerptChars) {
        return { Before: '', Match: `${match.slice(0, Math.max(1, maxExcerptChars - 1)).trimEnd()}…`, After: '' };
    }
    const remaining = maxExcerptChars - match.length;
    if (before.length + after.length <= remaining) {
        return { Before: before, Match: match, After: after };
    }
    const half = Math.floor(remaining / 2);
    const beforeBudget = Math.min(before.length, Math.max(half, remaining - after.length));
    const afterBudget = Math.min(after.length, remaining - beforeBudget);
    const clippedBefore =
        before.length > beforeBudget
            ? beforeBudget <= 1
                ? ''
                : `…${before.slice(before.length - (beforeBudget - 1)).trimStart()}`
            : before;
    const clippedAfter =
        after.length > afterBudget
            ? afterBudget <= 1
                ? ''
                : `${after.slice(0, afterBudget - 1).trimEnd()}…`
            : after;
    return { Before: clippedBefore, Match: match, After: clippedAfter };
}

/**
 * Renders a located evidence passage on one line with the supporting quote in bold, honoring
 * `maxExcerptChars` across the combined `Before + Match + After` text and escaping Markdown
 * asterisks in all three segments.
 */
function renderHighlightMarkdown(highlight: CanonReviewBriefEvidenceHighlight, maxExcerptChars: number): string {
    const oneLine = (text: string) => text.replace(/\s+/g, ' ');
    const windowed = budgetHighlightWindow(
        oneLine(highlight.Before).trimStart(),
        oneLine(highlight.Match).trim(),
        oneLine(highlight.After).trimEnd(),
        maxExcerptChars,
    );
    return `${escapeHighlightMarkdown(windowed.Before)}**${escapeHighlightMarkdown(windowed.Match)}**${escapeHighlightMarkdown(windowed.After)} _(evidence ${highlight.Status.toLowerCase()} match)_`;
}

function truncateExcerpt(excerpt: string, maxChars: number): string {
    const singleLine = excerpt.replace(/\s+/g, ' ').trim();
    if (maxChars <= 0 || singleLine.length <= maxChars) {
        return singleLine;
    }
    return `${singleLine.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/**
 * Renders a {@link CanonReviewBrief} as clean Markdown suitable for `MJ: AI Agent Requests.Request`.
 *
 * When `brief.IsRecommendationHidden === true` (D41 blind sample), the rendered Markdown NEVER
 * includes the AI reviewer's decision, rationale, model ID, or confidence scores — only a
 * neutral blind-review notice.
 */
export function RenderCanonReviewBriefMarkdown(
    brief: CanonReviewBrief,
    options?: RenderCanonReviewBriefOptions,
): string {
    const maxExcerptChars =
        typeof options?.MaxExcerptChars === 'number' && Number.isFinite(options.MaxExcerptChars) && options.MaxExcerptChars > 0
            ? Math.floor(options.MaxExcerptChars)
            : DEFAULT_MAX_REVIEW_BRIEF_EXCERPT_CHARS;

    const sections: string[] = [];
    const { WhatIsProposed } = brief;

    sections.push(
        [
            `# Canon Proposal Review Brief: ${WhatIsProposed.Title || WhatIsProposed.ProposalID}`,
            '',
            '## What Is Proposed',
            `- **Proposal ID**: \`${WhatIsProposed.ProposalID}\``,
            `- **Type**: ${WhatIsProposed.ProposalType}`,
            `- **Target**: ${WhatIsProposed.TargetSummary || 'Unspecified'}`,
            `- **Claim**: ${WhatIsProposed.Claim || 'None provided'}`,
            `- **Impact Level**: ${brief.ImpactLevel ?? 'Unclassified'}`,
            `- **Evidence Confidence**: ${formatScorePercent(brief.ConfidenceScore)}`,
        ].join('\n'),
    );

    if (brief.EvidenceLinks.length > 0) {
        const lines = ['## Evidence Links'];
        if (brief.ExcerptsWithheld) {
            lines.push(`> **Notice:** ${brief.ExcerptsWithheldReason || 'One or more evidence excerpts were withheld due to graph or scope access boundaries.'}`);
        }
        for (const ev of brief.EvidenceLinks) {
            const tier = ev.AuthorityTier ? ` | Authority: ${ev.AuthorityTier}` : '';
            const label = ev.Label || ev.SourceRecordID;
            lines.push(`- **${label}** (${ev.SourceEntityName} \`${ev.SourceRecordID}\`${tier})`);
            if (ev.Highlight) {
                lines.push(`  > ${renderHighlightMarkdown(ev.Highlight, maxExcerptChars)}`);
            } else if (ev.Excerpt) {
                lines.push(`  > ${truncateExcerpt(ev.Excerpt, maxExcerptChars)}`);
            }
        }
        sections.push(lines.join('\n'));
    } else {
        sections.push('## Evidence Links\n- None linked.');
    }

    if (brief.Dependents.length > 0) {
        const lines = ['## Dependents'];
        for (const dep of brief.Dependents) {
            lines.push(`- **${dep.Name || dep.ID}** (${dep.Kind} \`${dep.ID}\`) — ${dep.Relationship}`);
        }
        sections.push(lines.join('\n'));
    } else {
        sections.push('## Dependents\n- No downstream dependents identified.');
    }

    if (brief.IsRecommendationHidden) {
        sections.push(
            [
                '## AI Reviewer Recommendation',
                '> **Blind Review Sample (D41):** The AI reviewer recommendation, Case For, and Case Against are withheld until settlement to calibrate reviewer independence (Finding 773).',
            ].join('\n'),
        );
    } else {
        sections.push(
            brief.CaseFor.length > 0
                ? ['## Case For', ...brief.CaseFor.map((item) => `- ${item}`)].join('\n')
                : '## Case For\n- None noted.',
        );

        sections.push(
            brief.CaseAgainst.length > 0
                ? ['## Case Against', ...brief.CaseAgainst.map((item) => `- ${item}`)].join('\n')
                : '## Case Against\n- None noted.',
        );

        if (brief.DisplayedRecommendation) {
            const rec = brief.DisplayedRecommendation;
            sections.push(
                [
                    '## AI Reviewer Recommendation',
                    `- **Decision**: ${rec.Decision}`,
                    `- **Calibrated Confidence**: ${formatScorePercent(rec.CalibratedConfidence)}`,
                    `- **Raw Confidence**: ${formatScorePercent(rec.Confidence)}`,
                    `- **Reviewer Model ID**: \`${rec.ReviewerModelID}\``,
                    `- **Rationale**: ${rec.Rationale || 'None provided'}`,
                ].join('\n'),
            );
        } else {
            sections.push('## AI Reviewer Recommendation\n- No AI reviewer recommendation available.');
        }
    }

    return sections.join('\n\n');
}
