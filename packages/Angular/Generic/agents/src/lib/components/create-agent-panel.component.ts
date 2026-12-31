import { Component, Input, Output, EventEmitter, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { FormBuilder, FormGroup, Validators } from '@angular/forms';
import { trigger, transition, style, animate } from '@angular/animations';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { IMetadataProvider, RunView, RunViewParams } from '@memberjunction/core';
import { MJAIAgentTypeEntity, MJAIAgentPromptEntity, MJAIAgentActionEntity, MJActionEntity } from '@memberjunction/core-entities';
import { DefaultInvocationModeForAgentType, MJAIAgentEntityExtended, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { AgentChoicePage, PickerFields, PickerRow } from './agent-choice-page';

interface PanelContext {
    provider: IMetadataProvider;
    userID?: string;
    pendingPrompts: UUIDSet;
    pendingActions: UUIDSet;
}

type PickerMode = 'entity_object' | 'simple';
type PromptChoice<Mode extends PickerMode> = { entity_object: MJAIPromptEntityExtended; simple: PickerRow }[Mode];
type ActionChoice<Mode extends PickerMode> = { entity_object: MJActionEntity; simple: PickerRow }[Mode];

/**
 * Configuration for the CreateAgentPanel component.
 */
export interface CreateAgentConfig {
    /** Optional parent agent ID for creating sub-agents */
    ParentAgentId?: string;
    /** Optional parent agent name for display */
    ParentAgentName?: string;
    /** Initial name for the agent */
    InitialName?: string;
    /** Pre-selected agent type ID */
    InitialTypeId?: string;
    /** Title for the panel header */
    Title?: string;
    /** Whether to show advanced model configuration fields */
    ShowAdvancedConfig?: boolean;
}

/**
 * Result returned when an agent is created.
 */
export interface CreateAgentResult {
    /** Created agent entity (not saved to database) */
    Agent: MJAIAgentEntityExtended;
    /** Agent prompt link entities (not saved to database) */
    AgentPrompts?: MJAIAgentPromptEntity[];
    /** Agent action link entities (not saved to database) */
    AgentActions?: MJAIAgentActionEntity[];
}

/**
 * Base panel component for creating AI Agents.
 * This component contains all the logic and UI for agent creation.
 * Use CreateAgentDialogComponent or CreateAgentSlideInComponent as wrappers.
 *
 * Features:
 * - Creates both top-level agents and sub-agents
 * - Agent type selection with loaded types from AIEngineBase
 * - Basic info: Name, Description, Status, Execution Mode
 * - Advanced model configuration (optional)
 * - Linked prompts and actions management
 * - Returns unsaved entities for parent to handle atomically
 *
 * Usage:
 * ```html
 * <mj-create-agent-panel
 *     [Config]="{ Title: 'Create Agent' }"
 *     (Created)="onAgentCreated($event)"
 *     (Cancelled)="onCancel()">
 * </mj-create-agent-panel>
 * ```
 */
@Component({
  standalone: false,
    selector: 'mj-create-agent-panel',
    templateUrl: './create-agent-panel.component.html',
    styleUrls: ['./create-agent-panel.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    animations: [
        trigger('slideDown', [
            transition(':enter', [
                style({ opacity: 0, transform: 'translateY(-8px)' }),
                animate('200ms ease-out', style({ opacity: 1, transform: 'translateY(0)' }))
            ]),
            transition(':leave', [
                animate('150ms ease-in', style({ opacity: 0, transform: 'translateY(-8px)' }))
            ])
        ]),
        trigger('fadeIn', [
            transition(':enter', [
                style({ opacity: 0 }),
                animate('200ms ease-out', style({ opacity: 1 }))
            ])
        ])
    ]
})
export class CreateAgentPanelComponent<Mode extends PickerMode = 'entity_object'> extends BaseAngularComponent implements OnInit, OnDestroy {
    // =========================================================================
    // Inputs & Outputs
    // =========================================================================

    /**
     * Shape of Available*, Filtered* and Linked* items at initialization. Direct users
     * retain full entities by default. The dialog and slide-in only need display rows.
     * Created always emits a new agent and full, unsaved link entities.
     */
    @Input() PickerResultType?: Mode;

    // Keep BaseAngularComponent.Provider as the source of truth. A different connection
    // starts a new form, including when the previous form is still loading.
    @Input('Provider')
    protected set PanelProvider(provider: IMetadataProvider | null) {
        if (this.Provider === provider) return;
        this.Provider = provider;
        if (this.Form) this.restartForProvider();
    }

    private _config: CreateAgentConfig = {};

    @Input()
    set Config(value: CreateAgentConfig) {
        this._config = value || {};
        this.applyConfig();
    }
    get Config(): CreateAgentConfig {
        return this._config;
    }

    /** Emitted when agent is successfully created (returns unsaved entities) */
    @Output() Created = new EventEmitter<CreateAgentResult>();

    /** Emitted when user cancels the creation */
    @Output() Cancelled = new EventEmitter<void>();

    // =========================================================================
    // Public State
    // =========================================================================

    public Form!: FormGroup;
    public IsLoading = true;
    public IsSubmitting = false;
    public AgentTypes: MJAIAgentTypeEntity[] = [];
    public LinkedPrompts: PromptChoice<Mode>[] = [];
    public LinkedActions: ActionChoice<Mode>[] = [];
    public ShowAdvancedConfig = false;
    public ErrorMessage: string | null = null;

    // =========================================================================
    // Private State
    // =========================================================================

    private destroy$ = new Subject<void>();
    private context?: PanelContext;
    private agentEntity: MJAIAgentEntityExtended | null = null;
    private agentPromptLinks: MJAIAgentPromptEntity[] = [];
    private agentActionLinks: MJAIAgentActionEntity[] = [];
    private availablePrompts: PromptChoice<Mode>[] = [];
    private availableActions: ActionChoice<Mode>[] = [];

    constructor(
        private fb: FormBuilder,
        private cdr: ChangeDetectorRef
    ) {
        super();
    }

    // =========================================================================
    // Lifecycle
    // =========================================================================

    ngOnInit(): void {
        this.initializeForm();
        this.loadData();
    }

    ngOnDestroy(): void {
        this.context = undefined;
        this.PromptPage.Cancel();
        this.ActionPage.Cancel();
        this.destroy$.next();
        this.destroy$.complete();
    }

    // =========================================================================
    // Initialization
    // =========================================================================

    private restartForProvider(): void {
        this.destroy$.next(); // Stop watching the previous form before replacing it.
        this.agentEntity = null;
        this.AgentTypes = [];
        this.LinkedPrompts = [];
        this.LinkedActions = [];
        this.agentPromptLinks = [];
        this.agentActionLinks = [];
        this.availablePrompts = [];
        this.availableActions = [];
        this.FilteredPrompts = [];
        this.FilteredActions = [];
        this.OnClosePromptSelector();
        this.OnCloseActionSelector();
        this.initializeForm();
        this.applyConfig();
        void this.loadData();
    }

    private isCurrent(context: PanelContext | undefined): context is PanelContext {
        return !!context && context === this.context && context.provider === this.ProviderToUse &&
            UUIDsEqual(context.userID, context.provider?.CurrentUser?.ID);
    }

    private initializeForm(): void {
        this.Form = this.fb.group({
            name: ['', [Validators.required, Validators.maxLength(255)]],
            description: [''],
            typeId: ['', Validators.required],
            status: ['Pending'],
            executionMode: ['Sequential'],
            purpose: [''],
            userMessage: [''],
            modelSelectionMode: ['Agent Type'],
            temperature: [0.1, [Validators.min(0), Validators.max(2)]],
            topP: [0.1, [Validators.min(0), Validators.max(1)]],
            topK: [40, [Validators.min(1), Validators.max(100)]],
            maxTokens: [4000, [Validators.min(1), Validators.max(32000)]],
            enableCaching: [false],
            cacheTTL: [3600, [Validators.min(60), Validators.max(86400)]]
        });

        // Watch for form changes
        this.Form.valueChanges
            .pipe(takeUntil(this.destroy$))
            .subscribe(() => this.syncEntityFromForm());
    }

    private applyConfig(): void {
        if (!this.Form) return;

        if (this._config.InitialName) {
            this.Form.patchValue({ name: this._config.InitialName });
        }
        if (this._config.InitialTypeId) {
            this.Form.patchValue({ typeId: this._config.InitialTypeId });
        }
        if (this._config.ShowAdvancedConfig !== undefined) {
            this.ShowAdvancedConfig = this._config.ShowAdvancedConfig;
        }
    }

    private async loadData(): Promise<void> {
        this.IsLoading = true;
        this.ErrorMessage = null;
        this.cdr.markForCheck();

        const provider = this.ProviderToUse;
        const context: PanelContext = {
            provider, userID: provider?.CurrentUser?.ID,
            pendingPrompts: new UUIDSet(), pendingActions: new UUIDSet()
        };
        this.context = context;
        try {
            const engine = AIEngineBase.GetProviderInstance(provider, AIEngineBase) as AIEngineBase;
            await engine.Config(false, provider.CurrentUser, provider);
            if (!this.isCurrent(context)) return;
            if (engine.ProviderToUse !== provider || (engine.ContextUser && !UUIDsEqual(engine.ContextUser.ID, context.userID))) {
                throw new Error('AI agent types belong to a different provider or user.');
            }
            const types = engine.AgentTypes;

            const rv = RunView.FromMetadataProvider(provider);
            const [prompts, actions] = await rv.RunViews<PromptChoice<Mode> | ActionChoice<Mode>>([
                this.pickerQuery('MJ: AI Prompts'),
                this.pickerQuery('MJ: Actions')
            ]);

            if (!this.isCurrent(context)) return;
            const agent = await provider.GetEntityObject<MJAIAgentEntityExtended>('MJ: AI Agents', provider.CurrentUser);
            if (!this.isCurrent(context)) return;

            this.AgentTypes = types;
            this.PromptPage.SetInitialResult(prompts);
            this.ActionPage.SetInitialResult(actions);
            // RunViews has one row type for the batch. Narrow each result by its request position.
            this.availablePrompts = prompts.Success && prompts.Results ? prompts.Results as PromptChoice<Mode>[] : [];
            this.availableActions = actions.Success && actions.Results ? actions.Results as ActionChoice<Mode>[] : [];

            // Set default type if not specified and types are available
            if (!this._config.InitialTypeId && this.AgentTypes.length > 0) {
                this.Form.patchValue({ typeId: this.AgentTypes[0].ID });
            }

            this.initializeAgentEntity(agent);
        } catch (error) {
            if (!this.isCurrent(context)) return;
            console.error('Error loading agent creation data:', error);
            this.ErrorMessage = 'Failed to load agent creation data. Please try again.';
        } finally {
            if (this.isCurrent(context)) {
                this.IsLoading = false;
                this.cdr.markForCheck();
            } else if (context === this.context) {
                // A programmatic provider assignment or principal change can bypass the input setter.
                this.restartForProvider();
            }
        }
    }

    private pickerQuery(entityName: string): RunViewParams {
        return {
            EntityName: entityName,
            ExtraFilter: `Status = 'Active'`,
            OrderBy: 'Name ASC, ID ASC',
            MaxRows: AgentChoicePage.INITIAL_ROWS,
            ResultType: this.PickerResultType ?? 'entity_object',
            ...(this.PickerResultType === 'simple' && { Fields: [...PickerFields] })
        };
    }

    private initializeAgentEntity(agent: MJAIAgentEntityExtended): void {
        this.agentEntity = agent;
        this.agentEntity.NewRecord();

        // Set defaults
        this.agentEntity.Status = 'Pending';
        this.agentEntity.ExecutionMode = 'Sequential';
        this.agentEntity.ExposeAsAction = false;
        this.agentEntity.ModelSelectionMode = 'Agent Type';

        // Set parent if creating sub-agent
        if (this._config.ParentAgentId) {
            this.agentEntity.ParentID = this._config.ParentAgentId;
        }

        // Set model config defaults
        this.agentEntity.Set('Temperature', 0.1);
        this.agentEntity.Set('TopP', 0.1);
        this.agentEntity.Set('TopK', 40);
        this.agentEntity.Set('MaxTokensPerRun', 4000);
        this.agentEntity.Set('EnableCaching', false);
        this.agentEntity.Set('CacheTTLSeconds', 3600);
    }

    private syncEntityFromForm(): void {
        if (!this.agentEntity) return;

        const v = this.Form.value;
        this.agentEntity.Name = v.name;
        this.agentEntity.Description = v.description || '';
        this.agentEntity.TypeID = v.typeId;
        // This form has no control for the mode, so it follows the chosen type.
        this.agentEntity.InvocationMode = DefaultInvocationModeForAgentType(
            this.AgentTypes.find(type => UUIDsEqual(type.ID, v.typeId))?.Name
        );
        this.agentEntity.Status = v.status;
        this.agentEntity.ExecutionMode = v.executionMode;
        this.agentEntity.Set('Purpose', v.purpose || '');
        this.agentEntity.Set('UserMessage', v.userMessage || '');
        this.agentEntity.ModelSelectionMode = v.modelSelectionMode;
        this.agentEntity.Set('Temperature', v.temperature);
        this.agentEntity.Set('TopP', v.topP);
        this.agentEntity.Set('TopK', v.topK);
        this.agentEntity.Set('MaxTokensPerRun', v.maxTokens);
        this.agentEntity.Set('EnableCaching', v.enableCaching);
        this.agentEntity.Set('CacheTTLSeconds', v.cacheTTL);
    }

    // =========================================================================
    // Public Methods
    // =========================================================================

    public get IsSubAgent(): boolean {
        return !!this._config.ParentAgentId;
    }

    public get Title(): string {
        if (this._config.Title) return this._config.Title;
        return this.IsSubAgent ? 'Create Sub-Agent' : 'Create New Agent';
    }

    public get IsLinking(): boolean {
        return !!(this.context?.pendingPrompts.Size || this.context?.pendingActions.Size);
    }

    public get LinkedPromptCount(): number {
        return this.LinkedPrompts.length;
    }

    public get LinkedActionCount(): number {
        return this.LinkedActions.length;
    }

    public get AvailablePrompts(): PromptChoice<Mode>[] {
        return this.availablePrompts;
    }

    public get AvailableActions(): ActionChoice<Mode>[] {
        return this.availableActions;
    }

    public OnAdvancedConfigExpandedChange(expanded: boolean): void {
        this.ShowAdvancedConfig = expanded;
        this.cdr.markForCheck();
    }

    public TrackById(_index: number, item: { ID: string }): string {
        return item.ID;
    }

    // =========================================================================
    // Prompt Management
    // =========================================================================

    public readonly PromptPage = new AgentChoicePage();
    public ShowPromptSelector = false;
    public PromptSearchQuery = '';
    public FilteredPrompts: PromptChoice<Mode>[] = [];

    public OnOpenPromptSelector(): void {
        this.ShowPromptSelector = true;
        this.PromptSearchQuery = '';
        this.OnPromptSearchChanged();
    }

    public OnClosePromptSelector(): void {
        this.PromptPage.Cancel();
        this.ShowPromptSelector = false;
        this.PromptSearchQuery = '';
        this.cdr.markForCheck();
    }

    public OnPromptSearchChanged(start?: number): void {
        const context = this.context;
        if (!this.agentEntity || !this.isCurrent(context)) return;
        this.PromptPage.Show({
            Provider: context.provider,
            View: this.pickerQuery('MJ: AI Prompts'),
            Available: this.availablePrompts,
            Linked: this.LinkedPrompts,
            Query: this.PromptSearchQuery,
            IsCurrent: () => this.isCurrent(context),
            Publish: rows => {
                this.FilteredPrompts = rows;
                this.cdr.markForCheck();
            }
        }, start);
    }

    public async OnSelectPrompt(prompt: PromptChoice<Mode>): Promise<void> {
        const context = this.context;
        if (!this.agentEntity || !this.isCurrent(context)) return;
        const pending = context.pendingPrompts;
        const linked = () => this.LinkedPrompts.some(item => UUIDsEqual(item.ID, prompt.ID));
        if (pending.Has(prompt.ID) || linked()) return;

        this.ErrorMessage = null;
        pending.Add(prompt.ID);
        try {
            const md = context.provider;
            const link = await md.GetEntityObject<MJAIAgentPromptEntity>('MJ: AI Agent Prompts', md.CurrentUser);
            if (!this.isCurrent(context) || linked()) return;
            link.NewRecord();
            link.AgentID = this.agentEntity.ID;
            link.PromptID = prompt.ID;
            link.Status = 'Active';
            link.ExecutionOrder = this.agentPromptLinks.length + 1;
            this.LinkedPrompts.push(prompt);
            this.agentPromptLinks.push(link);
            this.OnClosePromptSelector();
        } catch {
            if (this.isCurrent(context)) this.ErrorMessage = 'Failed to link the prompt. Please try again.';
        } finally {
            pending.Delete(prompt.ID);
            if (this.isCurrent(context)) this.cdr.markForCheck();
        }
    }

    private normalizePromptOrder(): void {
        this.agentPromptLinks.forEach((link, index) => link.ExecutionOrder = index + 1);
    }

    public RemovePrompt(prompt: PromptChoice<Mode>): void {
        const index = this.LinkedPrompts.findIndex(p => UUIDsEqual(p.ID, prompt.ID));
        if (index >= 0) {
            this.LinkedPrompts.splice(index, 1);
        }

        const linkIndex = this.agentPromptLinks.findIndex(ap => UUIDsEqual(ap.PromptID, prompt.ID));
        if (linkIndex >= 0) {
            this.agentPromptLinks.splice(linkIndex, 1);
            this.normalizePromptOrder();
        }

        this.cdr.markForCheck();
    }

    // =========================================================================
    // Action Management
    // =========================================================================

    public readonly ActionPage = new AgentChoicePage();
    public ShowActionSelector = false;
    public ActionSearchQuery = '';
    public FilteredActions: ActionChoice<Mode>[] = [];

    public OnOpenActionSelector(): void {
        this.ShowActionSelector = true;
        this.ActionSearchQuery = '';
        this.OnActionSearchChanged();
    }

    public OnCloseActionSelector(): void {
        this.ActionPage.Cancel();
        this.ShowActionSelector = false;
        this.ActionSearchQuery = '';
        this.cdr.markForCheck();
    }

    public OnActionSearchChanged(start?: number): void {
        const context = this.context;
        if (!this.agentEntity || !this.isCurrent(context)) return;
        this.ActionPage.Show({
            Provider: context.provider,
            View: this.pickerQuery('MJ: Actions'),
            Available: this.availableActions,
            Linked: this.LinkedActions,
            Query: this.ActionSearchQuery,
            IsCurrent: () => this.isCurrent(context),
            Publish: rows => {
                this.FilteredActions = rows;
                this.cdr.markForCheck();
            }
        }, start);
    }

    public async OnSelectAction(action: ActionChoice<Mode>): Promise<void> {
        const context = this.context;
        if (!this.agentEntity || !this.isCurrent(context)) return;
        const pending = context.pendingActions;
        const linked = () => this.LinkedActions.some(item => UUIDsEqual(item.ID, action.ID));
        if (pending.Has(action.ID) || linked()) return;

        this.ErrorMessage = null;
        pending.Add(action.ID);
        try {
            const md = context.provider;
            const link = await md.GetEntityObject<MJAIAgentActionEntity>('MJ: AI Agent Actions', md.CurrentUser);
            if (!this.isCurrent(context) || linked()) return;
            link.NewRecord();
            link.AgentID = this.agentEntity.ID;
            link.ActionID = action.ID;
            link.Status = 'Active';
            this.LinkedActions.push(action);
            this.agentActionLinks.push(link);
            this.OnCloseActionSelector();
        } catch {
            if (this.isCurrent(context)) this.ErrorMessage = 'Failed to link the action. Please try again.';
        } finally {
            pending.Delete(action.ID);
            if (this.isCurrent(context)) this.cdr.markForCheck();
        }
    }

    public RemoveAction(action: ActionChoice<Mode>): void {
        const index = this.LinkedActions.findIndex(a => UUIDsEqual(a.ID, action.ID));
        if (index >= 0) {
            this.LinkedActions.splice(index, 1);
        }

        const linkIndex = this.agentActionLinks.findIndex(aa => UUIDsEqual(aa.ActionID, action.ID));
        if (linkIndex >= 0) {
            this.agentActionLinks.splice(linkIndex, 1);
        }

        this.cdr.markForCheck();
    }

    // =========================================================================
    // Form Actions
    // =========================================================================

    public OnSubmit(): void {
        if (this.Form.invalid || !this.agentEntity || this.IsSubmitting || this.IsLinking || !this.isCurrent(this.context)) {
            // Mark all fields as touched to show validation errors
            this.Form.markAllAsTouched();
            this.cdr.markForCheck();
            return;
        }

        this.IsSubmitting = true;
        this.cdr.markForCheck();

        try {
            // Sync final form values to entity
            this.syncEntityFromForm();
            this.normalizePromptOrder();

            // Emit result with unsaved entities
            const result: CreateAgentResult = {
                Agent: this.agentEntity,
                AgentPrompts: this.agentPromptLinks.length > 0 ? this.agentPromptLinks : undefined,
                AgentActions: this.agentActionLinks.length > 0 ? this.agentActionLinks : undefined
            };

            this.Created.emit(result);

        } catch (error) {
            console.error('Error creating agent:', error);
            this.ErrorMessage = 'Failed to create agent. Please try again.';
        } finally {
            this.IsSubmitting = false;
            this.cdr.markForCheck();
        }
    }

    public OnCancel(): void {
        this.Cancelled.emit();
    }
}
