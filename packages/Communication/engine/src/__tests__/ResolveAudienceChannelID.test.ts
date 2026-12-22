import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { CommunicationEngineBase } from '@memberjunction/communication-types';
import { CommunicationEngine } from '../Engine';
import { ResolveAudienceChannelID } from '../SendToAudience';

const USER = { ID: 'u-1' } as UserInfo;
const EMAIL = '11111111-1111-4111-8111-111111111111';
const SMS = '22222222-2222-4222-8222-222222222222';
const PROVIDER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROVIDER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('ResolveAudienceChannelID', () => {
  let configSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    configSpy = vi.spyOn(CommunicationEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(CommunicationEngineBase.Instance, 'BaseMessageTypes', 'get').mockReturnValue([
      { ID: SMS, Type: 'SMS' } as never,
      { ID: EMAIL, Type: 'Email' } as never,
    ]);
    vi.spyOn(CommunicationEngineBase.Instance, 'ProviderMessageTypes', 'get').mockReturnValue([
      { Name: 'Standard', CommunicationProviderID: PROVIDER_A, CommunicationBaseMessageTypeID: EMAIL } as never,
      { Name: 'Standard', CommunicationProviderID: PROVIDER_B, CommunicationBaseMessageTypeID: SMS } as never,
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns an explicit ChannelID without loading the engine', async () => {
    expect(await ResolveAudienceChannelID({ ChannelID: 'chan-x', ContextUser: USER })).toBe('chan-x');
    expect(configSpy).not.toHaveBeenCalled();
  });

  it('resolves the base type of a named provider message type from the engine cache', async () => {
    const provider = {} as never;
    const channel = await ResolveAudienceChannelID({ ProviderMessageTypeName: ' standard ', ContextUser: USER, Provider: provider });
    expect(channel).toBe(EMAIL);
    expect(configSpy).toHaveBeenCalledWith(false, USER, provider);
  });

  it('uses ProviderID to choose between providers that share a message type name', async () => {
    const channel = await ResolveAudienceChannelID({
      ProviderMessageTypeName: 'Standard',
      ProviderID: PROVIDER_B.toUpperCase(),
      ContextUser: USER,
    });
    expect(channel).toBe(SMS);
  });

  it('falls back to the Email base type when the name is unknown or absent', async () => {
    expect(await ResolveAudienceChannelID({ ProviderMessageTypeName: 'Nope', ContextUser: USER })).toBe(EMAIL);
    expect(await ResolveAudienceChannelID({ ContextUser: USER })).toBe(EMAIL);
  });

  it('returns undefined when there is no Email base type either', async () => {
    vi.spyOn(CommunicationEngineBase.Instance, 'BaseMessageTypes', 'get').mockReturnValue([{ ID: SMS, Type: 'SMS' } as never]);
    expect(await ResolveAudienceChannelID({ ContextUser: USER })).toBeUndefined();
  });
});
