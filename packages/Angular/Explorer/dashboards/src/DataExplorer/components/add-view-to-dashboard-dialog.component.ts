import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { EntityInfo } from '@memberjunction/core';
import { MJDashboardEntity, MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
  MJButtonDirective,
  MJDialogActionsComponent,
  MJDialogComponent,
  MJEmptyStateComponent,
} from '@memberjunction/ng-ui-components';
import {
  AddUserViewToDashboard,
  LoadAccessibleDashboardsForView,
} from '../view-pin-and-dashboard.helper';

/**
 * Modal picker allowing a user to add the active saved `MJ: User Views` record
 * as a `'View'` part on any accessible dashboard (`AddPartToBaseLayout` / `AddCardGridUserPart`).
 */
@Component({
  standalone: true,
  selector: 'mj-add-view-to-dashboard-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    FormsModule,
    MJDialogComponent,
    MJDialogActionsComponent,
    MJButtonDirective,
    MJEmptyStateComponent,
  ],
  template: `
    <mj-dialog
      Title="Add View to Dashboard"
      [Visible]="Visible"
      Width="460px"
      (Close)="OnCancel()">
      <div class="add-to-dash-body" data-testid="add-view-to-dashboard-dialog">
        @if (ViewEntity && Entity) {
          <div class="add-to-dash-preview">
            <i class="fa-solid fa-layer-group" aria-hidden="true"></i>
            <span>
              Adding <strong>{{ ViewEntity.Name }}</strong> ({{ Entity.DisplayNameOrName }})
            </span>
          </div>
        }

        @if (IsLoading) {
          <div class="add-to-dash-loading">
            <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
            <span>Loading dashboards...</span>
          </div>
        } @else if (Dashboards.length === 0) {
          <mj-empty-state
            Size="compact"
            Icon="fa-solid fa-gauge"
            Title="No accessible dashboards found"
            Message="Create or obtain access to a dashboard first." />
        } @else {
          <label class="add-to-dash-field">
            <span>Target Dashboard</span>
            <select
              class="mj-input"
              data-testid="add-to-dashboard-select"
              [(ngModel)]="SelectedDashboardId">
              @for (dash of Dashboards; track dash.ID) {
                <option [value]="dash.ID">{{ dash.Name }}</option>
              }
            </select>
          </label>
        }
      </div>

      <mj-dialog-actions>
        <button
          mjButton
          type="button"
          Variant="outline"
          (click)="OnCancel()">
          Cancel
        </button>
        <button
          mjButton
          type="button"
          Variant="primary"
          data-testid="confirm-add-to-dashboard-btn"
          [disabled]="IsSaving || !SelectedDashboardId || !ViewEntity || !Entity"
          (click)="OnConfirm()">
          @if (IsSaving) {
            <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
          } @else {
            <i class="fa-solid fa-plus" aria-hidden="true"></i>
          }
          <span>{{ IsSaving ? 'Adding...' : 'Add to Dashboard' }}</span>
        </button>
      </mj-dialog-actions>
    </mj-dialog>
  `,
  styles: [`
    .add-to-dash-body {
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding: 4px 0;
    }
    .add-to-dash-preview {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
      font-size: 13px;
    }
    .add-to-dash-field {
      display: flex;
      flex-direction: column;
      gap: 6px;
      font-size: 13px;
      font-weight: 500;
      color: var(--mj-text-primary);
    }
    .add-to-dash-loading {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 12px;
      color: var(--mj-text-secondary);
      font-size: 13px;
    }
  `],
})
export class AddViewToDashboardDialogComponent extends BaseAngularComponent implements OnChanges {
  private readonly cdr = inject(ChangeDetectorRef);

  @Input() Visible = false;
  @Input() ViewEntity: MJUserViewEntityExtended | null = null;
  @Input() Entity: EntityInfo | null = null;

  @Output() Closed = new EventEmitter<boolean>();

  public Dashboards: MJDashboardEntity[] = [];
  public SelectedDashboardId = '';
  public IsLoading = false;
  public IsSaving = false;

  async ngOnChanges(changes: SimpleChanges): Promise<void> {
    if (changes['Visible'] && this.Visible) {
      await this.loadDashboards();
    }
  }

  /** Closes the dialog without modifying a dashboard. */
  public OnCancel(): void {
    this.Closed.emit(false);
  }

  /** Adds the current view as a `'View'` part on the selected dashboard. */
  public async OnConfirm(): Promise<void> {
    const dashboard = this.Dashboards.find((d) => UUIDsEqual(d.ID, this.SelectedDashboardId));
    if (!dashboard || !this.ViewEntity || !this.Entity || this.IsSaving) {
      return;
    }

    this.IsSaving = true;
    this.cdr.markForCheck();
    try {
      const outcome = await AddUserViewToDashboard({
        Provider: this.ProviderToUse,
        Dashboard: dashboard,
        View: this.ViewEntity,
        Entity: this.Entity,
      });
      if (outcome.Success) {
        MJNotificationService.Instance?.CreateSimpleNotification(
          `Added "${this.ViewEntity.Name}" to dashboard "${dashboard.Name}"`,
          'success',
          3000
        );
        this.Closed.emit(true);
      } else {
        MJNotificationService.Instance?.CreateSimpleNotification(
          outcome.ErrorMessage || 'Could not add view to dashboard.',
          'error',
          4000
        );
      }
    } finally {
      this.IsSaving = false;
      this.cdr.markForCheck();
    }
  }

  private async loadDashboards(): Promise<void> {
    this.IsLoading = true;
    this.cdr.markForCheck();
    try {
      this.Dashboards = await LoadAccessibleDashboardsForView(this.ProviderToUse);
      if (!this.SelectedDashboardId || !this.Dashboards.some((d) => UUIDsEqual(d.ID, this.SelectedDashboardId))) {
        this.SelectedDashboardId = this.Dashboards[0]?.ID ?? '';
      }
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }
}
