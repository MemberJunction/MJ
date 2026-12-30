import {
    AfterViewChecked,
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    OnDestroy,
    Output,
    Type,
    ViewChild,
    inject
} from '@angular/core';
import {
    BaseEntity,
    CompositeKey,
    EntityFieldInfo,
    EntityInfo,
    IMetadataProvider,
    RunView
} from '@memberjunction/core';
import { ClassRegistration, MJGlobal, MJLruCache, OptionalKeyedSpecialization } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
    BuildInitialEditDrafts,
    BuildRecordPreviewData,
    CoercePreviewDraftValue,
    ComputePopoverPosition,
    ComputeQuickEditDiff,
    FormatCompactRecordID,
    FormatPreviewFieldValue,
    IsPreviewFieldQuickEditable,
    IsPreviewFieldWide,
    type RecordPreviewPresentation,
    ResolvePreviewFieldInputType,
    SelectPreviewCandidateFields
} from '@memberjunction/record-preview-core';
import {
    IsPreviewNewTabClick,
    MJRecordPreviewPopoverController,
    type RecordPreviewFooterAction,
    RecordPreviewPopoverOptions
} from '@memberjunction/record-preview-core/dom';
import { CancellableFormEvent } from '../types/form-events';
import { FormNavigationEvent } from '../types/navigation-events';

/**
 * Single summary field rendered inside {@link MjRecordPreviewPopoverComponent}.
 */
export interface RecordPreviewFieldItem {
    FieldName: string;
    Label: string;
    Value: string;
    RawValue?: unknown;
    IsStatusField: boolean;
    /** When true, spans both columns (`grid-column: 1 / -1`) in the 2-column preview grid. */
    IsWide?: boolean;
    IsEditable?: boolean;
    InputType?: 'text' | 'number' | 'boolean' | 'select';
    PossibleValues?: string[];
}

/**
 * Cached summary payload for a target entity record in {@link MjRecordPreviewPopoverComponent}.
 */
export interface RecordPreviewSummary extends RecordPreviewPresentation {
    EntityName: string;
    EntityDisplayName: string;
    EntityIcon: string;
    RecordID: string;
    PrimaryKey: CompositeKey;
    Title: string;
    StatusValue: string | null;
    Fields: RecordPreviewFieldItem[];
    CanEditRecord?: boolean;
    NameFieldName?: string | null;
    NameFieldEditable?: boolean;
    ImageURL?: string | null;
    RowIconClass?: string | null;
}

/**
 * Event emitted when inline quick-edit saves updated field values on the previewed target record.
 */
export interface RecordPreviewUpdatedEvent {
    EntityName: string;
    PrimaryKey: CompositeKey;
    UpdatedFields: Record<string, unknown>;
}

/**
 * Cancellable event args emitted before inline Quick Edit saves changes to the target entity record.
 * Set `Cancel = true` to prevent the save operation.
 */
export class BeforeRecordPreviewSaveEventArgs extends CancellableFormEvent {
    public readonly EntityName: string;
    public readonly PrimaryKey: CompositeKey;
    public readonly Summary: RecordPreviewSummary;
    public readonly Drafts: Record<string, string | undefined>;
    /** @internal Correlates overlapping saves of the same target, even when they finish out of order. */
    public Result?: RecordPreviewUpdatedEvent;

    constructor(
        entityName: string,
        primaryKey: CompositeKey,
        summary: RecordPreviewSummary,
        drafts: Record<string, string | undefined>
    ) {
        super();
        this.EntityName = entityName;
        this.PrimaryKey = primaryKey;
        this.Summary = summary;
        this.Drafts = drafts;
    }
}

/**
 * Anchor rectangle used to position {@link MjRecordPreviewPopoverComponent} in viewport coordinates.
 */
