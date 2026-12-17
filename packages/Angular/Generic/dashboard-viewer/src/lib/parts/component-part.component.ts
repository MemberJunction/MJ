import {
    AfterViewInit,
    ChangeDetectorRef,
    Component,
    ComponentRef,
    EnvironmentInjector,
    EventEmitter,
    Injector,
    Input,
    Type,
    ViewChild,
    ViewContainerRef,
    inject,
} from '@angular/core';
import { CompositeKey } from '@memberjunction/core';
import { MJGlobal, RegisterClass } from '@memberjunction/global';
import type {
    ComponentEvent,
    ComponentSpec,
    JsonObject,
    WidgetActionRequestedArgs,
    WidgetHostContext,
    WidgetHostProps,
    WidgetInvokeActionRequest,
    WidgetInvokeActionResult,
    WidgetNotificationRequestedArgs,
    WidgetNotifyRequest,
    WidgetOpenRecordRequest,
    WidgetRecordOpenRequestedArgs,
    WidgetSettingsSchema,
    WidgetSizeClass,
    WidgetSurface,
    WidgetUserSettingsSaveRequestedArgs,
} from '@memberjunction/interactive-component-types';
import {
    IsJsonObject,
    IsWidgetRole,
    WidgetEventNames,
} from '@memberjunction/interactive-component-types';
import type { ReactComponentEvent } from '@memberjunction/ng-react';
import { Subscription } from 'rxjs';
import { BaseDashboardPart } from './base-dashboard-part';
import { DashboardPanel, PanelConfig } from '../models/dashboard-types';
import { PartInputProblemMessage, PartInputResolution } from '../models/dashboard-properties';
import {
    COMPILED_WIDGET_CLASS_KEY,
    COMPONENT_NAME_KEY,
    COMPONENT_NAMESPACE_KEY,
    COMPONENT_VERSION_KEY,
    ComponentPartInterface,
    DRIVER_CLASS_KEY,
    LoadComponentSpecRecord,
} from '../models/dashboard-part-interfaces';
import {
    BuildWidgetPlacementUserStateScope,
    CleanupPlacementUserState,
    LoadPlacementUserSettings,
    SavePlacementUserSettings,
    WidgetDiscoveryMetadata,
    WidgetUserSettingsStore,
} from '../models/widget-discovery';
import {
    CachedComponentSpecRecord,
    ComponentSpecCacheService,
    ComponentSpecCacheStore,
    TransitiveApprovalResult,
} from '../services/component-spec-cache.service';

/**
 * Optional host contract implemented by compiled Angular widget components mounted through
 * {@link ComponentPartComponent} via `MJGlobal.Instance.ClassFactory` (P13).
 */
export interface CompiledWidgetComponentInstance extends Partial<BaseDashboardPart> {
    WidgetHostProps?: WidgetHostProps | null;
    UserStateScope?: string | null;
    UserSettingsChanged?: EventEmitter<JsonObject>;
}

interface CompiledWidgetConstructor {
    WidgetDiscoveryMetadata?: WidgetDiscoveryMetadata;
}

interface ReactHostViewRef {
    UserStateScope?: string;
    SavedUserSettings?: JsonObject;
    PersistUserSettings?: boolean;
}

/**
 * Unified P13 runtime renderer for Interactive Component and Compiled Widget dashboard parts.
 *
 * Supports two execution paths without creating new `DashboardPartType` rows:
 * 1. **Runtime TSX/JSX (`MJ: Components`)**: Loads specs through the keyed in-memory
 *    {@link ComponentSpecCacheService}, enforces P10 {@link EvaluateTransitiveApproval} when
 *    approval metadata is present, and mounts `<mj-react-component>` with mapped props, events,
 *    and governed per-placement `UserStateScope`.
 * 2. **Compiled Angular Widget (`compiledWidgetClassName`)**: Resolves the registered widget
 *    constructor from `MJGlobal.Instance.ClassFactory` under `BaseDashboardPart`, mounts it
 *    inside Angular's injection context, and supplies strongly-typed {@link WidgetHostProps}
 *    alongside governed `UserInfoEngine`-backed per-placement settings.
 */
