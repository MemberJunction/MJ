/**
 * @fileoverview Deterministic prompt assembly, precedence ordering (D9 / MJ 6213 / D62),
 * single run-level budget enforcement (D9 / D10), inline wiki citation formatting (D11 / MJ #6963),
 * D37 contradiction notices, and D47 prompt-synonym toggle for {@link CanonContextResolver}.
 *
 * Pure and side-effect-free so formatting, precedence, budget clamping, and deduplication
 * can be tested exhaustively in isolation.
 *
 * @module @memberjunction/ai-agents
 */

import { FormatDocRecordLink } from '@memberjunction/ai-core-plus';
import type { UserInfo } from '@memberjunction/core';
import type { MJAIAgentExampleEntity, MJAIAgentNoteEntity } from '@memberjunction/core-entities';
import { UUIDSet } from '@memberjunction/global';
import type { SearchResultItem } from '@memberjunction/search-engine';
import { AgentContextInjector } from '../agent-context-injector';
import {
    IsCanonicalApprovedNote,
    SortTier5EstablishedNotes,
    type NoteInjectionView,
} from '../memory-note-sources';
import type {
    CanonContextBudget,
    CanonContextBudgetStats,
    CanonOpenContradiction,
    CanonResolvedConceptItem,
    ResolvedCanonContextBudget,
} from './canon-context-resolver.types';

const GRAPH_CONCEPTS_ENTITY_NAME = 'MJ: Graph Concepts';

/** Default total items across all sources in one Canon context block (D9/D10). */
export const DEFAULT_CANON_MAX_TOTAL_ITEMS = 25;
/** Default total character cap across the unified Canon context block (D9/D10). */
export const DEFAULT_CANON_MAX_TOTAL_CHARS = 24_000;
/** Default max Canon concepts per run. */
export const DEFAULT_CANON_MAX_CONCEPTS = 10;
/** Default max agent notes per run. */
export const DEFAULT_CANON_MAX_NOTES = 5;
/** Default max few-shot examples per run. */
export const DEFAULT_CANON_MAX_EXAMPLES = 3;
/** Default max non-concept RAG evidence chunks per run. */
export const DEFAULT_CANON_MAX_SEARCH_RESULTS = 8;

/** Resolves optional {@link CanonContextBudget} with safe non-negative defaults. */
export function ResolveCanonContextBudget(budget?: CanonContextBudget): ResolvedCanonContextBudget {
    const clamp = (val: number | undefined, fallback: number): number => {
        if (typeof val !== 'number' || !Number.isFinite(val)) {
            return fallback;
        }
        return Math.max(0, Math.floor(val));
    };
    return {
        MaxTotalItems: clamp(budget?.MaxTotalItems, DEFAULT_CANON_MAX_TOTAL_ITEMS),
        MaxTotalChars: clamp(budget?.MaxTotalChars, DEFAULT_CANON_MAX_TOTAL_CHARS),
        MaxConcepts: clamp(budget?.MaxConcepts, DEFAULT_CANON_MAX_CONCEPTS),
        MaxNotes: clamp(budget?.MaxNotes, DEFAULT_CANON_MAX_NOTES),
        MaxExamples: clamp(budget?.MaxExamples, DEFAULT_CANON_MAX_EXAMPLES),
        MaxSearchResults: clamp(budget?.MaxSearchResults, DEFAULT_CANON_MAX_SEARCH_RESULTS),
    };
}

/**
 * Formats a Canon concept's shipped inline wiki citation token `[[MJ: Graph Concepts|<ID>|<Name>]]`
 * using `@memberjunction/ai-core-plus`'s {@link FormatDocRecordLink} (D11 / MJ #6963).
 */
export function FormatConceptCitationToken(conceptId: string, conceptName: string): string {
    const cleanName = conceptName.trim() || conceptId;
    return FormatDocRecordLink({
        TargetKind: 'record',
        EntityName: GRAPH_CONCEPTS_ENTITY_NAME,
        RecordID: conceptId.trim(),
        Keys: { ID: conceptId.trim() },
        DisplayName: cleanName,
        HasExplicitDisplayName: true,
    });
}

