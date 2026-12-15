import { describe, expect, it, vi, beforeEach } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import type {
  MJCommunicationComplianceRegimeEntity,
  MJCommunicationComplianceRegimeJurisdictionEntity,
  MJCommunicationComplianceRegimeRuleEntity,
  MJCommunicationComplianceRuleTypeEntity,
  MJCommunicationEndpointEntity,
  MJCommunicationPreferenceEntity,
  MJCommunicationPrincipalPreferenceEntity,
  MJCommunicationSenderEntity,
  MJCommunicationSuppressionEntity,
  MJJurisdictionEntity,
  MJJurisdictionMemberEntity,
} from '@memberjunction/core-entities';
import { BaseComplianceRule, CommunicationEngineBase } from '@memberjunction/communication-types';
import type { MJCommunicationBaseMessageTypeEntity } from '@memberjunction/core-entities';
import { ComplianceGate } from '../compliance/ComplianceGate';
import { ComplianceMetadataSource, JurisdictionResolver } from '../compliance/JurisdictionResolver';
import {
  ConsentEvidenceRuleDriver,
  ConsentExpiryRuleDriver,
  ConsentModelRuleDriver,
  QuietHoursRuleDriver,
  RequireDoubleOptInRuleDriver,
  SenderIdentificationRuleDriver,
  TrackingConsentRuleDriver,
  UnsubscribeMechanismRuleDriver,
} from '../compliance/rules';

const CHANNEL_EMAIL = '11111111-1111-1111-1111-111111111111';

const JUR = {
  US: 'aaaa0001-0000-0000-0000-000000000001',
  US_CA: 'aaaa0002-0000-0000-0000-000000000002',
  US_TX: 'aaaa0003-0000-0000-0000-000000000003',
  CA: 'aaaa0004-0000-0000-0000-000000000004',
  GB: 'aaaa0005-0000-0000-0000-000000000005',
  AU: 'aaaa0006-0000-0000-0000-000000000006',
};

const RT = {
  ConsentModel: 'bbbb0001-0000-0000-0000-000000000001',
  Unsubscribe: 'bbbb0002-0000-0000-0000-000000000002',
  SenderId: 'bbbb0003-0000-0000-0000-000000000003',
  QuietHours: 'bbbb0004-0000-0000-0000-000000000004',
  Tracking: 'bbbb0005-0000-0000-0000-000000000005',
  DoubleOptIn: 'bbbb0006-0000-0000-0000-000000000006',
};

const REG = {
  CAN_SPAM: 'cccc0001-0000-0000-0000-000000000001',
  CASL: 'cccc0002-0000-0000-0000-000000000002',
  UK_PECR: 'cccc0003-0000-0000-0000-000000000003',
  AU_SPAM: 'cccc0004-0000-0000-0000-000000000004',
  UK_SENDER: 'cccc0005-0000-0000-0000-000000000005',
};

function buildSource(): ComplianceMetadataSource {
  return {
    Jurisdictions: [
      { ID: JUR.US, Code: 'US', Name: 'United States', Type: 'Country', Status: 'Active' } as MJJurisdictionEntity,
      { ID: JUR.US_CA, Code: 'US-CA', Name: 'California', Type: 'Subdivision', Status: 'Active' } as MJJurisdictionEntity,
      { ID: JUR.US_TX, Code: 'US-TX', Name: 'Texas', Type: 'Subdivision', Status: 'Active' } as MJJurisdictionEntity,
      { ID: JUR.CA, Code: 'CA', Name: 'Canada', Type: 'Country', Status: 'Active' } as MJJurisdictionEntity,
      { ID: JUR.GB, Code: 'GB', Name: 'United Kingdom', Type: 'Country', Status: 'Active' } as MJJurisdictionEntity,
      { ID: JUR.AU, Code: 'AU', Name: 'Australia', Type: 'Country', Status: 'Active' } as MJJurisdictionEntity,
    ],
    JurisdictionMembers: [
      { ID: 'jm-1', GroupJurisdictionID: JUR.US, MemberJurisdictionID: JUR.US_CA } as MJJurisdictionMemberEntity,
      { ID: 'jm-2', GroupJurisdictionID: JUR.US, MemberJurisdictionID: JUR.US_TX } as MJJurisdictionMemberEntity,
    ],
    ComplianceRuleTypes: [
      { ID: RT.ConsentModel, Name: 'ConsentModel', DriverClass: 'ConsentModelRuleDriver', Status: 'Active' } as MJCommunicationComplianceRuleTypeEntity,
      { ID: RT.Unsubscribe, Name: 'UnsubscribeMechanism', DriverClass: 'UnsubscribeMechanismRuleDriver', Status: 'Active' } as MJCommunicationComplianceRuleTypeEntity,
      { ID: RT.SenderId, Name: 'SenderIdentification', DriverClass: 'SenderIdentificationRuleDriver', Status: 'Active' } as MJCommunicationComplianceRuleTypeEntity,
      { ID: RT.QuietHours, Name: 'QuietHours', DriverClass: 'QuietHoursRuleDriver', Status: 'Active' } as MJCommunicationComplianceRuleTypeEntity,
      { ID: RT.Tracking, Name: 'TrackingConsent', DriverClass: 'TrackingConsentRuleDriver', Status: 'Active' } as MJCommunicationComplianceRuleTypeEntity,
      { ID: RT.DoubleOptIn, Name: 'RequireDoubleOptIn', DriverClass: 'RequireDoubleOptInRuleDriver', Status: 'Active' } as MJCommunicationComplianceRuleTypeEntity,
    ],
    ComplianceRegimes: [
      { ID: REG.CAN_SPAM, Name: 'CAN-SPAM', AppliesBy: 'Recipient', AppliesWhenJurisdictionUnknown: true, Status: 'Active' } as MJCommunicationComplianceRegimeEntity,
      { ID: REG.CASL, Name: 'CASL', AppliesBy: 'Recipient', AppliesWhenJurisdictionUnknown: true, Status: 'Active' } as MJCommunicationComplianceRegimeEntity,
      { ID: REG.UK_PECR, Name: 'UK PECR', AppliesBy: 'Recipient', AppliesWhenJurisdictionUnknown: false, Status: 'Active' } as MJCommunicationComplianceRegimeEntity,
      { ID: REG.AU_SPAM, Name: 'AU Spam Act', AppliesBy: 'Recipient', AppliesWhenJurisdictionUnknown: false, Status: 'Active' } as MJCommunicationComplianceRegimeEntity,
      { ID: REG.UK_SENDER, Name: 'UK Sender Establishment', AppliesBy: 'Sender', AppliesWhenJurisdictionUnknown: false, Status: 'Active' } as MJCommunicationComplianceRegimeEntity,
    ],
    ComplianceRegimeJurisdictions: [
      { ID: 'rj-1', CommunicationComplianceRegimeID: REG.CAN_SPAM, JurisdictionID: JUR.US } as MJCommunicationComplianceRegimeJurisdictionEntity,
      { ID: 'rj-2', CommunicationComplianceRegimeID: REG.CASL, JurisdictionID: JUR.CA } as MJCommunicationComplianceRegimeJurisdictionEntity,
      { ID: 'rj-3', CommunicationComplianceRegimeID: REG.UK_PECR, JurisdictionID: JUR.GB } as MJCommunicationComplianceRegimeJurisdictionEntity,
      { ID: 'rj-4', CommunicationComplianceRegimeID: REG.AU_SPAM, JurisdictionID: JUR.AU } as MJCommunicationComplianceRegimeJurisdictionEntity,
      { ID: 'rj-5', CommunicationComplianceRegimeID: REG.UK_SENDER, JurisdictionID: JUR.GB } as MJCommunicationComplianceRegimeJurisdictionEntity,
    ],
    ComplianceRegimeRules: [
      {
        ID: 'r-1',
        CommunicationComplianceRegimeID: REG.CAN_SPAM,
        CommunicationComplianceRuleTypeID: RT.ConsentModel,
        BaseMessageTypeID: null,
        MessageClass: 'Marketing',
        Parameters: JSON.stringify({ model: 'opt-out' }),
        Status: 'Active',
      } as MJCommunicationComplianceRegimeRuleEntity,
      {
        ID: 'r-2',
        CommunicationComplianceRegimeID: REG.CAN_SPAM,
        CommunicationComplianceRuleTypeID: RT.Unsubscribe,
        BaseMessageTypeID: null,
        MessageClass: 'Marketing',
        Parameters: JSON.stringify({ oneClickHeader: 'required', footerLink: 'required' }),
        Status: 'Active',
      } as MJCommunicationComplianceRegimeRuleEntity,
      {
        ID: 'r-3',
        CommunicationComplianceRegimeID: REG.CAN_SPAM,
        CommunicationComplianceRuleTypeID: RT.SenderId,
        BaseMessageTypeID: null,
        MessageClass: 'Marketing',
        Parameters: JSON.stringify({ requirePostalAddress: true }),
        Status: 'Active',
      } as MJCommunicationComplianceRegimeRuleEntity,
      {
        ID: 'r-4',
        CommunicationComplianceRegimeID: REG.CASL,
        CommunicationComplianceRuleTypeID: RT.ConsentModel,
        BaseMessageTypeID: null,
        MessageClass: 'Marketing',
        Parameters: JSON.stringify({ model: 'opt-in', softOptIn: false }),
        Status: 'Active',
      } as MJCommunicationComplianceRegimeRuleEntity,
      {
        ID: 'r-5',
        CommunicationComplianceRegimeID: REG.UK_PECR,
        CommunicationComplianceRuleTypeID: RT.ConsentModel,
        BaseMessageTypeID: null,
        MessageClass: 'Marketing',
        Parameters: JSON.stringify({ model: 'opt-in', softOptIn: true }),
        Status: 'Active',
      } as MJCommunicationComplianceRegimeRuleEntity,
      {
        ID: 'r-6',
        CommunicationComplianceRegimeID: REG.AU_SPAM,
        CommunicationComplianceRuleTypeID: RT.ConsentModel,
        BaseMessageTypeID: null,
        MessageClass: 'Marketing',
        Parameters: JSON.stringify({ model: 'opt-in', softOptIn: false }),
        Status: 'Active',
      } as MJCommunicationComplianceRegimeRuleEntity,
      {
        ID: 'r-7',
        CommunicationComplianceRegimeID: REG.UK_SENDER,
        CommunicationComplianceRuleTypeID: RT.Tracking,
        BaseMessageTypeID: null,
        MessageClass: null,
        Parameters: JSON.stringify({ openPixel: 'consent-required', clickTracking: 'consent-required' }),
        Status: 'Active',
      } as MJCommunicationComplianceRegimeRuleEntity,
    ],
  };
}