export interface RecordPreviewAnchorRect {
    top: number; // case-violation-ok-legacy-back-compat: DOMRect-compatible geometry coordinates
    bottom: number; // case-violation-ok-legacy-back-compat: DOMRect-compatible geometry coordinates
    left: number; // case-violation-ok-legacy-back-compat: DOMRect-compatible geometry coordinates
    right: number; // case-violation-ok-legacy-back-compat: DOMRect-compatible geometry coordinates
    width: number; // case-violation-ok-legacy-back-compat: DOMRect-compatible geometry coordinates
    height: number; // case-violation-ok-legacy-back-compat: DOMRect-compatible geometry coordinates
}

/**
 * Lightweight hover preview card (`<mj-record-preview-popover>`) that displays key metadata
 * and summary fields (`DefaultInView`) for any foreign-key or polymorphic-FK linked record.
 *
 * ### Pluggable via `@RegisterClass` and `MJGlobal.Instance.ClassFactory`
 * Applications and domain packages can subclass `MjRecordPreviewPopoverComponent` and register
 * their custom hover card with `@RegisterClass`:
 * - **Global replacement (all entities)**:
 *   `@RegisterClass(MjRecordPreviewPopoverComponent)` or `@RegisterClass(MjRecordPreviewPopoverComponent, '*')`
 * - **Schema or wildcard replacement**:
 *   `@RegisterClass(MjRecordPreviewPopoverComponent, 'MJ_BizApps_Common:*')` or
 *   `@RegisterClass(MjRecordPreviewPopoverComponent, 'schema:mj_bizapps_common')`
 * - **Entity-specific replacement**:
 *   `@RegisterClass(MjRecordPreviewPopoverComponent, 'MJ_BizApps_Common: People')`
 *
 * {@link MjRecordPreviewPopoverService} calls {@link ResolveRecordPreviewPopoverType} at runtime
 * to instantiate the highest-priority matching subclass via Angular's `createComponent()`.
 */
@OptionalKeyedSpecialization()
@Component({
    standalone: false,
    selector: 'mj-record-preview-popover',
    template: '<div #l1Host class="mj-record-preview-host"></div>',
    host: { 'data-mj-ui-layer': 'L3A', 'data-mj-ui-name': 'mj-record-preview-popover' },
    changeDetection: ChangeDetectionStrategy.OnPush
})
export class MjRecordPreviewPopoverComponent extends BaseAngularComponent implements AfterViewInit, AfterViewChecked, OnDestroy {
    protected static readonly CACHE_MAX_ENTRIES = 500; // Bound memory while retaining a full grid of recently hovered summaries.
    protected static readonly CACHE_TTL_MS = 60_000; // Reuse repeat hovers for one minute before refreshing possibly stale data.
    /** Bounded: one entry per previewed record would otherwise accumulate for the whole session. */
    protected static readonly summaryCache = new MJLruCache<string, { LoadedAt: number; Summary: RecordPreviewSummary }>({
        maxSize: MjRecordPreviewPopoverComponent.CACHE_MAX_ENTRIES,
        ttlMs: MjRecordPreviewPopoverComponent.CACHE_TTL_MS
    });
    private static providerScopeIds = new WeakMap<object, number>();
    private static nextProviderScopeId = 1; // Zero identifies the fallback scope without a provider.

    protected cdr = inject(ChangeDetectorRef);
    protected _destroyed = false;
    protected _visible = false;
    protected _entityName: string | null = null;
    protected _recordID: string | null = null;
    protected _primaryKey: CompositeKey | null = null;
    protected _displayName: string | null = null;
    protected _anchorRect: RecordPreviewAnchorRect | null = null;
    protected _loadSeq = 0;

    @Input()
    public get EntityName(): string | null {
        return this._entityName;
    }
    public set EntityName(value: string | null) {
        if (value !== this._entityName) {
            this._entityName = value;
            this.resetEditState();
            if (this._visible) {
                void this.loadSummary();
            }
        }
    }

    @Input()
    public get RecordID(): string | null {
        return this._recordID;
    }
    public set RecordID(value: string | null) {
        if (value !== this._recordID) {
            this._recordID = value;
            this.resetEditState();
            if (this._visible) {
                void this.loadSummary();
            }
        }
    }

