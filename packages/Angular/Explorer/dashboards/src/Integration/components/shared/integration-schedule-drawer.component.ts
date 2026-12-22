import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, Output, SimpleChanges, inject } from '@angular/core';
import { UUIDsEqual } from '@memberjunction/global';
import { IntegrationDataService } from '../../services/integration-data.service';
import { IntegrationFeedbackService } from '../../services/integration-feedback.service';

export interface ScheduleDrawerConnectionOption {
  ID: string;
  Name: string;
  InstanceCode?: string | null;
}

export interface ScheduleDrawerExistingJob {
  ID: string;
  CompanyIntegrationID: string;
  Name: string;
  CronExpression: string;
  Timezone: string;
  Status: string;
  JobKind: 'sync' | 'discovery';
}

const CRON_PRESETS: Array<{ Label: string; Cron: string }> = [
  { Label: 'Every 15 min', Cron: '*/15 * * * *' },
  { Label: 'Every hour', Cron: '0 * * * *' },
  { Label: 'Every 4 hours', Cron: '0 */4 * * *' },
  { Label: 'Daily 6:00 PM', Cron: '0 18 * * *' },
  { Label: 'Daily 7:00 PM', Cron: '0 19 * * *' },
  { Label: 'Weekly Sun 3:00 AM', Cron: '0 3 * * 0' },
];

const TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Tokyo',
  'Australia/Sydney',
];

/**
 * Shared slide-in drawer for creating and editing integration Sync and Discovery
 * schedules via MJ: Scheduled Jobs GraphQL mutations.
 */