@RegisterClass(BaseDashboardPart, 'ComponentPanelRenderer')
@Component({
    standalone: false,
    selector: 'mj-component-part',
    template: `
        <div class="component-part">
          @if (IsLoading) {
            <div class="loading-state">
              <mj-loading text="Loading component..."></mj-loading>
            </div>
          }

          @if (ErrorMessage && !IsLoading) {
            <mj-empty-state
              class="part-placeholder"
              Variant="error"
              Icon="fa-solid fa-triangle-exclamation"
              Title="Couldn't load component"
              [Message]="ErrorMessage"
              Size="compact" />
          }

          @if (!IsLoading && !ErrorMessage && !HasComponent) {
            <mj-empty-state
              class="part-placeholder"
              Icon="fa-solid fa-cubes"
              Title="No Component Selected"
              Message="Use Edit part to choose a component."
              Size="compact" />
          }

          @if (!IsLoading && !ErrorMessage && HasComponent && !IsCompiledWidget && Spec) {
            @if (IsAuthorPreview) {
              <div class="author-preview-banner">
                <i class="fa-solid fa-eye"></i>
                <span>Author Preview (unapproved component)</span>
              </div>
            }
            <mj-react-component
              #reactHost
              [Provider]="ProviderToUse"
              [Component]="Spec"
              [ComponentProps]="ComponentProps"
              (ComponentEvent)="OnReactComponentEvent($event)"
              (OpenEntityRecord)="OnOpenEntityRecord($event)">
            </mj-react-component>
          }

          <ng-container #compiledWidgetHost></ng-container>
        </div>
    `,
    styles: [`
        :host {
            display: block;
            width: 100%;
            height: 100%;
        }

        .component-part {
            width: 100%;
            height: 100%;
            display: flex;
            flex-direction: column;
            background: var(--mj-component-part-bg, var(--mj-bg-surface));
        }

        .loading-state {
            display: flex;
            align-items: center;
            justify-content: center;
            height: 100%;
            padding: 24px;
        }

        .part-placeholder {
            height: 100%;
        }

        .author-preview-banner {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 4px 10px;
            font-size: 12px;
            font-weight: 500;
            color: var(--mj-status-warning-text);
            background: var(--mj-status-warning-bg);
            border-bottom: 1px solid var(--mj-status-warning-border);
        }

        mj-react-component {
            flex: 1;
            min-height: 0;
        }
    `]
})
export class ComponentPartComponent extends BaseDashboardPart implements AfterViewInit {
    /** Optional explicit placement identifier (falls back to `Panel.id`). */
    @Input() PlacementId: string | null = null;

    /** Optional owning dashboard ID used to scope persisted placement settings. */
    @Input() DashboardId: string | null = null;

    /** Host surface where this widget is mounted (defaults to `'dashboard'`). */
    @Input() Surface: WidgetSurface = 'dashboard';

    /** Active layout size class for this placement (defaults to `'md'`). */
    @Input() SizeClass: WidgetSizeClass = 'md';

    /** Enables author-only preview fallback for unapproved specs when user matches author (P10). */
    @Input() AllowAuthorPreview = false;

    /** Optional host handler for `WidgetHostProps.onInvokeAction`. */
    @Input() WidgetActionHandler: ((request: WidgetInvokeActionRequest) => Promise<WidgetInvokeActionResult>) | null = null;

    /** Optional host handler for `WidgetHostProps.onNotify`. */
    @Input() WidgetNotificationHandler: ((request: WidgetNotifyRequest) => void) | null = null;

    /** Optional `UserInfoEngine` persistence store override (primarily for deterministic testing). */
    @Input() UserSettingsStore: WidgetUserSettingsStore | null = null;

    @ViewChild('compiledWidgetHost', { read: ViewContainerRef })
    public CompiledWidgetHost?: ViewContainerRef;

