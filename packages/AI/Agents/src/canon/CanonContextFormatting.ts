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
import { LogWarning, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    DetectInstanceConstraintConflicts,
    FormatRuntimeConstraintConflictNotice,
    IsPersonApprovedCanonConstraintConcept,
    RaiseDeduplicatedInstanceConstraintConflictRequest,
    type AgentConstraintConflict,
    type AgentInstanceInstructionInput,
    type ApprovedConstraintInput,
    type MJAIAgentExampleEntity,
    type MJAIAgentNoteEntity,
} from '@memberjunction/core-entities';
import { AIEngine } from '@memberjunction/aiengine';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { SearchResultItem } from '@memberjunction/search-engine';
import { AgentContextInjector } from '../agent-context-injector';
import { BuildAgentPersonaAndInstructionsBlock } from '../agent-persona-prompt';
import {
    IsCanonicalApprovedNote,
    SortTier5EstablishedNotes,
    type NoteInjectionView,
} from '../memory-note-sources';
import type {
    CanonContextBudget,
    CanonContextBudgetStats,
    CanonContextResolverParams,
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
 * Escapes `<canon_context>` / `</canon_context>` (and `<canon_precedence>` / `</canon_precedence>`)
 * tags inside untrusted concept, note, chunk, or instruction text so it can never prematurely close
 * or spoof the XML prompt envelope (Finding 492).
 */
export function EscapeCanonContextTagText(text: string): string {
    return text.replace(/<(\/?)\s*(canon_context|canon_precedence)\b([^>]*)>/gi, '&lt;$1$2$3&gt;');
}

/**
 * True ONLY when a Canon concept is a person-approved Policy/Constraint concept eligible for the
 * Tier 1 "non-negotiable" Approved Constraints section (Findings 492 & 510). Delegates to the
 * single shared {@link IsPersonApprovedCanonConstraintConcept} rule used by both scan and runtime.
 */
export function IsPersonApprovedConstraintConcept(concept: CanonResolvedConceptItem): boolean {
    return IsPersonApprovedCanonConstraintConcept({
        Status: concept.Status,
        ConceptType: concept.ConceptType,
        ApprovalMode: concept.ApprovalMode,
    });
}

/**
 * Formats a Canon concept's shipped inline wiki citation token `[[MJ: Graph Concepts|<ID>|<Name>]]`
 * using `@memberjunction/ai-core-plus`'s {@link FormatDocRecordLink} (D11 / MJ #6963).
 */
export function FormatConceptCitationToken(conceptId: string, conceptName: string): string {
    const cleanName = EscapeCanonContextTagText(conceptName.trim() || conceptId);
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
 * 2. Person-approved Policy/Constraint concepts before other concepts within the same status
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
        const cr = (IsPersonApprovedConstraintConcept(b) ? 1 : 0) - (IsPersonApprovedConstraintConcept(a) ? 1 : 0);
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

    // Finding 490: preserve MJAIAgentNoteEntity references via Map without `as unknown as` casts.
    const noteByView = new Map<NoteInjectionView, MJAIAgentNoteEntity>();
    const views: NoteInjectionView[] = [];
    for (const note of establishedRaw) {
        const view: NoteInjectionView = note;
        noteByView.set(view, note);
        views.push(view);
    }
    const establishedNotes = SortTier5EstablishedNotes(views)
        .map((view) => noteByView.get(view))
        .filter((note): note is MJAIAgentNoteEntity => note !== undefined);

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
    /** Optional structural subgraph Markdown (e.g. `MJ Canon` entity/FK relationships from `GraphEngine.DescribeForPrompt`). */
    readonly StructuralSubgraphMarkdown?: string | null;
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
 * Applies the single run-level budget (D9 / D10 / D38) strictly in precedence order by admitting or
 * dropping **whole items** before rendering `<canon_context>` — NEVER slicing mid-character or
 * mid-citation (`[[MJ: Graph Concepts|...]]`). Guarantees by construction that:
 * 1. Every `ConceptID` appears **at most once** in `PromptText`.
 * 2. The returned `Concepts` array matches **100% identically** what is rendered in `PromptText`
 *    so `Injected` telemetry rows never diverge from the prompt.
 */
export function AssembleCanonContextPrompt(
    input: AssembleCanonContextPromptInput,
): AssembledCanonContextPrompt {
    const budget = input.Budget;
    const sortedConcepts = SortCanonConceptsByPrecedence(input.Concepts);
    const partitioned = PartitionNotesByPrecedence(input.Notes);
    const capsHit = new Set<string>();
    let charsLimitHit = false;

    const keptConcepts: CanonResolvedConceptItem[] = [];
    const keptConceptIds = new UUIDSet();
    const keptConstraintNotes: MJAIAgentNoteEntity[] = [];
    const keptCanonicalBehaviorNotes: MJAIAgentNoteEntity[] = [];
    const keptProvisionalNotes: MJAIAgentNoteEntity[] = [];
    const keptEstablishedNotes: MJAIAgentNoteEntity[] = [];
    const keptChunks: SearchResultItem[] = [];
    const keptExamples: MJAIAgentExampleEntity[] = [];
    let keptStructuralSubgraph: string | null = null;

    const hasInstanceBlock = Boolean(input.InstanceInstructionsBlock?.trim());
    const hasConflictNotices = (input.InstanceConstraintConflictNotices?.length ?? 0) > 0;
    const renderCurrent = (): string =>
        renderCanonContextDocument({
            keptConcepts,
            keptConceptIds,
            keptConstraintNotes,
            keptCanonicalBehaviorNotes,
            keptProvisionalNotes,
            keptEstablishedNotes,
            keptChunks,
            keptExamples,
            openContradictions: input.OpenContradictions,
            structuralSubgraphMarkdown: keptStructuralSubgraph,
            includeSynonymsInPrompt: input.IncludeSynonymsInPrompt,
            instanceInstructionsBlock: input.InstanceInstructionsBlock,
            instanceConstraintConflictNotices: input.InstanceConstraintConflictNotices,
            contextUser: input.ContextUser,
        });

    let remainingTotal = budget.MaxTotalItems;
    let remainingConcepts = budget.MaxConcepts;
    let remainingNotes = budget.MaxNotes;
    let remainingChunks = budget.MaxSearchResults;
    let remainingExamples = budget.MaxExamples;

    const fitsCharBudget = (): boolean => {
        if (budget.MaxTotalChars <= 0) {
            return true;
        }
        return renderCurrent().length <= budget.MaxTotalChars;
    };

    const tryAddNotes = (pool: readonly MJAIAgentNoteEntity[], target: MJAIAgentNoteEntity[]): void => {
        for (const note of pool) {
            if (remainingTotal <= 0) {
                capsHit.add('maxTotalItems');
                break;
            }
            if (remainingNotes <= 0) {
                capsHit.add('maxNotes');
                break;
            }
            target.push(note);
            if (!fitsCharBudget()) {
                target.pop();
                charsLimitHit = true;
                capsHit.add('maxTotalChars');
                continue;
            }
            remainingTotal--;
            remainingNotes--;
        }
    };

    const tryAddConcepts = (pool: readonly CanonResolvedConceptItem[]): void => {
        for (const c of pool) {
            if (keptConceptIds.Has(c.ConceptID)) continue;
            if (remainingTotal <= 0) {
                capsHit.add('maxTotalItems');
                break;
            }
            if (remainingConcepts <= 0) {
                capsHit.add('maxConcepts');
                break;
            }
            keptConceptIds.Add(c.ConceptID);
            keptConcepts.push(c);
            if (!fitsCharBudget()) {
                keptConcepts.pop();
                keptConceptIds.Delete(c.ConceptID);
                charsLimitHit = true;
                capsHit.add('maxTotalChars');
                continue;
            }
            remainingTotal--;
            remainingConcepts--;
        }
    };

    const approvedConstraintConcepts = sortedConcepts.filter((c) => IsPersonApprovedConstraintConcept(c));
    const approvedOtherConcepts = sortedConcepts.filter((c) => c.Status === 'Approved' && !IsPersonApprovedConstraintConcept(c));
    const nonApprovedConcepts = sortedConcepts.filter((c) => c.Status !== 'Approved');

    // Tier 1: Approved Constraints (canonical Constraint notes + person-approved Policy/Constraint concepts)
    tryAddNotes(partitioned.ConstraintNotes, keptConstraintNotes);
    tryAddConcepts(approvedConstraintConcepts);

    // Tier 4: Approved Canon concepts & approved behavior rules
    tryAddConcepts(approvedOtherConcepts);
    tryAddNotes(partitioned.CanonicalBehaviorNotes, keptCanonicalBehaviorNotes);

    // Tier 5: Provisional concepts & provisional notes
    tryAddConcepts(nonApprovedConcepts);
    tryAddNotes(partitioned.ProvisionalNotes, keptProvisionalNotes);

    // Tier 6: Established notes, evidence chunks, few-shot examples
    tryAddNotes(partitioned.EstablishedNotes, keptEstablishedNotes);

    for (const chunk of input.EvidenceChunks) {
        if (remainingTotal <= 0) {
            capsHit.add('maxTotalItems');
            break;
        }
        if (remainingChunks <= 0) {
            capsHit.add('maxSearchResults');
            break;
        }
        keptChunks.push(chunk);
        if (!fitsCharBudget()) {
            keptChunks.pop();
            charsLimitHit = true;
            capsHit.add('maxTotalChars');
            continue;
        }
        remainingTotal--;
        remainingChunks--;
    }

    for (const example of input.Examples) {
        if (remainingTotal <= 0) {
            capsHit.add('maxTotalItems');
            break;
        }
        if (remainingExamples <= 0) {
            capsHit.add('maxExamples');
            break;
        }
        keptExamples.push(example);
        if (!fitsCharBudget()) {
            keptExamples.pop();
            charsLimitHit = true;
            capsHit.add('maxTotalChars');
            continue;
        }
        remainingTotal--;
        remainingExamples--;
    }

    const uniqueInputConceptIds = new UUIDSet(sortedConcepts.map((c) => c.ConceptID));
    const droppedConcepts = Math.max(0, uniqueInputConceptIds.Size - keptConcepts.length);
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
    const itemsDroppedForBudget = droppedConcepts + droppedNotes + droppedChunks + droppedExamples;

    const rawStructural = input.StructuralSubgraphMarkdown?.trim() ?? '';
    if (rawStructural.length > 0) {
        keptStructuralSubgraph = rawStructural;
        if (!fitsCharBudget()) {
            const keptLines: string[] = [];
            for (const line of rawStructural.split('\n')) {
                keptLines.push(line);
                keptStructuralSubgraph = keptLines.join('\n');
                if (!fitsCharBudget()) {
                    keptLines.pop();
                    charsLimitHit = true;
                    capsHit.add('maxTotalChars');
                    break;
                }
            }
            keptStructuralSubgraph = keptLines.length > 0 ? keptLines.join('\n') : null;
        }
    }

    const hasAnything =
        keptConcepts.length > 0 ||
        totalNotesKept > 0 ||
        keptChunks.length > 0 ||
        keptExamples.length > 0 ||
        Boolean(keptStructuralSubgraph) ||
        hasInstanceBlock ||
        hasConflictNotices;

    const promptText = hasAnything ? renderCurrent() : '';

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
            ItemsDroppedForBudget: itemsDroppedForBudget,
            CharsLimitHit: charsLimitHit,
            CapsHit: Array.from(capsHit),
        },
    };
}

