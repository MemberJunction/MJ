/**
 * @fileoverview Untrusted evidence sanitization, deterministic claim-to-citation entailment
 * validation, cited Markdown rendering, and line-level version diffing.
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
export function SanitizeUntrustedEvidenceText(
    rawText: string,
    maxChars: number = DEFAULT_MAX_EXCERPT_CHARS,
): string {
    if (!rawText) {
        return '';
    }
    const stripped = rawText
        .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
        .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
        .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

    if (stripped.length <= maxChars) {
        return stripped;
    }
    return stripped.slice(0, Math.max(0, maxChars - 1)).trimEnd() + '…';
}

/**
 * Validates every structured claim against the approved evidence manifest.
 * - Rejects claims with zero valid evidence IDs.
 * - Rejects claims referencing unknown, held, or rejected evidence items.
 * - Preserves only verified claims and produces deterministic 1-based claim/citation sequences.
 */

const STOP_WORDS = new Set([
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'had', 'was', 'were',
    'are', 'been', 'being', 'will', 'would', 'could', 'should', 'into', 'onto', 'over', 'under',
    'about', 'after', 'before', 'between', 'during', 'through', 'their', 'there', 'these', 'those',
    'also', 'very', 'more', 'most', 'some', 'such', 'than', 'then', 'when', 'where', 'which', 'while',
]);

const CONTRADICTION_PAIRS: ReadonlyArray<[string, string]> = [
    ['approved', 'rejected'],
    ['confirmed', 'denied'],
    ['active', 'cancelled'],
    ['active', 'revoked'],
    ['increased', 'decreased'],
    ['renewed', 'terminated'],
    ['passed', 'failed'],
];

function tokenizeGroundingWords(text: string): string[] {
    return text
        .toLowerCase()
        .replace(/[^a-z0-9$%.-]+/g, ' ')
        .split(/\s+/)
        .map((t) => t.replace(/^[.-]+|[.-]+$/g, ''))
        .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
}

function extractNumericLiterals(text: string): string[] {
    const matches = text.match(/\$?\d+(?:[.,]\d+)*%?/g) ?? [];
    return matches.map((m) => m.replace(/,/g, '').toLowerCase());
}

/**
 * Deterministic entailment check verifying a claim or summary is grounded in its cited evidence excerpts (H13):
 * 1. Every numeric/year/currency literal in the claim must appear in the cited evidence.
 * 2. Direct polarity contradictions (e.g. 'rejected' vs 'approved') are rejected when absent from evidence.
 * 3. Meaningful lexical token overlap is required between claim assertions and cited excerpts.
 */
export function IsStatementGroundedInEvidence(
    statementText: string,
    citedItems: readonly RecordDigestEvidenceItem[],
): { Grounded: boolean; Reason?: string } {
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
    // Negation parity check (H13): reject positive claim when evidence explicitly negates the same verb/predicate
    const negationTerms = ['approved', 'confirmed', 'verified', 'active', 'eligible', 'valid', 'renewed', 'completed', 'signed', 'passed'];
    for (const term of negationTerms) {
        const negRe = new RegExp(`\\b(?:not|never|no|cannot|failed to)\\s+(?:be\\s+|been\\s+)?${term}\\b`);
        const posRe = new RegExp(`\\b${term}\\b`);
        const evNegated = negRe.test(evidenceLower);
        const claimNegated = negRe.test(claimLower);
        if (evNegated && posRe.test(claimLower) && !claimNegated) {
            return { Grounded: false, Reason: `Assertion affirms '${term}' while cited evidence explicitly negates it` };
        }
        if (claimNegated && posRe.test(evidenceLower) && !evNegated) {
            return { Grounded: false, Reason: `Assertion negates '${term}' while cited evidence affirms it` };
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

    const claimTokens = tokenizeGroundingWords(statementText);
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

    return {
        ValidSections: validSections,
        RejectedClaims: rejectedClaims,
        Citations: citations,
    };
}

/**
 * Renders a validated Record Digest draft into clean, dated Markdown with inline `[1]`..`[N]`
 * citation markers referencing distinct evidence items.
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

    if (params.Summary.trim()) {
        lines.push(params.Summary.trim(), '');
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
            dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
    }

    const lines: RecordDigestDiffLine[] = [];
    let i = 0;
    let j = 0;
    let addedCount = 0;
    let removedCount = 0;

    while (i < m && j < n) {
        if (a[i] === b[j]) {
            lines.push({ Kind: 'unchanged', Text: a[i] });
            i++;
            j++;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
            lines.push({ Kind: 'removed', Text: a[i] });
            removedCount++;
            i++;
        } else {
            lines.push({ Kind: 'added', Text: b[j] });
            addedCount++;
            j++;
        }
    }
    while (i < m) {
        lines.push({ Kind: 'removed', Text: a[i++] });
        removedCount++;
    }
    while (j < n) {
        lines.push({ Kind: 'added', Text: b[j++] });
        addedCount++;
    }

    return { Lines: lines, AddedCount: addedCount, RemovedCount: removedCount };
}
