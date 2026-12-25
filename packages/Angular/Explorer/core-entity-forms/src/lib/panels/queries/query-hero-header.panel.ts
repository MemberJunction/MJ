import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { MJQueryEntityExtended } from '@memberjunction/core-entities';
import { RegisterClassEx } from '@memberjunction/global';
import { BaseFormPanel, FormChromeCoordinator, MjRecordFormContainerComponent } from '@memberjunction/ng-base-forms';
import type { MJQueryFormComponentExtended } from '../../custom/Queries/query-form.component';
import { QUERY_SECTION_KEYS } from './query-form-section-keys';

/**
 * Persistent frameless hero strip mounted in the `header` slot of the `MJ: Queries` entity form.
 *
 * Stays visible above the left-nav rail across section switches and surfaces Query identity,
 * Category path, Status (with `UserCanApproveQueries` gating in Edit mode), Reusable / Cache /
 * active ViewType badges, and quick actions (`Run Preview`, `Display & Drill-Downs`,
 * `Refresh Metadata`, `Duplicate`).
 */
@RegisterClassEx(BaseFormPanel, {
  key: 'queries:hero',
  skipNullKeyWarning: true,
  metadata: {
    entity: 'MJ: Queries',
    slot: 'header',
    presentation: 'bare',
    contributionKey: QUERY_SECTION_KEYS.Hero,
    sortKey: 300,
  },
})
@Component({
  standalone: false,
  selector: 'mj-query-hero-header-panel',
  templateUrl: './query-hero-header.panel.html',
  styleUrls: ['./query-hero-header.panel.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QueryHeroHeaderPanel extends BaseFormPanel<MJQueryEntityExtended> implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly chrome = inject(FormChromeCoordinator, { optional: true });
  private readonly container = inject(MjRecordFormContainerComponent, { optional: true });
  private readonly destroy$ = new Subject<void>();

  public IsDuplicating = false;

  public get HostForm(): MJQueryFormComponentExtended | null {
    return (this.FormComponent as unknown as MJQueryFormComponentExtended) ?? null;
  }

  public get Query(): MJQueryEntityExtended | null {
    return this.Record ?? null;
  }

  public get ActiveViewTypeLabel(): string {
    return this.HostForm?.ActiveViewTypeName() || 'Grid';
  }

  public get CategoryPathDisplay(): string {
    return this.HostForm?.CategoryPathDisplay || this.Query?.Category || 'Uncategorized';
  }

  public get StatusOptions(): ReadonlyArray<MJQueryEntityExtended['Status']> {
    return this.HostForm?.AllowedStatusOptions ?? ['Pending', 'Rejected', 'Expired'];
  }

  public get CanDuplicate(): boolean {
    return Boolean(this.Query?.IsSaved && this.HostForm?.CanCreateQuery);
  }

  public get CanRefreshMetadata(): boolean {
    return Boolean(this.Query?.IsSaved && this.HostForm?.CanRefreshMetadata);
  }

  public ngOnInit(): void {
    this.HostForm?.StudioStateChanged$
      ?.pipe(takeUntil(this.destroy$))
      .subscribe(() => this.cdr.markForCheck());
  }

  public ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  public OnRunPreviewClick(): void {
    this.activateSection(QUERY_SECTION_KEYS.PreviewStudio);
    this.HostForm?.RequestRunPreview();
  }

  public OnConfigureDisplayClick(): void {
    this.activateSection(QUERY_SECTION_KEYS.PreviewStudio);
    this.HostForm?.RequestOpenDisplayStudio('display');
  }

  public OnRefreshMetadataClick(): void {
    this.HostForm?.OpenRefreshDialog();
  }

  public async OnDuplicateClick(): Promise<void> {
    if (!this.CanDuplicate || this.IsDuplicating) {
      return;
    }
    this.IsDuplicating = true;
    this.cdr.markForCheck();
    try {
      await this.HostForm?.DuplicateQuery();
    } finally {
      this.IsDuplicating = false;
      this.cdr.markForCheck();
    }
  }

  private activateSection(sectionKey: string): void {
    if (this.container) {
      this.container.OnChromeGroupActivate(sectionKey);
    } else {
      this.chrome?.SetActiveGroup(sectionKey);
    }
  }

  public StatusBannerMessage(): string {
    switch (this.Query?.Status) {
      case 'Pending':
        return 'Pending approval before standard users can execute this query.';
      case 'Rejected':
        return 'This query was rejected and cannot be executed by standard users.';
      case 'Expired':
        return 'This query has expired and should be reviewed or re-approved.';
      default:
        return 'Only Approved queries are available for general execution.';
    }
  }
}

/** Tree-shaking anchor so `@RegisterClassEx(BaseFormPanel, ...)` runs at module load. */
export function LoadQueryHeroHeaderPanel(): void {
  /* no-op marker */
}
