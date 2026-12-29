import { Component, ChangeDetectorRef, AfterViewInit, OnDestroy } from '@angular/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseDashboardPart } from './base-dashboard-part';
import { PanelConfig } from '../models/dashboard-types';
import { EntityInfo, IMetadataProvider, PropertyValue } from '@memberjunction/core';
import { MJUserViewEntityExtended, UserViewEngine } from '@memberjunction/core-entities';
import { EntityViewerConfig, RecordSelectedEvent, RecordOpenedEvent, ViewRelatedRecordNavigation } from '@memberjunction/ng-entity-viewer';
import { type DashboardProperty, PartInputProblemMessage, PartInputResolution, RECORD_SELECTED_EVENT } from '../models/dashboard-properties';
import { ViewPartInterface } from '../models/dashboard-part-interfaces';

/**
 * Runtime renderer for View dashboard parts.
 * Displays entity data using mj-entity-viewer with grid, cards, or timeline layout.
 */
@RegisterClass(BaseDashboardPart, 'ViewPanelRenderer')
@Component({
  standalone: false,
    selector: 'mj-view-part',
    template: `
        <div class="view-part" [class.loading]="IsLoading" [class.error]="ErrorMessage">
          <!-- Loading state -->
          @if (IsLoading) {
            <div class="loading-state">
              <mj-loading text="Loading view..."></mj-loading>
            </div>
          }
        
          <!-- Error state -->
          @if (ErrorMessage && !IsLoading) {
            <mj-empty-state
              class="part-placeholder"
              Variant="error"
              Icon="fa-solid fa-triangle-exclamation"
              Title="Couldn't load view"
              [Message]="ErrorMessage"
              Size="compact" />
          }

          <!-- No view configured -->
          @if (!IsLoading && !ErrorMessage && !hasView) {
            <mj-empty-state
              class="part-placeholder"
              Icon="fa-solid fa-table"
              Title="No View Selected"
              Message="Use Edit part to choose a view."
              Size="compact" />
          }
        
          @if (HasActiveSelection && !IsLoading && !ErrorMessage) {
            <div class="part-selection-bar">
              <button type="button" class="part-clear-selection" (click)="ClearSelection()">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i> Clear selection
              </button>
            </div>
          }

          <!-- Entity Viewer -->
          @if (!IsLoading && !ErrorMessage && hasView && entityInfo) {
            <mj-entity-viewer
              [Provider]="Provider"
              [Entity]="entityInfo"
              [ViewEntity]="viewEntity"
              [ViewTypeID]="ViewTypeID"
              [Config]="ViewerConfig"
              [ExtraFilter]="ResolvedExtraFilter"
              [Properties]="ViewPropertyValues"
              (RecordSelected)="onRecordSelected($event)"
              (RecordOpened)="onRecordOpened($event)"
              (OpenRelatedRecordRequested)="onOpenRelatedRecordRequested($event)">
            </mj-entity-viewer>
          }
        </div>
        `,
    styles: [`
        :host {
            display: block;
            width: 100%;
            height: 100%;
        }

        .view-part {
            width: 100%;
            height: 100%;
            display: flex;
            flex-direction: column;
            background: var(--mj-bg-surface);
        }

        .loading-state {
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            height: 100%;
            color: var(--mj-text-secondary);
            text-align: center;
            padding: 24px;
        }

        .part-placeholder {
            height: 100%;
        }

        mj-entity-viewer {
            flex: 1;
            min-height: 0;
        }

        .part-selection-bar {
            display: flex;
            justify-content: flex-end;
            padding: 4px 8px;
            border-bottom: 1px solid var(--mj-border-subtle);
        }

        .part-clear-selection {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 2px 10px;
            border: 1px solid var(--mj-border-default);
            border-radius: 12px;
            background: var(--mj-bg-surface);
            color: var(--mj-text-secondary);
            font-size: 12px;
            cursor: pointer;
        }

        .part-clear-selection:hover {
            background: var(--mj-bg-surface-hover);
            color: var(--mj-text-primary);
        }
    `]
})
export class ViewPartComponent extends BaseDashboardPart implements AfterViewInit, OnDestroy {
    public HasView = false;

