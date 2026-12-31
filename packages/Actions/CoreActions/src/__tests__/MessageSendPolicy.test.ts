import { expect, it } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { EvaluateRecipientPolicy, GetMessageSendPolicy, SetMessageSendPolicy } from '../custom/communication/MessageSendPolicy';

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

it('accepts bounded recipient tokens on non-email messaging channels and refuses domain-only rules there', () => {
    expect(EvaluateRecipientPolicy('whatsapp:+14155552671', 'WhatsApp')).toEqual(['whatsapp:+14155552671']);
    expect(EvaluateRecipientPolicy('psid_9876543210', 'Messenger')).toEqual(['psid_9876543210']);
    expect(EvaluateRecipientPolicy('fcm-device-token-abc123', 'Push')).toEqual(['fcm-device-token-abc123']);
    expect(EvaluateRecipientPolicy('two words', 'Push')).toBeNull();
    expect(EvaluateRecipientPolicy('x'.repeat(513), 'Push')).toBeNull();
    expect(EvaluateRecipientPolicy('psid_1', 'Messenger', { AllowedDomains: ['example.org'] })).toBeNull();
    expect(EvaluateRecipientPolicy('psid_1', '')).toBeNull();
});

it('uses a default daily policy when the host installs none, and null still turns sends off', async () => {
    const user = { ID: '00000000-0000-0000-0000-000000000001' } as UserInfo;
    SetMessageSendPolicy(undefined);
    const policy = GetMessageSendPolicy();
    expect(policy).not.toBeNull();
    const hold = await policy!.Reserve({ User: user, Provider: {} as IMetadataProvider, Recipients: Array(100).fill('a@x.org'), MessageType: 'Email' });
    await expect(policy!.Reserve({ User: user, Provider: {} as IMetadataProvider, Recipients: ['a@x.org'], MessageType: 'Email' })).rejects.toThrow(/limit/);
    await hold.Release();
    const next = await policy!.Reserve({ User: user, Provider: {} as IMetadataProvider, Recipients: ['a@x.org'], MessageType: 'Email' });
    await next.Complete();
    SetMessageSendPolicy(null);
    expect(GetMessageSendPolicy()).toBeNull();
    SetMessageSendPolicy(undefined);
});
