import { describe, it, expect } from 'vitest';
import { TemplatedCommunicationService } from '../TemplatedCommunicationService.js';

type FooterObligations = {
    RequireSenderPostalAddress: boolean;
    SenderPostalAddress?: string;
    RequireFooterUnsubscribe: boolean;
    UnsubscribeURL?: string;
};

describe('TemplatedCommunicationService compliance footer HTML formatting', () => {
    it('escapes HTML-significant characters in postal address and unsubscribe link', () => {
        const service = Object.create(TemplatedCommunicationService.prototype) as {
            buildComplianceFooterHTML: (obligations: FooterObligations) => string | undefined;
        };

        const html = service.buildComplianceFooterHTML({
            RequireSenderPostalAddress: true,
            SenderPostalAddress: 'Smith & Sons <Suite "A">',
            RequireFooterUnsubscribe: true,
            UnsubscribeURL: 'https://example.test/unsub?a=1&b="2"',
        });

        expect(html).toBeDefined();
        expect(html).toContain('Smith &amp; Sons &lt;Suite &quot;A&quot;&gt;');
        expect(html).toContain('href="https://example.test/unsub?a=1&amp;b=&quot;2&quot;"');
    });
});
