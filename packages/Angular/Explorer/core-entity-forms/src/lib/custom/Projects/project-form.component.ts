import {
  ChangeDetectionStrategy,
  Component,
  inject,
  OnInit,
  ViewChild,
} from '@angular/core';
import { CompositeKey, EntityInfo, RunView } from '@memberjunction/core';
import {
  MJProjectEntity,
  MJProjectRecordLinkEntity,
  ProjectContentItem,
  ProjectContentsResult,
  ProjectHubEngine,
  PROJECTS_RESOURCE_TYPE_ID,
} from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, RegisterClassEx, UUIDsEqual } from '@memberjunction/global';
import {
  BaseFormComponent,
  BaseFormPolicy,
  FormChromeContext,
  FormChromeSpec,
  FormWidthMode,
  MjRecordFormContainerComponent,
} from '@memberjunction/ng-base-forms';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { SharedService } from '@memberjunction/ng-shared';
import {
  PROJECT_COLOR_PALETTE,
  PROJECT_ICON_OPTIONS,
  ProjectSummaryModel,
  ResolveProjectColor,
  ResolveProjectIcon,
} from '@memberjunction/projects-core';
import { MJProjectFormComponent } from '../../generated/Entities/MJProject/mjproject.form.component';

export type ProjectFormSectionKey =
  | 'overview'
  | 'docs'
  | 'chats'
  | 'views-queries'
  | 'inbox'
  | 'meetings'
  | 'members'
  | 'other';

const PROJECT_FORM_SECTION_ORDER: ReadonlyArray<ProjectFormSectionKey> = [
  'overview',
  'docs',
  'chats',
  'views-queries',
  'inbox',
  'meetings',
  'members',
  'other',
];

const MAX_LINK_RECORD_SEARCH_ROWS = 20; // Bounds record picker list rows for responsive dialog search

/**
 * Full-width custom MemberJunction Entity Record Form for `MJ: Projects`.
 *
 * Uses the native MJ Forms architecture (`<mj-record-form-container>`, `BaseFormPolicy` left-nav,
 * `<mj-collapsible-panel>`, and `<mj-form-panel-slot>` / `<mj-form-contributions>`) so downstream
 * Open Apps (`bizapps-tasks`, `bizapps-planning`, etc.) can register first-class tabs directly onto
 * `MJ: Projects` with zero core code changes.
 */