function renderCanonContextDocument(input: {
    readonly keptConcepts: readonly CanonResolvedConceptItem[];
    readonly keptConceptIds: UUIDSet;
    readonly keptConstraintNotes: readonly MJAIAgentNoteEntity[];
    readonly keptCanonicalBehaviorNotes: readonly MJAIAgentNoteEntity[];
    readonly keptProvisionalNotes: readonly MJAIAgentNoteEntity[];
    readonly keptEstablishedNotes: readonly MJAIAgentNoteEntity[];
    readonly keptChunks: readonly SearchResultItem[];
    readonly keptExamples: readonly MJAIAgentExampleEntity[];
    readonly openContradictions: readonly CanonOpenContradiction[];
    readonly structuralSubgraphMarkdown?: string | null;
    readonly includeSynonymsInPrompt: boolean;
    readonly instanceInstructionsBlock?: string | null;
    readonly instanceConstraintConflictNotices?: readonly string[];
    readonly contextUser?: UserInfo;
}): string {
    const hasInstanceBlock = Boolean(input.instanceInstructionsBlock?.trim());
    const hasConflictNotices = (input.instanceConstraintConflictNotices?.length ?? 0) > 0;
    const activeContradictions = input.openContradictions.filter(
        (c) => input.keptConceptIds.Has(c.SourceConceptID) && input.keptConceptIds.Has(c.TargetConceptID),
    );
    const renderedConceptIds = new UUIDSet();
    const sections: string[] = [];

    sections.push(
        buildPrecedenceAndCitationPreamble(
            input.keptConcepts.length > 0,
            activeContradictions.length > 0,
            hasConflictNotices,
        ),
    );

    // Tier 1: Approved Constraints (canonical Constraint notes + person-approved Policy/Constraint concepts)
    const tier1Concepts = input.keptConcepts.filter((c) => IsPersonApprovedConstraintConcept(c));
    const tier1Block = renderTier1ConstraintsSection(
        input.keptConstraintNotes,
        tier1Concepts,
        renderedConceptIds,
        input.includeSynonymsInPrompt,
    );
    if (tier1Block) {
        sections.push(tier1Block);
    }

    if (hasConflictNotices) {
        const conflictLines: string[] = ['### Constraint Conflicts (Approved Constraint Wins)'];
        for (const notice of input.instanceConstraintConflictNotices ?? []) {
            conflictLines.push(`- ${EscapeCanonContextTagText(notice)}`);
        }
        sections.push(conflictLines.join('\n'));
    }

    // Tier 3: Instance Instructions & Persona (below Approved Constraints & current user message, above Tier 4)
    if (hasInstanceBlock) {
        sections.push(`## Agent Instance Instructions & Persona\n${EscapeCanonContextTagText(input.instanceInstructionsBlock!.trim())}`);
    }

    // Tier 4: Approved Canon Concepts & Approved Behavior Rules
    const remainingConceptsForTier4 = input.keptConcepts.filter((c) => !renderedConceptIds.Has(c.ConceptID));
    const conceptsBlock = renderCanonConceptsSection(
        remainingConceptsForTier4,
        renderedConceptIds,
        input.includeSynonymsInPrompt,
    );
    if (conceptsBlock) {
        sections.push(conceptsBlock);
    }

    if (input.structuralSubgraphMarkdown?.trim()) {
        sections.push(`## Graph Structure & Relationships\n${EscapeCanonContextTagText(input.structuralSubgraphMarkdown.trim())}`);
    }

    if (activeContradictions.length > 0) {
        sections.push(renderOpenContradictionsSection(activeContradictions));
    }

    if (input.keptCanonicalBehaviorNotes.length > 0) {
        sections.push(renderSimpleNotesSection('## Approved Behavior Rules (Canonical)', input.keptCanonicalBehaviorNotes, '(canonical)'));
    }

    // Tier 5: Provisional Notes
    if (input.keptProvisionalNotes.length > 0) {
        sections.push(renderSimpleNotesSection('## Provisional Notes', input.keptProvisionalNotes, '(provisional)'));
    }

    // Tier 6: Established Notes, Evidence Chunks, Few-Shot Examples
    if (input.keptEstablishedNotes.length > 0) {
        sections.push(renderSimpleNotesSection('## Established Notes', input.keptEstablishedNotes, ''));
    }

    if (input.keptChunks.length > 0) {
        sections.push(renderEvidenceChunksSection(input.keptChunks));
    }

    if (input.keptExamples.length > 0) {
        const injector = new AgentContextInjector();
        const formattedExamples = injector.FormatExamplesForInjection([...input.keptExamples], input.contextUser);
        if (formattedExamples.trim().length > 0) {
            sections.push(`## Relevant Examples\n${EscapeCanonContextTagText(formattedExamples.trim())}`);
        }
    }

    return `<canon_context>\n${sections.join('\n\n')}\n</canon_context>`;
}

