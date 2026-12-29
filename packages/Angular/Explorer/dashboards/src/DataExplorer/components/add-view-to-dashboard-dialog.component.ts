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
  templateUrl: './add-view-to-dashboard-dialog.component.html',
  styleUrls: ['./add-view-to-dashboard-dialog.component.css'],
})
/**
 * Modal picker allowing a user to add the active saved `MJ: User Views` record
 * as a `'View'` part on any accessible dashboard (`AddPartToBaseLayout` / `AddCardGridUserPart`).
 */
export class AddViewToDashboardDialogComponent extends BaseAngularComponent implements OnChanges {
  private readonly cdr = inject(ChangeDetectorRef);

  /** Controls dialog visibility; triggers loading accessible dashboards when toggled to `true`. */
  @Input() Visible = false;
  /** Saved User View record to add as a `'View'` dashboard part. */
  @Input() ViewEntity: MJUserViewEntityExtended | null = null;
  /** Entity metadata for the saved view being added. */
  @Input() Entity: EntityInfo | null = null;

  /** Emitted when the dialog closes (`true` when added to a dashboard, `false` when canceled). */
  @Output() Closed = new EventEmitter<boolean>();

  /** Accessible dashboards loaded for the current user. */
  public Dashboards: MJDashboardEntity[] = [];
  /** Identifier of the currently selected destination dashboard. */
  public SelectedDashboardId = '';
  /** Whether accessible dashboards are currently loading. */
  public IsLoading = false;
  /** Whether the selected dashboard update is currently saving. */
  public IsSaving = false;

  /** Loads accessible dashboards whenever {@link Visible} transitions to `true`. */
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
