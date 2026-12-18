import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AllCommunityModule, ModuleRegistry } from 'ag-grid-community';
import type { IMetadataProvider, IRemoteOperationProvider, RunViewParams } from '@memberjunction/core';
import type {
  MJCommunicationProviderEntity,
  MJCommunicationSendingDomainEntity,
} from '@memberjunction/core-entities';
import { CreateFakeProvider, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { CommsSendingDomainsTabComponent } from './comms-sending-domains-tab.component';
import type { CommsAdminLoadedMetadata } from './communications-admin.types';

function makeDomain(overrides: Partial<MJCommunicationSendingDomainEntity> = {}): MJCommunicationSendingDomainEntity {
  const row = {
    ID: 'dom-1',
    Domain: 'mail.example.com',
    CommunicationProviderID: 'prov-sg',
    CommunicationProvider: 'SendGrid',
    CredentialID: 'cred-1',
    Credential: 'SendGrid Primary',
    ProviderDomainID: 'sg-42',
    Status: 'Pending' as MJCommunicationSendingDomainEntity['Status'],
    DNSRecords: JSON.stringify([
      {
        Purpose: 'DKIM',
        Type: 'CNAME',
        Host: 's1._domainkey.mail.example.com',
        Value: 's1.domainkey.u123.wl.sendgrid.net',
        Validated: false,
        LastError: 'Expected CNAME record not found in DNS',
      },
    ]),
    VerifiedAt: null as Date | null,
    LastVerifiedAt: new Date('2026-12-10T00:00:00Z'),
    LatestResult: { CompleteMessage: '' },
    Save: vi.fn(async () => true),
    ...overrides,
  };
  return row as Partial<MJCommunicationSendingDomainEntity> as MJCommunicationSendingDomainEntity;
}

function makeMetadata(domains: MJCommunicationSendingDomainEntity[]): CommsAdminLoadedMetadata {
  return {
    Senders: [],
    SenderPermissions: [],
    Preferences: [],
    Principals: [],
    BaseMessageTypes: [],
    Regimes: [],
    RegimeJurisdictions: [],
    RegimeRules: [],
    RuleTypes: [],
    Jurisdictions: [],
    JurisdictionMembers: [],
    SuppressionPolicies: [],
    SendingDomains: domains,
    EntityCommMessageTypes: [],
    Credentials: [
      { ID: 'cred-1', Name: 'SendGrid Primary', IsActive: true, CredentialType: 'API Key' },
      { ID: 'cred-2', Name: 'Backup Key', IsActive: false, CredentialType: 'API Key' },
    ],
  };
}

describe('CommsSendingDomainsTabComponent DOM', () => {
  beforeAll(() => {
    ModuleRegistry.registerModules([AllCommunityModule]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function buildProvider(routeHandler?: (key: string, input: unknown) => Promise<{ Success: boolean; Output: unknown }>) {
    const providers: Partial<MJCommunicationProviderEntity>[] = [
      { ID: 'prov-sg', Name: 'SendGrid', Status: 'Active' },
      { ID: 'prov-mg', Name: 'Microsoft Graph', Status: 'Active' },
    ];
    const fake = CreateFakeProvider({
      currentUser: { ID: 'admin-1', Name: 'Admin', Type: 'Owner' },
      runViewResults: (params: RunViewParams) => {
        if (params.EntityName === 'MJ: Communication Providers') {
          return providers;
        }
        return [];
      },
    }) as IMetadataProvider & Partial<IRemoteOperationProvider>;
    const routeSpy = vi.fn(
      routeHandler ??
        (async () => ({
          Success: true,
          Output: { Success: true, Verified: false, Status: 'Pending', ProviderDomainID: 'sg-99', DNSRecordsJSON: '[]' },
        })),
    );
    fake.RouteOperation = routeSpy as unknown as IRemoteOperationProvider['RouteOperation'];
    return { provider: fake, routeSpy };
  }

  it('renders DNS records with LastError diagnostics, supports adding recommended DMARC, and saves DNS records', async () => {
    const domain = makeDomain();
    const { provider } = buildProvider();

    const fixture = await RenderComponentFixture(CommsSendingDomainsTabComponent, {
      inputs: {
        Provider: provider,
        Metadata: makeMetadata([domain]),
      },
    });
    await fixture.whenStable();
    fixture.componentInstance.SelectDomain(domain);
    fixture.detectChanges();

    const initialText = fixture.nativeElement.textContent ?? '';
    expect(initialText).toContain('s1._domainkey.mail.example.com');
    expect(initialText).toContain('Expected CNAME record not found in DNS');

    // Add recommended DMARC record and save
    fixture.componentInstance.AddRecommendedDmarc();
    fixture.detectChanges();
    expect(fixture.componentInstance.SelectedRecords).toHaveLength(2);
    expect(fixture.componentInstance.DnsRecordsDirty).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('_dmarc.mail.example.com');

    await fixture.componentInstance.SaveDnsRecords();
    fixture.detectChanges();
    expect(domain.Save).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.DnsRecordsDirty).toBe(false);
    expect(JSON.parse(domain.DNSRecords ?? '[]')).toHaveLength(2);
  });

  it('forwards DNS provisioning options to Communications.CreateSendingDomain', async () => {
    const domain = makeDomain();
    const { provider, routeSpy } = buildProvider(async () => ({
      Success: true,
      Output: {
        Success: true,
        Status: 'Pending',
        ProviderDomainID: 'sg-123',
        DNSRecordsJSON: JSON.stringify([
          { Purpose: 'DKIM', Type: 'TXT', Host: 'mj1._domainkey.mail.example.com', Value: 'k=rsa; p=ABC', Validated: false },
        ]),
      },
    }));

    const fixture = await RenderComponentFixture(CommsSendingDomainsTabComponent, {
      inputs: {
        Provider: provider,
        Metadata: makeMetadata([domain]),
      },
    });
    await fixture.whenStable();
    const comp = fixture.componentInstance;
    comp.SelectDomain(domain);
    comp.ProvisionSubdomain = 'em77';
    comp.ProvisionCustomDkimSelector = 'mj1';
    comp.ProvisionAutomaticSecurity = false;
    comp.ProvisionCustomSpf = true;
    comp.ProvisionDefault = true;

    await comp.GenerateDnsRecords(domain);
    fixture.detectChanges();

    expect(routeSpy).toHaveBeenCalledWith('Communications.CreateSendingDomain', {
      DomainID: 'dom-1',
      Subdomain: 'em77',
      CustomDkimSelector: 'mj1',
      AutomaticSecurity: false,
      CustomSpf: true,
      Default: true,
    });
    expect(QueryAll(fixture, 'tbody tr')).toHaveLength(1);
  });

  it('supports inline domain settings save and confirmation modal before revoking a domain', async () => {
    const domain = makeDomain();
    const { provider, routeSpy } = buildProvider(async () => ({
      Success: true,
      Output: { Success: true },
    }));

    const fixture = await RenderComponentFixture(CommsSendingDomainsTabComponent, {
      inputs: {
        Provider: provider,
        Metadata: makeMetadata([domain]),
      },
    });
    await fixture.whenStable();
    const comp = fixture.componentInstance;
    comp.SelectDomain(domain);

    // Inline settings save
    comp.EditDomain = 'updates.example.com';
    comp.EditCredentialId = 'cred-2';
    comp.EditStatus = 'Verified';
    await comp.SaveDomainSettings();
    expect(domain.Domain).toBe('updates.example.com');
    expect(domain.CredentialID).toBe('cred-2');
    expect(domain.Status).toBe('Verified');

    // Request revoke shows confirmation modal; confirm calls DeleteSendingDomain
    comp.RequestRevokeDomain(domain);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Revoke Sending Domain');
    expect(routeSpy).not.toHaveBeenCalled();

    await comp.ConfirmRevokeDomain();
    fixture.detectChanges();
    expect(routeSpy).toHaveBeenCalledWith('Communications.DeleteSendingDomain', { DomainID: 'dom-1' });
    expect(domain.Status).toBe('Revoked');
    expect(comp.SelectedDomain).toBeNull();
  });
});