    /** @deprecated Use {@link HasView}. */
    public get hasView() {
      return this.HasView;
    }
    /** @deprecated Use {@link HasView}. */
    public set hasView(value) {
      this.HasView = value;
    }
    public ViewEntity: MJUserViewEntityExtended | null = null;

    /** @deprecated Use {@link ViewEntity}. */
    public get viewEntity(): MJUserViewEntityExtended | null {
      return this.ViewEntity;
    }
    /** @deprecated Use {@link ViewEntity}. */
    public set viewEntity(value: MJUserViewEntityExtended | null) {
      this.ViewEntity = value;
    }
    public EntityInfo: EntityInfo | null = null;

    /** @deprecated Use {@link EntityInfo}. */
    public get entityInfo(): EntityInfo | null {
      return this.EntityInfo;
    }
    /** @deprecated Use {@link EntityInfo}. */
    public set entityInfo(value: EntityInfo | null) {
      this.EntityInfo = value;
    }

    /**
     * Values for the view's properties from the part's input mappings, passed to the entity viewer's
     * `Properties`. Null when the part has no mappings: the view runs exactly as before.
     */
    public ViewPropertyValues: Record<string, PropertyValue> | null = null;

    /** Default embedded chrome so dashboard cards maximize visualization space without redundant search/GUID-chip bars. */
    private static readonly defaultEmbeddedViewerConfig: EntityViewerConfig = {
        chrome: 'embedded',
        showFilter: false,
        showViewModeToggle: false,
        showRecordCount: false,
        showPropertyChips: false,
        showPagination: false,
        gridShowDensitySelector: false,
        gridShowBulkActionBar: false,
        enableMultiSelect: false,
        pageSize: 50,
    };

    /** Viewer chrome configuration passed to `<mj-entity-viewer>`. Uses compact chrome without grid toolbar when `config.compact === true`. */
    public ViewerConfig: EntityViewerConfig = { ...ViewPartComponent.defaultEmbeddedViewerConfig };

    /** Optional ViewTypeID override from dashboard part config (supports all 13 ViewTypes). */
    public ViewTypeID: string | null = null;

    /** Optional dynamic ExtraFilter with `@Property` placeholders resolved from bound record properties. */
    public ResolvedExtraFilter: string | undefined = undefined;

    /** True while the part shows a problem with its mappings rather than a load error. */
    private showingInputProblem = false;

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    ngAfterViewInit(): void {
        if (this.Panel) {
            this.loadContent();
        }
    }

    public async loadContent(): Promise<void> {
        const config = this.getConfig<PanelConfig>();
        const viewId = config?.['viewId'] as string | undefined;
        const entityName = config?.['entityName'] as string | undefined;
        this.ViewTypeID = (config?.['viewTypeId'] as string | undefined) ?? null;

        if (!viewId && !entityName) {
            this.HasView = false;
            this.cdr.detectChanges();
            return;
        }

        this.setLoading(true);

        try {
            const p = this.ProviderToUse;

            if (viewId) {
                // Check provider-scoped UserViewEngine cache first to avoid redundant per-panel Load() roundtrips
                let viewEntity = await this.tryLoadViewFromEngine(p, viewId);
                if (!viewEntity) {
                    // Cache miss (e.g., freshly created view not yet in UserViewEngine) — fall back to direct Load
                    const loadedEntity = await p.GetEntityObject<MJUserViewEntityExtended>('MJ: User Views', p.CurrentUser);
                    const loaded = await loadedEntity.Load(viewId);
                    if (!loaded) {
                        throw new Error('View not found');
                    }
                    viewEntity = loadedEntity;
                }
                this.ViewEntity = viewEntity; // IMPORTANT - only set this.ViewEntity AFTER we have it loaded in the above

                // Get entity info from the view - prefer ViewEntityInfo if available (set by MJUserViewEntityExtended.Load)
                // Fall back to looking up by Entity name (virtual field) or EntityID
                if (viewEntity.ViewEntityInfo) {
                    this.EntityInfo = viewEntity.ViewEntityInfo;
                } else if (viewEntity.Entity) {
                    this.EntityInfo = p.EntityByName(viewEntity!.Entity) || null;
                } else if (viewEntity.EntityID) {
                    // Last resort: look up by EntityID
                    this.EntityInfo = p.Entities.find(e => UUIDsEqual(e.ID, viewEntity!.EntityID)) || null;
                }

                if (!this.EntityInfo) {
                    throw new Error(`Could not determine entity for view "${this.ViewEntity.Name}" (ID: ${viewId})`);
                }
            } else if (entityName) {
                // Create dynamic view for entity (no saved view)
                this.EntityInfo = p.EntityByName(entityName) || null;

                if (!this.EntityInfo) {
                    throw new Error(`Entity "${entityName}" not found`);
                }

                // No viewEntity means the entity-viewer will show all records
                this.ViewEntity = null;
            }

            if (!this.applyViewInputs()) return;
            this.ViewerConfig = config?.['compact'] === true
                ? {
                    ...ViewPartComponent.defaultEmbeddedViewerConfig,
                    gridShowToolbar: false,
                }
                : { ...ViewPartComponent.defaultEmbeddedViewerConfig };
            this.HasView = true;
            this.setLoading(false);
        } catch (error) {
            this.showingInputProblem = false;
            this.setError(error instanceof Error ? error.message : 'Failed to load view');
        }
    }

