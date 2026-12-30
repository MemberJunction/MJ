import { describe, expect, it } from 'vitest';
import {
    EscapeLikeLiteral,
    MergeFieldValue,
    NormalizeEmail,
    NormalizeLinkedInURL,
    NormalizePersonName,
    NormalizeTitle,
    RecordKeysEqual,
    ResolveEffectiveMoveDate,
    ValidateFieldMergePolicy,
} from '../sync/apollo-identity.js';
import { MapMatch } from '../people/ApolloPeopleClient.js';

describe('NormalizeLinkedInURL', () => {
    it('canonicalizes scheme, subdomain, www, query params, fragments, casing, and trailing slashes to /in/<slug>', () => {
        expect(NormalizeLinkedInURL('https://www.linkedin.com/in/Jane-Doe-123/?trk=abc#top')).toBe('/in/jane-doe-123');
        expect(NormalizeLinkedInURL('http://uk.linkedin.com/in/Jane-Doe-123/')).toBe('/in/jane-doe-123');
        expect(NormalizeLinkedInURL('linkedin.com/in/JANE-DOE-123/en')).toBe('/in/jane-doe-123');
        expect(NormalizeLinkedInURL('/in/Jane-Doe-123/')).toBe('/in/jane-doe-123');
        expect(NormalizeLinkedInURL('https://www.linkedin.com/in/jos%C3%A9-garc%C3%ADa/')).toBe('/in/josé-garcía');
    });

    it('rejects non-LinkedIn domains, spoofed subdomains, and non-profile paths', () => {
        expect(NormalizeLinkedInURL('https://www.linkedin.com/company/acme')).toBeNull();
        expect(NormalizeLinkedInURL('https://www.linkedin.com/school/mit')).toBeNull();
        expect(NormalizeLinkedInURL('https://notlinkedin.com/in/jane-doe')).toBeNull();
        expect(NormalizeLinkedInURL('https://linkedin.com.evil.test/in/jane-doe')).toBeNull();
        expect(NormalizeLinkedInURL('   ')).toBeNull();
        expect(NormalizeLinkedInURL(null)).toBeNull();
        expect(NormalizeLinkedInURL(undefined)).toBeNull();
    });
});

describe('NormalizeEmail', () => {
    it('lowercases and trims valid emails and rejects invalid shapes', () => {
        expect(NormalizeEmail('  Jane.Doe@Example.ORG  ')).toBe('jane.doe@example.org');
        expect(NormalizeEmail('no-at-sign')).toBeNull();
        expect(NormalizeEmail('a@@b.com')).toBeNull();
        expect(NormalizeEmail('a@localhost')).toBeNull();
        expect(NormalizeEmail('a@.com')).toBeNull();
        expect(NormalizeEmail('a b@example.com')).toBeNull();
        expect(NormalizeEmail('')).toBeNull();
    });
});

describe('NormalizePersonName, NormalizeTitle, RecordKeysEqual', () => {
    it('normalizes names and titles consistently', () => {
        expect(NormalizePersonName('  Jane  ', '  Van   Der   Berg ')).toEqual({
            FirstName: 'jane',
            LastName: 'van der berg',
        });
        expect(NormalizePersonName('Jane', '')).toBeNull();
        expect(NormalizeTitle('  VP   of  Technology ')).toBe('vp of technology');
    });

    it('compares UUIDs case-insensitively, preserves case-sensitive non-UUID string keys, and handles numbers and nulls', () => {
        expect(RecordKeysEqual('6F9619FF-8B86-D011-B42D-00C04FC964FF', '6f9619ff-8b86-d011-b42d-00c04fc964ff')).toBe(true);
        expect(RecordKeysEqual('PersonA', 'persona')).toBe(false);
        expect(RecordKeysEqual('PersonA', 'PersonA')).toBe(true);
        expect(RecordKeysEqual(42, 42)).toBe(true);
        expect(RecordKeysEqual(42, 43)).toBe(false);
        expect(RecordKeysEqual(null, null)).toBe(true);
        expect(RecordKeysEqual('a', null)).toBe(false);
    });

    it('rejects unrecognized FieldMergePolicy values instead of falling through to OverwriteAll', () => {
        expect(() => ValidateFieldMergePolicy('fillEmptyOnly')).toThrow(/Invalid FieldMergePolicy/);
        expect(() => MergeFieldValue('Keep', 'New', 'invalidPolicy' as 'FillEmptyOnly')).toThrow(/Invalid FieldMergePolicy/);
    });
});

describe('MergeFieldValue', () => {
    it('FillEmptyOnly fills empty fields and preserves manual overrides', () => {
        expect(MergeFieldValue(null, 'Austin', 'FillEmptyOnly')).toEqual({ Changed: true, NextValue: 'Austin' });
        expect(MergeFieldValue('  ', 'Austin', 'FillEmptyOnly')).toEqual({ Changed: true, NextValue: 'Austin' });
        expect(MergeFieldValue('Manual City', 'Austin', 'FillEmptyOnly')).toEqual({
            Changed: false,
            NextValue: 'Manual City',
        });
        expect(MergeFieldValue(null, '', 'FillEmptyOnly')).toEqual({ Changed: false, NextValue: null });
    });

    it('OverwriteNonEmpty updates changed values and is an idempotent no-op when equal', () => {
        expect(MergeFieldValue('Old', 'New', 'OverwriteNonEmpty')).toEqual({ Changed: true, NextValue: 'New' });
        expect(MergeFieldValue('Same', '  Same  ', 'OverwriteNonEmpty')).toEqual({ Changed: false, NextValue: 'Same' });
        expect(MergeFieldValue('Keep', null, 'OverwriteNonEmpty')).toEqual({ Changed: false, NextValue: 'Keep' });
        expect(
            MergeFieldValue(
                'https://linkedin.com/in/Jane-Doe/',
                'https://www.linkedin.com/in/jane-doe?trk=1',
                'OverwriteNonEmpty',
                NormalizeLinkedInURL,
            ),
        ).toEqual({ Changed: false, NextValue: 'https://linkedin.com/in/Jane-Doe/' });
    });

    it('OverwriteAll can clear values to null and stays idempotent when unchanged', () => {
        expect(MergeFieldValue('Existing', null, 'OverwriteAll')).toEqual({ Changed: true, NextValue: null });
        expect(MergeFieldValue(null, null, 'OverwriteAll')).toEqual({ Changed: false, NextValue: null });
    });
});

describe('ResolveEffectiveMoveDate and EscapeLikeLiteral', () => {
    it('prefers Apollo current role StartDate and falls back to observedAt', () => {
        const observed = new Date('2026-06-15T00:00:00.000Z');
        const withStart = {
            ...MapMatch(null, 'k', false),
            Matched: true,
            Employment: [
                {
                    OrganizationName: 'Org B',
                    ApolloOrganizationID: 'o-b',
                    OrganizationDomain: null,
                    Title: 'CTO',
                    StartDate: '2026-05-01',
                    EndDate: null,
                    IsCurrent: true,
                },
            ],
        };
        expect(ResolveEffectiveMoveDate(withStart, observed).toISOString()).toBe('2026-05-01T00:00:00.000Z');
        expect(ResolveEffectiveMoveDate({ ...withStart, Employment: [] }, observed)).toBe(observed);
    });

    it('escapes SQL quotes and LIKE wildcards safely', () => {
        expect(EscapeLikeLiteral("o'reilly_50%[test]!")).toBe("o''reilly!_50!%![test]!!");
    });
});
