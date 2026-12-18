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
import {
  BuildSampleMergeDataJson,
  ExtractMergeVariables,
  FormatMergeToken,
  IsComplianceMergeToken,
  RenderSafeSamplePreview,
} from './comms-template-test.helpers';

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

@RegisterClass(BaseResourceComponent, 'CommunicationTemplatesResource')
@Component({
  standalone: false,
  selector: 'mj-communication-templates-resource',
  templateUrl: './communication-templates-resource.component.html',
  styleUrls: ['./communication-templates-resource.component.css'],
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
    return IsComplianceMergeToken(variable);
  }

  public FormatMergeToken(name: string): string {
    return FormatMergeToken(name);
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
      MergeVariables: ExtractMergeVariables(combinedText),
      Params: templateParams,
      SamplePreview: primaryText ? RenderSafeSamplePreview(primaryText) : '(No content configured for this template)',
    };
  }

  public ShowTestSendModal = false;
  public TestSendTemplateId: string | null = null;
  public TestSendTemplateDataJSON = '';
  public TestSendModalTitle = 'Send Test Email';

  public OpenTestSendForTemplate(card: TemplateCardData, event: Event): void {
    event.stopPropagation();
    this.TestSendTemplateId = card.Entity.ID;
    this.TestSendTemplateDataJSON = BuildSampleMergeDataJson(card.MergeVariables);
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
