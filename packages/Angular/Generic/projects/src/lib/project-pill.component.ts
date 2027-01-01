import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild,
} from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type { MJProjectEntity, ProjectRecordLinkSummary } from '@memberjunction/core-entities';
import type { ProjectSummaryModel } from '@memberjunction/projects-core';
import { MJProjectPillController } from '@memberjunction/projects-core/dom';

/**
 * Converts an `MJProjectEntity` or `ProjectRecordLinkSummary` into the L0 `ProjectSummaryModel`
 * expected by `MJProjectPillController` and `MJProjectCardController`.
 */
export function ToProjectSummaryModel(
  source: ProjectSummaryModel | MJProjectEntity | ProjectRecordLinkSummary,
): ProjectSummaryModel {
  if ('Visibility' in source && 'TotalItemCount' in source) {
    return source;
  }
  if ('ProjectID' in source && 'ProjectName' in source) {
    return {
      ID: source.ProjectID,
      ParentID: null,
      Name: source.ProjectName,
      Description: null,
      Instructions: null,
      Color: source.ProjectColor,
      Icon: source.ProjectIcon,
      IsArchived: false,
      OwnerUserID: null,
      Visibility: 'Private',
      EffectivePermission: 'View',
      MemberCount: 1,
      ChildCount: 0,
      TotalItemCount: 0,
      IsPinned: source.IsPinned,
    };
  }
  return {
    ID: source.ID,
    ParentID: source.ParentID ?? null,
    Name: source.Name,
    Description: source.Description ?? null,
    Instructions: source.Instructions ?? null,
    Color: source.Color ?? null,
    Icon: source.Icon ?? null,
    IsArchived: Boolean(source.IsArchived),
    OwnerUserID: source.OwnerUserID ?? null,
    Visibility: 'Private',
    EffectivePermission: 'Edit',
    MemberCount: 1,
    ChildCount: 0,
    TotalItemCount: 0,
  };
}

/**
 * Thin L3A Angular wrapper around the L1 `MJProjectPillController` widget with integrated
 * Project Hover Card preview. Zero Router or Explorer shell dependencies.
 */
@Component({
  standalone: false,
  selector: 'mj-project-pill',
  template: `<span #pillHost class="mj-ng-project-pill-host"></span>`,
  styles: [`:host { display: inline-flex; align-items: center; vertical-align: middle; }`],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProjectPillComponent implements AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('pillHost', { static: true }) private pillHost!: ElementRef<HTMLElement>;

  @Input() public Project?: ProjectSummaryModel | null;
  @Input() public ProjectEntity?: MJProjectEntity | null;
  @Input() public LinkSummary?: ProjectRecordLinkSummary | null;
  @Input() public Size: 'xs' | 'sm' | 'md' = 'sm';
  @Input() public ShowHoverCard = true;
  @Input() public ShowVisibilitySublabel = false;
  @Input() public ShowUnlinkButton = false;
  @Input() public ShowExternalArrow = false;
  @Input() public Provider?: IMetadataProvider | null;

  @Output() public ProjectClick = new EventEmitter<ProjectSummaryModel>();
  @Output() public OpenHub = new EventEmitter<ProjectSummaryModel>();
  @Output() public ShareProject = new EventEmitter<ProjectSummaryModel>();
  @Output() public UnlinkProject = new EventEmitter<ProjectSummaryModel>();

  private controller: MJProjectPillController | null = null;

  public ngAfterViewInit(): void {
    this.mountOrUpdate();
  }

  public ngOnChanges(_changes: SimpleChanges): void {
    if (this.pillHost?.nativeElement) {
      this.mountOrUpdate();
    }
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }

  private resolveSummary(): ProjectSummaryModel | null {
    if (this.Project) {
      return this.Project;
    }
    if (this.LinkSummary) {
      return ToProjectSummaryModel(this.LinkSummary);
    }
    if (this.ProjectEntity) {
      return ToProjectSummaryModel(this.ProjectEntity);
    }
    return null;
  }

  private mountOrUpdate(): void {
    const model = this.resolveSummary();
    if (!model) {
      this.controller?.Destroy();
      this.controller = null;
      return;
    }
    const opts = {
      Project: model,
      Size: this.Size,
      ShowHoverCard: this.ShowHoverCard,
      ShowVisibilitySublabel: this.ShowVisibilitySublabel,
      ShowUnlinkButton: this.ShowUnlinkButton,
      ShowExternalArrow: this.ShowExternalArrow,
      OnClick: (p: ProjectSummaryModel) => {
        if (this.ProjectClick.observed) {
          this.ProjectClick.emit(p);
        } else {
          this.OpenHub.emit(p);
        }
      },
      OnOpenHub: (p: ProjectSummaryModel) => this.OpenHub.emit(p),
      OnShare: this.ShareProject.observed ? (p: ProjectSummaryModel) => this.ShareProject.emit(p) : undefined,
      OnUnlink: this.ShowUnlinkButton ? (p: ProjectSummaryModel) => this.UnlinkProject.emit(p) : undefined,
    };
    if (!this.controller) {
      this.controller = new MJProjectPillController(this.pillHost.nativeElement, opts);
    } else {
      this.controller.Update(opts);
    }
  }
}