    @Input()
    public get PrimaryKey(): CompositeKey | null {
        return this._primaryKey;
    }
    public set PrimaryKey(value: CompositeKey | null) {
        if (value !== this._primaryKey) {
            this._primaryKey = value;
            this.resetEditState();
            if (this._visible) {
                void this.loadSummary();
            }
        }
    }

    @Input()
    public get DisplayName(): string | null {
        return this._displayName;
    }
    public set DisplayName(value: string | null) {
        this._displayName = value;
    }

    @Input()
    public get AnchorRect(): RecordPreviewAnchorRect | null {
        return this._anchorRect;
    }
    public set AnchorRect(value: RecordPreviewAnchorRect | null) {
        this._anchorRect = value;
        this.refresh();
    }

    @Input()
    public get Visible(): boolean {
        return this._visible;
    }
    public set Visible(value: boolean) {
        if (value !== this._visible) {
            this._visible = value;
            if (value) {
                void this.loadSummary();
            } else {
                ++this._loadSeq;
                this.IsLoading = false;
                this.resetEditState();
                this.refresh();
            }
        }
    }

    /** Whether inline quick-edit of summary fields is allowed inside the popover. */
    @Input()
    public get AllowQuickEdit(): boolean {
        return this.allowQuickEdit;
    }
    public set AllowQuickEdit(value: boolean) {
        this.allowQuickEdit = value;
        this.refresh();
    }
    private allowQuickEdit = true;

    @Output() public CloseRequested = new EventEmitter<void>();
    @Output() public Navigate = new EventEmitter<FormNavigationEvent>();
    @Output() public MouseEnterCard = new EventEmitter<void>();
    @Output() public MouseLeaveCard = new EventEmitter<void>();
    /** Cancellable event emitted before Quick Edit saves field changes to the target entity. */
    @Output() public BeforeQuickEditSave = new EventEmitter<BeforeRecordPreviewSaveEventArgs>();
    /** Emitted after Quick Edit successfully saves field changes to the target entity. */
    @Output() public AfterQuickEditSaved = new EventEmitter<RecordPreviewUpdatedEvent>();
    /** Emitted after Quick Edit saves field changes (alias/companion to `AfterQuickEditSaved`). */
    @Output() public RecordUpdated = new EventEmitter<RecordPreviewUpdatedEvent>();
    /** @internal Releases the service's pending request on every exit, including failed and abandoned loads. */
    public readonly QuickEditSaveSettled = new EventEmitter<BeforeRecordPreviewSaveEventArgs>();

    public IsLoading = false;
    public Summary: RecordPreviewSummary | null = null;
    public CopiedID = false;
    public IsEditing = false;
    public IsSavingEdit = false;
    public EditErrorMessage: string | null = null;
    public EditDrafts: Record<string, string | undefined> = {};

    @ViewChild('l1Host') private l1Host?: ElementRef<HTMLElement>;
    private controller?: MJRecordPreviewPopoverController;
    private copyTimer?: ReturnType<typeof setTimeout>;

    public ngAfterViewInit(): void {
        // Registered subclasses can still supply their own template without an L1 mount point.
        if (this.l1Host) {
            this.controller = new MJRecordPreviewPopoverController(this.l1Host.nativeElement, this.options());
        }
    }

    public ngAfterViewChecked(): void {
        // Subclasses can change public state and mark the view for checking without calling refresh().
        this.controller?.Update(this.options());
    }

    protected RefreshPopover(): void {
        this.refresh();
    }

    private refresh(): void {
        this.controller?.Update(this.options());
        this.cdr.markForCheck();
    }

    /** Optional footer actions rendered below the preview body when not in Quick Edit mode. */
    protected GetFooterActions(): ReadonlyArray<RecordPreviewFooterAction> | undefined {
        return undefined;
    }

    /** When true, footer actions render left-aligned with the primary action leftmost. */
    protected GetPrimaryActionFirst(): boolean {
        return false;
    }