/**
 * Sorts visible Canon concepts deterministically according to D9 / D28 / D17 precedence:
 * 1. `Approved` before `Provisional` before `Proposed`
 * 2. Policy/Constraint concepts before non-policy concepts within the same status
 * 3. Higher `AuthorityRank` first
 * 4. Higher retrieval `Score` first
 * 5. Alphabetical by `Name`, then `ConceptID`
 */
export function SortCanonConceptsByPrecedence(
    concepts: readonly CanonResolvedConceptItem[],
): CanonResolvedConceptItem[] {
    const statusRank = (status: CanonResolvedConceptItem['Status']): number => {
        if (status === 'Approved') return 3;
        if (status === 'Provisional') return 2;
        if (status === 'Proposed') return 1;
        return 0;
    };
    return [...concepts].sort((a, b) => {
        const sr = statusRank(b.Status) - statusRank(a.Status);
        if (sr !== 0) return sr;
        const cr = (b.IsConstraintPolicy ? 1 : 0) - (a.IsConstraintPolicy ? 1 : 0);
        if (cr !== 0) return cr;
        const ar = b.AuthorityRank - a.AuthorityRank;
        if (ar !== 0) return ar;
        if (Math.abs(b.Score - a.Score) > 1e-6) return b.Score - a.Score;
        const nameCmp = a.Name.localeCompare(b.Name);
        if (nameCmp !== 0) return nameCmp;
        return a.ConceptID.localeCompare(b.ConceptID);
    });
}

/** Partitioned notes following MJ 6213 + D9 + D62 precedence tiers. */
export interface PartitionedNotes {
    readonly ConstraintNotes: MJAIAgentNoteEntity[];
    readonly CanonicalBehaviorNotes: MJAIAgentNoteEntity[];
    readonly ProvisionalNotes: MJAIAgentNoteEntity[];
    readonly EstablishedNotes: MJAIAgentNoteEntity[];
}

/** Partitions deduplicated notes into MJ 6213 / D9 / D62 tiers. */
export function PartitionNotesByPrecedence(notes: readonly MJAIAgentNoteEntity[]): PartitionedNotes {
    const seen = new UUIDSet();
    const constraintNotes: MJAIAgentNoteEntity[] = [];
    const canonicalBehaviorNotes: MJAIAgentNoteEntity[] = [];
    const provisionalNotes: MJAIAgentNoteEntity[] = [];
    const establishedRaw: MJAIAgentNoteEntity[] = [];

    for (const note of notes) {
        if (note.ID) {
            if (seen.Has(note.ID)) continue;
            seen.Add(note.ID);
        }
        if (IsCanonicalApprovedNote(note)) {
            if (note.Type === 'Constraint') {
                constraintNotes.push(note);
            } else {
                canonicalBehaviorNotes.push(note);
            }
        } else if (note.Status === 'Provisional') {
            provisionalNotes.push(note);
        } else {
            establishedRaw.push(note);
        }
    }

    const sortedEstablishedViews = SortTier5EstablishedNotes(establishedRaw as readonly NoteInjectionView[]);
    const establishedNotes = sortedEstablishedViews as unknown as MJAIAgentNoteEntity[];

    return {
        ConstraintNotes: constraintNotes,
        CanonicalBehaviorNotes: canonicalBehaviorNotes,
        ProvisionalNotes: provisionalNotes,
        EstablishedNotes: establishedNotes,
    };
}

/** Inputs for {@link AssembleCanonContextPrompt}. */
export interface AssembleCanonContextPromptInput {
    readonly Concepts: readonly CanonResolvedConceptItem[];
    readonly Notes: readonly MJAIAgentNoteEntity[];
    readonly Examples: readonly MJAIAgentExampleEntity[];
    readonly EvidenceChunks: readonly SearchResultItem[];
    readonly OpenContradictions: readonly CanonOpenContradiction[];
    readonly Budget: ResolvedCanonContextBudget;
    readonly IncludeSynonymsInPrompt: boolean;
    readonly InstanceInstructionsBlock?: string | null;
    readonly InstanceConstraintConflictNotices?: readonly string[];
    readonly DuplicateConceptsCollapsed: number;
    readonly ContextUser?: UserInfo;
}

