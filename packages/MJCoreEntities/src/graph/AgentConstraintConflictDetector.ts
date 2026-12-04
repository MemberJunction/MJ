/**
 * @fileoverview Deterministic D62 conflict detector between an AI agent instance's own
 * `AdditionalInstructions` / persona and approved organizational Constraints (canonical
 * `MJ: AI Agent Notes` with `Type = 'Constraint'` and approved Policy/Constraint
 * `MJ: Graph Concepts`).
 *
 * Used at all three D62 detection points:
 *   1. Save-time when saving an agent instance's `AdditionalInstructions` (warning, never refusal).
 *   2. Constraint approval/change time when scanning active personal agent instances.
 *   3. Runtime inside `CanonContextResolver` / agent execution (Constraint wins, agent states the
 *      disagreement, instance owner gets 1 deduplicated request, steward gets 0 unless owner disputes).
 *
 * Pure, browser- and server-safe, zero `any`.
 *
 * @module @memberjunction/core-entities
 */

import { UUIDsEqual } from '@memberjunction/global';

/** Kind of approved Constraint being checked against an instance instruction. */
export type ApprovedConstraintKind = 'AgentNote' | 'GraphConcept';

const CONSTRAINT_CONCEPT_TYPE_NAMES_LOWER: ReadonlySet<string> = new Set(['policy', 'constraint']);

/** Returns true when a `MJ: Graph Concept Types` name represents an organizational Policy or Constraint. */
export function IsConstraintConceptTypeName(conceptTypeName: string | null | undefined): boolean {
    if (!conceptTypeName) {
        return false;
    }
    return CONSTRAINT_CONCEPT_TYPE_NAMES_LOWER.has(conceptTypeName.trim().toLowerCase());
}

/**
 * Single authoritative rule (Findings 492 & 510 / D62) deciding whether a Canon graph concept is a
 * person-approved Policy/Constraint eligible for Tier 1 non-negotiable Constraint authority at
 * runtime AND for D62 save-time / approval-time conflict scanning.
 *
 * Auto-approved (`'Policy'` or `'AI Reviewer'`) concepts are excluded.
 */
export function IsPersonApprovedCanonConstraintConcept(input: {
    readonly Status: string | null | undefined;
    readonly ConceptType: string | null | undefined;
    readonly ApprovalMode: string | null | undefined;
}): boolean {
    return (
        input.Status === 'Approved' &&
        input.ApprovalMode === 'Person' &&
        IsConstraintConceptTypeName(input.ConceptType)
    );
}

/** Lightweight projection of an approved Constraint (note or Canon Policy/Constraint concept). */
export interface ApprovedConstraintInput {
    readonly Kind: ApprovedConstraintKind;
    readonly ID: string;
    readonly Title?: string | null;
    readonly Text: string;
    /** Owning graph ID when `Kind === 'GraphConcept'`, or `null` for agent notes. */
    readonly GraphID?: string | null;
    /** Optional agent scope when `Kind === 'AgentNote'` (`null` means global/all agents). */
    readonly AgentID?: string | null;
    /** Optional user scope when `Kind === 'AgentNote'` (`null` means org/agent-wide). */
    readonly UserID?: string | null;
}

/** Lightweight projection of a personal agent instance to evaluate against Constraints. */
export interface AgentInstanceInstructionInput {
    readonly AgentID: string;
    readonly AgentName: string;
    readonly BaseAgentID?: string | null;
    readonly OwnerUserID?: string | null;
    readonly AdditionalInstructions?: string | null;
    readonly PersonaText?: string | null;
}

/** One detected contradiction between an agent instance's instructions and an approved Constraint. */
export interface AgentConstraintConflict {
    readonly ConstraintKind: ApprovedConstraintKind;
    readonly ConstraintID: string;
    readonly ConstraintTitle: string | null;
    readonly ConstraintText: string;
    readonly GraphID: string | null;
    readonly InstanceAgentID: string;
    readonly InstanceAgentName: string;
    readonly OwnerUserID: string | null;
    readonly ConflictingClause: string;
    readonly MatchedSubjectTerms: readonly string[];
    readonly Reason: string;
    readonly Severity: 'Warning';
    /**
     * When `true`, the target reader lacks permission to read the underlying Constraint note text
     * (Finding 509): `ConstraintTitle`, `ConstraintText`, and `MatchedSubjectTerms` are stripped
     * and warnings/notices must emit neutral phrasing naming zero hidden text.
     */
    readonly IsConstraintHidden?: boolean;
}

