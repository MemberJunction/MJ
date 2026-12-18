import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnDestroy, OnInit, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RunView, type RunViewParameters, type RunViewParams } from '@memberjunction/core';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import {
  MJAlertComponent,
  MJButtonDirective,
  MJEmptyStateComponent,
  MJRefreshButtonComponent,
} from '@memberjunction/ng-ui-components';
import {
  CommunicationsTransitionPrincipalPreferenceOperation,
  type CommsTransitionPrincipalPreferenceInput,
  type MJCommunicationConsentAuditLogEntity,
  type MJCommunicationPrincipalPreferenceEntity,
} from '@memberjunction/core-entities';
import { BuildLikeContainsPattern, LikeContainsPredicate, SEARCH_PATTERN_PARAM, SearchNeedle } from '../../WebStudio/visitors-filter-sql';
import { RequireCommsOpOutput, type CommsAdminLoadedMetadata } from './communications-admin.types';

type PrincipalPreferenceState = MJCommunicationPrincipalPreferenceEntity['State'];
type PrincipalPreferenceStateFilter = '' | PrincipalPreferenceState;
type PrincipalPreferenceAction = CommsTransitionPrincipalPreferenceInput['Action'];

/** The read-only columns the governance table shows; loaded as `simple` rows. */
export type PrincipalPreferenceRow = Pick<
  MJCommunicationPrincipalPreferenceEntity,
  | 'ID'
  | 'Entity'
  | 'EntityID'
  | 'RecordID'
  | 'CommunicationPreference'
  | 'CommunicationPreferenceID'
  | 'CommunicationSender'
  | 'State'
  | 'OptInMethod'
  | 'ConsentSource'
  | 'ExpiresAt'
>;

const PREFERENCE_ROW_FIELDS: Array<keyof PrincipalPreferenceRow> = [
  'ID',
  'Entity',
  'EntityID',
  'RecordID',
  'CommunicationPreference',
  'CommunicationPreferenceID',
  'CommunicationSender',
  'State',
  'OptInMethod',
  'ConsentSource',
  'ExpiresAt',
];

/** The consent audit columns shown in the expanded audit panel; loaded as `simple` rows. */
export type ConsentAuditRow = Pick<
  MJCommunicationConsentAuditLogEntity,
  'ID' | 'ChangedAt' | '__mj_CreatedAt' | 'Action' | 'Source' | 'ChangedByUser' | 'NewValue'
>;

const AUDIT_ROW_FIELDS: Array<keyof ConsentAuditRow> = [
  'ID',
  'ChangedAt',
  '__mj_CreatedAt',
  'Action',
  'Source',
  'ChangedByUser',
  'NewValue',
];

/** View columns the free-text search matches against. */
const PREFERENCE_SEARCH_COLUMNS = ['Entity', 'RecordID', 'CommunicationPreference', 'CommunicationSender', 'ConsentSource'] as const;

const PREFERENCE_STATES: ReadonlyArray<PrincipalPreferenceState> = ['Opted In', 'Pending', 'Opted Out'];

export interface PrincipalPreferenceFilters {
  SearchText: string;
  State: PrincipalPreferenceStateFilter;
  PreferenceID: string;
}

/** The server query for a set of filters: the filter text and, when searching, its bound pattern. */
export interface PrincipalPreferenceQuery {
  ExtraFilter: string;
  Parameters?: RunViewParameters;
}

/**
 * Builds the `ExtraFilter` (and bound `Parameters`) for `MJ: Communication Principal Preferences`
 * so the state, preference and free-text filters run on the server over every row, not just the
 * page already loaded. The search is case-insensitive on every platform
 * (`LOWER(column) LIKE @pattern ESCAPE '!'`) and the user's text is a bound parameter, never part
 * of the SQL: the GraphQL boundary refuses a backslash inside a client-supplied literal.
 */