/** Output of {@link AssembleCanonContextPrompt}. */
export interface AssembledCanonContextPrompt {
    readonly PromptText: string;
    readonly Concepts: CanonResolvedConceptItem[];
    readonly ConstraintNotes: MJAIAgentNoteEntity[];
    readonly CanonicalBehaviorNotes: MJAIAgentNoteEntity[];
    readonly ProvisionalNotes: MJAIAgentNoteEntity[];
    readonly EstablishedNotes: MJAIAgentNoteEntity[];
    readonly Examples: MJAIAgentExampleEntity[];
    readonly EvidenceChunks: SearchResultItem[];
    readonly BudgetStats: CanonContextBudgetStats;
}

/**
 * Applies the single run-level budget (D9 / D10) strictly in precedence order and renders
 * the unified `<canon_context>` block with mandatory inline citations (D11), D37 contradiction
 * guidance, D47 synonym toggle, and D62 instance-instructions placement.
 *
 * Guarantees by construction that every `ConceptID` appears **at most once** in `PromptText`.
 */
export function AssembleCanonContextPrompt(
    input: AssembleCanonContextPromptInput,
): AssembledCanonContextPrompt {
    const budget = input.Budget;
    const sortedConcepts = SortCanonConceptsByPrecedence(input.Concepts);
    const partitioned = PartitionNotesByPrecedence(input.Notes);

    // Budget items in strict precedence order:
    // Tier 1: Approved Constraints (canonical Constraint notes + approved Policy/Constraint concepts)
    // Tier 2: Current user message (referenced in preamble)
    // Tier 3: Agent instance instructions & persona (always preserved when present; D62)
    // Tier 4: Approved Canon concepts & approved behavior rules
    // Tier 5: Provisional concepts & provisional notes
    // Tier 6: Established notes, RAG evidence chunks, few-shot examples
    let remainingTotal = budget.MaxTotalItems;
    let remainingConcepts = budget.MaxConcepts;
    let remainingNotes = budget.MaxNotes;

    const takeNotes = (pool: readonly MJAIAgentNoteEntity[]): MJAIAgentNoteEntity[] => {
        const cap = Math.min(pool.length, remainingTotal, remainingNotes);
        const kept = pool.slice(0, cap);
        remainingTotal -= kept.length;
        remainingNotes -= kept.length;
        return kept;
    };

    const keptConcepts: CanonResolvedConceptItem[] = [];
    const keptConceptIds = new UUIDSet();
    const takeConcepts = (pool: readonly CanonResolvedConceptItem[]): void => {
        for (const c of pool) {
            if (remainingTotal <= 0 || remainingConcepts <= 0) break;
            if (keptConceptIds.Has(c.ConceptID)) continue;
            keptConceptIds.Add(c.ConceptID);
            keptConcepts.push(c);
            remainingTotal--;
            remainingConcepts--;
        }
    };

    const approvedConstraintConcepts = sortedConcepts.filter((c) => c.Status === 'Approved' && c.IsConstraintPolicy);
    const approvedOtherConcepts = sortedConcepts.filter((c) => c.Status === 'Approved' && !c.IsConstraintPolicy);
    const nonApprovedConcepts = sortedConcepts.filter((c) => c.Status !== 'Approved');

    // Tier 1: Approved Constraints
    const keptConstraintNotes = takeNotes(partitioned.ConstraintNotes);
    takeConcepts(approvedConstraintConcepts);

    // Tier 4: Approved Canon concepts & approved behavior rules
    takeConcepts(approvedOtherConcepts);
    const keptCanonicalBehaviorNotes = takeNotes(partitioned.CanonicalBehaviorNotes);

    // Tier 5: Provisional concepts & provisional notes
    takeConcepts(nonApprovedConcepts);
    const keptProvisionalNotes = takeNotes(partitioned.ProvisionalNotes);

    // Tier 6: Established notes, evidence chunks, examples
    const keptEstablishedNotes = takeNotes(partitioned.EstablishedNotes);

    const chunkCap = Math.min(input.EvidenceChunks.length, remainingTotal, budget.MaxSearchResults);
    const keptChunks = input.EvidenceChunks.slice(0, chunkCap);
    remainingTotal -= keptChunks.length;

    const exampleCap = Math.min(input.Examples.length, remainingTotal, budget.MaxExamples);
    const keptExamples = input.Examples.slice(0, exampleCap);
    remainingTotal -= keptExamples.length;

    const droppedConcepts = Math.max(0, sortedConcepts.length - keptConcepts.length);
    const totalNotesInput =
        partitioned.ConstraintNotes.length +
        partitioned.CanonicalBehaviorNotes.length +
        partitioned.ProvisionalNotes.length +
        partitioned.EstablishedNotes.length;
    const totalNotesKept =
        keptConstraintNotes.length +
        keptCanonicalBehaviorNotes.length +
        keptProvisionalNotes.length +
        keptEstablishedNotes.length;
    const droppedNotes = Math.max(0, totalNotesInput - totalNotesKept);
    const droppedChunks = Math.max(0, input.EvidenceChunks.length - keptChunks.length);
    const droppedExamples = Math.max(0, input.Examples.length - keptExamples.length);

    const hasInstanceBlock = Boolean(input.InstanceInstructionsBlock?.trim());
    const hasConflictNotices = (input.InstanceConstraintConflictNotices?.length ?? 0) > 0;
    const hasAnything =
        keptConcepts.length > 0 ||
        totalNotesKept > 0 ||
        keptChunks.length > 0 ||
        keptExamples.length > 0 ||
        hasInstanceBlock ||
        hasConflictNotices;

    if (!hasAnything) {
        return {
            PromptText: '',
            Concepts: [],
            ConstraintNotes: [],
            CanonicalBehaviorNotes: [],
            ProvisionalNotes: [],
            EstablishedNotes: [],
            Examples: [],
            EvidenceChunks: [],
            BudgetStats: {
                TotalItems: 0,
                TotalChars: 0,
                DroppedConcepts: droppedConcepts,
                DroppedNotes: droppedNotes,
                DroppedExamples: droppedExamples,
                DroppedChunks: droppedChunks,
                DuplicateConceptsCollapsed: input.DuplicateConceptsCollapsed,
            },
        };
    }

    const renderedConceptIds = new UUIDSet();
    const sections: string[] = [];

    sections.push(buildPrecedenceAndCitationPreamble(keptConcepts.length > 0, input.OpenContradictions.length > 0));

    // Tier 1: Approved Constraints (notes + approved Policy/Constraint concepts)
    const tier1Concepts = keptConcepts.filter((c) => c.Status === 'Approved' && c.IsConstraintPolicy);
    const tier1Block = renderTier1ConstraintsSection(
        keptConstraintNotes,
        tier1Concepts,
        renderedConceptIds,
        input.IncludeSynonymsInPrompt,
    );
    if (tier1Block) {
        sections.push(tier1Block);
    }

    // Tier 2–3: Instance Instructions & Persona (below Approved Constraints & current user message, above Tier 4)
    if (hasInstanceBlock || hasConflictNotices) {
        const instLines: string[] = ['## Agent Instance Instructions & Persona'];
        if (hasConflictNotices) {
            instLines.push('### Approved Constraint Conflict Notices (MANDATORY)');
            for (const notice of input.InstanceConstraintConflictNotices ?? []) {
                instLines.push(`- ${notice}`);
            }
            instLines.push('');
        }
        if (hasInstanceBlock) {
            instLines.push(input.InstanceInstructionsBlock!.trim());
        }
        sections.push(instLines.join('\n'));
    }

    // Tier 4: Approved Canon Concepts & Approved Behavior Rules
    const remainingConceptsForTier4 = keptConcepts.filter((c) => !renderedConceptIds.Has(c.ConceptID));
    const conceptsBlock = renderCanonConceptsSection(
        remainingConceptsForTier4,
        renderedConceptIds,
        input.IncludeSynonymsInPrompt,
    );
    if (conceptsBlock) {
        sections.push(conceptsBlock);
    }

    if (input.OpenContradictions.length > 0) {
        sections.push(renderOpenContradictionsSection(input.OpenContradictions));
    }

    if (keptCanonicalBehaviorNotes.length > 0) {
        sections.push(renderSimpleNotesSection('## Approved Behavior Rules (Canonical)', keptCanonicalBehaviorNotes, '(canonical)'));
    }

    // Tier 5: Provisional Notes
    if (keptProvisionalNotes.length > 0) {
        sections.push(renderSimpleNotesSection('## Provisional Notes', keptProvisionalNotes, '(provisional)'));
    }

    // Tier 6: Established Notes, Evidence Chunks, Few-Shot Examples
    if (keptEstablishedNotes.length > 0) {
        sections.push(renderSimpleNotesSection('## Established Notes', keptEstablishedNotes, ''));
    }

    if (keptChunks.length > 0) {
        sections.push(renderEvidenceChunksSection(keptChunks));
    }

    if (keptExamples.length > 0) {
        const injector = new AgentContextInjector();
        const formattedExamples = injector.FormatExamplesForInjection(keptExamples, input.ContextUser);
        if (formattedExamples.trim().length > 0) {
            sections.push(`## Relevant Examples\n${formattedExamples.trim()}`);
        }
    }

    let promptText = `<canon_context>\n${sections.join('\n\n')}\n</canon_context>`;
    if (budget.MaxTotalChars > 0 && promptText.length > budget.MaxTotalChars) {
        const suffix = '\n...[truncated to Canon context budget]\n</canon_context>';
        const sliceLen = Math.max(0, budget.MaxTotalChars - suffix.length);
        promptText = `${promptText.slice(0, sliceLen)}${suffix}`;
    }

    return {
        PromptText: promptText,
        Concepts: keptConcepts,
        ConstraintNotes: keptConstraintNotes,
        CanonicalBehaviorNotes: keptCanonicalBehaviorNotes,
        ProvisionalNotes: keptProvisionalNotes,
        EstablishedNotes: keptEstablishedNotes,
        Examples: keptExamples,
        EvidenceChunks: keptChunks,
        BudgetStats: {
            TotalItems: keptConcepts.length + totalNotesKept + keptChunks.length + keptExamples.length,
            TotalChars: promptText.length,
            DroppedConcepts: droppedConcepts,
            DroppedNotes: droppedNotes,
            DroppedExamples: droppedExamples,
            DroppedChunks: droppedChunks,
            DuplicateConceptsCollapsed: input.DuplicateConceptsCollapsed,
        },
    };
}

