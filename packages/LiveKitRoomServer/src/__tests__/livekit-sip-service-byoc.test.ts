/**
 * LiveKitSipService — bring-your-own-carrier additions: E.164 validation on every number, BYO outbound trunks with
 * carrier presets, dispatch-rule / trunk cleanup, and credential masking (SIP digest passwords never reach logs,
 * results or error messages).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { logStatus } = vi.hoisted(() => ({ logStatus: vi.fn() }));
vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return { ...actual, LogStatus: logStatus };
});

import {
  DescribeOutboundTrunkWarnings,
  IsValidSipE164,
  LiveKitSipService,
  MaskSipCredential,
  MaskSipNumber,
  NormalizeSipAddress,
  RedactSipSecrets,
  SIP_CARRIER_PRESETS,
  SipConfigurationError,
  type SipClientLike,
} from '../livekit-sip-service';

const CONFIG = { ServerUrl: 'wss://test.livekit.cloud', ApiKey: 'devkey', ApiSecret: 'devsecretdevsecretdevsecret123456' };
const SIP_PASSWORD = 'sip-digest-p@ssw0rd-very-secret';
const SIP_USER = 'mj-trunk-user';

type OutboundTrunkRow = { sipTrunkId: string; name: string; numbers: string[]; address: string; authUsername: string; authPassword: string };

/** A fake SIP client. Cast: only the methods the service calls are modelled. */
function fakeSip(over: Partial<Record<keyof SipClientLike, unknown>> = {}, outbound: OutboundTrunkRow[] = []): SipClientLike {
  return {
    createSipParticipant: vi.fn(async () => ({})),
    listSipInboundTrunk: vi.fn(async () => []),
    listSipOutboundTrunk: vi.fn(async () => outbound),
    createSipInboundTrunk: vi.fn(async (name: string, numbers: string[]) => ({ sipTrunkId: 'ST_in', name, numbers })),
    createSipOutboundTrunk: vi.fn(async (name: string, address: string, numbers: string[]) => ({ sipTrunkId: 'ST_out_new', name, address, numbers })),
    deleteSipTrunk: vi.fn(async () => ({})),
    listSipDispatchRule: vi.fn(async () => []),
    createSipDispatchRule: vi.fn(async () => ({ sipDispatchRuleId: 'SDR_new' })),
    deleteSipDispatchRule: vi.fn(async () => ({})),
    ...over,
  } as unknown as SipClientLike;
}

const allLogged = () => logStatus.mock.calls.map((c) => c.join(' ')).join('\n');