    @ViewChild('reactHost')
    public set ReactHostRef(host: ReactHostViewRef | undefined) {
        this.reactHostRef = host ?? null;
        this.syncReactHostUserState();
    }
    public get ReactHostRef(): ReactHostViewRef | undefined {
        return this.reactHostRef ?? undefined;
    }

    /** The component's specification, once loaded (runtime TSX/JSX path). */
    public Spec: ComponentSpec | null = null;

    /** True when mounting a compiled Angular widget class via `ClassFactory` (P13). */
    public IsCompiledWidget = false;

    /** Registered `ClassFactory` key when `IsCompiledWidget === true`. */
    public CompiledWidgetClassName: string | null = null;

    /** Whether the part names a runtime component or compiled widget. */
    public HasComponent = false;

    /** True when P10 permitted an unapproved component solely for its matching author. */
    public IsAuthorPreview = false;

    /** Latest P10 transitive approval evaluation result when approval metadata is present. */
    public LastApprovalResult: TransitiveApprovalResult | null = null;

    /** Strongly-typed `WidgetHostProps` passed to widget-role specs and compiled widgets. */
    public WidgetHostProps: WidgetHostProps | null = null;

    /** Governed per-placement `UserStateScope` persisted via `UserInfoEngine`. */
    public UserStateScope: string | null = null;

    /** Current hydrated per-placement `userSettings` snapshot. */
    public SavedUserSettings: JsonObject = {};

    /** The props the component gets: mapped values, prop defaults, and a callback per declared event. */
    public ComponentProps: Record<string, unknown> = {};

    /** True while the part shows a problem with its mappings rather than a load error. */
    private showingInputProblem = false;
    private reactHostRef: ReactHostViewRef | null = null;
    private compiledWidgetRef: ComponentRef<CompiledWidgetComponentInstance> | null = null;
    private compiledWidgetSubscriptions: Subscription[] = [];
    private mountGeneration = 0;

    private readonly environmentInjector = inject(EnvironmentInjector, { optional: true });
    private readonly injector = inject(Injector, { optional: true });
    private readonly specCacheService = inject(ComponentSpecCacheService, { optional: true });

    constructor(cdr: ChangeDetectorRef) {
        super(cdr);
    }

    /** Effective placement ID (`PlacementId` input if set, else `Panel.id`). */
    public get EffectivePlacementId(): string {
        return this.PlacementId?.trim() || this.Panel?.id || '';
    }

    ngAfterViewInit(): void {
        if (this.Panel) {
            void this.loadContent();
        }
    }

    public async loadContent(): Promise<void> {
        const config = this.getConfig<PanelConfig>();
        const compiledClassName = readTrimmedString(config?.[COMPILED_WIDGET_CLASS_KEY])
            ?? readTrimmedString(config?.[DRIVER_CLASS_KEY]);
        const componentName = readTrimmedString(config?.[COMPONENT_NAME_KEY]);

        if (!compiledClassName && !componentName) {
            this.resetRenderedState();
            this.HasComponent = false;
            this.cdr.detectChanges();
            return;
        }

        this.setLoading(true);
        this.ErrorMessage = null;

        try {
            if (compiledClassName) {
                await this.mountCompiledWidget(compiledClassName, config);
                return;
            }
            await this.mountRuntimeSpec(config!);
        } catch (error) {
            this.destroyCompiledWidget();
            this.showingInputProblem = false;
            this.setError(error instanceof Error ? error.message : 'Failed to load component');
        }
    }

    /**
     * Deletes persisted per-placement user settings from `UserInfoEngine` when a placement
     * is removed or reset to default.
     */
    public async CleanupPlacementState(): Promise<boolean> {
        return CleanupPlacementUserState(
            this.EffectivePlacementId,
            this.DashboardId,
            this.ProviderToUse,
            this.UserSettingsStore,
        );
    }

