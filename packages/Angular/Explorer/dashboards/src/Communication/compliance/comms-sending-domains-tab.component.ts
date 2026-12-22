import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgGridAngular } from 'ag-grid-angular';
import type { ColDef, GridOptions, RowClickedEvent } from 'ag-grid-community';
import { RunView } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJAlertComponent, MJButtonDirective, MJConfirmDialogComponent, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { IndexByUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { DomainDNSRecord } from '@memberjunction/communication-types';
import { CopyTextToClipboard } from '../communication-ui.helpers';
import {
  CommunicationsCreateSendingDomainOperation,
  CommunicationsDeleteSendingDomainOperation,
  CommunicationsReinstateSendingDomainOperation,
  CommunicationsVerifySendingDomainOperation,
  type CommsSendingDomainAuthOutput,
  type CommsSendingDomainInput,
  type MJCommunicationProviderEntity,
  type MJCommunicationSendingDomainEntity,
} from '@memberjunction/core-entities';
import {
  CommsGridTheme,
  OpenCommsEntityRecord,
  RequireCommsOpOutput,
  type CommsAdminLoadedMetadata,
  type CommsCredentialSummary,
} from './communications-admin.types';

/** The statuses a sending domain can hold; used to accept a server-reported status without a cast. */
const DOMAIN_STATUSES: ReadonlyArray<MJCommunicationSendingDomainEntity['Status']> = [
  'Pending',
  'Verified',
  'Failed',
  'Revoked',
];

const DNS_PURPOSE_OPTIONS: ReadonlyArray<DomainDNSRecord['Purpose']> = [
  'DKIM',
  'SPF',
  'DMARC',
  'ReturnPath',
];

const DNS_TYPE_OPTIONS: ReadonlyArray<DomainDNSRecord['Type']> = [
  'CNAME',
  'TXT',
  'MX',
];

@Component({
  selector: 'mj-comms-sending-domains-tab',
  standalone: true,
  imports: [FormsModule, MJAlertComponent, MJButtonDirective, MJConfirmDialogComponent, MJEmptyStateComponent, AgGridAngular],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./communications-admin.css'],
  templateUrl: './comms-sending-domains-tab.component.html',
})
export class CommsSendingDomainsTabComponent extends BaseAngularComponent implements OnInit {
  public readonly GridTheme = CommsGridTheme();
  public readonly DnsPurposeOptions = DNS_PURPOSE_OPTIONS;
  public readonly DnsTypeOptions = DNS_TYPE_OPTIONS;
  public readonly GridOptions: GridOptions = {
    domLayout: 'autoHeight',
    suppressCellFocus: true,
    rowSelection: { mode: 'singleRow' },
  };
  public readonly DomainCols: ColDef[] = [
    { field: 'Domain', headerName: 'Domain', flex: 2 },
    {
      headerName: 'Provider',
      flex: 1,
      valueGetter: (p) => {
        const row = p.data as MJCommunicationSendingDomainEntity | undefined;
        return row ? this.ResolveProviderName(row) : '—';
      },
    },
    {
      headerName: 'Credential',
      flex: 1,
      valueGetter: (p) => {
        const row = p.data as MJCommunicationSendingDomainEntity | undefined;
        return row ? this.ResolveCredentialName(row) : '—';
      },
    },
    { field: 'Status', headerName: 'Status', flex: 1 },
    {
      field: 'VerifiedAt',
      headerName: 'Verified At',
      flex: 1,
      valueFormatter: (p) => this.FormatDate(p.value as Date | string | null | undefined),
    },
    {
      field: 'LastVerifiedAt',
      headerName: 'Last Checked',
      flex: 1,
      valueFormatter: (p) => this.FormatDate(p.value as Date | string | null | undefined),
    },
    {
      field: 'ProviderDomainID',
      headerName: 'Provider ID',
      flex: 1,
      valueFormatter: (p) => (p.value ? String(p.value) : 'Manual'),
    },
  ];

  private readonly cdr = inject(ChangeDetectorRef);
  private _metadata: CommsAdminLoadedMetadata | null = null;
  private credentialsById = new UUIDMap<CommsCredentialSummary>();
  private providersById = new UUIDMap<Pick<MJCommunicationProviderEntity, 'ID' | 'Name'>>();

  @Input()
  public set Metadata(value: CommsAdminLoadedMetadata | null) {
    this._metadata = value;
    this.credentialsById = IndexByUUID(value?.Credentials ?? [], (c) => c.ID);
    if (this.SelectedDomain && value?.SendingDomains) {
      const refreshed = value.SendingDomains.find((d) => UUIDsEqual(d.ID, this.SelectedDomain?.ID));
      if (refreshed) {
        this.SelectedDomain = refreshed;
        if (!this.DnsRecordsDirty) {
          this.SelectedRecords = this.parseRecords(refreshed.DNSRecords);
        }
      }
    }
  }
  public get Metadata(): CommsAdminLoadedMetadata | null {
    return this._metadata;
  }

  @Output() public RefreshRequested = new EventEmitter<void>();

  public Providers: Array<Pick<MJCommunicationProviderEntity, 'ID' | 'Name'>> = [];
  public NewDomain = '';
  public NewProviderId = '';
  public NewCredentialId = '';
  public IsAdding = false;
  public ShowRevoked = false;

  public SelectedDomain: MJCommunicationSendingDomainEntity | null = null;
  public SelectedRecords: DomainDNSRecord[] = [];
  public DnsRecordsDirty = false;
  public IsSavingDomain = false;
  public IsSavingDns = false;
  public BusyDomainId: string | null = null;
  public PendingReinstateDomain: MJCommunicationSendingDomainEntity | null = null;
  public PendingRevokeDomain: MJCommunicationSendingDomainEntity | null = null;
  public CopiedKey: string | null = null;
  public StatusMessage = '';
  public ErrorMessage = '';

  // Inline domain settings editor fields
  public EditDomain = '';
  public EditProviderId = '';
  public EditCredentialId = '';
  public EditProviderDomainId = '';

  // Provider DNS provisioning option fields
  public ProvisionSubdomain = '';
  public ProvisionCustomDkimSelector = '';
  public ProvisionAutomaticSecurity = true;
  public ProvisionCustomSpf = false;
  public ProvisionDefault = false;

  // Inline DNS record add/edit form fields
  public EditingRecordIndex: number | null = null;
  public DraftRecordPurpose: DomainDNSRecord['Purpose'] = 'DMARC';
  public DraftRecordType: DomainDNSRecord['Type'] = 'TXT';
  public DraftRecordHost = '';
  public DraftRecordValue = '';

  public get VisibleDomains(): MJCommunicationSendingDomainEntity[] {
    const all = this.Metadata?.SendingDomains ?? [];
    return this.ShowRevoked ? all : all.filter((d) => d.Status !== 'Revoked');
  }

  public get RevokedCount(): number {
    return (this.Metadata?.SendingDomains ?? []).filter((d) => d.Status === 'Revoked').length;
  }

  public OnDomainRowClicked(event: RowClickedEvent): void {
    const row = event.data as MJCommunicationSendingDomainEntity | undefined;
    if (row) {
      this.SelectDomain(row);
    }
  }

  public OpenDomainForm(domain: MJCommunicationSendingDomainEntity): void {
    OpenCommsEntityRecord('MJ: Communication Sending Domains', domain.ID);
  }

  public ResolveCredentialName(domain: MJCommunicationSendingDomainEntity): string {
    if (domain.Credential) {
      return domain.Credential;
    }
    if (!domain.CredentialID) {
      return '(Default)';
    }
    const matched = this.credentialsById.Get(domain.CredentialID);
    if (!matched) {
      return domain.CredentialID;
    }
    return matched.IsActive ? matched.Name : `${matched.Name} (Inactive)`;
  }

  public ResolveProviderName(domain: MJCommunicationSendingDomainEntity): string {
    if (domain.CommunicationProvider) {
      return domain.CommunicationProvider;
    }
    const matched = this.providersById.Get(domain.CommunicationProviderID);
    return matched?.Name ?? '—';
  }

  public FormatDate(value: Date | string | null | undefined): string {
    if (!value) return 'Never';
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? 'Never' : d.toISOString().slice(0, 10);
  }

  public async ngOnInit(): Promise<void> {
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const res = await rv.RunView<Pick<MJCommunicationProviderEntity, 'ID' | 'Name'>>({
        EntityName: 'MJ: Communication Providers',
        ExtraFilter: `Status='Active'`,
        Fields: ['ID', 'Name'],
        OrderBy: 'Name',
        ResultType: 'simple',
      });
      if (res.Success) {
        this.Providers = res.Results;
        this.providersById = IndexByUUID(res.Results, (p) => p.ID);
        if (!this.NewProviderId && this.Providers.length > 0) {
          this.NewProviderId = this.Providers[0].ID;
        }
        this.cdr.markForCheck();
      }
    } catch {
      // ignore if metadata provider is not initialized in isolated unit tests
    }
  }

  public async AddDomain(): Promise<void> {
    const domainName = this.NewDomain.trim().toLowerCase();
    if (!domainName || !this.NewProviderId) return;
    this.IsAdding = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      const p = this.ProviderToUse;
      const entity = await p.GetEntityObject<MJCommunicationSendingDomainEntity>(
        'MJ: Communication Sending Domains',
        p.CurrentUser,
      );
      entity.Domain = domainName;
      entity.CommunicationProviderID = this.NewProviderId;
      entity.CredentialID = this.NewCredentialId.trim() || null;
      entity.Status = 'Pending';
      if (!(await entity.Save())) {
        throw new Error(entity.LatestResult?.CompleteMessage || 'Failed to add sending domain.');
      }
      this.NewDomain = '';
      this.NewCredentialId = '';
      this.SelectDomain(entity);
      this.StatusMessage = `Added sending domain ${domainName}.`;
      this.RefreshRequested.emit();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to add sending domain.';
    } finally {
      this.IsAdding = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * Saves the editable settings. `Status` is deliberately not editable here: `Verified` is reached
   * only through {@link VerifyDns}, which checks the published DNS records on the server.
   */
  public async SaveDomainSettings(): Promise<void> {
    if (!this.SelectedDomain) return;
    if (this.refuseRevoked(this.SelectedDomain)) return;
    const domainName = this.EditDomain.trim().toLowerCase();
    if (!domainName || !this.EditProviderId) return;

    this.IsSavingDomain = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    const domain = this.SelectedDomain;
    const prior = {
      Domain: domain.Domain,
      CommunicationProviderID: domain.CommunicationProviderID,
      CredentialID: domain.CredentialID,
      ProviderDomainID: domain.ProviderDomainID,
      Status: domain.Status,
    };
    try {
      domain.Domain = domainName;
      domain.CommunicationProviderID = this.EditProviderId;
      domain.CredentialID = this.EditCredentialId.trim() || null;
      domain.ProviderDomainID = this.EditProviderDomainId.trim() || null;
      if (!(await domain.Save())) {
        throw new Error(domain.LatestResult?.CompleteMessage || 'Failed to save sending domain settings.');
      }
      // The server puts a domain whose name, provider, credential or provider domain ID changed
      // back to Pending. Re-select so the editor shows the status and records as saved.
      const verificationReset = prior.Status === 'Verified' && domain.Status !== 'Verified';
      this.SelectDomain(domain);
      this.StatusMessage = verificationReset
        ? `Saved settings for ${domain.Domain}. Its verification no longer applies: publish the DNS records and click Verify DNS.`
        : `Saved settings for ${domain.Domain}.`;
      this.RefreshRequested.emit();
    } catch (err) {
      domain.Domain = prior.Domain;
      domain.CommunicationProviderID = prior.CommunicationProviderID;
      domain.CredentialID = prior.CredentialID;
      domain.ProviderDomainID = prior.ProviderDomainID;
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to save sending domain settings.';
    } finally {
      this.IsSavingDomain = false;
      this.cdr.markForCheck();
    }
  }

  public RequestReinstateDomain(domain: MJCommunicationSendingDomainEntity): void {
    this.PendingReinstateDomain = domain;
    this.cdr.markForCheck();
  }

  public CancelReinstateDomain(): void {
    this.PendingReinstateDomain = null;
    this.cdr.markForCheck();
  }

  public async ConfirmReinstateDomain(): Promise<void> {
    if (!this.PendingReinstateDomain) return;
    const target = this.PendingReinstateDomain;
    // The dialog stays open, showing its processing state, until the reinstate has finished.
    try {
      await this.ReinstateDomain(target);
    } finally {
      this.PendingReinstateDomain = null;
      this.cdr.markForCheck();
    }
  }

  /**
   * Brings a revoked domain back as Pending. The server clears its earlier verification and its
   * provider domain ID, so it sends again only after it is registered and verified afresh.
   */
  public async ReinstateDomain(domain: MJCommunicationSendingDomainEntity): Promise<void> {
    this.BusyDomainId = domain.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      const payload = RequireCommsOpOutput(
        await new CommunicationsReinstateSendingDomainOperation().Execute({ DomainID: domain.ID }, { provider: this.ProviderToUse }),
        'Failed to reinstate sending domain.',
      );
      if (!payload.Success) {
        throw new Error(payload.ErrorMessage || 'Failed to reinstate sending domain.');
      }
      domain.Status = 'Pending';
      domain.VerifiedAt = null;
      domain.ProviderDomainID = null;
      if (payload.DNSRecordsJSON !== undefined) {
        domain.DNSRecords = payload.DNSRecordsJSON;
      }
      this.SelectDomain(domain);
      this.StatusMessage = `Reinstated ${domain.Domain} as Pending. Generate or check its DNS records, then click Verify DNS.`;
      this.RefreshRequested.emit();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to reinstate sending domain.';
    } finally {
      this.BusyDomainId = null;
      this.cdr.markForCheck();
    }
  }

  public RequestRevokeDomain(domain: MJCommunicationSendingDomainEntity): void {
    this.PendingRevokeDomain = domain;
    this.cdr.markForCheck();
  }

  public CancelRevokeDomain(): void {
    this.PendingRevokeDomain = null;
    this.cdr.markForCheck();
  }

  public async ConfirmRevokeDomain(): Promise<void> {
    if (!this.PendingRevokeDomain) return;
    const target = this.PendingRevokeDomain;
    // The dialog stays open, showing its processing state, until the revoke has finished.
    try {
      await this.DeleteDomain(target);
    } finally {
      this.PendingRevokeDomain = null;
      this.cdr.markForCheck();
    }
  }

  public async DeleteDomain(domain: MJCommunicationSendingDomainEntity): Promise<void> {
    this.BusyDomainId = domain.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      const payload = RequireCommsOpOutput(
        await new CommunicationsDeleteSendingDomainOperation().Execute({ DomainID: domain.ID }, { provider: this.ProviderToUse }),
        'Failed to revoke sending domain.',
      );
      if (!payload.Success) {
        throw new Error(payload.ErrorMessage || 'Failed to revoke sending domain.');
      }
      domain.Status = 'Revoked';
      if (this.SelectedDomain && UUIDsEqual(this.SelectedDomain.ID, domain.ID)) {
        this.SelectedDomain = null;
        this.SelectedRecords = [];
        this.DnsRecordsDirty = false;
      }
      this.StatusMessage = `Revoked sending domain ${domain.Domain}.`;
      this.RefreshRequested.emit();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to revoke sending domain.';
    } finally {
      this.BusyDomainId = null;
      this.cdr.markForCheck();
    }
  }

  public SelectDomain(domain: MJCommunicationSendingDomainEntity): void {
    this.SelectedDomain = domain;
    this.SelectedRecords = this.parseRecords(domain.DNSRecords);
    this.DnsRecordsDirty = false;
    this.EditingRecordIndex = null;
    this.EditDomain = domain.Domain ?? '';
    this.EditProviderId = domain.CommunicationProviderID ?? '';
    this.EditCredentialId = domain.CredentialID ?? '';
    this.EditProviderDomainId = domain.ProviderDomainID ?? '';
    this.cdr.markForCheck();
  }

  /** A revoked domain is out of use: it can be neither verified nor given new provider DNS records. */
  public IsRevoked(domain: MJCommunicationSendingDomainEntity): boolean {
    return domain.Status === 'Revoked';
  }

  /** Shows why a revoked domain was refused. Returns true when the domain is revoked. */
  private refuseRevoked(domain: MJCommunicationSendingDomainEntity): boolean {
    if (!this.IsRevoked(domain)) {
      return false;
    }
    this.StatusMessage = '';
    this.ErrorMessage = `${domain.Domain} is revoked and cannot be changed, verified or provisioned. Reinstate it first.`;
    this.cdr.markForCheck();
    return true;
  }

  public IsBusy(id: string): boolean {
    return UUIDsEqual(this.BusyDomainId, id);
  }

  public async GenerateDnsRecords(domain: MJCommunicationSendingDomainEntity): Promise<void> {
    if (this.refuseRevoked(domain)) return;
    this.BusyDomainId = domain.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      const payload = RequireCommsOpOutput(
        await new CommunicationsCreateSendingDomainOperation().Execute(this.buildProvisioningInput(domain), {
          provider: this.ProviderToUse,
        }),
        'Failed to create provider domain authentication.',
      );
      if (!payload.Success) {
        throw new Error(payload.ErrorMessage || 'Failed to create provider domain authentication.');
      }
      if (payload.ProviderDomainID) {
        domain.ProviderDomainID = payload.ProviderDomainID;
      }
      this.applyServerDomainState(domain, payload);
      this.SelectDomain(domain);
      this.StatusMessage = `Generated provider DNS records for ${domain.Domain}.`;
      this.RefreshRequested.emit();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to generate DNS records.';
    } finally {
      this.BusyDomainId = null;
      this.cdr.markForCheck();
    }
  }

  /**
   * Asks the server to check the published DNS records. This is the only path to `Verified`; when
   * the check fails, the server's reason is shown and the status it reports is displayed as is.
   */
  public async VerifyDns(domain: MJCommunicationSendingDomainEntity): Promise<void> {
    if (this.refuseRevoked(domain)) return;
    if (this.DnsRecordsDirty && this.SelectedDomain && UUIDsEqual(this.SelectedDomain.ID, domain.ID)) {
      const saved = await this.SaveDnsRecords();
      if (!saved) return;
    }

    this.BusyDomainId = domain.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      const payload = RequireCommsOpOutput(
        await new CommunicationsVerifySendingDomainOperation().Execute({ DomainID: domain.ID }, { provider: this.ProviderToUse }),
        `DNS verification failed for ${domain.Domain}.`,
      );
      this.applyServerDomainState(domain, payload);
      domain.LastVerifiedAt = new Date();
      if (payload.Success && payload.Verified) {
        domain.VerifiedAt = domain.VerifiedAt ?? domain.LastVerifiedAt;
      }
      this.SelectDomain(domain);
      this.reportVerifyOutcome(domain, payload);
      this.RefreshRequested.emit();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to verify DNS.';
    } finally {
      this.BusyDomainId = null;
      this.cdr.markForCheck();
    }
  }

  private buildProvisioningInput(domain: MJCommunicationSendingDomainEntity): CommsSendingDomainInput {
    const subdomain = this.ProvisionSubdomain.trim();
    const dkimSelector = this.ProvisionCustomDkimSelector.trim();
    return {
      DomainID: domain.ID,
      AutomaticSecurity: this.ProvisionAutomaticSecurity,
      ...(subdomain ? { Subdomain: subdomain } : {}),
      ...(dkimSelector ? { CustomDkimSelector: dkimSelector } : {}),
      ...(this.ProvisionCustomSpf ? { CustomSpf: true } : {}),
      ...(this.ProvisionDefault ? { Default: true } : {}),
    };
  }

  /** Mirrors the DNS records and status the server reports onto the in-memory row for display. */
  private applyServerDomainState(domain: MJCommunicationSendingDomainEntity, payload: CommsSendingDomainAuthOutput): void {
    if (payload.DNSRecordsJSON) {
      domain.DNSRecords = payload.DNSRecordsJSON;
    }
    const status = DOMAIN_STATUSES.find((s) => s === payload.Status);
    if (status) {
      domain.Status = status;
    }
  }

  private reportVerifyOutcome(domain: MJCommunicationSendingDomainEntity, payload: CommsSendingDomainAuthOutput): void {
    if (!payload.Success) {
      this.ErrorMessage = payload.ErrorMessage || `DNS verification failed for ${domain.Domain}.`;
    } else if (payload.Verified) {
      this.StatusMessage = `${domain.Domain} is Verified.`;
    } else if (payload.ErrorMessage) {
      this.ErrorMessage = payload.ErrorMessage;
    } else {
      this.StatusMessage = `DNS check recorded for ${domain.Domain}. Review any failed records below and publish all DNS records to complete verification.`;
    }
  }

  public AddRecommendedDmarc(): void {
    if (!this.SelectedDomain) return;
    const host = `_dmarc.${this.SelectedDomain.Domain}`;
    const existingIdx = this.SelectedRecords.findIndex(
      (r) => r.Purpose === 'DMARC' && r.Host.trim().toLowerCase() === host.toLowerCase(),
    );
    if (existingIdx !== -1) {
      this.StartEditRecord(existingIdx);
      return;
    }
    this.SelectedRecords = [
      ...this.SelectedRecords,
      {
        Purpose: 'DMARC',
        Type: 'TXT',
        Host: host,
        Value: `v=DMARC1; p=none; rua=mailto:dmarc@${this.SelectedDomain.Domain}`,
        Validated: false,
      },
    ];
    this.DnsRecordsDirty = true;
    this.StatusMessage = 'Added recommended DMARC record. Click "Save DNS Records" to persist.';
    this.cdr.markForCheck();
  }

  public StartEditRecord(index: number): void {
    const rec = this.SelectedRecords[index];
    if (!rec) return;
    this.EditingRecordIndex = index;
    this.DraftRecordPurpose = rec.Purpose;
    this.DraftRecordType = rec.Type;
    this.DraftRecordHost = rec.Host;
    this.DraftRecordValue = rec.Value;
    this.cdr.markForCheck();
  }

  public CancelEditRecord(): void {
    this.EditingRecordIndex = null;
    this.DraftRecordHost = '';
    this.DraftRecordValue = '';
    this.cdr.markForCheck();
  }

  public ApplyDraftRecord(): void {
    const host = this.DraftRecordHost.trim();
    const value = this.DraftRecordValue.trim();
    if (!host || !value) return;

    const updated: DomainDNSRecord = {
      Purpose: this.DraftRecordPurpose,
      Type: this.DraftRecordType,
      Host: host,
      Value: value,
      Validated: false,
    };

    if (this.EditingRecordIndex !== null && this.EditingRecordIndex >= 0 && this.EditingRecordIndex < this.SelectedRecords.length) {
      const next = [...this.SelectedRecords];
      next[this.EditingRecordIndex] = updated;
      this.SelectedRecords = next;
    } else {
      this.SelectedRecords = [...this.SelectedRecords, updated];
    }

    this.DnsRecordsDirty = true;
    this.EditingRecordIndex = null;
    this.DraftRecordHost = '';
    this.DraftRecordValue = '';
    this.cdr.markForCheck();
  }

  public RemoveRecord(index: number): void {
    if (index < 0 || index >= this.SelectedRecords.length) return;
    this.SelectedRecords = this.SelectedRecords.filter((_, i) => i !== index);
    if (this.EditingRecordIndex === index) {
      this.CancelEditRecord();
    } else if (this.EditingRecordIndex !== null && index < this.EditingRecordIndex) {
      this.EditingRecordIndex -= 1;
    }
    this.DnsRecordsDirty = true;
    this.cdr.markForCheck();
  }

  public async SaveDnsRecords(): Promise<boolean> {
    if (!this.SelectedDomain) return false;
    if (this.refuseRevoked(this.SelectedDomain)) return false;
    this.IsSavingDns = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    const domain = this.SelectedDomain;
    const priorDnsRecords = domain.DNSRecords;
    const wasVerified = domain.Status === 'Verified';
    try {
      domain.DNSRecords = JSON.stringify(this.SelectedRecords);
      if (!(await domain.Save())) {
        throw new Error(domain.LatestResult?.CompleteMessage || 'Failed to save DNS records.');
      }
      this.DnsRecordsDirty = false;
      // The server puts a verified domain whose DNS records changed back to Pending.
      const savedCount = `Saved ${this.SelectedRecords.length} DNS record(s) for ${domain.Domain}.`;
      this.StatusMessage =
        wasVerified && domain.Status !== 'Verified'
          ? `${savedCount} Its verification no longer applies: publish the records and click Verify DNS.`
          : savedCount;
      this.RefreshRequested.emit();
      return true;
    } catch (err) {
      domain.DNSRecords = priorDnsRecords;
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to save DNS records.';
      return false;
    } finally {
      this.IsSavingDns = false;
      this.cdr.markForCheck();
    }
  }

  public async CopyDnsField(key: string, value: string): Promise<void> {
    if (!value) return;
    // Shows the "copied" state only when the value reached the clipboard (the API is unavailable outside HTTPS).
    if (await CopyTextToClipboard(value)) {
      this.CopiedKey = key;
      this.cdr.markForCheck();
    }
  }

  private parseRecords(raw: string | null): DomainDNSRecord[] {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as DomainDNSRecord[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
}
