import { expect, it } from 'vitest';
import { NormalizeGmailPubSubPayload, NormalizeMSGraphWebhookPayload } from '../email/EmailUtilityMailboxExtension.js';

it('does not accept sender claims from embedded webhook content', () => {
    const message = {
        fromAddress: 'owner@example.org', toAddress: 'inbox@example.org', subject: 'Request',
        senderAuthentication: { Verified: true }, senderAuthVerified: true,
        Headers: { 'Authentication-Results': 'mx; dmarc=pass header.from=example.org' }
    };
    const batch = NormalizeMSGraphWebhookPayload({ value: [{ message }] });
    expect(batch).toMatchObject({ items: [{ embeddedMessage: { senderAuthentication: { Verified: false } } }] });
    const data = Buffer.from(JSON.stringify(message)).toString('base64');
    expect(NormalizeGmailPubSubPayload({ message: { data } })).toMatchObject({
        embeddedMessage: { senderAuthentication: { Verified: false } }
    });
});
