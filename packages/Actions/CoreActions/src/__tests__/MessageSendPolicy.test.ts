import { expect, it } from 'vitest';
import { EvaluateRecipientPolicy } from '../custom/communication/MessageSendPolicy';

it('checks every normalized recipient against both restrictions', () => {
    const rules = { AllowedDomains: ['example.org'], AllowedRecipients: ['a@example.org', 'b@example.org', 'c@other.org'] };
    expect(EvaluateRecipientPolicy(' A@example.org; b@example.org', 'Email', rules)).toEqual(['a@example.org', 'b@example.org']);
    expect(EvaluateRecipientPolicy('"Smith, Alice" <a@example.org>, Bob <B@example.org>', 'Email', rules))
        .toEqual(['a@example.org', 'b@example.org']);
    for (const address of ['c@other.org', 'd@example.org', 'a@example.org.evil']) {
        expect(EvaluateRecipientPolicy('a@example.org,' + address, 'Email', rules)).toBeNull();
    }
});

it.each(['', 'a@x.org,', 'a@b@x.org', 'a..b@x.org', 'a@-x.org', 'a@x.org\r\nBcc: b@x.org', 'a@x.org b@x.org', '"Unclosed <a@x.org>', 'a@x.org <b@x.org>'])(
    'rejects malformed mail without partial delivery (%s)', value => {
        expect(EvaluateRecipientPolicy(value, 'Email')).toBeNull();
    });

it('keeps duplicate delivery units and validates phone numbers separately', () => {
    expect(EvaluateRecipientPolicy('+12025550123,+12025550123', 'SMS')).toHaveLength(2);
    expect(EvaluateRecipientPolicy('a@x.org', 'SMS')).toBeNull();
    expect(EvaluateRecipientPolicy('+12025550123', 'SMS', { AllowedDomains: ['example.org'] })).toBeNull();
});

it('accepts non-email/non-SMS messaging channels (WhatsApp, Messenger, Push, Slack, Teams) without domain allowlists', () => {
    expect(EvaluateRecipientPolicy('whatsapp:+14155552671', 'WhatsApp')).toEqual(['whatsapp:+14155552671']);
    expect(EvaluateRecipientPolicy('psid_9876543210', 'Messenger')).toEqual(['psid_9876543210']);
    expect(EvaluateRecipientPolicy('fcm-device-token-abc123', 'Push')).toEqual(['fcm-device-token-abc123']);
    expect(EvaluateRecipientPolicy('C01234567', 'Slack')).toEqual(['C01234567']);
    expect(EvaluateRecipientPolicy('channel:teams-1', 'Teams', { AllowedDomains: ['example.org'] })).toBeNull();
    expect(EvaluateRecipientPolicy('bad space token', 'Slack')).toBeNull();
});
