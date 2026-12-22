import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BaseCommunicationSender,
  CommunicationEngineBase,
  Message,
  type SendingEnvelope,
} from '@memberjunction/communication-types';
import { EntityInfo, FieldPermissionAccess, FieldSecurityError, Metadata, type UserInfo } from '@memberjunction/core';
import {
  BrandKitEngine,
  MJBrandKitAssetEntity,
  MJBrandKitEntity,
  MJBrandKitVersionEntity,
  type ResolvedBrandKit,
} from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { CommunicationSendService } from '../CommunicationSendService';
import { CommunicationEngine } from '../Engine';
import {
  ENTITY,
  IDS,
  InstallCommsEngine,
  type InstalledEngine,
  SeedEndpoint,
  SeedPrincipal,
  SeedSender,
} from './helpers/CommsDispatchHarness';
import { FakeCommsDb } from './helpers/FakeCommsDb';

const PARENT_BRAND_KIT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0001';
const CHILD_BRAND_KIT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0002';
const PARENT_VERSION_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc0001';
const CHILD_VERSION_1_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc0002';
const CHILD_VERSION_2_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc0003';
const PARENT_BRAND_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd0001';
const CHILD_BRAND_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd0002';

function makeResolvedBrandKit(overrides: {
  brandKitId: string;
  brandKitName: string;
  brandId: string;
  brandName: string;
  versionId: string;
  versionNumber: number;
  primaryColor: string;
  accentColor: string;
  borderRadiusPx: number;
  buttonStyle: 'rounded' | 'pill' | 'square';
  density: 'compact' | 'comfortable' | 'spacious';
  toneTraits: string[];
  logoUrl: string;
}): ResolvedBrandKit {
  return {
    Brand: { ID: overrides.brandId, Name: overrides.brandName } as ResolvedBrandKit['Brand'],
    BrandKit: { ID: overrides.brandKitId, Name: overrides.brandKitName, BrandID: overrides.brandId } as ResolvedBrandKit['BrandKit'],
    BrandKitVersion: { ID: overrides.versionId, VersionNumber: overrides.versionNumber } as ResolvedBrandKit['BrandKitVersion'],
    IsPinnedVersion: false,
    VersionNumber: overrides.versionNumber,
    Configuration: {
      Style: {
        Palette: [
          { Name: 'Primary', Value: overrides.primaryColor },
          { Name: 'Accent', Value: overrides.accentColor },
        ],
        Typography: [{ Role: 'Body', FontFamily: 'Plus Jakarta Sans, sans-serif' }],
      },
      EditorialVoice: {
        ToneTraits: overrides.toneTraits,
        VoiceDescription: `${overrides.brandName} editorial voice`,
      },
      WebTokens: {
        BorderRadiusPx: overrides.borderRadiusPx,
        ButtonStyle: overrides.buttonStyle,
        Density: overrides.density,
      },
      NeverInvent: [`Never invent ${overrides.brandName} metrics`],
    },
    Style: {
      Palette: [
        { Name: 'Primary', Value: overrides.primaryColor },
        { Name: 'Accent', Value: overrides.accentColor },
      ],
      Typography: [{ Role: 'Body', FontFamily: 'Plus Jakarta Sans, sans-serif' }],
    },
    Voice: null,
    EditorialVoice: {
      ToneTraits: overrides.toneTraits,
      VoiceDescription: `${overrides.brandName} editorial voice`,
    },
    GenerationPolicy: {
      AllowGeneratedImages: true,
      AllowGeneratedVideo: true,
      AllowSyntheticPeople: false,
      AvoidSubjects: [],
    },
    NeverInvent: [`Never invent ${overrides.brandName} metrics`],
    WebTokens: {
      BorderRadiusPx: overrides.borderRadiusPx,
      ButtonStyle: overrides.buttonStyle,
      Density: overrides.density,
    },
    CanonConceptRefs: [],
    AssetSnapshot: [
      {
        AssetID: `asset-${overrides.versionId}`,
        FileID: `file-${overrides.versionId}`,
        Name: `${overrides.brandName} Mark`,
        AssetType: 'LogoMark',
        IsPrimary: true,
        PublicURL: overrides.logoUrl,
        AltText: `${overrides.brandName} Logo`,
      },
    ],
  };
}

