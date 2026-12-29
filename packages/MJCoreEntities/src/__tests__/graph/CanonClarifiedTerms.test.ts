import { describe, expect, it } from 'vitest';
import {
    ClearClarifiedTerm,
    FindClarifiedTermsInText,
    IsValidClarifiedTermEntry,
    LookupClarifiedTerm,
    MAX_CLARIFIED_POLICY_HINT_LENGTH,
    MAX_CLARIFIED_TERM_LENGTH,
    MAX_CLARIFIED_TERMS_ENTRIES,
    NormalizeClarifiedTermKey,
    SanitizeClarifiedPolicyHint,
    SanitizeClarifiedTerm,
    SetClarifiedTerm,
    type CanonClarifiedTermEntry,
    type CanonClarifiedTermsMap,
} from '../../graph/CanonClarifiedTerms';

const CONCEPT_PIPE_PLUMBING = '11111111-1111-1111-1111-111111111111';
const CONCEPT_PIPE_DATA = '22222222-2222-2222-2222-222222222222';
const CONCEPT_ACTIVE_MEMBER = '33333333-3333-3333-3333-333333333333';
const GRAPH_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

function makeEntry(overrides: Partial<CanonClarifiedTermEntry> = {}): CanonClarifiedTermEntry {
    return {
        Term: overrides.Term ?? 'Pipe',
        ConceptID: overrides.ConceptID ?? CONCEPT_PIPE_PLUMBING,
        GraphID: overrides.GraphID !== undefined ? overrides.GraphID : GRAPH_ID,
        ConceptName: overrides.ConceptName !== undefined ? overrides.ConceptName : 'Pipe (Plumbing Standard)',
        PolicyHint: overrides.PolicyHint !== undefined ? overrides.PolicyHint : null,
        ClarifiedAt: overrides.ClarifiedAt ?? '2026-12-14T12:00:00.000Z',
        ClarifiedByUserID: overrides.ClarifiedByUserID !== undefined ? overrides.ClarifiedByUserID : null,
    };
}

