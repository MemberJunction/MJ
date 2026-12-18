import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgGridAngular } from 'ag-grid-angular';
import type { ColDef, GridOptions, RowClickedEvent } from 'ag-grid-community';
import { RunView } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { IndexByUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import type { DomainDNSRecord } from '@memberjunction/communication-types';
import type {
  CommsSendingDomainInput,
  MJCommunicationProviderEntity,
  MJCommunicationSendingDomainEntity,
} from '@memberjunction/core-entities';
import {
  CommsGridTheme,
  ExecuteCommsRemoteOp,
  OpenCommsEntityRecord,
  type CommsAdminLoadedMetadata,
  type CommsAdminMutationOpOutput,
  type CommsCredentialSummary,
  type CommsSendingDomainOpOutput,
} from './communications-admin.types';

const DOMAIN_STATUS_OPTIONS: ReadonlyArray<MJCommunicationSendingDomainEntity['Status']> = [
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
  imports: [FormsModule, MJButtonDirective, AgGridAngular],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./communications-admin.css'],
  template: `
    <div class="comms-card">
      <div class="comms-card-header">
        <div>
          <h3 class="comms-card-title">Sending Domains &amp; DNS</h3>
          <p class="comms-card-subtitle">
            Register sending domains, configure SPF/DKIM/DMARC/Return-Path DNS records, and verify live authentication.
          </p>
        </div>
        <div class="comms-actions-row">
          @if (RevokedCount > 0) {
            <label class="comms-checkbox-inline">
              <input type="checkbox" [(ngModel)]="ShowRevoked" />
              <span>Show Revoked ({{ RevokedCount }})</span>
            </label>
          }
          @if (SelectedDomain) {
            <button type="button" mjButton variant="outline" size="sm" (click)="OpenDomainForm(SelectedDomain)">
              Edit in Form
            </button>
            <button
              type="button"
              mjButton
              variant="primary"
              size="sm"
              [disabled]="IsBusy(SelectedDomain.ID)"
              (click)="VerifyDns(SelectedDomain)"
            >
              <i class="fa-solid fa-shield-check"></i> Verify DNS
            </button>
            <button
              type="button"
              mjButton
              variant="danger"
              size="sm"
              [disabled]="IsBusy(SelectedDomain.ID)"
              (click)="RequestRevokeDomain(SelectedDomain)"
            >
              Revoke
            </button>
          }
        </div>
      </div>

      <div class="comms-form-grid" style="margin-bottom: 16px;">
        <label class="comms-field">
          <span>Domain</span>
          <input class="comms-input" type="text" [(ngModel)]="NewDomain" placeholder="mail.example.com" />
        </label>
        <label class="comms-field">
          <span>Provider</span>
          <select class="comms-select" [(ngModel)]="NewProviderId">
            @for (prov of Providers; track prov.ID) {
              <option [value]="prov.ID">{{ prov.Name }}</option>
            }
          </select>
        </label>
        <label class="comms-field">
          <span>Credential (optional)</span>
          <select class="comms-select" [(ngModel)]="NewCredentialId">
            <option value="">(Default / Provider Credential)</option>
            @for (cred of Metadata?.Credentials ?? []; track cred.ID) {
              <option [value]="cred.ID">
                {{ cred.Name }}{{ cred.IsActive ? '' : ' (Inactive)' }}
              </option>
            }
          </select>
        </label>
        <div class="comms-field" style="justify-content: flex-end;">
          <button
            type="button"
            mjButton
            variant="primary"
            size="sm"
            [disabled]="IsAdding || !NewDomain.trim() || !NewProviderId"
            (click)="AddDomain()"
          >
            <i class="fa-solid fa-plus"></i> {{ IsAdding ? 'Adding…' : 'Add Domain' }}
          </button>
        </div>
      </div>

      <ag-grid-angular
        [theme]="GridTheme"
        [columnDefs]="DomainCols"
        [gridOptions]="GridOptions"
        [rowData]="VisibleDomains"
        (rowClicked)="OnDomainRowClicked($event)"
      />

      @if (ErrorMessage) {
        <p class="comms-error-msg">{{ ErrorMessage }}</p>
      }
      @if (StatusMessage) {
        <p class="comms-status-msg">{{ StatusMessage }}</p>
      }
    </div>

    @if (SelectedDomain) {
      <!-- Inline Domain Settings & Provider DNS Provisioning Options -->
      <div class="comms-card">
        <div class="comms-card-header">
          <div>
            <h3 class="comms-card-title">Domain Settings — {{ SelectedDomain.Domain }}</h3>
            <p class="comms-card-subtitle">
              Status:
              <span
                class="comms-pill"
                [class.comms-pill--verified]="SelectedDomain.Status === 'Verified'"
                [class.comms-pill--pending]="SelectedDomain.Status === 'Pending'"
                [class.comms-pill--failed]="SelectedDomain.Status === 'Failed' || SelectedDomain.Status === 'Revoked'"
              >
                {{ SelectedDomain.Status }}
              </span>
              · Verified At: {{ FormatDate(SelectedDomain.VerifiedAt) }}
              · Last Checked: {{ FormatDate(SelectedDomain.LastVerifiedAt) }}
            </p>
          </div>
        </div>

        <div class="comms-subpanel">
          <div class="comms-subpanel-header">
            <h4 class="comms-section-label">Domain Configuration</h4>
            <button
              type="button"
              mjButton
              variant="primary"
              size="sm"
              [disabled]="IsSavingDomain || !EditDomain.trim() || !EditProviderId"
              (click)="SaveDomainSettings()"
            >
              <i class="fa-solid fa-floppy-disk"></i> {{ IsSavingDomain ? 'Saving…' : 'Save Domain Settings' }}
            </button>
          </div>

          <div class="comms-form-grid">
            <label class="comms-field">
              <span>Domain</span>
              <input class="comms-input" type="text" [(ngModel)]="EditDomain" />
            </label>
            <label class="comms-field">
              <span>Provider</span>
              <select class="comms-select" [(ngModel)]="EditProviderId">
                @for (prov of Providers; track prov.ID) {
                  <option [value]="prov.ID">{{ prov.Name }}</option>
                }
              </select>
            </label>
            <label class="comms-field">
              <span>Credential</span>
              <select class="comms-select" [(ngModel)]="EditCredentialId">
                <option value="">(Default / Provider Credential)</option>
                @for (cred of Metadata?.Credentials ?? []; track cred.ID) {
                  <option [value]="cred.ID">
                    {{ cred.Name }}{{ cred.IsActive ? '' : ' (Inactive)' }}
                  </option>
                }
              </select>
            </label>
            <label class="comms-field">
              <span>Provider Domain ID</span>
              <input class="comms-input" type="text" [(ngModel)]="EditProviderDomainId" placeholder="(auto-populated by provider)" />
            </label>
            <label class="comms-field">
              <span>Status</span>
              <select class="comms-select" [(ngModel)]="EditStatus">
                @for (st of DomainStatusOptions; track st) {
                  <option [value]="st">{{ st }}</option>
                }
              </select>
            </label>
          </div>
        </div>

        <div class="comms-subpanel">
          <div class="comms-subpanel-header">
            <h4 class="comms-section-label">Provider DNS Provisioning Options</h4>
            <button
              type="button"
              mjButton
              variant="secondary"
              size="sm"
              [disabled]="IsBusy(SelectedDomain.ID)"
              (click)="GenerateDnsRecords(SelectedDomain)"
            >
              <i class="fa-solid fa-wand-magic-sparkles"></i>
              {{ IsBusy(SelectedDomain.ID) ? 'Generating…' : 'Generate Provider DNS' }}
            </button>
          </div>

          <div class="comms-form-grid">
            <label class="comms-field">
              <span>Return-Path Subdomain (optional)</span>
              <input class="comms-input" type="text" [(ngModel)]="ProvisionSubdomain" placeholder="e.g. em1234" />
            </label>
            <label class="comms-field">
              <span>Custom DKIM Selector (optional)</span>
              <input class="comms-input" type="text" [(ngModel)]="ProvisionCustomDkimSelector" placeholder="e.g. mj1 (3 chars)" maxlength="12" />
            </label>
          </div>

          <div class="comms-checkbox-row">
            <label class="comms-checkbox-inline">
              <input type="checkbox" [(ngModel)]="ProvisionAutomaticSecurity" />
              <span>Automatic Security (CNAME DKIM rotation)</span>
            </label>
            <label class="comms-checkbox-inline">
              <input type="checkbox" [(ngModel)]="ProvisionCustomSpf" />
              <span>Custom SPF</span>
            </label>
            <label class="comms-checkbox-inline">
              <input type="checkbox" [(ngModel)]="ProvisionDefault" />
              <span>Set as Provider Default Domain</span>
            </label>
          </div>
        </div>
      </div>

      <!-- DNS Records Editor & Live Diagnostics -->
      <div class="comms-card">
        <div class="comms-card-header">
          <div>
            <h3 class="comms-card-title">
              DNS Records for {{ SelectedDomain.Domain }}
              @if (DnsRecordsDirty) {
                <span class="comms-dirty-badge">Unsaved Changes</span>
              }
            </h3>
            <p class="comms-card-subtitle">
              Provider: {{ ResolveProviderName(SelectedDomain) }} · Credential: {{ ResolveCredentialName(SelectedDomain) }}
              · Publish these records at your DNS host, then click Verify DNS.
            </p>
          </div>
          <div class="comms-actions-row">
            <button
              type="button"
              mjButton
              variant="outline"
              size="sm"
              (click)="AddRecommendedDmarc()"
            >
              <i class="fa-solid fa-shield-halved"></i> + Add DMARC
            </button>
            <button
              type="button"
              mjButton
              variant="secondary"
              size="sm"
              [disabled]="!DnsRecordsDirty || IsSavingDns"
              (click)="SaveDnsRecords()"
            >
              <i class="fa-solid fa-floppy-disk"></i> {{ IsSavingDns ? 'Saving…' : 'Save DNS Records' }}
            </button>
            <button
              type="button"
              mjButton
              variant="primary"
              size="sm"
              [disabled]="IsBusy(SelectedDomain.ID) || IsSavingDns"
              (click)="VerifyDns(SelectedDomain)"
            >
              <i class="fa-solid fa-check-double"></i> Verify DNS
            </button>
          </div>
        </div>

        <!-- Inline Add / Edit DNS Record Form -->
        <div class="comms-subpanel">
          <div class="comms-subpanel-header">
            <h4 class="comms-section-label">
              {{ EditingRecordIndex !== null ? 'Edit DNS Record' : 'Add Custom DNS Record' }}
            </h4>
            @if (EditingRecordIndex !== null) {
              <button type="button" mjButton variant="flat" size="sm" (click)="CancelEditRecord()">
                Cancel Edit
              </button>
            }
          </div>
          <div class="comms-form-grid">
            <label class="comms-field">
              <span>Purpose</span>
              <select class="comms-select" [(ngModel)]="DraftRecordPurpose">
                @for (p of DnsPurposeOptions; track p) {
                  <option [value]="p">{{ p }}</option>
                }
              </select>
            </label>
            <label class="comms-field">
              <span>Type</span>
              <select class="comms-select" [(ngModel)]="DraftRecordType">
                @for (t of DnsTypeOptions; track t) {
                  <option [value]="t">{{ t }}</option>
                }
              </select>
            </label>
            <label class="comms-field">
              <span>Host</span>
              <input class="comms-input" type="text" [(ngModel)]="DraftRecordHost" [placeholder]="'_dmarc.' + SelectedDomain.Domain" />
            </label>
            <label class="comms-field">
              <span>Value</span>
              <input class="comms-input" type="text" [(ngModel)]="DraftRecordValue" placeholder="v=DMARC1; p=none;" />
            </label>
            <div class="comms-field" style="justify-content: flex-end;">
              <button
                type="button"
                mjButton
                variant="outline"
                size="sm"
                [disabled]="!DraftRecordHost.trim() || !DraftRecordValue.trim()"
                (click)="ApplyDraftRecord()"
              >
                <i class="fa-solid" [class.fa-check]="EditingRecordIndex !== null" [class.fa-plus]="EditingRecordIndex === null"></i>
                {{ EditingRecordIndex !== null ? 'Update Record' : 'Add Record' }}
              </button>
            </div>
          </div>
        </div>

        @if (SelectedRecords.length > 0) {
          <div class="comms-table-wrap">
            <table class="comms-table">
              <thead>
                <tr>
                  <th>Purpose</th>
                  <th>Type</th>
                  <th>Host</th>
                  <th>Value</th>
                  <th>Validation</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                @for (rec of SelectedRecords; track $index) {
                  <tr>
                    <td><span class="comms-pill">{{ rec.Purpose }}</span></td>
                    <td><span class="comms-cell-mono">{{ rec.Type }}</span></td>
                    <td>
                      <div class="comms-copy-cell">
                        <span class="comms-cell-mono">{{ rec.Host }}</span>
                        <button
                          type="button"
                          mjButton
                          variant="flat"
                          size="sm"
                          (click)="CopyDnsField('host-' + $index, rec.Host)"
                          title="Copy DNS Host"
                        >
                          <i class="fa-solid" [class.fa-check]="CopiedKey === 'host-' + $index" [class.fa-copy]="CopiedKey !== 'host-' + $index"></i>
                        </button>
                      </div>
                    </td>
                    <td>
                      <div class="comms-copy-cell">
                        <span class="comms-cell-mono">{{ rec.Value || '—' }}</span>
                        @if (rec.Value) {
                          <button
                            type="button"
                            mjButton
                            variant="flat"
                            size="sm"
                            (click)="CopyDnsField('val-' + $index, rec.Value)"
                            title="Copy DNS Value"
                          >
                            <i class="fa-solid" [class.fa-check]="CopiedKey === 'val-' + $index" [class.fa-copy]="CopiedKey !== 'val-' + $index"></i>
                          </button>
                        }
                      </div>
                    </td>
                    <td>
                      <span
                        class="comms-pill"
                        [class.comms-pill--verified]="rec.Validated"
                        [class.comms-pill--pending]="!rec.Validated && !rec.LastError"
                        [class.comms-pill--failed]="!rec.Validated && !!rec.LastError"
                      >
                        {{ rec.Validated ? 'Valid' : (rec.LastError ? 'Failed' : 'Pending') }}
                      </span>
                      @if (rec.LastError) {
                        <div class="comms-dns-error-text">{{ rec.LastError }}</div>
                      }
                    </td>
                    <td>
                      <div class="comms-actions-row">
                        <button type="button" mjButton variant="flat" size="sm" (click)="StartEditRecord($index)">
                          Edit
                        </button>
                        <button type="button" mjButton variant="flat" size="sm" (click)="RemoveRecord($index)">
                          Remove
                        </button>
                      </div>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        } @else {
          <p class="comms-card-subtitle">
            No DNS records configured yet. Click "Generate Provider DNS" for provider-managed records or add custom DNS records above.
          </p>
        }
      </div>
    }

    @if (PendingRevokeDomain) {
      <div class="comms-modal-backdrop" (click)="CancelRevokeDomain()">
        <div class="comms-modal" (click)="$event.stopPropagation()">
          <div class="comms-modal-header">
            <i class="fa-solid fa-triangle-exclamation"></i>
            <h3>Revoke Sending Domain</h3>
          </div>
          <div class="comms-modal-body">
            <p>
              Revoking <strong>{{ PendingRevokeDomain.Domain }}</strong> removes its domain authentication
              registration from the provider (if linked) and marks the domain <strong>Revoked</strong>.
            </p>
            <p>
              Senders bound to providers with <em>Require Verified Domain</em> enabled will not be able to send from this domain until re-verified.
            </p>
          </div>
          <div class="comms-modal-footer">
            <button
              type="button"
              mjButton
              variant="danger"
              size="sm"
              [disabled]="IsBusy(PendingRevokeDomain.ID)"
              (click)="ConfirmRevokeDomain()"
            >
              {{ IsBusy(PendingRevokeDomain.ID) ? 'Revoking…' : 'Revoke Domain' }}
            </button>
            <button type="button" mjButton variant="flat" size="sm" (click)="CancelRevokeDomain()">
              Cancel
            </button>
          </div>
        </div>
      </div>
    }
  `,
})
export class CommsSendingDomainsTabComponent extends BaseAngularComponent implements OnInit {
  public readonly GridTheme = CommsGridTheme();
  public readonly DomainStatusOptions = DOMAIN_STATUS_OPTIONS;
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
  private providersById = new UUIDMap<MJCommunicationProviderEntity>();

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

