import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgGridAngular } from 'ag-grid-angular';
import type { ColDef, GridOptions, RowClickedEvent } from 'ag-grid-community';
import { RunView } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJAlertComponent, MJButtonDirective, MJConfirmDialogComponent } from '@memberjunction/ng-ui-components';
import {
  CommunicationsBlockEndpointOperation,
  CommunicationsEraseEndpointPIIOperation,
  CommunicationsRevokeSuppressionOperation,
  type CommsEraseEndpointPIIOutput,
  type MJCommunicationConsentAuditLogEntity,
  type MJCommunicationEndpointEntity,
  type MJCommunicationSuppressionEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
  CommsGridTheme,
  OpenCommsEntityRecord,
  RequireCommsOpOutput,
  type CommsAdminLoadedMetadata,
} from './communications-admin.types';

@Component({
  selector: 'mj-comms-endpoints-suppressions-tab',
  standalone: true,
  imports: [FormsModule, MJAlertComponent, MJButtonDirective, MJConfirmDialogComponent, AgGridAngular],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./communications-admin.css'],
  template: `
    <div class="comms-card">
      <div class="comms-card-header">
        <div>
          <h3 class="comms-card-title">Endpoint & Suppression Lookup</h3>
          <p class="comms-card-subtitle">Search by email or phone, inspect SoftBounceCount, and manage Admin Blocks.</p>
        </div>
      </div>

      <div class="comms-actions-row">
        <input
          class="mj-input comms-search-input"
          type="text"
          [(ngModel)]="SearchAddress"
          placeholder="user@example.com or +15551234567"
          aria-label="Endpoint email address or phone number"
          (keyup.enter)="Search()"
        />
        <button type="button" mjButton variant="primary" size="sm" [disabled]="IsLoading || !SearchAddress.trim()" (click)="Search()">
          <i class="fa-solid fa-magnifying-glass"></i>
          {{ IsLoading ? 'Searching…' : 'Search' }}
        </button>
      </div>

      @if (ErrorMessage) {
        <mj-alert class="comms-alert" Variant="error" Size="sm" [Message]="ErrorMessage" />
      }
      @if (WarningMessage) {
        <mj-alert class="comms-alert" Variant="warning" Size="sm" [Message]="WarningMessage" />
      }
      @if (StatusMessage) {
        <mj-alert class="comms-alert" Variant="success" Size="sm" [Message]="StatusMessage" />
      }
    </div>

    @if (Endpoints.length > 0) {
      <div class="comms-card">
        <div class="comms-card-header">
          <h3 class="comms-card-title">Endpoints ({{ Endpoints.length }})</h3>
          @if (SelectedEndpoint) {
            <div class="comms-actions-row">
              <button type="button" mjButton variant="outline" size="sm" (click)="OpenEndpointForm(SelectedEndpoint)">
                Open Form
              </button>
              <button type="button" mjButton variant="danger" size="sm" [disabled]="Busy" (click)="AddAdminBlock(SelectedEndpoint)">
                Add Admin Block
              </button>
              <button type="button"
                mjButton
                variant="danger"
                size="sm"
                [disabled]="Busy"
                (click)="RequestEraseEndpointPII(SelectedEndpoint)"
              >
                <i class="fa-solid fa-eraser"></i>
                {{ IsErased(SelectedEndpoint) ? 'Re-run PII Erasure (GDPR)' : 'Erase Endpoint PII (GDPR)' }}
              </button>
            </div>
          }
        </div>
        @if (SelectedEndpoint) {
          <mj-alert Variant="info" Size="sm" Role="group" aria-label="Selected endpoint">
           <div class="comms-detail-row">
            <span class="comms-detail-item">
              <span>Address:</span>
              <strong>{{ SelectedEndpoint.NormalizedValue || SelectedEndpoint.ValueHash }}</strong>
            </span>
            <span class="comms-detail-item">
              <span>Status:</span>
              <span
                class="comms-pill"
                [class.comms-pill--active]="SelectedEndpoint.Status === 'Active'"
                [class.comms-pill--pending]="SelectedEndpoint.Status === 'Soft Bouncing'"
                [class.comms-pill--blocked]="SelectedEndpoint.Status !== 'Active' && SelectedEndpoint.Status !== 'Soft Bouncing'"
              >
                {{ SelectedEndpoint.Status }}
              </span>
            </span>
            <span class="comms-detail-item">
              <span>Kind:</span>
              <span class="comms-pill comms-pill--info">{{ SelectedEndpoint.EndpointKind || 'Human' }}</span>
            </span>
            @if (SelectedEndpoint.EndpointKind === 'Agent' && SelectedEndpoint.AgentProtocol) {
              <span class="comms-detail-item">
                <span>Agent Protocol:</span>
                <strong>{{ SelectedEndpoint.AgentProtocol }}</strong>
              </span>
            }
            <span class="comms-detail-item">
              <span>Soft Bounces:</span>
              <strong>{{ SelectedEndpoint.SoftBounceCount }}</strong>
            </span>
           </div>
          </mj-alert>
        }
        <ag-grid-angular
          [theme]="GridTheme"
          [columnDefs]="EndpointCols"
          [gridOptions]="GridOptions"
          [rowData]="Endpoints"
          (rowClicked)="OnEndpointRowClicked($event)"
        />
      </div>
    }

    @if (Suppressions.length > 0) {
      <div class="comms-card">
        <div class="comms-card-header">
          <h3 class="comms-card-title">Suppressions ({{ Suppressions.length }})</h3>
          @if (SelectedSuppression) {
            <div class="comms-actions-row">
              <button type="button" mjButton variant="outline" size="sm" (click)="OpenSuppressionForm(SelectedSuppression)">
                Open Form
              </button>
              @if (SelectedSuppression.Status === 'Active') {
                <button type="button" mjButton variant="danger" size="sm" [disabled]="Busy" (click)="RequestRevokeSuppression(SelectedSuppression)">
                  Revoke Suppression
                </button>
              }
            </div>
          }
        </div>
        <ag-grid-angular
          [theme]="GridTheme"
          [columnDefs]="SuppressionCols"
          [gridOptions]="GridOptions"
          [rowData]="Suppressions"
          (rowClicked)="OnSuppressionRowClicked($event)"
        />
      </div>
    }

    @if (AuditLogs.length > 0) {
      <div class="comms-card">
        <div class="comms-card-header">
          <h3 class="comms-card-title">Consent Audit Log ({{ AuditLogs.length }})</h3>
        </div>
        <ag-grid-angular
          [theme]="GridTheme"
          [columnDefs]="AuditCols"
          [gridOptions]="GridOptions"
          [rowData]="AuditLogs"
        />
      </div>
    }

    <mj-confirm-dialog
      [Visible]="ShowEraseModal && !!SelectedEndpoint && !!ErasePreview"
      [Processing]="Busy"
      Type="danger"
      [Title]="EraseDialogTitle"
      [ConfirmText]="EraseConfirmText"
      CancelText="Cancel"
      (Confirmed)="ConfirmEraseEndpointPII()"
      (Cancelled)="CancelEraseModal()">
      @if (SelectedEndpoint && ErasePreview) {
        @if (EraseErrorMessage) {
          <mj-alert Variant="error" Size="sm" Title="Erasure did not complete" [Message]="EraseErrorMessage" />
        }
        <mj-alert Variant="error" Size="sm">
          @if (IsErased(SelectedEndpoint)) {
            This endpoint is already marked <strong>Erased</strong>. Re-running erasure finishes any scrubbing that
            an earlier run did not complete; rows that are already scrubbed are left as they are.
          } @else {
            This action permanently scrubs personally identifiable information for
            <strong>{{ SelectedEndpoint.NormalizedValue || SelectedEndpoint.ValueHash }}</strong>
            and marks the endpoint as <strong>Erased</strong>.
          }
          It removes the recipient and sender address, correlation data, deferred payload and message content
          on the endpoint's logs and activities. The endpoint's SHA-256 hash and suppressions are preserved so
          re-imports remain suppressed.
        </mj-alert>
        <div>Dry-run impact preview:</div>
        <ul class="comms-impact-list">
          <li>
            <strong>{{ ErasePreview.ScrubbedLogs ?? 0 }}</strong> Communication Log rows still to scrub
            (recipient and sender address, correlation data, deferred payload, message content)
          </li>
          <li>
            <strong>{{ ErasePreview.ScrubbedActivities ?? 0 }}</strong> Communication Activity rows still to scrub
            (IP address, User-Agent, raw payload, correlation data)
          </li>
          <li>
            <strong>{{ ErasePreview.ScrubbedAuditLogs ?? 0 }}</strong> Consent Audit Log rows (append-only compliance log — preserved)
          </li>
        </ul>
      }
    </mj-confirm-dialog>

    <mj-confirm-dialog
      [Visible]="!!PendingRevokeSuppression"
      [Processing]="Busy"
      Type="warning"
      Title="Revoke Suppression"
      Message="Revoking this suppression immediately re-enables outbound messages to this endpoint."
      [DetailMessage]="PendingRevokeSuppression ? 'Reason: ' + PendingRevokeSuppression.Reason : ''"
      ConfirmText="Revoke Suppression"
      CancelText="Cancel"
      (Confirmed)="ConfirmRevokeSuppression()"
      (Cancelled)="CancelRevokeSuppression()">
    </mj-confirm-dialog>
  `,
})
export class CommsEndpointsSuppressionsTabComponent extends BaseAngularComponent {
  private readonly cdr = inject(ChangeDetectorRef);