export function BuildPrincipalPreferenceFilter(filters: PrincipalPreferenceFilters): PrincipalPreferenceQuery {
  const clauses: string[] = [];
  if (filters.State) {
    clauses.push(`State = '${EscapeSQLString(filters.State)}'`);
  }
  if (filters.PreferenceID) {
    clauses.push(`CommunicationPreferenceID = '${EscapeSQLString(filters.PreferenceID)}'`);
  }
  if (!SearchNeedle(filters.SearchText)) {
    return { ExtraFilter: clauses.join(' AND ') };
  }
  clauses.push(`(${PREFERENCE_SEARCH_COLUMNS.map((column) => LikeContainsPredicate(column)).join(' OR ')})`);
  return {
    ExtraFilter: clauses.join(' AND '),
    Parameters: { [SEARCH_PATTERN_PARAM]: BuildLikeContainsPattern(filters.SearchText) },
  };
}

@Component({
  selector: 'mj-comms-principal-preferences-tab',
  standalone: true,
  imports: [FormsModule, SharedGenericModule, MJAlertComponent, MJButtonDirective, MJEmptyStateComponent, MJRefreshButtonComponent],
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
        <mj-refresh-button [Loading]="IsLoading" (Clicked)="LoadPreferences()" />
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
        @if (HasMore) {
          <span class="comms-pill comms-pill--info" title="The most recently updated rows are shown first">
            <i class="fa-solid fa-circle-info"></i>
            Showing {{ Preferences.length }} of {{ TotalMatchingCount }}
          </span>
        }
      </div>

      <div class="comms-toolbar">
        <input
          class="mj-input"
          type="text"
          [(ngModel)]="SearchText"
          (ngModelChange)="OnSearchTextChanged()"
          (keyup.enter)="ApplyFilters()"
          placeholder="Search entity, record ID, preference, sender, source…"
          aria-label="Search principal preferences"
        />
        <select class="mj-input" [(ngModel)]="StateFilter" (ngModelChange)="ApplyFilters()" aria-label="Filter by consent state">
          <option value="">All States</option>
          <option value="Opted In">Opted In</option>
          <option value="Pending">Pending</option>
          <option value="Opted Out">Opted Out</option>
        </select>
        <select class="mj-input" [(ngModel)]="PreferenceFilterId" (ngModelChange)="ApplyFilters()" aria-label="Filter by preference">
          <option value="">All Preferences</option>
          @for (pref of Metadata?.Preferences ?? []; track pref.ID) {
            <option [value]="pref.ID">{{ pref.Name }}</option>
          }
        </select>
      </div>

      @if (ErrorMessage) {
        <mj-alert Variant="error" Size="sm" [Message]="ErrorMessage" />
      }
      @if (StatusMessage) {
        <mj-alert Variant="success" Size="sm" [Message]="StatusMessage" />
      }

      @if (IsLoading && Preferences.length === 0) {
        <mj-loading text="Loading principal preferences…" size="medium"></mj-loading>
      } @else if (Preferences.length === 0) {
        <mj-empty-state
          Variant="no-results"
          Size="compact"
          Title="No principal preferences match the current filters."
        />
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
              @for (row of Preferences; track row.ID) {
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
                        <button type="button"
                          mjButton
                          variant="primary"
                          size="sm"
                          [disabled]="IsRowBusy(row.ID)"
                          (click)="ConfirmPreference(row)"
                        >
                          <i class="fa-solid fa-check"></i>
                          Confirm
                        </button>
                        <button type="button"
                          mjButton
                          variant="danger"
                          size="sm"
                          [disabled]="IsRowBusy(row.ID)"
                          (click)="RevokePreference(row)"
                        >
                          Revoke
                        </button>
                      } @else if (row.State === 'Opted In') {
                        <button type="button"
                          mjButton
                          variant="danger"
                          size="sm"
                          [disabled]="IsRowBusy(row.ID)"
                          (click)="RevokePreference(row)"
                        >
                          Revoke
                        </button>
                      } @else {
                        <button type="button"
                          mjButton
                          variant="primary"
                          size="sm"
                          [disabled]="IsRowBusy(row.ID)"
                          (click)="OptInPreference(row)"
                        >
                          Opt In
                        </button>
                      }
                      <button type="button"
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
                          <mj-loading text="Loading audit entries…" size="small"></mj-loading>
                        } @else if (AuditErrorMessage) {
                          <mj-alert Variant="error" Size="sm" [Message]="AuditErrorMessage" />
                        } @else if (ExpandedAuditLogs.length === 0) {
                          <mj-empty-state Size="compact" Title="No consent audit entries recorded yet." />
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
        @if (HasMore) {
          <div class="comms-load-more">
            <button type="button" mjButton variant="outline" size="sm" [disabled]="IsLoading" (click)="LoadMore()">
              {{ IsLoading ? 'Loading…' : 'Load more' }}
            </button>
          </div>
        }
      }
    </div>
  `,
})
export class CommsPrincipalPreferencesTabComponent extends BaseAngularComponent implements OnInit, OnDestroy {
  /** Rows fetched per page; "Load more" fetches the next page of the same filtered, ordered set. */
  private static readonly PAGE_SIZE = 200;
  /** Maximum recent consent audit log rows shown per expanded preference row. */
  private static readonly MAX_AUDIT_LOG_ROWS = 50;
  /** Pause after the last keystroke before the search text is sent to the server. */
  private static readonly SEARCH_DEBOUNCE_MS = 300;

  private readonly cdr = inject(ChangeDetectorRef);
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  /** Incremented per load so a slower, older response cannot overwrite a newer one. */
  private loadSequence = 0;

  @Input() public Metadata: CommsAdminLoadedMetadata | null = null;

  public Preferences: PrincipalPreferenceRow[] = [];
  /** Rows matching every active filter on the server (not just the loaded page). */
  public TotalMatchingCount = 0;
  /** Per-state totals on the server for the current search and preference filter. */
  public OptedInCount = 0;
  public PendingCount = 0;
  public OptedOutCount = 0;
  public SearchText = '';
  public StateFilter: PrincipalPreferenceStateFilter = '';
  public PreferenceFilterId = '';
  public IsLoading = false;
  public BusyPreferenceId: string | null = null;
  public StatusMessage = '';
  public ErrorMessage = '';

  public ExpandedAuditPreferenceId: string | null = null;
  public ExpandedAuditLogs: ConsentAuditRow[] = [];
  public IsLoadingAudit = false;
  public AuditErrorMessage = '';

  public get HasMore(): boolean {
    return this.TotalMatchingCount > this.Preferences.length;
  }

  public async ngOnInit(): Promise<void> {
    await this.LoadPreferences();
  }

  public ngOnDestroy(): void {
    this.clearSearchTimer();
  }

  /** Reloads the first page for the current filters and clears earlier messages. */
  public async LoadPreferences(): Promise<void> {
    this.ErrorMessage = '';
    await this.loadPage(false);
  }

  /** Appends the next page of the current filtered set. */
  public async LoadMore(): Promise<void> {
    if (this.IsLoading || !this.HasMore) return;
    await this.loadPage(true);
  }

  /** Re-runs the query immediately with the current search text and filters. */
  public async ApplyFilters(): Promise<void> {
    this.clearSearchTimer();
    await this.LoadPreferences();
  }

  /** Debounces typing so each keystroke does not issue a query. */
  public OnSearchTextChanged(): void {
    this.clearSearchTimer();
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      void this.LoadPreferences();
    }, CommsPrincipalPreferencesTabComponent.SEARCH_DEBOUNCE_MS);
  }

  public IsRowBusy(id: string): boolean {
    return UUIDsEqual(this.BusyPreferenceId, id);
  }

  public IsAuditExpanded(id: string): boolean {
    return UUIDsEqual(this.ExpandedAuditPreferenceId, id);
  }

  public FormatExpiry(value: Date | string | null): string {
    if (!value) return 'No expiry';
    const dt = value instanceof Date ? value : new Date(value);
    return Number.isNaN(dt.getTime()) ? 'No expiry' : dt.toISOString().slice(0, 10);
  }

  public FormatTimestamp(value: Date | string | null): string {
    if (!value) return '—';
    const dt = value instanceof Date ? value : new Date(value);
    return Number.isNaN(dt.getTime()) ? '—' : dt.toISOString().replace('T', ' ').slice(0, 19);
  }

  public async ConfirmPreference(row: PrincipalPreferenceRow): Promise<void> {
    await this.transitionPreferenceState(row, 'Confirm', 'Confirmed double opt-in consent.');
  }

  public async RevokePreference(row: PrincipalPreferenceRow): Promise<void> {
    await this.transitionPreferenceState(row, 'Revoke', 'Revoked principal consent.');
  }

  public async OptInPreference(row: PrincipalPreferenceRow): Promise<void> {
    await this.transitionPreferenceState(row, 'OptIn', 'Opted principal back in.');
  }

  public async ToggleAuditLog(row: PrincipalPreferenceRow): Promise<void> {
    if (this.IsAuditExpanded(row.ID)) {
      // Supersede a load still in flight, so its answer cannot fill the collapsed panel.
      this.auditLoadSequence++;
      this.IsLoadingAudit = false;
      this.ExpandedAuditPreferenceId = null;
      this.ExpandedAuditLogs = [];
      this.AuditErrorMessage = '';
      this.cdr.markForCheck();
      return;
    }
    this.ExpandedAuditPreferenceId = row.ID;
    await this.loadAuditLogsForPreference(row.ID);
  }

  private clearSearchTimer(): void {
    if (this.searchTimer !== null) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
  }

  private currentFilters(): PrincipalPreferenceFilters {
    return { SearchText: this.SearchText, State: this.StateFilter, PreferenceID: this.PreferenceFilterId };
  }

  /**
   * Loads one page plus the per-state totals in a single batch. The filters go to the server, so
   * the page, the "showing X of Y" total and the state pills all describe the whole table.
   */
  private async loadPage(append: boolean): Promise<void> {
    const sequence = ++this.loadSequence;
    this.IsLoading = true;
    this.cdr.markForCheck();

    try {
      const filters = this.currentFilters();
      const startRow = append ? this.Preferences.length : 0;
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const [page, ...counts] = await rv.RunViews<PrincipalPreferenceRow>([
        this.buildPageParams(filters, startRow),
        ...PREFERENCE_STATES.map((state) => this.buildStateCountParams(filters, state)),
      ]);
      if (sequence !== this.loadSequence) return;
      const failed = [page, ...counts].find((r) => !r?.Success);
      if (!page || failed) {
        throw new Error(failed?.ErrorMessage || 'Failed to load principal preferences.');
      }
      this.Preferences = append ? this.appendUnique(this.Preferences, page.Results) : page.Results;
      this.TotalMatchingCount = Math.max(page.TotalRowCount ?? 0, this.Preferences.length);
      [this.OptedInCount, this.PendingCount, this.OptedOutCount] = counts.map((c) => c.TotalRowCount ?? 0);
    } catch (err) {
      if (sequence !== this.loadSequence) return;
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to load principal preferences.';
    } finally {
      if (sequence === this.loadSequence) {
        this.IsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  private buildPageParams(filters: PrincipalPreferenceFilters, startRow: number): RunViewParams {
    return {
      EntityName: 'MJ: Communication Principal Preferences',
      ...BuildPrincipalPreferenceFilter(filters),
      // ID breaks ties so consecutive pages never repeat or skip rows updated in the same instant.
      OrderBy: '__mj_UpdatedAt DESC, ID',
      Fields: PREFERENCE_ROW_FIELDS,
      StartRow: startRow,
      MaxRows: CommsPrincipalPreferencesTabComponent.PAGE_SIZE,
      ResultType: 'simple',
    };
  }

  /** Counts one state under the current search and preference filter (the state filter is ignored). */
  private buildStateCountParams(filters: PrincipalPreferenceFilters, state: PrincipalPreferenceState): RunViewParams {
    return {
      EntityName: 'MJ: Communication Principal Preferences',
      ...BuildPrincipalPreferenceFilter({ ...filters, State: state }),
      ResultType: 'count_only',
    };
  }

  /** A row can shift between pages when it is updated mid-browse; never show it twice. */
  private appendUnique(existing: PrincipalPreferenceRow[], next: PrincipalPreferenceRow[]): PrincipalPreferenceRow[] {
    const seen = new UUIDSet(existing.map((row) => row.ID));
    return [...existing, ...next.filter((row) => !seen.Has(row.ID))];
  }

  /**
   * Runs a consent transition on the server, then reloads the list so the row, the totals and the
   * filters reflect the stored state. A rejected transition (for example a stale row whose state
   * already changed) shows the server's reason and reloads too, so the current state is visible.
   */
  private async transitionPreferenceState(
    row: PrincipalPreferenceRow,
    action: PrincipalPreferenceAction,
    successText: string,
  ): Promise<void> {
    this.BusyPreferenceId = row.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    let failure = '';
    try {
      const output = RequireCommsOpOutput(
        await new CommunicationsTransitionPrincipalPreferenceOperation().Execute(
          { PrincipalPreferenceID: row.ID, Action: action },
          { provider: this.ProviderToUse },
        ),
        'Failed to update principal preference.',
      );
      if (!output.Success) {
        throw new Error(output.ErrorMessage || 'Failed to update principal preference.');
      }
      this.StatusMessage = successText;
    } catch (err) {
      failure = err instanceof Error ? err.message : 'Failed to update principal preference.';
    }

    await this.reloadAfterTransition(row.ID, failure);
    this.BusyPreferenceId = null;
    this.cdr.markForCheck();
  }

  private async reloadAfterTransition(preferenceId: string, failure: string): Promise<void> {
    await this.loadPage(false);
    if (failure) {
      this.ErrorMessage = this.ErrorMessage
        ? `${failure} The list could not be reloaded: ${this.ErrorMessage}`
        : `${failure} The list was reloaded to show the current state.`;
    }
    if (this.IsAuditExpanded(preferenceId)) {
      await this.loadAuditLogsForPreference(preferenceId);
    }
  }

  /** Incremented per audit-log load so a slower answer for a row the user has left cannot replace the current one. */
  private auditLoadSequence = 0;

  private async loadAuditLogsForPreference(preferenceId: string): Promise<void> {
    const sequence = ++this.auditLoadSequence;
    this.IsLoadingAudit = true;
    this.AuditErrorMessage = '';
    this.ExpandedAuditLogs = [];
    this.cdr.markForCheck();

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const res = await rv.RunView<ConsentAuditRow>({
        EntityName: 'MJ: Communication Consent Audit Logs',
        ExtraFilter: `CommunicationPrincipalPreferenceID = '${EscapeSQLString(preferenceId)}'`,
        OrderBy: 'ChangedAt DESC, __mj_CreatedAt DESC',
        Fields: AUDIT_ROW_FIELDS,
        MaxRows: CommsPrincipalPreferencesTabComponent.MAX_AUDIT_LOG_ROWS,
        ResultType: 'simple',
      });
      if (sequence !== this.auditLoadSequence) return;
      if (!res.Success) {
        throw new Error(res.ErrorMessage || 'Failed to load consent audit log.');
      }
      this.ExpandedAuditLogs = res.Results;
    } catch (err) {
      if (sequence === this.auditLoadSequence) {
        this.AuditErrorMessage = err instanceof Error ? err.message : 'Failed to load consent audit log.';
      }
    } finally {
      // A superseded load leaves the spinner to the newer one.
      if (sequence === this.auditLoadSequence) {
        this.IsLoadingAudit = false;
        this.cdr.markForCheck();
      }
    }
  }
}