describe('LiveKitSipService — BYO carriers', () => {
  beforeEach(() => vi.clearAllMocks());

  describe('E.164 validation', () => {
    it.each(['4155550123', '+0123456789', '+1 415 555 0123', 'sip:alice@example.com', ''])('refuses to dial %j without calling LiveKit', async (number) => {
      const sip = fakeSip();
      await expect(new LiveKitSipService(CONFIG, sip).DialIntoRoom({ RoomName: 'r', TrunkID: 't', Number: number, ParticipantIdentity: 'i' })).rejects.toBeInstanceOf(SipConfigurationError);
      expect(sip.createSipParticipant).not.toHaveBeenCalled();
    });

    it('validates a supplied caller ID but allows it to be blank (trunk default)', async () => {
      const sip = fakeSip();
      const service = new LiveKitSipService(CONFIG, sip);
      await expect(service.DialIntoRoom({ RoomName: 'r', TrunkID: 't', Number: '+14155550123', ParticipantIdentity: 'i', FromNumber: '800-555' })).rejects.toThrow(/FromNumber must be an E\.164/);
      await service.DialIntoRoom({ RoomName: 'r', TrunkID: 't', Number: '+14155550123', ParticipantIdentity: 'i', FromNumber: '  ' });
      expect(sip.createSipParticipant).toHaveBeenCalledTimes(1);
    });

    it('masks the rejected number in the error', async () => {
      const error = await new LiveKitSipService(CONFIG, fakeSip()).DialIntoRoom({ RoomName: 'r', TrunkID: 't', Number: '4155550123', ParticipantIdentity: 'i' }).catch((e: Error) => e);
      expect((error as Error).message).toContain('******0123');
      expect((error as Error).message).not.toContain('4155550123');
    });

    it('validates inbound routing numbers', async () => {
      const sip = fakeSip();
      await expect(new LiveKitSipService(CONFIG, sip).EnsureInboundRouting({ Numbers: ['+14155550123', '555'], RoomPrefix: 'call-' })).rejects.toThrow('Numbers[1]');
      await expect(new LiveKitSipService(CONFIG, sip).EnsureInboundRouting({ Numbers: [], RoomPrefix: 'call-' })).rejects.toThrow('at least one');
      expect(sip.createSipInboundTrunk).not.toHaveBeenCalled();
    });
  });

  describe('EnsureOutboundTrunk', () => {
    const telnyx = { Carrier: 'telnyx' as const, Address: 'sip:sip.telnyx.com', Numbers: ['+18005550100'], AuthUsername: SIP_USER, AuthPassword: SIP_PASSWORD };

    it('creates a Telnyx trunk with digest auth, the preset transport, and a normalized address', async () => {
      const sip = fakeSip();
      const result = await new LiveKitSipService(CONFIG, sip).EnsureOutboundTrunk(telnyx);
      expect(result).toEqual({ TrunkID: 'ST_out_new', Created: true, Warnings: [] });
      expect(sip.createSipOutboundTrunk).toHaveBeenCalledWith(
        'MemberJunction Telnyx Elastic SIP (credential connection)',
        'sip.telnyx.com',
        ['+18005550100'],
        expect.objectContaining({ transport: 0, authUsername: SIP_USER, authPassword: SIP_PASSWORD }),
      );
    });

    it('maps an explicit transport and destination country', async () => {
      const sip = fakeSip();
      await new LiveKitSipService(CONFIG, sip).EnsureOutboundTrunk({ ...telnyx, Transport: 'tls', DestinationCountry: 'US', Name: 'Primary' });
      expect(vi.mocked(sip.createSipOutboundTrunk).mock.calls[0][0]).toBe('Primary');
      expect(vi.mocked(sip.createSipOutboundTrunk).mock.calls[0][3]).toMatchObject({ transport: 3, destinationCountry: 'US' });
    });

    it('reuses an existing trunk to the same address that covers the numbers (idempotent)', async () => {
      const existing: OutboundTrunkRow = { sipTrunkId: 'ST_have', name: 'x', numbers: ['+18005550100', '+18005550101'], address: 'SIP.TELNYX.COM', authUsername: SIP_USER, authPassword: SIP_PASSWORD };
      const sip = fakeSip({}, [existing]);
      const result = await new LiveKitSipService(CONFIG, sip).EnsureOutboundTrunk(telnyx);
      expect(result).toMatchObject({ TrunkID: 'ST_have', Created: false });
      expect(sip.createSipOutboundTrunk).not.toHaveBeenCalled();
    });

    it('warns (never fails) when the address does not look like the carrier, or auth is missing', async () => {
      const result = await new LiveKitSipService(CONFIG, fakeSip()).EnsureOutboundTrunk({ Carrier: 'signalwire', Address: 'sbc.example.net:5061', Numbers: ['+18005550100'] });
      expect(result.Created).toBe(true);
      expect(result.Warnings).toHaveLength(2);
      expect(result.Warnings[0]).toContain('<space>.sip.signalwire.com');
    });

    it('accepts a customer SBC with no warnings', async () => {
      const result = await new LiveKitSipService(CONFIG, fakeSip()).EnsureOutboundTrunk({ Carrier: 'custom', Address: '203.0.113.10:5060', Numbers: ['+442071838750'] });
      expect(result.Warnings).toEqual([]);
    });

    it.each(['https://sip.telnyx.com', 'user@sip.telnyx.com', 'sip.telnyx.com/path', '', 'two words'])('rejects address %j before calling LiveKit', async (address) => {
      const sip = fakeSip();
      await expect(new LiveKitSipService(CONFIG, sip).EnsureOutboundTrunk({ ...telnyx, Address: address })).rejects.toBeInstanceOf(SipConfigurationError);
      expect(sip.listSipOutboundTrunk).not.toHaveBeenCalled();
    });

    it('never logs the digest credentials', async () => {
      await new LiveKitSipService(CONFIG, fakeSip()).EnsureOutboundTrunk(telnyx);
      expect(allLogged()).toContain('digest auth: [set]');
      expect(allLogged()).not.toContain(SIP_PASSWORD);
      expect(allLogged()).not.toContain(SIP_USER);
    });

    it('redacts credentials and the API secret from SDK errors', async () => {
      const sip = fakeSip({
        createSipOutboundTrunk: vi.fn(async () => Promise.reject(new Error(`twirp invalid_argument: auth ${SIP_USER}:${SIP_PASSWORD} secret=${CONFIG.ApiSecret}`))),
      });
      const error = await new LiveKitSipService(CONFIG, sip).EnsureOutboundTrunk(telnyx).catch((e: Error) => e);
      const message = (error as Error).message;
      expect(message).toContain('twirp invalid_argument');
      for (const secret of [SIP_PASSWORD, SIP_USER, CONFIG.ApiSecret]) {
        expect(message).not.toContain(secret);
      }
      expect((error as Error & { cause?: unknown }).cause).toBeUndefined();
    });

    it.each([
      ['ListOutboundTrunkDetails', 'listSipOutboundTrunk', (svc: LiveKitSipService) => svc.ListOutboundTrunkDetails()],
      ['EnsureOutboundTrunk (existing-trunk lookup)', 'listSipOutboundTrunk', (svc: LiveKitSipService) => svc.EnsureOutboundTrunk(telnyx)],
      ['DialIntoRoom', 'createSipParticipant', (svc: LiveKitSipService) => svc.DialIntoRoom({ RoomName: 'r', TrunkID: 't', Number: '+14155550123', ParticipantIdentity: 'i' })],
      ['DeleteTrunk', 'deleteSipTrunk', (svc: LiveKitSipService) => svc.DeleteTrunk('ST_old')],
      ['DeleteDispatchRule', 'deleteSipDispatchRule', (svc: LiveKitSipService) => svc.DeleteDispatchRule('SDR_old')],
      ['ListInboundTrunks', 'listSipInboundTrunk', (svc: LiveKitSipService) => svc.ListInboundTrunks()],
      ['ListDispatchRules', 'listSipDispatchRule', (svc: LiveKitSipService) => svc.ListDispatchRules()],
    ] as const)('redacts the API secret from %s SDK errors', async (_label, method, run) => {
      const sip = fakeSip({ [method]: vi.fn(async () => Promise.reject(new Error(`twirp unauthenticated: bad token signed with ${CONFIG.ApiSecret}`))) });
      const error = await run(new LiveKitSipService(CONFIG, sip)).then(
        () => null,
        (e: Error) => e,
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('twirp unauthenticated');
      expect((error as Error).message).not.toContain(CONFIG.ApiSecret);
      expect((error as Error).stack ?? '').not.toContain(CONFIG.ApiSecret);
    });

    it('redacts inbound-trunk digest credentials from SDK errors too', async () => {
      const sip = fakeSip({ createSipInboundTrunk: vi.fn(async () => Promise.reject(new Error(`rejected password ${SIP_PASSWORD}`))) });
      const error = await new LiveKitSipService(CONFIG, sip)
        .EnsureInboundRouting({ Numbers: ['+18005550100'], RoomPrefix: 'call-', AuthUsername: SIP_USER, AuthPassword: SIP_PASSWORD })
        .catch((e: Error) => e);
      expect((error as Error).message).toBe('rejected password [REDACTED]');
    });
  });

  describe('listing and cleanup', () => {
    it('summarises outbound trunks without exposing credentials', async () => {
      const sip = fakeSip({}, [
        { sipTrunkId: 'ST_a', name: 'a', numbers: ['+1'], address: 'sip.telnyx.com', authUsername: SIP_USER, authPassword: SIP_PASSWORD },
        { sipTrunkId: 'ST_b', name: 'b', numbers: [], address: '203.0.113.10', authUsername: '', authPassword: '' },
      ]);
      const details = await new LiveKitSipService(CONFIG, sip).ListOutboundTrunkDetails();
      expect(details).toEqual([
        { TrunkID: 'ST_a', Name: 'a', Numbers: ['+1'], Address: 'sip.telnyx.com', UsesDigestAuth: true },
        { TrunkID: 'ST_b', Name: 'b', Numbers: [], Address: '203.0.113.10', UsesDigestAuth: false },
      ]);
      expect(JSON.stringify(details)).not.toContain(SIP_PASSWORD);
    });

    it('summarises dispatch rules of each kind, optionally per trunk', async () => {
      const sip = fakeSip({
        listSipDispatchRule: vi.fn(async () => [
          { sipDispatchRuleId: 'SDR_1', name: 'calls', trunkIds: ['ST_in'], rule: { rule: { case: 'dispatchRuleIndividual', value: { roomPrefix: 'call-' } } } },
          { sipDispatchRuleId: 'SDR_2', name: 'meet', trunkIds: [], rule: { rule: { case: 'dispatchRuleDirect', value: { roomName: 'all-hands' } } } },
          { sipDispatchRuleId: 'SDR_3', name: 'odd', trunkIds: [], rule: undefined },
        ]),
      });
      const rules = await new LiveKitSipService(CONFIG, sip).ListDispatchRules('ST_in');
      expect(sip.listSipDispatchRule).toHaveBeenCalledWith({ trunkIds: ['ST_in'] });
      expect(rules.map((r) => [r.DispatchRuleID, r.Kind, r.Room])).toEqual([['SDR_1', 'individual', 'call-'], ['SDR_2', 'direct', 'all-hands'], ['SDR_3', 'other', '']]);
    });

    it('deletes trunks and dispatch rules, refusing blank ids', async () => {
      const sip = fakeSip();
      const service = new LiveKitSipService(CONFIG, sip);
      await service.DeleteTrunk('ST_old');
      await service.DeleteDispatchRule('SDR_old');
      expect(sip.deleteSipTrunk).toHaveBeenCalledWith('ST_old');
      expect(sip.deleteSipDispatchRule).toHaveBeenCalledWith('SDR_old');
      await expect(service.DeleteTrunk(' ')).rejects.toBeInstanceOf(SipConfigurationError);
      await expect(service.DeleteDispatchRule('')).rejects.toBeInstanceOf(SipConfigurationError);
    });
  });

  describe('helpers', () => {
    it('IsValidSipE164', () => {
      expect(IsValidSipE164('+14155550123')).toBe(true);
      expect(IsValidSipE164('14155550123')).toBe(false);
      expect(IsValidSipE164(undefined)).toBe(false);
    });

    it('NormalizeSipAddress strips sip:/sips: and keeps host:port', () => {
      expect(NormalizeSipAddress(' sips:Example.SIP.signalwire.com:5061 ')).toBe('Example.SIP.signalwire.com:5061');
    });

    it('masking never reveals a credential', () => {
      expect(MaskSipCredential(SIP_PASSWORD)).toBe('[set]');
      expect(MaskSipCredential('')).toBe('[not set]');
      expect(MaskSipNumber('+14155550123')).toBe('********0123');
      expect(RedactSipSecrets(`a ${SIP_PASSWORD} b ${SIP_PASSWORD}`, [SIP_PASSWORD, 'ab', undefined])).toBe('a [REDACTED] b [REDACTED]');
    });

    it('presets cover the BYO carriers and only produce warnings', () => {
      expect(Object.keys(SIP_CARRIER_PRESETS).sort()).toEqual(['custom', 'signalwire', 'telnyx', 'twilio-elastic-sip']);
      expect(DescribeOutboundTrunkWarnings(SIP_CARRIER_PRESETS['twilio-elastic-sip'], 'mj-prod.pstn.us1.twilio.com', true)).toEqual([]);
      expect(DescribeOutboundTrunkWarnings(SIP_CARRIER_PRESETS.telnyx, 'sip.telnyx.com:5060', true)).toEqual([]);
    });
  });
});
