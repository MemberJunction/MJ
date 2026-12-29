import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import '@angular/compiler';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangeDetectorRef } from '@angular/core';
import type {
  MJCommunicationComplianceRegimeEntity,
  MJCommunicationComplianceRegimeJurisdictionEntity,
  MJCommunicationComplianceRegimeRuleEntity,
  MJCommunicationEndpointEntity,
  MJCommunicationPrincipalEntity,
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
import {
  BuildPrincipalPreferenceFilter,
  CommsPrincipalPreferencesTabComponent,
  type PrincipalPreferenceRow,
} from './comms-principal-preferences-tab.component';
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
  it('puts the active tab inside a scrolling interior body', () => {
    // <mj-left-nav-content> clips any direct child that is not an interior chrome element, so a
    // tab placed straight inside it is cut off with no scrollbar. Checked on the template source.
    const source = readFileSync(fileURLToPath(new URL('./communications-admin-dashboard.component.ts', import.meta.url)), 'utf8');
    const content = /<mj-left-nav-content[^>]*>([\s\S]*?)<\/mj-left-nav-content>/.exec(source)?.[1].trim() ?? '';
    expect(content.startsWith('<mj-page-body-interior>')).toBe(true);
    expect(content.endsWith('</mj-page-body-interior>')).toBe(true);
    expect(content).toContain('@switch (ActiveTab)');
  });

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
    }, expect.anything());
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
    }, expect.anything());
    expect(domain.ProviderDomainID).toBe('sg-dom-1');
    expect(tab.SelectedRecords).toHaveLength(1);

    await tab.VerifyDns(domain);
    expect(routeOp).toHaveBeenNthCalledWith(2, 'Communications.VerifySendingDomain', { DomainID: 'dom-1' }, expect.anything());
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
    }, expect.anything());
    // The warning has its own banner and is set after the reload, so the reload cannot clear it.
    expect(tab.WarningMessage).toContain('SendGrid returned 404');
    expect(tab.ErrorMessage).toBe('');

    const endpoint = { ID: 'ep-1' } as Partial<MJCommunicationEndpointEntity> as MJCommunicationEndpointEntity;
    await tab.AddAdminBlock(endpoint);
    expect(routeOp).toHaveBeenNthCalledWith(2, 'Communications.BlockEndpoint', {
      EndpointID: 'ep-1',
    }, expect.anything());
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
    }, expect.anything());
    expect(tab.ShowEraseModal).toBe(true);
    expect(tab.ErasePreview?.ScrubbedLogs).toBe(12);
    expect(tab.ErasePreview?.ScrubbedActivities).toBe(34);

    await tab.ConfirmEraseEndpointPII();
    expect(routeOp).toHaveBeenNthCalledWith(2, 'Communications.EraseEndpointPII', {
      EndpointID: 'ep-gdpr-1',
      DryRun: false,
    }, expect.anything());
    expect(tab.ShowEraseModal).toBe(false);
    expect(tab.StatusMessage).toContain('12 log(s)');
    expect(searchSpy).toHaveBeenCalledTimes(1);
  });

  it('CommsEndpointsSuppressionsTabComponent allows re-running GDPR PII erasure on an Erased endpoint', async () => {
    const tab = new CommsEndpointsSuppressionsTabComponent();
    vi.spyOn(tab, 'Search').mockResolvedValue(undefined);
    const erased = { Success: true, Found: true, ScrubbedLogs: 3, ScrubbedActivities: 0, ScrubbedAuditLogs: 0 };
    const routeOp = vi
      .fn()
      .mockResolvedValueOnce({ Success: true, Output: { ...erased, DryRun: true } })
      .mockResolvedValueOnce({ Success: true, Output: { ...erased, DryRun: false } });
    Object.defineProperty(tab, 'ProviderToUse', { get: () => ({ RouteOperation: routeOp }) });

    const endpoint = {
      ID: 'ep-erased-1',
      NormalizedValue: 'erased',
      Status: 'Erased',
    } as Partial<MJCommunicationEndpointEntity> as MJCommunicationEndpointEntity;
    tab.SelectedEndpoint = endpoint;

    expect(tab.IsErased(endpoint)).toBe(true);
    await tab.RequestEraseEndpointPII(endpoint);
    expect(routeOp).toHaveBeenNthCalledWith(
      1,
      'Communications.EraseEndpointPII',
      { EndpointID: 'ep-erased-1', DryRun: true },
      expect.anything(),
    );
    expect(tab.ShowEraseModal).toBe(true);
    expect(tab.EraseDialogTitle.toLowerCase()).toContain('re-run');
    expect(tab.EraseConfirmText).toBe('Re-run Erasure');

    await tab.ConfirmEraseEndpointPII();
    expect(routeOp).toHaveBeenNthCalledWith(
      2,
      'Communications.EraseEndpointPII',
      { EndpointID: 'ep-erased-1', DryRun: false },
      expect.anything(),
    );
    expect(tab.ShowEraseModal).toBe(false);
    expect(tab.StatusMessage).toContain('3 log(s)');
  });

  it('CommsEndpointsSuppressionsTabComponent keeps the erase dialog open and shows the server error when erasure fails', async () => {
    const tab = new CommsEndpointsSuppressionsTabComponent();
    const searchSpy = vi.spyOn(tab, 'Search').mockResolvedValue(undefined);
    const routeOp = vi
      .fn()
      .mockResolvedValueOnce({
        Success: true,
        Output: { Success: true, Found: true, DryRun: true, ScrubbedLogs: 5, ScrubbedActivities: 2, ScrubbedAuditLogs: 0 },
      })
      .mockResolvedValueOnce({
        Success: true,
        Output: { Success: false, ErrorMessage: 'Scrub failed on 2 activity rows' },
      });
    Object.defineProperty(tab, 'ProviderToUse', { get: () => ({ RouteOperation: routeOp }) });

    const endpoint = {
      ID: 'ep-fail-1',
      NormalizedValue: 'user@example.com',
      Status: 'Active',
    } as Partial<MJCommunicationEndpointEntity> as MJCommunicationEndpointEntity;
    tab.SelectedEndpoint = endpoint;

    await tab.RequestEraseEndpointPII(endpoint);
    expect(tab.EraseConfirmText).toBe('Scrub PII Now');
    await tab.ConfirmEraseEndpointPII();

    expect(tab.ShowEraseModal).toBe(true);
    expect(tab.EraseErrorMessage).toContain('Scrub failed on 2 activity rows');
    expect(tab.ErrorMessage).toContain('Scrub failed on 2 activity rows');
    expect(tab.StatusMessage).toBe('');
    expect(searchSpy).not.toHaveBeenCalled();
  });

  it('CommsSendingDomainsTabComponent shows the server message when DNS verification fails', async () => {
    const tab = new CommsSendingDomainsTabComponent();
    const routeOp = vi.fn().mockResolvedValueOnce({
      Success: true,
      Output: { Success: false, Verified: false, Status: 'Failed', ErrorMessage: 'DKIM CNAME not found for s1._domainkey' },
    });
    Object.defineProperty(tab, 'ProviderToUse', { get: () => ({ RouteOperation: routeOp }) });
    const domain = {
      ID: 'dom-1',
      Domain: 'example.com',
      Status: 'Pending',
      DNSRecords: null,
      VerifiedAt: null,
    } as Partial<MJCommunicationSendingDomainEntity> as MJCommunicationSendingDomainEntity;

    await tab.VerifyDns(domain);

    expect(tab.ErrorMessage).toContain('DKIM CNAME not found for s1._domainkey');
    expect(tab.StatusMessage).toBe('');
    expect(domain.Status).not.toBe('Verified');
    expect(domain.VerifiedAt).toBeNull();
  });

  describe('BuildPrincipalPreferenceFilter', () => {
    const none = { SearchText: '', State: '' as const, PreferenceID: '' };

    it('returns an empty filter when nothing is set', () => {
      expect(BuildPrincipalPreferenceFilter(none)).toEqual({ ExtraFilter: '' });
      expect(BuildPrincipalPreferenceFilter({ ...none, SearchText: '   ' })).toEqual({ ExtraFilter: '' });
    });

    it('filters by state and preference on the server', () => {
      expect(BuildPrincipalPreferenceFilter({ ...none, State: 'Opted Out', PreferenceID: 'pref-1' })).toEqual({
        ExtraFilter: "State = 'Opted Out' AND CommunicationPreferenceID = 'pref-1'",
      });
    });

    it('searches every text column case-insensitively and combines with the other filters', () => {
      const query = BuildPrincipalPreferenceFilter({ ...none, State: 'Pending', SearchText: ' Maya ' });
      expect(query.ExtraFilter.startsWith("State = 'Pending' AND (")).toBe(true);
      for (const column of ['Entity', 'RecordID', 'CommunicationPreference', 'CommunicationSender', 'ConsentSource']) {
        expect(query.ExtraFilter).toContain(`LOWER(${column}) LIKE @pattern ESCAPE '!'`);
      }
      expect(query.Parameters).toEqual({ pattern: '%maya%' });
    });

    it('binds the search text as a parameter so it never reaches the SQL text', () => {
      const query = BuildPrincipalPreferenceFilter({ ...none, SearchText: "x' OR 1=1 --" });
      expect(query.ExtraFilter).not.toContain('1=1');
      expect(query.Parameters).toEqual({ pattern: "%x' or 1=1 --%" });
    });

    it('escapes LIKE wildcards with ! and keeps backslashes out of the filter text', () => {
      const query = BuildPrincipalPreferenceFilter({ ...none, SearchText: '50%_[a]!\\' });
      expect(query.ExtraFilter).not.toContain('\\');
      expect(query.Parameters).toEqual({ pattern: '%50!%!_![a]!!\\%' });
    });
  });

  it('CommsPrincipalPreferencesTabComponent delegates transitions to Communications.TransitionPrincipalPreference and reloads the list', async () => {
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

    const pendingRow: PrincipalPreferenceRow = {
      ID: 'pp-1',
      Entity: 'Contacts',
      EntityID: 'ent-1',
      RecordID: 'rec-1',
      CommunicationPreferenceID: 'pref-1',
      CommunicationPreference: 'Marketing Newsletter',
      CommunicationSender: 'Acme Corp',
      State: 'Pending',
      OptInMethod: 'Double',
      ConsentSource: 'Signup Form',
      ExpiresAt: null,
    };
    // The server is the source of truth: each reload returns what is stored, not what the client assumed.
    const storedRow: PrincipalPreferenceRow = { ...pendingRow, State: 'Opted In', ConsentSource: 'Admin' };
    const runViews = vi.fn().mockResolvedValue([
      { Success: true, Results: [storedRow], TotalRowCount: 1 },
      { Success: true, Results: [], TotalRowCount: 1 },
      { Success: true, Results: [], TotalRowCount: 0 },
      { Success: true, Results: [], TotalRowCount: 0 },
    ]);
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViews } as Partial<RunView> as RunView);

    tab.Preferences = [pendingRow];
    await tab.ConfirmPreference(pendingRow);

    expect(routeSpy).toHaveBeenCalledWith(
      'Communications.TransitionPrincipalPreference',
      { PrincipalPreferenceID: 'pp-1', Action: 'Confirm' },
      expect.anything(),
    );
    // The row passed in is never mutated optimistically; the reloaded list carries the stored state.
    expect(pendingRow.State).toBe('Pending');
    expect(runViews).toHaveBeenCalledTimes(1);
    expect(tab.Preferences).toEqual([storedRow]);
    expect(tab.OptedInCount).toBe(1);
    expect(tab.PendingCount).toBe(0);
    expect(tab.StatusMessage).toContain('Confirmed');
    expect(tab.ErrorMessage).toBe('');

    // A rejected transition shows the server's reason and still reloads the list.
    routeSpy.mockResolvedValueOnce({
      Success: true,
      Output: {
        Success: false,
        ErrorMessage: 'Failed to save audit log',
      },
    });
    await tab.RevokePreference(storedRow);
    expect(runViews).toHaveBeenCalledTimes(2);
    expect(tab.Preferences[0].State).toBe('Opted In');
    expect(tab.StatusMessage).toBe('');
    expect(tab.ErrorMessage).toContain('Failed to save audit log');
    expect(tab.ErrorMessage).toContain('reloaded');

    // A transport-level failure (operation not routed) is surfaced the same way.
    routeSpy.mockResolvedValueOnce({ Success: false, ResultCode: 'FORBIDDEN', ErrorMessage: 'Not authorized' });
    await tab.RevokePreference(storedRow);
    expect(runViews).toHaveBeenCalledTimes(3);
    expect(tab.ErrorMessage).toContain('Not authorized');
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