  @Input() public Metadata: CommsAdminLoadedMetadata | null = null;

  public SearchAddress = '';
  public IsLoading = false;
  public Busy = false;
  public ErrorMessage = '';
  /** A completed action's caveat (e.g. revoked here, but the provider's own list was not cleared). Survives the reload that follows the action. */
  public WarningMessage = '';
  public StatusMessage = '';
  public Endpoints: MJCommunicationEndpointEntity[] = [];
  public Suppressions: MJCommunicationSuppressionEntity[] = [];
  public AuditLogs: MJCommunicationConsentAuditLogEntity[] = [];
  public SelectedEndpoint: MJCommunicationEndpointEntity | null = null;
  public SelectedSuppression: MJCommunicationSuppressionEntity | null = null;
  public ShowEraseModal = false;
  public ErasePreview: CommsEraseEndpointPIIOutput | null = null;
  /** Failure of the last erasure run, shown inside the open dialog so the admin can retry. */
  public EraseErrorMessage = '';
  public PendingRevokeSuppression: MJCommunicationSuppressionEntity | null = null;

  public readonly GridTheme = CommsGridTheme();
  public readonly GridOptions: GridOptions = {
    domLayout: 'autoHeight',
    suppressCellFocus: true,
    rowSelection: { mode: 'singleRow' },
  };
  public readonly EndpointCols: ColDef[] = [
    { field: 'NormalizedValue', headerName: 'Address', flex: 2, valueGetter: (p) => (p.data as MJCommunicationEndpointEntity | undefined)?.NormalizedValue || (p.data as MJCommunicationEndpointEntity | undefined)?.ValueHash || '' },
    { field: 'EndpointKind', headerName: 'Kind', flex: 1, valueFormatter: (p) => p.value || 'Human' },
    { field: 'Status', headerName: 'Status', flex: 1 },
    { field: 'SoftBounceCount', headerName: 'Soft Bounces', flex: 1 },
    { field: 'LastDeliveredAt', headerName: 'Last Delivered', flex: 1, valueFormatter: (p) => (p.value instanceof Date ? p.value.toISOString().slice(0, 10) : '—') },
  ];
  public readonly SuppressionCols: ColDef[] = [
    { field: 'Reason', headerName: 'Reason', flex: 1 },
    { field: 'Source', headerName: 'Source', flex: 1 },
    { field: 'Status', headerName: 'Status', flex: 1 },
    { field: 'EffectiveAt', headerName: 'Effective', flex: 1, valueFormatter: (p) => (p.value instanceof Date ? p.value.toISOString().slice(0, 10) : '—') },
  ];
  public readonly AuditCols: ColDef[] = [
    { field: 'Action', headerName: 'Action', flex: 1 },
    { field: 'Source', headerName: 'Source', flex: 1 },
    { field: '__mj_CreatedAt', headerName: 'Date', flex: 1, valueFormatter: (p) => (p.value instanceof Date ? p.value.toISOString().slice(0, 19) : '—') },
    { field: 'NewValue', headerName: 'New Value', flex: 2 },
  ];

