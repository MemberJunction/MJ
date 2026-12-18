import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RunView } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type {
  MJCommunicationConsentAuditLogEntity,
  MJCommunicationPrincipalPreferenceEntity,
} from '@memberjunction/core-entities';
import type { CommsAdminLoadedMetadata } from './communications-admin.types';

type PrincipalPreferenceState = MJCommunicationPrincipalPreferenceEntity['State'];
type PrincipalPreferenceStateFilter = '' | PrincipalPreferenceState;
type ConsentAuditAction = MJCommunicationConsentAuditLogEntity['Action'];

interface PreferenceSnapshot {
  State: PrincipalPreferenceState;
  ConfirmedAt: Date | null;
  ConsentSource: MJCommunicationPrincipalPreferenceEntity['ConsentSource'];
  ChangedByUserID: string | null;
}

@Component({
  selector: 'mj-comms-principal-preferences-tab',
  standalone: true,
  imports: [FormsModule, MJButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./communications-admin.css'],
  template: `
    <div class="comms-card">
      <div class="comms-card-header">
        <div>
          <h3 class="comms-card-title">Principal Consent Preferences</h3>
          <p class="comms-card-subtitle">
            Review opt-in state, confirm pending double opt-ins, revoke or restore consent, and inspect the append-only audit trail.
          </p>
        </div>
        <button mjButton variant="outline" size="sm" [disabled]="IsLoading" (click)="LoadPreferences()">
          <i class="fa-solid fa-rotate"></i>
          {{ IsLoading ? 'Loading…' : 'Refresh' }}
        </button>
      </div>

      <div class="comms-summary-row">
        <span class="comms-pill comms-pill--active">
          <i class="fa-solid fa-circle-check"></i>
          Opted In: {{ OptedInCount }}
        </span>
        <span class="comms-pill comms-pill--pending">
          <i class="fa-solid fa-hourglass-half"></i>
          Pending Confirmation: {{ PendingCount }}
        </span>
        <span class="comms-pill comms-pill--blocked">
          <i class="fa-solid fa-ban"></i>
          Opted Out: {{ OptedOutCount }}
        </span>
        @if (TotalMatchingCount > Preferences.length) {
          <span class="comms-pill comms-pill--pending" title="Only the most recently updated rows are shown">
            <i class="fa-solid fa-circle-info"></i>
            Showing {{ Preferences.length }} of {{ TotalMatchingCount }}
          </span>
        }
      </div>

      <div class="comms-toolbar">
        <input
          class="comms-input"
          type="text"
          [(ngModel)]="SearchText"
          placeholder="Search entity, record ID, preference, sender, source…"
        />
        <select class="comms-select" [(ngModel)]="StateFilter" aria-label="Filter by consent state">
          <option value="">All States</option>
          <option value="Opted In">Opted In</option>
          <option value="Pending">Pending</option>
          <option value="Opted Out">Opted Out</option>
        </select>
        <select class="comms-select" [(ngModel)]="PreferenceFilterId" aria-label="Filter by preference">
          <option value="">All Preferences</option>
          @for (pref of Metadata?.Preferences ?? []; track pref.ID) {
            <option [value]="pref.ID">{{ pref.Name }}</option>
          }
        </select>
      </div>

      @if (ErrorMessage) {
        <p class="comms-error-msg" role="alert">{{ ErrorMessage }}</p>
      }
      @if (StatusMessage) {
        <p class="comms-status-msg">{{ StatusMessage }}</p>
      }

      @if (IsLoading && Preferences.length === 0) {
        <p class="comms-card-subtitle">Loading principal preferences…</p>
      } @else if (FilteredPreferences.length === 0) {
        <p class="comms-card-subtitle">No principal preferences match the current filters.</p>
      } @else {
        <div class="comms-table-wrap">
          <table class="comms-table">
            <thead>
              <tr>
                <th>Principal</th>
                <th>Preference &amp; Sender</th>
                <th>State</th>
                <th>Opt-In &amp; Source</th>
                <th>Consent Expiry</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              @for (row of FilteredPreferences; track row.ID) {
                <tr>
                  <td>
                    <div class="comms-cell-primary">{{ row.Entity || row.EntityID }}</div>
                    <div class="comms-cell-mono">{{ row.RecordID }}</div>
                  </td>
                  <td>
                    <div class="comms-cell-primary">{{ row.CommunicationPreference || row.CommunicationPreferenceID }}</div>
                    <div class="comms-cell-secondary">{{ row.CommunicationSender || 'All Senders' }}</div>
                  </td>
                  <td>
                    <span
                      class="comms-pill"
                      [class.comms-pill--active]="row.State === 'Opted In'"
                      [class.comms-pill--pending]="row.State === 'Pending'"
                      [class.comms-pill--blocked]="row.State === 'Opted Out'"
                    >
                      {{ row.State }}
                    </span>
                  </td>
                  <td>
                    <div class="comms-cell-primary">{{ row.OptInMethod || '—' }}</div>
                    <div class="comms-cell-secondary">{{ row.ConsentSource }}</div>
                  </td>
                  <td>{{ FormatExpiry(row.ExpiresAt) }}</td>
                  <td>
                    <div class="comms-actions-row">
                      @if (row.State === 'Pending') {
                        <button
                          mjButton
                          variant="primary"
                          size="sm"
                          [disabled]="IsRowBusy(row.ID)"
                          (click)="ConfirmPreference(row)"
                        >
                          <i class="fa-solid fa-check"></i>
                          Confirm
                        </button>
                        <button
                          mjButton
                          variant="danger"
                          size="sm"
                          [disabled]="IsRowBusy(row.ID)"
                          (click)="RevokePreference(row)"
                        >
                          Revoke
                        </button>
                      } @else if (row.State === 'Opted In') {
                        <button
                          mjButton
                          variant="danger"
                          size="sm"
                          [disabled]="IsRowBusy(row.ID)"
                          (click)="RevokePreference(row)"
                        >
                          Revoke
                        </button>
                      } @else {
                        <button
                          mjButton
                          variant="primary"
                          size="sm"
                          [disabled]="IsRowBusy(row.ID)"
                          (click)="OptInPreference(row)"
                        >
                          Opt In
                        </button>
                      }
                      <button
                        mjButton
                        variant="outline"
                        size="sm"
                        (click)="ToggleAuditLog(row)"
                      >
                        <i class="fa-solid fa-clock-rotate-left"></i>
                        {{ IsAuditExpanded(row.ID) ? 'Hide Audit' : 'Audit Log' }}
                      </button>
                    </div>
                  </td>
                </tr>
                @if (IsAuditExpanded(row.ID)) {
                  <tr class="comms-audit-row">
                    <td colspan="6">
                      <div class="comms-audit-panel">
                        <div class="comms-card-header" style="margin-bottom: 0.5rem; padding-bottom: 0.5rem;">
                          <div>
                            <h4 class="comms-card-title">Consent Audit Trail</h4>
                            <p class="comms-card-subtitle">
                              Append-only log for {{ row.Entity || row.EntityID }} ({{ row.RecordID }})
                            </p>
                          </div>
                        </div>
                        @if (IsLoadingAudit) {
                          <p class="comms-card-subtitle">Loading audit entries…</p>
                        } @else if (AuditErrorMessage) {
                          <p class="comms-error-msg">{{ AuditErrorMessage }}</p>
                        } @else if (ExpandedAuditLogs.length === 0) {
                          <p class="comms-card-subtitle">No consent audit entries recorded yet.</p>
                        } @else {
                          <table class="comms-table">
                            <thead>
                              <tr>
                                <th>When</th>
                                <th>Action</th>
                                <th>Source</th>
                                <th>Changed By</th>
                                <th>New Value</th>
                              </tr>
                            </thead>
                            <tbody>
                              @for (audit of ExpandedAuditLogs; track audit.ID) {
                                <tr>
                                  <td>{{ FormatTimestamp(audit.ChangedAt || audit.__mj_CreatedAt) }}</td>
                                  <td><span class="comms-pill">{{ audit.Action }}</span></td>
                                  <td>{{ audit.Source }}</td>
                                  <td>{{ audit.ChangedByUser || 'Self-service / System' }}</td>
                                  <td class="comms-cell-mono">{{ audit.NewValue || '—' }}</td>
                                </tr>
                              }
                            </tbody>
                          </table>
                        }
                      </div>
                    </td>
                  </tr>
                }
              }
            </tbody>
          </table>
        </div>
      }
    </div>
  `,
})
export class CommsPrincipalPreferencesTabComponent extends BaseAngularComponent implements OnInit {
  /** UI row limit for loading principal preferences into the governance table. */
  private static readonly MAX_PREFERENCE_ROWS = 200;
  /** Maximum recent consent audit log rows shown per expanded preference row. */
  private static readonly MAX_AUDIT_LOG_ROWS = 50;

  private readonly cdr = inject(ChangeDetectorRef);

  @Input() public Metadata: CommsAdminLoadedMetadata | null = null;

  public Preferences: MJCommunicationPrincipalPreferenceEntity[] = [];
  public TotalMatchingCount = 0;
  public SearchText = '';
  public StateFilter: PrincipalPreferenceStateFilter = '';
  public PreferenceFilterId = '';
  public IsLoading = false;
  public BusyPreferenceId: string | null = null;
  public StatusMessage = '';
  public ErrorMessage = '';

  public ExpandedAuditPreferenceId: string | null = null;
  public ExpandedAuditLogs: MJCommunicationConsentAuditLogEntity[] = [];
  public IsLoadingAudit = false;
  public AuditErrorMessage = '';

  public get OptedInCount(): number {
    return this.Preferences.filter((p) => p.State === 'Opted In').length;
  }

  public get PendingCount(): number {
    return this.Preferences.filter((p) => p.State === 'Pending').length;
  }

  public get OptedOutCount(): number {
    return this.Preferences.filter((p) => p.State === 'Opted Out').length;
  }

  public get FilteredPreferences(): MJCommunicationPrincipalPreferenceEntity[] {
    const query = this.SearchText.trim().toLowerCase();
    return this.Preferences.filter((row) => this.matchesFilters(row, query));
  }

  public async ngOnInit(): Promise<void> {
    await this.LoadPreferences();
  }

  public async LoadPreferences(): Promise<void> {
    this.IsLoading = true;
    this.ErrorMessage = '';
    this.cdr.markForCheck();

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const res = await rv.RunView<MJCommunicationPrincipalPreferenceEntity>({
        EntityName: 'MJ: Communication Principal Preferences',
        OrderBy: '__mj_UpdatedAt DESC',
        MaxRows: CommsPrincipalPreferencesTabComponent.MAX_PREFERENCE_ROWS,
        ResultType: 'entity_object',
      });
      if (!res.Success) {
        throw new Error(res.ErrorMessage || 'Failed to load principal preferences.');
      }
      this.Preferences = res.Results;
      this.TotalMatchingCount = Math.max(res.TotalRowCount ?? 0, res.Results.length);
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to load principal preferences.';
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  public IsRowBusy(id: string): boolean {
    return UUIDsEqual(this.BusyPreferenceId, id);
  }

  public IsAuditExpanded(id: string): boolean {
    return UUIDsEqual(this.ExpandedAuditPreferenceId, id);
  }

  public FormatExpiry(value: Date | null): string {
    if (!value) return 'No expiry';
    const dt = value instanceof Date ? value : new Date(value);
    return Number.isNaN(dt.getTime()) ? 'No expiry' : dt.toISOString().slice(0, 10);
  }

  public FormatTimestamp(value: Date | null): string {
    if (!value) return '—';
    const dt = value instanceof Date ? value : new Date(value);
    return Number.isNaN(dt.getTime()) ? '—' : dt.toISOString().replace('T', ' ').slice(0, 19);
  }

  public async ConfirmPreference(row: MJCommunicationPrincipalPreferenceEntity): Promise<void> {
    await this.transitionPreferenceState(row, 'Opted In', 'Confirmed', true, 'Confirmed double opt-in consent.');
  }

  public async RevokePreference(row: MJCommunicationPrincipalPreferenceEntity): Promise<void> {
    await this.transitionPreferenceState(row, 'Opted Out', 'Revoked', false, 'Revoked principal consent.');
  }

  public async OptInPreference(row: MJCommunicationPrincipalPreferenceEntity): Promise<void> {
    await this.transitionPreferenceState(row, 'Opted In', 'Updated', false, 'Opted principal back in.');
  }

  public async ToggleAuditLog(row: MJCommunicationPrincipalPreferenceEntity): Promise<void> {
    if (this.IsAuditExpanded(row.ID)) {
      this.ExpandedAuditPreferenceId = null;
      this.ExpandedAuditLogs = [];
      this.AuditErrorMessage = '';
      this.cdr.markForCheck();
      return;
    }
    this.ExpandedAuditPreferenceId = row.ID;
    await this.loadAuditLogsForPreference(row.ID);
  }

  private matchesFilters(row: MJCommunicationPrincipalPreferenceEntity, query: string): boolean {
    if (this.StateFilter && row.State !== this.StateFilter) {
      return false;
    }
    if (this.PreferenceFilterId && !UUIDsEqual(row.CommunicationPreferenceID, this.PreferenceFilterId)) {
      return false;
    }
    if (!query) {
      return true;
    }
    const haystack = [
      row.Entity,
      row.RecordID,
      row.CommunicationPreference,
      row.CommunicationSender,
      row.ConsentSource,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  }

  private async transitionPreferenceState(
    row: MJCommunicationPrincipalPreferenceEntity,
    nextState: PrincipalPreferenceState,
    auditAction: ConsentAuditAction,
    setConfirmedAt: boolean,
    successText: string,
  ): Promise<void> {
    this.BusyPreferenceId = row.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    const prior = this.captureSnapshot(row);
    const previousJson = this.serializeSnapshot(row);
    let preferenceSaved = false;
    try {
      const now = new Date();
      row.State = nextState;
      row.ConsentSource = 'Admin';
      row.ChangedByUserID = this.ProviderToUse.CurrentUser?.ID ?? null;
      if (setConfirmedAt) {
        row.ConfirmedAt = now;
      }

      if (!(await row.Save())) {
        throw new Error(row.LatestResult?.CompleteMessage || 'Failed to save principal preference.');
      }
      preferenceSaved = true;

      await this.appendAuditLog(row, auditAction, previousJson, this.serializeSnapshot(row), now);
      this.StatusMessage = successText;
      if (this.IsAuditExpanded(row.ID)) {
        await this.loadAuditLogsForPreference(row.ID);
      }
    } catch (err) {
      if (!preferenceSaved) {
        this.restoreSnapshot(row, prior);
        this.ErrorMessage = err instanceof Error ? err.message : 'Failed to update principal preference.';
      } else {
        const auditErr = err instanceof Error ? err.message : 'Failed to write consent audit log.';
        this.ErrorMessage = `Preference state was saved, but the consent audit log failed to record (${auditErr}). Refreshing from server.`;
        await this.LoadPreferences();
      }
    } finally {
      this.BusyPreferenceId = null;
      this.cdr.markForCheck();
    }
  }

  private async appendAuditLog(
    row: MJCommunicationPrincipalPreferenceEntity,
    action: ConsentAuditAction,
    previousValue: string,
    newValue: string,
    changedAt: Date,
  ): Promise<void> {
    const provider = this.ProviderToUse;
    const audit = await provider.GetEntityObject<MJCommunicationConsentAuditLogEntity>(
      'MJ: Communication Consent Audit Logs',
      provider.CurrentUser,
    );
    audit.CommunicationSuppressionID = null;
    audit.CommunicationPrincipalPreferenceID = row.ID;
    audit.Action = action;
    audit.Source = 'Admin';
    audit.PreviousValue = previousValue;
    audit.NewValue = newValue;
    audit.ChangedByUserID = provider.CurrentUser?.ID ?? null;
    audit.ChangedAt = changedAt;

    if (!(await audit.Save())) {
      throw new Error(
        `Preference updated, but failed to write consent audit log: ${audit.LatestResult?.CompleteMessage || 'unknown error'}`,
      );
    }
  }

  private async loadAuditLogsForPreference(preferenceId: string): Promise<void> {
    this.IsLoadingAudit = true;
    this.AuditErrorMessage = '';
    this.ExpandedAuditLogs = [];
    this.cdr.markForCheck();

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const res = await rv.RunView<MJCommunicationConsentAuditLogEntity>({
        EntityName: 'MJ: Communication Consent Audit Logs',
        ExtraFilter: `CommunicationPrincipalPreferenceID = '${EscapeSQLString(preferenceId)}'`,
        OrderBy: 'ChangedAt DESC, __mj_CreatedAt DESC',
        Fields: ['ID', 'ChangedAt', '__mj_CreatedAt', 'Action', 'Source', 'ChangedByUser', 'NewValue'],
        MaxRows: CommsPrincipalPreferencesTabComponent.MAX_AUDIT_LOG_ROWS,
        ResultType: 'simple',
      });
      if (!res.Success) {
        throw new Error(res.ErrorMessage || 'Failed to load consent audit log.');
      }
      this.ExpandedAuditLogs = res.Results;
    } catch (err) {
      this.AuditErrorMessage = err instanceof Error ? err.message : 'Failed to load consent audit log.';
    } finally {
      this.IsLoadingAudit = false;
      this.cdr.markForCheck();
    }
  }

  private captureSnapshot(row: MJCommunicationPrincipalPreferenceEntity): PreferenceSnapshot {
    return {
      State: row.State,
      ConfirmedAt: row.ConfirmedAt,
      ConsentSource: row.ConsentSource,
      ChangedByUserID: row.ChangedByUserID,
    };
  }

  private restoreSnapshot(row: MJCommunicationPrincipalPreferenceEntity, snap: PreferenceSnapshot): void {
    row.State = snap.State;
    row.ConfirmedAt = snap.ConfirmedAt;
    row.ConsentSource = snap.ConsentSource;
    row.ChangedByUserID = snap.ChangedByUserID;
  }

  private serializeSnapshot(row: MJCommunicationPrincipalPreferenceEntity): string {
    return JSON.stringify({
      State: row.State,
      OptInMethod: row.OptInMethod,
      ConfirmedAt: row.ConfirmedAt instanceof Date ? row.ConfirmedAt.toISOString() : row.ConfirmedAt,
      ConsentSource: row.ConsentSource,
    });
  }
}
