import {
    Component,
    Input,
    Output,
    EventEmitter,
    ChangeDetectorRef,
    ViewChild,
    ViewContainerRef,
    ComponentRef,
    Type,
    AfterViewInit,
    OnDestroy
} from '@angular/core';
import { MJGlobal } from '@memberjunction/global';
import { MJDashboardPartTypeEntity } from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import type { ViewQueryPickerSelectionEvent } from '@memberjunction/ng-entity-viewer';
import { BaseConfigPanel, ConfigPanelResult } from '../../config-panels/base-config-panel';
import { QueryConfigPanelComponent } from '../../config-panels/query-config-panel.component';
import { ViewConfigPanelComponent } from '../../config-panels/view-config-panel.component';
import type { PanelConfig } from '../../models/dashboard-types';
import type { DashboardPartDialogResult } from '../part-dialog/dashboard-part-dialog.component';

/** @deprecated Use {@link DashboardPartDialogResult}. */
export type AddPanelResult = DashboardPartDialogResult;

/**
 * Dialog step type
 */
type DialogStep = 'select-type' | 'configure';

/**
 * Dialog for adding a new part to the dashboard.
 * Two-step flow: first select the part type, then configure using dynamically loaded config panels.
 *
 * Config panels are loaded via ClassFactory using DashboardPartType.ConfigDialogClass,
 * allowing new part types to be added without modifying this component.
 *
 * @deprecated Use `DashboardPartDialogComponent` (`<mj-dashboard-part-dialog Mode="add">`), which adds and edits parts on `mj-dialog`.
 */
@Component({
  standalone: false,
    selector: 'mj-add-panel-dialog',
    templateUrl: './add-panel-dialog.component.html',
    styleUrls: ['./add-panel-dialog.component.css']
})
export class AddPanelDialogComponent extends BaseAngularComponent implements AfterViewInit, OnDestroy {
    // ========================================
    // Inputs
    // ========================================

    /** Available part types to choose from */
    @Input() PartTypes: MJDashboardPartTypeEntity[] = [];

    /** @deprecated Use {@link PartTypes}. */
    @Input() set partTypes(value: MJDashboardPartTypeEntity[]) {
      this.PartTypes = value;
    }
    /** @deprecated Use {@link PartTypes}. */
    get partTypes(): MJDashboardPartTypeEntity[] {
      return this.PartTypes;
    }

    /** Whether the dialog is visible */
    @Input()
    set Visible(value: boolean) {
        const previous = this._visible;
        this._visible = value;
        if (!value && previous) {
            // Dialog closing - cleanup
            this.destroyConfigPanel();
        }
    }
    get Visible(): boolean {
        return this._visible;
    }

    /** @deprecated Use {@link Visible}. */
    get visible(): boolean {
      return this.Visible;
    }
    /** @deprecated Use {@link Visible}. */
    @Input() set visible(value: boolean) {
      this.Visible = value;
    }
    private _visible = false;

    // ========================================
    // Outputs
    // ========================================

    /** Emitted when a part is configured and ready to add */
    @Output() PanelAdded = new EventEmitter<AddPanelResult>();

    /**
     * @deprecated Use {@link PanelAdded}.
     *
     * The same emitter under the old binding name, so a template still binding
     * (panelAdded) keeps working. Must stay AFTER PanelAdded: class fields
     * initialise in order, and the other way round this captures undefined.
     */
    @Output() panelAdded = this.PanelAdded;

    /** Emitted when the dialog is cancelled */
    @Output() cancelled = new EventEmitter<void>();

    // ========================================
    // ViewChild for dynamic component loading
    // ========================================

    @ViewChild('configPanelContainer', { read: ViewContainerRef, static: false })
    ConfigPanelContainer!: ViewContainerRef;

    /** @deprecated Use {@link ConfigPanelContainer}. */
    get configPanelContainer(): ViewContainerRef {
      return this.ConfigPanelContainer;
    }
    /** @deprecated Use {@link ConfigPanelContainer}. */
    set configPanelContainer(value: ViewContainerRef) {
      this.ConfigPanelContainer = value;
    }

    // ========================================
    // State
    // ========================================

    public Step: DialogStep = 'select-type';

    /** @deprecated Use {@link Step}. */
    public get step(): DialogStep {
      return this.Step;
    }
    /** @deprecated Use {@link Step}. */
    public set step(value: DialogStep) {
      this.Step = value;
    }
    public SelectedPartType: MJDashboardPartTypeEntity | null = null;

    /** @deprecated Use {@link SelectedPartType}. */
    public get selectedPartType(): MJDashboardPartTypeEntity | null {
      return this.SelectedPartType;
    }
    /** @deprecated Use {@link SelectedPartType}. */
    public set selectedPartType(value: MJDashboardPartTypeEntity | null) {
      this.SelectedPartType = value;
    }

    /** Current config panel result (updated via configChanged event) */
    public CurrentResult: ConfigPanelResult | null = null;

    /** @deprecated Use {@link CurrentResult}. */
    public get currentResult(): ConfigPanelResult | null {
      return this.CurrentResult;
    }
    /** @deprecated Use {@link CurrentResult}. */
    public set currentResult(value: ConfigPanelResult | null) {
      this.CurrentResult = value;
    }