    private options(): RecordPreviewPopoverOptions {
        return {
            Visible: this.Visible,
            AnchorRect: this.AnchorRect,
            Summary: this.Summary,
            IsLoading: this.IsLoading,
            AllowQuickEdit: this.AllowQuickEdit,
            IsEditing: this.IsEditing,
            IsSavingEdit: this.IsSavingEdit,
            EditDrafts: this.EditDrafts,
            EditErrorMessage: this.EditErrorMessage,
            FooterActions: this.GetFooterActions(),
            PrimaryActionFirst: this.GetPrimaryActionFirst(),
            OnMouseEnter: () => this.OnCardMouseEnter(),
            OnMouseLeave: () => this.OnCardMouseLeave(),
            OnNavigate: (event, mouse) => this.OnOpenRecord(event.OpenInNewTab, mouse),
            OnTitleClick: event => event.type === 'auxclick' ? this.OnTitleAuxClick(event) : this.OnTitleClick(event),
            OnCopyRecordID: event => this.OnCopyRecordID(event),
            OnStartEdit: event => this.OnStartEdit(event),
            OnDraftChange: (name, value) => this.OnEditDraftInput(name, value),
            OnCancelEdit: event => this.OnCancelEdit(event),
            OnSaveEdit: event => void this.OnSaveEdit(event),
            OnCopiedChange: copied => {
                this.CopiedID = copied;
                this.cdr.markForCheck();
            },
            OnClose: () => {
                this.Visible = false;
                this.CloseRequested.emit();
            }
        };
    }

    /** Clear the static summary cache (useful in unit tests). */
    public static ClearCache(): void {
        MjRecordPreviewPopoverComponent.summaryCache.Clear();
    }

    private static getProviderScopeId(provider: IMetadataProvider | null | undefined): number {
        if (!provider || (typeof provider !== 'object' && typeof provider !== 'function')) {
            return 0;
        }
        let scopeId = MjRecordPreviewPopoverComponent.providerScopeIds.get(provider);
        if (scopeId === undefined) {
            scopeId = MjRecordPreviewPopoverComponent.nextProviderScopeId++;
            MjRecordPreviewPopoverComponent.providerScopeIds.set(provider, scopeId);
        }
        return scopeId;
    }

    protected buildSummaryCacheKey(entityName: string, recordKey: string): string {
        const providerScope = MjRecordPreviewPopoverComponent.getProviderScopeId(this.ProviderToUse);
        return `p${providerScope}::${entityName.trim().toLowerCase()}::${recordKey.trim().toLowerCase()}`;
    }

    public ngOnDestroy(): void {
        this._destroyed = true;
        clearTimeout(this.copyTimer);
        this.controller?.Destroy();
        this.controller = undefined;
    }

    protected resetEditState(): void {
        this.IsEditing = false;
        this.IsSavingEdit = false;
        this.EditErrorMessage = null;
        this.EditDrafts = {};
    }

    public get CompactRecordID(): string {
        return FormatCompactRecordID(this.Summary?.RecordID ?? this._recordID ?? '');
    }

    public OnCopyRecordID(event: MouseEvent): void {
        event.preventDefault();
        event.stopPropagation();
        if (this.controller) {
            void this.controller.CopyRecordID();
            return;
        }

        // Custom templates without an L1 host bind directly to CopiedID.
        const raw = (this.Summary?.RecordID ?? this._recordID ?? '').trim();
        if (!raw || this._destroyed) return;
        try {
            void navigator.clipboard?.writeText(raw).catch(() => {
                // Clipboard access can be denied asynchronously by the browser.
            });
        } catch {
            // Restricted hosts can also throw while accessing the clipboard.
        }
        this.CopiedID = true;
        this.cdr.markForCheck();
        clearTimeout(this.copyTimer);
        this.copyTimer = setTimeout(() => {
            this.copyTimer = undefined;
            this.CopiedID = false;
            this.cdr.markForCheck();
        }, 1500); // Match the L1 confirmation interval so the copied state is readable.
    }

    public get PopoverPositionStyle(): Record<string, string> {
        if (!this._anchorRect || typeof window === 'undefined') {
            return { display: 'none' };
        }
        return ComputePopoverPosition(this._anchorRect, window.innerWidth, window.innerHeight).Style;
    }

    public OnCardMouseEnter(): void {
        this.MouseEnterCard.emit();
    }

