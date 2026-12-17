/**
 * @fileoverview Skip Client & Skip-Brain Canon Context Resolver Bridge
 * (Wave 8 Slice 8.3 & Decision D40 — Canon parts of Skip-Client-Open-App#50 & Skip-Brain#677).
 *
 * Guarantees per Decision D40 & Slice 8.3:
 * 1. **Single Context Resolver route**: Skip receives Canon strictly through
 *    {@link CanonContextResolver.Resolve}, inheriting per-graph `Use` enforcement (Decision A36),
 *    visibility & shared-room audience filtering (Frozen Tests #1–#7), budget caps, and
 *    `MJ: AI Agent Context Items` telemetry.
 * 2. **Explicit Status Labelling**: Every concept returned to Skip carries its canonical status
 *    (`Approved`, `Provisional`, or `Proposed`) AND an explicit prompt tag
 *    (`[Approved Canon]`, `[Provisional Canon — Unratified]`, `[Proposed — Not Canon]`) so Skip
 *    never cites a non-approved concept as if it were Approved Canon (D50 Measure 3).
 * 3. **Structured `NO_MATCH`, `AMBIGUOUS_CONCEPT`, and `ACCESS_DENIED` handling**: Skip receives
 *    explicit `ResolutionStatus`, structured disambiguation candidates (when ambiguous), and
 *    deterministic prompt guidance.
 *
 * @module @memberjunction/ai-agents
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    CanonGraphEngine,
    GraphEngine,
    type CanonAsOfDateParseOptions,
    type CanonClarifiedTermsMap,
    type MJGraphConceptEntity,
    type ParsedCanonAsOfDateResult,
} from '@memberjunction/core-entities';
import { CanonContextResolver } from './CanonContextResolver';
import { FilterUsableCanonGraphs, ResolveCanonGraphScope } from './CanonQuestionTerms';
import type {
    CanonAnswerability,
    CanonAppliedClarifiedTerm,
    CanonContextBudget,
    CanonContextBudgetStats,
    CanonResolvedConceptItem,
} from './canon-context-resolver.types';

/** Derived concept status type from generated `MJGraphConceptEntity` (Rule 2c). */
export type SkipCanonConceptStatus = MJGraphConceptEntity['Status'];

/** Explicit Skip resolution status aligned with MJ#6667 / #6842 & Slice 8.3. */
export type SkipCanonResolutionStatus =
    | 'Matched'
    | 'NO_MATCH'
    | 'AMBIGUOUS_CONCEPT'
    | 'ACCESS_DENIED';

/** Status-labelled concept item delivered to Skip Client (`request.canon`) & Skip-Brain. */
export interface SkipCanonConceptEntry {
    readonly ConceptID: string;
    readonly CitationToken: string;
    readonly Name: string;
    readonly ConceptType: string;
    readonly Status: SkipCanonConceptStatus;
    /** Explicit non-ambiguous status tag rendered into Skip-Brain's prompt (D40 / D50). */
    readonly StatusLabel: '[Approved Canon]' | '[Provisional Canon — Unratified]' | '[Proposed — Not Canon]' | '[Other Status]';
    readonly IsApprovedCanon: boolean;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly Description: string | null;
    readonly Specification: string | null;
    readonly Synonyms: readonly string[];
    readonly AuthorityTier: string | null;
}

/** Disambiguation candidate surfaced when Skip receives `AMBIGUOUS_CONCEPT`. */
export interface SkipCanonAmbiguousCandidate {
    readonly Term: string;
    readonly ConceptID: string;
    readonly Name: string;
    readonly GraphID: string;
    readonly GraphName: string;
    readonly Status: SkipCanonConceptStatus | null;
    readonly Score: number;
    readonly CitationToken: string;
}