    /** Whether the Add Part button should be enabled */
    public CanAddPart = false;

    /** @deprecated Use {@link CanAddPart}. */
    public get canAddPart() {
      return this.CanAddPart;
    }
    /** @deprecated Use {@link CanAddPart}. */
    public set canAddPart(value) {
      this.CanAddPart = value;
    }

    /** Reference to dynamically created config panel */
    private configPanelRef: ComponentRef<BaseConfigPanel> | null = null;

    /** Pending view/query preset chosen from the quick hybrid picker on step 1. */
    private pendingPickerSelection: ViewQueryPickerSelectionEvent | null = null;

    /** Whether the view has been initialized */
    private viewInitialized = false;

    /** Error loading the config panel */
    public loadError: string | null = null;

    /** Whether config panel is loading */
    public IsLoadingPanel = false;

    /** @deprecated Use {@link IsLoadingPanel}. */
    public get isLoadingPanel() {
      return this.IsLoadingPanel;
    }
    /** @deprecated Use {@link IsLoadingPanel}. */
    public set isLoadingPanel(value) {
      this.IsLoadingPanel = value;
    }

    // ========================================
    // Constructor
    // ========================================

    constructor(private readonly cdr: ChangeDetectorRef) {
        super();
    }

    // ========================================
    // Lifecycle
    // ========================================

    ngAfterViewInit(): void {
        this.viewInitialized = true;
    }

    ngOnDestroy(): void {
        this.destroyConfigPanel();
    }

    // ========================================
    // Public Methods
    // ========================================

    /**
     * Reset the dialog to initial state
     */
    public Reset(): void {
        this.Step = 'select-type';
        this.SelectedPartType = null;
        this.CurrentResult = null;
        this.CanAddPart = false;
        this.loadError = null;
        this.IsLoadingPanel = false;
        this.pendingPickerSelection = null;
        this.destroyConfigPanel();
        this.cdr.detectChanges();
    }

    /**
     * Quick-jump handler for `<mj-view-query-picker>` on step 1: selects the matching
     * `View` or `Query` part type and pre-populates the config panel once mounted.
     */
    public OnQuickPickerSelected(event: ViewQueryPickerSelectionEvent): void {
        if (!event) {
            return;
        }
        const targetTypeName = event.Kind === 'view' ? 'View' : 'Query';
        const matchingType = this.PartTypes.find((pt) => pt.Name === targetTypeName);
        if (!matchingType) {
            return;
        }
        this.pendingPickerSelection = event;
        this.OnPartTypeSelect(matchingType);
    }

    /** @deprecated Use {@link Reset}. */
    public reset(): void {
      return this.Reset();
    }

    /**
     * Select a part type and go to configuration step
     */
    public OnPartTypeSelect(partType: MJDashboardPartTypeEntity): void {
        this.SelectedPartType = partType;
        this.CurrentResult = null;
        this.CanAddPart = false;
        this.loadError = null;
        this.Step = 'configure';
        this.cdr.detectChanges();

        // Load the config panel after view updates
        setTimeout(() => this.loadConfigPanel(), 0);
    }

    /** @deprecated Use {@link OnPartTypeSelect}. */
    public onPartTypeSelect(partType: MJDashboardPartTypeEntity): void {
      return this.OnPartTypeSelect(partType);
    }

    /**
     * Go back to type selection
     */
    public GoBack(): void {
        this.Step = 'select-type';
        this.CurrentResult = null;
        this.CanAddPart = false;
        this.loadError = null;
        this.pendingPickerSelection = null;
        this.destroyConfigPanel();
        this.cdr.detectChanges();
    }

    /** @deprecated Use {@link GoBack}. */
    public goBack(): void {
      return this.GoBack();
    }

    /**
     * Handle config changes from embedded config panel
     */
    public OnConfigChanged(result: ConfigPanelResult): void {
        this.CurrentResult = result;
        this.CanAddPart = result.isValid;
        this.cdr.detectChanges();
    }

    /** @deprecated Use {@link OnConfigChanged}. */
    public onConfigChanged(result: ConfigPanelResult): void {
      return this.OnConfigChanged(result);
    }

    /**
     * Add the configured part
     */
    public AddPart(): void {
        if (!this.SelectedPartType) return;

        // Get result from the dynamic panel
        if (this.configPanelRef) {
            const panel = this.configPanelRef.instance;
            const result = panel.getResult();

            if (!result.isValid) {
                this.CurrentResult = result;
                this.CanAddPart = false;
                this.cdr.detectChanges();
                return;
            }

            this.PanelAdded.emit({
                PartType: this.SelectedPartType,
                Config: result.config,
                Title: result.title,
                Icon: result.icon || this.SelectedPartType.Icon || 'fa-solid fa-puzzle-piece'
            });

            this.Reset();
            return;
        }

        // Handle types without a config panel - use a generic config with just the type
        this.PanelAdded.emit({
            PartType: this.SelectedPartType,
            Config: { type: this.SelectedPartType.Name },
            Title: this.SelectedPartType.Name,
            Icon: this.SelectedPartType.Icon || 'fa-solid fa-puzzle-piece'
        });
        this.Reset();
    }

