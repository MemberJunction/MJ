import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  OnChanges,
  Output,
  SimpleChanges,
  ViewChild,
  inject,
} from '@angular/core';
import { EntityInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { ResolveSmartViewDefaults } from '@memberjunction/viewing-core';

/** Maximum number of recent Just Ask prompts persisted per entity in `UserInfoEngine`. */
const MAX_PROMPT_HISTORY_ITEMS = 20;

/** Key prefix for per-entity Just Ask prompt history in `MJ: User Settings`. */
const PROMPT_HISTORY_SETTING_PREFIX = 'mj.view.justAsk.history.';

/** Vertical gap in pixels between the Just Ask input and the floating history popover. */
const POPOVER_OFFSET_PX = 4;

/** Minimum width in pixels for the floating history popover. */
const POPOVER_MIN_WIDTH_PX = 320;

/** Event emitted when an ephemeral AI "Just Ask" view preview is generated. */
export interface AiFilterPreviewGeneratedEvent {
  Prompt: string;
  WhereClause: string;
  HasWhereClauseChange?: boolean;
  SmartFilterPrompt?: string;
  ClearFilter?: boolean;
  UserExplanation: string;
  OrderBy?: string;
  Columns?: string[];
  AddColumns?: string[];
  RemoveColumns?: string[];
  ViewTypeName?: string;
  GroupByField?: string;
  ViewTypeConfigJson?: string;
}

/** Narrow structural contract satisfied by GraphQLDataProvider for Smart Filter / Just Ask preview calls. */
interface SmartFilterPreviewCapableProvider {
  PreviewSmartFilter?(params: {
    EntityName: string;
    Prompt: string;
    AlternateBaseView?: string;
    CurrentColumns?: string[];
    CurrentOrderBy?: string;
    CurrentViewType?: string;
    CurrentWhereClause?: string;
    CurrentSmartFilterPrompt?: string;
  }): Promise<{
    Success: boolean;
    WhereClause: string;
    HasWhereClauseChange?: boolean;
    SmartFilterPrompt?: string;
    ClearFilter?: boolean;
    UserExplanation: string;
    ErrorMessage?: string;
    OrderBy?: string;
    Columns?: string[];
    AddColumns?: string[];
    RemoveColumns?: string[];
    ViewTypeName?: string;
    GroupByField?: string;
    ViewTypeConfigJson?: string;
  }>;
}

interface PopoverOptionItem {
  Kind: 'history' | 'suggestion';
  Prompt: string;
  Label?: string;
}

/**
 * Natural-language "Just Ask" View AI bar invoking the ephemeral `PreviewSmartFilter` resolver
 * without mutating saved `MJ: User Views` records. Supports filtering, sorting, visible columns,
 * and view-type / grouping switches, with per-entity prompt history persisted in `UserInfoEngine`.
 */
@Component({
  standalone: false,
  selector: 'mj-ai-filter-bar',
  templateUrl: './ai-filter-bar.component.html',
  styleUrls: ['./ai-filter-bar.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AiFilterBarComponent extends BaseAngularComponent implements OnChanges {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly hostRef = inject(ElementRef<HTMLElement>);

  @ViewChild('inputWrapper') private inputWrapperRef?: ElementRef<HTMLElement>;

  @Input() Entity: EntityInfo | null = null;
  @Input() AlternateBaseView: string | null = null;
  @Input() Enabled: boolean = true;
  @Input() ActivePrompt: string = '';
  @Input() ActiveExplanation: string = '';
  @Input() CurrentColumns: string[] | null = null;
  @Input() CurrentOrderBy: string | null = null;
  @Input() CurrentViewType: string | null = null;
  @Input() CurrentWhereClause: string | null = null;
  @Input() CurrentSmartFilterPrompt: string | null = null;

  @Output() PreviewGenerated = new EventEmitter<AiFilterPreviewGeneratedEvent>();
  @Output() PreviewCleared = new EventEmitter<void>();
  @Output() GeneratingChange = new EventEmitter<boolean>();

  public PromptText: string = '';
  public IsGenerating: boolean = false;
  public ErrorMessage: string | null = null;

  public HistoryOpen: boolean = false;
  public PromptHistory: string[] = [];
  public ActivePopoverIndex: number = -1;
  public PopoverStyle: Record<string, string> = {};

  public get SupportsSmartFilterPreview(): boolean {
    const provider = this.ProviderToUse as SmartFilterPreviewCapableProvider | null | undefined;
    return Boolean(this.Enabled && this.Entity && typeof provider?.PreviewSmartFilter === 'function');
  }

  /** Saved prompts filtered by the current input text. */
  public get FilteredHistory(): string[] {
    const query = this.PromptText.trim().toLowerCase();
    if (!query) {
      return this.PromptHistory;
    }
    return this.PromptHistory.filter((item) => item.toLowerCase().includes(query));
  }

  /** Context-aware starter suggestions derived from the entity's smart defaults and metadata across all 10 ViewTypes. */
  public get StarterSuggestions(): string[] {
    if (!this.Entity) {
      return [];
    }
    const defaults = ResolveSmartViewDefaults(this.Entity);
    const groupField = defaults.KanbanGroupByField || defaults.ChartCategoryField;
    const measureField = defaults.ChartMeasureField || defaults.PivotMeasureField;
    const suggestions: string[] = [];

    if (groupField && measureField) {
      suggestions.push(`Combo chart of ${measureField} by ${groupField}`);
      suggestions.push(`Kanban by ${groupField} with ${measureField} totals`);
    } else if (groupField) {
      suggestions.push(`Group as a kanban by ${groupField}`);
      suggestions.push(`Chart by ${groupField}`);
    }
    if (defaults.PivotRowField && defaults.PivotColumnField) {
      suggestions.push(`Pivot ${defaults.PivotRowField} by ${defaults.PivotColumnField} with heatmap`);
    } else if (defaults.PivotRowField) {
      suggestions.push(`Pivot by ${defaults.PivotRowField} with heatmap`);
    }
    suggestions.push('Sorted by newest');
    suggestions.push('Switch to magazine cards view');
    if (groupField) {
      suggestions.push(`Tag cloud of ${groupField}`);
    }

    const query = this.PromptText.trim().toLowerCase();
    const historyLower = new Set(this.PromptHistory.map((h) => h.toLowerCase()));
    return suggestions.filter(
      (s) => !historyLower.has(s.toLowerCase()) && (!query || s.toLowerCase().includes(query))
    );
  }

  /** Unified flat list of selectable popover options for keyboard navigation. */
  public get PopoverOptions(): PopoverOptionItem[] {
    const items: PopoverOptionItem[] = [];
    for (const prompt of this.FilteredHistory) {
      items.push({ Kind: 'history', Prompt: prompt });
    }
    for (const prompt of this.StarterSuggestions) {
      items.push({ Kind: 'suggestion', Prompt: prompt });
    }
    return items;
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['Entity']) {
      this.PromptText = '';
      this.ErrorMessage = null;
      this.HistoryOpen = false;
      this.ActivePopoverIndex = -1;
      this.loadPromptHistory();
    }
  }

  @HostListener('document:click', ['$event'])
  public OnDocumentClick(event: MouseEvent): void {
    if (!this.HistoryOpen) {
      return;
    }
    const target = event.target as Node | null;
    if (target && !this.hostRef.nativeElement.contains(target)) {
      this.HistoryOpen = false;
      this.ActivePopoverIndex = -1;
      this.cdr.markForCheck();
    }
  }

  @HostListener('window:resize')
  public OnWindowResize(): void {
    if (this.HistoryOpen) {
      this.updatePopoverPosition();
    }
  }

  public OnInputFocus(): void {
    if (this.IsGenerating) {
      return;
    }
    this.openHistoryPopover();
  }

  public OnToggleHistoryPopover(event: MouseEvent): void {
    event.stopPropagation();
    if (this.HistoryOpen) {
      this.HistoryOpen = false;
      this.ActivePopoverIndex = -1;
    } else {
      this.openHistoryPopover();
    }
    this.cdr.markForCheck();
  }

  public OnPromptInputChanged(): void {
    this.ActivePopoverIndex = -1;
    if (this.PromptText.trim().length === 0 && !this.CurrentWhereClause?.trim() && this.ActiveExplanation) {
      this.ErrorMessage = null;
      this.PreviewCleared.emit();
    }
    if (!this.HistoryOpen && this.PopoverOptions.length > 0) {
      this.openHistoryPopover();
    }
    this.cdr.markForCheck();
  }

  public OnInputKeydown(event: KeyboardEvent): void {
    const options = this.PopoverOptions;
    if (event.key === 'Escape') {
      if (this.HistoryOpen) {
        event.preventDefault();
        this.HistoryOpen = false;
        this.ActivePopoverIndex = -1;
        this.cdr.markForCheck();
      }
      return;
    }
    if (event.key === 'ArrowDown') {
      if (!this.HistoryOpen) {
        this.openHistoryPopover();
      }
      if (options.length > 0) {
        event.preventDefault();
        this.ActivePopoverIndex = (this.ActivePopoverIndex + 1) % options.length;
        this.cdr.markForCheck();
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      if (this.HistoryOpen && options.length > 0) {
        event.preventDefault();
        this.ActivePopoverIndex =
          this.ActivePopoverIndex <= 0 ? options.length - 1 : this.ActivePopoverIndex - 1;
        this.cdr.markForCheck();
      }
      return;
    }
    if (event.key === 'Enter' && this.HistoryOpen && this.ActivePopoverIndex >= 0 && this.ActivePopoverIndex < options.length) {
      event.preventDefault();
      this.OnSelectHistoryItem(options[this.ActivePopoverIndex].Prompt);
    }
  }

  public OnSelectHistoryItem(prompt: string): void {
    this.PromptText = prompt;
    this.HistoryOpen = false;
    this.ActivePopoverIndex = -1;
    this.cdr.markForCheck();
    void this.OnSubmitPrompt();
  }

  public OnDeleteHistoryItem(prompt: string, event: MouseEvent): void {
    event.stopPropagation();
    event.preventDefault();
    const lower = prompt.toLowerCase();
    this.PromptHistory = this.PromptHistory.filter((item) => item.toLowerCase() !== lower);
    this.ActivePopoverIndex = -1;
    this.persistPromptHistory();
    this.cdr.markForCheck();
  }

  public async OnSubmitPrompt(): Promise<void> {
    const trimmedPrompt = this.PromptText.trim();
    if (!this.Entity || !trimmedPrompt || this.IsGenerating) {
      return;
    }
    const previewProvider = this.ProviderToUse as SmartFilterPreviewCapableProvider | null | undefined;
    if (typeof previewProvider?.PreviewSmartFilter !== 'function') {
      this.ErrorMessage = 'Just Ask AI preview is unavailable on the current data provider.';
      this.cdr.markForCheck();
      return;
    }

    this.HistoryOpen = false;
    this.ActivePopoverIndex = -1;
    this.IsGenerating = true;
    this.ErrorMessage = null;
    this.GeneratingChange.emit(true);
    this.cdr.markForCheck();

    try {
      const visibleCols = Array.isArray(this.CurrentColumns)
        ? this.CurrentColumns.map((c) => c.trim()).filter((c) => c.length > 0)
        : [];
      const response = await previewProvider.PreviewSmartFilter({
        EntityName: this.Entity.Name,
        Prompt: trimmedPrompt,
        ...(this.AlternateBaseView?.trim() ? { AlternateBaseView: this.AlternateBaseView.trim() } : {}),
        ...(visibleCols.length > 0 ? { CurrentColumns: visibleCols } : {}),
        ...(this.CurrentOrderBy?.trim() ? { CurrentOrderBy: this.CurrentOrderBy.trim() } : {}),
        ...(this.CurrentViewType?.trim() ? { CurrentViewType: this.CurrentViewType.trim() } : {}),
        ...(this.CurrentWhereClause?.trim() ? { CurrentWhereClause: this.CurrentWhereClause.trim() } : {}),
        ...(this.CurrentSmartFilterPrompt?.trim() ? { CurrentSmartFilterPrompt: this.CurrentSmartFilterPrompt.trim() } : {}),
      });

      if (!response.Success) {
        this.ErrorMessage = response.ErrorMessage || 'Could not apply Just Ask request for this prompt.';
        return;
      }

      this.recordPromptInHistory(trimmedPrompt);
      // Clear input after a successful turn so follow-up conversational refinements start clean;
      // the active combined filter remains clearly displayed in the AI pill and explanation badge.
      this.PromptText = '';

      this.PreviewGenerated.emit({
        Prompt: trimmedPrompt,
        WhereClause: response.WhereClause ?? '',
        ...(typeof response.HasWhereClauseChange === 'boolean' ? { HasWhereClauseChange: response.HasWhereClauseChange } : {}),
        ...(response.SmartFilterPrompt?.trim() ? { SmartFilterPrompt: response.SmartFilterPrompt.trim() } : {}),
        ...(response.ClearFilter === true ? { ClearFilter: true } : {}),
        UserExplanation: response.UserExplanation ?? '',
        ...(response.OrderBy ? { OrderBy: response.OrderBy } : {}),
        ...(Array.isArray(response.Columns) && response.Columns.length > 0 ? { Columns: response.Columns } : {}),
        ...(Array.isArray(response.AddColumns) && response.AddColumns.length > 0 ? { AddColumns: response.AddColumns } : {}),
        ...(Array.isArray(response.RemoveColumns) && response.RemoveColumns.length > 0 ? { RemoveColumns: response.RemoveColumns } : {}),
        ...(response.ViewTypeName ? { ViewTypeName: response.ViewTypeName } : {}),
        ...(response.GroupByField ? { GroupByField: response.GroupByField } : {}),
        ...(response.ViewTypeConfigJson ? { ViewTypeConfigJson: response.ViewTypeConfigJson } : {}),
      });
    } catch (error) {
      this.ErrorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      this.IsGenerating = false;
      this.GeneratingChange.emit(false);
      this.cdr.markForCheck();
    }
  }

  public OnClearPreview(): void {
    this.PromptText = '';
    this.ErrorMessage = null;
    this.HistoryOpen = false;
    this.ActivePopoverIndex = -1;
    this.PreviewCleared.emit();
    this.cdr.markForCheck();
  }

  private openHistoryPopover(): void {
    this.loadPromptHistory();
    if (this.PopoverOptions.length === 0) {
      this.HistoryOpen = false;
      this.cdr.markForCheck();
      return;
    }
    this.HistoryOpen = true;
    this.updatePopoverPosition();
    this.cdr.markForCheck();
  }

  private updatePopoverPosition(): void {
    const el = this.inputWrapperRef?.nativeElement;
    if (!el || typeof el.getBoundingClientRect !== 'function') {
      return;
    }
    const rect = el.getBoundingClientRect();
    const width = Math.max(rect.width, POPOVER_MIN_WIDTH_PX);
    this.PopoverStyle = {
      top: `${Math.round(rect.bottom + POPOVER_OFFSET_PX)}px`,
      left: `${Math.round(rect.left)}px`,
      width: `${Math.round(width)}px`,
    };
  }

  private get historySettingKey(): string | null {
    return this.Entity?.ID ? `${PROMPT_HISTORY_SETTING_PREFIX}${this.Entity.ID}` : null;
  }

  private loadPromptHistory(): void {
    const key = this.historySettingKey;
    if (!key) {
      this.PromptHistory = [];
      return;
    }
    try {
      const raw = UserInfoEngine.Instance.GetSetting(key);
      if (!raw) {
        this.PromptHistory = [];
        return;
      }
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.PromptHistory = parsed
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .slice(0, MAX_PROMPT_HISTORY_ITEMS);
      } else {
        this.PromptHistory = [];
      }
    } catch {
      this.PromptHistory = [];
    }
  }

  private recordPromptInHistory(prompt: string): void {
    const trimmed = prompt.trim();
    if (!trimmed) {
      return;
    }
    const lower = trimmed.toLowerCase();
    const deduped = this.PromptHistory.filter((item) => item.toLowerCase() !== lower);
    this.PromptHistory = [trimmed, ...deduped].slice(0, MAX_PROMPT_HISTORY_ITEMS);
    this.persistPromptHistory();
  }

  private persistPromptHistory(): void {
    const key = this.historySettingKey;
    if (!key) {
      return;
    }
    try {
      UserInfoEngine.Instance.SetSettingDebounced(key, JSON.stringify(this.PromptHistory));
    } catch {
      // Non-fatal if UserInfoEngine is not initialized in isolated unit tests
    }
  }
}