/** Input parameters for {@link BuildSkipCanonContextPayload}. */
export interface BuildSkipCanonContextInput {
    readonly Question: string;
    readonly GraphName?: string | null;
    readonly GraphNames?: readonly string[] | null;
    readonly IncludeProposed?: boolean;
    readonly IncludeSynonymsInPrompt?: boolean;
    readonly AsOfDate?: Date | string;
    readonly AutoParseAsOfDate?: boolean;
    readonly AsOfDateParseOptions?: CanonAsOfDateParseOptions;
    readonly ClarifiedTerms?: CanonClarifiedTermsMap;
    readonly StickyClarifiedTerms?: boolean;
    readonly AudienceReaders?: readonly UserInfo[];
    readonly Budget?: Partial<CanonContextBudget>;
    readonly AgentRunID?: string | null;
    readonly AgentSessionID?: string | null;
    readonly ConversationDetailID?: string | null;
    /** Optional resolver override for deterministic unit testing. */
    readonly Resolver?: CanonContextResolver;
}

/** Structured Canon payload consumed by Skip Client (`request.canon`) and Skip-Brain (`buildCanonNote`). */
export interface SkipCanonContextPayload {
    readonly ResolutionStatus: SkipCanonResolutionStatus;
    readonly Answerability: CanonAnswerability;
    readonly CoverageScore: number;
    readonly Concepts: readonly SkipCanonConceptEntry[];
    readonly AmbiguousCandidates: readonly SkipCanonAmbiguousCandidate[];
    readonly DisambiguationPrompt: string | null;
    readonly NoMatchGuidance: string | null;
    readonly RenderedPromptNote: string;
    readonly BudgetStats: CanonContextBudgetStats;
    readonly Message: string;
    /** Verified conversation-scoped clarifications applied on this turn (structured-only `PolicyHint`; never raw-injected into `RenderedPromptNote`). */
    readonly AppliedClarifiedTerms?: readonly CanonAppliedClarifiedTerm[];
    /** Deterministic time-intent parse metadata when `AutoParseAsOfDate: true` and `AsOfDate` was omitted. */
    readonly ParsedAsOfDate?: ParsedCanonAsOfDateResult;
}

/** Maps a Canon concept status to Skip's explicit prompt status tag (Rule 2c exhaustive switch). */
export function FormatSkipCanonStatusLabel(
    status: SkipCanonConceptStatus,
): SkipCanonConceptEntry['StatusLabel'] {
    switch (status) {
        case 'Approved':
            return '[Approved Canon]';
        case 'Provisional':
            return '[Provisional Canon — Unratified]';
        case 'Proposed':
            return '[Proposed — Not Canon]';
        case 'Draft':
        case 'Deprecated':
        case 'Rejected':
            return '[Other Status]';
        default: {
            const _exhaustive: never = status;
            void _exhaustive;
            return '[Other Status]';
        }
    }
}

function mapConceptItem(item: CanonResolvedConceptItem): SkipCanonConceptEntry {
    const status = item.Status;
    return {
        ConceptID: item.ConceptID,
        CitationToken: item.CitationToken,
        Name: item.Name,
        ConceptType: item.ConceptType,
        Status: status,
        StatusLabel: FormatSkipCanonStatusLabel(status),
        IsApprovedCanon: status === 'Approved',
        GraphID: item.GraphID,
        GraphName: item.GraphName,
        Description: item.Description,
        Specification: item.Specification,
        Synonyms: [...item.Synonyms],
        AuthorityTier: item.AuthorityTier,
    };
}

/**
 * Formats a {@link SkipCanonContextPayload} into Skip-Brain's `Priority: 1000` Canon prompt note,
 * labelling every concept explicitly by status and emitting clear instructions on `NO_MATCH`,
 * `AMBIGUOUS_CONCEPT`, and `ACCESS_DENIED`.
 */