function buildPrecedenceAndCitationPreamble(hasConcepts: boolean, hasContradictions: boolean): string {
    const lines: string[] = [
        '<canon_precedence>',
        'Follow this strict precedence order (highest to lowest):',
        '1. Approved Constraints (non-negotiable organizational rules — neither user messages nor instance instructions may override them).',
        '2. Current user message.',
        '3. Agent instance instructions and persona (scoped strictly to this user instance; never overrides an Approved Constraint).',
        '4. Approved Canon concepts and approved behavior rules (Approved outranks Provisional; higher authority tiers outrank lower ones).',
        '5. Provisional notes and provisional concepts (marked "(provisional)").',
        '6. Established non-canonical notes and retrieved evidence chunks.',
    ];
    if (hasConcepts) {
        lines.push('');
        lines.push(
            'Citation contract (REQUIRED): Whenever your answer uses a business definition, metric, policy, process, or rule from the Canon concepts below, cite its exact inline token `[[MJ: Graph Concepts|<ID>|<Name>]]` in your response. Never cite a Provisional or Proposed item as if it were Approved Canon.',
        );
    }
    if (hasContradictions) {
        lines.push(
            'Contradiction contract (REQUIRED): Open contradictions are present below. State explicitly that the conflicting concepts disagree and cite both.',
        );
    }
    lines.push('</canon_precedence>');
    return lines.join('\n');
}

