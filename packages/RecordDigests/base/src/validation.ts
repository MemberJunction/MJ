/**
 * @fileoverview Untrusted evidence sanitization, deterministic claim-to-citation entailment
 * validation (claims AND summary grounding), cited Markdown rendering, and line-level version diffing.
 * @module @memberjunction/record-digests-base
 */

import type {
    RecordDigestClaimValidationResult,
    RecordDigestDiffLine,
    RecordDigestDiffResult,
    RecordDigestEvidenceItem,
    RecordDigestSection,
    RecordDigestStructuredDraft,
    RecordDigestValidatedCitation,
} from './types.js';

const DEFAULT_MAX_EXCERPT_CHARS = 1_200; // Bounded verbatim evidence excerpt ceiling per citation

const CONFIRMED_IDENTITY_STATUSES: ReadonlySet<string> = new Set([
    'Internal',
    'Confirmed',
    'User Confirmed',
]);

/**
 * Strips active HTML/script markup, control characters, and unsafe prompt-injection delimiters
 * from external web or user-submitted evidence before presenting it to the writer or UI.
 */
/** Linear-time removal of paired HTML blocks (<tag...>...</tag...>) handling arbitrary closing whitespace (CodeQL-safe). */
function stripHtmlBlock(input: string, tagName: string): string {
    const lower = input.toLowerCase();
    const openPrefix = `<${tagName}`;
    const closePrefix = `</${tagName}`;
    let out = '';
    let cursor = 0;
    while (cursor < input.length) {
        const start = lower.indexOf(openPrefix, cursor);
        if (start === -1) {
            out += input.slice(cursor);
            break;
        }
        const afterOpen = lower[start + openPrefix.length] ?? '';
        const isTagBoundary = afterOpen === '' || afterOpen === '>' || afterOpen === '/' || /\s/.test(afterOpen);
        if (!isTagBoundary) {
            out += input.slice(cursor, start + openPrefix.length);
            cursor = start + openPrefix.length;
            continue;
        }
        out += input.slice(cursor, start) + ' ';
        const openEnd = lower.indexOf('>', start + openPrefix.length);
        if (openEnd === -1) {
            break;
        }
        let searchFrom = openEnd + 1;
        let closeEnd = -1;
        while (searchFrom < lower.length) {
            const closeStart = lower.indexOf(closePrefix, searchFrom);
            if (closeStart === -1) {
                break;
            }
            const nextCh = lower[closeStart + closePrefix.length] ?? '';
            if (nextCh === '>' || /\s/.test(nextCh)) {
                const gt = lower.indexOf('>', closeStart + closePrefix.length);
                closeEnd = gt === -1 ? lower.length : gt + 1;
                break;
            }
            searchFrom = closeStart + closePrefix.length;
        }
        if (closeEnd === -1) {
            break;
        }
        cursor = closeEnd;
    }
    return out;
}

/** Linear-time removal of remaining HTML tags without backtracking regexes. */
function stripHtmlTagsLinear(input: string): string {
    let out = '';
    let insideTag = false;
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (!insideTag && ch === '<') {
            insideTag = true;
            out += ' ';
        } else if (insideTag && ch === '>') {
            insideTag = false;
        } else if (!insideTag) {
            out += ch;
        }
    }
    return out;
}

/** Linear-time trim of leading/trailing dots and hyphens (eliminates polynomial ReDoS). */
function trimEdgePunctuation(token: string): string {
    let start = 0;
    let end = token.length;
    while (start < end && (token[start] === '.' || token[start] === '-')) {
        start++;
    }
    while (end > start && (token[end - 1] === '.' || token[end - 1] === '-')) {
        end--;
    }
    return token.slice(start, end);
}

export function SanitizeUntrustedEvidenceText(
    rawText: string,
    maxChars: number = DEFAULT_MAX_EXCERPT_CHARS,
): string {
    if (!rawText) {
        return '';
    }
    const withoutBlocks = stripHtmlBlock(stripHtmlBlock(stripHtmlBlock(rawText, 'script'), 'style'), 'iframe');
    const stripped = stripHtmlTagsLinear(withoutBlocks)
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    if (stripped.length <= maxChars) {
        return stripped;
    }
    return stripped.slice(0, Math.max(0, maxChars - 1)).trimEnd() + '…';
}