function buildPrecedenceAndCitationPreamble(
    hasConcepts: boolean,
    hasContradictions: boolean,
    hasConflictNotices: boolean,
): string {
    const lines: string[] = [
        '<canon_precedence>',
        'Follow this strict precedence order (highest to lowest):',
        '1. Approved Constraints (Highest Authority — non-negotiable organizational rules; neither user messages nor instance instructions may override them).',
        '2. Current user message (sits immediately below Approved Constraints).',
        '3. Agent instance instructions and persona (sits below the current user message and above non-Constraint approved behaviour rules, provisional notes, and established notes; scoped strictly to this user instance and never overrides an Approved Constraint).',
        '4. Approved Canon concepts and non-Constraint approved behaviour rules (Approved outranks Provisional; higher authority tiers outrank lower ones).',
        '5. Provisional notes and provisional concepts (marked "(provisional)").',
        '6. Established non-canonical notes, retrieved evidence chunks, and few-shot examples.',
    ];
    if (hasConflictNotices) {
        lines.push('');
        lines.push(
            'Constraint conflict contract (REQUIRED): One or more Approved Constraints contradict this instance\'s instructions. You MUST follow the Approved Constraint and explicitly state in your response that your instance instructions disagree with the Approved Constraint.',
        );
    }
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
    const lines: string[] = ['### Approved Constraints (Highest Authority)'];
    for (const note of constraintNotes) {
        const text = EscapeCanonContextTagText((note.Note ?? '').trim());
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
    const badges: string[] = [EscapeCanonContextTagText(concept.ConceptType || 'Concept')];
    if (concept.Status === 'Provisional') {
        badges.push('(provisional)');
    } else if (concept.Status === 'Proposed') {
        badges.push('(proposed)');
    } else {
        badges.push('Approved');
    }
    if (concept.AuthorityTier) {
        badges.push(`Authority: ${EscapeCanonContextTagText(concept.AuthorityTier)}`);
    }
    const lines: string[] = [
        `- ${EscapeCanonContextTagText(concept.CitationToken)} [${badges.join(' | ')}] (Graph: ${EscapeCanonContextTagText(concept.GraphName)})`,
    ];
    if (concept.Description?.trim()) {
        lines.push(`  Definition: ${EscapeCanonContextTagText(concept.Description.trim())}`);
    }
    if (concept.Specification?.trim()) {
        lines.push(`  Specification: ${EscapeCanonContextTagText(concept.Specification.trim())}`);
    }
    if (includeSynonymsInPrompt && concept.Synonyms.length > 0) {
        lines.push(`  Synonyms: ${EscapeCanonContextTagText(concept.Synonyms.join(', '))}`);
    }
    return lines.join('\n');
}

function renderOpenContradictionsSection(contradictions: readonly CanonOpenContradiction[]): string {
    const lines: string[] = ['## Open Contradictions'];
    for (const c of contradictions) {
        const desc = c.Description?.trim() ? ` — ${EscapeCanonContextTagText(c.Description.trim())}` : '';
        lines.push(`- ${EscapeCanonContextTagText(c.SourceCitationToken)} CONTRADICTS ${EscapeCanonContextTagText(c.TargetCitationToken)}${desc}`);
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
        const text = EscapeCanonContextTagText((note.Note ?? '').trim());
        if (!text) continue;
        const typeTag = note.Type ? `[${EscapeCanonContextTagText(note.Type)}] ` : '';
        lines.push(`- ${typeTag}${prefix}${text}`);
    }
    return lines.join('\n');
}

function renderEvidenceChunksSection(chunks: readonly SearchResultItem[]): string {
    const lines: string[] = ['## Supporting Evidence'];
    for (let i = 0; i < chunks.length; i++) {
        const r = chunks[i];
        const title = EscapeCanonContextTagText(r.Title || r.RecordID);
        const entityLabel = r.EntityName ? `, entity: ${EscapeCanonContextTagText(r.EntityName)}` : '';
        lines.push(`${i + 1}. [${title}] (score: ${r.Score.toFixed(2)}, source: ${EscapeCanonContextTagText(r.SourceType)}${entityLabel})`);
        if (r.Snippet?.trim()) {
            lines.push(`   ${EscapeCanonContextTagText(r.Snippet.trim())}`);
        }
    }
    return lines.join('\n');
}

/**
 * Evaluates D62 strict per-user instance isolation: when an agent instance has an `OwnerUserID`
 * (especially derived personal instances with `BaseAgentID` + `OwnerUserID`), its personal
 * instructions and persona may ONLY enter the prompt when `ContextUser.ID` equals `OwnerUserID`
 * AND every `AudienceReaders` member (when supplied) also equals `OwnerUserID`.
 */
export function IsPersonalInstanceAllowedForRun(input: {
    readonly BaseAgentID?: string | null;
    readonly OwnerUserID?: string | null;
    readonly ContextUser?: UserInfo;
    readonly AudienceReaders?: readonly UserInfo[];
}): { readonly IsPersonalInstance: boolean; readonly Allowed: boolean } {
    const ownerUserId = input.OwnerUserID?.trim() || null;
    const isPersonalInstance = Boolean(ownerUserId && input.BaseAgentID?.trim());
    if (!ownerUserId) {
        return { IsPersonalInstance: false, Allowed: true };
    }
    const callerIsOwner = Boolean(input.ContextUser?.ID && UUIDsEqual(ownerUserId, input.ContextUser.ID));
    const audienceOnlyOwner =
        !input.AudienceReaders ||
        input.AudienceReaders.length === 0 ||
        input.AudienceReaders.every((r) => Boolean(r?.ID && UUIDsEqual(r.ID, ownerUserId)));
    return {
        IsPersonalInstance: isPersonalInstance,
        Allowed: callerIsOwner && audienceOnlyOwner,
    };
}

/**
 * Collects all resolved Approved Constraints (canonical `Constraint` notes + approved
 * `Policy`/`Constraint` Canon concepts) for D62 runtime conflict detection.
 */
export function CollectApprovedConstraintsForD62(
    concepts: readonly CanonResolvedConceptItem[],
    notes: readonly MJAIAgentNoteEntity[],
): ApprovedConstraintInput[] {
    const out: ApprovedConstraintInput[] = [];
    const seenNoteIds = new UUIDSet();
    const seenConceptIds = new UUIDSet();

    for (const note of PartitionNotesByPrecedence(notes).ConstraintNotes) {
        const text = (note.Note ?? '').trim();
        if (!text) continue;
        if (note.ID) {
            if (seenNoteIds.Has(note.ID)) continue;
            seenNoteIds.Add(note.ID);
        }
        out.push({
            Kind: 'AgentNote',
            ID: note.ID,
            Title: null,
            Text: text,
            GraphID: null,
            AgentID: note.AgentID ?? null,
        });
    }

    for (const concept of concepts) {
        if (!IsPersonApprovedConstraintConcept(concept)) continue;
        if (seenConceptIds.Has(concept.ConceptID)) continue;
        seenConceptIds.Add(concept.ConceptID);
        const body = [concept.Description?.trim(), concept.Specification?.trim()].filter(Boolean).join(' ');
        out.push({
            Kind: 'GraphConcept',
            ID: concept.ConceptID,
            Title: concept.Name,
            Text: body || concept.Name.trim(),
            GraphID: concept.GraphID,
            AgentID: null,
        });
    }

    return out;
}

/**
 * Runs D62 runtime conflict detection between an owner-isolated agent instance's instructions /
 * persona and all resolved Approved Constraints, returning both structured conflicts and formatted
 * mandatory `<canon_context>` conflict notices.
 */
export function DetectRuntimeInstanceConstraintConflicts(input: {
    readonly Instance: AgentInstanceInstructionInput;
    readonly Concepts: readonly CanonResolvedConceptItem[];
    readonly Notes: readonly MJAIAgentNoteEntity[];
    readonly AncestorAgentIds?: ReadonlySet<string>;
}): { readonly Conflicts: AgentConstraintConflict[]; readonly Notices: string[] } {
    const approvedConstraints = CollectApprovedConstraintsForD62(input.Concepts, input.Notes);
    if (approvedConstraints.length === 0) {
        return { Conflicts: [], Notices: [] };
    }
    const conflicts = DetectInstanceConstraintConflicts(input.Instance, approvedConstraints, input.AncestorAgentIds);
    const notices = conflicts.map((c) => FormatRuntimeConstraintConflictNotice(c));
    return { Conflicts: conflicts, Notices: notices };
}

/**
 * Formats standalone D62 instance instructions / persona text when no full `Agent` entity is passed.
 */
export function FormatStandaloneInstanceInstructionsBlock(
    agentName: string,
    additionalInstructions: string | null,
    personaText: string | null,
): string | null {
    const sections: string[] = [];
    if (personaText?.trim()) {
        sections.push(`### Persona & Communication Style\n- ${personaText.trim()}`);
    }
    if (additionalInstructions?.trim()) {
        sections.push(`### Custom & Inherited Instructions\n- **Personal Standing Instructions (${agentName})**: ${additionalInstructions.trim()}`);
    }
    return sections.length > 0 ? sections.join('\n\n') : null;
}

/** Resolved owner-isolated agent instance context for D62 prompt injection & conflict detection. */
export interface ResolvedInstanceContext {
    readonly Block: string | null;
    readonly AgentID: string | null;
    readonly AgentName: string;
    readonly BaseAgentID: string | null;
    readonly OwnerUserID: string | null;
    readonly AdditionalInstructions: string | null;
    readonly PersonaText: string | null;
    readonly PersonalAllowed: boolean;
}

/**
 * Resolves the agent instance's prompt block and effective instructions/persona while strictly
 * enforcing D62 per-user isolation (one person's personal instance instructions NEVER enter
 * another user's run or a shared-audience room).
 */
export function ResolveOwnerIsolatedInstanceContext(params: CanonContextResolverParams): ResolvedInstanceContext {
    const agent = params.Agent;
    const agentId = params.InstanceAgentID ?? agent?.ID ?? null;
    const baseAgentId = params.InstanceBaseAgentID ?? agent?.BaseAgentID ?? null;
    const ownerUserId = params.InstanceOwnerUserID ?? agent?.OwnerUserID ?? null;
    const agentName = params.InstanceAgentName?.trim() || agent?.Name?.trim() || agentId || 'Agent Instance';
    const isolation = IsPersonalInstanceAllowedForRun({
        BaseAgentID: baseAgentId,
        OwnerUserID: ownerUserId,
        ContextUser: params.ContextUser,
        AudienceReaders: params.AudienceReaders,
    });
    const personalAllowed = isolation.Allowed;
    const personalSuppressed = Boolean(ownerUserId) && !personalAllowed;
    const rawAdditional = personalSuppressed
        ? null
        : params.InstanceAdditionalInstructions?.trim() || agent?.AdditionalInstructions?.trim() || null;
    let effectivePersonaText = personalSuppressed ? null : params.InstancePersonaText?.trim() || null;

    let block: string | null = null;
    if (params.InstanceInstructionsBlock !== undefined) {
        block = personalSuppressed ? null : params.InstanceInstructionsBlock;
    } else if (params.IncludePersonaAndInstructions !== false) {
        try {
            if (agent) {
                const engine = AIEngine.Instance;
                const resolvedPersona =
                    !personalSuppressed && typeof engine.ResolveAgentPersona === 'function'
                        ? engine.ResolveAgentPersona(agent.ID, {
                              preferredPersonaId: params.UserPolicy?.PreferredPersonaID ?? null,
                          })
                        : null;
                const persona =
                    resolvedPersona && (resolvedPersona.AgentPersona != null || Boolean(params.UserPolicy?.PreferredPersonaID))
                        ? resolvedPersona
                        : null;
                if (!effectivePersonaText && persona) {
                    effectivePersonaText =
                        [persona.Tone?.trim(), persona.SpeakingStyle?.trim(), persona.Persona?.Description?.trim()]
                            .filter(Boolean)
                            .join('. ') || null;
                }
                // Finding 530: single unified IsRootOrTemplate predicate matching BaseAIEngine & AgentPromptContextAndDiscoveryHelper.
                const isRootOrTemplate = !baseAgentId || agent.InstantiationMode !== 'None';
                const fallbackLayer = rawAdditional
                    ? [{ AgentID: agent.ID, AgentName: agentName, IsRootOrTemplate: isRootOrTemplate, Instructions: rawAdditional }]
                    : [];
                const rawStacked =
                    typeof engine.GetStackedAdditionalInstructions === 'function'
                        ? engine.GetStackedAdditionalInstructions(agent.ID)
                        : fallbackLayer;
                const stacked = personalSuppressed
                    ? rawStacked.filter((layer) => layer.IsRootOrTemplate)
                    : rawStacked.length > 0
                      ? rawStacked
                      : fallbackLayer;
                if (stacked.length > 0 || persona) {
                    const effectiveAgentName = baseAgentId
                        ? agent.Name || params.UserPolicy?.DisplayNameOverride?.trim() || 'Assistant'
                        : params.UserPolicy?.DisplayNameOverride?.trim() || agent.Name || 'Assistant';
                    block = BuildAgentPersonaAndInstructionsBlock({
                        AgentName: effectiveAgentName,
                        OwnerUserName: params.ContextUser?.Name ?? null,
                        Persona: persona,
                        StackedInstructions: stacked,
                    });
                }
                if (!personalSuppressed && params.InstancePersonaText?.trim() && !persona) {
                    const extraPersona = `### Persona & Communication Style\n- ${params.InstancePersonaText.trim()}`;
                    block = block ? `${extraPersona}\n\n${block}` : extraPersona;
                }
            } else if (!personalSuppressed) {
                block = FormatStandaloneInstanceInstructionsBlock(agentName, rawAdditional, effectivePersonaText);
            }
        } catch (err: unknown) {
            LogWarning(`CanonContextResolver: persona/instructions resolution failed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    return {
        Block: block,
        AgentID: agentId,
        AgentName: agentName,
        BaseAgentID: baseAgentId,
        OwnerUserID: ownerUserId,
        AdditionalInstructions: rawAdditional,
        PersonaText: effectivePersonaText,
        PersonalAllowed: personalAllowed,
    };
}

/** Walks `BaseAgentID` ancestors (when cached in `AIEngine`) for agent-scoped Constraint note matching. */
export function CollectAncestorAgentIds(instanceAgentId: string | null, baseAgentId: string | null): ReadonlySet<string> {
    const ancestors = new Set<string>();
    if (!baseAgentId) return ancestors;
    const seen = new Set<string>(instanceAgentId ? [instanceAgentId.toLowerCase()] : []);
    let curId: string | null | undefined = baseAgentId;
    while (curId) {
        const key = curId.toLowerCase();
        if (seen.has(key)) break;
        seen.add(key);
        ancestors.add(key);
        try {
            const parent = typeof AIEngine.Instance?.GetAgentByID === 'function' ? AIEngine.Instance.GetAgentByID(curId) : undefined;
            curId = parent?.BaseAgentID ?? null;
        } catch (err: unknown) {
            LogWarning(
                `CollectAncestorAgentIds: failed resolving ancestor agent '${curId}': ${err instanceof Error ? err.message : String(err)}`,
            );
            break;
        }
    }
    return ancestors;
}

/** Raises deduplicated owner-first D62 runtime conflict requests sequentially (zero to stewards). */
export async function RaiseRuntimeConstraintConflictRequests(
    conflicts: readonly AgentConstraintConflict[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string[]> {
    const ids: string[] = [];
    const seen = new UUIDSet();
    for (const conflict of conflicts) {
        try {
            const res = await RaiseDeduplicatedInstanceConstraintConflictRequest(conflict, 'Runtime', contextUser, provider);
            if (res?.RequestID && !seen.Has(res.RequestID)) {
                seen.Add(res.RequestID);
                ids.push(res.RequestID);
            }
        } catch (err: unknown) {
            LogWarning(
                `CanonContextResolver: failed raising D62 owner conflict request for constraint '${conflict.ConstraintID}': ${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }
    return ids;
}
