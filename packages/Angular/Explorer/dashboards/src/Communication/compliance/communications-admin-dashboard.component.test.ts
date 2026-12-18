import '@angular/compiler';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangeDetectorRef } from '@angular/core';
import type {
  MJCommunicationComplianceRegimeEntity,
  MJCommunicationComplianceRegimeJurisdictionEntity,
  MJCommunicationComplianceRegimeRuleEntity,
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationEndpointEntity,
  MJCommunicationPrincipalEntity,
  MJCommunicationPrincipalPreferenceEntity,
  MJCommunicationSenderEntity,
  MJCommunicationSendingDomainEntity,
  MJCommunicationSuppressionEntity,
  MJJurisdictionEntity,
} from '@memberjunction/core-entities';
import { EntityInfo, RunView } from '@memberjunction/core';
import { CommsPoliciesPrincipalsTabComponent } from './comms-policies-principals-tab.component';
import { CommsGateSimulatorTabComponent } from './comms-gate-simulator-tab.component';
import { CommsSendingDomainsTabComponent } from './comms-sending-domains-tab.component';
import { CommsEndpointsSuppressionsTabComponent } from './comms-endpoints-suppressions-tab.component';
import { CommsPrincipalPreferencesTabComponent } from './comms-principal-preferences-tab.component';
import { CommsRegimesJurisdictionsTabComponent } from './comms-regimes-jurisdictions-tab.component';
import { CommunicationsAdminDashboardComponent } from './communications-admin-dashboard.component';
import { CommunicationComplianceAdminResourceComponent } from './communication-compliance-admin-resource.component';
import type { CommsAdminLoadedMetadata } from './communications-admin.types';

vi.mock('@angular/core', async () => {
  const actual = await vi.importActual<typeof import('@angular/core')>('@angular/core');
  return {
    ...actual,
    inject: () => ({ markForCheck: vi.fn(), detectChanges: vi.fn() } as Partial<ChangeDetectorRef> as ChangeDetectorRef),
  };
});