    /** New input values: the component re-renders with new props; the component isn't reloaded. */
    protected override ApplyInputs(resolution: PartInputResolution | null): void {
        if (this.ErrorMessage && !this.showingInputProblem) return;
        if (this.IsCompiledWidget && this.compiledWidgetRef) {
            const problem = PartInputProblemMessage(resolution);
            this.showingInputProblem = problem !== null;
            if (problem) {
                this.setError(problem);
                return;
            }
            this.compiledWidgetRef.instance.PropertyContext = this.PropertyContext;
            this.compiledWidgetRef.instance.WiredEvents = this.WiredEvents;
            const effectivePanel = this.buildCompiledWidgetPanel(resolution);
            if (effectivePanel) {
                this.compiledWidgetRef.instance.Panel = effectivePanel;
            }
            this.compiledWidgetRef.changeDetectorRef.detectChanges();
            this.ErrorMessage = null;
            this.cdr.detectChanges();
            return;
        }
        if (this.showInputs(resolution)) {
            this.ErrorMessage = null;
            this.cdr.detectChanges();
        }
    }

    protected override onEditModeChanged(isEditing: boolean): void {
        if (this.compiledWidgetRef) {
            this.compiledWidgetRef.instance.IsEditing = isEditing;
            this.compiledWidgetRef.changeDetectorRef.detectChanges();
        }
        if (this.WidgetHostProps) {
            this.WidgetHostProps = {
                ...this.WidgetHostProps,
                hostContext: {
                    ...this.WidgetHostProps.hostContext,
                    isReadOnly: !isEditing && this.IsAuthorPreview,
                },
            };
        }
        super.onEditModeChanged(isEditing);
    }

    private async mountRuntimeSpec(config: PanelConfig): Promise<void> {
        const generation = ++this.mountGeneration;
        this.destroyCompiledWidget();
        this.IsCompiledWidget = false;
        this.CompiledWidgetClassName = null;

        const record = await this.loadSpecRecord(config);
        if (generation !== this.mountGeneration) return;
        const approval = await this.evaluateApprovalIfPresent(record);
        if (generation !== this.mountGeneration) return;
        this.LastApprovalResult = approval;
        if (approval && !approval.Allowed) {
            this.HasComponent = false;
            this.Spec = null;
            this.IsAuthorPreview = false;
            const reasonText = approval.DenialReasons.map(r => r.Message).join(' ');
            this.setError(reasonText || 'Component is not approved for rendering.');
            return;
        }

        this.IsAuthorPreview = approval?.IsAuthorPreview ?? false;
        this.Spec = record.Spec;
        this.HasComponent = true;

        await this.prepareWidgetHostContext(undefined);
        if (generation !== this.mountGeneration) return;

        const resolution = this.UpdateInputs(ComponentPartInterface(record.Spec).Inputs);
        if (!this.showInputs(resolution)) return;

        this.setLoading(false);
        this.syncReactHostUserState();
    }