    /**
     * Attempts to resolve a saved view from the provider-scoped UserViewEngine cache before
     * issuing an individual entity.Load() roundtrip. Returns null on cache miss or failure.
     */
    private async tryLoadViewFromEngine(
        provider: IMetadataProvider,
        viewId: string
    ): Promise<MJUserViewEntityExtended | null> {
        try {
            const engine = UserViewEngine.GetProviderInstance<UserViewEngine>(provider, UserViewEngine) as UserViewEngine;
            await engine.Config(false, provider.CurrentUser, provider);
            return engine.AllViews.find(v => UUIDsEqual(v.ID, viewId)) ?? null;
        } catch {
            return null;
        }
    }

    /**
     * Works out the view's property values from the part's mappings. Returns false, showing why, when a
     * mapping is broken (a view property renamed since) or a required input has no value.
     */
    private applyViewInputs(): boolean {
        const filterRes = this.interpolateExtraFilter();
        if (!filterRes.Ok) {
            this.ResolvedExtraFilter = undefined;
            this.showingInputProblem = true;
            this.setError(filterRes.Error);
            return false;
        }
        this.ResolvedExtraFilter = filterRes.Filter;
        const resolution = this.UpdateInputs(ViewPartInterface(this.ViewEntity, this.EntityInfo).Inputs);
        return this.showInputs(resolution);
    }

    protected override OnPropertyContextChanged(): void {
        const prevFilter = this.ResolvedExtraFilter;
        const filterRes = this.interpolateExtraFilter();
        if (!filterRes.Ok) {
            this.ResolvedExtraFilter = undefined;
            this.showingInputProblem = true;
            this.setError(filterRes.Error);
            this.cdr.markForCheck();
            return;
        }
        this.ResolvedExtraFilter = filterRes.Filter;
        super.OnPropertyContextChanged();
        if (this.ResolvedExtraFilter !== prevFilter && this.HasView) {
            this.cdr.markForCheck();
        }
    }

    private interpolateExtraFilter(): SafeExtraFilterResult {
        const raw = this.getConfig<PanelConfig>()?.['extraFilter'];
        if (typeof raw !== 'string' || raw.trim().length === 0) {
            return { Ok: true, Filter: undefined };
        }
        return InterpolateSafeExtraFilter(
            raw,
            this.PropertyContext?.Properties ?? [],
            this.PropertyContext?.Values ?? {},
        );
    }

    /** Shows the inputs' problem, or takes their values. Returns false when the part stops. */
    private showInputs(resolution: PartInputResolution | null): boolean {
        const problem = PartInputProblemMessage(resolution);
        this.showingInputProblem = problem !== null;
        if (problem) {
            this.setError(problem);
            return false;
        }
        this.ViewPropertyValues = resolution ? { ...resolution.Values } : null;
        return true;
    }

