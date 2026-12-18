import { Component, Input, OnInit, OnDestroy, ChangeDetectorRef, EventEmitter, Output } from '@angular/core';
import {
  ResourceData,
  MJTemplateEntity,
  MJTemplateContentEntity,
  MJTemplateParamEntity,
} from '@memberjunction/core-entities';
import { GroupByUUID, RegisterClass, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import {
  BaseResourceComponent,
  FlushPendingUserJsonSetting,
  NavigationService,
  ReadUserJsonSetting,
  WriteUserJsonSettingDebounced,
} from '@memberjunction/ng-shared';
import { type IMetadataProvider, RunView, CompositeKey } from '@memberjunction/core';
import { FilterFieldConfig } from '@memberjunction/ng-ui-components';

type ComplianceFilterValue = '' | 'ready' | 'missing_unsubscribe';

interface TemplateParamRow {
  ID: string;
  TemplateID: string;
  Name: string;
  Type: MJTemplateParamEntity['Type'];
  IsRequired: boolean;
  DefaultValue: string | null;
}

interface TemplateCardData {
  Entity: MJTemplateEntity;
  ContentTypes: string[];
  LastUpdated: Date | null;
  CategoryName: string;
  HasUnsubscribeToken: boolean;
  HasPreferenceCenterToken: boolean;
  MergeVariables: string[];
  Params: TemplateParamRow[];
  SamplePreview: string;
}

interface TemplatePrefs {
  CategoryFilter?: string;
  ComplianceFilter?: ComplianceFilterValue;
}

const VALID_COMPLIANCE_FILTERS: ReadonlySet<string> = new Set<ComplianceFilterValue>([
  '',
  'ready',
  'missing_unsubscribe',
]);

const SAMPLE_MERGE_VALUES: Readonly<Record<string, string>> = {
  firstname: 'Alex',
  lastname: 'Rivera',
  fullname: 'Alex Rivera',
  name: 'Alex Rivera',
  email: 'alex.rivera@example.com',
  company: 'Acme Corp',
  unsubscribeurl: 'https://preferences.example.com/unsubscribe/sample',
  preferencecenterurl: 'https://preferences.example.com/manage/sample',
};

@RegisterClass(BaseResourceComponent, 'CommunicationTemplatesResource')
@Component({
  standalone: false,
  selector: 'mj-communication-templates-resource',
  template: `
    <mj-page-layout>
      <mj-page-header Title="Templates" Icon="fa-solid fa-file-lines" Subtitle="Manage reusable message templates and compliance readiness">
        <div actions>
          <button type="button" mjButton variant="primary" size="sm" (click)="AddNewTemplate()">
            <i class="fa-solid fa-plus"></i> <span class="action-btn-label">New Template</span>
          </button>
        </div>
        <div toolbar>
          <mj-page-search
            [Value]="SearchText"
            Placeholder="Search templates..."
            (ValueChange)="OnSearchValue($event)">
          </mj-page-search>
          <mj-filter-popover
            [ActiveCount]="ActiveFilterCount"
            [ShowClearAll]="ActiveFilterCount > 0"
            (ClearAllRequested)="ResetFilters()">
            <mj-filter-panel
              [Fields]="FilterFields"
              [Values]="FilterValues"
              (ValuesChange)="OnFilterValuesChange($event)"
              (Reset)="ResetFilters()">
            </mj-filter-panel>
          </mj-filter-popover>
        </div>
      </mj-page-header>

      <mj-page-body>
        @if (IsLoading) {
          <div class="loading-state">
            <mj-loading text="Loading templates..."></mj-loading>
          </div>
        } @else {
          @if (SelectedPreviewCard) {
            <div class="preview-panel">
              <div class="preview-panel-header">
                <div class="preview-title-group">
                  <div class="preview-icon">
                    <i class="fa-solid fa-file-lines"></i>
                  </div>
                  <div>
                    <div class="preview-name">{{ SelectedPreviewCard.Entity.Name }}</div>
                    <div class="preview-meta-line">
                      <span>{{ SelectedPreviewCard.CategoryName }}</span>
                      @for (ct of SelectedPreviewCard.ContentTypes; track ct) {
                        <span class="content-type-chip">
                          <i [class]="GetContentTypeIcon(ct)"></i> {{ ct }}
                        </span>
                      }
                    </div>
                  </div>
                </div>
                <div class="preview-header-actions">
                  <button type="button" mjButton variant="outline" size="sm" (click)="OpenTemplate(SelectedPreviewCard.Entity)">
                    <i class="fa-solid fa-pen-to-square"></i> Edit Record
                  </button>
                  <button type="button" mjButton variant="secondary" size="sm" (click)="OpenTestSendForTemplate(SelectedPreviewCard, $event)">
                    <i class="fa-solid fa-flask"></i> Send Test Email
                  </button>
                  <button type="button" mjButton variant="primary" size="sm" (click)="OnUseInNewMessage(SelectedPreviewCard.Entity.ID, $event)">
                    <i class="fa-solid fa-paper-plane"></i> Use in New Message →
                  </button>
                  <button type="button" mjButton variant="flat" size="sm" (click)="ClosePreview()">
                    <i class="fa-solid fa-xmark"></i> Close
                  </button>
                </div>
              </div>

              <div class="preview-panel-body">
                <div class="preview-pane">
                  <div class="preview-section-header">
                    <span>Sample Rendered Preview (Text-Safe)</span>
                    @if (SelectedPreviewCard.HasUnsubscribeToken) {
                      <span class="compliance-badge compliance-badge--ready">
                        <i class="fa-solid fa-circle-check"></i> Compliance tokens verified
                      </span>
                    } @else {
                      <span class="compliance-badge compliance-badge--warning">
                        <i class="fa-solid fa-triangle-exclamation"></i> Missing {{ '{{UnsubscribeUrl}}' }} (Transactional only)
                      </span>
                    }
                  </div>
                  <pre class="preview-rendered-text">{{ SelectedPreviewCard.SamplePreview }}</pre>
                </div>

                <div class="variables-pane">
                  <div class="preview-section-header">
                    <span>Extracted Merge Tokens ({{ SelectedPreviewCard.MergeVariables.length }})</span>
                  </div>
                  @if (SelectedPreviewCard.MergeVariables.length > 0) {
                    <div class="token-chip-list">
                      @for (variable of SelectedPreviewCard.MergeVariables; track variable) {
                        <span
                          class="variable-chip"
                          [class.variable-chip--compliance]="IsComplianceToken(variable)">
                          {{ FormatMergeToken(variable) }}
                        </span>
                      }
                    </div>
                  } @else {
                    <div class="muted-empty">No {{ '{{merge}}' }} tokens detected in content.</div>
                  }

                  <div class="preview-section-header preview-section-header--spaced">
                    <span>Configured Template Params ({{ SelectedPreviewCard.Params.length }})</span>
                  </div>
                  @if (SelectedPreviewCard.Params.length > 0) {
                    <div class="params-list">
                      @for (p of SelectedPreviewCard.Params; track p.ID) {
                        <div class="param-row">
                          <div class="param-name-col">
                            <span class="param-name">{{ p.Name }}</span>
                            @if (p.IsRequired) {
                              <span class="param-required">Required</span>
                            }
                          </div>
                          <div class="param-meta-col">
                            <span class="param-type">{{ p.Type }}</span>
                            @if (p.DefaultValue) {
                              <span class="param-default">= {{ p.DefaultValue }}</span>
                            }
                          </div>
                        </div>
                      }
                    </div>
                  } @else {
                    <div class="muted-empty">No explicit MJ: Template Params configured.</div>
                  }
                </div>
              </div>
            </div>
          }

          <div class="templates-grid">
            @for (card of FilteredTemplates; track card.Entity.ID) {
              <div
                class="template-card"
                [class.template-card--selected]="IsPreviewCardSelected(card)"
                (click)="OpenTemplate(card.Entity)">
                <div class="template-card-header">
                  <div class="template-icon">
                    <i class="fa-solid fa-file-lines"></i>
                  </div>
                  <div class="template-title-area">
                    <div class="template-name">{{ card.Entity.Name }}</div>
                    <div class="template-category">{{ card.CategoryName }}</div>
                  </div>
                </div>

                @if (card.Entity.Description) {
                  <div class="template-description">
                    {{ card.Entity.Description }}
                  </div>
                }

                <div class="template-compliance-row">
                  @if (card.HasUnsubscribeToken) {
                    <span class="compliance-badge compliance-badge--ready">
                      <i class="fa-solid fa-check"></i> Compliance tokens verified
                    </span>
                  } @else {
                    <span class="compliance-badge compliance-badge--warning">
                      <i class="fa-solid fa-triangle-exclamation"></i> Missing {{ '{{UnsubscribeUrl}}' }} (Transactional only)
                    </span>
                  }
                </div>

                <div class="template-meta">
                  <div class="template-content-types">
                    @for (ct of card.ContentTypes; track ct) {
                      <span class="content-type-chip">
                        <i [class]="GetContentTypeIcon(ct)"></i> {{ ct }}
                      </span>
                    }
                    @if (card.ContentTypes.length === 0) {
                      <span class="content-type-chip empty">
                        No content
                      </span>
                    }
                  </div>
                  @if (card.LastUpdated) {
                    <div class="template-updated">
                      Updated {{ card.LastUpdated | date:'mediumDate' }}
                    </div>
                  }
                </div>

                <div class="template-card-actions">
                  <button
                    type="button"
                    mjButton
                    variant="outline"
                    size="sm"
                    (click)="OnPreviewTemplate(card, $event)">
                    <i class="fa-solid fa-eye"></i> Preview &amp; Vars
                  </button>
                  <button
                    type="button"
                    mjButton
                    variant="primary"
                    size="sm"
                    (click)="OnUseInNewMessage(card.Entity.ID, $event)">
                    Use →
                  </button>
                </div>
              </div>
            }
            @if (FilteredTemplates.length === 0) {
              <mj-empty-state
                Variant="no-results"
                Icon="fa-solid fa-file-lines"
                Title="No templates found matching your criteria" />
            }
          </div>
        }

        <mj-comms-send-test-modal
          [Provider]="ProviderToUse"
          [Open]="ShowTestSendModal"
          [Title]="TestSendModalTitle"
          [InitialTemplateId]="TestSendTemplateId"
          [InitialTemplateDataJSON]="TestSendTemplateDataJSON"
          (Closed)="CloseTestSendModal()">
        </mj-comms-send-test-modal>
      </mj-page-body>
    </mj-page-layout>
  `,
  styles: [`
    .loading-state {
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 80px 0;
    }

    /* PREVIEW & VARIABLES PANEL */
    .preview-panel {
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-strong);
      border-radius: 12px;
      margin-bottom: 20px;
      overflow: hidden;
    }
    .preview-panel-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
      padding: 14px 18px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
    }
    .preview-title-group {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .preview-icon {
      width: 36px;
      height: 36px;
      border-radius: 8px;
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .preview-name {
      font-size: 15px;
      font-weight: 700;
      color: var(--mj-text-primary);
    }
    .preview-meta-line {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 12px;
      color: var(--mj-text-muted);
      margin-top: 2px;
    }
    .preview-header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .preview-panel-body {
      display: grid;
      grid-template-columns: minmax(0, 1.35fr) minmax(260px, 0.85fr);
      gap: 16px;
      padding: 16px 18px;
    }
    @media (max-width: 960px) {
      .preview-panel-body { grid-template-columns: 1fr; }
    }
    .preview-section-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 11.5px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      color: var(--mj-text-secondary);
      margin-bottom: 8px;
    }
    .preview-section-header--spaced {
      margin-top: 16px;
    }
    .preview-rendered-text {
      margin: 0;
      padding: 14px;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-primary);
      font-family: inherit;
      font-size: 12.5px;
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
      max-height: 260px;
      overflow-y: auto;
    }
    .token-chip-list {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .variable-chip {
      font-family: monospace;
      font-size: 11px;
      padding: 3px 7px;
      border-radius: 5px;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-primary);
    }
    .variable-chip--compliance {
      background: color-mix(in srgb, var(--mj-status-success) 12%, var(--mj-bg-surface));
      border-color: color-mix(in srgb, var(--mj-status-success) 40%, var(--mj-border-default));
      color: var(--mj-status-success-text);
    }
    .params-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 160px;
      overflow-y: auto;
    }
    .param-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface-card);
      font-size: 12px;
    }
    .param-name-col,
    .param-meta-col {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .param-name {
      font-weight: 600;
      color: var(--mj-text-primary);
    }
    .param-required {
      font-size: 10px;
      font-weight: 600;
      padding: 1px 6px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--mj-status-warning) 14%, var(--mj-bg-surface));
      color: var(--mj-status-warning-text);
    }
    .param-type {
      font-size: 11px;
      color: var(--mj-text-muted);
    }
    .param-default {
      font-family: monospace;
      font-size: 11px;
      color: var(--mj-text-secondary);
    }
    .muted-empty {
      font-size: 12px;
      color: var(--mj-text-muted);
      font-style: italic;
    }

    /* GRID */
    .templates-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(330px, 1fr));
      gap: 16px;
    }

    .template-card {
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-default);
      border-radius: 12px;
      padding: 18px;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 10px;
      transition: all 0.15s ease;
    }
    .template-card:hover {
      box-shadow: 0 2px 8px var(--mj-shadow-md);
      border-color: var(--mj-border-strong);
    }
    .template-card--selected {
      border-color: var(--mj-brand-primary);
      box-shadow: 0 0 0 2px color-mix(in srgb, var(--mj-brand-primary) 18%, transparent);
    }

    .template-card-header {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .template-icon {
      width: 40px;
      height: 40px;
      border-radius: 8px;
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 16px;
      flex-shrink: 0;
    }
    .template-title-area { flex: 1; min-width: 0; }
    .template-name {
      font-size: 14px;
      font-weight: 700;
      color: var(--mj-text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .template-category {
      font-size: 11px;
      color: var(--mj-text-muted);
      margin-top: 2px;
    }

    .template-description {
      font-size: 12px;
      color: var(--mj-text-muted);
      line-height: 1.5;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .template-compliance-row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .compliance-badge {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 500;
      border: 1px solid var(--mj-border-subtle);
    }
    .compliance-badge--ready {
      background: color-mix(in srgb, var(--mj-status-success) 12%, var(--mj-bg-surface));
      border-color: color-mix(in srgb, var(--mj-status-success) 38%, var(--mj-border-default));
      color: var(--mj-status-success-text);
    }
    .compliance-badge--warning {
      background: color-mix(in srgb, var(--mj-status-warning) 12%, var(--mj-bg-surface));
      border-color: color-mix(in srgb, var(--mj-status-warning) 42%, var(--mj-border-default));
      color: var(--mj-status-warning-text);
    }

    .template-meta {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .template-content-types {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .content-type-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 8px;
      border-radius: 10px;
      font-size: 10px;
      font-weight: 500;
      background: var(--mj-bg-surface);
      color: var(--mj-text-muted);
      border: 1px solid var(--mj-border-subtle);
    }
    .content-type-chip.empty {
      font-style: italic;
    }
    .template-updated {
      font-size: 10px;
      color: var(--mj-text-muted);
      white-space: nowrap;
    }

    .template-card-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      padding-top: 8px;
      margin-top: auto;
      border-top: 1px solid var(--mj-border-subtle);
    }

    mj-empty-state { grid-column: 1 / -1; }
  `],
})
export class CommunicationTemplatesResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
  @Input() public override Provider: IMetadataProvider | null = null;
  private static readonly PREFS_SETTING = 'mj.communication.templates.prefs.v1';

  /** Emits the selected template ID when the user clicks "Use →" or "Use in New Message →". */
  @Output() UseInNewMessageRequested = new EventEmitter<string>();

  public AllTemplates: TemplateCardData[] = [];
  /** @deprecated Use {@link AllTemplates}. */
  public get allTemplates(): TemplateCardData[] { return this.AllTemplates; }
  /** @deprecated Use {@link AllTemplates}. */
  public set allTemplates(value: TemplateCardData[]) { this.AllTemplates = value; }

  public FilteredTemplates: TemplateCardData[] = [];
  /** @deprecated Use {@link FilteredTemplates}. */
  public get filteredTemplates(): TemplateCardData[] { return this.FilteredTemplates; }
  /** @deprecated Use {@link FilteredTemplates}. */
  public set filteredTemplates(value: TemplateCardData[]) { this.FilteredTemplates = value; }

  public Categories: string[] = [];
  /** @deprecated Use {@link Categories}. */
  public get categories(): string[] { return this.Categories; }
  /** @deprecated Use {@link Categories}. */
  public set categories(value: string[]) { this.Categories = value; }

  public CategoryFilter = '';
  /** @deprecated Use {@link CategoryFilter}. */
  public get categoryFilter(): string { return this.CategoryFilter; }
  /** @deprecated Use {@link CategoryFilter}. */
  public set categoryFilter(value: string) { this.CategoryFilter = value; }

  public ComplianceFilter: ComplianceFilterValue = '';
  public SelectedPreviewCard: TemplateCardData | null = null;

  public IsLoading = false;
  /** @deprecated Use {@link IsLoading}. */
  public get isLoading(): boolean { return this.IsLoading; }
  /** @deprecated Use {@link IsLoading}. */
  public set isLoading(value: boolean) { this.IsLoading = value; }

  private searchTerm = '';

  /** The current free-text search applied to the template list (read-only, for agent context). */
  public get SearchText(): string {
    return this.searchTerm;
  }

  constructor(
    private cdr: ChangeDetectorRef,
    private navService: NavigationService,
  ) {
    super();
  }

  override async ngOnInit(): Promise<void> {
    super.ngOnInit();
    this.restorePreferences();
    this.applyQueryParams(this.GetQueryParams());
    await this.LoadData();
    this.NotifyLoadComplete();
  }

  override ngOnDestroy(): void {
    void FlushPendingUserJsonSetting(CommunicationTemplatesResourceComponent.PREFS_SETTING);
    super.ngOnDestroy();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    this.applyQueryParams(params);
    this.applyFilter(false);
  }

  public async LoadData(): Promise<void> {
    try {
      this.IsLoading = true;
      this.cdr.detectChanges();

      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const [templatesResult, contentsResult, paramsResult] = await rv.RunViews([
        { EntityName: 'MJ: Templates', OrderBy: 'Name ASC', ResultType: 'entity_object' },
        { EntityName: 'MJ: Template Contents', OrderBy: 'Priority ASC', ResultType: 'entity_object' },
        {
          EntityName: 'MJ: Template Params',
          OrderBy: 'Name ASC',
          Fields: ['ID', 'TemplateID', 'Name', 'Type', 'IsRequired', 'DefaultValue'],
          ResultType: 'simple',
        },
      ]);

      if (templatesResult.Success) {
        const templates = (templatesResult.Results ?? []) as MJTemplateEntity[];
        const contents = (contentsResult.Success ? contentsResult.Results ?? [] : []) as MJTemplateContentEntity[];
        const params = (paramsResult.Success ? paramsResult.Results ?? [] : []) as TemplateParamRow[];
        this.populateTemplateCards(templates, contents, params);
      }
    } catch (error) {
      console.error('Error loading templates:', error);
    } finally {
      this.IsLoading = false;
      this.cdr.detectChanges();
    }
  }
  /** @deprecated Use {@link LoadData}. */
  public async loadData(): Promise<void> { return this.LoadData(); }

  public GetCategoryCount(category: string): number {
    return this.AllTemplates.filter((t) => t.CategoryName === category).length;
  }
  /** @deprecated Use {@link GetCategoryCount}. */
  public getCategoryCount(category: string): number { return this.GetCategoryCount(category); }

  public OnSearchValue(value: string): void {
    this.searchTerm = (value ?? '').toLowerCase();
    this.applyFilter();
  }
  /** @deprecated Use {@link OnSearchValue}. */
  public onSearchValue(value: string): void { return this.OnSearchValue(value); }

  public OnCategoryFilter(category: string): void {
    this.CategoryFilter = category;
    this.applyFilter();
  }
  /** @deprecated Use {@link OnCategoryFilter}. */
  public onCategoryFilter(category: string): void { return this.OnCategoryFilter(category); }

  public OnComplianceFilter(value: ComplianceFilterValue): void {
    this.ComplianceFilter = VALID_COMPLIANCE_FILTERS.has(value) ? value : '';
    this.applyFilter();
  }

  public get FilterFields(): FilterFieldConfig[] {
    return [
      {
        key: 'category',
        type: 'chips',
        label: 'Category',
        chipOptions: [
          { text: 'All', value: '' },
          ...this.Categories.map((c) => ({ text: c, value: c })),
        ],
      },
      {
        key: 'compliance',
        type: 'chips',
        label: 'Compliance Readiness',
        chipOptions: [
          { text: 'All', value: '' },
          { text: 'Marketing Ready', value: 'ready' },
          { text: 'Missing Unsubscribe Token', value: 'missing_unsubscribe' },
        ],
      },
    ];
  }
  /** @deprecated Use {@link FilterFields}. */
  public get filterFields(): FilterFieldConfig[] { return this.FilterFields; }

  public get FilterValues(): Record<string, unknown> {
    return {
      category: this.CategoryFilter,
      compliance: this.ComplianceFilter,
    };
  }
  /** @deprecated Use {@link FilterValues}. */
  public get filterValues(): Record<string, unknown> { return this.FilterValues; }

  public get ActiveFilterCount(): number {
    return (this.CategoryFilter ? 1 : 0) + (this.ComplianceFilter ? 1 : 0);
  }

  public OnFilterValuesChange(values: Record<string, unknown>): void {
    this.CategoryFilter = typeof values['category'] === 'string' ? values['category'] : '';
    const rawCompliance = typeof values['compliance'] === 'string' ? values['compliance'] : '';
    this.ComplianceFilter = VALID_COMPLIANCE_FILTERS.has(rawCompliance)
      ? (rawCompliance as ComplianceFilterValue)
      : '';
    this.applyFilter();
  }
  /** @deprecated Use {@link OnFilterValuesChange}. */
  public onFilterValuesChange(values: Record<string, unknown>): void { return this.OnFilterValuesChange(values); }

  public ResetFilters(): void {
    this.CategoryFilter = '';
    this.ComplianceFilter = '';
    this.applyFilter();
  }
  /** @deprecated Use {@link ResetFilters}. */
  public resetFilters(): void { return this.ResetFilters(); }

  public OnPreviewTemplate(card: TemplateCardData, event?: Event): void {
    event?.stopPropagation();
    this.SelectedPreviewCard = card;
    this.cdr.detectChanges();
  }

  public ClosePreview(): void {
    this.SelectedPreviewCard = null;
    this.cdr.detectChanges();
  }

  public IsPreviewCardSelected(card: TemplateCardData): boolean {
    return !!this.SelectedPreviewCard && UUIDsEqual(this.SelectedPreviewCard.Entity.ID, card.Entity.ID);
  }

  public OnUseInNewMessage(templateId: string, event?: Event): void {
    event?.stopPropagation();
    this.UseInNewMessageRequested.emit(templateId);
  }

  public IsComplianceToken(variable: string): boolean {
    const normalized = variable.toLowerCase();
    return normalized === 'unsubscribeurl' || normalized === 'preferencecenterurl';
  }

  public FormatMergeToken(name: string): string {
    return '{{' + name + '}}';
  }

  public OpenTemplate(template: MJTemplateEntity): void {
    this.navService.OpenEntityRecord('MJ: Templates', template.PrimaryKey);
  }
  /** @deprecated Use {@link OpenTemplate}. */
  public openTemplate(template: MJTemplateEntity): void { return this.OpenTemplate(template); }

  public AddNewTemplate(): void {
    this.navService.OpenEntityRecord('MJ: Templates', new CompositeKey());
  }
  /** @deprecated Use {@link AddNewTemplate}. */
  public addNewTemplate(): void { return this.AddNewTemplate(); }

  public GetContentTypeIcon(type: string): string {
    const t = type.toLowerCase();
    if (t.includes('html')) return 'fa-solid fa-code';
    if (t.includes('text') || t.includes('plain')) return 'fa-solid fa-align-left';
    if (t.includes('sms')) return 'fa-solid fa-comment-sms';
    return 'fa-solid fa-file';
  }
  /** @deprecated Use {@link GetContentTypeIcon}. */
  public getContentTypeIcon(type: string): string { return this.GetContentTypeIcon(type); }

  async GetResourceDisplayName(_data: ResourceData): Promise<string> { return 'Templates'; }
  async GetResourceIconClass(_data: ResourceData): Promise<string> { return 'fa-solid fa-file-lines'; }

  // -----------------------------------------------------------------
  // Internals
  // -----------------------------------------------------------------

  private restorePreferences(): void {
    const prefs = ReadUserJsonSetting<TemplatePrefs>(
      CommunicationTemplatesResourceComponent.PREFS_SETTING,
      {},
      (raw) => {
        const cat = raw['CategoryFilter'];
        const comp = raw['ComplianceFilter'];
        return {
          CategoryFilter: typeof cat === 'string' ? cat : undefined,
          ComplianceFilter: typeof comp === 'string' && VALID_COMPLIANCE_FILTERS.has(comp)
            ? (comp as ComplianceFilterValue)
            : undefined,
        };
      },
    );
    if (prefs.CategoryFilter !== undefined) this.CategoryFilter = prefs.CategoryFilter;
    if (prefs.ComplianceFilter !== undefined) this.ComplianceFilter = prefs.ComplianceFilter;
  }

  private applyQueryParams(params: Record<string, string>): void {
    if ('category' in params) this.CategoryFilter = params['category'] ?? '';
    if ('q' in params) this.searchTerm = (params['q'] ?? '').toLowerCase();
    if ('compliance' in params) {
      const raw = params['compliance'] ?? '';
      this.ComplianceFilter = VALID_COMPLIANCE_FILTERS.has(raw) ? (raw as ComplianceFilterValue) : '';
    }
  }

  private populateTemplateCards(
    templates: MJTemplateEntity[],
    contents: MJTemplateContentEntity[],
    params: TemplateParamRow[],
  ): void {
    const contentsByTemplate: UUIDMap<MJTemplateContentEntity[]> = GroupByUUID(contents, (c) => c.TemplateID);
    const paramsByTemplate: UUIDMap<TemplateParamRow[]> = GroupByUUID(params, (p) => p.TemplateID);
    this.AllTemplates = templates.map((t) =>
      this.buildTemplateCard(t, contentsByTemplate.Get(t.ID) ?? [], paramsByTemplate.Get(t.ID) ?? []),
    );
    this.Categories = this.extractCategories(this.AllTemplates);
    this.applyFilter();
  }

  private buildTemplateCard(
    template: MJTemplateEntity,
    templateContents: MJTemplateContentEntity[],
    templateParams: TemplateParamRow[],
  ): TemplateCardData {
    const contentTypes = [...new Set(templateContents.map((c) => (c.Type && c.Type.trim().length > 0 ? c.Type : 'Text')))];
    const combinedText = templateContents.map((c) => c.TemplateText ?? '').join('\n');
    const primaryText = templateContents.find((c) => (c.TemplateText ?? '').trim().length > 0)?.TemplateText ?? '';

    return {
      Entity: template,
      ContentTypes: contentTypes,
      LastUpdated: template.__mj_UpdatedAt ?? null,
      CategoryName: template.Category || 'Uncategorized',
      HasUnsubscribeToken: /\{\{\s*UnsubscribeUrl\s*\}\}/i.test(combinedText),
      HasPreferenceCenterToken: /\{\{\s*PreferenceCenterUrl\s*\}\}/i.test(combinedText),
      MergeVariables: this.extractMergeVariables(combinedText),
      Params: templateParams,
      SamplePreview: primaryText ? this.renderSafeSamplePreview(primaryText) : '(No content configured for this template)',
    };
  }

  private extractMergeVariables(text: string): string[] {
    const found = new Set<string>();
    const tokenRegex = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
    let match: RegExpExecArray | null;
    while ((match = tokenRegex.exec(text)) !== null) {
      found.add(match[1]);
    }
    return Array.from(found).sort();
  }

  private renderSafeSamplePreview(templateText: string): string {
    const plain = templateText
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n\n')
      .replace(/<[^>]+>/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return plain.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_full, token: string) => {
      const sample = SAMPLE_MERGE_VALUES[token.toLowerCase()];
      return sample ?? `[${token}]`;
    });
  }

  public ShowTestSendModal = false;
  public TestSendTemplateId: string | null = null;
  public TestSendTemplateDataJSON = '';
  public TestSendModalTitle = 'Send Test Email';

  public OpenTestSendForTemplate(card: TemplateCardData, event: Event): void {
    event.stopPropagation();
    const sampleObj: Record<string, string> = {};
    for (const token of card.MergeVariables) {
      const sample = SAMPLE_MERGE_VALUES[token.toLowerCase()];
      sampleObj[token] = sample ?? `Sample ${token}`;
    }
    if (Object.keys(sampleObj).length === 0) {
      sampleObj['FirstName'] = 'Alex';
    }
    this.TestSendTemplateId = card.Entity.ID;
    this.TestSendTemplateDataJSON = JSON.stringify(sampleObj, null, 2);
    this.TestSendModalTitle = `Send Test Email — ${card.Entity.Name}`;
    this.ShowTestSendModal = true;
    this.cdr.detectChanges();
  }

  public CloseTestSendModal(): void {
    this.ShowTestSendModal = false;
    this.cdr.detectChanges();
  }

  private extractCategories(cards: TemplateCardData[]): string[] {
    return Array.from(new Set(cards.map((c) => c.CategoryName))).sort();
  }

  private applyFilter(syncUrl = true): void {
    if (syncUrl) {
      WriteUserJsonSettingDebounced(CommunicationTemplatesResourceComponent.PREFS_SETTING, {
        CategoryFilter: this.CategoryFilter,
        ComplianceFilter: this.ComplianceFilter,
      });
      this.UpdateQueryParams({
        category: this.CategoryFilter || null,
        compliance: this.ComplianceFilter || null,
        q: this.searchTerm || null,
      });
    }

    let filtered = this.AllTemplates;
    if (this.CategoryFilter) {
      filtered = filtered.filter((t) => t.CategoryName === this.CategoryFilter);
    }
    if (this.ComplianceFilter === 'ready') {
      filtered = filtered.filter((t) => t.HasUnsubscribeToken);
    } else if (this.ComplianceFilter === 'missing_unsubscribe') {
      filtered = filtered.filter((t) => !t.HasUnsubscribeToken);
    }
    if (this.searchTerm) {
      filtered = filtered.filter((t) =>
        t.Entity.Name?.toLowerCase().includes(this.searchTerm)
        || t.Entity.Description?.toLowerCase().includes(this.searchTerm)
        || t.CategoryName.toLowerCase().includes(this.searchTerm),
      );
    }

    this.FilteredTemplates = filtered;
    this.cdr.detectChanges();
  }
}