describe('CanonClarifiedTerms', () => {
    describe('NormalizeClarifiedTermKey', () => {
        it('should trim, collapse internal whitespace, and lowercase', () => {
            expect(NormalizeClarifiedTermKey('  Active   \t\n  Member  ')).toBe('active member');
            expect(NormalizeClarifiedTermKey('PIPE')).toBe('pipe');
            expect(NormalizeClarifiedTermKey('')).toBe('');
            expect(NormalizeClarifiedTermKey('   \n\t  ')).toBe('');
            expect(NormalizeClarifiedTermKey(null)).toBe('');
            expect(NormalizeClarifiedTermKey(undefined)).toBe('');
        });
    });

    describe('SanitizeClarifiedPolicyHint', () => {
        it('should strip control chars, collapse whitespace, and cap at MAX_CLARIFIED_POLICY_HINT_LENGTH', () => {
            expect(SanitizeClarifiedPolicyHint('  exclude\t\nEDPs\u0000\u007F  ')).toBe('exclude EDPs');
            expect(SanitizeClarifiedPolicyHint('   \n\t  ')).toBeNull();
            expect(SanitizeClarifiedPolicyHint(null)).toBeNull();
            expect(SanitizeClarifiedPolicyHint(undefined)).toBeNull();

            const longHint = 'a'.repeat(MAX_CLARIFIED_POLICY_HINT_LENGTH + 250);
            const sanitized = SanitizeClarifiedPolicyHint(longHint);
            expect(sanitized).not.toBeNull();
            expect(sanitized!.length).toBe(MAX_CLARIFIED_POLICY_HINT_LENGTH);
        });
    });

    describe('SetClarifiedTerm / LookupClarifiedTerm / ClearClarifiedTerm', () => {
        it('should store, lookup case/whitespace-insensitively, overwrite on switch, and clear cleanly', () => {
            let map: CanonClarifiedTermsMap = SetClarifiedTerm(undefined, makeEntry({
                Term: '  Active   Member ',
                ConceptID: CONCEPT_ACTIVE_MEMBER,
                PolicyHint: '  exclude   EDPs\n',
            }));

            expect(Object.keys(map)).toEqual(['active member']);
            const found = LookupClarifiedTerm(map, 'ACTIVE MEMBER');
            expect(found?.ConceptID).toBe(CONCEPT_ACTIVE_MEMBER);
            expect(found?.PolicyHint).toBe('exclude EDPs');

            // Mid-conversation switch replaces the prior concept ID
            map = SetClarifiedTerm(map, makeEntry({ Term: 'Pipe', ConceptID: CONCEPT_PIPE_PLUMBING }));
            map = SetClarifiedTerm(map, makeEntry({ Term: 'PIPE', ConceptID: CONCEPT_PIPE_DATA, ConceptName: 'Pipe (Data Pipeline)' }));
            expect(LookupClarifiedTerm(map, 'pipe')?.ConceptID).toBe(CONCEPT_PIPE_DATA);

            // JSON serialization round-trip preserves exact map structure
            const roundTripped = JSON.parse(JSON.stringify(map)) as CanonClarifiedTermsMap;
            expect(LookupClarifiedTerm(roundTripped, 'active member')?.PolicyHint).toBe('exclude EDPs');
            expect(LookupClarifiedTerm(roundTripped, 'pipe')?.ConceptID).toBe(CONCEPT_PIPE_DATA);

            // Clear removes matching entry without mutating input
            const cleared = ClearClarifiedTerm(map, '  Pipe  ');
            expect(LookupClarifiedTerm(cleared, 'pipe')).toBeUndefined();
            expect(LookupClarifiedTerm(cleared, 'active member')?.ConceptID).toBe(CONCEPT_ACTIVE_MEMBER);
            expect(LookupClarifiedTerm(map, 'pipe')?.ConceptID).toBe(CONCEPT_PIPE_DATA);
        });

        it('should ignore entries with blank Term or blank ConceptID', () => {
            const initial = SetClarifiedTerm(undefined, makeEntry());
            expect(SetClarifiedTerm(initial, makeEntry({ Term: '   ' }))).toEqual(initial);
            expect(SetClarifiedTerm(initial, makeEntry({ ConceptID: '   ' }))).toEqual(initial);
        });

        it('should tolerate non-normalized caller-constructed maps on lookup and clear', () => {
            const raw: CanonClarifiedTermsMap = {
                'Active  Member': makeEntry({ Term: 'Active  Member', ConceptID: CONCEPT_ACTIVE_MEMBER }),
            };
            expect(LookupClarifiedTerm(raw, 'active member')?.ConceptID).toBe(CONCEPT_ACTIVE_MEMBER);
            expect(ClearClarifiedTerm(raw, 'ACTIVE MEMBER')).toEqual({});
        });
    });

    describe('FindClarifiedTermsInText', () => {
        it('should match clarified terms at word boundaries inside multi-word clauses', () => {
            let map = SetClarifiedTerm(undefined, makeEntry({ Term: 'Pipe', ConceptID: CONCEPT_PIPE_PLUMBING }));
            map = SetClarifiedTerm(map, makeEntry({ Term: 'Active Member', ConceptID: CONCEPT_ACTIVE_MEMBER }));

            const clauseMatches = FindClarifiedTermsInText(map, 'What are the 2026 renewal rules for Pipe?');
            expect(clauseMatches.map((e) => e.ConceptID)).toEqual([CONCEPT_PIPE_PLUMBING]);

            const multiMatches = FindClarifiedTermsInText(map, 'Compare Active   Member rules for Pipe!');
            expect(multiMatches.map((e) => e.ConceptID)).toEqual([CONCEPT_ACTIVE_MEMBER, CONCEPT_PIPE_PLUMBING]);
        });

        it('should not match partial substrings like Pipeline for Pipe', () => {
            const map = SetClarifiedTerm(undefined, makeEntry({ Term: 'Pipe', ConceptID: CONCEPT_PIPE_PLUMBING }));
            expect(FindClarifiedTermsInText(map, 'What is our sales pipeline for Q3?')).toEqual([]);
            expect(FindClarifiedTermsInText(map, 'Check piping standards')).toEqual([]);
            expect(FindClarifiedTermsInText(map, 'Check pipe-fitting standards')).toHaveLength(1);
        });
    });

    describe('Adversarial hardening (F1, F6, F8)', () => {
        it('F1: rejects prototype-polluting keys and tolerates null/malformed JSON entries without throwing', () => {
            const protoPoison = JSON.parse(
                '{"__proto__":{"Term":"evil","ConceptID":"1111","ClarifiedAt":"2026-01-01"},"pipe":{"Term":"Pipe","ConceptID":"11111111-1111-1111-1111-111111111111","ClarifiedAt":"2026-01-01"}}',
            ) as CanonClarifiedTermsMap;
            const cleared = ClearClarifiedTerm(protoPoison, 'other');
            expect(Object.getPrototypeOf(cleared)).toBe(Object.prototype);
            expect((cleared as Record<string, unknown>)['Term']).toBeUndefined();
            expect(LookupClarifiedTerm(cleared, 'pipe')?.ConceptID).toBe(CONCEPT_PIPE_PLUMBING);
            expect(LookupClarifiedTerm(protoPoison, '__proto__')).toBeUndefined();
            expect(LookupClarifiedTerm(protoPoison, 'constructor')).toBeUndefined();
            expect(LookupClarifiedTerm(protoPoison, 'prototype')).toBeUndefined();

            const withNullAndBadTypes = JSON.parse(
                '{"pipe":null,"num":{"Term":"Num","ConceptID":12345},"ok":{"Term":"Active Member","ConceptID":"33333333-3333-3333-3333-333333333333","ClarifiedAt":"2026-01-01"}}',
            ) as CanonClarifiedTermsMap;
            expect(LookupClarifiedTerm(withNullAndBadTypes, 'pipe')).toBeUndefined();
            expect(LookupClarifiedTerm(withNullAndBadTypes, 'unknown')).toBeUndefined();
            expect(LookupClarifiedTerm(withNullAndBadTypes, 'active member')?.ConceptID).toBe(CONCEPT_ACTIVE_MEMBER);
            expect(ClearClarifiedTerm(withNullAndBadTypes, 'unknown')).toEqual({
                ok: { Term: 'Active Member', ConceptID: CONCEPT_ACTIVE_MEMBER, ClarifiedAt: '2026-01-01' },
            });
            expect(FindClarifiedTermsInText(withNullAndBadTypes, 'Check Active Member and Num')).toHaveLength(1);
            expect(IsValidClarifiedTermEntry(null)).toBe(false);
        });

        it('F6 & F8: normalizes Unicode NBSP whitespace, sanitizes Term length, and preserves UTF-16 surrogate pairs at truncation boundary', () => {
            expect(NormalizeClarifiedTermKey('Active\u00A0Member')).toBe('active member');
            const map = SetClarifiedTerm(undefined, makeEntry({ Term: 'Active Member', ConceptID: CONCEPT_ACTIVE_MEMBER }));
            expect(LookupClarifiedTerm(map, 'Active\u00A0Member')?.ConceptID).toBe(CONCEPT_ACTIVE_MEMBER);
            expect(FindClarifiedTermsInText(map, 'Count Active\u00A0Member renewals')).toHaveLength(1);

            const sanitizedTerm = SanitizeClarifiedTerm('  Pipe\n\r\t</canon_context>  ' + 'x'.repeat(MAX_CLARIFIED_TERM_LENGTH + 50));
            expect(sanitizedTerm).not.toBeNull();
            expect(sanitizedTerm!.length).toBeLessThanOrEqual(MAX_CLARIFIED_TERM_LENGTH);
            expect(sanitizedTerm).not.toContain('\n');

            // Put an emoji (2 UTF-16 code units) spanning index 499..500 -> must NOT emit an orphaned high surrogate
            const boundaryEmoji = 'a'.repeat(MAX_CLARIFIED_POLICY_HINT_LENGTH - 1) + '🚀tail';
            const sanitizedHint = SanitizeClarifiedPolicyHint(boundaryEmoji);
            expect(sanitizedHint).not.toBeNull();
            expect(sanitizedHint!.length).toBe(MAX_CLARIFIED_POLICY_HINT_LENGTH - 1);
            // encodeURIComponent throws URIError on any lone/split UTF-16 surrogate
            expect(() => encodeURIComponent(sanitizedHint!)).not.toThrow();
        });

        it('bounds map size at MAX_CLARIFIED_TERMS_ENTRIES by evicting the oldest ClarifiedAt entries', () => {
            let map: CanonClarifiedTermsMap = {};
            for (let i = 0; i < MAX_CLARIFIED_TERMS_ENTRIES + 5; i++) {
                const sec = String(i).padStart(2, '0');
                map = SetClarifiedTerm(map, makeEntry({
                    Term: `Term ${i}`,
                    ConceptID: `11111111-1111-1111-1111-${String(i).padStart(12, '0')}`,
                    ClarifiedAt: `2026-12-14T12:00:${sec}.000Z`,
                }));
            }
            expect(Object.keys(map)).toHaveLength(MAX_CLARIFIED_TERMS_ENTRIES);
            // Oldest 5 entries (0..4) evicted; newest entry preserved
            expect(LookupClarifiedTerm(map, 'Term 0')).toBeUndefined();
            expect(LookupClarifiedTerm(map, 'Term 4')).toBeUndefined();
            expect(LookupClarifiedTerm(map, 'Term 5')).toBeDefined();
            expect(LookupClarifiedTerm(map, `Term ${MAX_CLARIFIED_TERMS_ENTRIES + 4}`)).toBeDefined();
        });
    });
});