    private async mountCompiledWidget(compiledClassName: string, config: PanelConfig | null): Promise<void> {
        const generation = ++this.mountGeneration;
        this.destroyCompiledWidget();
        this.Spec = null;
        this.IsAuthorPreview = false;
        this.LastApprovalResult = null;

        const reg = await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(BaseDashboardPart, compiledClassName);
        if (generation !== this.mountGeneration) return;
        if (!reg?.SubClass) {
            throw new Error(`Compiled widget "${compiledClassName}" is not registered in ClassFactory.`);
        }

        const ctorMeta = (reg.SubClass as CompiledWidgetConstructor).WidgetDiscoveryMetadata;
        const regMeta = (reg.Metadata as { widgetDiscovery?: WidgetDiscoveryMetadata } | undefined)?.widgetDiscovery;
        const discovery = regMeta ?? ctorMeta;

        this.IsCompiledWidget = true;
        this.CompiledWidgetClassName = compiledClassName;
        this.HasComponent = true;

        await this.prepareWidgetHostContext(discovery?.SettingsSchema);
        if (generation !== this.mountGeneration) return;

        const declaredInputs = discovery?.Properties || discovery?.Events
            ? ComponentPartInterface({
                properties: [...(discovery.Properties ?? [])],
                events: [...(discovery.Events ?? [])],
            }).Inputs
            : [];
        const resolution = this.UpdateInputs(declaredInputs);
        const problem = PartInputProblemMessage(resolution);
        this.showingInputProblem = problem !== null;
        if (problem) {
            this.setError(problem);
            return;
        }

        this.setLoading(false);
        if (generation !== this.mountGeneration) return;

        if (this.CompiledWidgetHost) {
            this.RunInZoneAndDetectChanges(() => {
                if (generation !== this.mountGeneration || !this.CompiledWidgetHost) return;
                this.destroyCompiledWidget();
                const widgetClass = reg.SubClass as Type<CompiledWidgetComponentInstance>;
                const ref = this.CompiledWidgetHost.createComponent(widgetClass, {
                    environmentInjector: this.environmentInjector ?? undefined,
                    injector: this.injector ?? undefined,
                });
                this.compiledWidgetRef = ref;
                this.wireCompiledWidgetInstance(ref.instance, config, resolution);
                ref.changeDetectorRef.detectChanges();
            });
        }
    }

    private wireCompiledWidgetInstance(
        instance: CompiledWidgetComponentInstance,
        _config: PanelConfig | null,
        resolution: PartInputResolution | null = null,
    ): void {
        instance.PartType = this.PartType;
        instance.IsEditing = this.IsEditing;
        instance.Provider = this.Provider;
        instance.PropertyContext = this.PropertyContext;
        instance.WiredEvents = this.WiredEvents;
        instance.WidgetHostProps = this.WidgetHostProps;
        instance.UserStateScope = this.UserStateScope;
        instance.Panel = this.buildCompiledWidgetPanel(resolution);

        if (instance.PartEvent) {
            this.compiledWidgetSubscriptions.push(
                instance.PartEvent.subscribe(evt => this.PartEvent.emit(evt)),
            );
        }
        if (instance.NavigationRequested) {
            this.compiledWidgetSubscriptions.push(
                instance.NavigationRequested.subscribe(evt => this.NavigationRequested.emit(evt)),
            );
        }
        if (instance.ConfigureRequested) {
            this.compiledWidgetSubscriptions.push(
                instance.ConfigureRequested.subscribe(evt => this.ConfigureRequested.emit(evt)),
            );
        }
        if (instance.RemoveRequested) {
            this.compiledWidgetSubscriptions.push(
                instance.RemoveRequested.subscribe(evt => this.RemoveRequested.emit(evt)),
            );
        }
        if (instance.UserSettingsChanged) {
            this.compiledWidgetSubscriptions.push(
                instance.UserSettingsChanged.subscribe(settings => {
                    void this.handleWidgetSaveUserSettings(settings);
                }),
            );
        }
    }

    /**
     * Merges resolved `inputMappings` values onto `Panel.config.props` so compiled Angular widgets
     * receive both dashboard-property/wire bindings and `PartInputsEditor` fixed defaults seamlessly.
     */
    private buildCompiledWidgetPanel(resolution: PartInputResolution | null): DashboardPanel | null {
        if (!this.Panel) return null;
        if (!resolution || Object.keys(resolution.Values).length === 0) {
            return this.Panel;
        }
        const rawProps = this.Panel.config?.['props'];
        const baseProps = typeof rawProps === 'object' && rawProps !== null && IsJsonObject(rawProps)
            ? { ...rawProps }
            : {};
        const mergedProps: Record<string, unknown> = { ...baseProps };
        for (const [key, value] of Object.entries(resolution.Values)) {
            mergedProps[key] = value;
        }
        return {
            ...this.Panel,
            config: {
                ...this.Panel.config,
                props: mergedProps,
            },
        };
    }