    /** New input values: the entity viewer reruns the view with them; no reload of the view itself. */
    protected override ApplyInputs(resolution: PartInputResolution | null): void {
        if (this.ErrorMessage && !this.showingInputProblem) return; // a load error stays until the next load
        if (this.showInputs(resolution)) {
            this.ErrorMessage = null;
            this.HasView = !!this.EntityInfo;
            this.cdr.detectChanges();
        }
    }

    public OnRecordSelected(event: RecordSelectedEvent): void {
        // Emit data change event with selected record
        this.emitDataChanged({
            type: 'record-selected',
            record: event.record,
            primaryKey: event.record?.PrimaryKey
        });
        // RecordSelected: the selected record's fields, for the dashboard's wires and the host
        this.EmitPartEvent(RECORD_SELECTED_EVENT, event.record ? { ...event.record } : null);
    }

    /** @deprecated Use {@link OnRecordSelected}. */
    public onRecordSelected(event: RecordSelectedEvent): void {
      return this.OnRecordSelected(event);
    }

    public OnRecordOpened(event: RecordOpenedEvent): void {
        // Emit data change event for record open (for any listeners that need it)
        this.emitDataChanged({
            type: 'record-opened',
            record: event.record,
            primaryKey: event.record?.PrimaryKey
        });

        // Request navigation to open the record
        if (event.entity && event.compositeKey) {
            this.RequestOpenEntityRecord(
                event.entity.Name,
                event.compositeKey.ToURLSegment(),
                'view',
                false
            );
        }
    }

    /** @deprecated Use {@link OnRecordOpened}. */
    public onRecordOpened(event: RecordOpenedEvent): void {
      return this.OnRecordOpened(event);
    }

    /**
     * Handle a plug-in renderer's request (bubbled up via the inner entity-viewer) to open a
     * *related* record on a (possibly different) entity — e.g. a grid foreign-key drill-through.
     * Requests navigation through the dashboard-part routing contract.
     *
     * @param nav the related-record navigation payload: the target entity name and the record's key.
     */
    public OnOpenRelatedRecordRequested(nav: ViewRelatedRecordNavigation): void {
        if (nav?.entityName && nav.recordKey != null) {
            this.RequestOpenEntityRecord(
                nav.entityName,
                String(nav.recordKey),
                'view',
                false
            );
        }
    }

    /** @deprecated Use {@link OnOpenRelatedRecordRequested}. */
    public onOpenRelatedRecordRequested(nav: ViewRelatedRecordNavigation): void {
      return this.OnOpenRelatedRecordRequested(nav);
    }

    protected override cleanup(): void {
        // EntityViewer handles its own cleanup
        this.ViewEntity = null;
        this.EntityInfo = null;
    }
}


/** Result of {@link InterpolateSafeExtraFilter}. */
export type SafeExtraFilterResult =
    | { Ok: true; Filter: string | undefined }
    | { Ok: false; Error: string };

const SAFE_ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * SQL-aware, fail-closed interpolator for View Part `extraFilter` templates.
 *
 * - Never rewrites text inside `'...'` SQL string literals (e.g. `'alice@example.com'`) or
 *   T-SQL `@@` system variables (e.g. `@@ROWCOUNT`).
 * - Resolves ONLY tokens explicitly declared in `declaredProperties` (case-insensitive).
 * - Formats complete, self-delimited SQL literals according to each property's declared type
 *   (`uuid` validated via `IsValidUUID`, `number` via `Number.isFinite`, `boolean` as `1`/`0`,
 *   `date` as ISO string literal, `string` as single-quoted `EscapeSQLString`).
 * - Fails closed on any undeclared, missing, or type-invalid token so raw `@Token` or
 *   unvalidated input is never passed into SQL.
 */
