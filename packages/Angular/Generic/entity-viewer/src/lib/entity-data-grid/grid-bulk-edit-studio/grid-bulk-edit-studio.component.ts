import { CommonModule } from '@angular/common';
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
  ViewEncapsulation,
} from '@angular/core';
import { EntityInfo, type IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJBulkEditStudioController } from '@memberjunction/display-core/dom';
import {
  BulkEditSessionCore,
  type BulkExecuteFieldRulesOutput,
  type GridMutationProvider,
  type ViewingRecord,
} from '@memberjunction/viewing-core';

/**
 * Thin Angular L2/L3 containment wrapper over L2 {@link BulkEditSessionCore} and L1 pure DOM
 * {@link MJBulkEditStudioController}. Shares 100% of progressive-disclosure UI, FLS filtering,
 * formula preview, Dry-Run Diff Preview, Template Picker, and "Just Ask" AI assistant logic with
 * React (`@memberjunction/display-react` `<BulkEditStudio />`) with zero duplicated UI code.
 */
@Component({
  standalone: true,
  imports: [CommonModule],
  selector: 'mj-grid-bulk-edit-studio',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  template: `<div #studioHost class="mj-grid-bulk-edit-studio-host"></div>`,
})
export class GridBulkEditStudioComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input() IsOpen = false;
  @Input() Entity: EntityInfo | null = null;
  @Input() CurrentUser: UserInfo | null = null;
  @Input() Provider: (GridMutationProvider & IMetadataProvider) | null = null;
  @Input() SelectedRows: readonly ViewingRecord[] = [];

  @Output() Completed = new EventEmitter<BulkExecuteFieldRulesOutput>();
  @Output() Cancelled = new EventEmitter<void>();

  @ViewChild('studioHost', { static: true })
  private studioHostRef?: ElementRef<HTMLDivElement>;

  private session: BulkEditSessionCore | null = null;
  private controller: MJBulkEditStudioController | null = null;
  private unsubscribeSession: (() => void) | null = null;
  private viewReady = false;

  public ngAfterViewInit(): void {
    this.viewReady = true;
    this.syncSessionAndController(true);
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (!this.viewReady) return;
    const needsRebuild = Boolean(changes['Entity'] || changes['CurrentUser'] || changes['Provider']);
    this.syncSessionAndController(needsRebuild);
  }

  public ngOnDestroy(): void {
    this.teardown();
  }

  /** Exposes the active L2 session core for programmatic host testing and inspection. */
  public GetSessionCore(): BulkEditSessionCore | null {
    return this.session;
  }

  private syncSessionAndController(rebuild: boolean): void {
    const host = this.studioHostRef?.nativeElement;
    if (!host || !this.Entity || !this.Provider) {
      this.teardown();
      return;
    }
    if (!this.IsOpen && !this.session) {
      return;
    }

    if (rebuild || !this.session || !this.controller) {
      this.teardown();
      this.session = new BulkEditSessionCore({
        Entity: this.Entity,
        CurrentUser: this.CurrentUser,
        Provider: this.Provider,
        SelectedRows: this.SelectedRows,
        OnApplyCompleted: (result) => this.Completed.emit(result),
      });

      this.controller = new MJBulkEditStudioController({
        Container: host,
        State: this.session.GetSnapshot(),
        OnRulesChange: (rules) => this.session?.SetRules(rules),
        OnModeChange: (mode) => this.session?.SetMode(mode),
        OnDiffFilterChange: (filter) => this.session?.SetDiffFilter(filter),
        OnAiPromptChange: (prompt) => this.session?.SetAiPromptText(prompt),
        OnAiSuggestRequested: (prompt) => void this.session?.SuggestRulesFromPromptAsync(prompt),
        OnPreviewRequested: () => void this.session?.RunPreviewAsync(),
        OnApplyRequested: () => void this.session?.ApplyAsync(),
        OnCancelRequested: () => {
          this.session?.SetOpen(false);
          this.Cancelled.emit();
        },
        OnTemplateSelected: (id) => this.session?.LoadTemplateById(id),
        OnSaveTemplateRequested: (name, description) => void this.session?.SaveAsTemplateAsync(name, description),
        OnTemplatesRefreshRequested: () => void this.session?.RefreshTemplatesAsync(),
        OnRetryFailedRequested: () => void this.session?.RetryFailedAsync(),
      });

      this.unsubscribeSession = this.session.Subscribe((nextState) => {
        this.controller?.Update({ State: nextState });
      });
    }

    this.session.SetOpen(this.IsOpen, this.SelectedRows);
  }

  private teardown(): void {
    if (this.unsubscribeSession) {
      this.unsubscribeSession();
      this.unsubscribeSession = null;
    }
    if (this.controller) {
      this.controller.Destroy();
      this.controller = null;
    }
    this.session = null;
  }
}