    private async loadSpecRecord(config: PanelConfig): Promise<CachedComponentSpecRecord> {
        const name = readTrimmedString(config[COMPONENT_NAME_KEY]);
        if (!name) {
            throw new Error('No component is selected.');
        }
        const namespace = readTrimmedString(config[COMPONENT_NAMESPACE_KEY]);
        const version = readTrimmedString(config[COMPONENT_VERSION_KEY]);

        if (this.specCacheService) {
            return this.specCacheService.GetComponentRecord(
                { Name: name, Namespace: namespace, Version: version },
                this.ProviderToUse,
            );
        }
        return LoadComponentSpecRecord(config, this.ProviderToUse);
    }

    private async evaluateApprovalIfPresent(
        record: CachedComponentSpecRecord,
    ): Promise<TransitiveApprovalResult | null> {
        if (!record.HasApprovalStatusField) {
            return null;
        }
        const cacheService = this.specCacheService ?? new ComponentSpecCacheService();
        return cacheService.ResolveAndEvaluateApproval(record, this.ProviderToUse, {
            CurrentUserId: this.ProviderToUse?.CurrentUser?.ID ?? null,
            AllowAuthorPreview: this.AllowAuthorPreview,
        });
    }

    private async prepareWidgetHostContext(settingsSchema?: WidgetSettingsSchema): Promise<void> {
        const placementId = this.EffectivePlacementId;
        this.UserStateScope = BuildWidgetPlacementUserStateScope(placementId, this.DashboardId);
        const shouldHydrateFromStore =
            Boolean(this.UserSettingsStore)
            || Boolean(this.PlacementId?.trim())
            || this.IsCompiledWidget
            || IsWidgetRole(this.Spec);

        this.SavedUserSettings = placementId && shouldHydrateFromStore
            ? await LoadPlacementUserSettings(
                placementId,
                this.DashboardId,
                this.ProviderToUse,
                this.UserSettingsStore,
            )
            : {};

        const hostContext: WidgetHostContext = {
            dashboardId: this.DashboardId ?? undefined,
            userId: this.ProviderToUse?.CurrentUser?.ID,
            themeMode: resolveCurrentThemeMode(),
            isReadOnly: !this.IsEditing && this.IsAuthorPreview,
            isCompact: this.Surface === 'tray' || this.Surface === 'companion',
        };

        this.WidgetHostProps = {
            componentRole: 'widget',
            surface: this.Surface,
            placementId: placementId || 'unscoped',
            sizeClass: this.SizeClass,
            hostContext,
            userSettings: this.SavedUserSettings,
            ...(settingsSchema ? { settingsSchema } : {}),
            onOpenRecord: (request: WidgetOpenRecordRequest) => this.handleWidgetOpenRecord(request),
            onInvokeAction: (request: WidgetInvokeActionRequest) => this.handleWidgetInvokeAction(request),
            onNotify: (request: WidgetNotifyRequest) => this.handleWidgetNotify(request),
            onSaveUserSettings: (settings: JsonObject) => this.handleWidgetSaveUserSettings(settings),
        };
    }

    private syncReactHostUserState(): void {
        if (!this.reactHostRef || !this.UserStateScope) return;
        this.reactHostRef.UserStateScope = this.UserStateScope;
        this.reactHostRef.SavedUserSettings = this.SavedUserSettings;
        if (this.UserSettingsStore) {
            // When an explicit store adapter is injected (or ComponentPartComponent governs persistence
            // through UserInfoEngine), avoid bypassing the placement helper.
            this.reactHostRef.PersistUserSettings = false;
        }
    }

    /** Shows the inputs' problem, or builds the props from them. Returns false when the part stops. */
    private showInputs(resolution: PartInputResolution | null): boolean {
        const problem = PartInputProblemMessage(resolution);
        this.showingInputProblem = problem !== null;
        if (problem) {
            this.setError(problem);
            return false;
        }
        this.ComponentProps = this.buildProps(resolution);
        return true;
    }

