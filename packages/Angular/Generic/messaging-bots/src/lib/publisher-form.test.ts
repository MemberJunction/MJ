import { describe, expect, it } from 'vitest';
import { CheckPublisherForm, PublisherFormFrom, ToPublisherDetails, type PublisherFormValues } from './publisher-form';

function values(overrides: Partial<PublisherFormValues> = {}): PublisherFormValues {
    return { PublisherName: 'Example Association', WebsiteURL: 'https://example.org', PrivacyURL: 'https://example.org/privacy', TermsURL: 'https://example.org/terms', DefaultTenantID: '', AccentColor: '', ...overrides };
}

const fields = (v: PublisherFormValues) => CheckPublisherForm(v).map((error) => error.Field);

describe('CheckPublisherForm', () => {
    it('accepts complete values', () => {
        expect(CheckPublisherForm(values())).toEqual([]);
    });

    it('needs a publisher name of at most 32 characters', () => {
        expect(fields(values({ PublisherName: ' ' }))).toEqual(['PublisherName']);
        expect(fields(values({ PublisherName: 'x'.repeat(33) }))).toEqual(['PublisherName']);
    });

    it('needs full https URLs', () => {
        expect(CheckPublisherForm(values({ TermsURL: 'example.org/terms' }))).toEqual([{ Field: 'TermsURL', Message: 'Enter a full URL that starts with https://' }]);
        expect(fields(values({ WebsiteURL: 'http://example.org' }))).toEqual(['WebsiteURL']);
    });

    it('checks the optional tenant and color only when given', () => {
        expect(fields(values({ DefaultTenantID: 'not-a-guid' }))).toEqual(['DefaultTenantID']);
        expect(fields(values({ DefaultTenantID: 'b7d1c0e2-44a8-4f0b-9c61-2e7a5d3f8a10' }))).toEqual([]);
        expect(fields(values({ AccentColor: 'blue' }))).toEqual(['AccentColor']);
        expect(fields(values({ AccentColor: '#0076b6' }))).toEqual([]);
    });
});

describe('ToPublisherDetails', () => {
    it('trims values and stores empty optional values as null', () => {
        expect(ToPublisherDetails(values({ PublisherName: ' Example ', AccentColor: ' ' }))).toEqual({
            PublisherName: 'Example', WebsiteURL: 'https://example.org', PrivacyURL: 'https://example.org/privacy', TermsURL: 'https://example.org/terms', DefaultTenantID: null, AccentColor: null,
        });
    });

    it('round-trips saved details through the form values', () => {
        expect(PublisherFormFrom(null)).toEqual(values({ PublisherName: '', WebsiteURL: '', PrivacyURL: '', TermsURL: '' }));
    });
});