    public OnCardMouseLeave(): void {
        if (this.IsEditing || this.IsSavingEdit) {
            return;
        }
        this.MouseLeaveCard.emit();
    }

    public OnStartEdit(event: MouseEvent): void {
        event.preventDefault();
        event.stopPropagation();
        const summary = this.Summary;
        if (!summary || !summary.CanEditRecord || !this.AllowQuickEdit) {
            return;
        }
        this.EditDrafts = BuildInitialEditDrafts(summary);
        this.EditErrorMessage = null;
        this.IsEditing = true;
        this.refresh();
    }

    public OnCancelEdit(event?: MouseEvent): void {
        event?.preventDefault();
        event?.stopPropagation();
        this.resetEditState();
        this.refresh();
    }

    public OnEditDraftInput(fieldName: string, eventOrValue: Event | string): void {
        if (typeof eventOrValue === 'string') {
            this.EditDrafts[fieldName] = eventOrValue;
            this.refresh();
            return;
        }
        const target = eventOrValue.target as HTMLInputElement | HTMLSelectElement | null;
        if (!target) return;
        this.EditDrafts[fieldName] = target.value;
        this.refresh();
    }

    public async OnSaveEdit(event?: MouseEvent): Promise<void> {
        event?.preventDefault();
        event?.stopPropagation();
        const summary = this.Summary;
        if (!summary || this.IsSavingEdit) {
            return;
        }

        const beforeArgs = new BeforeRecordPreviewSaveEventArgs(
            summary.EntityName,
            summary.PrimaryKey,
            summary,
            this.EditDrafts
        );
        this.BeforeQuickEditSave.emit(beforeArgs);
        try {
            if (beforeArgs.Cancel) {
                this.refresh();
                return;
            }
            await this.saveDrafts(beforeArgs);
        } finally {
            this.QuickEditSaveSettled.emit(beforeArgs);
        }
    }

    private async saveDrafts(beforeArgs: BeforeRecordPreviewSaveEventArgs): Promise<void> {
        const { Summary: summary, Drafts: drafts } = beforeArgs;
        if (this._destroyed || drafts !== this.EditDrafts) return;
        const md = this.ProviderToUse;
        const entityInfo = md?.EntityByName(summary.EntityName);
        if (!md || !entityInfo) {
            this.EditErrorMessage = 'Entity metadata is unavailable.';
            this.refresh();
            return;
        }

        // The singleton overlay can be dismissed and reused while a write is in flight.
        const cacheKey = this.buildSummaryCacheKey(summary.EntityName, summary.RecordID);
        this.IsSavingEdit = true;
        this.EditErrorMessage = null;
        this.refresh();

        try {
            const record = await md.GetEntityObject<BaseEntity>(summary.EntityName, md.CurrentUser);
            const loaded = await record.InnerLoad(summary.PrimaryKey);
            if (this._destroyed || drafts !== this.EditDrafts) return;
            if (!loaded) {
                this.EditErrorMessage = record.LatestResult?.Message || 'Could not load target record for editing.';
                this.IsSavingEdit = false;
                this.refresh();
                return;
            }

            // The entity and field names are only known at runtime for a universal preview.
            const updatedFields = ComputeQuickEditDiff(
                summary, drafts,
                name => record.Get(name),
                (draft, name) => this.coerceDraftValue(draft, entityInfo.Fields.find(f => f.Name === name))
            );
            for (const [name, value] of Object.entries(updatedFields)) {
                record.Set(name, value);
            }

            const saved = await record.Save();
            if (!saved) {
                if (this._destroyed || drafts !== this.EditDrafts) return;
                this.EditErrorMessage = record.LatestResult?.Message || 'Failed to save changes.';
                this.IsSavingEdit = false;
                this.refresh();
                return;
            }

            MjRecordPreviewPopoverComponent.summaryCache.Delete(cacheKey);
            await this.notifySaved(beforeArgs, {
                EntityName: summary.EntityName,
                PrimaryKey: summary.PrimaryKey,
                UpdatedFields: updatedFields
            });
        } catch (err: unknown) {
            if (!this._destroyed && drafts === this.EditDrafts) {
                this.EditErrorMessage = err instanceof Error ? err.message : 'Unexpected error while saving.';
                this.IsSavingEdit = false;
                this.refresh();
            }
        }
    }