    /** Each declared prop's mapped value, else its `defaultValue`, static placement props, events, and WidgetHostProps. */
    private buildProps(resolution: PartInputResolution | null): Record<string, unknown> {
        const props: Record<string, unknown> = {};
        const config = this.getConfig<PanelConfig>();
        const rawProps = config?.['props'];
        const staticProps = typeof rawProps === 'object' && rawProps !== null && IsJsonObject(rawProps)
            ? rawProps
            : null;

        for (const prop of this.Spec?.properties ?? []) {
            if (resolution && Object.prototype.hasOwnProperty.call(resolution.Values, prop.name)) {
                props[prop.name] = resolution.Values[prop.name];
            } else if (staticProps && Object.prototype.hasOwnProperty.call(staticProps, prop.name)) {
                props[prop.name] = staticProps[prop.name];
            } else if (prop.defaultValue !== undefined) {
                props[prop.name] = prop.defaultValue;
            }
        }
        for (const event of this.Spec?.events ?? []) {
            props[event.name] = (...args: unknown[]) => this.raiseDeclaredEvent(event, args);
        }

        if (this.WidgetHostProps && (IsWidgetRole(this.Spec) || Boolean(this.PlacementId?.trim()))) {
            props['componentRole'] = this.WidgetHostProps.componentRole;
            props['surface'] = this.WidgetHostProps.surface;
            props['placementId'] = this.WidgetHostProps.placementId;
            props['sizeClass'] = this.WidgetHostProps.sizeClass;
            props['hostContext'] = this.WidgetHostProps.hostContext;
            props['userSettings'] = this.WidgetHostProps.userSettings;
            if (this.WidgetHostProps.settingsSchema) {
                props['settingsSchema'] = this.WidgetHostProps.settingsSchema;
            }
            props['onOpenRecord'] = this.WidgetHostProps.onOpenRecord;
            props['onInvokeAction'] = this.WidgetHostProps.onInvokeAction;
            props['onNotify'] = this.WidgetHostProps.onNotify;
            props['onSaveUserSettings'] = this.WidgetHostProps.onSaveUserSettings;
        }

        return props;
    }

    private handleWidgetOpenRecord(request: WidgetOpenRecordRequest): void {
        if (!request.entityName) return;
        const compositeKey = new CompositeKey();
        if (Array.isArray(request.primaryKey)) {
            for (const pair of request.primaryKey) {
                compositeKey.KeyValuePairs.push({ FieldName: pair.fieldName, Value: pair.value });
            }
        } else {
            for (const [fieldName, value] of Object.entries(request.primaryKey)) {
                compositeKey.KeyValuePairs.push({ FieldName: fieldName, Value: value });
            }
        }
        const openMode = request.openMode === 'default' ? 'view' : 'view';
        this.RequestOpenEntityRecord(request.entityName, compositeKey.ToURLSegment(), openMode, request.openMode === 'tab');
    }

    private async handleWidgetInvokeAction(request: WidgetInvokeActionRequest): Promise<WidgetInvokeActionResult> {
        if (this.WidgetActionHandler) {
            return this.WidgetActionHandler(request);
        }
        this.emitDataChanged({ actionRequest: request });
        return {
            success: false,
            resultCode: 'NO_ACTION_HANDLER',
            message: `No host action handler configured for action "${request.actionName}".`,
        };
    }

    private handleWidgetNotify(request: WidgetNotifyRequest): void {
        if (this.WidgetNotificationHandler) {
            this.WidgetNotificationHandler(request);
            return;
        }
        this.emitDataChanged({ notificationRequest: request });
    }

    private async handleWidgetSaveUserSettings(settings: JsonObject): Promise<void> {
        const merged: JsonObject = { ...this.SavedUserSettings, ...settings };
        this.SavedUserSettings = merged;
        if (this.WidgetHostProps) {
            this.WidgetHostProps = {
                ...this.WidgetHostProps,
                userSettings: merged,
            };
        }
        if (this.compiledWidgetRef) {
            this.compiledWidgetRef.instance.WidgetHostProps = this.WidgetHostProps;
        }
        await SavePlacementUserSettings(
            this.EffectivePlacementId,
            merged,
            this.DashboardId,
            this.ProviderToUse,
            this.UserSettingsStore,
            { immediate: Boolean(this.UserSettingsStore) },
        );
    }