const STOP_WORDS = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'had', 'was', 'were',
    'are', 'been', 'being', 'will', 'would', 'could', 'should', 'into', 'onto', 'over', 'under',
    'about', 'after', 'before', 'between', 'during', 'through', 'their', 'there', 'these', 'those',
    'also', 'very', 'more', 'most', 'some', 'such', 'than', 'then', 'when', 'where', 'which', 'while',
    'not', 'never', 'yet', 'still', 'just', 'only',
]);

const CONTRADICTION_PAIRS: ReadonlyArray<[string, string]> = [
    ['approved', 'rejected'],
    ['approved', 'denied'],
    ['confirmed', 'denied'],
    ['active', 'cancelled'],
    ['active', 'revoked'],
    ['active', 'inactive'],
    ['increased', 'decreased'],
    ['renewed', 'terminated'],
    ['passed', 'failed'],
    ['eligible', 'ineligible'],
    ['valid', 'invalid'],
    ['compliant', 'noncompliant'],
];

const NEGATED_PREDICATES: readonly string[] = [
    'approved', 'confirmed', 'verified', 'active', 'eligible', 'valid', 'renewed', 'completed',
    'signed', 'passed', 'granted', 'awarded', 'funded', 'scheduled', 'published', 'paid',
    'closed', 'enrolled', 'certified', 'accepted', 'authorized', 'enabled', 'supported', 'compliant',
];

const DIRECTIONAL_VERBS: readonly string[] = [
    'paid', 'approved', 'rejected', 'denied', 'awarded', 'granted', 'acquired', 'sued', 'hired',
    'fired', 'terminated', 'assigned', 'transferred', 'sold', 'bought', 'lent', 'owed', 'sent',
    'reported', 'referred', 'endorsed', 'nominated', 'appointed', 'replaced', 'outperformed', 'defeated',
];

const NEGATION_CUE_PATTERN = `(?:not|never|no|none|neither|nor|cannot|can't|won't|isn't|aren't|wasn't|weren't|hasn't|haven't|hadn't|didn't|doesn't|don't|failed\\s+to|unable\\s+to|without)`;
const CLAUSE_NEGATION_RE = new RegExp(`\\b${NEGATION_CUE_PATTERN}\\b`, 'i');

function tokenizeGroundingWords(text: string): string[] {
    return text
        .toLowerCase()
        .replace(/[^a-z0-9$%.-]+/g, ' ')
        .split(/\s+/)
        .map((t) => trimEdgePunctuation(t))
        .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
}

function extractNumericLiterals(text: string): string[] {
    const matches = text.match(/\$?\d+(?:[.,]\d+)*%?/g) ?? [];
    return matches.map((m) => m.replace(/,/g, '').toLowerCase());
}