export function InterpolateSafeExtraFilter(
    rawTemplate: string,
    declaredProperties: readonly DashboardProperty[],
    values: Readonly<Record<string, PropertyValue>>,
): SafeExtraFilterResult {
    const trimmed = rawTemplate.trim();
    if (!trimmed) {
        return { Ok: true, Filter: undefined };
    }

    const propByLower = new Map<string, DashboardProperty>();
    for (const prop of declaredProperties) {
        if (prop.Name?.trim()) {
            propByLower.set(prop.Name.trim().toLowerCase(), prop);
        }
    }
    const valByLower = new Map<string, PropertyValue>();
    for (const [k, v] of Object.entries(values)) {
        valByLower.set(k.toLowerCase(), v);
    }

    let out = '';
    let i = 0;
    const len = rawTemplate.length;

    while (i < len) {
        const ch = rawTemplate[i];

        // Preserve single-quoted SQL string literals verbatim (including doubled '' escapes)
        if (ch === "'") {
            out += ch;
            i++;
            while (i < len) {
                const c = rawTemplate[i];
                out += c;
                i++;
                if (c === "'") {
                    if (i < len && rawTemplate[i] === "'") {
                        out += rawTemplate[i];
                        i++;
                        continue;
                    }
                    break;
                }
            }
            continue;
        }

        // Preserve T-SQL @@ system variables verbatim
        if (ch === '@' && i + 1 < len && rawTemplate[i + 1] === '@') {
            out += '@@';
            i += 2;
            while (i < len && /[A-Za-z0-9_]/.test(rawTemplate[i])) {
                out += rawTemplate[i];
                i++;
            }
            continue;
        }

        // Token @Identifier only when not preceded by an identifier character
        const prevCh = i > 0 ? rawTemplate[i - 1] : '';
        if (ch === '@' && !/[A-Za-z0-9_@$]/.test(prevCh) && i + 1 < len && /[A-Za-z_]/.test(rawTemplate[i + 1])) {
            let j = i + 1;
            while (j < len && /[A-Za-z0-9_]/.test(rawTemplate[j])) {
                j++;
            }
            const tokenName = rawTemplate.slice(i + 1, j);
            const declared = propByLower.get(tokenName.toLowerCase());
            if (!declared) {
                return {
                    Ok: false,
                    Error: `Filter references undeclared dashboard property "@${tokenName}". Declare it in Dashboard Properties before using it in a filter.`,
                };
            }
            const rawVal = values[declared.Name] !== undefined ? values[declared.Name] : valByLower.get(tokenName.toLowerCase());
            if (rawVal === null || rawVal === undefined) {
                return {
                    Ok: false,
                    Error: `Filter property "@${declared.Name}" has no value yet.`,
                };
            }
            const formatted = formatTypedSqlLiteral(declared, rawVal);
            if (!formatted.Ok) {
                return formatted;
            }
            out += formatted.Literal;
            i = j;
            continue;
        }

        out += ch;
        i++;
    }

    return { Ok: true, Filter: out };
}

function formatTypedSqlLiteral(
    prop: DashboardProperty,
    val: PropertyValue,
): { Ok: true; Literal: string } | { Ok: false; Error: string } {
    switch (prop.Type) {
        case 'uuid': {
            if (typeof val !== 'string' || !IsValidUUID(val.trim())) {
                return { Ok: false, Error: `Filter property "@${prop.Name}" requires a valid UUID.` };
            }
            return { Ok: true, Literal: `'${val.trim()}'` };
        }
        case 'number': {
            const num = typeof val === 'number' ? val : (typeof val === 'string' && val.trim() ? Number(val.trim()) : Number.NaN);
            if (!Number.isFinite(num)) {
                return { Ok: false, Error: `Filter property "@${prop.Name}" requires a finite number.` };
            }
            return { Ok: true, Literal: String(num) };
        }
        case 'boolean': {
            if (typeof val !== 'boolean') {
                return { Ok: false, Error: `Filter property "@${prop.Name}" requires a boolean value.` };
            }
            return { Ok: true, Literal: val ? '1' : '0' };
        }
        case 'date': {
            const iso = typeof val === 'string' ? val.trim() : '';
            if (!iso || !SAFE_ISO_DATE_PATTERN.test(iso) || Number.isNaN(Date.parse(iso))) {
                return { Ok: false, Error: `Filter property "@${prop.Name}" requires a valid ISO date value.` };
            }
            return { Ok: true, Literal: `'${EscapeSQLString(iso)}'` };
        }
        case 'string':
        default: {
            if (typeof val !== 'string') {
                return { Ok: false, Error: `Filter property "@${prop.Name}" requires a string value.` };
            }
            return { Ok: true, Literal: `'${EscapeSQLString(val)}'` };
        }
    }
}