    private async notifySaved(beforeArgs: BeforeRecordPreviewSaveEventArgs, updatedEvent: RecordPreviewUpdatedEvent): Promise<void> {
        // The write belongs to the original request. Only the UI refresh depends on the current card.
        const stillActive = !this._destroyed && beforeArgs.Drafts === this.EditDrafts;
        let refreshSeq: number | undefined;
        try {
            if (stillActive) {
                this.resetEditState();
                const refresh = this.loadSummary(true);
                refreshSeq = this._loadSeq;
                await refresh;
            }
        } finally {
            // An overridden summary loader may reject after the database has committed.
            if (!this._destroyed) {
                beforeArgs.Result = updatedEvent;
                this.AfterQuickEditSaved.emit(updatedEvent);
                this.RecordUpdated.emit(updatedEvent);
                if (stillActive && !this._destroyed && refreshSeq === this._loadSeq) this.refresh();
            }
        }
    }

    protected coerceDraftValue(draft: string, field?: EntityFieldInfo): unknown {
        return CoercePreviewDraftValue(draft, field);
    }

    /**
     * Handles primary click on the record title link in the Option A header.
     * Supports Ctrl/Cmd/Shift-click to open in a new tab.
     */
    public OnTitleClick(event: MouseEvent): void {
        this.OnOpenRecord(IsPreviewNewTabClick(event), event);
    }

    /**
     * Handles middle-click (`auxclick` button 1) on the record title link to open in a new tab.
     */
    public OnTitleAuxClick(event: MouseEvent): void {
        if (event.button === 1) {
            this.OnOpenRecord(true, event);
        }
    }

    public OnOpenRecord(openInNewTab: boolean, event: MouseEvent): void {
        event.preventDefault();
        event.stopPropagation();
        const summary = this.Summary;
        const entityName = summary?.EntityName || this._entityName;
        if (!entityName) {
            return;
        }
        const pk = summary?.PrimaryKey || this.resolveCompositeKey();
        if (!pk) {
            return;
        }
        this.Navigate.emit({
            Kind: 'record',
            EntityName: entityName,
            PrimaryKey: pk,
            OpenInNewTab: openInNewTab
        });
    }

    protected resolveCompositeKey(entityInfo?: EntityInfo): CompositeKey | null {
        if (this._primaryKey && this._primaryKey.KeyValuePairs?.length > 0) {
            return this._primaryKey;
        }
        const rawId = this._recordID?.trim();
        if (!rawId) {
            return null;
        }
        return CompositeKey.FromURLSegment(entityInfo, rawId);
    }