  /** An erased endpoint can be erased again: a run that failed part way leaves rows still to scrub. */
  public IsErased(endpoint: MJCommunicationEndpointEntity): boolean {
    return endpoint.Status === 'Erased';
  }

  public get EraseDialogTitle(): string {
    return this.SelectedEndpoint && this.IsErased(this.SelectedEndpoint)
      ? 'Re-run GDPR Endpoint PII Erasure'
      : 'Confirm GDPR Endpoint PII Erasure';
  }

  public get EraseConfirmText(): string {
    return this.SelectedEndpoint && this.IsErased(this.SelectedEndpoint) ? 'Re-run Erasure' : 'Scrub PII Now';
  }

  public OnEndpointRowClicked(event: RowClickedEvent): void {
    this.SelectedEndpoint = (event.data as MJCommunicationEndpointEntity | undefined) ?? null;
    this.cdr.markForCheck();
  }

  public OnSuppressionRowClicked(event: RowClickedEvent): void {
    this.SelectedSuppression = (event.data as MJCommunicationSuppressionEntity | undefined) ?? null;
    this.cdr.markForCheck();
  }

  public OpenEndpointForm(endpoint: MJCommunicationEndpointEntity): void {
    OpenCommsEntityRecord('MJ: Communication Endpoints', endpoint.ID);
  }