export function FormatSkipBrainCanonSection(payload: Omit<SkipCanonContextPayload, 'RenderedPromptNote'>): string {
    if (payload.ResolutionStatus === 'ACCESS_DENIED') {
        return [
            '## MJ Canon Context (Access Denied)',
            'The caller does not have Use permission on the requested Canon graph. Do not cite or fabricate Canon definitions.',
        ].join('\n');
    }

    if (payload.ResolutionStatus === 'AMBIGUOUS_CONCEPT') {
        const lines = [
            '## MJ Canon Context — AMBIGUOUS_CONCEPT',
            'Multiple Canon concepts matched the user question with comparable relevance. Ask the user to clarify which concept they mean before assuming a definition:',
        ];
        for (const c of payload.AmbiguousCandidates) {
            const statusTag = c.Status ? ` ${FormatSkipCanonStatusLabel(c.Status)}` : '';
            lines.push(`- **${c.Name}** (${c.GraphName})${statusTag} — term: "${c.Term}"`);
        }
        const ambiguousIds = new Set(payload.AmbiguousCandidates.map((c) => c.ConceptID.toLowerCase()));
        const unambiguousConcepts = payload.Concepts.filter((c) => !ambiguousIds.has(c.ConceptID.toLowerCase()));
        if (unambiguousConcepts.length > 0) {
            lines.push('', '### Unambiguous Canon Concepts Also Matched');
            for (const c of unambiguousConcepts) {
                const tierTag = c.AuthorityTier ? ` | Authority: ${c.AuthorityTier}` : '';
                lines.push(`- **${c.Name}** (${c.ConceptType}) ${c.StatusLabel} — Graph: ${c.GraphName}${tierTag} ${c.CitationToken}`);
                if (c.Description) {
                    lines.push(`  - Definition: ${c.Description}`);
                }
            }
        }
        return lines.join('\n');
    }

    if (payload.ResolutionStatus === 'NO_MATCH' || payload.Concepts.length === 0) {
        return [
            '## MJ Canon Context — NO_MATCH',
            payload.NoMatchGuidance ??
                'No matching Canon concepts were found for this question. Answer using verified schema/data without inventing organizational Canon policies or definitions.',
        ].join('\n');
    }

    const lines = [
        '## MJ Canon Context (Authoritative Definitions)',
        'Every entry below is labelled by governance status. Cite ONLY `[Approved Canon]` items as authoritative organizational Canon; clearly qualify `[Provisional Canon — Unratified]` or `[Proposed — Not Canon]` entries if referenced.',
    ];
    for (const c of payload.Concepts) {
        const tierTag = c.AuthorityTier ? ` | Authority: ${c.AuthorityTier}` : '';
        lines.push(`- **${c.Name}** (${c.ConceptType}) ${c.StatusLabel} — Graph: ${c.GraphName}${tierTag} ${c.CitationToken}`);
        if (c.Description) {
            lines.push(`  - Definition: ${c.Description}`);
        }
        if (c.Specification) {
            lines.push(`  - Specification: ${c.Specification}`);
        }
        if (c.Synonyms.length > 0) {
            lines.push(`  - Synonyms: ${c.Synonyms.join(', ')}`);
        }
    }
    return lines.join('\n');
}

/**
 * Resolves Canon context for Skip Client & Skip-Brain strictly through {@link CanonContextResolver}
 * (Decision D40 / Slice 8.3).
 */