    protected async loadSummary(forceRefresh = false): Promise<void> {
        const seq = ++this._loadSeq;
        const entityName = this._entityName?.trim();
        if (!entityName) {
            this.Summary = null;
            this.IsLoading = false;
            this.refresh();
            return;
        }
        const entityInfo = this.ProviderToUse?.EntityByName(entityName);
        const pk = this.resolveCompositeKey(entityInfo);
        if (!pk) {
            this.Summary = null;
            this.IsLoading = false;
            this.refresh();
            return;
        }

        const recordIdStr = this._recordID?.trim() || pk.Values();
        const canonicalEntityName = entityInfo?.Name || entityName;
        const cacheKey = this.buildSummaryCacheKey(canonicalEntityName, recordIdStr);
        if (!forceRefresh) {
            const cached = MjRecordPreviewPopoverComponent.summaryCache.Get(cacheKey);
            if (cached && Date.now() - cached.LoadedAt < MjRecordPreviewPopoverComponent.CACHE_TTL_MS) {
                this.Summary = cached.Summary;
                this.IsLoading = false;
                this.refresh();
                return;
            }
        }

        this.IsLoading = Boolean(entityInfo);
        const fallback = BuildRecordPreviewData<EntityFieldInfo>(
            entityInfo ?? { Name: entityName, Fields: [] }, recordIdStr, null, this._displayName, []
        );
        this.Summary = { ...fallback, PrimaryKey: pk };
        this.refresh();
        if (!entityInfo) return;

        try {
            const candidateFields = this.selectPreviewFields(entityInfo);
            const fieldNamesToFetch = new Set<string>();
            for (const pkKey of entityInfo.PrimaryKeys) {
                fieldNamesToFetch.add(pkKey.Name);
            }
            if (entityInfo.NameField) {
                fieldNamesToFetch.add(entityInfo.NameField.Name);
            }
            for (const f of candidateFields) {
                fieldNamesToFetch.add(f.Name);
                if (f.RelatedEntityNameFieldMap) {
                    fieldNamesToFetch.add(f.RelatedEntityNameFieldMap);
                }
            }

            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const result = await rv.RunView<Record<string, unknown>>({
                EntityName: entityInfo.Name,
                ExtraFilter: pk.ToWhereClause(),
                Fields: Array.from(fieldNamesToFetch),
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple'
            });

            if (this._destroyed || seq !== this._loadSeq) {
                return;
            }

            const row = result.Success && result.Results?.length > 0 ? result.Results[0] : null;
            const summary = this.buildSummaryFromRow(entityInfo, pk, recordIdStr, candidateFields, row);
            MjRecordPreviewPopoverComponent.summaryCache.Set(cacheKey, {
                LoadedAt: Date.now(),
                Summary: summary
            });
            this.Summary = summary;
        } catch {
            // Keep fallback summary populated from inputs on error
        } finally {
            if (!this._destroyed && seq === this._loadSeq) {
                this.IsLoading = false;
                this.refresh();
            }
        }
    }

    protected selectPreviewFields(entityInfo: EntityInfo): EntityFieldInfo[] {
        return SelectPreviewCandidateFields(entityInfo);
    }

    /**
     * Determines whether a summary field should span the full 2-column width (`grid-column: 1 / -1`)
     * so long values like emails, URLs, titles, or addresses never truncate unnecessarily.
     * Subclasses can override this hook to customize column spanning.
     */
    protected isFieldWide(field: EntityFieldInfo, formattedValue: string): boolean {
        return IsPreviewFieldWide(field, formattedValue);
    }

    protected isFieldQuickEditable(field: EntityFieldInfo | null | undefined, canEditEntity: boolean): boolean {
        return IsPreviewFieldQuickEditable(field, canEditEntity);
    }

    protected resolveFieldInputType(field: EntityFieldInfo): {
        InputType: 'text' | 'number' | 'boolean' | 'select';
        PossibleValues?: string[];
    } {
        return ResolvePreviewFieldInputType(field);
    }

    protected buildSummaryFromRow(
        entityInfo: EntityInfo,
        pk: CompositeKey,
        recordIdStr: string,
        candidateFields: EntityFieldInfo[],
        row: Record<string, unknown> | null
    ): RecordPreviewSummary {
        const data = BuildRecordPreviewData<EntityFieldInfo>(
            entityInfo, recordIdStr, row, this._displayName, candidateFields, {
                IsWide: (field, value) => this.isFieldWide(field, value),
                IsQuickEditable: (field, allowed) => this.isFieldQuickEditable(field, allowed),
                ResolveInputType: field => this.resolveFieldInputType(field),
                FormatValue: (value, field) => this.formatPreviewValue(value, field)
            }
        );
        return { ...data, PrimaryKey: pk };
    }

    protected formatPreviewValue(val: unknown, field: EntityFieldInfo): string {
        return FormatPreviewFieldValue(val, field);
    }
}

function isStrictSubclassOf(subCtor: unknown, superCtor: unknown): boolean {
    if (typeof subCtor !== 'function' || typeof superCtor !== 'function' || subCtor === superCtor) {
        return false;
    }
    return Boolean(
        subCtor.prototype &&
        superCtor.prototype &&
        subCtor.prototype instanceof (superCtor as new (...args: unknown[]) => unknown)
    );
}