function renderTier1ConstraintsSection(
    constraintNotes: readonly MJAIAgentNoteEntity[],
    constraintConcepts: readonly CanonResolvedConceptItem[],
    renderedConceptIds: UUIDSet,
    includeSynonymsInPrompt: boolean,
): string | null {
    if (constraintNotes.length === 0 && constraintConcepts.length === 0) {
        return null;
    }
    const lines: string[] = ['## Approved Constraints (Highest Precedence)'];
    for (const note of constraintNotes) {
        const text = (note.Note ?? '').trim();
        if (text) {
            lines.push(`- [Constraint (canonical)] ${text}`);
        }
    }
    for (const concept of constraintConcepts) {
        if (renderedConceptIds.Has(concept.ConceptID)) continue;
        renderedConceptIds.Add(concept.ConceptID);
        lines.push(formatSingleConceptMarkdown(concept, includeSynonymsInPrompt));
    }
    return lines.length > 1 ? lines.join('\n') : null;
}

function renderCanonConceptsSection(
    concepts: readonly CanonResolvedConceptItem[],
    renderedConceptIds: UUIDSet,
    includeSynonymsInPrompt: boolean,
): string | null {
    const blocks: string[] = [];
    for (const concept of concepts) {
        if (renderedConceptIds.Has(concept.ConceptID)) continue;
        renderedConceptIds.Add(concept.ConceptID);
        blocks.push(formatSingleConceptMarkdown(concept, includeSynonymsInPrompt));
    }
    if (blocks.length === 0) {
        return null;
    }
    return `## Canon Concepts\n${blocks.join('\n\n')}`;
}