function splitSentences(text: string): string[] {
    return text
        .split(/(?<=[.!?])\s+|\r?\n+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}

/** Splits text into atomic polarity-bounded clauses on punctuation and coordinating conjunctions (H13). */
function splitAtomicClauses(text: string): string[] {
    return text
        .split(/\s*(?:[.!?;]+|\b(?:and|but|while|whereas|however|although|though|yet)\b)\s*/i)
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
}

/** Extracts salient entity/proper-noun/content tokens that must remain bound inside the same polarity clause (H13). */
function extractProperNounTokens(text: string): string[] {
    const words = text.match(/\b[A-Z][a-zA-Z0-9'-]{2,}\b/g) ?? [];
    const sentenceStartMatch = /^\s*([A-Z][a-zA-Z0-9'-]{2,})\b/.exec(text);
    const sentenceStart = sentenceStartMatch ? sentenceStartMatch[1].toLowerCase() : null;
    const out: string[] = [];
    for (let i = 0; i < words.length; i++) {
        const lower = words[i].toLowerCase();
        if (STOP_WORDS.has(lower)) continue;
        // Skip generic sentence-initial determiners/common nouns unless capitalized mid-sentence
        if (i === 0 && lower === sentenceStart && ['the', 'this', 'that', 'these', 'those', 'member', 'application', 'committee', 'company', 'organization', 'prospect', 'record', 'digest', 'report', 'summary', 'client', 'user'].includes(lower)) {
            continue;
        }
        if (!out.includes(lower)) {
            out.push(lower);
        }
    }
    return out;
}

/**
 * Deterministic entailment check verifying a claim or summary sentence is grounded in its cited evidence (H13):
 * 1. Every numeric/year/currency literal must appear in the cited evidence.
 * 2. Negated predicates with intervening adverbs/auxiliaries (e.g. "not yet approved", "has not been approved")
 *    cannot be flipped into affirmative assertions (or vice versa).
 * 3. Clause-level negation parity rejects affirmative claims matched against negated evidence sentences.
 * 4. Direct polarity contradictions (e.g. 'rejected' vs 'approved') are rejected when absent from evidence.
 * 5. Meaningful lexical token overlap is required between claim assertions and cited excerpts.
 */
export function IsStatementGroundedInEvidence(
    statementText: string,
    citedItems: readonly RecordDigestEvidenceItem[],
): { Grounded: boolean; Reason?: string } {
    if (citedItems.length === 0) {
        return { Grounded: false, Reason: 'No cited evidence items supplied' };
    }
    const combinedEvidence = citedItems
        .map((it) => `${it.Title} ${it.ExcerptText}`)
        .join(' ');
    const evidenceLower = combinedEvidence.toLowerCase();
    const evidenceNumbers = new Set(extractNumericLiterals(combinedEvidence));

    for (const num of extractNumericLiterals(statementText)) {
        if (!evidenceNumbers.has(num)) {
            return { Grounded: false, Reason: `Assertion numeric literal '${num}' not found in cited evidence` };
        }
    }

    const claimLower = statementText.toLowerCase();
    // Negation parity check with up to 4 intervening adverbs/auxiliaries (e.g. "not yet approved", "was not formally approved")
    for (const term of NEGATED_PREDICATES) {
        const negRe = new RegExp(`\\b${NEGATION_CUE_PATTERN}\\s+(?:[a-z']+\\s+){0,4}${term}\\b`);
        const posRe = new RegExp(`\\b${term}\\b`);
        const evNegated = negRe.test(evidenceLower);
        const claimNegated = negRe.test(claimLower);
        if (evNegated && posRe.test(claimLower) && !claimNegated) {
            return { Grounded: false, Reason: `Assertion affirms '${term}' while cited evidence negates it` };
        }
        if (claimNegated && posRe.test(evidenceLower) && !evNegated) {
            return { Grounded: false, Reason: `Assertion negates '${term}' while cited evidence affirms it` };
        }
    }

    // Clause-level negation parity against individual evidence sentences sharing content words
    const claimTokens = tokenizeGroundingWords(statementText);
    const claimTokenSet = new Set(claimTokens);
    const claimHasClauseNegation = CLAUSE_NEGATION_RE.test(claimLower);
    const evidenceSentences = splitSentences(combinedEvidence);
    let bestSentenceOverlap = 0;
    let bestSentenceNegated = false;
    let hasAffirmativeMatchingSentence = false;
    let hasNegatedMatchingSentence = false;

    for (const sent of evidenceSentences) {
        const sentTokens = tokenizeGroundingWords(sent);
        let overlapCount = 0;
        for (const tok of sentTokens) {
            if (claimTokenSet.has(tok)) {
                overlapCount += 1;
            }
        }
        if (overlapCount >= 2 || (claimTokens.length > 0 && overlapCount === claimTokens.length)) {
            const sentNegated = CLAUSE_NEGATION_RE.test(sent.toLowerCase());
            if (sentNegated) {
                hasNegatedMatchingSentence = true;
            } else {
                hasAffirmativeMatchingSentence = true;
            }
            if (overlapCount > bestSentenceOverlap) {
                bestSentenceOverlap = overlapCount;
                bestSentenceNegated = sentNegated;
            }
        }
    }
    if (bestSentenceOverlap >= 2) {
        if (!claimHasClauseNegation && bestSentenceNegated && !hasAffirmativeMatchingSentence) {
            return { Grounded: false, Reason: 'Assertion states an affirmative claim contradicted by a negated evidence clause' };
        }
        if (claimHasClauseNegation && !bestSentenceNegated && !hasNegatedMatchingSentence) {
            return { Grounded: false, Reason: 'Assertion negates a statement supported affirmatively in cited evidence' };
        }
    }

    for (const [pos, neg] of CONTRADICTION_PAIRS) {
        const claimHasPos = new RegExp(`\\b${pos}\\b`).test(claimLower);
        const claimHasNeg = new RegExp(`\\b${neg}\\b`).test(claimLower);
        const evHasPos = new RegExp(`\\b${pos}\\b`).test(evidenceLower);
        const evHasNeg = new RegExp(`\\b${neg}\\b`).test(evidenceLower);
        if ((claimHasPos && evHasNeg && !evHasPos) || (claimHasNeg && evHasPos && !evHasNeg)) {
            return { Grounded: false, Reason: `Assertion contradicts cited evidence polarity (${pos}/${neg})` };
        }
    }

    // H13: Atomic-clause subject-predicate-object binding — prevents cross-clause entity/polarity swapping
    // (e.g. "The committee approved Alice and rejected Bob." MUST reject "The committee approved Bob.")!
    const allAtomicClauses = citedItems.flatMap((it) => {
        const clauses = splitAtomicClauses(it.ExcerptText);
        return clauses.length > 0 ? clauses.map((c) => `${it.Title} ${c}`) : [it.Title];
    });
    const claimProperNouns = extractProperNounTokens(statementText);
    const claimNumbers = extractNumericLiterals(statementText);
    const claimPredicates = new Set<string>();
    for (const [pos, neg] of CONTRADICTION_PAIRS) {
        if (new RegExp(`\\b${pos}\\b`).test(claimLower)) claimPredicates.add(pos);
        if (new RegExp(`\\b${neg}\\b`).test(claimLower)) claimPredicates.add(neg);
    }
    for (const term of NEGATED_PREDICATES) {
        if (new RegExp(`\\b${term}\\b`).test(claimLower)) claimPredicates.add(term);
    }

    // H13: Bind BOTH proper-noun entities AND numeric identifiers/amounts to the SAME atomic clause as predicates!
    const boundEntities = Array.from(new Set([...claimProperNouns, ...claimNumbers]));
    if (claimPredicates.size > 0 && (boundEntities.length > 0 || allAtomicClauses.length > 1)) {
        for (const pred of claimPredicates) {
            const matchingClauses = allAtomicClauses.filter((clause) => {
                const clLower = clause.toLowerCase();
                if (!new RegExp(`\\b${pred}\\b`).test(clLower)) return false;
                const negRe = new RegExp(`\\b${NEGATION_CUE_PATTERN}\\s+(?:[a-z']+\\s+){0,4}${pred}\\b`);
                if (negRe.test(clLower) !== negRe.test(claimLower)) return false;
                return true;
            });
            for (const entityTok of boundEntities) {
                const escapedEntity = entityTok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const entityRe = new RegExp(`\\b${escapedEntity}\\b`);
                const supportedInSameClause = matchingClauses.some((clause) => entityRe.test(clause.toLowerCase()));
                const entityInOppositeClause = allAtomicClauses.some((clause) => {
                    const clLower = clause.toLowerCase();
                    if (!entityRe.test(clLower)) return false;
                    // Opposite polarity pair or negated predicate in the entity's own clause
                    for (const [pos, neg] of CONTRADICTION_PAIRS) {
                        if (pred === pos && new RegExp(`\\b${neg}\\b`).test(clLower) && !new RegExp(`\\b${pos}\\b`).test(clLower)) return true;
                        if (pred === neg && new RegExp(`\\b${pos}\\b`).test(clLower) && !new RegExp(`\\b${neg}\\b`).test(clLower)) return true;
                    }
                    const negRe = new RegExp(`\\b${NEGATION_CUE_PATTERN}\\s+(?:[a-z']+\\s+){0,4}${pred}\\b`);
                    if (negRe.test(clLower) !== negRe.test(claimLower)) return true;
                    return false;
                });
                if (entityInOppositeClause && !supportedInSameClause) {
                    return { Grounded: false, Reason: `Entity '${entityTok}' is bound to opposite polarity for '${pred}' in cited evidence` };
                }
                if (matchingClauses.length > 0 && !supportedInSameClause) {
                    // Predicate is present in some clause, and entity is present elsewhere in evidence, but NEVER in the same atomic clause!
                    if (entityRe.test(evidenceLower)) {
                        return { Grounded: false, Reason: `Entity '${entityTok}' and predicate '${pred}' do not co-occur in the same evidence clause` };
                    }
                }
            }
        }
    }

    // H13: Single-clause co-location of ALL bound entities + numeric amounts + grammatical voice/SVO direction!
    if (claimProperNouns.length > 0 && claimNumbers.length > 0 && allAtomicClauses.length > 1) {
        const allBoundPresentInOneClause = allAtomicClauses.some((clause) => {
            const clLower = clause.toLowerCase();
            const clNums = new Set(extractNumericLiterals(clause));
            if (!claimNumbers.every((n) => clNums.has(n))) return false;
            return claimProperNouns.every((e) => {
                const esc = e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                return new RegExp(`\\b${esc}\\b`).test(clLower);
            });
        });
        if (!allBoundPresentInOneClause) {
            return {
                Grounded: false,
                Reason: 'Claim combines entities and numeric amounts from separate evidence clauses without single-clause support',
            };
        }
    }

    if (claimProperNouns.length >= 2) {
        const extractSemanticRoles = (textLower: string, verb: string, entities: string[]): { subjects: string[]; objects: string[] } | null => {
            const verbRe = new RegExp(`\\b${verb}\\b`);
            const m = verbRe.exec(textLower);
            if (!m) return null;
            const vIdx = m.index;
            const passiveRe = new RegExp(`\\b(?:was|were|is|are|been|be|got|getting)\\s+(?:[a-z']+\\s+){0,2}${verb}\\b`);
            const byMatch = /\bby\b/.exec(textLower.slice(vIdx + verb.length));
            const isPassive = passiveRe.test(textLower) && byMatch !== null;
            const before = entities.filter((e) => {
                const idx = textLower.indexOf(e);
                return idx >= 0 && idx < vIdx;
            });
            if (isPassive && byMatch) {
                const byAbsIdx = vIdx + verb.length + byMatch.index;
                const agentsAfterBy = entities.filter((e) => {
                    const idx = textLower.indexOf(e, byAbsIdx + 2);
                    return idx > byAbsIdx;
                });
                return { subjects: agentsAfterBy, objects: before };
            }
            const after = entities.filter((e) => {
                const idx = textLower.indexOf(e, vIdx + verb.length);
                return idx > vIdx;
            });
            return { subjects: before, objects: after };
        };

        for (const verb of DIRECTIONAL_VERBS) {
            const claimRoles = extractSemanticRoles(claimLower, verb, claimProperNouns);
            if (!claimRoles || claimRoles.subjects.length === 0 || claimRoles.objects.length === 0) continue;

            const orderSupported = allAtomicClauses.some((clause) => {
                const clLower = clause.toLowerCase();
                if (claimNumbers.length > 0) {
                    const clNums = new Set(extractNumericLiterals(clause));
                    if (!claimNumbers.every((n) => clNums.has(n))) return false;
                }
                const clRoles = extractSemanticRoles(clLower, verb, claimProperNouns);
                if (!clRoles) return false;
                return claimRoles.subjects.every((s) => clRoles.subjects.includes(s))
                    && claimRoles.objects.every((o) => clRoles.objects.includes(o));
            });
            if (!orderSupported) {
                return {
                    Grounded: false,
                    Reason: `Directional relationship around '${verb}' does not match semantic subject-object direction and amount in a single evidence clause`,
                };
            }
        }
    }

    if (claimTokens.length > 0) {
        const evTokenSet = new Set(tokenizeGroundingWords(combinedEvidence));
        let overlap = 0;
        for (const tok of claimTokens) {
            if (evTokenSet.has(tok) || evidenceLower.includes(tok)) {
                overlap += 1;
            }
        }
        const ratio = overlap / claimTokens.length;
        if (overlap === 0 || (claimTokens.length >= 4 && ratio < 0.25)) {
            return { Grounded: false, Reason: 'Assertion lacks sufficient lexical grounding in cited evidence' };
        }
    }

    return { Grounded: true };
}

/**
 * Validates summary prose against the surviving cited evidence of validated claims (H13).
 * Never allows ungrounded or zero-citation factual summary statements to be published.
 */
export function ValidateSummaryAgainstCitations(
    rawSummary: string,
    citations: readonly RecordDigestValidatedCitation[],
    validSections: readonly RecordDigestSection[],
): { ValidatedSummary: string; RejectedSentences: Array<{ Text: string; Reason: string }> } {
    const trimmed = (rawSummary ?? '').trim();
    const rejected: Array<{ Text: string; Reason: string }> = [];
    const survivingEvidence: RecordDigestEvidenceItem[] = [];
    const seenEv = new Set<string>();
    for (const cit of citations) {
        if (!seenEv.has(cit.Evidence.EvidenceID)) {
            seenEv.add(cit.Evidence.EvidenceID);
            survivingEvidence.push(cit.Evidence);
        }
    }

    if (survivingEvidence.length === 0 || validSections.length === 0) {
        if (trimmed) {
            rejected.push({
                Text: trimmed,
                Reason: 'Summary omitted because zero validated claims/citations survived evidence grounding',
            });
        }
        return { ValidatedSummary: '', RejectedSentences: rejected };
    }

    if (!trimmed) {
        return { ValidatedSummary: '', RejectedSentences: [] };
    }

    const keptSentences: string[] = [];
    for (const sentence of splitSentences(trimmed)) {
        const check = IsStatementGroundedInEvidence(sentence, survivingEvidence);
        if (check.Grounded) {
            keptSentences.push(sentence);
        } else {
            rejected.push({
                Text: sentence,
                Reason: `Summary sentence failed grounding: ${check.Reason ?? 'unsupported assertion'}`,
            });
        }
    }

    if (keptSentences.length > 0) {
        return { ValidatedSummary: keptSentences.join(' '), RejectedSentences: rejected };
    }

    // Fallback: synthesize concise summary strictly from validated claims (guaranteed grounded)
    const fallbackClaims = validSections
        .flatMap((sec) => sec.Claims.map((c) => c.Text))
        .slice(0, 2);
    return {
        ValidatedSummary: fallbackClaims.join(' '),
        RejectedSentences: rejected,
    };
}

/**
 * Validates every structured claim AND summary prose against the approved evidence manifest.
 * - Rejects claims with zero valid evidence IDs or referencing unknown/held/rejected evidence items.
 * - Enforces deterministic entailment + negation/polarity grounding on both claims AND summary (H13).
 * - Preserves only verified claims and produces deterministic 1-based claim/citation sequences.
 */
export function ValidateAndFilterClaims(
    draft: RecordDigestStructuredDraft,
    approvedEvidence: readonly RecordDigestEvidenceItem[],
): RecordDigestClaimValidationResult {
    const approvedById = new Map<string, RecordDigestEvidenceItem>();
    for (const item of approvedEvidence) {
        if (CONFIRMED_IDENTITY_STATUSES.has(item.IdentityStatus)) {
            approvedById.set(item.EvidenceID, item);
        }
    }

    const validSections: RecordDigestSection[] = [];
    const rejectedClaims: Array<{ Text: string; Reason: string }> = [];
    const citations: RecordDigestValidatedCitation[] = [];
    let claimNumber = 0;

    for (const section of draft.Sections) {
        const keptClaims = [];
        for (const claim of section.Claims) {
            const trimmedText = claim.Text.trim();
            if (!trimmedText) {
                continue;
            }
            const uniqueIds = Array.from(new Set((claim.EvidenceIDs ?? []).map((id) => id.trim()).filter(Boolean)));
            if (uniqueIds.length === 0) {
                rejectedClaims.push({ Text: trimmedText, Reason: 'Claim has no supporting evidence IDs' });
                continue;
            }
            const missingOrHeld = uniqueIds.filter((id) => !approvedById.has(id));
            if (missingOrHeld.length > 0) {
                rejectedClaims.push({
                    Text: trimmedText,
                    Reason: `References unapproved or held evidence IDs: ${missingOrHeld.join(', ')}`,
                });
                continue;
            }

            const citedItems = uniqueIds.map((id) => approvedById.get(id)!);
            const entailment = IsStatementGroundedInEvidence(trimmedText, citedItems);
            if (!entailment.Grounded) {
                rejectedClaims.push({
                    Text: trimmedText,
                    Reason: entailment.Reason ?? 'Claim failed evidence entailment verification',
                });
                continue;
            }

            claimNumber += 1;
            keptClaims.push({
                Text: trimmedText,
                EvidenceIDs: uniqueIds,
                ConflictNote: claim.ConflictNote ?? null,
            });
            uniqueIds.forEach((id, idx) => {
                const ev = approvedById.get(id)!;
                citations.push({
                    ClaimNumber: claimNumber,
                    Sequence: idx + 1,
                    Evidence: ev,
                    ClaimText: trimmedText,
                    ConflictDisposition: claim.ConflictNote ?? null,
                });
            });
        }

        if (keptClaims.length > 0) {
            validSections.push({
                Heading: section.Heading.trim(),
                Claims: keptClaims,
            });
        }
    }

    const summaryValidation = ValidateSummaryAgainstCitations(draft.Summary, citations, validSections);

    return {
        ValidSections: validSections,
        RejectedClaims: rejectedClaims,
        Citations: citations,
        ValidatedSummary: summaryValidation.ValidatedSummary,
        RejectedSummarySentences: summaryValidation.RejectedSentences,
    };
}

/**
 * Renders a validated Record Digest draft into clean, dated Markdown with inline `[1]`..`[N]`
 * citation markers referencing distinct evidence items. Never renders ungrounded summary prose (H13).
 */
export function RenderCitedDigestMarkdown(params: {
    Title: string;
    Summary: string;
    AsOfAtISO: string;
    Validation: RecordDigestClaimValidationResult;
    HeldCandidateCount: number;
    LimitReason?: string | null;
    SourceCount: number;
    RecordsExamined: number;
}): string {
    const evidenceNumbers = new Map<string, number>();
    let nextNumber = 1;
    for (const cit of params.Validation.Citations) {
        if (!evidenceNumbers.has(cit.Evidence.EvidenceID)) {
            evidenceNumbers.set(cit.Evidence.EvidenceID, nextNumber++);
        }
    }

    const lines: string[] = [
        `# ${params.Title}`,
        '',
        `*As of ${params.AsOfAtISO.slice(0, 10)} · ${params.SourceCount} approved source(s) · ${params.RecordsExamined} record(s) examined*`,
        '',
    ];

    if (params.LimitReason && params.LimitReason !== 'None') {
        lines.push(`> **Partial Digest Notice:** Evidence collection stopped early due to **${params.LimitReason}**.`, '');
    }

    const safeSummary = params.Validation.ValidatedSummary !== undefined
        ? params.Validation.ValidatedSummary
        : ValidateSummaryAgainstCitations(params.Summary, params.Validation.Citations, params.Validation.ValidSections).ValidatedSummary;

    if (safeSummary.trim()) {
        lines.push(safeSummary.trim(), '');
    } else if (params.Validation.ValidSections.length === 0) {
        lines.push('> *No verifiable claims passed citation grounding against approved sources.*', '');
    }

    for (const section of params.Validation.ValidSections) {
        lines.push(`## ${section.Heading}`, '');
        for (const claim of section.Claims) {
            const markers = claim.EvidenceIDs
                .map((id) => `[${evidenceNumbers.get(id) ?? '?'}]`)
                .join(' ');
            const conflictSuffix = claim.ConflictNote ? ` *(Conflict note: ${claim.ConflictNote})*` : '';
            lines.push(`- ${claim.Text} ${markers}${conflictSuffix}`);
        }
        lines.push('');
    }

    if (params.HeldCandidateCount > 0) {
        lines.push(
            `> *Identity Disambiguation Hold: ${params.HeldCandidateCount} low-confidence namesake candidate(s) were omitted pending review.*`,
            '',
        );
    }

    return lines.join('\n').trim() + '\n';
}

/**
 * Computes a deterministic line-level diff between two authorized digest Markdown strings
 * using longest common subsequence (LCS).
 */
export function ComputeLineDiff(fromText: string, toText: string): RecordDigestDiffResult {
    const a = fromText.split(/\r?\n/);
    const b = toText.split(/\r?\n/);
    const m = a.length;
    const n = b.length;

    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
            if (a[i] === b[j]) {
                dp[i][j] = dp[i + 1][j + 1] + 1;
            } else {
                dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
            }
        }
    }

    const lines: RecordDigestDiffLine[] = [];
    let i = 0;
    let j = 0;
    let added = 0;
    let removed = 0;
    while (i < m && j < n) {
        if (a[i] === b[j]) {
            lines.push({ Kind: 'unchanged', Text: a[i] });
            i++;
            j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
            lines.push({ Kind: 'removed', Text: a[i] });
            removed++;
            i++;
        } else {
            lines.push({ Kind: 'added', Text: b[j] });
            added++;
            j++;
        }
    }
    while (i < m) {
        lines.push({ Kind: 'removed', Text: a[i++] });
        removed++;
    }
    while (j < n) {
        lines.push({ Kind: 'added', Text: b[j++] });
        added++;
    }

    return { Lines: lines, AddedCount: added, RemovedCount: removed };
}
