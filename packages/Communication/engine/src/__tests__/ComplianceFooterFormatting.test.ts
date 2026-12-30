import { describe, it, expect } from 'vitest';
import { CommunicationSendService } from '../CommunicationSendService.js';
import type { ComplianceObligations } from '../ComplianceGate.js';

describe('CommunicationSendService compliance footer HTML formatting', () => {
    it('escapes HTML-significant characters in postal address and unsubscribe link', () => {
        const service = Object.create(CommunicationSendService.prototype) as {
            buildComplianceFooterHTML: (obligations: ComplianceObligations) => string | undefined;
        };

        const html = service.buildComplianceFooterHTML({
            RequireSenderPostalAddress: true,
            SenderPostalAddress: 'Smith & Sons <Suite "A">',
            RequireFooterUnsubscribe: true,
            UnsubscribeURL: 'https://example.test/unsub?a=1&b="2"',
            RequireOneClickHeader: false,
            AllowClickTracking: false,
            AllowOpenPixel: false,
        } as ComplianceObligations);

        expect(html).toBeDefined();
        expect(html).toContain('Smith &amp; Sons &lt;Suite &quot;A&quot;&gt;');
        expect(html).toContain('href="https://example.test/unsub?a=1&amp;b=&quot;2&quot;"');
    });
});