describe('Communications Admin Dashboard Components', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('CommsPoliciesPrincipalsTabComponent edits and saves principal slot mappings while preserving existing config', async () => {
    const tab = new CommsPoliciesPrincipalsTabComponent();
    const refreshSpy = vi.fn();
    tab.RefreshRequested.subscribe(refreshSpy);

    const principal = {
      ID: 'prin-1',
      Name: 'Contacts',
      Entity: 'Contacts',
      Configuration: JSON.stringify({ CustomFlag: true, Slots: { FullName: 'Name', Jurisdiction: 'Country' } }),
      Save: vi.fn().mockResolvedValue(true),
    } as Partial<MJCommunicationPrincipalEntity> as MJCommunicationPrincipalEntity;

    tab.EditSlots(principal);
    expect(tab.SlotForm.FullName).toBe('Name');
    expect(tab.SlotForm.Jurisdiction).toBe('Country');

    tab.SlotForm.Timezone = 'Timezone';
    tab.SlotForm.IsExistingCustomer = 'IsActiveCustomer';
    await tab.SaveSlots();

    expect(principal.Save).toHaveBeenCalledTimes(1);
    const saved = JSON.parse(principal.Configuration!) as { CustomFlag: boolean; Slots: Record<string, string> };
    expect(saved.CustomFlag).toBe(true);
    expect(saved.Slots).toEqual({
      FullName: 'Name',
      Jurisdiction: 'Country',
      Timezone: 'Timezone',
      IsExistingCustomer: 'IsActiveCustomer',
    });
    expect(tab.SelectedPrincipal).toBeNull();
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  it('CommsGateSimulatorTabComponent executes SimulateCommsComplianceGate on server via ExecuteGQL', async () => {
    const tab = new CommsGateSimulatorTabComponent();
    const routeOp = vi.fn().mockResolvedValue({
      Success: true,
      Output: {
        Success: true,
        Decision: 'Allowed',
        ResultJSON: JSON.stringify({
          Decision: 'Allowed',
          Obligations: {
            RequireOneClickHeader: true,
            RequireFooterUnsubscribe: true,
            RequireSenderPostalAddress: false,
            AllowOpenPixel: true,
            AllowClickTracking: true,
          },
          AuditSnapshot: {
            EnforcementMode: 'Enforce',
            ApplicableRegimes: ['CAN-SPAM'],
            ExpandedRecipientJurisdictions: ['US'],
            ExpandedSenderJurisdictions: [],
            MergedRules: {},
          },
        }),
      },
    });
    Object.defineProperty(tab, 'ProviderToUse', { get: () => ({ RouteOperation: routeOp }) });

    tab.Metadata = {
      Senders: [{ ID: 'sender-1', Name: 'Default' } as Partial<MJCommunicationSenderEntity> as MJCommunicationSenderEntity],
      Principals: [],
      Preferences: [],
      Jurisdictions: [],
      JurisdictionMembers: [],
      Regimes: [],
      RegimeJurisdictions: [],
      RegimeRules: [],
      RuleTypes: [],
      SuppressionPolicies: [],
      SendingDomains: [],
      EntityCommMessageTypes: [],
    } as Partial<CommsAdminLoadedMetadata> as CommsAdminLoadedMetadata;

    await tab.RunSimulation();

    expect(routeOp).toHaveBeenCalledWith('Communications.SimulateComplianceGate', {
      SenderID: 'sender-1',
      PrincipalID: undefined,
      RecordID: undefined,
      PreferenceID: undefined,
      MessageClass: 'Marketing',
      RecipientJurisdictionID: undefined,
    });
    expect(tab.DecisionResult?.Decision).toBe('Allowed');
    expect(tab.DecisionResult?.AuditSnapshot.ApplicableRegimes).toEqual(['CAN-SPAM']);
    expect(tab.ErrorMessage).toBe('');
  });

  it('CommsSendingDomainsTabComponent calls CreateSendingDomain and VerifySendingDomain remote operations', async () => {
    const tab = new CommsSendingDomainsTabComponent();
    const refreshSpy = vi.fn();
    tab.RefreshRequested.subscribe(refreshSpy);

    const routeOp = vi
      .fn()
      .mockResolvedValueOnce({
        Success: true,
        Output: {
          Success: true,
          Status: 'Pending',
          ProviderDomainID: 'sg-dom-1',
          DNSRecordsJSON: JSON.stringify([
            { Type: 'CNAME', Purpose: 'DKIM', Host: 's1._domainkey.example.com', Value: 's1.sendgrid.net', Validated: false },
          ]),
        },
      })
      .mockResolvedValueOnce({
        Success: true,
        Output: {
          Success: true,
          Verified: true,
          Status: 'Verified',
          DNSRecordsJSON: JSON.stringify([
            { Type: 'CNAME', Purpose: 'DKIM', Host: 's1._domainkey.example.com', Value: 's1.sendgrid.net', Validated: true },
          ]),
        },
      });
    Object.defineProperty(tab, 'ProviderToUse', { get: () => ({ RouteOperation: routeOp }) });

    const domain = {
      ID: 'dom-1',
      Domain: 'example.com',
      Status: 'Pending',
      ProviderDomainID: null,
      DNSRecords: null,
      LastVerifiedAt: null,
      VerifiedAt: null,
    } as Partial<MJCommunicationSendingDomainEntity> as MJCommunicationSendingDomainEntity;

    await tab.GenerateDnsRecords(domain);
    expect(routeOp).toHaveBeenNthCalledWith(1, 'Communications.CreateSendingDomain', {
      DomainID: 'dom-1',
      AutomaticSecurity: true,
    });
    expect(domain.ProviderDomainID).toBe('sg-dom-1');
    expect(tab.SelectedRecords).toHaveLength(1);

    await tab.VerifyDns(domain);
    expect(routeOp).toHaveBeenNthCalledWith(2, 'Communications.VerifySendingDomain', { DomainID: 'dom-1' });
    expect(domain.Status).toBe('Verified');
    expect(domain.VerifiedAt).toBeInstanceOf(Date);
    expect(tab.StatusMessage).toContain('Verified');
    expect(refreshSpy).toHaveBeenCalledTimes(2);
  });

  it('CommsEndpointsSuppressionsTabComponent revokes suppression and blocks endpoints via remote operations', async () => {
    const tab = new CommsEndpointsSuppressionsTabComponent();
    const searchSpy = vi.spyOn(tab, 'Search').mockResolvedValue(undefined);
    const routeOp = vi
      .fn()
      .mockResolvedValueOnce({
        Success: true,
        Output: {
          Success: true,
          WarningMessage: 'SendGrid returned 404 (already cleared)',
        },
      })
      .mockResolvedValueOnce({
        Success: true,
        Output: {
          Success: true,
          SuppressionID: 'supp-new-1',
        },
      });
    Object.defineProperty(tab, 'ProviderToUse', { get: () => ({ RouteOperation: routeOp }) });

    const supp = { ID: 'supp-1', Status: 'Active' } as Partial<MJCommunicationSuppressionEntity> as MJCommunicationSuppressionEntity;
    await tab.RevokeSuppression(supp);

    expect(routeOp).toHaveBeenNthCalledWith(1, 'Communications.RevokeSuppression', {
      SuppressionID: 'supp-1',
    });
    expect(tab.ErrorMessage).toContain('SendGrid returned 404');

    const endpoint = { ID: 'ep-1' } as Partial<MJCommunicationEndpointEntity> as MJCommunicationEndpointEntity;
    await tab.AddAdminBlock(endpoint);
    expect(routeOp).toHaveBeenNthCalledWith(2, 'Communications.BlockEndpoint', {
      EndpointID: 'ep-1',
    });
    expect(searchSpy).toHaveBeenCalledTimes(2);
  });

  it('CommunicationComplianceAdminResourceComponent exposes display name and icon class', async () => {
    const res = new CommunicationComplianceAdminResourceComponent();
    expect(await res.GetResourceDisplayName({} as never)).toBe('Compliance & Admin');
    expect(await res.GetResourceIconClass({} as never)).toBe('fa-solid fa-shield-halved');
  });

  it('CommsEndpointsSuppressionsTabComponent previews and executes GDPR PII erasure', async () => {
    const tab = new CommsEndpointsSuppressionsTabComponent();
    const searchSpy = vi.spyOn(tab, 'Search').mockResolvedValue(undefined);
    const routeOp = vi
      .fn()
      .mockResolvedValueOnce({
        Success: true,
        Output: {
          Success: true,
          Found: true,
          DryRun: true,
          ScrubbedLogs: 12,
          ScrubbedActivities: 34,
          ScrubbedAuditLogs: 0,
        },
      })
      .mockResolvedValueOnce({
        Success: true,
        Output: {
          Success: true,
          Found: true,
          DryRun: false,
          ScrubbedLogs: 12,
          ScrubbedActivities: 34,
          ScrubbedAuditLogs: 0,
        },
      });
    Object.defineProperty(tab, 'ProviderToUse', { get: () => ({ RouteOperation: routeOp }) });

    const endpoint = {
      ID: 'ep-gdpr-1',
      NormalizedValue: 'user@example.com',
      Status: 'Active',
    } as Partial<MJCommunicationEndpointEntity> as MJCommunicationEndpointEntity;

    await tab.RequestEraseEndpointPII(endpoint);
    expect(routeOp).toHaveBeenNthCalledWith(1, 'Communications.EraseEndpointPII', {
      EndpointID: 'ep-gdpr-1',
      DryRun: true,
    });
    expect(tab.ShowEraseModal).toBe(true);
    expect(tab.ErasePreview?.ScrubbedLogs).toBe(12);
    expect(tab.ErasePreview?.ScrubbedActivities).toBe(34);

    await tab.ConfirmEraseEndpointPII();
    expect(routeOp).toHaveBeenNthCalledWith(2, 'Communications.EraseEndpointPII', {
      EndpointID: 'ep-gdpr-1',
      DryRun: false,
    });
    expect(tab.ShowEraseModal).toBe(false);
    expect(tab.StatusMessage).toContain('12 log(s)');
    expect(searchSpy).toHaveBeenCalledTimes(1);
  });

  it('CommsPrincipalPreferencesTabComponent delegates transitions to Communications.TransitionPrincipalPreference and preserves state on failure', async () => {
    const tab = new CommsPrincipalPreferencesTabComponent();
    const routeSpy = vi.fn().mockResolvedValueOnce({
      Success: true,
      Output: {
        Success: true,
        PrincipalPreferenceID: 'pp-1',
        State: 'Opted In',
        ConfirmedAt: '2026-12-18T12:00:00.000Z',
        ConsentSource: 'Admin',
        ChangedByUserID: 'user-admin-1',
        ConsentAuditLogID: 'audit-1',
      },
    });
    Object.defineProperty(tab, 'ProviderToUse', {
      get: () => ({ CurrentUser: { ID: 'user-admin-1' }, RouteOperation: routeSpy }),
    });

    const pendingRow = {
      ID: 'pp-1',
      Entity: 'Contacts',
      RecordID: 'rec-1',
      CommunicationPreferenceID: 'pref-1',
      CommunicationPreference: 'Marketing Newsletter',
      CommunicationSender: 'Acme Corp',
      State: 'Pending',
      OptInMethod: 'Double',
      ConfirmedAt: null,
      ConsentSource: 'Signup Form',
      ChangedByUserID: null,
    } as Partial<MJCommunicationPrincipalPreferenceEntity> as MJCommunicationPrincipalPreferenceEntity;

    tab.Preferences = [pendingRow];
    await tab.ConfirmPreference(pendingRow);

    expect(routeSpy).toHaveBeenCalledWith('Communications.TransitionPrincipalPreference', {
      PrincipalPreferenceID: 'pp-1',
      Action: 'Confirm',
    });
    expect(pendingRow.State).toBe('Opted In');
    expect(pendingRow.ConfirmedAt).toBeInstanceOf(Date);
    expect(pendingRow.ConsentSource).toBe('Admin');
    expect(pendingRow.ChangedByUserID).toBe('user-admin-1');

    // Failure check when remote operation returns Success: false
    routeSpy.mockResolvedValueOnce({
      Success: true,
      Output: {
        Success: false,
        ErrorMessage: 'Failed to save audit log',
      },
    });
    await tab.RevokePreference(pendingRow);
    expect(pendingRow.State).toBe('Opted In');
    expect(tab.ErrorMessage).toContain('Failed to save audit log');
  });

  it('CommsSendingDomainsTabComponent resolves credential names from Metadata.Credentials', () => {
    const tab = new CommsSendingDomainsTabComponent();
    tab.Metadata = {
      Credentials: [
        { ID: 'cred-1', Name: 'SendGrid Production', IsActive: true, CredentialType: 'API Key' },
        { ID: 'cred-2', Name: 'Old Key', IsActive: false, CredentialType: 'API Key' },
      ],
    } as Partial<CommsAdminLoadedMetadata> as CommsAdminLoadedMetadata;

    const d1 = { CredentialID: 'CRED-1', Credential: null } as Partial<MJCommunicationSendingDomainEntity> as MJCommunicationSendingDomainEntity;
    const d2 = { CredentialID: 'cred-2', Credential: null } as Partial<MJCommunicationSendingDomainEntity> as MJCommunicationSendingDomainEntity;
    const d3 = { CredentialID: null, Credential: null } as Partial<MJCommunicationSendingDomainEntity> as MJCommunicationSendingDomainEntity;

    expect(tab.ResolveCredentialName(d1)).toBe('SendGrid Production');
    expect(tab.ResolveCredentialName(d2)).toBe('Old Key (Inactive)');
    expect(tab.ResolveCredentialName(d3)).toBe('(Default)');
  });

  it('CommsRegimesJurisdictionsTabComponent manages rules and jurisdictions for the selected regime', async () => {
    const tab = new CommsRegimesJurisdictionsTabComponent();
    const refreshSpy = vi.fn();
    tab.RefreshRequested.subscribe(refreshSpy);

    const regime = { ID: 'reg-1', Name: 'GDPR', Status: 'Active' } as Partial<MJCommunicationComplianceRegimeEntity> as MJCommunicationComplianceRegimeEntity;
    const rule = {
      ID: 'rule-1',
      CommunicationComplianceRegimeID: 'reg-1',
      CommunicationComplianceRuleTypeID: 'rt-1',
      Status: 'Active',
      Save: vi.fn().mockResolvedValue(true),
    } as Partial<MJCommunicationComplianceRegimeRuleEntity> as MJCommunicationComplianceRegimeRuleEntity;
    const mapping = {
      ID: 'rj-1',
      CommunicationComplianceRegimeID: 'reg-1',
      JurisdictionID: 'jur-1',
      Delete: vi.fn().mockResolvedValue(true),
    } as Partial<MJCommunicationComplianceRegimeJurisdictionEntity> as MJCommunicationComplianceRegimeJurisdictionEntity;

    tab.Metadata = {
      Regimes: [regime],
      RegimeRules: [rule],
      RegimeJurisdictions: [mapping],
      Jurisdictions: [
        { ID: 'jur-1', Name: 'European Union', Code: 'EU' } as Partial<MJJurisdictionEntity> as MJJurisdictionEntity,
        { ID: 'jur-2', Name: 'United Kingdom', Code: 'UK' } as Partial<MJJurisdictionEntity> as MJJurisdictionEntity,
      ],
      JurisdictionMembers: [],
      RuleTypes: [],
      BaseMessageTypes: [],
    } as Partial<CommsAdminLoadedMetadata> as CommsAdminLoadedMetadata;
    tab.SelectedRegime = regime;

    expect(tab.SelectedRegimeRules).toHaveLength(1);
    expect(tab.AvailableJurisdictions.map((j) => j.ID)).toEqual(['jur-2']);

    await tab.ToggleRuleStatus(rule);
    expect(rule.Status).toBe('Disabled');
    await tab.RemoveRegimeJurisdiction(mapping);
    expect(mapping.Delete).toHaveBeenCalledTimes(1);
    expect(refreshSpy).toHaveBeenCalledTimes(2);
  });

  it('CommsGateSimulatorTabComponent searches principal records using CompositeKey.FromEntityRecord', async () => {
    const tab = new CommsGateSimulatorTabComponent();
    const fakeEntity = new EntityInfo({
      ID: 'ent-1',
      Name: 'Contacts',
      Fields: [
        { Name: 'ContactKey', IsPrimaryKey: true, IsNameField: false },
        { Name: 'FullName', IsPrimaryKey: false, IsNameField: true },
      ],
    });
    const runViewSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({
        Success: true,
        Results: [{ ContactKey: 'C-42', FullName: 'Ada Lovelace' }],
      }),
    } as Partial<RunView> as RunView);
    Object.defineProperty(tab, 'ProviderToUse', {
      get: () => ({ Entities: [fakeEntity] }),
    });

    tab.Metadata = {
      Senders: [],
      Principals: [{ ID: 'prin-1', Name: 'Contacts', EntityID: 'ent-1', Entity: 'Contacts' } as Partial<MJCommunicationPrincipalEntity> as MJCommunicationPrincipalEntity],
    } as Partial<CommsAdminLoadedMetadata> as CommsAdminLoadedMetadata;
    tab.SelectedPrincipalId = 'prin-1';
    tab.RecordSearchText = 'Ada';

    await tab.SearchPrincipalRecords();
    expect(runViewSpy).toHaveBeenCalled();
    expect(tab.RecordSearchResults).toEqual([{ RecordId: 'C-42', DisplayName: 'Ada Lovelace' }]);

    tab.SelectPrincipalRecord('C-42');
    expect(tab.RecordId).toBe('C-42');
    expect(tab.RecordSearchResults).toEqual([]);
  });

  it('CommunicationsAdminDashboardComponent supports Embedded mode and InitialTab without mutating query params', () => {
    class TestableAdminDashboard extends CommunicationsAdminDashboardComponent {
      public UpdateQueryParamsCalls = 0;
      protected override UpdateQueryParams(_params: Record<string, string | null>): void {
        this.UpdateQueryParamsCalls += 1;
      }
    }
    const dash = new TestableAdminDashboard();
    dash.Embedded = true;
    dash.InitialTab = 'domains';
    expect(dash.ActiveTab).toBe('domains');

    dash.SelectTab('principal-preferences');
    expect(dash.ActiveTab).toBe('principal-preferences');
    expect(dash.UpdateQueryParamsCalls).toBe(0);
  });
});
