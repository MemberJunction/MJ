import { describe, it, expect } from 'vitest';
import { BuildSMSProviderChain, ResolveSMSProviderChoice, type SMSProviderInfo } from '../sms-provider-resolution';

describe('ResolveSMSProviderChoice', () => {
  it('prefers the host list, then host single, env list, env single, then the legacy default', () => {
    const all = { HostList: ['Telnyx', 'Twilio'], HostSingle: 'SignalWire', EnvList: 'A,B', EnvSingle: 'C' };
    expect(ResolveSMSProviderChoice(all)).toMatchObject({ Names: ['Telnyx', 'Twilio'], Explicit: true });
    expect(ResolveSMSProviderChoice({ ...all, HostList: [] })).toMatchObject({ Names: ['SignalWire'], Setting: 'mj.config.cjs notifications.smsProvider' });
    expect(ResolveSMSProviderChoice({ ...all, HostList: null, HostSingle: ' ' })).toMatchObject({ Names: ['A', 'B'], Setting: 'NOTIFICATION_SMS_PROVIDERS' });
    expect(ResolveSMSProviderChoice({ EnvList: ' , ', EnvSingle: 'C' })).toMatchObject({ Names: ['C'], Setting: 'NOTIFICATION_SMS_PROVIDER' });
    expect(ResolveSMSProviderChoice({})).toMatchObject({ Names: ['Twilio'], Explicit: false });
  });

  it('trims and de-duplicates names case-insensitively, keeping the first spelling', () => {
    expect(ResolveSMSProviderChoice({ EnvList: ' Telnyx,telnyx , Twilio,,TELNYX' }).Names).toEqual(['Telnyx', 'Twilio']);
  });
});

describe('BuildSMSProviderChain', () => {
  const SMS = '11111111-2222-3333-4444-555555555555';
  const providers: SMSProviderInfo[] = [
    { Name: 'Twilio' },
    { Name: 'SignalWire', Status: 'Active', MessageTypes: [{ Name: 'Standard SMS', CommunicationBaseMessageTypeID: SMS }] },
    { Name: 'Telnyx', Status: 'Active', MessageTypes: [{ Name: 'Telnyx SMS', CommunicationBaseMessageTypeID: SMS.toLowerCase() }] },
    { Name: 'Bandwidth', Status: 'Inactive', MessageTypes: [{ Name: 'Standard SMS', CommunicationBaseMessageTypeID: SMS }] },
    { Name: 'SendGrid', Status: 'Active', MessageTypes: [{ Name: 'Email', CommunicationBaseMessageTypeID: 'email' }] },
  ];

  it('default: Twilio first, then active SMS-capable providers alphabetically, each with its SMS message type', () => {
    const { Chain, Unknown } = BuildSMSProviderChain(ResolveSMSProviderChoice({}), providers, 'Standard SMS', SMS.toUpperCase());
    expect(Chain).toEqual([
      { ProviderName: 'Twilio', MessageTypeName: 'Standard SMS' },
      { ProviderName: 'SignalWire', MessageTypeName: 'Standard SMS' },
      { ProviderName: 'Telnyx', MessageTypeName: 'Telnyx SMS' },
    ]);
    expect(Unknown).toEqual([]);
  });

  it('default without Twilio uses the SMS-capable providers; with none at all it reports Twilio unknown', () => {
    expect(BuildSMSProviderChain(ResolveSMSProviderChoice({}), providers.slice(1), 'Standard SMS', SMS).Chain.map((c) => c.ProviderName)).toEqual(['SignalWire', 'Telnyx']);
    expect(BuildSMSProviderChain(ResolveSMSProviderChoice({}), [{ Name: 'SendGrid' }], 'Standard SMS', SMS)).toEqual({ Chain: [], Unknown: ['Twilio'] });
  });

  it('explicit: exactly the configured names in order, using canonical provider names', () => {
    const choice = ResolveSMSProviderChoice({ HostList: ['telnyx', 'Vonage', 'twilio'] });
    const { Chain, Unknown } = BuildSMSProviderChain(choice, providers, 'Standard SMS', SMS);
    expect(Chain.map((c) => c.ProviderName)).toEqual(['Telnyx', 'Twilio']);
    expect(Unknown).toEqual(['Vonage']);
  });

  it('explicit lists may name an inactive provider (the operator asked for it)', () => {
    const { Chain } = BuildSMSProviderChain(ResolveSMSProviderChoice({ HostSingle: 'Bandwidth' }), providers, 'Standard SMS', SMS);
    expect(Chain).toEqual([{ ProviderName: 'Bandwidth', MessageTypeName: 'Standard SMS' }]);
  });

  it('works without an SMS base type id', () => {
    const { Chain } = BuildSMSProviderChain(ResolveSMSProviderChoice({}), providers, 'Standard SMS', null);
    expect(Chain.map((c) => c.ProviderName)).toEqual(['Twilio', 'SignalWire']);
  });
});