function selectWinningRegistration(candidates: ClassRegistration[]): ClassRegistration | null {
    if (candidates.length === 0) {
        return null;
    }
    let winner = candidates[0];
    for (let i = 1; i < candidates.length; i++) {
        const candidate = candidates[i];
        if (isStrictSubclassOf(candidate.SubClass, winner.SubClass)) {
            winner = candidate;
            continue;
        }
        if (isStrictSubclassOf(winner.SubClass, candidate.SubClass)) {
            continue;
        }
        if (candidate.Priority >= winner.Priority) {
            winner = candidate;
        }
    }
    return winner;
}

/**
 * Resolves the concrete {@link MjRecordPreviewPopoverComponent} class to instantiate for a given
 * entity via `MJGlobal.Instance.ClassFactory`.
 *
 * Resolution precedence:
 * 1. **Exact entity key match** — e.g. `@RegisterClass(MjRecordPreviewPopoverComponent, 'MJ_BizApps_Common: People')`
 * 2. **Wildcard or schema pattern key match** — e.g. `@RegisterClass(MjRecordPreviewPopoverComponent, 'MJ_BizApps_Common:*')`
 *    or `@RegisterClass(MjRecordPreviewPopoverComponent, 'schema:mj_bizapps_common')`
 * 3. **Global unkeyed or `'*'` registration** — e.g. `@RegisterClass(MjRecordPreviewPopoverComponent)`
 * 4. **Default built-in component** — {@link MjRecordPreviewPopoverComponent}
 */
export function ResolveRecordPreviewPopoverType(
    entityName?: string | null,
    schemaName?: string | null
): Type<MjRecordPreviewPopoverComponent> {
    const cf = MJGlobal.Instance?.ClassFactory;
    if (!cf) {
        return MjRecordPreviewPopoverComponent;
    }

    const byRoot = cf.GetRegistrationsByRootClass(MjRecordPreviewPopoverComponent);
    const byBase = cf.GetAllRegistrations(MjRecordPreviewPopoverComponent);
    const allRegs = Array.from(new Set([...byRoot, ...byBase])).filter(
        r => typeof r.SubClass === 'function' && r.SubClass !== MjRecordPreviewPopoverComponent
    );

    if (allRegs.length === 0) {
        return MjRecordPreviewPopoverComponent;
    }

    const normEntity = (entityName ?? '').trim().toLowerCase();
    const normSchema = (schemaName ?? '').trim().toLowerCase();

    if (normEntity) {
        // 1. Exact entity name match
        const exactMatches = allRegs.filter(
            r => typeof r.Key === 'string' && r.Key.trim().toLowerCase() === normEntity
        );
        const exactWinner = selectWinningRegistration(exactMatches);
        if (exactWinner) {
            return exactWinner.SubClass as Type<MjRecordPreviewPopoverComponent>;
        }

        // 2. Wildcard / schema pattern match
        const patternMatches = allRegs.filter(r => {
            if (typeof r.Key !== 'string') return false;
            const key = r.Key.trim().toLowerCase();
            if (!key || key === '*') return false;
            if (key.startsWith('schema:')) {
                const targetSchema = key.slice('schema:'.length).trim();
                return Boolean(targetSchema && normSchema && normSchema === targetSchema);
            }
            if (key.includes('*')) {
                const escaped = key.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
                return new RegExp(`^${escaped}$`, 'i').test(normEntity);
            }
            return false;
        });
        const patternWinner = selectWinningRegistration(patternMatches);
        if (patternWinner) {
            return patternWinner.SubClass as Type<MjRecordPreviewPopoverComponent>;
        }
    }

    // 3. Global unkeyed or '*' registration
    const globalMatches = allRegs.filter(
        r => r.Key === null || r.Key === undefined || r.Key.trim() === '' || r.Key.trim() === '*'
    );
    const globalWinner = selectWinningRegistration(globalMatches);
    if (globalWinner) {
        return globalWinner.SubClass as Type<MjRecordPreviewPopoverComponent>;
    }

    return MjRecordPreviewPopoverComponent;
}
