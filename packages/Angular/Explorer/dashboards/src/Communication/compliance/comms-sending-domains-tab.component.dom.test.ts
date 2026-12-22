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
    }, expect.anything());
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
    await comp.SaveDomainSettings();
    expect(domain.Domain).toBe('updates.example.com');
    expect(domain.CredentialID).toBe('cred-2');
    // Saving settings never changes Status: 'Verified' is reached only through Verify DNS.
    expect(domain.Status).toBe('Pending');

    // Request revoke shows confirmation modal; confirm calls DeleteSendingDomain
    comp.RequestRevokeDomain(domain);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Revoke Sending Domain');
    expect(routeSpy).not.toHaveBeenCalled();

    await comp.ConfirmRevokeDomain();
    fixture.detectChanges();
    expect(routeSpy).toHaveBeenCalledWith('Communications.DeleteSendingDomain', { DomainID: 'dom-1' }, expect.anything());
    expect(domain.Status).toBe('Revoked');
    expect(comp.SelectedDomain).toBeNull();
  });

  it('shows Status as read-only in the settings editor, with no control that can set Verified', async () => {
    const domain = makeDomain();
    const { provider } = buildProvider();

    const fixture = await RenderComponentFixture(CommsSendingDomainsTabComponent, {
      inputs: { Provider: provider, Metadata: makeMetadata([domain]) },
    });
    await fixture.whenStable();
    fixture.componentInstance.SelectDomain(domain);
    fixture.detectChanges();

    const statusOptions = QueryAll(fixture, 'select option').filter((o) =>
      ['Verified', 'Pending', 'Failed', 'Revoked'].includes((o as HTMLOptionElement).value) || o.textContent?.trim() === 'Verified',
    );
    expect(statusOptions).toHaveLength(0);
    const readonly = fixture.nativeElement.querySelector('.comms-readonly-value');
    expect(readonly?.textContent).toContain('Pending');
    expect(readonly?.textContent).toContain('not editable here');
  });

  it('shows the server message in an error alert when DNS verification fails', async () => {
    const domain = makeDomain();
    const { provider, routeSpy } = buildProvider(async () => ({
      Success: true,
      Output: {
        Success: false,
        Verified: false,
        Status: 'Failed',
        ErrorMessage: 'SendGrid: DKIM record s1._domainkey did not validate',
      },
    }));

    const fixture = await RenderComponentFixture(CommsSendingDomainsTabComponent, {
      inputs: { Provider: provider, Metadata: makeMetadata([domain]) },
    });
    await fixture.whenStable();
    const comp = fixture.componentInstance;
    comp.SelectDomain(domain);

    await comp.VerifyDns(domain);
    fixture.detectChanges();

    expect(routeSpy).toHaveBeenCalledWith('Communications.VerifySendingDomain', { DomainID: 'dom-1' }, expect.anything());
    expect(comp.ErrorMessage).toBe('SendGrid: DKIM record s1._domainkey did not validate');
    expect(comp.StatusMessage).toBe('');
    expect(domain.Status).toBe('Failed');
    expect(domain.VerifiedAt).toBeNull();
    const alertText = QueryAll(fixture, 'mj-alert').map((el) => el.textContent ?? '').join(' ');
    expect(alertText).toContain('SendGrid: DKIM record s1._domainkey did not validate');
  });

  it('does not let a revoked domain be verified or have provider DNS generated', async () => {
    const domain = makeDomain({ Status: 'Revoked' });
    const { provider, routeSpy } = buildProvider();

    const fixture = await RenderComponentFixture(CommsSendingDomainsTabComponent, {
      inputs: { Provider: provider, Metadata: makeMetadata([domain]) },
    });
    await fixture.whenStable();
    const comp = fixture.componentInstance;
    comp.ShowRevoked = true;
    comp.SelectDomain(domain);
    fixture.detectChanges();

    const actionButtons = QueryAll(fixture, 'button').filter((b) => /Verify DNS|Generate Provider DNS/.test(b.textContent ?? ''));
    expect(actionButtons.length).toBeGreaterThanOrEqual(3);
    expect(actionButtons.every((b) => (b as HTMLButtonElement).disabled)).toBe(true);

    await comp.VerifyDns(domain);
    await comp.GenerateDnsRecords(domain);

    expect(routeSpy).not.toHaveBeenCalled();
    expect(domain.Status).toBe('Revoked');
    expect(comp.ErrorMessage).toContain('revoked');
  });

  it('locks a revoked domain: no settings or DNS save, and Reinstate in place of Revoke', async () => {
    const domain = makeDomain({ Status: 'Revoked' });
    const { provider } = buildProvider();

    const fixture = await RenderComponentFixture(CommsSendingDomainsTabComponent, {
      inputs: { Provider: provider, Metadata: makeMetadata([domain]) },
    });
    await fixture.whenStable();
    const comp = fixture.componentInstance;
    comp.ShowRevoked = true;
    comp.SelectDomain(domain);
    comp.DnsRecordsDirty = true;
    fixture.detectChanges();

    const buttons = QueryAll(fixture, 'button') as HTMLButtonElement[];
    const labelled = (pattern: RegExp) => buttons.filter((b) => pattern.test(b.textContent ?? ''));
    expect(labelled(/Save Domain Settings/)[0].disabled).toBe(true);
    expect(labelled(/Save DNS Records/)[0].disabled).toBe(true);
    expect(labelled(/^\s*Revoke\s*$/)).toHaveLength(0);
    expect(labelled(/Reinstate/)).toHaveLength(1);

    comp.EditDomain = 'other.example.com';
    await comp.SaveDomainSettings();
    await comp.SaveDnsRecords();

    expect(domain.Save).not.toHaveBeenCalled();
    expect(domain.Domain).toBe('mail.example.com');
    expect(comp.ErrorMessage).toContain('Reinstate');
  });

  it('reinstates a revoked domain after confirmation and shows it as Pending', async () => {
    const domain = makeDomain({ Status: 'Revoked', VerifiedAt: new Date('2026-12-01T00:00:00Z') });
    const reinstatedRecords = JSON.stringify([
      { Purpose: 'DKIM', Type: 'CNAME', Host: 's1._domainkey.mail.example.com', Value: 'x', Validated: false },
    ]);
    const { provider, routeSpy } = buildProvider(async () => ({
      Success: true,
      Output: { Success: true, Verified: false, Status: 'Pending', DNSRecordsJSON: reinstatedRecords },
    }));

    const fixture = await RenderComponentFixture(CommsSendingDomainsTabComponent, {
      inputs: { Provider: provider, Metadata: makeMetadata([domain]) },
    });
    await fixture.whenStable();
    const comp = fixture.componentInstance;
    comp.ShowRevoked = true;
    comp.SelectDomain(domain);

    comp.RequestReinstateDomain(domain);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Reinstate Sending Domain');
    expect(routeSpy).not.toHaveBeenCalled();

    await comp.ConfirmReinstateDomain();
    fixture.detectChanges();

    expect(routeSpy).toHaveBeenCalledWith('Communications.ReinstateSendingDomain', { DomainID: 'dom-1' }, expect.anything());
    expect(domain.Status).toBe('Pending');
    expect(domain.VerifiedAt).toBeNull();
    expect(domain.ProviderDomainID).toBeNull();
    expect(comp.PendingReinstateDomain).toBeNull();
    expect(comp.SelectedDomain).toBe(domain);
    expect(comp.SelectedRecords[0].Value).toBe('x');
    expect(comp.StatusMessage).toContain('Verify DNS');
  });

  it('leaves a domain Revoked and shows the server message when the reinstate is refused', async () => {
    const domain = makeDomain({ Status: 'Revoked' });
    const { provider } = buildProvider(async () => ({
      Success: true,
      Output: { Success: false, Status: 'Revoked', ErrorMessage: 'row locked' },
    }));

    const fixture = await RenderComponentFixture(CommsSendingDomainsTabComponent, {
      inputs: { Provider: provider, Metadata: makeMetadata([domain]) },
    });
    await fixture.whenStable();
    const comp = fixture.componentInstance;
    comp.RequestReinstateDomain(domain);

    await comp.ConfirmReinstateDomain();

    expect(domain.Status).toBe('Revoked');
    expect(comp.ErrorMessage).toBe('row locked');
  });

  it('tells the admin to verify again when saving DNS records reset a verified domain', async () => {
    const domain = makeDomain({ Status: 'Verified', VerifiedAt: new Date('2026-12-01T00:00:00Z') });
    domain.Save = vi.fn(async () => {
      domain.Status = 'Pending';
      return true;
    });
    const { provider } = buildProvider();

    const fixture = await RenderComponentFixture(CommsSendingDomainsTabComponent, {
      inputs: { Provider: provider, Metadata: makeMetadata([domain]) },
    });
    await fixture.whenStable();
    const comp = fixture.componentInstance;
    comp.SelectDomain(domain);

    expect(await comp.SaveDnsRecords()).toBe(true);

    expect(comp.StatusMessage).toContain('Verify DNS');
  });

  it('tells the admin to verify again when saving settings reset a verified domain', async () => {
    const domain = makeDomain({ Status: 'Verified', VerifiedAt: new Date('2026-12-01T00:00:00Z') });
    // The server puts a domain whose identity changed back to Pending and clears record validation.
    domain.Save = vi.fn(async () => {
      domain.Status = 'Pending';
      domain.VerifiedAt = null;
      domain.DNSRecords = JSON.stringify([
        { Purpose: 'DKIM', Type: 'CNAME', Host: 's1._domainkey.mail.example.com', Value: 'x', Validated: false },
      ]);
      return true;
    });
    const { provider } = buildProvider();

    const fixture = await RenderComponentFixture(CommsSendingDomainsTabComponent, {
      inputs: { Provider: provider, Metadata: makeMetadata([domain]) },
    });
    await fixture.whenStable();
    const comp = fixture.componentInstance;
    comp.SelectDomain(domain);
    comp.EditDomain = 'other.example.com';

    await comp.SaveDomainSettings();

    expect(domain.Domain).toBe('other.example.com');
    expect(comp.StatusMessage).toContain('Verify DNS');
    expect(comp.SelectedRecords[0].Value).toBe('x');
    expect(comp.EditDomain).toBe('other.example.com');
  });
});
