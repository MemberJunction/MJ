import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgGridAngular } from 'ag-grid-angular';
import type { ColDef, GridOptions, RowClickedEvent } from 'ag-grid-community';
import { RunView } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective, MJConfirmDialogComponent } from '@memberjunction/ng-ui-components';
import type {
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationEndpointEntity,
  MJCommunicationSuppressionEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
  CommsGridTheme,
  ExecuteCommsRemoteOp,
  OpenCommsEntityRecord,
  type CommsAdminLoadedMetadata,
  type CommsAdminMutationOpOutput,
  type CommsBlockEndpointOpOutput,
  type CommsEraseEndpointPIIOpInput,
  type CommsEraseEndpointPIIOpOutput,
} from './communications-admin.types';

@Component({
  selector: 'mj-comms-endpoints-suppressions-tab',
  standalone: true,
  imports: [FormsModule, MJButtonDirective, MJConfirmDialogComponent, AgGridAngular],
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
          class="comms-input"
          type="text"
          style="max-width: 340px"
          [(ngModel)]="SearchAddress"
          placeholder="user@example.com or +15551234567"
          (keyup.enter)="Search()"
        />
        <button mjButton variant="primary" size="sm" [disabled]="IsLoading || !SearchAddress.trim()" (click)="Search()">
          <i class="fa-solid fa-magnifying-glass"></i>
          {{ IsLoading ? 'Searching…' : 'Search' }}
        </button>
      </div>

      @if (ErrorMessage) {
        <p class="comms-error-msg" role="alert">{{ ErrorMessage }}</p>
      }
      @if (StatusMessage) {
        <p class="comms-status-msg">{{ StatusMessage }}</p>
      }
    </div>

    @if (Endpoints.length > 0) {
      <div class="comms-card">
        <div class="comms-card-header">
          <h3 class="comms-card-title">Endpoints ({{ Endpoints.length }})</h3>
          @if (SelectedEndpoint) {
            <div class="comms-actions-row">
              <button mjButton variant="outline" size="sm" (click)="OpenEndpointForm(SelectedEndpoint)">
                Open Form
              </button>
              <button mjButton variant="danger" size="sm" [disabled]="Busy" (click)="AddAdminBlock(SelectedEndpoint)">
                Add Admin Block
              </button>
              <button
                mjButton
                variant="danger"
                size="sm"
                [disabled]="SelectedEndpoint.Status === 'Erased' || Busy"
                (click)="RequestEraseEndpointPII(SelectedEndpoint)"
              >
                <i class="fa-solid fa-eraser"></i>
                Erase Endpoint PII (GDPR)
              </button>
            </div>
          }
        </div>
        @if (SelectedEndpoint) {
          <div class="comms-detail-banner">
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
              <button mjButton variant="outline" size="sm" (click)="OpenSuppressionForm(SelectedSuppression)">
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
      Title="Confirm GDPR Endpoint PII Erasure"
      ConfirmText="Scrub PII Now"
      CancelText="Cancel"
      (Confirmed)="ConfirmEraseEndpointPII()"
      (Cancelled)="CancelEraseModal()">
      @if (SelectedEndpoint && ErasePreview) {
        <div class="comms-danger-callout">
          This action permanently scrubs personally identifiable information for
          <strong>{{ SelectedEndpoint.NormalizedValue || SelectedEndpoint.ValueHash }}</strong>
          and marks the endpoint as <strong>Erased</strong>. Its SHA-256 hash and suppressions are preserved so re-imports remain suppressed.
        </div>
        <div>Dry-run impact preview:</div>
        <ul class="comms-impact-list">
          <li>
            <strong>{{ ErasePreview.ScrubbedLogs ?? 0 }}</strong> Communication Log rows (<code>RecipientAddress</code> / payload values will be scrubbed)
          </li>
          <li>
            <strong>{{ ErasePreview.ScrubbedActivities ?? 0 }}</strong> Communication Activity rows (IP, User-Agent, and raw payload will be scrubbed)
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
  public StatusMessage = '';
  public Endpoints: MJCommunicationEndpointEntity[] = [];
  public Suppressions: MJCommunicationSuppressionEntity[] = [];
  public AuditLogs: MJCommunicationConsentAuditLogEntity[] = [];
  public SelectedEndpoint: MJCommunicationEndpointEntity | null = null;
  public SelectedSuppression: MJCommunicationSuppressionEntity | null = null;
  public ShowEraseModal = false;
  public ErasePreview: CommsEraseEndpointPIIOpOutput | null = null;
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

  public async Search(): Promise<void> {
    const normalized = NormalizeSearchAddress(this.SearchAddress);
    if (!normalized) return;

    this.IsLoading = true;
    this.ErrorMessage = '';
    this.cdr.markForCheck();

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const selectedEndpointId = this.SelectedEndpoint?.ID ?? null;
      this.Endpoints = await this.loadEndpoints(rv, normalized);
      this.SelectedEndpoint = selectedEndpointId
        ? (this.Endpoints.find((ep) => UUIDsEqual(ep.ID, selectedEndpointId)) ?? null)
        : (this.Endpoints[0] ?? null);
      this.Suppressions = await this.loadSuppressions(rv, this.Endpoints);
      this.AuditLogs = await this.loadAuditLogs(rv, this.Suppressions);
    } catch (err) {
      this.Endpoints = [];
      this.Suppressions = [];
      this.AuditLogs = [];
      this.ErrorMessage = err instanceof Error ? err.message : 'Search failed.';
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  /**
   * Exact match on the normalized address, or on its hash so an erased endpoint (address removed,
   * hash kept) is still found. Both columns are indexed; a substring scan is not.
   */
  private async loadEndpoints(rv: RunView, normalized: string): Promise<MJCommunicationEndpointEntity[]> {
    const hash = await Sha256Hex(normalized);
    const res = await rv.RunView<MJCommunicationEndpointEntity>({
      EntityName: 'MJ: Communication Endpoints',
      ExtraFilter: `NormalizedValue = '${EscapeSQLString(normalized)}' OR ValueHash = '${EscapeSQLString(hash)}'`,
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
    this.cdr.markForCheck();
    try {
      const payload = await ExecuteCommsRemoteOp<{ EndpointID: string }, CommsBlockEndpointOpOutput>(
        this.ProviderToUse,
        'Communications.BlockEndpoint',
        { EndpointID: endpoint.ID },
      );
      if (!payload.Success) {
        throw new Error(payload.ErrorMessage || 'Failed to add Admin Block.');
      }
      this.Busy = false;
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
    this.PendingRevokeSuppression = null;
    await this.RevokeSuppression(supp);
  }

  public async RevokeSuppression(supp: MJCommunicationSuppressionEntity): Promise<void> {
    if (this.Busy) return;
    this.Busy = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();
    try {
      const payload = await ExecuteCommsRemoteOp<{ SuppressionID: string }, CommsAdminMutationOpOutput>(
        this.ProviderToUse,
        'Communications.RevokeSuppression',
        { SuppressionID: supp.ID },
      );
      if (!payload.Success) {
        throw new Error(payload.ErrorMessage || 'Failed to revoke suppression.');
      }
      if (payload.WarningMessage) {
        this.ErrorMessage = `Revoked in MJ, but downstream provider returned warning: ${payload.WarningMessage}`;
      }
      this.Busy = false;
      await this.Search();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to revoke suppression.';
    } finally {
      this.Busy = false;
      this.cdr.markForCheck();
    }
  }

  public async RequestEraseEndpointPII(endpoint: MJCommunicationEndpointEntity): Promise<void> {
    if (endpoint.Status === 'Erased' || this.Busy) return;
    this.SelectedEndpoint = endpoint;
    this.Busy = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      const preview = await ExecuteCommsRemoteOp<CommsEraseEndpointPIIOpInput, CommsEraseEndpointPIIOpOutput>(
        this.ProviderToUse,
        'Communications.EraseEndpointPII',
        { EndpointID: endpoint.ID, DryRun: true },
      );
      if (!preview.Success) {
        throw new Error(preview.ErrorMessage || 'Failed to preview GDPR PII erasure.');
      }
      this.ErasePreview = preview;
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
    this.cdr.markForCheck();
  }

  public async ConfirmEraseEndpointPII(): Promise<void> {
    const endpoint = this.SelectedEndpoint;
    if (!endpoint || this.Busy) return;

    this.Busy = true;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    try {
      const result = await ExecuteCommsRemoteOp<CommsEraseEndpointPIIOpInput, CommsEraseEndpointPIIOpOutput>(
        this.ProviderToUse,
        'Communications.EraseEndpointPII',
        { EndpointID: endpoint.ID, DryRun: false },
      );
      if (!result.Success) {
        throw new Error(result.ErrorMessage || 'GDPR PII erasure failed.');
      }
      this.ShowEraseModal = false;
      this.ErasePreview = null;
      this.StatusMessage = `Erased endpoint PII: scrubbed ${result.ScrubbedLogs ?? 0} log(s) and ${result.ScrubbedActivities ?? 0} activity row(s); consent audit logs preserved (${result.ScrubbedAuditLogs ?? 0} scrubbed).`;
      await this.Search();
    } catch (err) {
      this.ShowEraseModal = false;
      this.ErasePreview = null;
      this.ErrorMessage = err instanceof Error ? err.message : 'GDPR PII erasure failed.';
    } finally {
      this.Busy = false;
      this.cdr.markForCheck();
    }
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

/** SHA-256 hex digest, matching an endpoint's `ValueHash`. */
export async function Sha256Hex(value: string): Promise<string> {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}