@Component({
  standalone: true,
  selector: 'mj-integration-schedule-drawer',
  imports: [CommonModule, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (Open) {
      <div class="sched-drawer-backdrop" (click)="OnBackdropClick($event)">
        <aside class="sched-drawer" role="dialog" aria-modal="true" aria-label="Configure Integration Schedule">
          <header class="sched-drawer__header">
            <div>
              <h2 class="sched-drawer__title">
                <i class="fa-solid fa-calendar-check" aria-hidden="true"></i>
                {{ ExistingJob ? 'Edit Schedule' : 'New Integration Schedule' }}
              </h2>
              <div class="sched-drawer__subtitle">Persisted to MJ: Scheduled Jobs (shared across Integrations and Schedules)</div>
            </div>
            <button type="button" class="sched-drawer__close" (click)="Close.emit()" aria-label="Close">
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
          </header>

          <div class="sched-drawer__body">
            @if (InlineError) {
              <div class="sched-drawer__error" role="alert">
                <i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>
                <span>{{ InlineError }}</span>
              </div>
            }

            <div class="sched-field">
              <label class="sched-label">Integration Connection</label>
              <select class="sched-input" [(ngModel)]="SelectedConnectionID" [disabled]="!!ExistingJob || LockConnection">
                @for (conn of Connections; track conn.ID) {
                  <option [value]="conn.ID">
                    {{ conn.Name }}@if (conn.InstanceCode) { ({{ conn.InstanceCode }}) }
                  </option>
                }
              </select>
            </div>

            <div class="sched-row-2">
              <div class="sched-field">
                <label class="sched-label">Job Kind</label>
                <select class="sched-input" [(ngModel)]="JobKind" [disabled]="!!ExistingJob">
                  <option value="sync">Sync (Data Refresh)</option>
                  <option value="discovery">Discovery (Schema Refresh)</option>
                </select>
              </div>
              <div class="sched-field">
                <label class="sched-label">Schedule Name</label>
                <input class="sched-input" type="text" [(ngModel)]="Name" placeholder="e.g., Adaptive Daily Sync" />
              </div>
            </div>

            <div class="sched-field">
              <label class="sched-label">Quick Presets</label>
              <div class="sched-presets">
                @for (preset of Presets; track preset.Cron) {
                  <button
                    type="button"
                    class="sched-preset-btn"
                    [class.active]="CronExpression === preset.Cron"
                    (click)="CronExpression = preset.Cron">
                    {{ preset.Label }}
                  </button>
                }
              </div>
            </div>

            <div class="sched-row-2">
              <div class="sched-field">
                <label class="sched-label">Cron Expression (5-field)</label>
                <input class="sched-input sched-mono" type="text" [(ngModel)]="CronExpression" placeholder="0 19 * * *" />
              </div>
              <div class="sched-field">
                <label class="sched-label">Timezone</label>
                <select class="sched-input" [(ngModel)]="Timezone">
                  @for (tz of Timezones; track tz) {
                    <option [value]="tz">{{ tz }}</option>
                  }
                </select>
              </div>
            </div>

            @if (!ExistingJob && JobKind === 'sync') {
              <div class="sched-row-2">
                <div class="sched-field">
                  <label class="sched-label">Sync Direction Override</label>
                  <select class="sched-input" [(ngModel)]="SyncDirection">
                    <option value="">Default (per entity map)</option>
                    <option value="Pull">Pull</option>
                    <option value="Push">Push</option>
                    <option value="Bidirectional">Bidirectional</option>
                  </select>
                </div>
                <div class="sched-field sched-checkbox-wrap">
                  <label class="sched-checkbox">
                    <input type="checkbox" [(ngModel)]="FullSync" />
                    <span>Full Sync (ignore watermarks)</span>
                  </label>
                </div>
              </div>
            }

            @if (!ExistingJob && JobKind === 'discovery') {
              <label class="sched-checkbox">
                <input type="checkbox" [(ngModel)]="DeactivateAbsent" />
                <span>Deactivate objects absent from external system during discovery</span>
              </label>
            }

            @if (ExistingJob) {
              <label class="sched-checkbox">
                <input type="checkbox" [(ngModel)]="IsEnabled" />
                <span>Schedule Active</span>
              </label>
            }
          </div>

          <footer class="sched-drawer__footer">
            @if (ExistingJob) {
              <button
                type="button"
                class="sched-btn sched-btn--danger"
                [disabled]="IsSaving"
                (click)="DeleteSchedule()">
                <i class="fa-regular fa-trash-can" aria-hidden="true"></i>
                Delete
              </button>
            }
            <div class="sched-spacer"></div>
            <button type="button" class="sched-btn" [disabled]="IsSaving" (click)="Close.emit()">Cancel</button>
            <button type="button" class="sched-btn sched-btn--primary" [disabled]="IsSaving || !CanSave" (click)="Save()">
              @if (IsSaving) {
                <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                Saving...
              } @else {
                <i class="fa-solid fa-check" aria-hidden="true"></i>
                {{ ExistingJob ? 'Save Changes' : 'Create Schedule' }}
              }
            </button>
          </footer>
        </aside>
      </div>
    }
  `,
  styles: [`
    .sched-drawer-backdrop {
      position: fixed;
      inset: 0;
      background: var(--mj-bg-overlay, rgba(15, 23, 42, 0.45));
      z-index: 1100;
      display: flex;
      justify-content: flex-end;
    }
    .sched-drawer {
      width: 480px;
      max-width: 100vw;
      height: 100%;
      background: var(--mj-bg-surface);
      border-left: 1px solid var(--mj-border-default);
      box-shadow: var(--mj-shadow-lg, 0 18px 36px rgba(0, 0, 0, 0.25));
      display: flex;
      flex-direction: column;
    }
    .sched-drawer__header {
      padding: 16px 20px;
      border-bottom: 1px solid var(--mj-border-default);
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
    }
    .sched-drawer__title {
      margin: 0;
      font-size: 15px;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--mj-text-primary);
    }
    .sched-drawer__title i { color: var(--mj-brand-primary); }
    .sched-drawer__subtitle {
      font-size: 12px;
      color: var(--mj-text-muted);
      margin-top: 3px;
    }
    .sched-drawer__close {
      border: none;
      background: transparent;
      color: var(--mj-text-muted);
      width: 28px;
      height: 28px;
      border-radius: 6px;
      cursor: pointer;
    }
    .sched-drawer__close:hover { background: var(--mj-bg-surface-hover); color: var(--mj-text-primary); }
    .sched-drawer__body {
      padding: 18px 20px;
      flex: 1;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .sched-drawer__error {
      background: var(--mj-status-error-bg);
      color: var(--mj-status-error-text);
      border: 1px solid color-mix(in srgb, var(--mj-status-error) 35%, transparent);
      border-radius: 6px;
      padding: 10px 12px;
      font-size: 12.5px;
      display: flex;
      align-items: flex-start;
      gap: 8px;
    }
    .sched-row-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    .sched-field {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .sched-label {
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-secondary);
    }
    .sched-input {
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      padding: 8px 10px;
      font-size: 13px;
      color: var(--mj-text-primary);
      outline: none;
    }
    .sched-input:focus {
      border-color: var(--mj-border-focus, var(--mj-brand-primary));
    }
    .sched-mono { font-family: var(--mj-font-family-mono, monospace); }
    .sched-presets {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .sched-preset-btn {
      padding: 5px 10px;
      font-size: 12px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-secondary);
      cursor: pointer;
    }
    .sched-preset-btn:hover { background: var(--mj-bg-surface-hover); color: var(--mj-text-primary); }
    .sched-preset-btn.active {
      background: var(--mj-brand-soft, var(--mj-status-info-bg));
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-primary);
      font-weight: 600;
    }
    .sched-checkbox-wrap {
      justify-content: flex-end;
      padding-bottom: 6px;
    }
    .sched-checkbox {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      color: var(--mj-text-primary);
      cursor: pointer;
    }
    .sched-drawer__footer {
      padding: 14px 20px;
      border-top: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .sched-spacer { flex: 1; }
    .sched-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 7px 14px;
      border-radius: 7px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    .sched-btn:hover:not(:disabled) { background: var(--mj-bg-surface-hover); }
    .sched-btn:disabled { opacity: 0.55; cursor: not-allowed; }
    .sched-btn--primary {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary, #fff);
      font-weight: 600;
    }
    .sched-btn--danger {
      border-color: color-mix(in srgb, var(--mj-status-error) 40%, transparent);
      color: var(--mj-status-error-text);
    }
    @media (max-width: 600px) {
      .sched-row-2 { grid-template-columns: 1fr; }
    }
  `]
})
export class IntegrationScheduleDrawerComponent implements OnChanges {
  @Input() Open = false;
  @Input() Connections: ScheduleDrawerConnectionOption[] = [];
  @Input() DefaultConnectionID: string | null = null;
  @Input() LockConnection = false;
  @Input() ExistingJob: ScheduleDrawerExistingJob | null = null;

  @Output() Close = new EventEmitter<void>();
  @Output() Saved = new EventEmitter<void>();
  @Output() Deleted = new EventEmitter<void>();

  public readonly Presets = CRON_PRESETS;
  public readonly Timezones = TIMEZONES;

  public SelectedConnectionID = '';
  public Name = '';
  public JobKind: 'sync' | 'discovery' = 'sync';
  public CronExpression = '0 19 * * *';
  public Timezone = 'UTC';
  public SyncDirection: '' | 'Pull' | 'Push' | 'Bidirectional' = '';
  public FullSync = false;
  public DeactivateAbsent = true;
  public IsEnabled = true;
  public IsSaving = false;
  public InlineError: string | null = null;

  private readonly dataService = inject(IntegrationDataService);
  private readonly feedback = inject(IntegrationFeedbackService);
  private readonly cdr = inject(ChangeDetectorRef);

  public get CanSave(): boolean {
    return Boolean(this.SelectedConnectionID && this.Name.trim() && this.CronExpression.trim());
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['Open'] || changes['ExistingJob'] || changes['DefaultConnectionID']) {
      if (this.Open) {
        this.resetForm();
      }
    }
  }

  public OnBackdropClick(event: Event): void {
    if (event.target === event.currentTarget && !this.IsSaving) {
      this.Close.emit();
    }
  }

  public async Save(): Promise<void> {
    if (!this.CanSave || this.IsSaving) return;
    this.IsSaving = true;
    this.InlineError = null;
    this.cdr.markForCheck();

    try {
      if (this.ExistingJob) {
        const updateRes = await this.dataService.UpdateIntegrationSchedule(
          this.ExistingJob.ID,
          this.CronExpression.trim(),
          this.Timezone,
          this.Name.trim()
        );
        if (!updateRes.Success) {
          this.InlineError = updateRes.ErrorMessage || 'Failed to update schedule.';
          return;
        }
        const wasEnabled = this.ExistingJob.Status === 'Active';
        if (this.IsEnabled !== wasEnabled) {
          const toggleRes = await this.dataService.ToggleIntegrationSchedule(this.ExistingJob.ID, this.IsEnabled);
          if (!toggleRes.Success) {
            this.InlineError = toggleRes.ErrorMessage || 'Updated schedule, but failed to toggle Active status.';
            return;
          }
        }
        this.feedback.ShowSuccess('Schedule Updated', `Saved "${this.Name.trim()}" (${this.CronExpression.trim()} ${this.Timezone}).`);
        this.Saved.emit();
      } else {
        const createRes = await this.dataService.CreateIntegrationSchedule({
          CompanyIntegrationID: this.SelectedConnectionID,
          Name: this.Name.trim(),
          CronExpression: this.CronExpression.trim(),
          Timezone: this.Timezone,
          JobKind: this.JobKind,
          SyncDirection: this.SyncDirection || undefined,
          FullSync: this.JobKind === 'sync' ? this.FullSync : undefined,
          DeactivateAbsent: this.JobKind === 'discovery' ? this.DeactivateAbsent : undefined,
        });
        if (!createRes.Success) {
          this.InlineError = createRes.ErrorMessage || 'Failed to create schedule.';
          return;
        }
        this.feedback.ShowSuccess('Schedule Created', `Created ${this.JobKind} schedule "${this.Name.trim()}".`);
        this.Saved.emit();
      }
    } catch (err) {
      this.InlineError = err instanceof Error ? err.message : String(err);
    } finally {
      this.IsSaving = false;
      this.cdr.markForCheck();
    }
  }

  public async DeleteSchedule(): Promise<void> {
    if (!this.ExistingJob || this.IsSaving) return;
    this.IsSaving = true;
    this.InlineError = null;
    this.cdr.markForCheck();

    try {
      const res = await this.dataService.DeleteIntegrationSchedule(
        this.ExistingJob.ID,
        this.ExistingJob.CompanyIntegrationID
      );
      if (!res.Success) {
        this.InlineError = res.ErrorMessage || 'Failed to delete schedule.';
        return;
      }
      this.feedback.ShowSuccess('Schedule Deleted', `Removed schedule "${this.ExistingJob.Name}".`);
      this.Deleted.emit();
    } catch (err) {
      this.InlineError = err instanceof Error ? err.message : String(err);
    } finally {
      this.IsSaving = false;
      this.cdr.markForCheck();
    }
  }

  private resetForm(): void {
    this.InlineError = null;
    this.IsSaving = false;
    if (this.ExistingJob) {
      this.SelectedConnectionID = this.ExistingJob.CompanyIntegrationID;
      this.Name = this.ExistingJob.Name;
      this.JobKind = this.ExistingJob.JobKind;
      this.CronExpression = this.ExistingJob.CronExpression || '0 19 * * *';
      this.Timezone = this.ExistingJob.Timezone || 'UTC';
      this.IsEnabled = this.ExistingJob.Status === 'Active';
    } else {
      this.SelectedConnectionID = this.DefaultConnectionID || this.Connections[0]?.ID || '';
      const conn = this.Connections.find(c => UUIDsEqual(c.ID, this.SelectedConnectionID));
      this.JobKind = 'sync';
      this.Name = conn ? `${conn.Name} Sync` : 'Integration Sync';
      this.CronExpression = '0 19 * * *';
      this.Timezone = 'America/New_York';
      this.SyncDirection = '';
      this.FullSync = false;
      this.DeactivateAbsent = true;
      this.IsEnabled = true;
    }
    this.cdr.markForCheck();
  }
}
