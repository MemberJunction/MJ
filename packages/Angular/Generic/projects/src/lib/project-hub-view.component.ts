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
import { CompositeKey, EntityInfo, IMetadataProvider, Metadata, RunView } from '@memberjunction/core';
import {
  MJProjectEntity,
  MJProjectRecordLinkEntity,
  ProjectContentItem,
  ProjectContentsResult,
  ProjectContentSection,
  ProjectHubEngine,
  PROJECTS_RESOURCE_TYPE_ID,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
  BuildProjectBreadcrumbs,
  PROJECT_COLOR_PALETTE,
  PROJECT_CORE_SECTIONS,
  ProjectBreadcrumbItem,
  ProjectSummaryModel,
  ResolveProjectColor,
  ResolveProjectIcon,
} from '@memberjunction/projects-core';

export interface ProjectHubSectionNavItem {
  Key: ProjectContentSection;
  Label: string;
  Icon: string;
  Count: number;
}

const MAX_RECORD_SEARCH_RESULTS = 20; // Bounds entity record picker dropdown rows for snappy UX

/**
 * Reusable L3A Cross-App Project Hub workspace used inside BOTH Library (with left section rail)
 * and `MJProjectFormComponentExtended` (which can host sections directly or embed the full hub).
 */
@Component({
  standalone: false,
  selector: 'mj-project-hub-view',
  templateUrl: './project-hub-view.component.html',
  styleUrls: ['./project-hub-view.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProjectHubViewComponent implements OnChanges {
  private readonly cdr = inject(ChangeDetectorRef);

  @Input() public ProjectID: string | null = null;
  @Input() public ProjectEntity: MJProjectEntity | null = null;
  @Input() public ShowSectionRail = true;
  @Input() public ShowHeader = true;
  @Input() public ActiveSection: ProjectContentSection = 'overview';
  @Input() public AllProjects: ReadonlyArray<MJProjectEntity> = [];
  @Input() public Provider?: IMetadataProvider | null;

  @Output() public ActiveSectionChange = new EventEmitter<ProjectContentSection>();
  @Output() public OpenRecord = new EventEmitter<{ EntityName: string; RecordID: string }>();
  @Output() public OpenProject = new EventEmitter<string>();
  @Output() public AskAI = new EventEmitter<MJProjectEntity>();
  @Output() public ProjectChanged = new EventEmitter<MJProjectEntity>();

  public readonly ProjectsResourceTypeID = PROJECTS_RESOURCE_TYPE_ID;
  public readonly ColorPalette = PROJECT_COLOR_PALETTE;

  public Loading = false;
  public ErrorMessage: string | null = null;
  public Contents: ProjectContentsResult | null = null;
  public Breadcrumbs: ProjectBreadcrumbItem[] = [];
  public SectionNavItems: ProjectHubSectionNavItem[] = [];
  public FilterText = '';

  // Editable Instructions state
  public EditingInstructions = false;
  public InstructionsDraft = '';
  public SavingInstructions = false;

  // Inline Sub-Project creation state
  public ShowNewSubProject = false;
  public NewSubProjectName = '';
  public NewSubProjectDescription = '';
  public CreatingSubProject = false;

  // Link Any Record modal state
  public ShowLinkRecordDialog = false;
  public LinkableEntities: EntityInfo[] = [];
  public SelectedLinkEntityName = 'MJ: Artifacts';
  public LinkRecordSearch = '';
  public LinkRecordMatches: Array<{ ID: string; Label: string }> = [];
  public SelectedLinkRecordID = '';
  public SelectedLinkRecordLabel = '';
  public SelectedLinkTypeName = 'Reference';
  public LinkRecordPinned = false;
  public LinkRecordNotes = '';
  public SearchingRecords = false;
  public LinkingRecord = false;

  public get CanEdit(): boolean {
    const perm = this.Contents?.EffectivePermission;
    return perm === 'Edit' || perm === 'Owner';
  }

  public get CanManageMembers(): boolean {
    return this.Contents?.EffectivePermission === 'Owner';
  }

  public get AccentColorKey(): string {
    return ResolveProjectColor(this.Contents?.Project.Color).Key;
  }

  public get ProjectIcon(): string {
    return ResolveProjectIcon(this.Contents?.Project.Icon);
  }

  public get PinnedItems(): ProjectContentItem[] {
    if (!this.Contents) {
      return [];
    }
    return this.Contents.Items.filter((i) => i.IsPinned).slice(0, 8);
  }

  public get CurrentSectionItems(): ProjectContentItem[] {
    if (!this.Contents) {
      return [];
    }
    const base = this.Contents.ItemsBySection[this.ActiveSection] ?? [];
    const q = this.FilterText.trim().toLowerCase();
    if (!q) {
      return base;
    }
    return base.filter(
      (i) =>
        i.DisplayTitle.toLowerCase().includes(q) ||
        i.EntityDisplayName.toLowerCase().includes(q) ||
        (i.Notes ?? '').toLowerCase().includes(q),
    );
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['ProjectID'] || changes['ProjectEntity']) {
      void this.LoadProjectContents();
    }
  }

  private contentsLoadSeq = 0;
  private recordSearchSeq = 0;

  public async LoadProjectContents(): Promise<void> {
    const targetId = this.ProjectID || this.ProjectEntity?.ID || null;
    const seq = ++this.contentsLoadSeq;
    if (!targetId) {
      this.Contents = null;
      this.cdr.markForCheck();
      return;
    }
    this.Loading = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();

    const md = this.Provider ?? Metadata.Provider;
    const user = md.CurrentUser;
    try {
      const result = await ProjectHubEngine.Instance.GetProjectContents(targetId, {}, user, md);
      const currentTargetId = this.ProjectID || this.ProjectEntity?.ID || null;
      if (seq !== this.contentsLoadSeq || !UUIDsEqual(currentTargetId, targetId)) {
        return;
      }
      this.Contents = result;
      if (result) {
        this.InstructionsDraft = result.Project.Instructions ?? '';
        this.rebuildSectionNav(result);
        this.rebuildBreadcrumbs(result.Project);
      }
    } catch (err) {
      if (seq !== this.contentsLoadSeq) {
        return;
      }
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to load project contents.';
    } finally {
      if (seq === this.contentsLoadSeq) {
        this.Loading = false;
        this.cdr.markForCheck();
      }
    }
  }

  public SelectSection(section: ProjectContentSection): void {
    this.ActiveSection = section;
    this.ActiveSectionChange.emit(section);
    this.cdr.markForCheck();
  }

  public StartEditInstructions(): void {
    if (!this.CanEdit || !this.Contents) {
      return;
    }
    this.InstructionsDraft = this.Contents.Project.Instructions ?? '';
    this.EditingInstructions = true;
    this.cdr.markForCheck();
  }

  public CancelEditInstructions(): void {
    this.EditingInstructions = false;
    this.InstructionsDraft = this.Contents?.Project.Instructions ?? '';
    this.cdr.markForCheck();
  }

  public async SaveInstructions(): Promise<void> {
    if (!this.Contents || !this.CanEdit || this.SavingInstructions) {
      return;
    }
    this.SavingInstructions = true;
    this.cdr.markForCheck();

    const md = this.Provider ?? Metadata.Provider;
    const user = md.CurrentUser;
    try {
      const res = await ProjectHubEngine.Instance.UpdateProjectInstructions(
        this.Contents.Project.ID,
        this.InstructionsDraft.trim() || null,
        user,
        md,
      );
      if (res.Success && res.Project) {
        this.Contents = { ...this.Contents, Project: res.Project };
        this.EditingInstructions = false;
        this.ProjectChanged.emit(res.Project);
        MJNotificationService.Instance.CreateSimpleNotification('Project instructions saved', 'success', 2200);
      } else {
        MJNotificationService.Instance.CreateSimpleNotification(
          res.ErrorMessage || 'Could not save instructions',
          'error',
          3500,
        );
      }
    } finally {
      this.SavingInstructions = false;
      this.cdr.markForCheck();
    }
  }

  public async CreateSubProject(): Promise<void> {
    if (!this.Contents || !this.NewSubProjectName.trim() || this.CreatingSubProject) {
      return;
    }
    this.CreatingSubProject = true;
    this.cdr.markForCheck();

    const md = this.Provider ?? Metadata.Provider;
    const user = md.CurrentUser;
    try {
      const res = await ProjectHubEngine.Instance.CreateProject(
        {
          Name: this.NewSubProjectName.trim(),
          Description: this.NewSubProjectDescription.trim() || null,
          ParentID: this.Contents.Project.ID,
          Color: this.Contents.Project.Color ?? undefined,
        },
        user,
        md,
      );
      if (res.Success && res.Project) {
        this.ShowNewSubProject = false;
        this.NewSubProjectName = '';
        this.NewSubProjectDescription = '';
        MJNotificationService.Instance.CreateSimpleNotification(
          `Created sub-project "${res.Project.Name}"`,
          'success',
          2400,
        );
        await this.LoadProjectContents();
        if (this.Contents?.Project) {
          this.ProjectChanged.emit(this.Contents.Project);
        }
      } else {
        MJNotificationService.Instance.CreateSimpleNotification(
          res.ErrorMessage || 'Failed to create sub-project',
          'error',
          3500,
        );
      }
    } finally {
      this.CreatingSubProject = false;
      this.cdr.markForCheck();
    }
  }

  public OpenLinkRecordModal(): void {
    const md = this.Provider ?? Metadata.Provider;
    this.LinkableEntities = md.Entities.filter((e) => e.IncludeInAPI && !e.VirtualEntity)
      .slice()
      .sort((a, b) => (a.DisplayName || a.Name).localeCompare(b.DisplayName || b.Name));
    this.LinkRecordSearch = '';
    this.LinkRecordMatches = [];
    this.SelectedLinkRecordID = '';
    this.SelectedLinkRecordLabel = '';
    this.SelectedLinkTypeName = 'Reference';
    this.LinkRecordPinned = false;
    this.LinkRecordNotes = '';
    this.ShowLinkRecordDialog = true;
    void this.SearchLinkableRecords();
    this.cdr.markForCheck();
  }

  public async SearchLinkableRecords(): Promise<void> {
    const md = this.Provider ?? Metadata.Provider;
    const expectedEntityName = this.SelectedLinkEntityName;
    const entity = md.EntityByName(expectedEntityName);
    const seq = ++this.recordSearchSeq;
    this.SelectedLinkRecordID = '';
    this.SelectedLinkRecordLabel = '';
    if (!entity) {
      this.LinkRecordMatches = [];
      this.cdr.markForCheck();
      return;
    }
    this.SearchingRecords = true;
    this.cdr.markForCheck();
    try {
      const pkFields = entity.PrimaryKeys.map((k) => k.Name);
      const nameField = entity.NameField?.Name || pkFields[0] || 'ID';
      const fields = Array.from(new Set([...pkFields, nameField]));
      const q = this.LinkRecordSearch.trim();
      const extraFilter =
        q && entity.NameField
          ? `${nameField} LIKE '%${EscapeSQLString(q)}%'`
          : undefined;
      const rv = RunView.FromMetadataProvider(md);
      const res = await rv.RunView<Record<string, unknown>>(
        {
          EntityName: entity.Name,
          Fields: fields,
          ExtraFilter: extraFilter,
          OrderBy: `${nameField} ASC`,
          MaxRows: MAX_RECORD_SEARCH_RESULTS,
          ResultType: 'simple',
        },
        md.CurrentUser,
      );
      if (seq !== this.recordSearchSeq || this.SelectedLinkEntityName !== expectedEntityName) {
        return;
      }
      this.LinkRecordMatches = (res.Success ? res.Results : []).map((row) => {
        const key = CompositeKey.FromEntityRecord(entity, row);
        const recordId =
          key.KeyValuePairs.length === 1
            ? String(key.KeyValuePairs[0].Value ?? '')
            : key.ToConcatenatedString();
        return {
          ID: recordId,
          Label: String(row[nameField] ?? recordId),
        };
      });
      if (this.LinkRecordMatches.length > 0) {
        this.SelectedLinkRecordID = this.LinkRecordMatches[0].ID;
        this.SelectedLinkRecordLabel = this.LinkRecordMatches[0].Label;
      }
    } finally {
      if (seq === this.recordSearchSeq) {
        this.SearchingRecords = false;
        this.cdr.markForCheck();
      }
    }
  }

  public OnSelectRecordMatch(match: { ID: string; Label: string }): void {
    this.SelectedLinkRecordID = match.ID;
    this.SelectedLinkRecordLabel = match.Label;
    this.cdr.markForCheck();
  }

  public async ConfirmLinkRecord(): Promise<void> {
    if (!this.Contents || !this.SelectedLinkRecordID || this.LinkingRecord) {
      return;
    }
    this.LinkingRecord = true;
    this.cdr.markForCheck();
    const md = this.Provider ?? Metadata.Provider;
    try {
      const res = await ProjectHubEngine.Instance.LinkRecordToProject(
        {
          ProjectID: this.Contents.Project.ID,
          EntityNameOrID: this.SelectedLinkEntityName,
          RecordID: this.SelectedLinkRecordID,
          DisplayLabel: this.SelectedLinkRecordLabel || null,
          ProjectLinkTypeName: this.SelectedLinkTypeName,
          IsPinned: this.LinkRecordPinned,
          Notes: this.LinkRecordNotes.trim() || null,
        },
        md.CurrentUser,
        md,
      );
      if (res.Success) {
        this.ShowLinkRecordDialog = false;
        MJNotificationService.Instance.CreateSimpleNotification('Record linked to project', 'success', 2200);
        await this.LoadProjectContents();
        if (this.Contents?.Project) {
          this.ProjectChanged.emit(this.Contents.Project);
        }
      } else {
        MJNotificationService.Instance.CreateSimpleNotification(
          res.ErrorMessage || 'Could not link record',
          'error',
          3500,
        );
      }
    } finally {
      this.LinkingRecord = false;
      this.cdr.markForCheck();
    }
  }

  public OnOpenItem(item: ProjectContentItem): void {
    this.OpenRecord.emit({ EntityName: item.EntityName, RecordID: item.RecordID });
  }

  public async OnUnlinkItem(item: ProjectContentItem): Promise<void> {
    if (!this.Contents || !this.CanEdit) {
      return;
    }
    const md = this.Provider ?? Metadata.Provider;
    const res = await ProjectHubEngine.Instance.UnlinkRecordFromProject(
      {
        ProjectID: this.Contents.Project.ID,
        EntityNameOrID: item.EntityName,
        RecordID: item.RecordID,
      },
      md.CurrentUser,
      md,
    );
    if (res.Success) {
      MJNotificationService.Instance.CreateSimpleNotification('Item unlinked from project', 'info', 2200);
      await this.LoadProjectContents();
      if (this.Contents?.Project) {
        this.ProjectChanged.emit(this.Contents.Project);
      }
    } else {
      MJNotificationService.Instance.CreateSimpleNotification(
        res.ErrorMessage || 'Could not unlink item from project',
        'error',
        3500,
      );
    }
  }

  public async OnTogglePinItem(item: ProjectContentItem): Promise<void> {
    if (!item.LinkID || !this.CanEdit) {
      return;
    }
    const md = this.Provider ?? Metadata.Provider;
    const entity = await md.GetEntityObject<MJProjectRecordLinkEntity>('MJ: Project Record Links', md.CurrentUser);
    if (!(await entity.Load(item.LinkID))) {
      MJNotificationService.Instance.CreateSimpleNotification('Could not load project link', 'error', 3000);
      return;
    }
    entity.IsPinned = !item.IsPinned;
    if (await entity.Save()) {
      await this.LoadProjectContents();
      if (this.Contents?.Project) {
        this.ProjectChanged.emit(this.Contents.Project);
      }
    } else {
      MJNotificationService.Instance.CreateSimpleNotification(
        entity.LatestResult?.CompleteMessage || 'Could not update pin state',
        'error',
        3500,
      );
    }
  }

  public ToSubProjectSummary(sub: MJProjectEntity): ProjectSummaryModel {
    return {
      ID: sub.ID,
      ParentID: sub.ParentID ?? null,
      Name: sub.Name,
      Description: sub.Description ?? null,
      Instructions: sub.Instructions ?? null,
      Color: sub.Color ?? null,
      Icon: sub.Icon ?? null,
      IsArchived: Boolean(sub.IsArchived),
      OwnerUserID: sub.OwnerUserID ?? null,
      Visibility: 'Private',
      EffectivePermission: this.Contents?.EffectivePermission ?? 'View',
      MemberCount: 1,
      ChildCount: 0,
      TotalItemCount: 0,
    };
  }

  private rebuildSectionNav(result: ProjectContentsResult): void {
    this.SectionNavItems = PROJECT_CORE_SECTIONS.map((sec) => ({
      Key: sec.Key,
      Label: sec.Label,
      Icon: sec.Icon,
      Count:
        sec.Key === 'overview'
          ? result.Items.length
          : sec.Key === 'members'
            ? 0
            : (result.ItemsBySection[sec.Key]?.length ?? 0),
    }));
  }

  private rebuildBreadcrumbs(current: MJProjectEntity): void {
    const models: ProjectSummaryModel[] = this.AllProjects.map((p) => this.ToSubProjectSummary(p));
    if (!models.some((m) => UUIDsEqual(m.ID, current.ID))) {
      models.push(this.ToSubProjectSummary(current));
    }
    this.Breadcrumbs = BuildProjectBreadcrumbs(models, current.ID);
  }
}
