import { describe, expect, it } from 'vitest';
import { MissingPublisherFields, ParseTeamsPublisherDetails } from '../custom/MessagingBots/teams-publisher-details';

const FULL = { PublisherName: 'Example Org', WebsiteURL: 'https://example.org', PrivacyURL: 'https://example.org/privacy', TermsURL: 'https://example.org/terms' };

describe('ParseTeamsPublisherDetails', () => {
    it('reads the JSON setting', () => {
        expect(ParseTeamsPublisherDetails(JSON.stringify({ ...FULL, DefaultTenantID: null }))).toEqual({ ...FULL, DefaultTenantID: null });
    });
    it('returns null for no value, bad JSON or a non-object', () => {
        expect(ParseTeamsPublisherDetails(undefined)).toBeNull();
        expect(ParseTeamsPublisherDetails('{oops')).toBeNull();
        expect(ParseTeamsPublisherDetails('[1,2]')).toBeNull();
    });
});

describe('MissingPublisherFields', () => {
    it('names the empty required fields', () => {
        expect(MissingPublisherFields(null)).toEqual(['PublisherName', 'WebsiteURL', 'PrivacyURL', 'TermsURL']);
        expect(MissingPublisherFields({ ...FULL, TermsURL: '  ' })).toEqual(['TermsURL']);
        expect(MissingPublisherFields(FULL)).toEqual([]);
    });
});