@RegisterClass(BaseFormComponent, 'MJ: Projects')
@Component({
  standalone: false,
  selector: 'mj-project-form-extended',
  templateUrl: './project-form.component.html',
  styleUrls: ['./project-form.component.css', '../../../shared/form-styles.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJProjectFormComponentExtended extends MJProjectFormComponent implements OnInit {
  private readonly sharedService = inject(SharedService);

  @ViewChild('formContainer') private formContainer?: MjRecordFormContainerComponent;

  public override record!: MJProjectEntity;
  public readonly ProjectsResourceTypeID = PROJECTS_RESOURCE_TYPE_ID;
  public readonly ColorPalette = PROJECT_COLOR_PALETTE;
  public readonly IconOptions = PROJECT_ICON_OPTIONS;

  public LoadingContents = false;
  public Contents: ProjectContentsResult | null = null;
  public SectionFilterText = '';

  // Inline instructions quick-save in read mode
  public EditingInstructions = false;
  public InstructionsDraft = '';
  public SavingInstructions = false;

  // Inline Sub-Project creation
  public ShowNewSubProject = false;
  public NewSubProjectName = '';
  public NewSubProjectDescription = '';
  public CreatingSubProject = false;

  // Link Any Record modal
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

  public override getDefaultFormWidthMode(): FormWidthMode {
    return 'full-width';
  }

  public get AccentColorKey(): string {
    return ResolveProjectColor(this.record?.Color).Key;
  }

  public get ProjectIcon(): string {
    return ResolveProjectIcon(this.record?.Icon);
  }

  private contentsLoadSeq = 0;
  private recordSearchSeq = 0;

  public get CanEditProject(): boolean {
    if (!this.record?.IsSaved) {
      return this.UserCanEdit;
    }
    if (!this.Contents) {
      return false;
    }
    const perm = this.Contents.EffectivePermission;
    return perm === 'Edit' || perm === 'Owner';
  }

  public get CanManageMembers(): boolean {
    return this.Contents?.EffectivePermission === 'Owner';
  }

  public get PinnedItems(): ProjectContentItem[] {
    return (this.Contents?.Items ?? []).filter((i) => i.IsPinned).slice(0, 8);
  }

  public override async ngOnInit(): Promise<void> {
    await super.ngOnInit();
    this.initSections([
      { sectionKey: 'overview', sectionName: 'Overview', isExpanded: true },
      { sectionKey: 'docs', sectionName: 'Docs & Artifacts', isExpanded: true },
      { sectionKey: 'chats', sectionName: 'Chats', isExpanded: true },
      { sectionKey: 'views-queries', sectionName: 'Views & Queries', isExpanded: true },
      { sectionKey: 'inbox', sectionName: 'Inbox', isExpanded: true },
      { sectionKey: 'meetings', sectionName: 'Meetings', isExpanded: true },
      { sectionKey: 'members', sectionName: 'Members & Permissions', isExpanded: true },
      { sectionKey: 'other', sectionName: 'Other', isExpanded: true },
    ]);
    if (this.record?.IsSaved) {
      await this.RefreshProjectContents();
    }
  }

  public async RefreshProjectContents(): Promise<void> {
    const expectedId = this.record?.ID;
    if (!expectedId) {
      return;
    }
    const seq = ++this.contentsLoadSeq;
    this.LoadingContents = true;
    this.cdr.markForCheck();
    try {
      const md = this.ProviderToUse;
      const result = await ProjectHubEngine.Instance.GetProjectContents(
        expectedId,
        {},
        md.CurrentUser,
        md,
      );
      if (seq !== this.contentsLoadSeq || !UUIDsEqual(this.record?.ID, expectedId)) {
        return;
      }
      this.Contents = result;
      this.InstructionsDraft = this.record.Instructions ?? '';
      if (result) {
        this.SetSectionRowCount('docs', result.ItemsBySection.docs.length);
        this.SetSectionRowCount('chats', result.ItemsBySection.chats.length);
        this.SetSectionRowCount('views-queries', result.ItemsBySection['views-queries'].length);
        this.SetSectionRowCount('inbox', result.ItemsBySection.inbox.length);
        this.SetSectionRowCount('meetings', result.ItemsBySection.meetings.length);
        this.SetSectionRowCount('other', result.ItemsBySection.other.length);
      }
    } finally {
      if (seq === this.contentsLoadSeq) {
        this.LoadingContents = false;
        this.cdr.markForCheck();
      }
    }
  }

  public GetFilteredSectionItems(section: ProjectFormSectionKey): ProjectContentItem[] {
    if (!this.Contents) {
      return [];
    }
    const items = this.Contents.ItemsBySection[section] ?? [];
    const q = this.SectionFilterText.trim().toLowerCase();
    if (!q) {
      return items;
    }
    return items.filter(
      (i) =>
        i.DisplayTitle.toLowerCase().includes(q) ||
        i.EntityDisplayName.toLowerCase().includes(q) ||
        (i.Notes ?? '').toLowerCase().includes(q),
    );
  }

  public StartEditInstructions(): void {
    if (!this.CanEditProject) {
      return;
    }
    this.InstructionsDraft = this.record.Instructions ?? '';
    this.EditingInstructions = true;
    this.cdr.markForCheck();
  }

  public CancelEditInstructions(): void {
    this.EditingInstructions = false;
    this.InstructionsDraft = this.record.Instructions ?? '';
    this.cdr.markForCheck();
  }

  public async SaveInstructionsInline(): Promise<void> {
    if (!this.record?.ID || !this.CanEditProject || this.SavingInstructions) {
      return;
    }
    this.SavingInstructions = true;
    this.cdr.markForCheck();
    try {
      const md = this.ProviderToUse;
      const res = await ProjectHubEngine.Instance.UpdateProjectInstructions(
        this.record.ID,
        this.InstructionsDraft.trim() || null,
        md.CurrentUser,
        md,
      );
      if (res.Success) {
        // Reload the record so read-mode Instructions reflect the persisted value without dirtying the form.
        await this.record.Load(this.record.ID);
        this.EditingInstructions = false;
        MJNotificationService.Instance.CreateSimpleNotification('Project instructions updated', 'success', 2200);
      } else {
        MJNotificationService.Instance.CreateSimpleNotification(
          res.ErrorMessage || 'Could not update project instructions',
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
    if (!this.record?.ID || !this.NewSubProjectName.trim() || this.CreatingSubProject) {
      return;
    }
    this.CreatingSubProject = true;
    this.cdr.markForCheck();
    try {
      const md = this.ProviderToUse;
      const res = await ProjectHubEngine.Instance.CreateProject(
        {
          Name: this.NewSubProjectName.trim(),
          Description: this.NewSubProjectDescription.trim() || null,
          ParentID: this.record.ID,
          Color: this.record.Color ?? undefined,
        },
        md.CurrentUser,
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
        await this.RefreshProjectContents();
      } else {
        MJNotificationService.Instance.CreateSimpleNotification(
          res.ErrorMessage || 'Could not create sub-project',
          'error',
          3500,
        );
      }
    } finally {
      this.CreatingSubProject = false;
      this.cdr.markForCheck();
    }
  }

  public OpenSubProject(subProjectId: string): void {
    this.sharedService.OpenEntityRecord('MJ: Projects', CompositeKey.FromID(subProjectId));
  }

  public OnOpenProjectItem(item: ProjectContentItem): void {
    const entityInfo = this.ProviderToUse.EntityByName(item.EntityName);
    const key = entityInfo
      ? CompositeKey.FromURLSegment(entityInfo, item.RecordID)
      : CompositeKey.FromID(item.RecordID); // first-pk-ok: fallback only if entity metadata is unavailable
    this.sharedService.OpenEntityRecord(item.EntityName, key);
  }

  public async OnUnlinkProjectItem(item: ProjectContentItem): Promise<void> {
    if (!this.record?.ID || !this.CanEditProject) {
      return;
    }
    const md = this.ProviderToUse;
    const res = await ProjectHubEngine.Instance.UnlinkRecordFromProject(
      {
        ProjectID: this.record.ID,
        EntityNameOrID: item.EntityName,
        RecordID: item.RecordID,
      },
      md.CurrentUser,
      md,
    );
    if (res.Success) {
      MJNotificationService.Instance.CreateSimpleNotification('Unlinked from project', 'info', 2200);
      await this.RefreshProjectContents();
    } else {
      MJNotificationService.Instance.CreateSimpleNotification(
        res.ErrorMessage || 'Could not unlink item from project',
        'error',
        3500,
      );
    }
  }

  public async OnTogglePinProjectItem(item: ProjectContentItem): Promise<void> {
    if (!item.LinkID || !this.CanEditProject) {
      return;
    }
    const md = this.ProviderToUse;
    const entity = await md.GetEntityObject<MJProjectRecordLinkEntity>('MJ: Project Record Links', md.CurrentUser);
    if (!(await entity.Load(item.LinkID))) {
      MJNotificationService.Instance.CreateSimpleNotification('Could not load project link', 'error', 3000);
      return;
    }
    entity.IsPinned = !item.IsPinned;
    if (await entity.Save()) {
      await this.RefreshProjectContents();
    } else {
      MJNotificationService.Instance.CreateSimpleNotification(
        entity.LatestResult?.CompleteMessage || 'Could not update pin state',
        'error',
        3500,
      );
    }
  }

  public OpenLinkRecordModal(): void {
    const md = this.ProviderToUse;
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
    const md = this.ProviderToUse;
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
          MaxRows: MAX_LINK_RECORD_SEARCH_ROWS,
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

  public OnSelectLinkRecordMatch(match: { ID: string; Label: string }): void {
    this.SelectedLinkRecordID = match.ID;
    this.SelectedLinkRecordLabel = match.Label;
    this.cdr.markForCheck();
  }

  public async ConfirmLinkRecord(): Promise<void> {
    if (!this.record?.ID || !this.SelectedLinkRecordID || this.LinkingRecord) {
      return;
    }
    this.LinkingRecord = true;
    this.cdr.markForCheck();
    try {
      const md = this.ProviderToUse;
      const res = await ProjectHubEngine.Instance.LinkRecordToProject(
        {
          ProjectID: this.record.ID,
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
        await this.RefreshProjectContents();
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

  public NavigateToSection(sectionKey: ProjectFormSectionKey): void {
    this.formContainer?.OnChromeGroupActivate(sectionKey);
  }
}

/**
 * Form chrome policy for `MJ: Projects` enforcing the full-width left-nav layout
 * with the canonical core sections ordered first and downstream Open App contributions
 * cleanly appended beneath them.
 */
@RegisterClassEx(BaseFormPolicy, { key: 'MJ: Projects', metadata: { entity: 'MJ: Projects' } })
export class MJProjectFormPolicy extends BaseFormPolicy {
  public override DecorateChrome(spec: FormChromeSpec, _ctx: FormChromeContext): FormChromeSpec {
    const rank = new Map<string, number>(PROJECT_FORM_SECTION_ORDER.map((k, idx) => [k, idx]));
    const ordered = [...spec.Groups]
      .sort((a, b) => (rank.get(a.Key) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.Key) ?? Number.MAX_SAFE_INTEGER))
      .map((group) => (group.Key === 'overview' ? { ...group, IsLead: true } : group));
    return {
      ...spec,
      Layout: 'left-nav',
      Groups: ordered,
    };
  }
}

/** Tree-shaking anchor so `MJProjectFormComponentExtended` and `MJProjectFormPolicy` register with ClassFactory. */
export function LoadMJProjectFormComponentExtended(): void {
  void MJProjectFormComponentExtended;
  void MJProjectFormPolicy;
}