    /**
     * Raises a declared event with its parameters by position. An event whose parameters are all
     * empty clears the selection it set.
     */
    private raiseDeclaredEvent(event: ComponentEvent, args: unknown[]): void {
        const parameters = event.parameters ?? [];
        const values: Record<string, unknown> = {};
        parameters.forEach((p, i) => { values[p.name] = args[i]; });
        const cleared = parameters.length > 0 && parameters.every((_, i) => args[i] === null || args[i] === undefined);
        this.EmitPartEvent(event.name, cleared ? null : values);
    }

    /** An event the component raised through `callbacks.NotifyEvent` (widget intents or declared events). */
    public OnReactComponentEvent(event: ReactComponentEvent): void {
        if (this.handleWidgetBridgeEvent(event)) {
            return;
        }
        const declared = this.Spec?.events?.find(e => e.name === event.type);
        if (!declared) return;
        const payload = (event.payload ?? {}) as Record<string, unknown>;
        this.raiseDeclaredEvent(declared, (declared.parameters ?? []).map(p => payload[p.name]));
    }

    private handleWidgetBridgeEvent(event: ReactComponentEvent): boolean {
        if (event.type === WidgetEventNames.RecordOpenRequested) {
            const args = event.payload as WidgetRecordOpenRequestedArgs | undefined;
            if (args?.request && !args.cancel) {
                this.handleWidgetOpenRecord(args.request);
            }
            return true;
        }
        if (event.type === WidgetEventNames.NotificationRequested) {
            const args = event.payload as WidgetNotificationRequestedArgs | undefined;
            if (args?.request) {
                this.handleWidgetNotify(args.request);
            }
            return true;
        }
        if (event.type === WidgetEventNames.ActionRequested) {
            const args = event.payload as WidgetActionRequestedArgs | undefined;
            if (args?.request && !args.cancel) {
                void this.handleWidgetInvokeAction(args.request).then(result => {
                    args.result = result;
                });
            }
            return true;
        }
        if (event.type === WidgetEventNames.UserSettingsSaveRequested) {
            const args = event.payload as WidgetUserSettingsSaveRequestedArgs | undefined;
            if (args?.settings && !args.cancel) {
                void this.handleWidgetSaveUserSettings(args.settings);
            }
            return true;
        }
        return false;
    }

    /** The component asked to open a record. */
    public OnOpenEntityRecord(event: { entityName: string; key: CompositeKey }): void {
        if (event.entityName && event.key) {
            this.RequestOpenEntityRecord(event.entityName, event.key.ToURLSegment(), 'view', false);
        }
    }

    protected override cleanup(): void {
        this.resetRenderedState();
    }

    private resetRenderedState(): void {
        this.destroyCompiledWidget();
        this.Spec = null;
        this.IsCompiledWidget = false;
        this.CompiledWidgetClassName = null;
        this.IsAuthorPreview = false;
        this.LastApprovalResult = null;
        this.WidgetHostProps = null;
        this.UserStateScope = null;
        this.SavedUserSettings = {};
        this.ComponentProps = {};
    }

    private destroyCompiledWidget(): void {
        for (const sub of this.compiledWidgetSubscriptions) {
            sub.unsubscribe();
        }
        this.compiledWidgetSubscriptions = [];
        if (this.compiledWidgetRef) {
            this.compiledWidgetRef.destroy();
            this.compiledWidgetRef = null;
        }
        this.CompiledWidgetHost?.clear();
    }
}

function readTrimmedString<T>(value: T): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function resolveCurrentThemeMode(): 'light' | 'dark' | 'system' {
    if (typeof document === 'undefined') return 'light';
    const themeAttr = document.documentElement?.getAttribute('data-theme');
    return themeAttr === 'dark' ? 'dark' : 'light';
}
