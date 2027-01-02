import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  inject,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
} from '@angular/core';
import { IMetadataProvider, Metadata } from '@memberjunction/core';
import {
  MJProjectEntity,
  MJProjectLinkTypeEntity,
  ProjectHubEngine,
  ProjectRecordLinkSummary,
} from '@memberjunction/core-entities';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { PROJECT_COLOR_PALETTE, ResolveProjectColor, ResolveProjectIcon } from '@memberjunction/projects-core';

const DEFAULT_LINK_TYPE_NAME = 'Reference';

/**
 * Reusable L3A dialog for linking (or unlinking) ANY MemberJunction or Open App record
 * `(EntityName, RecordID, DisplayLabel?)` to one or more Cross-App Projects.
 *
 * Dialog button convention: Primary Confirm/Link button on LEFT, Cancel on RIGHT.
 */
@Component({
  standalone: false,
  selector: 'mj-link-to-project-dialog',
  templateUrl: './link-to-project-dialog.component.html',
  styleUrls: ['./link-to-project-dialog.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LinkToProjectDialogComponent implements OnChanges {
  private readonly cdr = inject(ChangeDetectorRef);

  @Input() public Visible = false;
  @Input() public EntityName = '';
  @Input() public RecordID = '';
  @Input() public DisplayLabel: string | null = null;
  @Input() public DefaultLinkType = DEFAULT_LINK_TYPE_NAME;
  @Input() public Provider?: IMetadataProvider | null;

  @Output() public VisibleChange = new EventEmitter<boolean>();
  @Output() public Linked = new EventEmitter<{ ProjectID: string; ProjectName: string }>();
  @Output() public Unlinked = new EventEmitter<{ ProjectID: string }>();

  public Loading = false;
  public Saving = false;
  public ErrorMessage: string | null = null;
  public SearchQuery = '';

  public AccessibleProjects: MJProjectEntity[] = [];
  public LinkedSummaries: ProjectRecordLinkSummary[] = [];
  public LinkTypes: MJProjectLinkTypeEntity[] = [];

  public SelectedProjectID = '';
  public SelectedLinkTypeName = DEFAULT_LINK_TYPE_NAME;
  public IsPinned = false;
  public Notes = '';

  public ShowCreateInline = false;
  public NewProjectName = '';
  public NewProjectColor = PROJECT_COLOR_PALETTE[0].Hex;
  public readonly ColorPalette = PROJECT_COLOR_PALETTE;

  public get FilteredProjects(): MJProjectEntity[] {
    const linkedIds = new UUIDSet(this.LinkedSummaries.map((l) => l.ProjectID));
    const q = this.SearchQuery.trim().toLowerCase();
    return this.AccessibleProjects.filter((p) => {
      if (linkedIds.Has(p.ID)) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        p.Name.toLowerCase().includes(q) ||
        (p.Description ?? '').toLowerCase().includes(q)
      );
    });
  }

  public get CanSubmit(): boolean {
    if (this.Saving) {
      return false;
    }
    if (this.ShowCreateInline) {
      return this.NewProjectName.trim().length > 0;
    }
    return this.SelectedProjectID.trim().length > 0;
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['Visible'] && this.Visible) {
      this.SelectedLinkTypeName = this.DefaultLinkType || DEFAULT_LINK_TYPE_NAME;
      this.SelectedProjectID = '';
      this.IsPinned = false;
      this.Notes = '';
      this.SearchQuery = '';
      this.ShowCreateInline = false;
      this.NewProjectName = '';
      this.ErrorMessage = null;
      void this.LoadData();
    }
  }

  public ResolveColorKey(color: string | null | undefined): string {
    return ResolveProjectColor(color).Key;
  }

  public ResolveIcon(icon: string | null | undefined): string {
    return ResolveProjectIcon(icon);
  }

  public SelectProject(projectId: string): void {
    this.SelectedProjectID = projectId;
    this.ShowCreateInline = false;
    this.ErrorMessage = null;
    this.cdr.markForCheck();
  }

  public IsSelected(projectId: string): boolean {
    return UUIDsEqual(this.SelectedProjectID, projectId);
  }

  public ToggleCreateInline(): void {
    this.ShowCreateInline = !this.ShowCreateInline;
    if (this.ShowCreateInline) {
      this.SelectedProjectID = '';
    }
    this.ErrorMessage = null;
    this.cdr.markForCheck();
  }

  private loadSeq = 0;

  public async LoadData(): Promise<void> {
    if (!this.EntityName || !this.RecordID) {
      return;
    }
    const seq = ++this.loadSeq;
    const expectedEntity = this.EntityName;
    const expectedRecordId = this.RecordID;
    this.Loading = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();

    const md = this.Provider ?? Metadata.Provider;
    const user = md.CurrentUser;
    try {
      const [projects, linkedMap, linkTypes] = await Promise.all([
        ProjectHubEngine.Instance.LoadAccessibleProjects({ IncludeArchived: false }, user, md),
        ProjectHubEngine.Instance.GetProjectsForRecords(expectedEntity, [expectedRecordId], user, md),
        ProjectHubEngine.Instance.LoadLinkTypes(false, user, md),
      ]);
      if (seq !== this.loadSeq || this.EntityName !== expectedEntity || this.RecordID !== expectedRecordId) {
        return;
      }
      this.AccessibleProjects = projects;
      this.LinkedSummaries = linkedMap.Get(expectedRecordId) ?? [];
      this.LinkTypes = linkTypes;
      if (this.FilteredProjects.length > 0 && !this.SelectedProjectID) {
        this.SelectedProjectID = this.FilteredProjects[0].ID;
      }
    } catch (err) {
      if (seq !== this.loadSeq) {
        return;
      }
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to load projects.';
    } finally {
      if (seq === this.loadSeq) {
        this.Loading = false;
        this.cdr.markForCheck();
      }
    }
  }

  public async OnConfirmLink(): Promise<void> {
    if (!this.CanSubmit) {
      return;
    }
    this.Saving = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();

    const md = this.Provider ?? Metadata.Provider;
    const user = md.CurrentUser;

    try {
      let targetProjectId = this.SelectedProjectID;
      let targetProjectName =
        this.AccessibleProjects.find((p) => UUIDsEqual(p.ID, targetProjectId))?.Name ?? 'Project';

      if (this.ShowCreateInline) {
        const created = await ProjectHubEngine.Instance.CreateProject(
          {
            Name: this.NewProjectName.trim(),
            Color: this.NewProjectColor,
          },
          user,
          md,
        );
        if (!created.Success || !created.Project) {
          this.ErrorMessage = created.ErrorMessage || 'Could not create project.';
          return;
        }
        targetProjectId = created.Project.ID;
        targetProjectName = created.Project.Name;
        // Transition out of inline create mode immediately so a retry after a failed link
        // links to the newly created project instead of creating a duplicate project.
        this.AccessibleProjects = [created.Project, ...this.AccessibleProjects];
        this.SelectedProjectID = created.Project.ID;
        this.ShowCreateInline = false;
        this.NewProjectName = '';
      }

      const res = await ProjectHubEngine.Instance.LinkRecordToProject(
        {
          ProjectID: targetProjectId,
          EntityNameOrID: this.EntityName,
          RecordID: this.RecordID,
          DisplayLabel: this.DisplayLabel,
          ProjectLinkTypeName: this.SelectedLinkTypeName || DEFAULT_LINK_TYPE_NAME,
          IsPinned: this.IsPinned,
          Notes: this.Notes.trim() || null,
        },
        user,
        md,
      );

      if (!res.Success) {
        this.ErrorMessage = res.ErrorMessage || 'Failed to link record to project.';
        return;
      }

      MJNotificationService.Instance.CreateSimpleNotification(
        `Linked to ${targetProjectName}`,
        'success',
        2500,
      );
      this.Linked.emit({ ProjectID: targetProjectId, ProjectName: targetProjectName });
      this.Close();
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to link record.';
    } finally {
      this.Saving = false;
      this.cdr.markForCheck();
    }
  }

  public async OnUnlinkExisting(summary: ProjectRecordLinkSummary): Promise<void> {
    if (this.Saving) {
      return;
    }
    this.Saving = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();

    const md = this.Provider ?? Metadata.Provider;
    const user = md.CurrentUser;
    try {
      const res = await ProjectHubEngine.Instance.UnlinkRecordFromProject(
        {
          ProjectID: summary.ProjectID,
          EntityNameOrID: this.EntityName,
          RecordID: this.RecordID,
        },
        user,
        md,
      );
      if (!res.Success) {
        this.ErrorMessage = res.ErrorMessage || 'Could not unlink record.';
        return;
      }
      this.LinkedSummaries = this.LinkedSummaries.filter((s) => !UUIDsEqual(s.ProjectID, summary.ProjectID));
      MJNotificationService.Instance.CreateSimpleNotification(
        `Unlinked from ${summary.ProjectName}`,
        'info',
        2200,
      );
      this.Unlinked.emit({ ProjectID: summary.ProjectID });
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Could not unlink record.';
    } finally {
      this.Saving = false;
      this.cdr.markForCheck();
    }
  }

  public Close(): void {
    this.Visible = false;
    this.VisibleChange.emit(false);
    this.cdr.markForCheck();
  }
}