describe('CommunicationSender BrandKit inheritance', () => {
  let db: FakeCommsDb;
  let service: CommunicationSendService;
  let users: InstalledEngine;

  beforeEach(() => {
    db = new FakeCommsDb();
    service = new CommunicationSendService();
    users = InstallCommsEngine(db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('automatically merges BrandKit WebTokens, AssetSnapshot, and EditorialVoice into SenderTemplateContext when CommunicationSender.BrandKitID is linked', async () => {
    SeedSender(db, {
      ID: IDS.Sender,
      BrandKitID: CHILD_BRAND_KIT_ID,
      TemplateContext: JSON.stringify({ FooterText: 'Unsubscribe anytime' }),
    });
    const ep = SeedEndpoint(db, 'alice@example.com');
    SeedPrincipal(db, ep, 'contact-1');

    const childKit = makeResolvedBrandKit({
      brandKitId: CHILD_BRAND_KIT_ID,
      brandKitName: 'Acme Newsletter Kit',
      brandId: CHILD_BRAND_ID,
      brandName: 'Acme Weekly',
      versionId: CHILD_VERSION_1_ID,
      versionNumber: 1,
      primaryColor: '#2563EB',
      accentColor: '#38BDF8',
      borderRadiusPx: 10,
      buttonStyle: 'pill',
      density: 'comfortable',
      toneTraits: ['Crisp', 'Helpful'],
      logoUrl: 'https://cdn.example.com/acme-weekly.svg',
    });

    vi.spyOn(BrandKitEngine.Instance, 'BrandKits', 'get').mockReturnValue([
      { ID: CHILD_BRAND_KIT_ID, CurrentPublishedVersionID: CHILD_VERSION_1_ID } as never,
    ]);
    const resolveSpy = vi.spyOn(BrandKitEngine.Instance, 'ResolveBrandKit').mockResolvedValue(childKit);

    const envelope: SendingEnvelope = {
      SenderID: IDS.Sender,
      ChannelID: IDS.ChannelEmail,
      MessageClass: 'Operational',
    };

    const eligibility = await service.EvaluateEligibility(
      { Envelope: envelope, Recipients: [{ Endpoint: { Address: 'alice@example.com' } }] },
      users.CallerUser,
    );

    expect(resolveSpy).toHaveBeenCalledTimes(1);
    expect(UUIDsEqual(resolveSpy.mock.calls[0][0].brandKitId, CHILD_BRAND_KIT_ID)).toBe(true);
    expect(eligibility.Sendable).toHaveLength(1);
    const senderCtx = eligibility.Sendable[0].SenderTemplateContext!;
    expect(senderCtx['FooterText']).toBe('Unsubscribe anytime');
    expect(senderCtx['LogoURL']).toBe('https://cdn.example.com/acme-weekly.svg');
    expect(senderCtx['PrimaryColor']).toBe('#2563EB');
    expect(senderCtx['AccentColor']).toBe('#38BDF8');
    expect(senderCtx['WebTokens']).toEqual({
      BorderRadiusPx: 10,
      ButtonStyle: 'pill',
      Density: 'comfortable',
    });
    expect(senderCtx['EditorialVoice']).toEqual({
      ToneTraits: ['Crisp', 'Helpful'],
      VoiceDescription: 'Acme Weekly editorial voice',
    });
    expect(senderCtx['AssetSnapshot']).toEqual(childKit.AssetSnapshot);
    expect(senderCtx['BrandKit']).toMatchObject({
      BrandKitID: CHILD_BRAND_KIT_ID,
      BrandKitName: 'Acme Newsletter Kit',
      VersionID: CHILD_VERSION_1_ID,
      VersionNumber: 1,
    });
  });

  it('inherits parent sender BrandKit and overlays child BrandKit and explicit TemplateContext overrides', async () => {
    SeedSender(db, {
      ID: IDS.ParentSender,
      ParentSenderID: null,
      BrandKitID: PARENT_BRAND_KIT_ID,
      TemplateContext: JSON.stringify({ FooterText: 'Acme Inc.', SupportEmail: 'help@acme.test' }),
    });
    SeedSender(db, {
      ID: IDS.Sender,
      ParentSenderID: IDS.ParentSender,
      BrandKitID: CHILD_BRAND_KIT_ID,
      TemplateContext: JSON.stringify({ PrimaryColor: '#111827' }),
    });

    const parentKit = makeResolvedBrandKit({
      brandKitId: PARENT_BRAND_KIT_ID,
      brandKitName: 'Acme Parent Kit',
      brandId: PARENT_BRAND_ID,
      brandName: 'Acme Corp',
      versionId: PARENT_VERSION_ID,
      versionNumber: 3,
      primaryColor: '#0076B6',
      accentColor: '#5CC0ED',
      borderRadiusPx: 8,
      buttonStyle: 'rounded',
      density: 'spacious',
      toneTraits: ['Authoritative'],
      logoUrl: 'https://cdn.example.com/parent-logo.svg',
    });
    const childKit = makeResolvedBrandKit({
      brandKitId: CHILD_BRAND_KIT_ID,
      brandKitName: 'Acme SubBrand Kit',
      brandId: CHILD_BRAND_ID,
      brandName: 'Acme Labs',
      versionId: CHILD_VERSION_1_ID,
      versionNumber: 1,
      primaryColor: '#7C3AED',
      accentColor: '#F472B6',
      borderRadiusPx: 16,
      buttonStyle: 'pill',
      density: 'compact',
      toneTraits: ['Experimental'],
      logoUrl: 'https://cdn.example.com/labs-logo.svg',
    });

    vi.spyOn(BrandKitEngine.Instance, 'BrandKits', 'get').mockReturnValue([
      { ID: PARENT_BRAND_KIT_ID, CurrentPublishedVersionID: PARENT_VERSION_ID } as never,
      { ID: CHILD_BRAND_KIT_ID, CurrentPublishedVersionID: CHILD_VERSION_1_ID } as never,
    ]);
    vi.spyOn(BrandKitEngine.Instance, 'ResolveBrandKit').mockImplementation(async ({ brandKitId }) => {
      if (UUIDsEqual(brandKitId, PARENT_BRAND_KIT_ID)) return parentKit;
      if (UUIDsEqual(brandKitId, CHILD_BRAND_KIT_ID)) return childKit;
      return null;
    });

    const merged = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);

    // Parent TemplateContext retained, Child TemplateContext overrides Child BrandKit PrimaryColor,
    // Child BrandKit overrides Parent BrandKit WebTokens/AssetSnapshot/EditorialVoice
    expect(merged['FooterText']).toBe('Acme Inc.');
    expect(merged['SupportEmail']).toBe('help@acme.test');
    expect(merged['PrimaryColor']).toBe('#111827');
    expect(merged['AccentColor']).toBe('#F472B6');
    expect(merged['LogoURL']).toBe('https://cdn.example.com/labs-logo.svg');
    expect(merged['WebTokens']).toEqual({
      BorderRadiusPx: 16,
      ButtonStyle: 'pill',
      Density: 'compact',
    });
    expect(merged['EditorialVoice']).toEqual({
      ToneTraits: ['Experimental'],
      VoiceDescription: 'Acme Labs editorial voice',
    });
  });

  it('refreshes SenderTemplateContext automatically when BrandKit.CurrentPublishedVersionID advances', async () => {
    SeedSender(db, {
      ID: IDS.Sender,
      BrandKitID: CHILD_BRAND_KIT_ID,
      TemplateContext: null,
    });

    let activeVersionId = CHILD_VERSION_1_ID;
    const v1 = makeResolvedBrandKit({
      brandKitId: CHILD_BRAND_KIT_ID,
      brandKitName: 'Acme Kit',
      brandId: CHILD_BRAND_ID,
      brandName: 'Acme',
      versionId: CHILD_VERSION_1_ID,
      versionNumber: 1,
      primaryColor: '#111111',
      accentColor: '#222222',
      borderRadiusPx: 4,
      buttonStyle: 'square',
      density: 'compact',
      toneTraits: ['Formal'],
      logoUrl: 'https://cdn.example.com/v1.svg',
    });
    const v2 = makeResolvedBrandKit({
      brandKitId: CHILD_BRAND_KIT_ID,
      brandKitName: 'Acme Kit',
      brandId: CHILD_BRAND_ID,
      brandName: 'Acme',
      versionId: CHILD_VERSION_2_ID,
      versionNumber: 2,
      primaryColor: '#999999',
      accentColor: '#AAAAAA',
      borderRadiusPx: 12,
      buttonStyle: 'pill',
      density: 'spacious',
      toneTraits: ['Playful'],
      logoUrl: 'https://cdn.example.com/v2.svg',
    });

    vi.spyOn(BrandKitEngine.Instance, 'BrandKits', 'get').mockImplementation(() => [
      { ID: CHILD_BRAND_KIT_ID, CurrentPublishedVersionID: activeVersionId } as never,
    ]);
    vi.spyOn(BrandKitEngine.Instance, 'ResolveBrandKit').mockImplementation(async () =>
      activeVersionId === CHILD_VERSION_1_ID ? v1 : v2,
    );

    const ctx1 = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(ctx1['PrimaryColor']).toBe('#111111');
    expect((ctx1['BrandKit'] as { VersionNumber: number }).VersionNumber).toBe(1);

    // Publish v2 without manually clearing CommunicationSendService caches
    activeVersionId = CHILD_VERSION_2_ID;
    const ctx2 = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(ctx2['PrimaryColor']).toBe('#999999');
    expect((ctx2['BrandKit'] as { VersionNumber: number }).VersionNumber).toBe(2);
    expect(ctx2['LogoURL']).toBe('https://cdn.example.com/v2.svg');
  });

  it('injects BrandKit Sender metadata into TemplateEngineServer.RenderTemplate when CommunicationEngine.SendSingleMessage renders a template with SenderID', async () => {
    SeedSender(db, {
      ID: IDS.Sender,
      BrandKitID: CHILD_BRAND_KIT_ID,
      TemplateContext: null,
    });

    const resolvedKit = makeResolvedBrandKit({
      brandKitId: CHILD_BRAND_KIT_ID,
      brandKitName: 'Acme Kit',
      brandId: CHILD_BRAND_ID,
      brandName: 'Acme',
      versionId: CHILD_VERSION_1_ID,
      versionNumber: 1,
      primaryColor: '#0076B6',
      accentColor: '#5CC0ED',
      borderRadiusPx: 8,
      buttonStyle: 'rounded',
      density: 'comfortable',
      toneTraits: ['Direct'],
      logoUrl: 'https://cdn.example.com/acme.svg',
    });

    vi.spyOn(BrandKitEngine.Instance, 'BrandKits', 'get').mockReturnValue([
      { ID: CHILD_BRAND_KIT_ID, CurrentPublishedVersionID: CHILD_VERSION_1_ID } as never,
    ]);
    vi.spyOn(BrandKitEngine.Instance, 'ResolveBrandKit').mockResolvedValue(resolvedKit);

    const providerEntity = {
      ID: IDS.Provider,
      Name: 'Test Email Provider',
      MessageTypes: [{ ID: IDS.ProviderMessageType, Name: 'Email', CommunicationBaseMessageTypeID: IDS.ChannelEmail }],
    };
    const fakeProvider = {
      SendSingleMessage: vi.fn().mockResolvedValue({ Success: true, Error: '', ProviderMessageID: 'pm-1' }),
    };

    const base = CommunicationEngineBase.Instance;
    vi.spyOn(base, 'Loaded', 'get').mockReturnValue(true);
    vi.spyOn(base, 'Providers', 'get').mockReturnValue([providerEntity as never]);
    vi.spyOn(base, 'SenderTypes', 'get').mockReturnValue([]);
    vi.spyOn(base, 'StartLog').mockResolvedValue({
      ID: 'log-1',
      Save: vi.fn().mockResolvedValue(true),
      LatestResult: { CompleteMessage: '' },
    } as never);

    vi.spyOn(TemplateEngineServer.Instance, 'Config').mockResolvedValue();
    const renderSpy = vi.spyOn(TemplateEngineServer.Instance, 'RenderTemplate').mockResolvedValue({
      Success: true,
      Output: 'Rendered with BrandKit',
      Message: '',
    });

    vi.spyOn(CommunicationEngine.Instance, 'GetProvider').mockReturnValue(fakeProvider as never);
    vi.spyOn(CommunicationEngine.Instance, 'ResolveSenderTemplateContext').mockImplementation((senderId, user) =>
      service.ResolveSenderTemplateContext(senderId, user ?? users.CallerUser),
    );

    const msg = new Message();
    msg.From = 'news@acme.test';
    msg.To = 'reader@example.com';
    msg.Subject = 'Hello';
    msg.BodyTemplate = {
      GetHighestPriorityContent: (type: string) => (type === 'Text' ? { TemplateText: 'Hi {{Sender.LogoURL}}' } : null),
    } as never;
    msg.ContextData = { SenderID: IDS.Sender, FirstName: 'Alice' };

    const result = await CommunicationEngine.Instance.SendSingleMessage(
      'Test Email Provider',
      'Email',
      msg,
      undefined,
      true,
      undefined,
      users.CallerUser,
    );

    expect(result.Success).toBe(true);
    expect(renderSpy).toHaveBeenCalledTimes(1);
    const passedContext = renderSpy.mock.calls[0][2] as Record<string, unknown>;
    expect(passedContext['FirstName']).toBe('Alice');
    const sender = passedContext['Sender'] as Record<string, unknown>;
    expect(sender['WebTokens']).toEqual(resolvedKit.WebTokens);
    expect(sender['AssetSnapshot']).toEqual(resolvedKit.AssetSnapshot);
    expect(sender['EditorialVoice']).toEqual(resolvedKit.EditorialVoice);
  });

  it('does not invoke BrandKitEngine when CommunicationSender.BrandKitID is null', async () => {
    SeedSender(db, {
      ID: IDS.Sender,
      BrandKitID: null,
      TemplateContext: JSON.stringify({ BrandName: 'Plain Sender' }),
    });
    const resolveSpy = vi.spyOn(BrandKitEngine.Instance, 'ResolveBrandKit');

    const ctx = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(ctx).toEqual({ BrandName: 'Plain Sender' });
  });

  it('does not reuse a privileged sender context for another user', async () => {
    SeedSender(db, { ID: IDS.Sender, TemplateContext: JSON.stringify({ Private: 'restricted' }) });
    await service.ResolveSenderTemplateContext(IDS.Sender, users.SystemUser);
    db.FailRunView(ENTITY.Senders, { Message: 'Access denied' });
    const result = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser).catch(() => ({}));
    expect(result).not.toHaveProperty('Private');
  });

  it('isolates sender, ancestry, and BrandKit context caches across callers and enforces BrandKit entity/field visibility', async () => {
    SeedSender(db, {
      ID: IDS.ParentSender,
      BrandKitID: PARENT_BRAND_KIT_ID,
      TemplateContext: JSON.stringify({ ParentSecret: 'top-secret' }),
    });
    SeedSender(db, {
      ID: IDS.Sender,
      ParentSenderID: IDS.ParentSender,
      BrandKitID: CHILD_BRAND_KIT_ID,
      TemplateContext: JSON.stringify({ ChildSecret: 'child-secret' }),
    });

    const parentKit = makeResolvedBrandKit({
      brandKitId: PARENT_BRAND_KIT_ID,
      brandKitName: 'Parent Kit',
      brandId: PARENT_BRAND_ID,
      brandName: 'Parent Brand',
      versionId: PARENT_VERSION_ID,
      versionNumber: 1,
      primaryColor: '#111111',
      accentColor: '#999999',
      borderRadiusPx: 6,
      buttonStyle: 'rounded',
      density: 'compact',
      toneTraits: ['authoritative'],
      logoUrl: 'https://cdn.example.com/parent.svg',
    });
    const childKit = makeResolvedBrandKit({
      brandKitId: CHILD_BRAND_KIT_ID,
      brandKitName: 'Child Kit',
      brandId: CHILD_BRAND_ID,
      brandName: 'Child Brand',
      versionId: CHILD_VERSION_1_ID,
      versionNumber: 1,
      primaryColor: '#222222',
      accentColor: '#38BDF8',
      borderRadiusPx: 8,
      buttonStyle: 'pill',
      density: 'comfortable',
      toneTraits: ['concise'],
      logoUrl: 'https://cdn.example.com/child.svg',
    });

    vi.spyOn(BrandKitEngine.Instance, 'ResolveBrandKit').mockImplementation(async ({ brandKitId }) => {
      if (UUIDsEqual(brandKitId, PARENT_BRAND_KIT_ID)) return parentKit;
      if (UUIDsEqual(brandKitId, CHILD_BRAND_KIT_ID)) return childKit;
      return null;
    });

    const denyReadForCaller = new Set<string>(['MJ: Brand Kits']);
    const deniedBrandKitFields = new Set<string>(['editorialvoice', 'description']);
    Object.assign(CommunicationEngineBase.Instance.ProviderToUse, {
      EntityByName: (name: string) => ({
        ID: `entity-${name}`,
        Name: name,
        FieldLevelSecurityApplies: name === 'MJ: Brand Kit Versions',
        GetUserPermisions: (u: { ID: string }) => ({
          CanRead: u.ID === users.SystemUser.ID || !denyReadForCaller.has(name),
        }),
        get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
        get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
        GetDeniedReadFields: (u: { ID: string }) =>
          u.ID === users.CallerUser.ID && name === 'MJ: Brand Kit Versions'
            ? deniedBrandKitFields
            : new Set<string>(),
      }),
    });

    const sysCtx = await service.ResolveSenderTemplateContext(IDS.Sender, users.SystemUser);
    expect(sysCtx['PrimaryColor']).toBe('#222222');
    expect((sysCtx['EditorialVoice'] as { ToneTraits?: string[] })?.ToneTraits).toEqual(['concise']);

    // CallerUser cannot read MJ: Brand Kits -> must NOT receive SystemUser's warmed BrandKit context
    const deniedCallerCtx = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(deniedCallerCtx['PrimaryColor']).toBeUndefined();
    expect(deniedCallerCtx['EditorialVoice']).toBeUndefined();
    expect(deniedCallerCtx['WebTokens']).toBeUndefined();

    // Grant MJ: Brand Kits read, but keep FLS denial on EditorialVoice on MJ: Brand Kit Versions
    denyReadForCaller.delete('MJ: Brand Kits');
    service.ClearCache();
    const flsProjectedCtx = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(flsProjectedCtx['PrimaryColor']).toBe('#222222');
    expect(flsProjectedCtx['EditorialVoice']).toBeUndefined();
  });

  it('does not cache incomplete sender template context when BrandKit fails to resolve, and isolates returned clones', async () => {
    SeedSender(db, {
      ID: IDS.Sender,
      BrandKitID: CHILD_BRAND_KIT_ID,
      TemplateContext: JSON.stringify({ FooterText: 'Acme Footer' }),
    });

    const publishedKit = makeResolvedBrandKit({
      brandKitId: CHILD_BRAND_KIT_ID,
      brandKitName: 'Published Kit',
      brandId: CHILD_BRAND_ID,
      brandName: 'Published Brand',
      versionId: CHILD_VERSION_2_ID,
      versionNumber: 2,
      primaryColor: '#059669',
      accentColor: '#34D399',
      borderRadiusPx: 10,
      buttonStyle: 'rounded',
      density: 'comfortable',
      toneTraits: ['warm'],
      logoUrl: 'https://cdn.example.com/published.svg',
    });

    const resolveSpy = vi
      .spyOn(BrandKitEngine.Instance, 'ResolveBrandKit')
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(publishedKit);

    const first = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(first['FooterText']).toBe('Acme Footer');
    expect(first['PrimaryColor']).toBeUndefined();

    // Previously, first result was cached so publishedKit was never picked up on subsequent call
    const second = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(resolveSpy).toHaveBeenCalledTimes(2);
    expect(second['PrimaryColor']).toBe('#059669');

    // Mutating returned object must not pollute cached sender template context
    second['PrimaryColor'] = '#000000';
    (second['WebTokens'] as Record<string, unknown>)['BorderRadiusPx'] = 999;
    const third = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(third['PrimaryColor']).toBe('#059669');
    expect((third['WebTokens'] as Record<string, unknown>)['BorderRadiusPx']).toBe(10);
  });

  it('omits live configuration tokens when Configuration is denied', async () => {
    SeedSender(db, { ID: IDS.Sender, BrandKitID: CHILD_BRAND_KIT_ID });
    Object.assign(CommunicationEngineBase.Instance.ProviderToUse, { EntityByName: (Name: string) => ({ Name, ID: Name, GetUserPermisions: () => ({ CanRead: true }), FieldLevelSecurityApplies: Name === 'MJ: Brand Kits', get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; }, get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; }, GetDeniedReadFields: () => new Set(['configuration']) }) });
    vi.spyOn(BrandKitEngine.Instance, 'BrandKits', 'get').mockReturnValue([{ ID: CHILD_BRAND_KIT_ID, CurrentPublishedVersionID: null, Configuration: JSON.stringify({ WebTokens: { BorderRadiusPx: 10 } }) } as never]);
    const result = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(result).not.toHaveProperty('WebTokens');
    expect(result).not.toHaveProperty('BrandKit.WebTokens');
  });

  it('resolves BrandKit data from the active communication provider rather than crossing provider boundaries via BrandKitEngine singleton', async () => {
    SeedSender(db, { ID: IDS.Sender, BrandKitID: CHILD_BRAND_KIT_ID });

    // Provider A (on BrandKitEngine singleton) holds v1 (#111111)
    const providerA = { InstanceConnectionString: 'provider-a' };
    Object.defineProperty(BrandKitEngine.Instance, 'ProviderToUse', {
      value: providerA,
      configurable: true,
    });
    const singletonV1 = makeResolvedBrandKit({
      brandKitId: CHILD_BRAND_KIT_ID,
      brandKitName: 'Singleton Provider A Kit',
      brandId: CHILD_BRAND_ID,
      brandName: 'Provider A Brand',
      versionId: CHILD_VERSION_1_ID,
      versionNumber: 1,
      primaryColor: '#111111',
      accentColor: '#222222',
      borderRadiusPx: 4,
      buttonStyle: 'square',
      density: 'compact',
      toneTraits: ['Stale'],
      logoUrl: 'https://cdn.example.com/provider-a-v1.svg',
    });
    vi.spyOn(BrandKitEngine.Instance, 'BrandKits', 'get').mockReturnValue([
      { ID: CHILD_BRAND_KIT_ID, CurrentPublishedVersionID: CHILD_VERSION_1_ID } as never,
    ]);
    const singletonResolveSpy = vi.spyOn(BrandKitEngine.Instance, 'ResolveBrandKit').mockResolvedValue(singletonV1);

    try {
      // Provider B (communication provider) holds v2 (#0EA5E9)
      db.Seed('MJ: Brands', {
        ID: CHILD_BRAND_ID,
        Name: 'Provider B Brand',
        Slug: 'provider-b-brand',
        Status: 'Active',
      });
      db.Seed('MJ: Brand Kits', {
        ID: CHILD_BRAND_KIT_ID,
        Name: 'Provider B Kit',
        BrandID: CHILD_BRAND_ID,
        CurrentPublishedVersionID: CHILD_VERSION_2_ID,
        Status: 'Active',
      });
      db.Seed('MJ: Brand Kit Versions', {
        ID: CHILD_VERSION_2_ID,
        BrandKitID: CHILD_BRAND_KIT_ID,
        VersionNumber: 2,
        Status: 'Published',
        Configuration: JSON.stringify({
          Style: {
            Palette: [
              { Name: 'Primary', Value: '#0EA5E9' },
              { Name: 'Accent', Value: '#10B981' },
            ],
            Typography: [{ Role: 'Body', FontFamily: 'Inter, sans-serif' }],
          },
          EditorialVoice: { ToneTraits: ['ProviderB'] },
          WebTokens: { BorderRadiusPx: 14, ButtonStyle: 'pill', Density: 'spacious' },
          NeverInvent: ['Provider B secret'],
        }),
        AssetSnapshot: JSON.stringify([
          {
            AssetID: 'asset-b-2',
            FileID: 'file-b-2',
            Name: 'Provider B Mark',
            AssetType: 'LogoMark',
            IsPrimary: true,
            PublicURL: 'https://cdn.example.com/provider-b-v2.svg',
            AltText: 'Provider B Mark',
          },
        ]),
      });

      const resolvedB = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
      expect(singletonResolveSpy).not.toHaveBeenCalled();
      expect(resolvedB['PrimaryColor']).toBe('#0EA5E9');
      expect(resolvedB['AccentColor']).toBe('#10B981');
      expect(resolvedB['LogoURL']).toBe('https://cdn.example.com/provider-b-v2.svg');
      expect((resolvedB['BrandKit'] as { VersionNumber: number; BrandName: string }).VersionNumber).toBe(2);
      expect((resolvedB['BrandKit'] as { VersionNumber: number; BrandName: string }).BrandName).toBe('Provider B Brand');

      // When communication provider lacks a BrandKit that lives only on another provider's singleton, it must not leak
      const missingKitId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb9999';
      const missingSender = SeedSender(db, {
        ID: '44444444-4444-4444-8444-444444449999',
        BrandKitID: missingKitId,
        IsDefault: false,
        TemplateContext: JSON.stringify({ Tag: 'isolated' }),
      });
      const isolatedCtx = await service.ResolveSenderTemplateContext(String(missingSender.ID), users.CallerUser);
      expect(isolatedCtx).toEqual({ Tag: 'isolated' });
      expect(singletonResolveSpy).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(BrandKitEngine.Instance, 'ProviderToUse', {
        value: undefined,
        configurable: true,
      });
    }
  });

  it('projects live BrandKit Style, NeverInvent, Configuration, and BrandKitAsset Configuration source columns before deriving template fields and honors linked-record RLS', async () => {
    SeedSender(db, { ID: IDS.Sender, BrandKitID: CHILD_BRAND_KIT_ID });
    db.Seed('MJ: Brands', {
      ID: CHILD_BRAND_ID,
      Name: 'Hidden Brand Under RLS',
      Slug: 'hidden-brand',
      Status: 'Active',
    });
    db.Seed('MJ: Brand Kits', {
      ID: CHILD_BRAND_KIT_ID,
      Name: 'Live FLS Kit',
      BrandID: CHILD_BRAND_ID,
      CurrentPublishedVersionID: null,
      Status: 'Active',
      Style: JSON.stringify({
        Palette: [{ Name: 'Primary', Value: '#DC2626' }],
        Typography: [],
      }),
      Configuration: JSON.stringify({
        EditorialVoice: { ToneTraits: ['Candid'] },
        WebTokens: { BorderRadiusPx: 12, ButtonStyle: 'pill', Density: 'spacious' },
      }),
      NeverInvent: JSON.stringify(['Confidential margin']),
    });
    db.Seed('MJ: Brand Kit Assets', {
      ID: '55555555-5555-4555-8555-555555550001',
      BrandKitID: CHILD_BRAND_KIT_ID,
      FileID: 'file-live-1',
      Name: 'Live Logo',
      AssetType: 'LogoMark',
      IsPrimary: true,
      Sequence: 1,
      Configuration: JSON.stringify({
        PublicURL: 'https://cdn.example.com/private-logo.svg',
        AltText: 'Private Alt',
      }),
    });

    const deniedByEntity: Record<string, Set<string>> = {
      'MJ: Brand Kits': new Set(['style', 'neverinvent']),
      'MJ: Brand Kit Assets': new Set(['configuration']),
    };
    const rlsEntities = new Set<string>(['MJ: Brands']);

    const provider = CommunicationEngineBase.Instance.ProviderToUse as unknown as {
      EntityByName?: (name: string) => unknown;
      RunView: (params: { EntityName: string }, user?: unknown) => Promise<{ Success: boolean; Results: unknown[] }>;
    };
    const origRunView = provider.RunView.bind(provider);
    provider.RunView = async (params, user) => {
      if (params.EntityName === 'MJ: Brands' && (user as { ID?: string })?.ID === users.CallerUser.ID) {
        return { Success: true, Results: [] };
      }
      return origRunView(params, user);
    };
    provider.EntityByName = (name: string) => ({
      ID: `entity-${name}`,
      Name: name,
      FieldLevelSecurityApplies: name in deniedByEntity,
      GetUserPermisions: () => ({ CanRead: true }),
      get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
      get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
      GetDeniedReadFields: (u: { ID: string }) =>
        u.ID === users.CallerUser.ID ? (deniedByEntity[name] ?? new Set<string>()) : new Set<string>(),
      UserExemptFromRowLevelSecurity: (u: { ID: string }) =>
        u.ID === users.SystemUser.ID || !rlsEntities.has(name),
    });

    const ctx = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    // Configuration was readable on MJ: Brand Kits -> WebTokens & EditorialVoice are present
    expect(ctx['WebTokens']).toEqual({ BorderRadiusPx: 12, ButtonStyle: 'pill', Density: 'spacious' });
    expect(ctx['EditorialVoice']).toEqual({ ToneTraits: ['Candid'] });
    // Style and NeverInvent were denied on MJ: Brand Kits -> omitted before deriving PrimaryColor/Style/NeverInvent
    expect(ctx['PrimaryColor']).toBeUndefined();
    expect(ctx['NeverInvent']).toBeUndefined();
    expect((ctx['BrandKit'] as { Style?: unknown; NeverInvent?: unknown }).Style).toBeUndefined();
    expect((ctx['BrandKit'] as { Style?: unknown; NeverInvent?: unknown }).NeverInvent).toBeUndefined();
    // Asset Configuration was denied on MJ: Brand Kit Assets -> PublicURL/AltText/LogoURL omitted while readable metadata remains
    expect(ctx['LogoURL']).toBeUndefined();
    expect(ctx['AssetSnapshot']).toEqual([
      {
        AssetID: '55555555-5555-4555-8555-555555550001',
        FileID: 'file-live-1',
        Name: 'Live Logo',
        AssetType: 'LogoMark',
        IsPrimary: true,
      },
    ]);
    // MJ: Brands row was hidden by RLS for CallerUser -> BrandName is null
    expect((ctx['BrandKit'] as { BrandName: string | null }).BrandName).toBeNull();
  });

  it('isolates overlapping provider resolutions', async () => {
    const other = new FakeCommsDb();
    for (const [database, name] of [[db, 'A'], [other, 'B']] as const) {
      SeedSender(database, { ID: IDS.Sender, BrandKitID: CHILD_BRAND_KIT_ID, TemplateContext: JSON.stringify({ Tag: name }) });
      database.Seed('MJ: Brand Kits', { ID: CHILD_BRAND_KIT_ID, Name: name, Status: 'Active', CurrentPublishedVersionID: null });
    }
    const provider = vi.spyOn(CommunicationEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(db.Provider);
    const pending = service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    provider.mockReturnValue(other.Provider);
    const first = await pending;
    const second = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(first).toMatchObject({ Tag: 'A', BrandKit: { BrandKitName: 'A' } });
    expect(second).toMatchObject({ Tag: 'B', BrandKit: { BrandKitName: 'B' } });
  });

  it('rechecks Configuration access on a warm cache', async () => {
    SeedSender(db, { ID: IDS.Sender, BrandKitID: CHILD_BRAND_KIT_ID });
    db.Seed('MJ: Brand Kits', { ID: CHILD_BRAND_KIT_ID, Name: 'Kit', CurrentPublishedVersionID: null, Configuration: JSON.stringify({ WebTokens: { BorderRadiusPx: 10 } }) });
    const denied = new Set<string>();
    Object.assign(CommunicationEngineBase.Instance.ProviderToUse, { EntityByName: (Name: string) => ({ ID: Name, Name, GetUserPermisions: () => ({ CanRead: true }), FieldLevelSecurityApplies: Name === 'MJ: Brand Kits', get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; }, get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; }, GetDeniedReadFields: () => denied }) });
    const read = () => service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(await read()).toHaveProperty('WebTokens.BorderRadiusPx', 10);
    denied.add('configuration');
    expect(await read()).not.toHaveProperty('WebTokens');
  });

  it('rechecks a field denied only through the effective read set (a record-name template column) on a warm cache', async () => {
    SeedSender(db, { ID: IDS.Sender, BrandKitID: CHILD_BRAND_KIT_ID });
    db.Seed('MJ: Brand Kits', { ID: CHILD_BRAND_KIT_ID, Name: 'Kit', CurrentPublishedVersionID: null, Configuration: JSON.stringify({ WebTokens: { BorderRadiusPx: 10 } }) });
    // Field security is off on every entity; the field is withheld only as part of the effective set.
    const withheld = new Set<string>();
    Object.assign(CommunicationEngineBase.Instance.ProviderToUse, { EntityByName: (Name: string) => ({ ID: Name, Name, GetUserPermisions: () => ({ CanRead: true }), FieldLevelSecurityApplies: false, EffectiveReadFieldSecurityApplies: true, GetEffectiveDeniedReadFields: () => (Name === 'MJ: Brand Kits' ? withheld : new Set<string>()), GetDeniedReadFields: () => new Set<string>() }) });
    const read = () => service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);

    expect(await read()).toHaveProperty('WebTokens.BorderRadiusPx', 10);
    withheld.add('configuration');
    expect(await read()).not.toHaveProperty('WebTokens');
  });

  it('invalidates warm merged-context cache when linked BrandKitVersion row visibility is revoked', async () => {
    SeedSender(db, { ID: IDS.Sender, BrandKitID: CHILD_BRAND_KIT_ID, TemplateContext: JSON.stringify({ Tag: 'sender-ok' }) });
    db.Seed('MJ: Brand Kits', {
      ID: CHILD_BRAND_KIT_ID,
      Name: 'Versioned Kit',
      Status: 'Active',
      CurrentPublishedVersionID: CHILD_VERSION_1_ID,
    });
    db.Seed('MJ: Brand Kit Versions', {
      ID: CHILD_VERSION_1_ID,
      BrandKitID: CHILD_BRAND_KIT_ID,
      VersionNumber: 1,
      Status: 'Published',
      Configuration: JSON.stringify({
        WebTokens: { BorderRadiusPx: 12 },
        EditorialVoice: { ToneTraits: ['Sharp'] },
      }),
    });

    let versionVisible = true;
    const provider = CommunicationEngineBase.Instance.ProviderToUse as unknown as {
      EntityByName?: (name: string) => unknown;
      RunView: (params: { EntityName: string }, user?: unknown) => Promise<{ Success: boolean; Results: unknown[] }>;
    };
    const origRunView = provider.RunView.bind(provider);
    provider.RunView = async (params, user) => {
      if (params.EntityName === 'MJ: Brand Kit Versions' && !versionVisible) {
        return { Success: true, Results: [] };
      }
      return origRunView(params, user);
    };
    provider.EntityByName = (name: string) => ({
      ID: `entity-${name}`,
      Name: name,
      FieldLevelSecurityApplies: false,
      GetUserPermisions: () => ({ CanRead: true }),
      get EffectiveReadFieldSecurityApplies() { return this.FieldLevelSecurityApplies; },
      get GetEffectiveDeniedReadFields() { return this.GetDeniedReadFields; },
      GetDeniedReadFields: () => new Set<string>(),
      UserExemptFromRowLevelSecurity: () => name !== 'MJ: Brand Kit Versions',
    });

    const first = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(first['WebTokens']).toEqual({ BorderRadiusPx: 12 });
    expect(first['Tag']).toBe('sender-ok');

    // Revoke linked-version row visibility while warm cache holds the previous merged context
    versionVisible = false;
    const second = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(second['Tag']).toBe('sender-ok');
    expect(second['WebTokens']).toBeUndefined();
    expect(second['BrandKit']).toBeUndefined();
  });

  it('omits denied ORM fields on real generated BaseEntity getters without throwing FieldSecurityError while preserving permitted sender context', async () => {
    SeedSender(db, {
      ID: IDS.Sender,
      BrandKitID: CHILD_BRAND_KIT_ID,
      TemplateContext: JSON.stringify({ FooterText: 'Permitted Footer' }),
    });

    const callerRoleId = users.CallerUser.UserRoles[0]?.RoleID ?? IDS.SendRole;
    const allowPerm = (fieldId: string) => [
      { ID: `${fieldId}-perm`, EntityFieldID: fieldId, RoleID: callerRoleId, ReadAccess: FieldPermissionAccess.Allow },
    ];
    const denyPerm = (fieldId: string) => [
      { ID: `${fieldId}-deny`, EntityFieldID: fieldId, RoleID: callerRoleId, ReadAccess: FieldPermissionAccess.NoAccess },
    ];
    const makeField = (entityId: string, entityName: string, seq: number, name: string, type: string, denied: boolean, isPk = false) => ({
      ID: `${entityId}-${name}`,
      EntityID: entityId,
      Sequence: seq,
      Name: name,
      Entity: entityName,
      Type: type,
      IsPrimaryKey: isPk,
      AllowsNull: !isPk,
      AllowUpdateAPI: !isPk,
      EntityFieldPermissions: denied ? denyPerm(`${entityId}-${name}`) : allowPerm(`${entityId}-${name}`),
    });

    const kitsEntityInfo = new EntityInfo({
      ID: 'ent-brand-kits',
      Name: 'MJ: Brand Kits',
      BaseTable: 'BrandKit',
      BaseView: 'vwBrandKits',
      EnableFieldLevelSecurity: true,
      Permissions: [{ EntityID: 'ent-brand-kits', RoleID: callerRoleId, CanRead: true }],
      Fields: [
        makeField('ent-brand-kits', 'MJ: Brand Kits', 1, 'ID', 'uniqueidentifier', false, true),
        makeField('ent-brand-kits', 'MJ: Brand Kits', 2, 'Name', 'nvarchar', false),
        makeField('ent-brand-kits', 'MJ: Brand Kits', 3, 'BrandID', 'uniqueidentifier', false),
        makeField('ent-brand-kits', 'MJ: Brand Kits', 4, 'CurrentPublishedVersionID', 'uniqueidentifier', false),
        makeField('ent-brand-kits', 'MJ: Brand Kits', 5, 'Status', 'nvarchar', false),
        makeField('ent-brand-kits', 'MJ: Brand Kits', 6, 'Style', 'nvarchar', false),
        makeField('ent-brand-kits', 'MJ: Brand Kits', 7, 'Voice', 'nvarchar', false),
        makeField('ent-brand-kits', 'MJ: Brand Kits', 8, 'Configuration', 'nvarchar', true),
        makeField('ent-brand-kits', 'MJ: Brand Kits', 9, 'GenerationPolicy', 'nvarchar', true),
        makeField('ent-brand-kits', 'MJ: Brand Kits', 10, 'NeverInvent', 'nvarchar', true),
      ],
    });

    const versionsEntityInfo = new EntityInfo({
      ID: 'ent-brand-kit-versions',
      Name: 'MJ: Brand Kit Versions',
      BaseTable: 'BrandKitVersion',
      BaseView: 'vwBrandKitVersions',
      EnableFieldLevelSecurity: true,
      Permissions: [{ EntityID: 'ent-brand-kit-versions', RoleID: callerRoleId, CanRead: true }],
      Fields: [
        makeField('ent-brand-kit-versions', 'MJ: Brand Kit Versions', 1, 'ID', 'uniqueidentifier', false, true),
        makeField('ent-brand-kit-versions', 'MJ: Brand Kit Versions', 2, 'BrandKitID', 'uniqueidentifier', false),
        makeField('ent-brand-kit-versions', 'MJ: Brand Kit Versions', 3, 'VersionNumber', 'int', false),
        makeField('ent-brand-kit-versions', 'MJ: Brand Kit Versions', 4, 'Status', 'nvarchar', false),
        makeField('ent-brand-kit-versions', 'MJ: Brand Kit Versions', 5, 'Configuration', 'nvarchar', true),
        makeField('ent-brand-kit-versions', 'MJ: Brand Kit Versions', 6, 'AssetSnapshot', 'nvarchar', false),
      ],
    });

    const assetsEntityInfo = new EntityInfo({
      ID: 'ent-brand-kit-assets',
      Name: 'MJ: Brand Kit Assets',
      BaseTable: 'BrandKitAsset',
      BaseView: 'vwBrandKitAssets',
      EnableFieldLevelSecurity: true,
      Permissions: [{ EntityID: 'ent-brand-kit-assets', RoleID: callerRoleId, CanRead: true }],
      Fields: [
        makeField('ent-brand-kit-assets', 'MJ: Brand Kit Assets', 1, 'ID', 'uniqueidentifier', false, true),
        makeField('ent-brand-kit-assets', 'MJ: Brand Kit Assets', 2, 'BrandKitID', 'uniqueidentifier', false),
        makeField('ent-brand-kit-assets', 'MJ: Brand Kit Assets', 3, 'FileID', 'uniqueidentifier', false),
        makeField('ent-brand-kit-assets', 'MJ: Brand Kit Assets', 4, 'Name', 'nvarchar', false),
        makeField('ent-brand-kit-assets', 'MJ: Brand Kit Assets', 5, 'AssetType', 'nvarchar', false),
        makeField('ent-brand-kit-assets', 'MJ: Brand Kit Assets', 6, 'IsPrimary', 'bit', false),
        makeField('ent-brand-kit-assets', 'MJ: Brand Kit Assets', 7, 'Sequence', 'int', false),
        makeField('ent-brand-kit-assets', 'MJ: Brand Kit Assets', 8, 'Configuration', 'nvarchar', true),
      ],
    });

    const makeRealKit = (currentPublishedVersionId: string | null): MJBrandKitEntity => {
      const kit = new MJBrandKitEntity(kitsEntityInfo);
      kit.ContextCurrentUser = users.CallerUser as UserInfo;
      kit.Hydrate({
        ID: CHILD_BRAND_KIT_ID,
        Name: 'Real ORM Kit',
        BrandID: null,
        CurrentPublishedVersionID: currentPublishedVersionId,
        Status: 'Active',
        Style: JSON.stringify({ Palette: [{ Name: 'Primary', Value: '#0F172A' }], Typography: [] }),
        Configuration: JSON.stringify({ WebTokens: { BorderRadiusPx: 10 } }),
        NeverInvent: JSON.stringify(['Secret']),
      });
      return kit;
    };

    const realVersion = new MJBrandKitVersionEntity(versionsEntityInfo);
    realVersion.ContextCurrentUser = users.CallerUser as UserInfo;
    realVersion.Hydrate({
      ID: CHILD_VERSION_1_ID,
      BrandKitID: CHILD_BRAND_KIT_ID,
      VersionNumber: 1,
      Status: 'Published',
      Configuration: JSON.stringify({ WebTokens: { BorderRadiusPx: 12 }, Style: { Palette: [{ Name: 'Primary', Value: '#1D4ED8' }], Typography: [] } }),
      AssetSnapshot: JSON.stringify([
        {
          AssetID: '55555555-5555-4555-8555-555555550099',
          FileID: 'file-real-1',
          Name: 'Real Mark',
          AssetType: 'LogoMark',
          IsPrimary: true,
          PublicURL: 'https://cdn.example.com/secret.svg',
        },
      ]),
    });

    const realAsset = new MJBrandKitAssetEntity(assetsEntityInfo);
    realAsset.ContextCurrentUser = users.CallerUser as UserInfo;
    realAsset.Hydrate({
      ID: '55555555-5555-4555-8555-555555550099',
      BrandKitID: CHILD_BRAND_KIT_ID,
      FileID: 'file-real-1',
      Name: 'Real Mark',
      AssetType: 'LogoMark',
      IsPrimary: true,
      Sequence: 1,
      Configuration: JSON.stringify({ PublicURL: 'https://cdn.example.com/secret.svg' }),
    });

    // Sanity check: direct generated getters throw FieldSecurityError on the real entities
    expect(() => makeRealKit(null).Configuration).toThrow(FieldSecurityError);
    expect(() => realVersion.Configuration).toThrow(FieldSecurityError);
    expect(() => realAsset.Configuration).toThrow(FieldSecurityError);

    let activeKit = makeRealKit(null);
    const provider = CommunicationEngineBase.Instance.ProviderToUse as unknown as {
      EntityByName?: (name: string) => EntityInfo | undefined;
      RunView: (params: { EntityName: string }, user?: unknown) => Promise<{ Success: boolean; Results: unknown[] }>;
      RunViews: (paramsList: Array<{ EntityName: string }>, user?: unknown) => Promise<Array<{ Success: boolean; Results: unknown[] }>>;
    };
    const origEntityByName = provider.EntityByName?.bind(provider);
    const origRunView = provider.RunView.bind(provider);
    const entityMap = new Map<string, EntityInfo>([
      ['MJ: Brand Kits', kitsEntityInfo],
      ['MJ: Brand Kit Versions', versionsEntityInfo],
      ['MJ: Brand Kit Assets', assetsEntityInfo],
    ]);
    provider.EntityByName = (name: string) => entityMap.get(name) ?? origEntityByName?.(name);
    provider.RunView = async (params, user) => {
      if (params.EntityName === 'MJ: Brand Kits') return { Success: true, Results: [activeKit] };
      if (params.EntityName === 'MJ: Brand Kit Versions') return { Success: true, Results: [realVersion] };
      if (params.EntityName === 'MJ: Brand Kit Assets') return { Success: true, Results: [realAsset] };
      return origRunView(params, user);
    };
    provider.RunViews = async (paramsList, user) => Promise.all(paramsList.map((p) => provider.RunView(p, user)));

    // Live path with denied Configuration/GenerationPolicy/NeverInvent + Asset.Configuration
    const liveCtx = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(liveCtx['FooterText']).toBe('Permitted Footer');
    expect(liveCtx['PrimaryColor']).toBe('#0F172A');
    expect(liveCtx['WebTokens']).toBeUndefined();
    expect(liveCtx['LogoURL']).toBeUndefined();
    expect(liveCtx['AssetSnapshot']).toEqual([
      {
        AssetID: '55555555-5555-4555-8555-555555550099',
        FileID: 'file-real-1',
        Name: 'Real Mark',
        AssetType: 'LogoMark',
        IsPrimary: true,
      },
    ]);

    // Versioned path with denied Version.Configuration
    activeKit = makeRealKit(CHILD_VERSION_1_ID);
    service.ClearCache();
    const versionedCtx = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(versionedCtx['FooterText']).toBe('Permitted Footer');
    expect(versionedCtx['WebTokens']).toBeUndefined();
    expect(versionedCtx['PrimaryColor']).toBeUndefined();
    expect(versionedCtx['LogoURL']).toBeUndefined();
    expect((versionedCtx['BrandKit'] as { BrandKitName: string; VersionNumber: number }).BrandKitName).toBe('Real ORM Kit');
    expect((versionedCtx['BrandKit'] as { BrandKitName: string; VersionNumber: number }).VersionNumber).toBe(1);
    void Metadata;
  });

  it('rechecks asset visibility when an RLS exemption ends', async () => {
    SeedSender(db, { BrandKitID: CHILD_BRAND_KIT_ID });
    db.Seed('MJ: Brand Kits', { ID: CHILD_BRAND_KIT_ID, Status: 'Active', CurrentPublishedVersionID: null });
    const assets = 'MJ: Brand Kit Assets';
    db.Seed(assets, {
      BrandKitID: CHILD_BRAND_KIT_ID,
      Name: 'Mark',
      AssetType: 'LogoMark',
      IsPrimary: true,
      Configuration: '{"PublicURL":"https://example.org/mark.svg"}',
    });
    let exempt = true;
    const p = CommunicationEngineBase.Instance.ProviderToUse;
    const run = Reflect.get(p, 'RunView').bind(p);
    Object.assign(p, {
      EntityByName: (Name: string) => ({
        ID: Name,
        Name,
        GetUserPermisions: () => ({ CanRead: true }),
        UserExemptFromRowLevelSecurity: () => Name !== assets || exempt,
      }),
      RunView: (q: { EntityName: string }, u: UserInfo) =>
        q.EntityName === assets && !exempt ? Promise.resolve({ Success: true, Results: [] }) : run(q, u),
    });
    const read = () => service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect((await read()).LogoURL).toBe('https://example.org/mark.svg');
    exempt = false;
    const warm = await read();
    service.ClearCache();
    expect((await read()).LogoURL).toBeUndefined();
    expect(warm.LogoURL).toBeUndefined();
  });

  it('rechecks published AssetSnapshot visibility when an RLS exemption ends', async () => {
    SeedSender(db, { BrandKitID: CHILD_BRAND_KIT_ID });
    db.Seed('MJ: Brand Kits', {
      ID: CHILD_BRAND_KIT_ID,
      Status: 'Active',
      CurrentPublishedVersionID: CHILD_VERSION_1_ID,
    });
    const assetId = '55555555-5555-4555-8555-555555550077';
    db.Seed('MJ: Brand Kit Versions', {
      ID: CHILD_VERSION_1_ID,
      BrandKitID: CHILD_BRAND_KIT_ID,
      VersionNumber: 1,
      Status: 'Published',
      Configuration: JSON.stringify({ WebTokens: { BorderRadiusPx: 8 } }),
      AssetSnapshot: JSON.stringify([
        {
          AssetID: assetId,
          FileID: 'file-pub-1',
          Name: 'Published Mark',
          AssetType: 'LogoMark',
          IsPrimary: true,
          PublicURL: 'https://example.org/pub-mark.svg',
        },
      ]),
    });
    const assets = 'MJ: Brand Kit Assets';
    db.Seed(assets, {
      ID: assetId,
      BrandKitID: CHILD_BRAND_KIT_ID,
      Name: 'Published Mark',
      AssetType: 'LogoMark',
      IsPrimary: true,
      Configuration: '{"PublicURL":"https://example.org/pub-mark.svg"}',
    });
    let exempt = true;
    const p = CommunicationEngineBase.Instance.ProviderToUse;
    const run = Reflect.get(p, 'RunView').bind(p);
    Object.assign(p, {
      EntityByName: (Name: string) => ({
        ID: Name,
        Name,
        GetUserPermisions: () => ({ CanRead: true }),
        UserExemptFromRowLevelSecurity: () => Name !== assets || exempt,
      }),
      RunView: (q: { EntityName: string }, u: UserInfo) =>
        q.EntityName === assets && !exempt ? Promise.resolve({ Success: true, Results: [] }) : run(q, u),
    });
    const read = () => service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    const first = await read();
    expect(first['LogoURL']).toBe('https://example.org/pub-mark.svg');
    expect(first['AssetSnapshot']).toHaveLength(1);
    exempt = false;
    const warm = await read();
    expect(warm['LogoURL']).toBeUndefined();
    expect(warm['AssetSnapshot']).toEqual([]);
    service.ClearCache();
    const cold = await read();
    expect(cold['LogoURL']).toBeUndefined();
    expect(cold['AssetSnapshot']).toEqual([]);
  });

  it('pins sender driver metadata across provider switches', async () => {
    const engine = CommunicationEngineBase.Instance;
    const a = db.Provider;
    const b = new FakeCommsDb().Provider;
    const type = IDS.ProviderMessageType;
    SeedSender(db, { CommunicationSenderTypeID: type, TemplateContext: '{"Tag":"A"}' });
    class BDriver extends BaseCommunicationSender {
      async ResolveTemplateContext() {
        return { DriverTag: 'B' };
      }
    }
    MJGlobal.Instance.ClassFactory.Register(BaseCommunicationSender, BDriver, 'ProviderBTestDriver');
    const provider = vi.spyOn(engine, 'ProviderToUse', 'get').mockReturnValue(a);
    const types = vi.spyOn(engine, 'SenderTypes', 'get').mockReturnValue([]);
    const pending = service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    provider.mockReturnValue(b);
    types.mockReturnValue([
      { ID: type, DriverClass: 'ProviderBTestDriver' } as CommunicationEngineBase['SenderTypes'][number],
    ]);
    const first = await pending;
    provider.mockReturnValue(a);
    types.mockReturnValue([]);
    const second = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect([first, second]).toEqual([{ Tag: 'A' }, { Tag: 'A' }]);
  });

  it('omits BrandKit contribution without falling back to live content when CurrentPublishedVersionID is FLS-denied', async () => {
    SeedSender(db, {
      ID: IDS.Sender,
      BrandKitID: CHILD_BRAND_KIT_ID,
      TemplateContext: JSON.stringify({ FooterText: 'Permitted Footer' }),
    });

    const callerRoleId = users.CallerUser.UserRoles[0]?.RoleID ?? IDS.SendRole;
    const allowPerm = (fieldId: string) => [
      { ID: `${fieldId}-perm`, EntityFieldID: fieldId, RoleID: callerRoleId, ReadAccess: FieldPermissionAccess.Allow },
    ];
    const denyPerm = (fieldId: string) => [
      { ID: `${fieldId}-deny`, EntityFieldID: fieldId, RoleID: callerRoleId, ReadAccess: FieldPermissionAccess.NoAccess },
    ];
    const makeField = (
      entityId: string,
      entityName: string,
      seq: number,
      name: string,
      type: string,
      denied: boolean,
      isPk = false,
    ) => ({
      ID: `${entityId}-${name}`,
      EntityID: entityId,
      Sequence: seq,
      Name: name,
      Entity: entityName,
      Type: type,
      IsPrimaryKey: isPk,
      AllowsNull: !isPk,
      AllowUpdateAPI: !isPk,
      EntityFieldPermissions: denied ? denyPerm(`${entityId}-${name}`) : allowPerm(`${entityId}-${name}`),
    });

    const kitsEntityInfo = new EntityInfo({
      ID: 'ent-brand-kits-ptr-denied',
      Name: 'MJ: Brand Kits',
      BaseTable: 'BrandKit',
      BaseView: 'vwBrandKits',
      EnableFieldLevelSecurity: true,
      Permissions: [{ EntityID: 'ent-brand-kits-ptr-denied', RoleID: callerRoleId, CanRead: true }],
      Fields: [
        makeField('ent-brand-kits-ptr-denied', 'MJ: Brand Kits', 1, 'ID', 'uniqueidentifier', false, true),
        makeField('ent-brand-kits-ptr-denied', 'MJ: Brand Kits', 2, 'Name', 'nvarchar', false),
        makeField('ent-brand-kits-ptr-denied', 'MJ: Brand Kits', 3, 'BrandID', 'uniqueidentifier', false),
        makeField('ent-brand-kits-ptr-denied', 'MJ: Brand Kits', 4, 'CurrentPublishedVersionID', 'uniqueidentifier', true),
        makeField('ent-brand-kits-ptr-denied', 'MJ: Brand Kits', 5, 'Status', 'nvarchar', false),
        makeField('ent-brand-kits-ptr-denied', 'MJ: Brand Kits', 6, 'Style', 'nvarchar', false),
        makeField('ent-brand-kits-ptr-denied', 'MJ: Brand Kits', 7, 'Voice', 'nvarchar', false),
        makeField('ent-brand-kits-ptr-denied', 'MJ: Brand Kits', 8, 'Configuration', 'nvarchar', false),
        makeField('ent-brand-kits-ptr-denied', 'MJ: Brand Kits', 9, 'GenerationPolicy', 'nvarchar', false),
        makeField('ent-brand-kits-ptr-denied', 'MJ: Brand Kits', 10, 'NeverInvent', 'nvarchar', false),
      ],
    });

    const versionsEntityInfo = new EntityInfo({
      ID: 'ent-brand-kit-versions-ptr-denied',
      Name: 'MJ: Brand Kit Versions',
      BaseTable: 'BrandKitVersion',
      BaseView: 'vwBrandKitVersions',
      EnableFieldLevelSecurity: false,
      Permissions: [{ EntityID: 'ent-brand-kit-versions-ptr-denied', RoleID: callerRoleId, CanRead: true }],
      Fields: [
        makeField('ent-brand-kit-versions-ptr-denied', 'MJ: Brand Kit Versions', 1, 'ID', 'uniqueidentifier', false, true),
        makeField('ent-brand-kit-versions-ptr-denied', 'MJ: Brand Kit Versions', 2, 'BrandKitID', 'uniqueidentifier', false),
        makeField('ent-brand-kit-versions-ptr-denied', 'MJ: Brand Kit Versions', 3, 'VersionNumber', 'int', false),
        makeField('ent-brand-kit-versions-ptr-denied', 'MJ: Brand Kit Versions', 4, 'Status', 'nvarchar', false),
        makeField('ent-brand-kit-versions-ptr-denied', 'MJ: Brand Kit Versions', 5, 'Configuration', 'nvarchar', false),
        makeField('ent-brand-kit-versions-ptr-denied', 'MJ: Brand Kit Versions', 6, 'AssetSnapshot', 'nvarchar', false),
      ],
    });

    const assetsEntityInfo = new EntityInfo({
      ID: 'ent-brand-kit-assets-ptr-denied',
      Name: 'MJ: Brand Kit Assets',
      BaseTable: 'BrandKitAsset',
      BaseView: 'vwBrandKitAssets',
      EnableFieldLevelSecurity: false,
      Permissions: [{ EntityID: 'ent-brand-kit-assets-ptr-denied', RoleID: callerRoleId, CanRead: true }],
      Fields: [
        makeField('ent-brand-kit-assets-ptr-denied', 'MJ: Brand Kit Assets', 1, 'ID', 'uniqueidentifier', false, true),
        makeField('ent-brand-kit-assets-ptr-denied', 'MJ: Brand Kit Assets', 2, 'BrandKitID', 'uniqueidentifier', false),
        makeField('ent-brand-kit-assets-ptr-denied', 'MJ: Brand Kit Assets', 3, 'FileID', 'uniqueidentifier', false),
        makeField('ent-brand-kit-assets-ptr-denied', 'MJ: Brand Kit Assets', 4, 'Name', 'nvarchar', false),
        makeField('ent-brand-kit-assets-ptr-denied', 'MJ: Brand Kit Assets', 5, 'AssetType', 'nvarchar', false),
        makeField('ent-brand-kit-assets-ptr-denied', 'MJ: Brand Kit Assets', 6, 'IsPrimary', 'bit', false),
        makeField('ent-brand-kit-assets-ptr-denied', 'MJ: Brand Kit Assets', 7, 'Sequence', 'int', false),
        makeField('ent-brand-kit-assets-ptr-denied', 'MJ: Brand Kit Assets', 8, 'Configuration', 'nvarchar', false),
      ],
    });

    const realKit = new MJBrandKitEntity(kitsEntityInfo);
    realKit.ContextCurrentUser = users.CallerUser as UserInfo;
    realKit.Hydrate({
      ID: CHILD_BRAND_KIT_ID,
      Name: 'Real Kit With Hidden Version Pointer',
      BrandID: null,
      CurrentPublishedVersionID: CHILD_VERSION_1_ID,
      Status: 'Active',
      Style: JSON.stringify({ Palette: [{ Name: 'Primary', Value: '#0F172A' }], Typography: [] }),
      Configuration: JSON.stringify({ WebTokens: { BorderRadiusPx: 99 }, EditorialVoice: { ToneTraits: ['Unpublished'] } }),
      NeverInvent: JSON.stringify(['Unpublished Draft Claim']),
    });

    const realVersion = new MJBrandKitVersionEntity(versionsEntityInfo);
    realVersion.ContextCurrentUser = users.CallerUser as UserInfo;
    realVersion.Hydrate({
      ID: CHILD_VERSION_1_ID,
      BrandKitID: CHILD_BRAND_KIT_ID,
      VersionNumber: 1,
      Status: 'Published',
      Configuration: JSON.stringify({
        WebTokens: { BorderRadiusPx: 12 },
        Style: { Palette: [{ Name: 'Primary', Value: '#1D4ED8' }], Typography: [] },
      }),
      AssetSnapshot: JSON.stringify([
        {
          AssetID: '55555555-5555-4555-8555-555555550088',
          FileID: 'file-pub-88',
          Name: 'Published Mark',
          AssetType: 'LogoMark',
          IsPrimary: true,
          PublicURL: 'https://cdn.example.com/published.svg',
        },
      ]),
    });

    const liveAsset = new MJBrandKitAssetEntity(assetsEntityInfo);
    liveAsset.ContextCurrentUser = users.CallerUser as UserInfo;
    liveAsset.Hydrate({
      ID: '55555555-5555-4555-8555-555555550099',
      BrandKitID: CHILD_BRAND_KIT_ID,
      FileID: 'file-live-99',
      Name: 'Unpublished Live Mark',
      AssetType: 'LogoMark',
      IsPrimary: true,
      Sequence: 1,
      Configuration: JSON.stringify({ PublicURL: 'https://cdn.example.com/unpublished-live.svg' }),
    });

    expect(() => realKit.CurrentPublishedVersionID).toThrow(FieldSecurityError);

    const provider = CommunicationEngineBase.Instance.ProviderToUse as unknown as {
      EntityByName?: (name: string) => EntityInfo | undefined;
      RunView: (params: { EntityName: string }, user?: unknown) => Promise<{ Success: boolean; Results: unknown[] }>;
      RunViews: (paramsList: Array<{ EntityName: string }>, user?: unknown) => Promise<Array<{ Success: boolean; Results: unknown[] }>>;
    };
    const origEntityByName = provider.EntityByName?.bind(provider);
    const origRunView = provider.RunView.bind(provider);
    const entityMap = new Map<string, EntityInfo>([
      ['MJ: Brand Kits', kitsEntityInfo],
      ['MJ: Brand Kit Versions', versionsEntityInfo],
      ['MJ: Brand Kit Assets', assetsEntityInfo],
    ]);
    provider.EntityByName = (name: string) => entityMap.get(name) ?? origEntityByName?.(name);
    provider.RunView = async (params, user) => {
      if (params.EntityName === 'MJ: Brand Kits') return { Success: true, Results: [realKit] };
      if (params.EntityName === 'MJ: Brand Kit Versions') return { Success: true, Results: [realVersion] };
      if (params.EntityName === 'MJ: Brand Kit Assets') return { Success: true, Results: [liveAsset] };
      return origRunView(params, user);
    };
    provider.RunViews = async (paramsList, user) => Promise.all(paramsList.map((p) => provider.RunView(p, user)));

    const ctx = await service.ResolveSenderTemplateContext(IDS.Sender, users.CallerUser);
    expect(ctx['FooterText']).toBe('Permitted Footer');
    expect(ctx['PrimaryColor']).toBeUndefined();
    expect(ctx['WebTokens']).toBeUndefined();
    expect(ctx['EditorialVoice']).toBeUndefined();
    expect(ctx['NeverInvent']).toBeUndefined();
    expect(ctx['LogoURL']).toBeUndefined();
    expect(ctx['AssetSnapshot']).toBeUndefined();
    expect(ctx['BrandKit']).toBeUndefined();
  });
});