  public OpenSuppressionForm(supp: MJCommunicationSuppressionEntity): void {
    OpenCommsEntityRecord('MJ: Communication Suppressions', supp.ID);
  }

  /** Incremented per search so a slower, older search cannot overwrite a newer one's results. */
  private searchSequence = 0;

  public async Search(): Promise<void> {
    const normalized = NormalizeSearchAddress(this.SearchAddress);
    if (!normalized) return;

    const sequence = ++this.searchSequence;
    this.IsLoading = true;
    this.ErrorMessage = '';
    this.WarningMessage = '';
    this.cdr.markForCheck();

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const selectedEndpointId = this.SelectedEndpoint?.ID ?? null;
      const endpoints = await this.loadEndpoints(rv, normalized);
      const suppressions = await this.loadSuppressions(rv, endpoints);
      const auditLogs = await this.loadAuditLogs(rv, suppressions);
      if (sequence !== this.searchSequence) return;
      this.Endpoints = endpoints;
      this.SelectedEndpoint = selectedEndpointId
        ? (endpoints.find((ep) => UUIDsEqual(ep.ID, selectedEndpointId)) ?? null)
        : (endpoints[0] ?? null);
      this.Suppressions = suppressions;
      this.AuditLogs = auditLogs;
    } catch (err) {
      if (sequence !== this.searchSequence) return;
      this.Endpoints = [];
      this.Suppressions = [];
      this.AuditLogs = [];
      this.ErrorMessage = err instanceof Error ? err.message : 'Search failed.';
    } finally {
      // A superseded search leaves the spinner to the newer one.
      if (sequence === this.searchSequence) {
        this.IsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  /**
   * Exact match on the normalized address, or on its hash so an erased endpoint (address removed,
   * hash kept) is still found. Both columns are indexed; a substring scan is not.
   */
  private async loadEndpoints(rv: RunView, normalized: string): Promise<MJCommunicationEndpointEntity[]> {
    const hash = await Sha256Hex(normalized);
    const byAddress = `NormalizedValue = '${EscapeSQLString(normalized)}'`;
    const res = await rv.RunView<MJCommunicationEndpointEntity>({
      EntityName: 'MJ: Communication Endpoints',
      ExtraFilter: hash ? `${byAddress} OR ValueHash = '${EscapeSQLString(hash)}'` : byAddress,
      MaxRows: 25,
      ResultType: 'entity_object',
    });
    if (!res.Success) throw new Error(`Endpoint lookup failed: ${res.ErrorMessage}`);
    return res.Results;
  }

  private async loadSuppressions(
    rv: RunView,
    endpoints: MJCommunicationEndpointEntity[],
  ): Promise<MJCommunicationSuppressionEntity[]> {
    if (endpoints.length === 0) return [];
    const ids = endpoints.map((e) => `'${EscapeSQLString(e.ID)}'`).join(',');
    const res = await rv.RunView<MJCommunicationSuppressionEntity>({
      EntityName: 'MJ: Communication Suppressions',
      ExtraFilter: `CommunicationEndpointID IN (${ids})`,
      OrderBy: 'EffectiveAt DESC',
      ResultType: 'entity_object',
    });
    // A failed read must not look like "no suppressions": the address would appear sendable.
    if (!res.Success) throw new Error(`Suppression lookup failed: ${res.ErrorMessage}`);
    return res.Results;
  }

  private async loadAuditLogs(
    rv: RunView,
    suppressions: MJCommunicationSuppressionEntity[],
  ): Promise<MJCommunicationConsentAuditLogEntity[]> {
    if (suppressions.length === 0) return [];
    const ids = suppressions.map((s) => `'${EscapeSQLString(s.ID)}'`).join(',');
    const res = await rv.RunView<MJCommunicationConsentAuditLogEntity>({
      EntityName: 'MJ: Communication Consent Audit Logs',
      ExtraFilter: `CommunicationSuppressionID IN (${ids})`,
      OrderBy: '__mj_CreatedAt DESC',
      MaxRows: 50,
      ResultType: 'entity_object',
    });
    if (!res.Success) throw new Error(`Consent audit lookup failed: ${res.ErrorMessage}`);
    return res.Results;
  }

  public async AddAdminBlock(endpoint: MJCommunicationEndpointEntity): Promise<void> {
    if (this.Busy) return;
    this.Busy = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.WarningMessage = '';
    this.cdr.markForCheck();
    try {
      const payload = RequireCommsOpOutput(
        await new CommunicationsBlockEndpointOperation().Execute({ EndpointID: endpoint.ID }, { provider: this.ProviderToUse }),
        'Failed to add Admin Block.',
      );
      if (!payload.Success) {
        throw new Error(payload.ErrorMessage || 'Failed to add Admin Block.');
      }
      await this.Search();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to add Admin Block.';
    } finally {
      this.Busy = false;
      this.cdr.markForCheck();
    }
  }

  public RequestRevokeSuppression(supp: MJCommunicationSuppressionEntity): void {
    this.PendingRevokeSuppression = supp;
    this.cdr.markForCheck();
  }

  public CancelRevokeSuppression(): void {
    this.PendingRevokeSuppression = null;
    this.cdr.markForCheck();
  }

  public async ConfirmRevokeSuppression(): Promise<void> {
    const supp = this.PendingRevokeSuppression;
    if (!supp) return;
    // The dialog stays open, showing its processing state, until the revoke has finished.
    try {
      await this.RevokeSuppression(supp);
    } finally {
      this.PendingRevokeSuppression = null;
      this.cdr.markForCheck();
    }
  }

  public async RevokeSuppression(supp: MJCommunicationSuppressionEntity): Promise<void> {
    if (this.Busy) return;
    this.Busy = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.WarningMessage = '';
    this.cdr.markForCheck();
    try {
      const payload = RequireCommsOpOutput(
        await new CommunicationsRevokeSuppressionOperation().Execute({ SuppressionID: supp.ID }, { provider: this.ProviderToUse }),
        'Failed to revoke suppression.',
      );
      if (!payload.Success) {
        throw new Error(payload.ErrorMessage || 'Failed to revoke suppression.');
      }
      // Busy stays set through the reload: the confirm dialog shows its processing state until
      // it closes, so a second click cannot start another revoke.
      await this.Search();
      // Set after the reload: Search() clears the banners for the search it starts.
      if (payload.WarningMessage) {
        this.WarningMessage = `Revoked in MJ, but downstream provider returned warning: ${payload.WarningMessage}`;
      }
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to revoke suppression.';
    } finally {
      this.Busy = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * Opens the erasure confirmation with a dry-run preview. Allowed on an endpoint that is already
   * `Erased`: the server operation is idempotent, so a re-run finishes scrubbing a failed run left behind.
   */
  public async RequestEraseEndpointPII(endpoint: MJCommunicationEndpointEntity): Promise<void> {
    if (this.Busy) return;
    this.SelectedEndpoint = endpoint;
    this.Busy = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.WarningMessage = '';
    this.EraseErrorMessage = '';
    this.cdr.markForCheck();

    try {
      this.ErasePreview = await this.runEraseEndpointPII(endpoint.ID, true, 'Failed to preview GDPR PII erasure.');
      this.ShowEraseModal = true;
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to preview GDPR PII erasure.';
    } finally {
      this.Busy = false;
      this.cdr.markForCheck();
    }
  }

  public CancelEraseModal(): void {
    this.ShowEraseModal = false;
    this.ErasePreview = null;
    this.EraseErrorMessage = '';
    this.cdr.markForCheck();
  }

  public async ConfirmEraseEndpointPII(): Promise<void> {
    const endpoint = this.SelectedEndpoint;
    if (!endpoint || this.Busy) return;

    this.Busy = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.WarningMessage = '';
    this.EraseErrorMessage = '';
    this.cdr.markForCheck();

    try {
      const result = await this.runEraseEndpointPII(endpoint.ID, false, 'GDPR PII erasure failed.');
      this.ShowEraseModal = false;
      this.ErasePreview = null;
      this.StatusMessage = `Erased endpoint PII: scrubbed ${result.ScrubbedLogs ?? 0} log(s) and ${result.ScrubbedActivities ?? 0} activity row(s); consent audit logs preserved (${result.ScrubbedAuditLogs ?? 0} scrubbed).`;
      this.Busy = false;
      await this.Search();
    } catch (err) {
      // Keep the dialog open with the server's message: a partial erasure must be visible and retryable.
      const message = err instanceof Error ? err.message : 'GDPR PII erasure failed.';
      this.EraseErrorMessage = message;
      this.ErrorMessage = `GDPR PII erasure did not complete: ${message}`;
    } finally {
      this.Busy = false;
      this.cdr.markForCheck();
    }
  }

  /** Runs (or dry-runs) the erasure operation, throwing with the server's message on any failure. */
  private async runEraseEndpointPII(
    endpointId: string,
    dryRun: boolean,
    fallbackMessage: string,
  ): Promise<CommsEraseEndpointPIIOutput> {
    const output = RequireCommsOpOutput(
      await new CommunicationsEraseEndpointPIIOperation().Execute(
        { EndpointID: endpointId, DryRun: dryRun },
        { provider: this.ProviderToUse },
      ),
      fallbackMessage,
    );
    if (!output.Success) {
      throw new Error(output.ErrorMessage || fallbackMessage);
    }
    return output;
  }
}

/**
 * Normalizes a typed address the way the server stores `NormalizedValue`: an email is trimmed and
 * lower-cased; anything else is reduced to its digits, keeping a leading `+`. This mirrors
 * `NormalizeEndpointAddress` in `@memberjunction/communication-engine`, which is server-only.
 */
export function NormalizeSearchAddress(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes('@')) return trimmed.toLowerCase();
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return null;
  return trimmed.startsWith('+') ? `+${digits}` : digits;
}

/**
 * SHA-256 hex digest, matching an endpoint's `ValueHash`. Returns null where the browser offers no
 * Web Crypto (`crypto.subtle` exists only in secure contexts: HTTPS or localhost); the caller then
 * matches by address alone, which finds every endpoint that has not been erased.
 */
export async function Sha256Hex(value: string): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    return null;
  }
  const bytes = await subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}