    /** @deprecated Use {@link AddPart}. */
    public addPart(): void {
      return this.AddPart();
    }

    /**
     * Cancel the dialog
     */
    public onCancel(): void {
        this.Reset();
        this.cancelled.emit();
    }

    /**
     * Get the configuration type name
     */
    public GetConfigTypeName(): string {
        if (!this.SelectedPartType) return '';
        const name = this.SelectedPartType.Name;
        if (name === 'WebURL') return 'Web URL';
        return name;
    }

    /** @deprecated Use {@link GetConfigTypeName}. */
    public getConfigTypeName(): string {
      return this.GetConfigTypeName();
    }

    /**
     * Check if the selected part type has a config panel class
     */
    public HasConfigPanel(): boolean {
        return !!this.SelectedPartType?.ConfigDialogClass;
    }

    /** @deprecated Use {@link HasConfigPanel}. */
    public hasConfigPanel(): boolean {
      return this.HasConfigPanel();
    }

    // ========================================
    // Private Methods
    // ========================================

    /**
     * Dynamically load the config panel component
     */
    private async loadConfigPanel(): Promise<void> {
        this.destroyConfigPanel();

        if (!this.SelectedPartType?.ConfigDialogClass) {
            // No config panel for this type - that's okay, use defaults
            this.CanAddPart = true;
            this.cdr.detectChanges();
            return;
        }

        if (!this.viewInitialized || !this.ConfigPanelContainer) {
            this.loadError = 'View container not ready';
            this.cdr.detectChanges();
            return;
        }

        this.IsLoadingPanel = true;
        this.cdr.detectChanges();

        try {
            // Resolve the registered config panel class via ClassFactory WITHOUT instantiating
            // outside Angular's DI context (panels using inject() would throw NG0203).
            const registration = await MJGlobal.Instance.ClassFactory.GetRegistrationAsync(
                BaseConfigPanel,
                this.SelectedPartType.ConfigDialogClass
            );

            const componentClass = registration?.SubClass as Type<BaseConfigPanel> | undefined;
            if (!componentClass) {
                this.loadError = `Could not create config panel: ${this.SelectedPartType.ConfigDialogClass}`;
                this.IsLoadingPanel = false;
                this.CanAddPart = true; // Allow adding with default config
                this.cdr.detectChanges();
                return;
            }

            // Clear the container and create the component inside Angular's injection context
            this.ConfigPanelContainer.clear();
            this.configPanelRef = this.ConfigPanelContainer.createComponent<BaseConfigPanel>(componentClass);

            // Set inputs on the component (thread Provider for permission-aware pickers)
            const panel = this.configPanelRef.instance;
            panel.Provider = this.Provider;
            panel.partType = this.SelectedPartType;
            panel.panel = null; // New panel, not editing
            const picked = this.pendingPickerSelection;
            this.pendingPickerSelection = null;
            panel.config = null; // Start with defaults

            // Subscribe to config changes BEFORE applying quick-pick so CanAddPart/title stay in sync
            panel.configChanged.subscribe((result: ConfigPanelResult) => {
                this.OnConfigChanged(result);
            });

            this.IsLoadingPanel = false;
            if (picked) {
                this.applyPickerSelectionToPanel(panel, picked);
            }
            this.cdr.detectChanges();

        } catch (error) {
            this.loadError = `Failed to load config panel: ${error instanceof Error ? error.message : String(error)}`;
            this.IsLoadingPanel = false;
            this.CanAddPart = true; // Allow adding with default config
            this.cdr.detectChanges();
        }
    }

    /**
     * Applies a quick-picked View or Query through the loaded config panel so name,
     * title, validation state, and `configChanged` update consistently.
     */
    private applyPickerSelectionToPanel(panel: BaseConfigPanel, picked: ViewQueryPickerSelectionEvent): void {
        if (picked.Kind === 'view' && panel instanceof ViewConfigPanelComponent) {
            panel.OnPickerViewSelected(picked);
            return;
        }
        if (picked.Kind === 'query' && panel instanceof QueryConfigPanelComponent) {
            panel.OnPickerQuerySelected(picked);
            return;
        }
        panel.config = this.buildFallbackPanelConfig(picked);
        this.OnConfigChanged(panel.getResult());
    }

    /**
     * Builds a fallback panel config when a custom panel class is registered in place of
     * `ViewConfigPanelComponent` or `QueryConfigPanelComponent`.
     */
    private buildFallbackPanelConfig(picked: ViewQueryPickerSelectionEvent): PanelConfig {
        if (picked.Kind === 'view') {
            return {
                type: 'View',
                viewId: picked.Id,
                entityName: picked.EntityName || undefined,
            };
        }
        return {
            type: 'Query',
            queryId: picked.Id,
            queryName: picked.Name,
        };
    }

    /**
     * Destroy the dynamically created config panel
     */
    private destroyConfigPanel(): void {
        if (this.configPanelRef) {
            this.configPanelRef.destroy();
            this.configPanelRef = null;
        }
    }
}
