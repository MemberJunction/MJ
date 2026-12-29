import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnChanges, SimpleChanges, inject } from '@angular/core';
import { CustomColumnCandidateResult } from '@memberjunction/graphql-dataprovider';
import { EntityMapRow, IntegrationDataService } from '../../services/integration-data.service';
import { DetectIntegrationErrorCode, ExtractErrorMessage, IntegrationFeedbackService } from '../../services/integration-feedback.service';

interface SelectableCandidate extends CustomColumnCandidateResult {
  Selected: boolean;
}

const ACTION_VERBS: ReadonlyArray<'Get' | 'Create' | 'Update' | 'Delete' | 'Search' | 'List'> = [
  'Get', 'Create', 'Update', 'Delete', 'Search', 'List'
];

/**
 * Detail sub-tab exposing Schema Evolution, DeferredColumns warnings,
 * __mj_integration_CustomOverflow column promotion, async schema discovery,
 * and on-demand Integration-as-Actions generation.
 */
@Component({
  standalone: true,
  selector: 'mj-integration-schema-drift-tab',
  imports: [CommonModule, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="sd-grid">
      <!-- Custom Overflow Column Promotion -->
      <section class="sd-card sd-col-7">
        <header class="sd-card__head">
          <div>
            <h3 class="sd-card__title">
              <i class="fa-solid fa-sparkles" aria-hidden="true"></i>
              Custom Overflow Column Candidates
            </h3>
            <div class="sd-card__sub">Unmapped source fields observed in <code>__mj_integration_CustomOverflow</code></div>
          </div>
          <div class="sd-head-actions">
            <button type="button" class="sd-btn" [disabled]="IsLoadingCandidates" (click)="LoadCandidates()">
              <i class="fa-solid fa-rotate-right" [class.fa-spin]="IsLoadingCandidates" aria-hidden="true"></i>
              Refresh
            </button>
            <button
              type="button"
              class="sd-btn sd-btn--primary"
              [disabled]="IsPromoting || SelectedCandidateCount === 0"
              (click)="PromoteSelected()">
              <i class="fa-solid fa-arrow-up-from-bracket" aria-hidden="true"></i>
              {{ IsPromoting ? 'Promoting...' : 'Promote Selected (' + SelectedCandidateCount + ')' }}
            </button>
          </div>
        </header>

        <div class="sd-card__body">
          @if (CandidatesError) {
            <div class="sd-alert sd-alert--error" role="alert">{{ CandidatesError }}</div>
          } @else if (IsLoadingCandidates) {
            <div class="sd-muted">Scanning overflow candidates...</div>
          } @else if (Candidates.length === 0) {
            <div class="sd-clean">
              <i class="fa-solid fa-circle-check" aria-hidden="true"></i>
              <span>No unpromoted overflow columns detected for this connection.</span>
            </div>
          } @else {
            <div class="sd-table-scroll">
              <table class="sd-table">
                <thead>
                  <tr>
                    <th style="width:36px;"></th>
                    <th>Entity</th>
                    <th>Source Key</th>
                    <th>Target Column</th>
                    <th>Inferred Type</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  @for (c of Candidates; track c.EntityName + '.' + c.ColumnName) {
                    <tr>
                      <td><input type="checkbox" [(ngModel)]="c.Selected" /></td>
                      <td>{{ c.EntityName }}</td>
                      <td><code>{{ c.SourceKey }}</code></td>
                      <td><strong><code>{{ c.ColumnName }}</code></strong></td>
                      <td><code>{{ c.InferredType }}</code></td>
                      <td>
                        <span class="sd-pill">{{ c.NeedsColumn ? 'ADD COLUMN' : 'Map Existing' }}</span>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </div>
      </section>

      <!-- Schema Discovery & Widen-Only Evolution -->
      <section class="sd-card sd-col-5">
        <header class="sd-card__head">
          <div>
            <h3 class="sd-card__title">
              <i class="fa-solid fa-code-branch" aria-hidden="true"></i>
              Schema Refresh &amp; Evolution
            </h3>
            <div class="sd-card__sub">Async catalog discovery &amp; widen-only DDL updates</div>
          </div>
        </header>
        <div class="sd-card__body sd-stack">
          <div class="sd-options">
            <label class="sd-check"><input type="checkbox" [(ngModel)]="AutoEnableNewColumns" /> Auto-enable newly discovered columns</label>
            <label class="sd-check"><input type="checkbox" [(ngModel)]="AutoEnableNewObjects" /> Auto-enable newly discovered objects</label>
            <label class="sd-check"><input type="checkbox" [(ngModel)]="DeactivateAbsent" /> Deactivate objects absent from source</label>
            <label class="sd-check"><input type="checkbox" [(ngModel)]="CascadeRemoveDependents" /> Cascade disable dependent maps on removal</label>
          </div>

          <div class="sd-btn-row">
            <button type="button" class="sd-btn" [disabled]="IsRefreshingSchema" (click)="StartSchemaRefresh()">
              <i class="fa-solid fa-magnifying-glass-plus" [class.fa-spin]="IsRefreshingSchema" aria-hidden="true"></i>
              {{ IsRefreshingSchema ? 'Refreshing...' : 'Refresh Catalog' }}
            </button>
            <button type="button" class="sd-btn sd-btn--primary" [disabled]="IsEvolving" (click)="RunEvolution()">
              <i class="fa-solid fa-play" aria-hidden="true"></i>
              {{ IsEvolving ? 'Running Evolution...' : 'Run Schema Evolution' }}
            </button>
          </div>

          @if (EvolutionWarnings.length > 0) {
            <div class="sd-alert sd-alert--warn">
              <strong>Warnings &amp; Deferred Columns ({{ EvolutionWarnings.length }})</strong>
              <ul>
                @for (w of EvolutionWarnings; track w) {
                  <li>{{ w }}</li>
                }
              </ul>
            </div>
          }
        </div>
      </section>

      <!-- On-Demand Integration-as-Actions Generator -->
      <section class="sd-card sd-col-12">
        <header class="sd-card__head">
          <div>
            <h3 class="sd-card__title">
              <i class="fa-solid fa-bolt" aria-hidden="true"></i>
              Integration-as-Actions Generator
            </h3>
            <div class="sd-card__sub">Generate strongly-typed <code>MJ: Actions</code> for AI agents and workflows per mapped object</div>
          </div>
        </header>
        <div class="sd-card__body">
          @if (EntityMaps.length === 0) {
            <div class="sd-muted">Create entity maps first to generate typed connector actions.</div>
          } @else {
            <div class="sd-table-scroll">
              <table class="sd-table">
                <thead>
                  <tr>
                    <th>External Object</th>
                    <th>MJ Entity</th>
                    <th>Generate Actions (Idempotent)</th>
                  </tr>
                </thead>
                <tbody>
                  @for (em of EntityMaps.slice(0, 25); track em.ID) {
                    <tr>
                      <td><strong>{{ em.ExternalObjectLabel || em.ExternalObjectName }}</strong></td>
                      <td>{{ em.Entity || em.EntityID }}</td>
                      <td>
                        <div class="sd-verb-row">
                          @for (verb of Verbs; track verb) {
                            <button
                              type="button"
                              class="sd-btn sd-btn--xs"
                              [disabled]="GeneratingKey === em.ExternalObjectName + ':' + verb"
                              (click)="GenerateAction(em.ExternalObjectName, verb)">
                              {{ verb }}
                            </button>
                          }
                          <button
                            type="button"
                            class="sd-btn sd-btn--xs sd-btn--soft"
                            [disabled]="GeneratingKey === em.ExternalObjectName + ':ALL'"
                            (click)="GenerateAction(em.ExternalObjectName)">
                            All Verbs
                          </button>
                        </div>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </div>
      </section>
    </div>
  `,
  styles: [`
    :host { display: block; width: 100%; }
    .sd-grid {
      display: grid;
      grid-template-columns: repeat(12, minmax(0, 1fr));
      gap: 16px;
    }
    .sd-col-12 { grid-column: span 12; }
    .sd-col-7 { grid-column: span 7; }
    .sd-col-5 { grid-column: span 5; }
    .sd-card {
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      border-radius: var(--mj-radius-lg, 12px);
      overflow: hidden;
      display: flex;
      flex-direction: column;
    }
    .sd-card__head {
      padding: 14px 16px;
      border-bottom: 1px solid var(--mj-border-subtle, var(--mj-border-default));
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .sd-card__title {
      margin: 0;
      font-size: 14px;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--mj-text-primary);
    }
    .sd-card__title i { color: var(--mj-brand-primary); }
    .sd-card__sub { font-size: 12px; color: var(--mj-text-muted); margin-top: 2px; }
    .sd-head-actions, .sd-btn-row, .sd-verb-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
    .sd-card__body { padding: 14px 16px; }
    .sd-stack { display: flex; flex-direction: column; gap: 12px; }
    .sd-options { display: flex; flex-direction: column; gap: 8px; }
    .sd-check { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--mj-text-primary); cursor: pointer; }
    .sd-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 12.5px;
      font-weight: 500;
      cursor: pointer;
    }
    .sd-btn:hover:not(:disabled) { background: var(--mj-bg-surface-hover); }
    .sd-btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .sd-btn--primary {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary, #fff);
      font-weight: 600;
    }
    .sd-btn--soft {
      background: var(--mj-brand-soft, var(--mj-status-info-bg));
      border-color: color-mix(in srgb, var(--mj-brand-primary) 30%, transparent);
      color: var(--mj-brand-primary);
    }
    .sd-btn--xs { padding: 4px 8px; font-size: 11.5px; }
    .sd-table-scroll { overflow-x: auto; }
    .sd-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    .sd-table th {
      text-align: left;
      padding: 8px 10px;
      font-size: 11px;
      text-transform: uppercase;
      color: var(--mj-text-muted);
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
    }
    .sd-table td {
      padding: 9px 10px;
      border-bottom: 1px solid var(--mj-border-subtle, var(--mj-border-default));
      color: var(--mj-text-primary);
    }
    .sd-pill {
      font-size: 10.5px;
      font-weight: 600;
      padding: 2px 7px;
      border-radius: 999px;
      background: var(--mj-status-info-bg);
      color: var(--mj-status-info-text);
    }
    .sd-clean {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 12px;
      border-radius: 8px;
      background: var(--mj-status-success-bg);
      color: var(--mj-status-success-text);
      font-size: 13px;
    }
    .sd-alert { padding: 10px 12px; border-radius: 7px; font-size: 12.5px; }
    .sd-alert--error { background: var(--mj-status-error-bg); color: var(--mj-status-error-text); }
    .sd-alert--warn { background: var(--mj-status-warning-bg); color: var(--mj-status-warning-text); }
    .sd-alert ul { margin: 6px 0 0 18px; padding: 0; }
    .sd-muted { color: var(--mj-text-muted); font-size: 13px; }
    @media (max-width: 1020px) {
      .sd-col-7, .sd-col-5 { grid-column: span 12; }
    }
  `]
})
export class SchemaDriftTabComponent implements OnChanges {
  @Input() CompanyIntegrationID = '';
  @Input() IntegrationName = '';
  @Input() EntityMaps: EntityMapRow[] = [];

  public readonly Verbs = ACTION_VERBS;
  public Candidates: SelectableCandidate[] = [];
  public IsLoadingCandidates = false;
  public CandidatesError: string | null = null;
  public IsPromoting = false;

  public AutoEnableNewColumns = false;
  public AutoEnableNewObjects = false;
  public DeactivateAbsent = true;
  public CascadeRemoveDependents = false;
  public IsRefreshingSchema = false;
  public IsEvolving = false;
  public EvolutionWarnings: string[] = [];

  public GeneratingKey: string | null = null;

  private readonly dataService = inject(IntegrationDataService);
  private readonly feedback = inject(IntegrationFeedbackService);
  private readonly cdr = inject(ChangeDetectorRef);

  public get SelectedCandidateCount(): number {
    return this.Candidates.filter(c => c.Selected).length;
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['CompanyIntegrationID'] && this.CompanyIntegrationID) {
      void this.LoadCandidates();
    }
  }

  public async LoadCandidates(): Promise<void> {
    if (!this.CompanyIntegrationID) return;
    this.IsLoadingCandidates = true;
    this.CandidatesError = null;
    this.cdr.markForCheck();
    try {
      const res = await this.dataService.ListCustomColumnCandidates(this.CompanyIntegrationID);
      if (!res.Success) {
        this.CandidatesError = res.Message || 'Failed to load custom column candidates.';
        this.Candidates = [];
      } else {
        this.Candidates = (res.Candidates ?? []).map(c => ({ ...c, Selected: true }));
      }
    } catch (err) {
      this.CandidatesError = ExtractErrorMessage(err, 'Failed to load custom column candidates.');
      this.Candidates = [];
    } finally {
      this.IsLoadingCandidates = false;
      this.cdr.markForCheck();
    }
  }

  public async PromoteSelected(): Promise<void> {
    const selected = this.Candidates.filter(c => c.Selected);
    if (selected.length === 0 || this.IsPromoting) return;
    this.IsPromoting = true;
    this.cdr.markForCheck();
    try {
      const entityNames = Array.from(new Set(selected.map(c => c.EntityName)));
      const res = await this.dataService.PromoteCustomColumns(this.CompanyIntegrationID, entityNames);
      if (!res.Success) {
        this.feedback.ShowError('Column Promotion Failed', res.Message || 'Server rejected custom column promotion.', {
          ErrorCode: DetectIntegrationErrorCode(res.Message || '')
        });
      } else {
        this.feedback.ShowSuccess(
          'Columns Promoted',
          res.Message || `Promoted ${res.ColumnsAdded.length} column(s).${res.SchemaUpdatePending ? ' Server restart pending.' : ''}`
        );
        await this.LoadCandidates();
      }
    } catch (err) {
      this.feedback.ShowError('Column Promotion Failed', ExtractErrorMessage(err));
    } finally {
      this.IsPromoting = false;
      this.cdr.markForCheck();
    }
  }

  public async StartSchemaRefresh(): Promise<void> {
    if (!this.CompanyIntegrationID || this.IsRefreshingSchema) return;
    this.IsRefreshingSchema = true;
    this.cdr.markForCheck();
    try {
      const res = await this.dataService.StartSchemaRefresh(this.CompanyIntegrationID);
      if (!res.Success) {
        this.feedback.ShowError('Schema Refresh Refused', res.Message || 'Could not start schema refresh.', {
          ErrorCode: res.BlockedBy ? 'LOCK_CONFLICT' : DetectIntegrationErrorCode(res.Message || ''),
          Details: res.BlockedBy ? `Blocked by: ${res.BlockedBy}` : undefined
        });
      } else {
        this.feedback.ShowSuccess('Schema Refresh Started', `Detached discovery run ${res.RunID} started. Track progress in Activity.`);
      }
    } catch (err) {
      this.feedback.ShowError('Schema Refresh Failed', ExtractErrorMessage(err));
    } finally {
      this.IsRefreshingSchema = false;
      this.cdr.markForCheck();
    }
  }

  public async RunEvolution(): Promise<void> {
    if (!this.CompanyIntegrationID || this.IsEvolving) return;
    this.IsEvolving = true;
    this.EvolutionWarnings = [];
    this.cdr.markForCheck();
    try {
      const acceptedCols = this.Candidates.filter(c => c.Selected).map(c => c.ColumnName);
      const res = await this.dataService.RunSchemaEvolution(this.CompanyIntegrationID, {
        autoEnableNewColumns: this.AutoEnableNewColumns,
        autoEnableNewObjects: this.AutoEnableNewObjects,
        deactivateAbsent: this.DeactivateAbsent,
        cascadeRemoveDependents: this.CascadeRemoveDependents,
        acceptCustomColumns: acceptedCols,
      });
      this.EvolutionWarnings = res.Warnings ?? [];
      if (!res.Success) {
        this.feedback.ShowError('Schema Evolution Failed', res.Message || 'Schema evolution failed.', {
          ErrorCode: DetectIntegrationErrorCode(res.Message || ''),
          Details: this.EvolutionWarnings.length ? this.EvolutionWarnings.join('\n') : undefined
        });
      } else {
        this.feedback.ShowSuccess('Schema Evolution Complete', res.Message || (res.HasChanges ? 'Applied schema changes.' : 'Schema already up to date.'));
        await this.LoadCandidates();
      }
    } catch (err) {
      this.feedback.ShowError('Schema Evolution Failed', ExtractErrorMessage(err));
    } finally {
      this.IsEvolving = false;
      this.cdr.markForCheck();
    }
  }

  public async GenerateAction(
    objectName: string,
    verb?: 'Get' | 'Create' | 'Update' | 'Delete' | 'Search' | 'List'
  ): Promise<void> {
    if (!this.IntegrationName) return;
    const key = `${objectName}:${verb ?? 'ALL'}`;
    this.GeneratingKey = key;
    this.cdr.markForCheck();
    try {
      const res = await this.dataService.GenerateIntegrationAction(this.IntegrationName, objectName, verb);
      if (!res.Success) {
        this.feedback.ShowError('Action Generation Failed', res.Message || `Failed to generate action for ${objectName}.`);
      } else {
        const count = res.Results.filter(r => r.Success).length;
        this.feedback.ShowSuccess(
          'Actions Ready',
          res.Message || `Reconciled ${count} action(s) for ${objectName} in MJ: Actions.`
        );
      }
    } catch (err) {
      this.feedback.ShowError('Action Generation Failed', ExtractErrorMessage(err));
    } finally {
      this.GeneratingKey = null;
      this.cdr.markForCheck();
    }
  }
}
