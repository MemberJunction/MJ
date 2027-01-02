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
import type {
  ProjectCardDensity,
  ProjectItemModel,
  ProjectSummaryModel,
} from '@memberjunction/projects-core';
import { MJProjectCardController } from '@memberjunction/projects-core/dom';

/**
 * Thin L3A Angular wrapper around the L1 `MJProjectCardController` widget supporting all
 * 3 canonical densities (`pill`, `rich`, `mini-hub`). Zero Router or Explorer shell dependencies.
 */
@Component({
  standalone: false,
  selector: 'mj-project-card',
  template: `<div #cardHost class="mj-ng-project-card-host"></div>`,
  styles: [`:host { display: block; }`],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ProjectCardComponent implements AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('cardHost', { static: true }) private cardHost!: ElementRef<HTMLElement>;

  @Input() public Project!: ProjectSummaryModel;
  @Input() public Density: ProjectCardDensity = 'rich';
  @Input() public Items: ReadonlyArray<ProjectItemModel> = [];
  @Input() public ShowActions = true;
  @Input() public ShowPinToggle = true;
  @Input() public Provider?: IMetadataProvider | null;

  @Output() public OpenProject = new EventEmitter<ProjectSummaryModel>();
  @Output() public ShareProject = new EventEmitter<ProjectSummaryModel>();
  @Output() public AskAI = new EventEmitter<ProjectSummaryModel>();
  @Output() public LinkItem = new EventEmitter<ProjectSummaryModel>();
  @Output() public OpenItem = new EventEmitter<ProjectItemModel>();
  @Output() public PinToggle = new EventEmitter<ProjectSummaryModel>();

  private controller: MJProjectCardController | null = null;

  public ngAfterViewInit(): void {
    this.mountOrUpdate();
  }

  public ngOnChanges(_changes: SimpleChanges): void {
    if (this.cardHost?.nativeElement) {
      this.mountOrUpdate();
    }
  }

  public ngOnDestroy(): void {
    this.controller?.Destroy();
    this.controller = null;
  }

  private mountOrUpdate(): void {
    if (!this.Project) {
      this.controller?.Destroy();
      this.controller = null;
      return;
    }
    const opts = {
      Project: this.Project,
      Density: this.Density,
      Items: this.Items,
      ShowActions: this.ShowActions,
      ShowPinToggle: this.ShowPinToggle,
      OnOpenProject: (p: ProjectSummaryModel) => this.OpenProject.emit(p),
      OnShareProject: this.ShareProject.observed ? (p: ProjectSummaryModel) => this.ShareProject.emit(p) : undefined,
      OnAskAI: this.AskAI.observed ? (p: ProjectSummaryModel) => this.AskAI.emit(p) : undefined,
      OnLinkItem: this.LinkItem.observed ? (p: ProjectSummaryModel) => this.LinkItem.emit(p) : undefined,
      OnOpenItem: (item: ProjectItemModel) => this.OpenItem.emit(item),
      OnTogglePinProject: this.ShowPinToggle ? (p: ProjectSummaryModel) => this.PinToggle.emit(p) : undefined,
    };
    if (!this.controller) {
      this.controller = new MJProjectCardController(this.cardHost.nativeElement, opts);
    } else {
      this.controller.Update(opts);
    }
  }
}