function formatSingleConceptMarkdown(
    concept: CanonResolvedConceptItem,
    includeSynonymsInPrompt: boolean,
): string {
    const badges: string[] = [concept.ConceptType || 'Concept'];
    if (concept.Status === 'Provisional') {
        badges.push('(provisional)');
    } else if (concept.Status === 'Proposed') {
        badges.push('(proposed)');
    } else {
        badges.push('Approved');
    }
    if (concept.AuthorityTier) {
        badges.push(`Authority: ${concept.AuthorityTier}`);
    }
    const lines: string[] = [
        `- ${concept.CitationToken} [${badges.join(' | ')}] (Graph: ${concept.GraphName})`,
    ];
    if (concept.Description?.trim()) {
        lines.push(`  Definition: ${concept.Description.trim()}`);
    }
    if (concept.Specification?.trim()) {
        lines.push(`  Specification: ${concept.Specification.trim()}`);
    }
    if (includeSynonymsInPrompt && concept.Synonyms.length > 0) {
        lines.push(`  Synonyms: ${concept.Synonyms.join(', ')}`);
    }
    return lines.join('\n');
}

function renderOpenContradictionsSection(contradictions: readonly CanonOpenContradiction[]): string {
    const lines: string[] = ['## Open Contradictions'];
    for (const c of contradictions) {
        const desc = c.Description?.trim() ? ` — ${c.Description.trim()}` : '';
        lines.push(`- ${c.SourceCitationToken} CONTRADICTS ${c.TargetCitationToken}${desc}`);
    }
    return lines.join('\n');
}

function renderSimpleNotesSection(
    heading: string,
    notes: readonly MJAIAgentNoteEntity[],
    badge: string,
): string {
    const lines: string[] = [heading];
    const prefix = badge ? `${badge} ` : '';
    for (const note of notes) {
        const text = (note.Note ?? '').trim();
        if (!text) continue;
        const typeTag = note.Type ? `[${note.Type}] ` : '';
        lines.push(`- ${typeTag}${prefix}${text}`);
    }
    return lines.join('\n');
}

function renderEvidenceChunksSection(chunks: readonly SearchResultItem[]): string {
    const lines: string[] = ['## Supporting Evidence'];
    for (let i = 0; i < chunks.length; i++) {
        const r = chunks[i];
        const title = r.Title || r.RecordID;
        lines.push(`${i + 1}. [${title}] (score: ${r.Score.toFixed(2)}, source: ${r.SourceType}${r.EntityName ? `, entity: ${r.EntityName}` : ''})`);
        if (r.Snippet?.trim()) {
            lines.push(`   ${r.Snippet.trim()}`);
        }
    }
    return lines.join('\n');
}