  public Providers: MJCommunicationProviderEntity[] = [];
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
  public PendingRevokeDomain: MJCommunicationSendingDomainEntity | null = null;
  public CopiedKey: string | null = null;
  public StatusMessage = '';
  public ErrorMessage = '';

  // Inline domain settings editor fields
  public EditDomain = '';
  public EditProviderId = '';
  public EditCredentialId = '';
  public EditProviderDomainId = '';
  public EditStatus: MJCommunicationSendingDomainEntity['Status'] = 'Pending';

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
      const res = await rv.RunView<MJCommunicationProviderEntity>({
        EntityName: 'MJ: Communication Providers',
        ExtraFilter: `Status='Active'`,
        OrderBy: 'Name',
        ResultType: 'entity_object',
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

  public async SaveDomainSettings(): Promise<void> {
    if (!this.SelectedDomain) return;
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
      domain.Status = this.EditStatus;
      if (!(await domain.Save())) {
        throw new Error(domain.LatestResult?.CompleteMessage || 'Failed to save sending domain settings.');
      }
      this.StatusMessage = `Saved settings for ${domain.Domain}.`;
      this.RefreshRequested.emit();
    } catch (err) {
      domain.Domain = prior.Domain;
      domain.CommunicationProviderID = prior.CommunicationProviderID;
      domain.CredentialID = prior.CredentialID;
      domain.ProviderDomainID = prior.ProviderDomainID;
      domain.Status = prior.Status;
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to save sending domain settings.';
    } finally {
      this.IsSavingDomain = false;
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
    this.PendingRevokeDomain = null;
    await this.DeleteDomain(target);
  }

  public async DeleteDomain(domain: MJCommunicationSendingDomainEntity): Promise<void> {
    this.BusyDomainId = domain.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      const payload = await ExecuteCommsRemoteOp<{ DomainID: string }, CommsAdminMutationOpOutput>(
        this.ProviderToUse,
        'Communications.DeleteSendingDomain',
        { DomainID: domain.ID },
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
    this.EditStatus = domain.Status;
    this.cdr.markForCheck();
  }

  public IsBusy(id: string): boolean {
    return UUIDsEqual(this.BusyDomainId, id);
  }

  public async GenerateDnsRecords(domain: MJCommunicationSendingDomainEntity): Promise<void> {
    this.BusyDomainId = domain.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      const input: CommsSendingDomainInput = {
        DomainID: domain.ID,
        AutomaticSecurity: this.ProvisionAutomaticSecurity,
        ...(this.ProvisionSubdomain.trim() ? { Subdomain: this.ProvisionSubdomain.trim() } : {}),
        ...(this.ProvisionCustomDkimSelector.trim()
          ? { CustomDkimSelector: this.ProvisionCustomDkimSelector.trim() }
          : {}),
        ...(this.ProvisionCustomSpf ? { CustomSpf: true } : {}),
        ...(this.ProvisionDefault ? { Default: true } : {}),
      };
      const payload = await ExecuteCommsRemoteOp<CommsSendingDomainInput, CommsSendingDomainOpOutput>(
        this.ProviderToUse,
        'Communications.CreateSendingDomain',
        input,
      );
      if (!payload.Success) {
        throw new Error(payload.ErrorMessage || 'Failed to create provider domain authentication.');
      }
      if (payload.DNSRecordsJSON) {
        domain.DNSRecords = payload.DNSRecordsJSON;
      }
      if (payload.ProviderDomainID) {
        domain.ProviderDomainID = payload.ProviderDomainID;
      }
      if (payload.Status) {
        domain.Status = payload.Status as MJCommunicationSendingDomainEntity['Status'];
      }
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

  public async VerifyDns(domain: MJCommunicationSendingDomainEntity): Promise<void> {
    if (this.DnsRecordsDirty && this.SelectedDomain && UUIDsEqual(this.SelectedDomain.ID, domain.ID)) {
      const saved = await this.SaveDnsRecords();
      if (!saved) return;
    }

    this.BusyDomainId = domain.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      const payload = await ExecuteCommsRemoteOp<{ DomainID: string }, CommsSendingDomainOpOutput>(
        this.ProviderToUse,
        'Communications.VerifySendingDomain',
        { DomainID: domain.ID },
      );
      if (payload.DNSRecordsJSON) {
        domain.DNSRecords = payload.DNSRecordsJSON;
      }
      if (payload.Status) {
        domain.Status = payload.Status as MJCommunicationSendingDomainEntity['Status'];
      }
      domain.LastVerifiedAt = new Date();
      if (payload.Verified) {
        domain.VerifiedAt = domain.VerifiedAt ?? domain.LastVerifiedAt;
      }
      this.SelectDomain(domain);
      if (!payload.Success) {
        this.ErrorMessage = payload.ErrorMessage || `DNS verification failed for ${domain.Domain}.`;
      } else {
        this.StatusMessage = payload.Verified
          ? `${domain.Domain} is Verified.`
          : `DNS check recorded for ${domain.Domain}. Review any failed records below and publish all DNS records to complete verification.`;
      }
      this.RefreshRequested.emit();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to verify DNS.';
    } finally {
      this.BusyDomainId = null;
      this.cdr.markForCheck();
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
    this.IsSavingDns = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    const domain = this.SelectedDomain;
    const priorDnsRecords = domain.DNSRecords;
    try {
      domain.DNSRecords = JSON.stringify(this.SelectedRecords);
      if (!(await domain.Save())) {
        throw new Error(domain.LatestResult?.CompleteMessage || 'Failed to save DNS records.');
      }
      this.DnsRecordsDirty = false;
      this.StatusMessage = `Saved ${this.SelectedRecords.length} DNS record(s) for ${domain.Domain}.`;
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
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      }
      this.CopiedKey = key;
      this.cdr.markForCheck();
    } catch {
      // Clipboard API may be unavailable in non-HTTPS contexts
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