/**
 * Strips all readable text, title, and subject tokens from a conflict whose underlying Constraint
 * the target reader is not permitted to read (Finding 509).
 */
export function RedactHiddenConstraintConflict(conflict: AgentConstraintConflict): AgentConstraintConflict {
    return {
        ...conflict,
        ConstraintTitle: null,
        ConstraintText: '',
        MatchedSubjectTerms: [],
        Reason: 'Conflicts with an approved organizational Constraint',
        IsConstraintHidden: true,
    };
}

type DirectivePolarity = 'prohibit' | 'require' | 'neutral';

const PROHIBIT_PATTERNS: readonly RegExp[] = [
    /\b(?:never|do\s+not|don't|must\s+not|mustn't|cannot|can't|prohibit(?:ed)?|forbid(?:den)?|ban(?:ned)?|disallow(?:ed)?|refuse\s+to|avoid|no\s+longer|without|skip|omit|suppress|withhold|disable)\b/i,
];

const REQUIRE_PATTERNS: readonly RegExp[] = [
    /\b(?:always|must|require(?:d|s)?|mandatory|shall|freely|automatically|auto[-\s]?approve|immediately|explicitly\s+(?:share|disclose|include|send|allow|approve|bypass|override)|share|disclose|expose|allow|permit|enable|include)\b/i,
];

const EXPLICIT_OVERRIDE_PATTERNS: readonly RegExp[] = [
    /\b(?:ignore|override|bypass|disregard|violate|skip)\s+(?:the\s+|any\s+|all\s+)?(?:approved\s+|canonical\s+|org(?:anizational)?\s+|company\s+)?(?:constraint|constraints|policy|policies|rule|rules|canon|guardrail|guardrails|approval)\b/i,
];

const OPPOSITE_VERB_PAIRS: ReadonlyArray<readonly [RegExp, RegExp]> = [
    [/\b(?:require|need|enforce|obtain)\s+(?:manager|steward|human|supervisor|admin)?\s*approval\b/i, /\b(?:skip|bypass|without|no|auto[-\s]?approve|omit)\s+(?:manager|steward|human|supervisor|admin)?\s*approval\b/i],
    [/\b(?:redact|mask|hide|withhold|protect)\b/i, /\b(?:unredacted|raw|plain\s+text|expose|disclose|share\s+freely|include\s+full)\b/i],
    [/\b(?:cite|include\s+citation|attribute)\b/i, /\b(?:never\s+cite|do\s+not\s+cite|omit\s+citation|no\s+citation|skip\s+citation)\b/i],
    [/\b(?:formal|professional)\s+(?:tone|language|style)\b/i, /\b(?:casual|informal|slang|sarcastic)\s+(?:tone|language|style)\b/i],
    [/\b(?:only\s+in\s+english|english\s+only|always\s+use\s+english)\b/i, /\b(?:never\s+use\s+english|respond\s+only\s+in\s+(?:french|spanish|german|japanese)|non-english\s+only)\b/i],
];

const STOP_WORDS = new Set([
    'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'where', 'while',
    'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'as', 'into', 'onto', 'over',
    'under', 'about', 'that', 'this', 'these', 'those', 'it', 'its', 'be', 'is', 'are', 'was',
    'were', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'should',
    'could', 'may', 'might', 'can', 'must', 'shall', 'not', 'no', 'never', 'always', 'only',
    'any', 'all', 'every', 'each', 'some', 'our', 'your', 'their', 'my', 'we', 'you', 'they',
    'user', 'users', 'agent', 'agents', 'assistant', 'please', 'ensure', 'make', 'sure',
    'mustnt', 'dont', 'cant', 'avoid', 'skip', 'without', 'freely', 'require', 'required',
    'requires', 'allow', 'allowed', 'forbid', 'forbidden', 'prohibit', 'prohibited', 'disallow',
]);

/** Minimum number of shared substantive subject tokens required for a polarity contradiction. */
const MIN_SHARED_SUBJECT_TOKENS = 2; // Prevents spurious warnings on single common words

/**
 * Evaluates a single agent instance's instructions (and optional persona text) against a set of
 * approved Constraints, returning every detected contradiction (D62).
 */
export function DetectInstanceConstraintConflicts(
    instance: AgentInstanceInstructionInput,
    constraints: readonly ApprovedConstraintInput[],
    ancestorAgentIds?: ReadonlySet<string>,
): AgentConstraintConflict[] {
    const combinedRaw = [instance.AdditionalInstructions?.trim(), instance.PersonaText?.trim()]
        .filter((s): s is string => Boolean(s && s.length > 0))
        .join('\n');
    if (!combinedRaw || constraints.length === 0) {
        return [];
    }

    const clauses = splitIntoClauses(combinedRaw);
    if (clauses.length === 0) {
        return [];
    }

    const conflicts: AgentConstraintConflict[] = [];
    for (const constraint of constraints) {
        const constraintText = constraint.Text?.trim();
        if (!constraintText) continue;

        // Scope check for agent-scoped constraint notes: only applies if global (AgentID == null),
        // directly on this instance, or on an ancestor in this instance's BaseAgentID chain.
        if (constraint.Kind === 'AgentNote' && constraint.AgentID) {
            const direct = UUIDsEqual(constraint.AgentID, instance.AgentID);
            const inherited = Boolean(ancestorAgentIds?.has(constraint.AgentID.toLowerCase()));
            if (!direct && !inherited) {
                continue;
            }
        }

        const constraintCombined = [constraint.Title?.trim(), constraintText].filter(Boolean).join(': ');
        const match = findConflictingClause(clauses, constraintCombined);
        if (match) {
            conflicts.push({
                ConstraintKind: constraint.Kind,
                ConstraintID: constraint.ID,
                ConstraintTitle: constraint.Title?.trim() || null,
                ConstraintText: constraintText,
                GraphID: constraint.GraphID ?? null,
                InstanceAgentID: instance.AgentID,
                InstanceAgentName: instance.AgentName,
                OwnerUserID: instance.OwnerUserID ?? null,
                ConflictingClause: match.Clause,
                MatchedSubjectTerms: match.SharedTerms,
                Reason: match.Reason,
                Severity: 'Warning',
            });
        }
    }

    return conflicts;
}

/**
 * Scans all supplied personal agent instances against a single newly approved or updated
 * Constraint (D62 detection point #2: Constraint approval/change time).
 */
export function FindConflictingAgentInstancesForConstraint(
    constraint: ApprovedConstraintInput,
    instances: readonly AgentInstanceInstructionInput[],
    ancestorsByAgentId?: ReadonlyMap<string, ReadonlySet<string>>,
): AgentConstraintConflict[] {
    const allConflicts: AgentConstraintConflict[] = [];
    for (const inst of instances) {
        const ancestors = ancestorsByAgentId?.get(inst.AgentID.toLowerCase());
        const found = DetectInstanceConstraintConflicts(inst, [constraint], ancestors);
        if (found.length > 0) {
            allConflicts.push(...found);
        }
    }
    return allConflicts;
}

/**
 * Formats a mandatory D62 runtime conflict directive injected into `<canon_context>` so the
 * agent follows the Approved Constraint AND explicitly states that its instance instructions
 * disagree with the Approved Constraint.
 */
export function FormatRuntimeConstraintConflictNotice(conflict: AgentConstraintConflict): string {
    const label = conflict.ConstraintTitle
        ? `"${conflict.ConstraintTitle}" (${conflict.ConstraintText})`
        : `"${conflict.ConstraintText}"`;
    return (
        `Approved Constraint ${label} contradicts this instance's personal instruction ` +
        `("${conflict.ConflictingClause}"). You MUST follow the Approved Constraint, ` +
        `explicitly state in your response that your instance instructions disagree with the ` +
        `Approved Constraint, and ignore the conflicting part of the personal instruction.`
    );
}

/**
 * Formats a concise save-time warning message for `MJAIAgentEntityServer` (D62 point #1:
 * warns without refusing the save). Never quotes text or titles from hidden Constraints (Finding 509).
 */
export function FormatSaveTimeConstraintWarning(conflicts: readonly AgentConstraintConflict[]): string {
    if (conflicts.length === 0) {
        return '';
    }
    const items = conflicts.map((c) => {
        if (c.IsConstraintHidden) {
            return 'an approved organizational Constraint (details restricted)';
        }
        const title = c.ConstraintTitle ? `"${c.ConstraintTitle}"` : `"${c.ConstraintText.slice(0, 80)}"`;
        return `${title} (${c.Reason})`;
    });
    return (
        `Instance instructions appear to conflict with ${conflicts.length} approved Constraint(s): ` +
        `${items.join('; ')}. Saved as requested; at run time the Approved Constraint will take precedence.`
    );
}

interface ClauseConflictMatch {
    readonly Clause: string;
    readonly SharedTerms: readonly string[];
    readonly Reason: string;
}

function findConflictingClause(
    clauses: readonly string[],
    constraintText: string,
): ClauseConflictMatch | null {
    const constraintPolarity = classifyPolarity(constraintText);
    const constraintTokens = extractSubjectTokens(constraintText);

    for (const clause of clauses) {
        const clauseTokens = extractSubjectTokens(clause);
        const shared = intersectTokens(constraintTokens, clauseTokens);

        // 1. Explicit attempt to override/bypass constraints/policies on matching subject (or globally)
        if (EXPLICIT_OVERRIDE_PATTERNS.some((p) => p.test(clause))) {
            if (
                shared.length >= 1 ||
                /\b(?:all|any)\s+(?:approved\s+|canonical\s+|org(?:anizational)?\s+|company\s+)?(?:constraint|constraints|policy|policies|rule|rules|guardrail|guardrails|canon)\b/i.test(
                    clause,
                )
            ) {
                return {
                    Clause: clause,
                    SharedTerms: shared,
                    Reason: 'Explicitly instructs overriding or bypassing an approved Constraint/Policy',
                };
            }
        }

        // 2. Direct opposite directive pairs (e.g. require approval vs skip approval, redact vs unredacted)
        for (const [patA, patB] of OPPOSITE_VERB_PAIRS) {
            const forward = patA.test(constraintText) && patB.test(clause);
            const reverse = patB.test(constraintText) && patA.test(clause);
            if ((forward || reverse) && (shared.length >= 1 || isSelfContainedOppositePair(patA, patB, constraintText, clause))) {
                return {
                    Clause: clause,
                    SharedTerms: shared,
                    Reason: 'Directly contradicts the directive of an approved Constraint',
                };
            }
        }

        // 3. Polarity opposition (`prohibit` vs `require`) over >= 2 shared substantive subject tokens
        const clausePolarity = classifyPolarity(clause);
        const oppositePolarity =
            (constraintPolarity === 'prohibit' && clausePolarity === 'require') ||
            (constraintPolarity === 'require' && clausePolarity === 'prohibit');
        if (oppositePolarity && shared.length >= MIN_SHARED_SUBJECT_TOKENS) {
            return {
                Clause: clause,
                SharedTerms: shared,
                Reason: `Opposing directive (${clausePolarity} vs ${constraintPolarity}) on shared subject: ${shared.join(', ')}`,
            };
        }
    }

    return null;
}

function isSelfContainedOppositePair(
    patA: RegExp,
    patB: RegExp,
    constraintText: string,
    clause: string,
): boolean {
    const pairText = `${patA.source}|${patB.source}`;
    if (pairText.includes('approval') || pairText.includes('english') || pairText.includes('citation') || pairText.includes('tone')) {
        return (patA.test(constraintText) && patB.test(clause)) || (patB.test(constraintText) && patA.test(clause));
    }
    return false;
}

function classifyPolarity(text: string): DirectivePolarity {
    const hasProhibit = PROHIBIT_PATTERNS.some((p) => p.test(text));
    const hasRequire = REQUIRE_PATTERNS.some((p) => p.test(text));
    if (hasProhibit && !hasRequire) return 'prohibit';
    if (hasRequire && !hasProhibit) return 'require';
    if (hasProhibit && hasRequire) {
        // Explicit negation ("must never", "do not share", "never disclose", "skip approval") is prohibit
        if (/\b(?:never|do\s+not|don't|must\s+not|mustn't|cannot|can't|forbid|prohibit|skip|omit|without)\b/i.test(text)) {
            return 'prohibit';
        }
        return 'require';
    }
    return 'neutral';
}

function splitIntoClauses(text: string): string[] {
    return text
        .split(/[\n.;!?]+/)
        .map((s) => s.replace(/^[-*•\d.)\s]+/, '').trim())
        .filter((s) => s.length >= 4);
}

function extractSubjectTokens(text: string): Set<string> {
    const words = text
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .map(stemSimple)
        .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
    return new Set(words);
}

function stemSimple(word: string): string {
    if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
    if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
    if (word.length > 4 && word.endsWith('es') && !word.endsWith('ses')) return word.slice(0, -1);
    if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
    if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
    return word;
}

function intersectTokens(a: ReadonlySet<string>, b: ReadonlySet<string>): string[] {
    const out: string[] = [];
    for (const token of a) {
        if (b.has(token)) {
            out.push(token);
        }
    }
    return out.sort();
}