describe('JurisdictionResolver & ComplianceGate', () => {
  beforeEach(() => {
    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation(
      (_baseClass: unknown, key?: string) => {
        switch (key) {
          case 'ConsentModelRuleDriver':
            return new ConsentModelRuleDriver() as unknown as BaseComplianceRule;
          case 'UnsubscribeMechanismRuleDriver':
            return new UnsubscribeMechanismRuleDriver() as unknown as BaseComplianceRule;
          case 'SenderIdentificationRuleDriver':
            return new SenderIdentificationRuleDriver() as unknown as BaseComplianceRule;
          case 'QuietHoursRuleDriver':
            return new QuietHoursRuleDriver() as unknown as BaseComplianceRule;
          case 'TrackingConsentRuleDriver':
            return new TrackingConsentRuleDriver() as unknown as BaseComplianceRule;
          case 'RequireDoubleOptInRuleDriver':
            return new RequireDoubleOptInRuleDriver() as unknown as BaseComplianceRule;
          case 'ConsentExpiryRuleDriver':
            return new ConsentExpiryRuleDriver() as unknown as BaseComplianceRule;
          case 'ConsentEvidenceRuleDriver':
            return new ConsentEvidenceRuleDriver() as unknown as BaseComplianceRule;
          default:
            return null;
        }
      },
    );
  });

  const sender = {
    ID: 'sender-assoc',
    Name: 'Example Association',
    FromName: 'Example Association',
    PostalAddress: '100 Example Ave, Springfield, IL',
    JurisdictionID: JUR.US_TX,
    EnforcementMode: null,
  } as MJCommunicationSenderEntity;

  const endpoint = {
    ID: 'ep-100',
    BaseMessageTypeID: CHANNEL_EMAIL,
    NormalizedValue: 'member@example.com',
    Status: 'Active',
  } as MJCommunicationEndpointEntity;

  const pref = {
    ID: 'pref-newsletter',
    Name: 'Weekly Newsletter',
    MessageClass: 'Marketing',
    DefaultState: 'Opted In',
    Status: 'Active',
  } as MJCommunicationPreferenceEntity;

  it('expands JurisdictionMember containment graph and handles a single-tenant association across TX/CA/GB/AU', () => {
    const resolver = new JurisdictionResolver(buildSource());
    expect(resolver.ExpandJurisdiction('US-TX')).toEqual([JUR.US_TX, JUR.US]);

    const gate = new ComplianceGate(resolver);

    // TX recipient: CAN-SPAM opt-out -> Allowed even without PrincipalPreference
    const txRes = gate.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        MessageClass: 'Marketing',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [], RecipientJurisdiction: 'US-TX' },
    );
    expect(txRes.Decision).toBe('Allowed');
    expect(txRes.Obligations.RequireOneClickHeader).toBe(true);
    expect(txRes.Obligations.RequireSenderPostalAddress).toBe(true);
    expect(txRes.AuditSnapshot.ExpandedRecipientJurisdictions).toEqual(['US-TX', 'US']);

    // CA (Canada) recipient: CASL opt-in -> Blocked without PrincipalPreference
    const caRes = gate.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        MessageClass: 'Marketing',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [], RecipientJurisdiction: 'CA' },
    );
    expect(caRes.Decision).toBe('Blocked');

    // GB recipient with softOptIn + IsExistingCustomer -> Allowed
    const gbRes = gate.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        MessageClass: 'Marketing',
        ChannelID: CHANNEL_EMAIL,
        PrincipalAttributes: { IsExistingCustomer: true },
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [], RecipientJurisdiction: 'GB' },
    );
    expect(gbRes.Decision).toBe('Allowed');

    // AU recipient without opt-in -> Blocked
    const auRes = gate.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        MessageClass: 'Marketing',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [], RecipientJurisdiction: 'AU' },
    );
    expect(auRes.Decision).toBe('Blocked');
  });

  it('distinguishes a UK sender vs a US sender for AppliesBy = Sender regimes', () => {
    const gate = new ComplianceGate(new JurisdictionResolver(buildSource()));
    const ukSender = { ...sender, JurisdictionID: JUR.GB } as MJCommunicationSenderEntity;

    const ukRes = gate.Evaluate(
      {
        Sender: ukSender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        MessageClass: 'Marketing',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [], RecipientJurisdiction: 'US-TX' },
    );
    expect(ukRes.AuditSnapshot.ApplicableRegimes).toContain('UK Sender Establishment');
    expect(ukRes.Obligations.AllowOpenPixel).toBe(false);
    expect(ukRes.Obligations.AllowClickTracking).toBe(false);

    const usRes = gate.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        MessageClass: 'Marketing',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [], RecipientJurisdiction: 'US-TX' },
    );
    expect(usRes.AuditSnapshot.ApplicableRegimes).not.toContain('UK Sender Establishment');
    expect(usRes.Obligations.AllowOpenPixel).toBe(true);
  });

  it('handles Option B override positive & negative cases', () => {
    const gate = new ComplianceGate(new JurisdictionResolver(buildSource()));
    const globalUnsub = {
      ID: 'sup-1',
      CommunicationEndpointID: endpoint.ID,
      CommunicationSenderID: null,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: null,
      Reason: 'User Unsubscribe',
      Status: 'Active',
      EffectiveAt: new Date('2026-01-01T00:00:00Z'),
      ExpiresAt: null,
    } as MJCommunicationSuppressionEntity;

    // Positive: ConsentAt > EffectiveAt, Preference Center, Double opt-in
    const validResub = {
      State: 'Opted In',
      ConsentSource: 'Preference Center',
      ConsentAt: new Date('2026-02-01T00:00:00Z'),
      OptInMethod: 'Double',
      CommunicationLogID: null,
    } as MJCommunicationPrincipalPreferenceEntity;

    const posRes = gate.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        PrincipalPreference: validResub,
        MessageClass: 'Marketing',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [globalUnsub], RecipientJurisdiction: 'US-TX' },
    );
    expect(posRes.Decision).toBe('Allowed');
    expect(posRes.AuditSnapshot.OverrideApplied).toBe('OptionB:PreferenceResubscribe');

    // Negative: ConsentSource is Import (not Signup Form / Preference Center)
    const importResub = {
      ...validResub,
      ConsentSource: 'Import',
    } as MJCommunicationPrincipalPreferenceEntity;

    const negRes = gate.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        PrincipalPreference: importResub,
        MessageClass: 'Marketing',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [globalUnsub], RecipientJurisdiction: 'US-TX' },
    );
    expect(negRes.Decision).toBe('Blocked');
  });

  it('blocks Pending for Marketing & Operational, allows Transactional, and allows after Opted In', () => {
    const gate = new ComplianceGate(new JurisdictionResolver(buildSource()));
    const pendingPref = {
      State: 'Pending',
      OptInMethod: 'Double',
      ConsentSource: 'Signup Form',
      ConsentAt: new Date('2026-06-01T00:00:00Z'),
    } as MJCommunicationPrincipalPreferenceEntity;

    const mktRes = gate.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        PrincipalPreference: pendingPref,
        MessageClass: 'Marketing',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [], RecipientJurisdiction: 'US-TX' },
    );
    expect(mktRes.Decision).toBe('Blocked');
    expect(mktRes.Reason).toBe('DoubleOptInPending');

    const txnMismatchRes = gate.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        PrincipalPreference: pendingPref,
        MessageClass: 'Transactional',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [], RecipientJurisdiction: 'US-TX' },
    );
    expect(txnMismatchRes.Decision).toBe('Blocked');
    expect(txnMismatchRes.Reason).toBe('MessageClassMismatch');

    const txnRes = gate.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        PrincipalPreference: pendingPref,
        MessageClass: 'Transactional',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [], RecipientJurisdiction: 'US-TX' },
    );
    expect(txnRes.Decision).toBe('Allowed');
  });

  it('enforces Shadow vs Enforce mode while ALWAYS blocking Hard Bounce and Invalid Address', () => {
    const gate = new ComplianceGate(new JurisdictionResolver(buildSource()));
    const shadowSender = { ...sender, EnforcementMode: 'Shadow' } as MJCommunicationSenderEntity;

    // Regime block is allowed in Shadow mode
    const shadowRegimeRes = gate.Evaluate(
      {
        Sender: shadowSender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        MessageClass: 'Marketing',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [], RecipientJurisdiction: 'CA' },
    );
    expect(shadowRegimeRes.Decision).toBe('Allowed');
    expect(shadowRegimeRes.Detail).toContain('Shadow mode');

    // Hard Bounce is STILL BLOCKED even in Shadow mode!
    const hardBounce = {
      ID: 'sup-hb',
      CommunicationEndpointID: endpoint.ID,
      CommunicationSenderID: null,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: null,
      Reason: 'Hard Bounce',
      Status: 'Active',
      EffectiveAt: new Date('2026-01-01T00:00:00Z'),
      ExpiresAt: null,
    } as MJCommunicationSuppressionEntity;

    const hbRes = gate.Evaluate(
      {
        Sender: shadowSender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        MessageClass: 'Transactional',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [hardBounce], RecipientJurisdiction: 'US-TX' },
    );
    expect(hbRes.Decision).toBe('Blocked');
    expect(hbRes.Reason).toBe('Hard Bounce');
  });

  it('applies AppliesWhenJurisdictionUnknown regimes when recipient jurisdiction is unknown', () => {
    const gate = new ComplianceGate(new JurisdictionResolver(buildSource()));
    const res = gate.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        MessageClass: 'Marketing',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [], RecipientJurisdiction: null },
    );
    expect(res.AuditSnapshot.ApplicableRegimes).toContain('CAN-SPAM');
    expect(res.AuditSnapshot.ApplicableRegimes).toContain('CASL');
    expect(res.Decision).toBe('Blocked');
  });

  it('blocks Operational sends on global User Unsubscribe', () => {
    const gate = new ComplianceGate(new JurisdictionResolver(buildSource()));
    const globalUnsub = {
      ID: 'sup-op-1',
      CommunicationEndpointID: endpoint.ID,
      CommunicationSenderID: null,
      CommunicationPreferenceID: null,
      BaseMessageTypeID: null,
      Reason: 'User Unsubscribe',
      Status: 'Active',
      EffectiveAt: new Date('2026-01-01T00:00:00Z'),
      ExpiresAt: null,
    } as MJCommunicationSuppressionEntity;

    const res = gate.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        MessageClass: 'Operational',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [globalUnsub], RecipientJurisdiction: 'US-TX' },
    );
    expect(res.Decision).toBe('Blocked');
    expect(res.Reason).toBe('User Unsubscribe');
  });

  it('fails closed when a rule driver cannot be instantiated or rule parameters are malformed JSON', () => {
    const src = buildSource();
    src.ComplianceRuleTypes.push({
      ID: 'rt-missing',
      Name: 'MissingDriverRule',
      DriverClass: 'NonExistentRuleDriverClass_XYZ',
      Status: 'Active',
    } as never);
    src.ComplianceRegimeRules.push({
      ID: 'rule-missing',
      CommunicationComplianceRegimeID: REG.CAN_SPAM,
      CommunicationComplianceRuleTypeID: 'rt-missing',
      MessageClass: 'Marketing',
      BaseMessageTypeID: null,
      Parameters: '{}',
      Status: 'Active',
    } as never);

    const gateMissing = new ComplianceGate(new JurisdictionResolver(src));
    const missingRes = gateMissing.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        MessageClass: 'Marketing',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [], RecipientJurisdiction: 'US-TX' },
    );
    expect(missingRes.Decision).toBe('Blocked');
    expect(missingRes.Reason).toBe('ComplianceRegime');

    const badJsonSrc = buildSource();
    const firstRule = badJsonSrc.ComplianceRegimeRules[0];
    badJsonSrc.ComplianceRegimeRules[0] = { ...firstRule, Parameters: '{not-valid-json' } as never;
    const gateBadJson = new ComplianceGate(new JurisdictionResolver(badJsonSrc));
    const badJsonRes = gateBadJson.Evaluate(
      {
        Sender: sender,
        SenderAncestors: [],
        Endpoint: endpoint,
        Preference: pref,
        MessageClass: 'Marketing',
        ChannelID: CHANNEL_EMAIL,
        Now: new Date('2026-06-15T14:00:00Z'),
      },
      { Suppressions: [], RecipientJurisdiction: 'US-TX' },
    );
    expect(badJsonRes.Decision).toBe('Blocked');
    expect(badJsonRes.Reason).toBe('ComplianceRegime');
  });

  describe('one-click unsubscribe header for Marketing email, with no regime needed', () => {
    const CHANNEL_SMS = '22222222-2222-2222-2222-222222222222';
    const noRegimes = (): ComplianceMetadataSource => ({ ...buildSource(), ComplianceRegimes: [] });

    /** A regime whose unsubscribe rule asks for nothing: the weakest thing a regime can say. */
    const regimeAskingForNothing = (): ComplianceMetadataSource => {
      const source = buildSource();
      return {
        ...source,
        ComplianceRegimeRules: source.ComplianceRegimeRules.map((r) =>
          r.CommunicationComplianceRuleTypeID === RT.Unsubscribe
            ? ({ ...r, Parameters: JSON.stringify({ oneClickHeader: 'optional', footerLink: 'optional' }) } as MJCommunicationComplianceRegimeRuleEntity)
            : r,
        ),
      };
    };

    const obligationsFor = (source: ComplianceMetadataSource, messageClass: 'Marketing' | 'Operational' | 'Transactional', channelID: string) =>
      new ComplianceGate(new JurisdictionResolver(source)).Evaluate(
        {
          Sender: sender,
          SenderAncestors: [],
          Endpoint: { ...endpoint, BaseMessageTypeID: channelID } as MJCommunicationEndpointEntity,
          Preference: messageClass === 'Marketing' ? pref : undefined,
          MessageClass: messageClass,
          ChannelID: channelID,
          Now: new Date('2026-06-15T14:00:00Z'),
        },
        { Suppressions: [], RecipientJurisdiction: null },
      ).Obligations;

    beforeEach(() => {
      vi.spyOn(CommunicationEngineBase.Instance, 'BaseMessageTypes', 'get').mockReturnValue([
        { ID: CHANNEL_EMAIL, Type: 'Email' },
        { ID: CHANNEL_SMS, Type: 'SMS' },
      ] as MJCommunicationBaseMessageTypeEntity[]);
    });

    it('REGRESSION: requires the header on Marketing email when no regime applies', () => {
      // Every seeded regime ships Disabled, so a new installation used to send marketing mail with
      // no way to unsubscribe.
      const obligations = obligationsFor(noRegimes(), 'Marketing', CHANNEL_EMAIL);

      expect(obligations.RequireOneClickHeader).toBe(true);
      expect(obligations.RequireFooterUnsubscribe).toBe(false);
      expect(obligations.RequireSenderPostalAddress).toBe(false);
    });

    it('does not require it on Operational or Transactional email', () => {
      expect(obligationsFor(noRegimes(), 'Operational', CHANNEL_EMAIL).RequireOneClickHeader).toBe(false);
      expect(obligationsFor(noRegimes(), 'Transactional', CHANNEL_EMAIL).RequireOneClickHeader).toBe(false);
    });

    it('does not require it on a channel that is not email', () => {
      expect(obligationsFor(noRegimes(), 'Marketing', CHANNEL_SMS).RequireOneClickHeader).toBe(false);
    });

    it('keeps it when an applicable regime marks the header optional: a regime can add, not remove', () => {
      const obligations = obligationsFor(regimeAskingForNothing(), 'Marketing', CHANNEL_EMAIL);

      expect(obligations.RequireOneClickHeader).toBe(true);
      expect(obligations.RequireFooterUnsubscribe).toBe(false);
    });
  });

  describe('a Marketing message must name a preference', () => {
    const evaluate = (messageClass: 'Marketing' | 'Operational' | 'Transactional', mode: 'Enforce' | 'Shadow' | 'Off', preference?: MJCommunicationPreferenceEntity) =>
      new ComplianceGate(new JurisdictionResolver({ ...buildSource(), ComplianceRegimes: [] })).Evaluate(
        {
          Sender: { ...sender, EnforcementMode: mode } as MJCommunicationSenderEntity,
          SenderAncestors: [],
          Endpoint: endpoint,
          Preference: preference,
          MessageClass: messageClass,
          ChannelID: CHANNEL_EMAIL,
          Now: new Date('2026-06-15T14:00:00Z'),
        },
        { Suppressions: [], RecipientJurisdiction: null },
      );

    it('blocks Marketing with no preference, and no enforcement mode waives it', () => {
      for (const mode of ['Enforce', 'Shadow', 'Off'] as const) {
        expect(evaluate('Marketing', mode)).toMatchObject({ Decision: 'Blocked', Reason: 'PreferenceRequired' });
      }
    });

    it('allows Marketing sent under a preference', () => {
      expect(evaluate('Marketing', 'Enforce', pref).Decision).toBe('Allowed');
    });

    it('does not ask Operational or Transactional mail for a preference', () => {
      expect(evaluate('Operational', 'Enforce').Decision).toBe('Allowed');
      expect(evaluate('Transactional', 'Enforce').Decision).toBe('Allowed');
    });
  });

  describe('User Unsubscribe isolation across Agent owner and multi-row suppressions', () => {
    const emptyResolver = new JurisdictionResolver({
      Jurisdictions: [],
      JurisdictionMembers: [],
      ComplianceRuleTypes: [],
      ComplianceRegimes: [],
      ComplianceRegimeJurisdictions: [],
      ComplianceRegimeRules: [],
    });

    it('blocks an Agent endpoint when OwnerPrincipal has an active User Unsubscribe suppression even if the Agent principal locally opted in later', () => {
      const owner = { EntityID: '11111111-1111-4111-8111-111111111111', RecordID: 'owner-1' };
      const agent = { EntityID: '22222222-2222-4222-8222-222222222222', RecordID: 'agent-1' };
      const gate = new ComplianceGate(emptyResolver);

      const res = gate.Evaluate(
        {
          Sender: {
            ID: '44444444-4444-4444-8444-444444444444',
            EnforcementMode: 'Enforce',
            JurisdictionID: null,
          } as MJCommunicationSenderEntity,
          SenderAncestors: [],
          Principal: agent,
          Endpoint: {
            ID: '33333333-3333-4333-8333-333333333333',
            Status: 'Active',
            EndpointKind: 'Agent',
            OwnerPrincipalEntityID: owner.EntityID,
            OwnerPrincipalRecordID: owner.RecordID,
          } as MJCommunicationEndpointEntity,
          Preference: {
            ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            Name: 'Newsletter',
            Status: 'Active',
            MessageClass: 'Marketing',
            DefaultState: 'Opted In',
          } as MJCommunicationPreferenceEntity,
          MessageClass: 'Marketing',
          ChannelID: '11111111-1111-4111-8111-111111111119',
          PrincipalPreference: {
            EntityID: agent.EntityID,
            RecordID: agent.RecordID,
            State: 'Opted In',
            OptInMethod: 'Double',
            ConsentSource: 'Signup Form',
            ConsentAt: new Date('2026-02-01T00:00:00Z'),
            ConfirmedAt: new Date('2026-02-01T00:00:00Z'),
            CommunicationLogID: null,
          } as MJCommunicationPrincipalPreferenceEntity,
          OwnerPrincipal: owner,
          OwnerPrincipalPreference: undefined,
          Now: new Date('2026-03-01T00:00:00Z'),
        },
        {
          Suppressions: [
            {
              ID: 'supp-owner-unsub',
              Status: 'Active',
              ExpiresAt: null,
              CommunicationEndpointID: null,
              EntityID: owner.EntityID,
              RecordID: owner.RecordID,
              CommunicationSenderID: null,
              BaseMessageTypeID: null,
              CommunicationPreferenceID: null,
              Reason: 'User Unsubscribe',
              EffectiveAt: new Date('2026-01-10T00:00:00Z'),
            } as MJCommunicationSuppressionEntity,
          ],
        },
      );

      expect(res.Decision).toBe('Blocked');
      expect(res.Reason).toBe('User Unsubscribe');
      expect(res.SuppressionID).toBe('supp-owner-unsub');
    });

    it('blocks an Agent endpoint when the Agent principal has an active User Unsubscribe suppression even if OwnerPrincipal locally opted in later', () => {
      const owner = { EntityID: '11111111-1111-4111-8111-111111111111', RecordID: 'owner-2' };
      const agent = { EntityID: '22222222-2222-4222-8222-222222222222', RecordID: 'agent-2' };
      const gate = new ComplianceGate(emptyResolver);

      const res = gate.Evaluate(
        {
          Sender: {
            ID: '44444444-4444-4444-8444-444444444444',
            EnforcementMode: 'Enforce',
            JurisdictionID: null,
          } as MJCommunicationSenderEntity,
          SenderAncestors: [],
          Principal: agent,
          Endpoint: {
            ID: '33333333-3333-4333-8333-333333333333',
            Status: 'Active',
            EndpointKind: 'Agent',
            OwnerPrincipalEntityID: owner.EntityID,
            OwnerPrincipalRecordID: owner.RecordID,
          } as MJCommunicationEndpointEntity,
          Preference: {
            ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            Name: 'Newsletter',
            Status: 'Active',
            MessageClass: 'Marketing',
            DefaultState: 'Opted In',
          } as MJCommunicationPreferenceEntity,
          MessageClass: 'Marketing',
          ChannelID: '11111111-1111-4111-8111-111111111119',
          PrincipalPreference: undefined,
          OwnerPrincipal: owner,
          OwnerPrincipalPreference: {
            EntityID: owner.EntityID,
            RecordID: owner.RecordID,
            State: 'Opted In',
            OptInMethod: 'Double',
            ConsentSource: 'Signup Form',
            ConsentAt: new Date('2026-02-01T00:00:00Z'),
            ConfirmedAt: new Date('2026-02-01T00:00:00Z'),
            CommunicationLogID: null,
          } as MJCommunicationPrincipalPreferenceEntity,
          Now: new Date('2026-03-01T00:00:00Z'),
        },
        {
          Suppressions: [
            {
              ID: 'supp-agent-unsub',
              Status: 'Active',
              ExpiresAt: null,
              CommunicationEndpointID: null,
              EntityID: agent.EntityID,
              RecordID: agent.RecordID,
              CommunicationSenderID: null,
              BaseMessageTypeID: null,
              CommunicationPreferenceID: null,
              Reason: 'User Unsubscribe',
              EffectiveAt: new Date('2026-01-10T00:00:00Z'),
            } as MJCommunicationSuppressionEntity,
          ],
        },
      );

      expect(res.Decision).toBe('Blocked');
      expect(res.Reason).toBe('User Unsubscribe');
      expect(res.SuppressionID).toBe('supp-agent-unsub');
    });

    it('allows an Agent endpoint when OwnerPrincipal itself resubscribes via Option B strictly after its User Unsubscribe suppression', () => {
      const owner = { EntityID: '11111111-1111-4111-8111-111111111111', RecordID: 'owner-3' };
      const agent = { EntityID: '22222222-2222-4222-8222-222222222222', RecordID: 'agent-3' };
      const gate = new ComplianceGate(emptyResolver);

      const res = gate.Evaluate(
        {
          Sender: {
            ID: '44444444-4444-4444-8444-444444444444',
            EnforcementMode: 'Enforce',
            JurisdictionID: null,
          } as MJCommunicationSenderEntity,
          SenderAncestors: [],
          Principal: agent,
          Endpoint: {
            ID: '33333333-3333-4333-8333-333333333333',
            Status: 'Active',
            EndpointKind: 'Agent',
            OwnerPrincipalEntityID: owner.EntityID,
            OwnerPrincipalRecordID: owner.RecordID,
          } as MJCommunicationEndpointEntity,
          Preference: {
            ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            Name: 'Newsletter',
            Status: 'Active',
            MessageClass: 'Marketing',
            DefaultState: 'Opted In',
          } as MJCommunicationPreferenceEntity,
          MessageClass: 'Marketing',
          ChannelID: '11111111-1111-4111-8111-111111111119',
          PrincipalPreference: {
            EntityID: agent.EntityID,
            RecordID: agent.RecordID,
            State: 'Opted In',
            OptInMethod: 'Double',
            ConsentSource: 'Signup Form',
            ConsentAt: new Date('2026-02-01T00:00:00Z'),
            ConfirmedAt: new Date('2026-02-01T00:00:00Z'),
            CommunicationLogID: null,
          } as MJCommunicationPrincipalPreferenceEntity,
          OwnerPrincipal: owner,
          OwnerPrincipalPreference: {
            EntityID: owner.EntityID,
            RecordID: owner.RecordID,
            State: 'Opted In',
            OptInMethod: 'Double',
            ConsentSource: 'Preference Center',
            ConsentAt: new Date('2026-02-05T00:00:00Z'),
            ConfirmedAt: new Date('2026-02-05T00:00:00Z'),
            CommunicationLogID: null,
          } as MJCommunicationPrincipalPreferenceEntity,
          Now: new Date('2026-03-01T00:00:00Z'),
        },
        {
          Suppressions: [
            {
              ID: 'supp-owner-unsub-old',
              Status: 'Active',
              ExpiresAt: null,
              CommunicationEndpointID: null,
              EntityID: owner.EntityID,
              RecordID: owner.RecordID,
              CommunicationSenderID: null,
              BaseMessageTypeID: null,
              CommunicationPreferenceID: null,
              Reason: 'User Unsubscribe',
              EffectiveAt: new Date('2026-01-10T00:00:00Z'),
            } as MJCommunicationSuppressionEntity,
          ],
        },
      );

      expect(res.Decision).toBe('Allowed');
      expect(res.AuditSnapshot.OverrideApplied).toBe('OptionB:PreferenceResubscribe');
    });

    it('blocks when a newer User Unsubscribe row post-dates a resubscribe even if an older User Unsubscribe row appears first', () => {
      const human = { EntityID: '11111111-1111-4111-8111-111111111111', RecordID: 'human-1' };
      const gate = new ComplianceGate(emptyResolver);
      const res = gate.Evaluate(
        {
          Sender: {
            ID: '44444444-4444-4444-8444-444444444444',
            EnforcementMode: 'Enforce',
            JurisdictionID: null,
          } as MJCommunicationSenderEntity,
          SenderAncestors: [],
          Principal: human,
          Endpoint: {
            ID: '33333333-3333-4333-8333-333333333333',
            Status: 'Active',
            EndpointKind: 'Human',
          } as MJCommunicationEndpointEntity,
          Preference: {
            ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            Name: 'Newsletter',
            Status: 'Active',
            MessageClass: 'Marketing',
            DefaultState: 'Opted In',
          } as MJCommunicationPreferenceEntity,
          MessageClass: 'Marketing',
          ChannelID: '11111111-1111-4111-8111-111111111119',
          PrincipalPreference: {
            EntityID: human.EntityID,
            RecordID: human.RecordID,
            State: 'Opted In',
            OptInMethod: 'Double',
            ConsentSource: 'Signup Form',
            ConsentAt: new Date('2026-02-01T00:00:00Z'),
            ConfirmedAt: new Date('2026-02-01T00:00:00Z'),
            CommunicationLogID: null,
          } as MJCommunicationPrincipalPreferenceEntity,
          Now: new Date('2026-04-01T00:00:00Z'),
        },
        {
          Suppressions: [
            {
              ID: 'supp-old',
              Status: 'Active',
              ExpiresAt: null,
              CommunicationEndpointID: null,
              EntityID: human.EntityID,
              RecordID: human.RecordID,
              CommunicationSenderID: null,
              BaseMessageTypeID: null,
              CommunicationPreferenceID: null,
              Reason: 'User Unsubscribe',
              EffectiveAt: new Date('2026-01-01T00:00:00Z'),
            } as MJCommunicationSuppressionEntity,
            {
              ID: 'supp-newer',
              Status: 'Active',
              ExpiresAt: null,
              CommunicationEndpointID: '33333333-3333-4333-8333-333333333333',
              EntityID: null,
              RecordID: null,
              CommunicationSenderID: null,
              BaseMessageTypeID: null,
              CommunicationPreferenceID: null,
              Reason: 'User Unsubscribe',
              EffectiveAt: new Date('2026-03-01T00:00:00Z'),
            } as MJCommunicationSuppressionEntity,
          ],
        },
      );

      expect(res.Decision).toBe('Blocked');
      expect(res.SuppressionID).toBe('supp-newer');
    });
  });

  describe('Agent endpoint OwnerPrincipalPreference expiry & opt-in regime enforcement', () => {
    const makeRegimeGate = (model: 'opt-in' | 'opt-out', extraRules: Array<{
      ID: string;
      RuleTypeID: string;
      RuleTypeName: string;
      DriverClass: string;
      Parameters: string;
    }> = []) => {
      const ruleTypes = [
        { ID: 'rt-cm', Name: 'ConsentModel', DriverClass: 'ConsentModelRuleDriver', Status: 'Active' },
        { ID: 'rt-exp', Name: 'ConsentExpiry', DriverClass: 'ConsentExpiryRuleDriver', Status: 'Active' },
        ...extraRules.map((r) => ({ ID: r.RuleTypeID, Name: r.RuleTypeName, DriverClass: r.DriverClass, Status: 'Active' })),
      ];
      const rules = [
        {
          ID: 'r-cm',
          CommunicationComplianceRegimeID: 'reg-1',
          CommunicationComplianceRuleTypeID: 'rt-cm',
          BaseMessageTypeID: null,
          MessageClass: 'Marketing',
          Parameters: JSON.stringify({ model, softOptIn: false }),
          Status: 'Active',
        },
        {
          ID: 'r-exp',
          CommunicationComplianceRegimeID: 'reg-1',
          CommunicationComplianceRuleTypeID: 'rt-exp',
          BaseMessageTypeID: null,
          MessageClass: 'Marketing',
          Parameters: JSON.stringify({ maxDays: 365 }),
          Status: 'Active',
        },
        ...extraRules.map((r) => ({
          ID: r.ID,
          CommunicationComplianceRegimeID: 'reg-1',
          CommunicationComplianceRuleTypeID: r.RuleTypeID,
          BaseMessageTypeID: null,
          MessageClass: 'Marketing',
          Parameters: r.Parameters,
          Status: 'Active',
        })),
      ];
      return new ComplianceGate(
        new JurisdictionResolver({
          Jurisdictions: [{ ID: 'jur-1', Code: 'CA', Name: 'Canada', Type: 'Country', Status: 'Active' }],
          JurisdictionMembers: [],
          ComplianceRuleTypes: ruleTypes,
          ComplianceRegimes: [
            { ID: 'reg-1', Name: 'TestRegime', AppliesBy: 'Recipient', AppliesWhenJurisdictionUnknown: true, Status: 'Active' },
          ],
          ComplianceRegimeJurisdictions: [{ ID: 'rj-1', CommunicationComplianceRegimeID: 'reg-1', JurisdictionID: 'jur-1' }],
          ComplianceRegimeRules: rules,
        } as never),
      );
    };

    const baseCtx = {
      Sender: { ID: 's1', EnforcementMode: 'Enforce', JurisdictionID: null } as MJCommunicationSenderEntity,
      SenderAncestors: [] as string[],
      Endpoint: {
        ID: 'ep-agent',
        Status: 'Active',
        EndpointKind: 'Agent',
        OwnerPrincipalEntityID: '11111111-1111-4111-8111-111111111111',
        OwnerPrincipalRecordID: 'owner-1',
      } as MJCommunicationEndpointEntity,
      Preference: {
        ID: 'p1',
        Name: 'News',
        Status: 'Active',
        MessageClass: 'Marketing',
        DefaultState: 'Opted Out',
      } as MJCommunicationPreferenceEntity,
      MessageClass: 'Marketing' as const,
      ChannelID: '11111111-1111-4111-8111-111111111119',
      Now: new Date('2026-06-15T12:00:00Z'),
    };

    it('blocks an Agent endpoint when OwnerPrincipalPreference is expired and allows valid OwnerPrincipalPreference under an opt-in regime', () => {
      // 1. Expired OwnerPrincipalPreference MUST block on Agent endpoint even under opt-out ConsentModel
      const expiredRes = makeRegimeGate('opt-out').Evaluate(
        {
          ...baseCtx,
          OwnerPrincipalPreference: {
            State: 'Opted In',
            OptInMethod: 'Double',
            ConsentSource: 'Signup Form',
            ConsentAt: new Date('2026-01-01T00:00:00Z'),
            ExpiresAt: new Date('2026-05-01T00:00:00Z'),
          } as MJCommunicationPrincipalPreferenceEntity,
        },
        { Suppressions: [], RecipientJurisdiction: 'CA' },
      );
      expect(expiredRes.Decision).toBe('Blocked');

      // 2. Valid unexpired OwnerPrincipalPreference MUST satisfy opt-in ConsentModel (CASL/GDPR)
      const validRes = makeRegimeGate('opt-in').Evaluate(
        {
          ...baseCtx,
          OwnerPrincipalPreference: {
            State: 'Opted In',
            OptInMethod: 'Double',
            ConsentSource: 'Signup Form',
            ConsentAt: new Date('2026-06-01T00:00:00Z'),
            ExpiresAt: null,
          } as MJCommunicationPrincipalPreferenceEntity,
        },
        { Suppressions: [], RecipientJurisdiction: 'CA' },
      );
      expect(validRes.Decision).toBe('Allowed');
    });

    it('blocks an Agent endpoint when OwnerPrincipalPreference is expired by ExpiresAt or maxDays even if Agent PrincipalPreference is valid and unexpired', () => {
      const validAgentPref = {
        State: 'Opted In',
        OptInMethod: 'Double',
        ConsentSource: 'Signup Form',
        ConsentAt: new Date('2026-06-10T00:00:00Z'),
        ExpiresAt: null,
      } as MJCommunicationPrincipalPreferenceEntity;

      // Owner expired by ExpiresAt under a regime with ConsentExpiry
      const expiredOwnerWithAgentPref = makeRegimeGate('opt-in').Evaluate(
        {
          ...baseCtx,
          PrincipalPreference: validAgentPref,
          OwnerPrincipalPreference: {
            State: 'Opted In',
            OptInMethod: 'Double',
            ConsentSource: 'Signup Form',
            ConsentAt: new Date('2026-01-01T00:00:00Z'),
            ExpiresAt: new Date('2026-05-01T00:00:00Z'),
          } as MJCommunicationPrincipalPreferenceEntity,
        },
        { Suppressions: [], RecipientJurisdiction: 'CA' },
      );
      expect(expiredOwnerWithAgentPref.Decision).toBe('Blocked');

      // Owner expired by maxDays (ConsentAt > 365 days old) even when ExpiresAt is null
      const maxDaysExpiredOwner = makeRegimeGate('opt-in').Evaluate(
        {
          ...baseCtx,
          PrincipalPreference: validAgentPref,
          OwnerPrincipalPreference: {
            State: 'Opted In',
            OptInMethod: 'Double',
            ConsentSource: 'Signup Form',
            ConsentAt: new Date('2025-01-01T00:00:00Z'),
            ExpiresAt: null,
          } as MJCommunicationPrincipalPreferenceEntity,
        },
        { Suppressions: [], RecipientJurisdiction: 'CA' },
      );
      expect(maxDaysExpiredOwner.Decision).toBe('Blocked');

      // Direct ExpiresAt <= Now check blocks unconditionally even when no ConsentExpiry regime rule is active
      const noRegimeGate = new ComplianceGate(
        new JurisdictionResolver({
          Jurisdictions: [],
          JurisdictionMembers: [],
          ComplianceRuleTypes: [],
          ComplianceRegimes: [],
          ComplianceRegimeJurisdictions: [],
          ComplianceRegimeRules: [],
        }),
      );
      const directExpiredOwner = noRegimeGate.Evaluate(
        {
          ...baseCtx,
          PrincipalPreference: validAgentPref,
          OwnerPrincipalPreference: {
            State: 'Opted In',
            OptInMethod: 'Double',
            ConsentSource: 'Signup Form',
            ConsentAt: new Date('2026-01-01T00:00:00Z'),
            ExpiresAt: new Date('2026-05-01T00:00:00Z'),
          } as MJCommunicationPrincipalPreferenceEntity,
        },
        { Suppressions: [] },
      );
      expect(directExpiredOwner.Decision).toBe('Blocked');
    });

    it('evaluates RequireDoubleOptIn and TrackingConsent against OwnerPrincipalPreference when Agent PrincipalPreference is absent', () => {
      const doiGate = makeRegimeGate('opt-in', [
        {
          ID: 'r-doi',
          RuleTypeID: 'rt-doi',
          RuleTypeName: 'RequireDoubleOptIn',
          DriverClass: 'RequireDoubleOptInRuleDriver',
          Parameters: JSON.stringify({ required: true }),
        },
        {
          ID: 'r-track',
          RuleTypeID: 'rt-track',
          RuleTypeName: 'TrackingConsent',
          DriverClass: 'TrackingConsentRuleDriver',
          Parameters: JSON.stringify({ openPixel: 'consent-required', clickTracking: 'consent-required' }),
        },
      ]);

      const singleOptInOwner = doiGate.Evaluate(
        {
          ...baseCtx,
          OwnerPrincipalPreference: {
            State: 'Opted In',
            OptInMethod: 'Single',
            ConsentSource: 'Signup Form',
            ConsentAt: new Date('2026-06-01T00:00:00Z'),
            ExpiresAt: null,
          } as MJCommunicationPrincipalPreferenceEntity,
        },
        { Suppressions: [], RecipientJurisdiction: 'CA' },
      );
      expect(singleOptInOwner.Decision).toBe('Blocked');

      const doubleOptInOwner = doiGate.Evaluate(
        {
          ...baseCtx,
          OwnerPrincipalPreference: {
            State: 'Opted In',
            OptInMethod: 'Double',
            ConsentSource: 'Signup Form',
            ConsentAt: new Date('2026-06-01T00:00:00Z'),
            ExpiresAt: null,
          } as MJCommunicationPrincipalPreferenceEntity,
        },
        { Suppressions: [], RecipientJurisdiction: 'CA' },
      );
      expect(doubleOptInOwner.Decision).toBe('Allowed');
      expect(doubleOptInOwner.Obligations.AllowOpenPixel).toBe(true);
      expect(doubleOptInOwner.Obligations.AllowClickTracking).toBe(true);
    });
  });

  describe('Agent owner external opt-in without local OwnerPrincipalPreference', () => {
    it('allows valid external owner opt-in when OwnerPrincipalPreference is absent and blocks expired external owner opt-in even if Agent PrincipalPreference is valid', () => {
      const owner = { EntityID: '11111111-1111-4111-8111-111111111111', RecordID: 'owner-ext-1' };
      const agent = { EntityID: '22222222-2222-4222-8222-222222222222', RecordID: 'agent-ext-1' };
      const gate = new ComplianceGate(
        new JurisdictionResolver({
          Jurisdictions: [{ ID: 'jur-ca', Code: 'CA', Name: 'Canada', Type: 'Country', Status: 'Active' }],
          JurisdictionMembers: [],
          ComplianceRuleTypes: [
            { ID: 'rt-cm', Name: 'ConsentModel', DriverClass: 'ConsentModelRuleDriver', Status: 'Active' },
            { ID: 'rt-exp', Name: 'ConsentExpiry', DriverClass: 'ConsentExpiryRuleDriver', Status: 'Active' },
          ],
          ComplianceRegimes: [
            { ID: 'reg-casl', Name: 'CASL', AppliesBy: 'Recipient', AppliesWhenJurisdictionUnknown: true, Status: 'Active' },
          ],
          ComplianceRegimeJurisdictions: [{ ID: 'rj-ca', CommunicationComplianceRegimeID: 'reg-casl', JurisdictionID: 'jur-ca' }],
          ComplianceRegimeRules: [
            {
              ID: 'r-cm',
              CommunicationComplianceRegimeID: 'reg-casl',
              CommunicationComplianceRuleTypeID: 'rt-cm',
              BaseMessageTypeID: null,
              MessageClass: 'Marketing',
              Parameters: JSON.stringify({ model: 'opt-in', softOptIn: false }),
              Status: 'Active',
            },
            {
              ID: 'r-exp',
              CommunicationComplianceRegimeID: 'reg-casl',
              CommunicationComplianceRuleTypeID: 'rt-exp',
              BaseMessageTypeID: null,
              MessageClass: 'Marketing',
              Parameters: JSON.stringify({ maxDays: 90 }),
              Status: 'Active',
            },
          ],
        } as never),
      );

      const baseCtx = {
        Sender: { ID: 's1', EnforcementMode: 'Enforce', JurisdictionID: null } as MJCommunicationSenderEntity,
        SenderAncestors: [] as string[],
        Principal: agent,
        Endpoint: {
          ID: 'ep-agent-1',
          Status: 'Active',
          EndpointKind: 'Agent',
          OwnerPrincipalEntityID: owner.EntityID,
          OwnerPrincipalRecordID: owner.RecordID,
        } as MJCommunicationEndpointEntity,
        Preference: {
          ID: 'p1',
          Name: 'News',
          Status: 'Active',
          MessageClass: 'Marketing',
          DefaultState: 'Opted Out',
        } as MJCommunicationPreferenceEntity,
        MessageClass: 'Marketing' as const,
        ChannelID: '11111111-1111-4111-8111-111111111119',
        OwnerPrincipal: owner,
        OwnerPrincipalPreference: undefined,
        Now: new Date('2026-06-15T12:00:00Z'),
      };

      const allowed = gate.Evaluate(baseCtx, {
        Suppressions: [],
        RecipientJurisdiction: 'CA',
        OwnerExternalBridgeDecisions: [
          { BridgeKey: 'crm', Principal: owner, Decision: { State: 'Opted In', ConsentAt: new Date('2026-06-01T00:00:00Z') } },
        ],
      });
      expect(allowed.Decision).toBe('Allowed');

      const expiredOwner = gate.Evaluate(
        {
          ...baseCtx,
          PrincipalPreference: {
            State: 'Opted In',
            OptInMethod: 'Double',
            ConsentSource: 'Signup Form',
            ConsentAt: new Date('2026-06-10T00:00:00Z'),
            ExpiresAt: null,
          } as MJCommunicationPrincipalPreferenceEntity,
        },
        {
          Suppressions: [],
          RecipientJurisdiction: 'CA',
          OwnerExternalBridgeDecisions: [
            { BridgeKey: 'crm', Principal: owner, Decision: { State: 'Opted In', ConsentAt: new Date('2026-01-01T00:00:00Z') } },
          ],
        },
      );
      expect(expiredOwner.Decision).toBe('Blocked');

      // Owner external opt-in MUST still never override a local Opted Out row on the Agent's own PrincipalPreference
      const localAgentOptOut = gate.Evaluate(
        {
          ...baseCtx,
          PrincipalPreference: {
            State: 'Opted Out',
            OptInMethod: null,
            ConsentSource: 'Preference Center',
            ConsentAt: new Date('2026-05-01T00:00:00Z'),
            ExpiresAt: null,
          } as MJCommunicationPrincipalPreferenceEntity,
        },
        {
          Suppressions: [],
          RecipientJurisdiction: 'CA',
          OwnerExternalBridgeDecisions: [
            { BridgeKey: 'crm', Principal: owner, Decision: { State: 'Opted In', ConsentAt: new Date('2026-06-01T00:00:00Z') } },
          ],
        },
      );
      expect(localAgentOptOut.Decision).toBe('Blocked');
    });
  });
});