export async function BuildSkipCanonContextPayload(
    input: BuildSkipCanonContextInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<SkipCanonContextPayload> {
    const scope = ResolveCanonGraphScope(input.GraphName ?? undefined, input.GraphNames ?? undefined);
    let explicitScopeDenied = false;
    if (scope.Explicit && scope.Names.length > 0 && typeof provider?.EntityByName === 'function') {
        await GraphEngine.Instance.Config(false, contextUser, provider);
        const readable = await CanonGraphEngine.Instance.ResolveReadableActiveGraphs(scope.Names, contextUser, {
            AudienceReaders: input.AudienceReaders,
            Provider: provider,
        });
        const usable = await FilterUsableCanonGraphs(readable, contextUser, provider);
        if (usable.length === 0) {
            explicitScopeDenied = true;
        }
    }

    const resolver = input.Resolver ?? new CanonContextResolver();
    const resolved = await resolver.Resolve({
        Question: input.Question,
        ContextUser: contextUser,
        Provider: provider,
        GraphName: input.GraphName ?? undefined,
        GraphNames: input.GraphNames ?? undefined,
        IncludeProposed: input.IncludeProposed === true,
        IncludeSynonymsInPrompt: input.IncludeSynonymsInPrompt,
        AsOfDate: input.AsOfDate,
        AutoParseAsOfDate: input.AutoParseAsOfDate,
        AsOfDateParseOptions: input.AsOfDateParseOptions,
        ClarifiedTerms: input.ClarifiedTerms,
        StickyClarifiedTerms: input.StickyClarifiedTerms,
        AudienceReaders: input.AudienceReaders,
        Budget: input.Budget,
        AgentRunID: input.AgentRunID ?? undefined,
        AgentSessionID: input.AgentSessionID ?? undefined,
        ConversationDetailID: input.ConversationDetailID ?? undefined,
    });

    const concepts = resolved.Concepts.map(mapConceptItem);
    const ambiguousCandidates: SkipCanonAmbiguousCandidate[] = [];
    for (const term of resolved.Answerability.AmbiguousTerms) {
        for (const c of term.Candidates) {
            ambiguousCandidates.push({
                Term: term.Term,
                ConceptID: c.ConceptID,
                Name: c.ConceptName,
                GraphID: c.GraphID,
                GraphName: c.GraphName,
                Status: c.Status ?? null,
                Score: c.Score,
                CitationToken: c.CitationToken,
            });
        }
    }

    let resolutionStatus: SkipCanonResolutionStatus;
    let message: string;
    if (explicitScopeDenied && concepts.length === 0) {
        resolutionStatus = 'ACCESS_DENIED';
        message = 'Caller lacks Use permission on the requested Canon graph(s) (Decision A36).';
    } else if (ambiguousCandidates.length > 0) {
        resolutionStatus = 'AMBIGUOUS_CONCEPT';
        message = `Ambiguous Canon concepts matched (${ambiguousCandidates.map((c) => c.Name).join(', ')}).`;
    } else if (concepts.length === 0) {
        resolutionStatus = 'NO_MATCH';
        message = 'No matching Canon concepts found for the question.';
    } else {
        resolutionStatus = 'Matched';
        message = `Resolved ${concepts.length} status-labelled Canon concept(s).`;
    }

    const disambiguationPrompt =
        resolutionStatus === 'AMBIGUOUS_CONCEPT'
            ? `Multiple Canon concepts matched your question (${ambiguousCandidates.map((c) => c.Name).join(', ')}). Which concept did you mean?`
            : null;
    const noMatchGuidance =
        resolutionStatus === 'NO_MATCH'
            ? 'No matching Canon concepts were found for this question. Do not fabricate organizational Canon rules or metrics.'
            : null;

    const basePayload: Omit<SkipCanonContextPayload, 'RenderedPromptNote'> = {
        ResolutionStatus: resolutionStatus,
        Answerability: resolved.Answerability,
        CoverageScore: resolved.Answerability.CoverageScore,
        Concepts: concepts,
        AmbiguousCandidates: ambiguousCandidates,
        DisambiguationPrompt: disambiguationPrompt,
        NoMatchGuidance: noMatchGuidance,
        BudgetStats: resolved.BudgetStats,
        Message: message,
        ...(resolved.AppliedClarifiedTerms && resolved.AppliedClarifiedTerms.length > 0
            ? { AppliedClarifiedTerms: resolved.AppliedClarifiedTerms }
            : {}),
        ...(resolved.ParsedAsOfDate ? { ParsedAsOfDate: resolved.ParsedAsOfDate } : {}),
    };

    return {
        ...basePayload,
        RenderedPromptNote: FormatSkipBrainCanonSection(basePayload),
    };
}
