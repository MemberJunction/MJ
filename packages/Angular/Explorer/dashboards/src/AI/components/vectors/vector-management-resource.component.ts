/**
 * @fileoverview Vector Management Resource Component
 *
 * Dashboard resource for managing vector databases and entity vectorization.
 * Displays KPI cards (total vectors, entities synced, last sync, avg embedding time),
 * an entity sync table, and sidebar panels for DB health, embedding model info,
 * and storage usage.
 */

import { Component, ChangeDetectorRef, OnDestroy, AfterViewInit, Input, ViewChild, ElementRef, inject } from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { EntityInfo, Metadata, RunView } from '@memberjunction/core';
import {
    ResourceData,
    MJEntityDocumentEntity,
    MJVectorDatabaseEntity,
    MJVectorIndexEntity,
    MJAIModelEntity,
    MJTemplateEntity,
    MJTemplateContentEntity,
    KnowledgeHubMetadataEngine
} from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual, NormalizeUUID, EscapeSQLString } from '@memberjunction/global';
import { BaseResourceComponent, NavigationService, ActivityService } from '@memberjunction/ng-shared';
import { ViewToggleOption } from '@memberjunction/ng-ui-components';
import { KPICardData } from '../widgets/kpi-card.component';
import { GraphQLDataProvider, GraphQLAIClient } from '@memberjunction/graphql-dataprovider';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { MJScheduledJobEntity } from '@memberjunction/core-entities';
import { BuildSingleStaticParamConfiguration, ResolveActionJobTypeID } from '../../../shared/action-scheduled-job';
import { CronToHumanReadable } from '../autotagging/shared/classify.format';
import { BuildAutoVectorIndexName, FindMatchingVectorIndex } from './vector-index-auto';
import {
    ChosenIndexForSave,
    IndexesForSelection,
    SelectDatabase,
    SelectEmbeddingModel,
    SelectIndex,
    VectorIndexOption,
    VectorStoreSelection,
} from './vector-store-selection';
import {
    BuildVectorAgentContext,
    ResolveSyncRow,
    ResolveSyncTarget,
    VectorSyncTargetCandidate,
} from './vector-management-agent-context';
import { ValidateStringParam } from '../../../shared/agent-tool-validation';
import { WithoutSensitiveFields, SensitiveFieldsInTemplate, VectorFieldPurpose } from './sensitive-fields';
import {
    ENTITY_DOCUMENT_TYPE_BY_USE_CASE,
    MAX_TEMPLATE_FIELDS,
    CapSelectedFields,
    EntityDocumentTypeForUseCase,
    SuggestionUseCaseForDocumentType,
    IsVectorizableEntity,
    SuggestedMatchThresholds,
    TemplateFieldCapRefusal,
    FindOtherActiveSearchDocument,
    SecondSearchDocumentWarning,
    SelectedTemplateFieldPaths,
} from './vector-document-rules';

/** Flattened row for the entity sync table */
interface EntitySyncRow {
    EntityDocumentID: string;
    EntityName: string;
    DocumentName: string;
    /** Entity Document Type name, e.g. 'Search'. Fixed at creation, shown read-only. */
    DocumentType: string;
    VectorCount: number;
    LastSynced: Date | null;
    Status: 'Synced' | 'Syncing' | 'Error' | 'Pending';
    /** Percent complete during active sync (0-100) */
    PercentComplete: number;
    /** Pipeline run ID for tracking active subscription */
    PipelineRunID?: string;
    /** False when the document names no vector index, without which a sync always fails. */
    CanSync: boolean;
}

/** Sidebar embedding model summary */
interface EmbeddingModelInfo {
    Name: string;
    Dimensions: number | null;
}

/** Result from AI document suggestion */
interface DocumentSuggestionResult {
    template: string;
    selectedFields: string[];
    selectedRelationships?: { name: string; fields: string[] }[];
    potentialMatchThreshold: number;
    absoluteMatchThreshold: number;
    reasoning: string;
}

@RegisterClass(BaseResourceComponent, 'VectorManagementResource')
@Component({
    standalone: false,
    selector: 'app-vector-management-resource',
    templateUrl: './vector-management-resource.component.html',
    styleUrls: ['./vector-management-resource.component.css']
})
export class VectorManagementResourceComponent extends BaseResourceComponent implements AfterViewInit, OnDestroy {
    private cdr = inject(ChangeDetectorRef);
    private activityService = inject(ActivityService);
    protected override navigationService = inject(NavigationService);
    protected override destroy$ = new Subject<void>();

    /**
     * How long a sync may go without a progress event before the tab stops waiting. Reaching it does
     * not mean the sync finished (see subscribeToPipelineProgress).
     */
    private static readonly SYNC_SILENCE_LIMIT_MS = 2 * 60 * 1000;

    /** View mode: 'index' = Option A (shared index as hero, entity docs as children),
     *  'operations' = Option C (operations monitoring with real-time sync status) */
    public ViewMode: 'index' | 'operations' = 'index';

    public readonly VectorViewOptions: ViewToggleOption[] = [
        { key: 'index', icon: 'fa-solid fa-cubes', title: 'Index View' },
        { key: 'operations', icon: 'fa-solid fa-gauge-high', title: 'Operations View' }
    ];

    /**
     * When true, renders only the body content (no chrome). Set by parent shells
     * that embed this resource. See plans/explorer-chrome-conventions.md Section 5.
     */
    @Input() HideToolbar = false;

    /** Toggle between view modes */
    public ToggleViewMode(): void {
        this.ViewMode = this.ViewMode === 'index' ? 'operations' : 'index';
        if (!this.HideToolbar) {
            this.UpdateQueryParams({ view: this.ViewMode !== 'index' ? this.ViewMode : null });
        }
        this.cdr.detectChanges();
    }

    // --- Loading state ---
    public IsLoading = true;

    // --- KPI card data ---
    public KPICards: KPICardData[] = [];

    // --- Entity sync table ---
    public SyncRows: EntitySyncRow[] = [];
    public SyncingIds = new Set<string>();

    // --- Sidebar data ---
    public VectorDBName = '';
    public VectorDBStatus: 'Healthy' | 'Degraded' | 'Offline' = 'Healthy';
    /** Human-readable explanation of the current health status (shown as helper text / tooltip). */
    public VectorDBStatusReason = '';
    public EmbeddingModel: EmbeddingModelInfo = { Name: '', Dimensions: null };
    public StorageUsagePercent = 0;
    public TotalVectors = 0;

    // --- Edit Entity Document Panel ---
    public ShowEditPanel = false;
    public IsEditSaving = false;
    public IsEditDeleting = false;
    public EditDocID = '';
    public EditDocName = '';
    public EditDocEntityName = '';
    public EditDocVectorDBID = '';
    public EditDocAIModelID = '';
    public EditDocVectorIndexID = '';
    public EditDocStatus = '';
    public EditDocTemplate = '';
    /** Entity Document Type of the document being edited. Fixed at creation, shown read-only. */
    public EditDocType = '';
    public IsEditRegenerating = false;

    /** Parse {{ FieldName }} patterns from the edit panel's template */
    public get EditDocSelectedFields(): string[] {
        return SelectedTemplateFieldPaths(this.EditDocTemplate);
    }

    // --- Zero Vector Indexes Warning ---
    public ShowNoIndexWarning = false;

    /** Open the edit panel for an entity document */
    public async OpenEditPanel(entityDocumentId: string): Promise<void> {
        const doc = this.entityDocuments.find(d => UUIDsEqual(d.ID, entityDocumentId));
        if (!doc) return;
        this.EditDocID = doc.ID;
        this.EditDocName = doc.Name;
        this.EditDocEntityName = doc.Entity || '';
        this.EditDocVectorDBID = doc.VectorDatabaseID ?? '';
        this.EditDocAIModelID = doc.AIModelID ?? '';
        this.EditDocVectorIndexID = doc.VectorIndexID || '';
        this.EditDocStatus = doc.Status;
        this.EditDocType = doc.Type || '';
        this.EditDocTemplate = '';
        this.IsEditRegenerating = false;
        this.ShowEditPanel = true;
        this.cdr.detectChanges();

        // Load the template text from Template Contents
        await this.loadEditDocTemplate(doc.TemplateID);
    }

    /** Load the template text for the edit panel from the associated Template Contents record */
    private async loadEditDocTemplate(templateId: string): Promise<void> {
        if (!templateId) return;
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const result = await rv.RunView<{ TemplateText: string }>({
                EntityName: 'MJ: Template Contents',
                ExtraFilter: `TemplateID='${templateId}'`,
                Fields: ['TemplateText'],
                ResultType: 'simple',
                OrderBy: 'Priority ASC',
                MaxRows: 1,
                SkipTotalRowCount: true,
            });
            if (result.Success && result.Results.length > 0 && result.Results[0].TemplateText) {
                this.EditDocTemplate = result.Results[0].TemplateText;
                this.cdr.detectChanges();
            }
        } catch (error) {
            console.warn('[VectorManagement] Could not load template text:', error);
        }
    }

    public CloseEditPanel(): void {
        this.ShowEditPanel = false;
        this.cdr.detectChanges();
    }

    public async SaveEditedDocument(): Promise<void> {
        this.IsEditSaving = true;
        this.cdr.detectChanges();
        try {
            const md = this.ProviderToUse;
            const doc = await md.GetEntityObject<MJEntityDocumentEntity>('MJ: Entity Documents');
            const loaded = await doc.Load(this.EditDocID);
            if (!loaded) throw new Error('Could not load entity document');

            doc.Name = this.EditDocName;
            const vectorDatabaseID = this.EditDocVectorDBID || null;
            const aiModelID = this.EditDocAIModelID || null;
            doc.VectorDatabaseID = vectorDatabaseID;
            doc.AIModelID = aiModelID;
            // "Auto (create/find matching index)" resolves to a real index for this DB + model, so the
            // syncer always has one to write into; without both parts there is nothing to match.
            // A chosen index counts only when it matches the database and model shown.
            const chosenIndex = ChosenIndexForSave(this.editSelection, this.AvailableVectorIndexes);
            doc.VectorIndexID = chosenIndex
                ? chosenIndex.ID
                : (vectorDatabaseID && aiModelID
                    ? await this.resolveOrCreateVectorIndex(vectorDatabaseID, aiModelID, this.EditDocEntityName)
                    : null);
            doc.Status = this.EditDocStatus as 'Active' | 'Inactive';
            if (doc.Status === 'Active' && this.EditDocType.trim().toLowerCase() === 'search') {
                this.warnIfSecondSearchDocument(doc.EntityID, doc.ID, doc.__mj_CreatedAt);
            }

            const saved = await doc.Save();
            if (saved) {
                // Also save updated template text if changed
                await this.saveEditDocTemplate(doc.TemplateID);
                MJNotificationService.Instance.CreateSimpleNotification('Entity document updated', 'success', 2500);
                this.ShowEditPanel = false;
                await this.LoadData(true);
            } else {
                const msg = doc.LatestResult?.CompleteMessage || 'Unknown error';
                MJNotificationService.Instance.CreateSimpleNotification(`Save failed: ${msg}`, 'error', 5000);
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            MJNotificationService.Instance.CreateSimpleNotification(`Error: ${msg}`, 'error', 5000);
        } finally {
            this.IsEditSaving = false;
            this.cdr.detectChanges();
        }
    }

    /** Save the edited template text back to the Template Contents record */
    private async saveEditDocTemplate(templateId: string): Promise<void> {
        if (!templateId || !this.EditDocTemplate) return;
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const result = await rv.RunView<MJTemplateContentEntity>({
                EntityName: 'MJ: Template Contents',
                ExtraFilter: `TemplateID='${templateId}'`,
                ResultType: 'entity_object',
                OrderBy: 'Priority ASC',
                MaxRows: 1,
                SkipTotalRowCount: true,
            });
            if (result.Success && result.Results.length > 0) {
                const content = result.Results[0];
                content.TemplateText = this.EditDocTemplate;
                await content.Save();
            }
        } catch (error) {
            console.warn('[VectorManagement] Could not save template text:', error);
        }
    }

    /** Regenerate the template using AI for the current edit panel entity */
    public async RegenerateTemplate(): Promise<void> {
        if (!this.EditDocEntityName || this.IsEditRegenerating) return;

        // Ask for the use case this document's type stands for, so the regenerated template
        // still matches the type. Refuse rather than fall back to another use case.
        const useCase = SuggestionUseCaseForDocumentType(this.EditDocType);
        if (!useCase) {
            MJNotificationService.Instance.CreateSimpleNotification(
                `Can't regenerate: documents of type "${this.EditDocType || 'unknown'}" have no AI template use case.`,
                'error', 5000
            );
            return;
        }

        this.IsEditRegenerating = true;
        this.cdr.detectChanges();

        try {
            const result = await this.callSuggestionPrompt(this.EditDocEntityName, useCase);
            if (result) {
                this.EditDocTemplate = result.template;
                MJNotificationService.Instance.CreateSimpleNotification(
                    'Template regenerated with AI. Review and save to apply.',
                    'info', 3000
                );
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            MJNotificationService.Instance.CreateSimpleNotification(`Regeneration failed: ${msg}`, 'error', 5000);
        } finally {
            this.IsEditRegenerating = false;
            this.cdr.detectChanges();
        }
    }

    /** Handle template edits from the edit panel's code editor */
    public OnEditTemplateChange(newValue: string): void {
        this.EditDocTemplate = newValue;
    }

    public async DeleteEntityDocument(): Promise<void> {
        this.IsEditDeleting = true;
        this.cdr.detectChanges();
        try {
            const md = this.ProviderToUse;
            const doc = await md.GetEntityObject<MJEntityDocumentEntity>('MJ: Entity Documents');
            const loaded = await doc.Load(this.EditDocID);
            if (!loaded) throw new Error('Could not load entity document');

            const deleted = await doc.Delete();
            if (deleted) {
                MJNotificationService.Instance.CreateSimpleNotification('Entity document deleted', 'success', 2500);
                this.ShowEditPanel = false;
                await this.LoadData(true);
            } else {
                MJNotificationService.Instance.CreateSimpleNotification('Delete failed', 'error', 3000);
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            MJNotificationService.Instance.CreateSimpleNotification(`Error: ${msg}`, 'error', 5000);
        } finally {
            this.IsEditDeleting = false;
            this.cdr.detectChanges();
        }
    }

    // --- Schedule Sync Dialog ---
    public ShowScheduleSyncDialog = false;
    public ScheduleSyncSaving = false;
    public ScheduleSyncDocID = '';
    public ScheduleSyncDocName = '';
    public ScheduleSyncCron = '0 2 * * *';
    public ScheduleSyncEnabled = true;

    /** Opens the schedule sync dialog for a specific entity document */
    public OpenScheduleSyncDialog(entityDocumentId: string): void {
        const doc = this.entityDocuments.find(d => UUIDsEqual(d.ID, entityDocumentId));
        if (!doc) return;
        this.ScheduleSyncDocID = doc.ID;
        this.ScheduleSyncDocName = doc.Entity || doc.Name;
        this.ScheduleSyncCron = '0 2 * * *';
        this.ScheduleSyncEnabled = true;
        this.ShowScheduleSyncDialog = true;
        this.cdr.detectChanges();
    }

    /** Closes the schedule sync dialog */
    public CloseScheduleSyncDialog(): void {
        this.ShowScheduleSyncDialog = false;
        this.ScheduleSyncDocID = '';
        this.cdr.detectChanges();
    }

    /** Returns a human-readable description of a cron expression */
    public GetScheduleCronPreview(cron: string): string {
        return CronToHumanReadable(cron);
    }

    /** Saves a new Scheduled Job (type: Action) for vectorizing the selected entity document */
    public async SaveScheduleSync(): Promise<void> {
        if (this.ScheduleSyncSaving || !this.ScheduleSyncDocID) return;
        this.ScheduleSyncSaving = true;
        this.cdr.detectChanges();

        try {
            const actionID = await this.findVectorizeActionID();
            if (!actionID) {
                MJNotificationService.Instance.CreateSimpleNotification(
                    'Could not find the "__VectorizeEntity" action. Please check action configuration.',
                    'error', 5000
                );
                return;
            }

            const md = this.ProviderToUse;

            // Resolve the 'Action' scheduled-job type
            const jobTypeID = await ResolveActionJobTypeID(md);
            if (!jobTypeID) {
                MJNotificationService.Instance.CreateSimpleNotification(
                    'Could not find the "Action" scheduled job type. Please check scheduling configuration.',
                    'error', 5000
                );
                return;
            }

            // Create the Scheduled Job — the action and its entityDocumentID parameter ride in
            // Configuration, which is what ActionScheduledJobDriver reads.
            const scheduledJob = await md.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs');
            scheduledJob.NewRecord();
            scheduledJob.JobTypeID = jobTypeID;
            scheduledJob.Name = `Vectorize: ${this.ScheduleSyncDocName}`;
            scheduledJob.Description = `Automated vectorization for entity document "${this.ScheduleSyncDocName}"`;
            scheduledJob.CronExpression = this.ScheduleSyncCron;
            scheduledJob.Status = this.ScheduleSyncEnabled ? 'Active' : 'Disabled';
            scheduledJob.Timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
            scheduledJob.Configuration = await BuildSingleStaticParamConfiguration(
                md, actionID, 'entityDocumentID', this.ScheduleSyncDocID, '[VectorManagement]'
            );

            const saved = await scheduledJob.Save();
            if (!saved) {
                MJNotificationService.Instance.CreateSimpleNotification(
                    `Failed to create schedule: ${scheduledJob.LatestResult?.CompleteMessage ?? 'Unknown error'}`,
                    'error', 5000
                );
                return;
            }

            MJNotificationService.Instance.CreateSimpleNotification(
                `Schedule created: ${CronToHumanReadable(this.ScheduleSyncCron)}`, 'success', 3000
            );

            this.CloseScheduleSyncDialog();
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            MJNotificationService.Instance.CreateSimpleNotification(`Error: ${msg}`, 'error', 5000);
        } finally {
            this.ScheduleSyncSaving = false;
            this.cdr.detectChanges();
        }
    }

    /** Find the __VectorizeEntity action ID */
    private async findVectorizeActionID(): Promise<string | null> {
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const result = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Actions',
            ExtraFilter: `Name = '__VectorizeEntity'`,
            Fields: ['ID'],
            ResultType: 'simple',
            MaxRows: 1,
            SkipTotalRowCount: true,
        });
        if (result.Success && result.Results.length > 0) {
            return result.Results[0].ID;
        }
        return null;
    }

    // --- Suggest Document Dialog ---
    public ShowSuggestDialog = false;
    public IsSuggesting = false;
    public SuggestEntityName = '';
    public SuggestUseCase = 'duplicate detection';
    public SuggestionResult: DocumentSuggestionResult | null = null;
    public SaveDocumentName = '';
    public SuggestionError = '';
    public IsSavingDocument = false;
    public EditableTemplate = '';

    /** Prerequisites check — are vector DB and embedding model configured? */
    public HasVectorDB = false;
    public HasEmbeddingModel = false;
    public get PrerequisitesMet(): boolean {
        return this.HasVectorDB && this.HasEmbeddingModel;
    }

    /** Available embedding models for selection in save form */
    public AvailableEmbeddingModels: { ID: string; Name: string }[] = [];
    /** Selected embedding model ID for the new entity document */
    public SelectedEmbeddingModelID = '';
    /** Selected vector database ID for the new entity document */
    public SelectedVectorDBID = '';
    /** Available vector indexes for selection */
    public AvailableVectorIndexes: { ID: string; Name: string; VectorDatabaseID: string; EmbeddingModelID: string }[] = [];
    /** Selected vector index ID — if user picks an existing one */
    public SelectedVectorIndexID = '';

    /**
     * The indexes the suggestion panel offers: those in the selected database built with the selected
     * embedding model, so a chosen index can never store a different model than the one shown.
     */
    public get FilteredIndexesForSelectedDB(): VectorIndexOption[] {
        return IndexesForSelection(this.AvailableVectorIndexes, this.SelectedVectorDBID, this.SelectedEmbeddingModelID);
    }

    /** The indexes the edit panel offers, matched to its database and embedding model the same way. */
    public get EditFilteredIndexes(): VectorIndexOption[] {
        return IndexesForSelection(this.AvailableVectorIndexes, this.EditDocVectorDBID, this.EditDocAIModelID);
    }

    /** Suggestion panel: picking an index moves the model and database dropdowns to its values. */
    public OnSuggestVectorIndexChange(indexID: string): void {
        this.applySuggestSelection(SelectIndex(this.suggestSelection, this.AvailableVectorIndexes, indexID));
    }

    /** Suggestion panel: a chosen index from another database goes back to Auto. */
    public OnSuggestVectorDBChange(databaseID: string): void {
        this.applySuggestSelection(SelectDatabase(this.suggestSelection, this.AvailableVectorIndexes, databaseID));
    }

    /** Suggestion panel: a chosen index built with another model goes back to Auto. */
    public OnSuggestEmbeddingModelChange(embeddingModelID: string): void {
        this.applySuggestSelection(SelectEmbeddingModel(this.suggestSelection, this.AvailableVectorIndexes, embeddingModelID));
    }

    /** Edit panel: picking an index moves the model and database dropdowns to its values. */
    public OnEditVectorIndexChange(indexID: string): void {
        this.applyEditSelection(SelectIndex(this.editSelection, this.AvailableVectorIndexes, indexID));
    }

    /** Edit panel: a chosen index from another database goes back to Auto. */
    public OnEditVectorDBChange(databaseID: string): void {
        this.applyEditSelection(SelectDatabase(this.editSelection, this.AvailableVectorIndexes, databaseID));
    }

    /** Edit panel: a chosen index built with another model goes back to Auto. */
    public OnEditEmbeddingModelChange(embeddingModelID: string): void {
        this.applyEditSelection(SelectEmbeddingModel(this.editSelection, this.AvailableVectorIndexes, embeddingModelID));
    }

    private get suggestSelection(): VectorStoreSelection {
        return { EmbeddingModelID: this.SelectedEmbeddingModelID, VectorDatabaseID: this.SelectedVectorDBID, VectorIndexID: this.SelectedVectorIndexID };
    }

    private applySuggestSelection(selection: VectorStoreSelection): void {
        this.SelectedEmbeddingModelID = selection.EmbeddingModelID;
        this.SelectedVectorDBID = selection.VectorDatabaseID;
        this.SelectedVectorIndexID = selection.VectorIndexID;
    }

    private get editSelection(): VectorStoreSelection {
        return { EmbeddingModelID: this.EditDocAIModelID, VectorDatabaseID: this.EditDocVectorDBID, VectorIndexID: this.EditDocVectorIndexID };
    }

    private applyEditSelection(selection: VectorStoreSelection): void {
        this.EditDocAIModelID = selection.EmbeddingModelID;
        this.EditDocVectorDBID = selection.VectorDatabaseID;
        this.EditDocVectorIndexID = selection.VectorIndexID;
    }

    /** Grouped entity list for the suggestion panel — schemas as groups, entities as items */
    public EntityGroups: { SchemaName: string; Entities: { Name: string; ID: string }[] }[] = [];
    /** Filtered entity groups based on search input */
    public FilteredEntityGroups: { SchemaName: string; Entities: { Name: string; ID: string }[] }[] = [];
    /** Search text for filtering entities */
    public EntitySearchText = '';
    /** Whether the entity picker dropdown is open */
    public ShowEntityPicker = false;
    public SelectedEntityIndex = -1;
    /** Reference to the entity search input for programmatic focus */
    @ViewChild('entitySearchInput') EntitySearchInput?: ElementRef<HTMLInputElement>;

    /** @deprecated Use {@link EntitySearchInput}. */
    get entitySearchInput(): ElementRef<HTMLInputElement> | undefined {
        return this.EntitySearchInput;
    }
    /** @deprecated Use {@link EntitySearchInput}. */
    set entitySearchInput(value: ElementRef<HTMLInputElement> | undefined) {
        this.EntitySearchInput = value;
    }

    // --- Raw entity data (private) ---
    private entityDocuments: MJEntityDocumentEntity[] = [];
    protected vectorDatabases: MJVectorDatabaseEntity[] = [];
    private vectorIndexes: MJVectorIndexEntity[] = [];
    private aiModels: MJAIModelEntity[] = [];

    /** Lightweight aggregate stats per EntityDocumentID — avoids loading all record documents */
    private erdStats: Map<string, { vectorCount: number; lastSynced: Date | null }> = new Map();

    // ================================================================
    // Lifecycle
    // ================================================================

    async ngAfterViewInit(): Promise<void> {
        if (!this.HideToolbar) {
            this.applyQueryParams(this.GetQueryParams());
        }
        await this.LoadData();
        // When embedded in a parent shell, that host owns agent reporting.
        if (!this.HideToolbar) {
            this.emitAgentContext();
            this.registerAgentTools();
        }
        this.NotifyLoadComplete();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        if (this.HideToolbar) return;
        this.applyQueryParams(params);
        this.cdr.detectChanges();
    }

    private applyQueryParams(params: Record<string, string>): void {
        const view = params['view'];
        if (view === 'index' || view === 'operations') {
            this.ViewMode = view;
        }
    }

    // ================================================================
    // Agent context + client tools
    // ================================================================

    /**
     * Publish the vector-management surface state to the AI agent. Re-emitted on
     * every data refresh and whenever an entity's sync starts or finishes, so the
     * streamed context tracks live vectorization. No-op when embedded (the host
     * owns reporting).
     */
    private emitAgentContext(): void {
        if (this.HideToolbar) {
            return;
        }
        this.navigationService.SetAgentContext(this, BuildVectorAgentContext({
            TotalVectors: this.TotalVectors,
            EntityDocumentCount: this.SyncRows.length,
            SyncingCount: this.SyncingIds.size,
            VectorDBName: this.VectorDBName,
            VectorDBStatus: this.VectorDBStatus,
            EmbeddingModelName: this.EmbeddingModel.Name,
            PrerequisitesMet: this.PrerequisitesMet,
            ViewMode: this.ViewMode,
            EntitySearchText: this.EntitySearchText,
            Entities: this.SyncRows.map(r => ({
                EntityName: r.EntityName,
                DocumentName: r.DocumentName,
                VectorCount: r.VectorCount,
                Status: r.Status,
            })),
        }));
    }

    /** Build the resolver candidate list from the loaded sync rows. */
    private getSyncRowCandidates(): VectorSyncTargetCandidate[] {
        return this.SyncRows.map(r => ({
            EntityDocumentID: r.EntityDocumentID,
            EntityName: r.EntityName,
            DocumentName: r.DocumentName,
            VectorCount: r.VectorCount,
            Status: r.Status,
            CanSync: r.CanSync,
        }));
    }

    /**
     * 🚨 SAFETY BOUNDARY 🚨
     * Register the safe, agent-actionable operations. Exposed:
     *  - RefreshVectors (read-only reload)
     *  - SyncVectorsForEntity (idempotent embedding sync — guards already-syncing; re-vectorizing
     *    is the documented happy path, not destructive: it re-embeds existing records)
     *  - SetVectorViewMode (read-only Index/Operations toggle)
     *  - OpenVectorEntityDocument (id/name resolution → opens the edit panel for VIEWING config)
     *  - GoToVectorConfiguration (navigation to the Config nav item)
     *
     * INTENTIONALLY NOT EXPOSED (gated):
     *  - DeleteEntityDocument / vector purge — destructive, irreversible removal of an entity's
     *    vector index + document.
     *  - SaveEditedDocument / SaveAsEntityDocument / RegenerateTemplate — write entity-document
     *    config (template, model, DB) the user should review and commit themselves.
     *  - SaveScheduleSync — creates a scheduled job (a persistent side effect).
     */
    private registerAgentTools(): void {
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'RefreshVectors',
                Description: 'Reload the vector management dashboard (vector counts, sync rows, KPIs) from the server.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.LoadData(true);
                    this.emitAgentContext();
                    return { Success: true, Data: { TotalVectors: this.TotalVectors } };
                },
            },
            {
                Name: 'SyncVectorsForEntity',
                Description: 'Start vectorization (embedding sync) for an entity. Accepts the entity name, document name, or entity document ID. The entity must already have a vector entity document configured.',
                ParameterSchema: {
                    type: 'object',
                    properties: { entityName: { type: 'string', description: 'Entity name, document name, or entity document ID to vectorize' } },
                    required: ['entityName'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const v = ValidateStringParam(params['entityName'], 'entityName');
                    if (!v.ok) return v.result;
                    const resolved = ResolveSyncTarget(v.value, this.getSyncRowCandidates());
                    if (!resolved.ok) return { Success: false, ErrorMessage: resolved.error };
                    if (this.IsSyncing(resolved.value.EntityDocumentID)) {
                        return { Success: false, ErrorMessage: `"${resolved.value.EntityName}" is already syncing` };
                    }
                    await this.SyncEntity(resolved.value.EntityDocumentID);
                    return { Success: true, Data: { EntityName: resolved.value.EntityName } };
                },
            },
            {
                Name: 'SetVectorViewMode',
                Description: 'Switch the vector dashboard between the Index view and the Operations (real-time sync) view.',
                ParameterSchema: {
                    type: 'object',
                    properties: { mode: { type: 'string', enum: ['index', 'operations'], description: 'index or operations' } },
                    required: ['mode'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const mode = String(params['mode'] ?? '');
                    if (mode !== 'index' && mode !== 'operations') {
                        return { Success: false, ErrorMessage: 'Invalid mode. Expected "index" or "operations".' };
                    }
                    if (this.ViewMode !== mode) {
                        this.ToggleViewMode();
                    }
                    this.emitAgentContext();
                    return { Success: true, Data: { ViewMode: this.ViewMode } };
                },
            },
            {
                Name: 'OpenVectorEntityDocument',
                Description: 'Open the configuration panel for an entity document (for viewing its template, model, and vector DB). Accepts the entity name, document name, or entity document ID.',
                ParameterSchema: {
                    type: 'object',
                    properties: { document: { type: 'string', description: 'Entity name, document name, or entity document ID' } },
                    required: ['document'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const v = ValidateStringParam(params['document'], 'document');
                    if (!v.ok) return v.result;
                    const resolved = ResolveSyncRow(v.value, this.getSyncRowCandidates());
                    if (!resolved.ok) return { Success: false, ErrorMessage: resolved.error };
                    await this.OpenEditPanel(resolved.value.EntityDocumentID);
                    return { Success: true, Data: { EntityName: resolved.value.EntityName, DocumentName: resolved.value.DocumentName } };
                },
            },
            {
                Name: 'GoToVectorConfiguration',
                Description: 'Navigate to the Knowledge Hub Configuration page to set up the vector database and embedding model.',
                ParameterSchema: { type: 'object', properties: {} },
                Handler: async () => {
                    await this.GoToConfiguration();
                    return { Success: true };
                },
            },
        ]);
    }

    ngOnDestroy(): void {
        super.ngOnDestroy();
        this.destroy$.next();
        this.destroy$.complete();
    }

    // ================================================================
    // BaseResourceComponent overrides
    // ================================================================

    async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Vector Management';
    }

    async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-database';
    }

    // ================================================================
    // Public Methods
    // ================================================================

    /** Reload all dashboard data */
    public async LoadData(forceRefresh: boolean = false): Promise<void> {
        this.IsLoading = true;
        this.cdr.detectChanges();

        try {
            await this.fetchAllData(forceRefresh);
            this.buildSyncRows();
            this.buildKPICards();
            this.buildSidebarData();
            this.checkPrerequisites();
            this.emitAgentContext();
        } catch (error) {
            console.error('[VectorManagement] Error loading data:', error);
        } finally {
            this.IsLoading = false;
            this.cdr.detectChanges();
        }
    }

    /** Trigger vectorization for a specific entity document via GraphQL (fire-and-forget with progress subscription) */
    public async SyncEntity(entityDocumentId: string): Promise<void> {
        const doc = this.entityDocuments.find(d => UUIDsEqual(d.ID, entityDocumentId));
        if (!doc) return;

        // Canonicalize ID to doc.ID to ensure consistent casing across maps, sets, and rows
        entityDocumentId = doc.ID;

        if (this.IsSyncing(entityDocumentId)) {
            return;
        }

        const provider = this.ProviderToUse as GraphQLDataProvider;
        if (!provider) return;

        this.addSyncingId(entityDocumentId);
        this.updateRowStatus(entityDocumentId, 'Syncing');
        this.updateRowProgress(entityDocumentId, 0);
        this.cdr.detectChanges();

        try {
            const aiClient = new GraphQLAIClient(provider);
            MJNotificationService.Instance.CreateSimpleNotification(
                `Starting vectorization for ${doc.Entity}...`,
                'info', 3000
            );

            // Step 1: Start the mutation (fire-and-forget — returns PipelineRunID immediately)
            const result = await aiClient.VectorizeEntity({
                entityDocumentID: entityDocumentId,
                entityID: doc.EntityID,
                batchSize: 50
            });

            if (!result.Success || !result.PipelineRunID) {
                MJNotificationService.Instance.CreateSimpleNotification(
                    `Vectorization failed: ${result.ErrorMessage || 'Unknown error'}`,
                    'error', 5000
                );
                this.removeSyncingId(entityDocumentId);
                this.updateRowStatus(entityDocumentId, 'Error');
                this.cdr.detectChanges();
                return;
            }

            // Store PipelineRunID on the row for tracking
            const row = this.SyncRows.find(r => UUIDsEqual(r.EntityDocumentID, entityDocumentId));
            if (row) {
                row.PipelineRunID = result.PipelineRunID;
            }

            // Step 2: Subscribe to progress updates and also set a safety timeout
            // in case the subscription misses events (race condition, network issue, etc.)
            this.subscribeToPipelineProgress(entityDocumentId, result.PipelineRunID, doc.Entity ?? doc.Name);
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            console.error(`[VectorManagement] Error starting sync for ${entityDocumentId}:`, msg);
            MJNotificationService.Instance.CreateSimpleNotification(`Sync error: ${msg}`, 'error', 5000);
            this.removeSyncingId(entityDocumentId);
            this.updateRowStatus(entityDocumentId, 'Error');
            this.cdr.detectChanges();
        }
    }

    /** Subscribe to PipelineProgress for a specific pipeline run */
    private subscribeToPipelineProgress(entityDocumentId: string, pipelineRunID: string, entityName: string): void {
        const provider = this.ProviderToUse as GraphQLDataProvider;
        const subscriptionQuery = `
            subscription PipelineProgress($pipelineRunID: String!) {
                PipelineProgress(pipelineRunID: $pipelineRunID) {
                    PipelineRunID
                    Stage
                    TotalItems
                    ProcessedItems
                    PercentComplete
                    ElapsedMs
                }
            }
        `;

        let idleTimer: ReturnType<typeof setTimeout> | null = null;
        const activityID = this.activityService.Start('Vector sync', { icon: 'fa-solid fa-cubes', detail: entityName, progress: 0 });

        /**
         * 'success' and 'error' come only from the server's own complete / error events.
         * 'unconfirmed' is a long silence (a dropped connection, say): the row is refreshed from the
         * database, but nothing claims the run finished, because the server may still be working.
         */
        const finishSync = (outcome: 'success' | 'error' | 'unconfirmed') => {
            if (idleTimer) clearTimeout(idleTimer);
            rxSub?.unsubscribe();
            const success = outcome !== 'error';
            this.activityService.Complete(activityID, success ? 'success' : 'error',
                outcome === 'success' ? `${entityName} vectorized`
                    : outcome === 'error' ? `Failed for ${entityName}`
                    : `${entityName}: no progress received`);

            // Use setTimeout to defer state changes to the next macrotask,
            // avoiding ExpressionChangedAfterItHasBeenCheckedError.
            // (Promise.resolve microtasks run between Angular's check passes
            // and still trigger NG0100.)
            setTimeout(async () => {
                try {
                    this.removeSyncingId(entityDocumentId);

                    if (outcome === 'success') {
                        MJNotificationService.Instance.CreateSimpleNotification(
                            `Vectorization complete for ${entityName}`,
                            'success', 3000
                        );
                        await this.refreshSyncRow(entityDocumentId);
                    } else if (outcome === 'unconfirmed') {
                        MJNotificationService.Instance.CreateSimpleNotification(
                            `No progress received for ${entityName} in ${VectorManagementResourceComponent.SYNC_SILENCE_LIMIT_MS / 60000} minutes, ` +
                            `so the result can't be confirmed. The vector count shown is what is stored now; refresh later to check.`,
                            'warning', 8000
                        );
                        await this.refreshSyncRow(entityDocumentId);
                    } else {
                        this.updateRowStatus(entityDocumentId, 'Error');
                        MJNotificationService.Instance.CreateSimpleNotification(
                            `Vectorization failed for ${entityName}`,
                            'error', 5000
                        );
                    }
                } catch (err) {
                    console.error(`[VectorManagement] Error finishing sync for ${entityName}:`, err);
                } finally {
                    this.buildSidebarData();
                    this.emitAgentContext();
                    this.cdr.detectChanges();
                }
            });
        };

        // Reset on every event. Silence is not success: the server reports progress in 5% steps,
        // and with a remote embedding model one step can take far longer than a few seconds, so a
        // short silence routinely reported "Synced" while most records were still being embedded.
        const resetIdleTimer = () => {
            if (idleTimer) clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
                if (this.IsSyncing(entityDocumentId)) {
                    finishSync('unconfirmed');
                }
            }, VectorManagementResourceComponent.SYNC_SILENCE_LIMIT_MS);
        };

        // Start the idle timer immediately in case no events ever arrive
        resetIdleTimer();

        const sub = provider.subscribe(subscriptionQuery, { pipelineRunID });
        const rxSub = sub.pipe(takeUntil(this.destroy$)).subscribe({
            next: (data: Record<string, unknown>) => {
                const progress = (data as Record<string, Record<string, unknown>>)['PipelineProgress'];
                if (!progress) return;

                const stage = progress['Stage'] as string;
                const pct = progress['PercentComplete'] as number;

                this.updateRowProgress(entityDocumentId, pct);
                this.cdr.detectChanges();

                if (stage === 'complete') {
                    finishSync('success');
                } else if (stage === 'error') {
                    finishSync('error');
                } else {
                    // Got a progress event — reset idle timer
                    resetIdleTimer();
                }
            },
            error: (err: unknown) => {
                console.error(`[VectorManagement] Pipeline subscription error:`, err);
                finishSync('error');
            }
        });
    }

    /**
     * Returns true if the given entity document is currently syncing.
     * Compares case-insensitively using UUIDsEqual.
     */
    public IsSyncing(id: string): boolean {
        for (const syncingId of this.SyncingIds) {
            if (UUIDsEqual(syncingId, id)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Add an ID to SyncingIds, creating a new Set reference so Angular
     * change detection picks up the mutation in template bindings.
     */
    private addSyncingId(id: string): void {
        const next = new Set<string>();
        for (const existing of this.SyncingIds) {
            if (!UUIDsEqual(existing, id)) {
                next.add(existing);
            }
        }
        next.add(id);
        this.SyncingIds = next;
        this.emitAgentContext();
    }

    /**
     * Remove an ID from SyncingIds, creating a new Set reference so Angular
     * change detection picks up the mutation in template bindings.
     */
    private removeSyncingId(id: string): void {
        const next = new Set<string>();
        for (const existing of this.SyncingIds) {
            if (!UUIDsEqual(existing, id)) {
                next.add(existing);
            }
        }
        if (next.size !== this.SyncingIds.size) {
            this.SyncingIds = next;
            this.emitAgentContext();
        }
    }

    /** Opens the AI suggestion dialog, or shows a warning if no vector indexes exist */
    public OpenSuggestDialog(): void {
        if (this.vectorIndexes.length === 0 && this.vectorDatabases.length === 0) {
            this.ShowNoIndexWarning = true;
            this.cdr.detectChanges();
            return;
        }

        this.SuggestionResult = null;
        this.SuggestEntityName = '';
        this.SuggestUseCase = 'duplicate detection';
        this.EditableTemplate = '';
        this.SuggestionError = '';
        this.EntitySearchText = '';
        this.ShowEntityPicker = false;
        this.loadEntityGroups();
        this.ShowSuggestDialog = true;
        this.cdr.detectChanges();
    }

    /** Close the no-index warning dialog */
    public CloseNoIndexWarning(): void {
        this.ShowNoIndexWarning = false;
        this.cdr.detectChanges();
    }

    /** Navigate to the Configuration section from the no-index warning */
    public async GoToConfiguration(): Promise<void> {
        this.ShowNoIndexWarning = false;
        this.cdr.detectChanges();
        // Attempt to open the Config nav item in the current app
        await this.navigationService.OpenNavItemByName('Config');
    }

    /** Select an entity from the grouped picker */
    public SelectEntity(entityName: string): void {
        this.SuggestEntityName = entityName;
        this.ShowEntityPicker = false;
        this.cdr.detectChanges();
    }

    /** Filter entities by search text */
    public FilterEntities(): void {
        const query = this.EntitySearchText.toLowerCase().trim();
        if (!query) {
            this.FilteredEntityGroups = this.EntityGroups;
        } else {
            this.FilteredEntityGroups = this.EntityGroups
                .map(group => ({
                    SchemaName: group.SchemaName,
                    Entities: group.Entities.filter(e => e.Name.toLowerCase().includes(query))
                }))
                .filter(group => group.Entities.length > 0);
        }
        // Reset selection to first item when filter changes
        this.SelectedEntityIndex = this.FlatFilteredEntities.length > 0 ? 0 : -1;
        this.cdr.detectChanges();
    }

    /**
     * Get a flat list of all entities across groups (for keyboard navigation indexing)
     */
    get FlatFilteredEntities(): { Name: string; ID: string }[] {
        return this.FilteredEntityGroups.flatMap(g => g.Entities);
    }

    /**
     * Handle keyboard events in the entity picker search input
     */
    public OnEntityPickerKeyDown(event: KeyboardEvent): void {
        const entities = this.FlatFilteredEntities;
        if (entities.length === 0) return;

        switch (event.key) {
            case 'ArrowDown':
                event.preventDefault();
                this.SelectedEntityIndex = Math.min(this.SelectedEntityIndex + 1, entities.length - 1);
                this.scrollSelectedEntityIntoView();
                this.cdr.detectChanges();
                break;
            case 'ArrowUp':
                event.preventDefault();
                this.SelectedEntityIndex = Math.max(this.SelectedEntityIndex - 1, 0);
                this.scrollSelectedEntityIntoView();
                this.cdr.detectChanges();
                break;
            case 'Enter':
                event.preventDefault();
                if (this.SelectedEntityIndex >= 0 && this.SelectedEntityIndex < entities.length) {
                    this.SelectEntity(entities[this.SelectedEntityIndex].Name);
                }
                break;
            case 'Escape':
                event.preventDefault();
                this.ShowEntityPicker = false;
                this.cdr.detectChanges();
                break;
        }
    }

    /**
     * Scroll the currently selected entity picker item into view
     */
    private scrollSelectedEntityIntoView(): void {
        setTimeout(() => {
            const selected = document.querySelector('.entity-picker-item-focused');
            if (selected) {
                selected.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            }
        }, 0);
    }

    /** Toggle entity picker visibility */
    public ToggleEntityPicker(): void {
        this.ShowEntityPicker = !this.ShowEntityPicker;
        if (this.ShowEntityPicker) {
            this.FilteredEntityGroups = this.EntityGroups;
            this.EntitySearchText = '';
            this.cdr.detectChanges();
            // Focus search input after the @if block renders — deferred past the click event
            setTimeout(() => {
                if (this.EntitySearchInput?.nativeElement) {
                    this.EntitySearchInput.nativeElement.focus();
                }
            }, 0);
        } else {
            this.cdr.detectChanges();
        }
    }

    /** Handle template edits from code editor */
    public OnTemplateChange(newValue: string): void {
        this.EditableTemplate = newValue;
        if (this.SuggestionResult) {
            this.SuggestionResult.template = newValue;
        }
    }

    /** Closes the suggestion dialog */
    public CloseSuggestDialog(): void {
        this.ShowSuggestDialog = false;
        this.SuggestionResult = null;
        this.cdr.detectChanges();
    }

    /** Clears the current suggestion to try again */
    public ClearSuggestion(): void {
        this.SuggestionResult = null;
        this.cdr.detectChanges();
    }

    /**
     * Runs the AI suggestion by calling the server-side "Entity Document Suggestion"
     * AI prompt via GraphQL. The LLM analyzes the entity schema and generates
     * natural language Nunjucks templates optimized for embedding quality.
     */
    public async RunSuggestion(): Promise<void> {
        if (!this.SuggestEntityName || this.IsSuggesting) {
            return;
        }

        this.IsSuggesting = true;
        this.SuggestionError = '';
        this.cdr.detectChanges();

        try {
            const result = await this.callSuggestionPrompt(this.SuggestEntityName, this.SuggestUseCase);
            if (result) {
                // The field list is whatever the model returned — no cap, no filter. Bound it
                // here so an over-wide suggestion is visible immediately rather than at save.
                const capped = CapSelectedFields(result.selectedFields);
                if (capped.dropped > 0) {
                    MJNotificationService.Instance.CreateSimpleNotification(
                        `The suggestion selected ${capped.fields.length + capped.dropped} fields. ` +
                        `Keeping the first ${MAX_TEMPLATE_FIELDS} and dropping ${capped.dropped} — a list ` +
                        `this long usually means the whole table was pulled in. Check the template.`,
                        'warning',
                        6000
                    );
                }
                result.selectedFields = capped.fields;
                this.SuggestionResult = result;
                this.EditableTemplate = result.template;
                this.SaveDocumentName = `${this.SuggestEntityName} - ${this.SuggestUseCase}`;
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            console.error('[VectorManagement] Error generating suggestion:', msg);
            this.SuggestionError = `Failed to generate suggestion: ${msg}`;
        } finally {
            this.IsSuggesting = false;
            this.cdr.detectChanges();
        }
    }

    /** Saves the current suggestion as an Entity Document record */
    public async SaveAsEntityDocument(): Promise<void> {
        if (this.IsSavingDocument || !this.SuggestionResult) {
            return;
        }

        this.IsSavingDocument = true;
        this.cdr.detectChanges();

        try {
            const md = this.ProviderToUse;
            const entityDoc = await this.findOrCreateEntityDocument();
            entityDoc.Name = this.SaveDocumentName;

            const matchingEntity = md.Entities.find(e => e.Name === this.SuggestEntityName);
            if (matchingEntity) {
                entityDoc.EntityID = matchingEntity.ID;
            }

            entityDoc.Status = 'Active';

            // Populate required FK fields from existing data
            await this.populateEntityDocumentFKs(entityDoc);

            // The panel shows the model's match thresholds; store them rather than leaving the defaults.
            const thresholds = SuggestedMatchThresholds(
                this.SuggestionResult.potentialMatchThreshold,
                this.SuggestionResult.absoluteMatchThreshold
            );
            if (thresholds) {
                entityDoc.PotentialMatchThreshold = thresholds.Potential;
                entityDoc.AbsoluteMatchThreshold = thresholds.Absolute;
            }

            if (EntityDocumentTypeForUseCase(this.SuggestUseCase) === 'Search' && entityDoc.EntityID) {
                this.warnIfSecondSearchDocument(
                    entityDoc.EntityID,
                    entityDoc.IsSaved ? entityDoc.ID : null,
                    entityDoc.IsSaved ? entityDoc.__mj_CreatedAt : null
                );
            }

            const saved = await entityDoc.Save();
            if (saved) {
                MJNotificationService.Instance.CreateSimpleNotification(
                    `Entity Document "${this.SaveDocumentName}" created successfully`,
                    'success',
                    3000
                );
                await this.LoadData(true);
                setTimeout(() => {
                    this.CloseSuggestDialog();
                    this.cdr.detectChanges();
                }, 1500);
            } else {
                const errorMsg = entityDoc.LatestResult?.CompleteMessage || 'Unknown error saving entity document';
                console.error('[VectorManagement] Failed to save entity document:', errorMsg);
                MJNotificationService.Instance.CreateSimpleNotification(
                    `Failed to save: ${errorMsg}`,
                    'error',
                    5000
                );
            }
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            console.error('[VectorManagement] Error saving entity document:', msg);
            MJNotificationService.Instance.CreateSimpleNotification(
                `Error: ${msg}`,
                'error',
                5000
            );
        } finally {
            this.IsSavingDocument = false;
            this.cdr.detectChanges();
        }
    }

    /** Returns the CSS class for a given sync status badge */
    public GetStatusClass(status: string): string {
        switch (status) {
            case 'Synced': return 'status-synced';
            case 'Syncing': return 'status-syncing';
            case 'Error': return 'status-error';
            case 'Pending': return 'status-pending';
            default: return '';
        }
    }

    /** Returns the icon class for a given sync status */
    public GetStatusIcon(status: string): string {
        switch (status) {
            case 'Synced': return 'fa-solid fa-circle-check';
            case 'Syncing': return 'fa-solid fa-spinner fa-spin';
            case 'Error': return 'fa-solid fa-circle-exclamation';
            case 'Pending': return 'fa-solid fa-clock';
            default: return 'fa-solid fa-question';
        }
    }

    /** Format a Date value for display */
    public FormatDate(date: Date | null): string {
        if (!date) return 'Never';
        const d = new Date(date);
        return d.toLocaleDateString(undefined, {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
    }

    /** Format the storage gauge label */
    public get StorageLabel(): string {
        return `${this.StorageUsagePercent}%`;
    }

    /** CSS class for the DB health indicator dot */
    public get DBHealthClass(): string {
        switch (this.VectorDBStatus) {
            case 'Healthy': return 'health-healthy';
            case 'Degraded': return 'health-degraded';
            case 'Offline': return 'health-offline';
            default: return '';
        }
    }

    // ================================================================
    // Private helpers
    // ================================================================

    private async fetchAllData(forceRefresh: boolean = false): Promise<void> {
        // Use cached engine data unless forceRefresh is true — BaseEngine's entity-event
        // auto-refresh handles updates from saves/deletes on the entities it tracks.
        const engine = KnowledgeHubMetadataEngine.Instance;
        await engine.Config(forceRefresh);
        // AIEngineBase is deferred at startup; ensure loaded before reading .VectorDatabases / .VectorIndexes.
        await AIEngineBase.Instance.EnsureLoaded();
        if (forceRefresh) {
            await AIEngineBase.Instance.RefreshItem('_vectorIndexes');
        }

        this.entityDocuments = engine.EntityDocuments;
        this.vectorDatabases = AIEngineBase.Instance.VectorDatabases;
        // A copy: resolveOrCreateVectorIndex() appends the index it creates, and the engine's getter
        // hands out its own cached array, which this component must not mutate.
        this.vectorIndexes = [...AIEngineBase.Instance.VectorIndexes];

        // Build per-EntityDocument aggregate stats (vector count + last synced).
        // Each query fetches the two most recent rows and uses TotalRowCount for the
        // vector count, which avoids loading all rows. A full page triggers the
        // count, and a short page is itself the total.
        // AI Models come from a different domain — fetched in the same batch.
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const erdQueries = this.entityDocuments.map(doc => ({
            EntityName: 'MJ: Entity Record Documents',
            ExtraFilter: `EntityDocumentID='${doc.ID}' AND VectorID IS NOT NULL`,
            ResultType: 'simple' as const,
            Fields: ['__mj_UpdatedAt'],
            OrderBy: '__mj_UpdatedAt DESC',
            MaxRows: 1,
            BypassCache: forceRefresh,
        }));
        const allQueries = [
            ...erdQueries,
            { EntityName: 'MJ: AI Models', ExtraFilter: '', ResultType: 'entity_object' as const, BypassCache: forceRefresh }
        ];
        const allResults = await rv.RunViews(allQueries);

        // Map results back to erdStats
        this.erdStats.clear();
        for (let i = 0; i < this.entityDocuments.length; i++) {
            const result = allResults[i];
            if (result.Success) {
                const rows = result.Results as { __mj_UpdatedAt: string }[];
                const lastDate = rows.length > 0 ? new Date(rows[0].__mj_UpdatedAt) : null;
                this.erdStats.set(this.entityDocuments[i].ID, {
                    vectorCount: result.TotalRowCount ?? 0,
                    lastSynced: lastDate,
                });
            }
        }

        const modelsResult = allResults[allResults.length - 1];
        if (modelsResult.Success) {
            this.aiModels = modelsResult.Results as MJAIModelEntity[];
        }
    }

    private buildSyncRows(): void {
        this.SyncRows = this.entityDocuments.map(doc => {
            const stats = this.erdStats.get(doc.ID) ??
                Array.from(this.erdStats.entries()).find(([k]) => UUIDsEqual(k, doc.ID))?.[1];
            const vectorCount = stats?.vectorCount ?? 0;
            const lastSynced = stats?.lastSynced ?? null;
            const status = this.computeSyncStatus(doc, vectorCount);

            // Preserve progress info from any active sync
            const existingRow = this.SyncRows.find(r => UUIDsEqual(r.EntityDocumentID, doc.ID));
            return {
                EntityDocumentID: doc.ID,
                EntityName: doc.Entity || '',
                DocumentName: doc.Name,
                DocumentType: doc.Type || '',
                VectorCount: vectorCount,
                LastSynced: lastSynced,
                Status: status,
                PercentComplete: existingRow?.PercentComplete ?? 0,
                PipelineRunID: existingRow?.PipelineRunID,
                CanSync: !!doc.VectorIndexID,
            };
        });
    }

    private computeSyncStatus(
        doc: MJEntityDocumentEntity,
        vectorCount: number
    ): 'Synced' | 'Syncing' | 'Error' | 'Pending' {
        if (this.IsSyncing(doc.ID)) {
            return 'Syncing';
        }
        if (doc.Status === 'Inactive') {
            return 'Pending';
        }
        if (vectorCount > 0) {
            return 'Synced';
        }
        return 'Pending';
    }

    private buildKPICards(): void {
        let totalVectors = 0;
        let latestSync: Date | null = null;
        for (const stats of this.erdStats.values()) {
            totalVectors += stats.vectorCount;
            if (stats.lastSynced && (!latestSync || stats.lastSynced > latestSync)) {
                latestSync = stats.lastSynced;
            }
        }
        this.TotalVectors = totalVectors;

        const entitiesSynced = new Set(
            this.entityDocuments
                .filter(d => d.Status === 'Active')
                .map(d => d.EntityID)
        ).size;

        const lastSyncDate = latestSync;

        this.KPICards = [
            {
                title: 'Total Vectors',
                value: this.TotalVectors,
                subtitle: `across ${this.entityDocuments.length} documents`,
                icon: 'fa-cubes',
                color: 'primary',
                loading: false
            },
            {
                title: 'Entities Synced',
                value: entitiesSynced,
                subtitle: `of ${this.entityDocuments.length} configured`,
                icon: 'fa-layer-group',
                color: 'success',
                loading: false
            },
            {
                title: 'Last Sync',
                value: lastSyncDate ? this.FormatDate(lastSyncDate) : 'Never',
                icon: 'fa-clock',
                color: 'info',
                loading: false
            },
            {
                title: 'Vector Indexes',
                value: this.vectorIndexes.length,
                subtitle: `in ${this.vectorDatabases.length} database(s)`,
                icon: 'fa-diagram-project',
                color: 'warning',
                loading: false
            }
        ];
    }

    private buildSidebarData(): void {
        this.buildVectorDBHealth();
        this.buildEmbeddingModelInfo();
        this.buildStorageUsage();
    }

    private buildVectorDBHealth(): void {
        if (this.vectorDatabases.length > 0) {
            const activeDbID = this.vectorIndexes[0]?.VectorDatabaseID ?? this.entityDocuments[0]?.VectorDatabaseID;
            const db = (activeDbID ? this.vectorDatabases.find(d => UUIDsEqual(d.ID, activeDbID)) : undefined) ?? this.vectorDatabases[0];
            this.VectorDBName = db.Name;
            // "Degraded" here doesn't mean the database is unhealthy — it means no
            // records have been vectorized yet. Say that plainly so users don't
            // chase a phantom outage.
            const hasVectors = this.TotalVectors > 0;
            this.VectorDBStatus = hasVectors ? 'Healthy' : 'Degraded';
            this.VectorDBStatusReason = hasVectors
                ? `${this.TotalVectors.toLocaleString()} vector(s) stored and queryable.`
                : `Connected, but no records have been vectorized yet. Run a sync below to populate the index.`;
        } else {
            this.VectorDBName = 'Not configured';
            this.VectorDBStatus = 'Offline';
            this.VectorDBStatusReason = 'No vector database is configured for this environment.';
        }
    }

    private buildEmbeddingModelInfo(): void {
        if (this.vectorIndexes.length > 0) {
            const index = this.vectorIndexes[0];
            const model = this.aiModels.find(m => UUIDsEqual(m.ID, index.EmbeddingModelID));
            this.EmbeddingModel = {
                Name: model?.Name ?? index.EmbeddingModel ?? 'Unknown',
                Dimensions: null
            };
        } else {
            this.EmbeddingModel = { Name: 'Not configured', Dimensions: null };
        }
    }

    private buildStorageUsage(): void {
        // All records in erdStats already have vectors (query filters VectorID IS NOT NULL),
        // so coverage is 100% if any exist.
        this.StorageUsagePercent = this.TotalVectors > 0 ? 100 : 0;
    }

    /** Check if vector DB and embedding model are configured, populate selection lists */
    private checkPrerequisites(): void {
        this.HasVectorDB = this.vectorDatabases.length > 0;
        const allEmbeddings = this.aiModels.filter(m =>
            m.AIModelType?.toLowerCase().includes('embedding') || m.Name?.toLowerCase().includes('embedding')
        );
        this.HasEmbeddingModel = allEmbeddings.length > 0;
        this.AvailableEmbeddingModels = allEmbeddings.map(m => ({ ID: m.ID, Name: m.Name }));

        // Default selections — first available, no hardcoded preference
        if (this.HasVectorDB && !this.SelectedVectorDBID) {
            this.SelectedVectorDBID = this.vectorDatabases[0].ID;
        }
        if (this.HasEmbeddingModel && !this.SelectedEmbeddingModelID) {
            this.SelectedEmbeddingModelID = allEmbeddings[0].ID;
        }

        // Build vector index list
        this.AvailableVectorIndexes = this.vectorIndexes.map(vi => ({
            ID: vi.ID,
            Name: vi.Name,
            VectorDatabaseID: vi.VectorDatabaseID,
            EmbeddingModelID: vi.EmbeddingModelID
        }));
        // No index is pre-selected: the first index is whatever happens to sort first (here, another
        // feature's shared index), and a chosen index decides the database and model Save stores.
        // Auto finds or creates the index for the database and model shown.
    }

    /** Find the best embedding model from loaded AI models */
    private findEmbeddingModel(): MJAIModelEntity | undefined {
        return this.aiModels.find(m =>
            m.AIModelType?.toLowerCase().includes('embedding') || m.Name?.toLowerCase().includes('embedding')
        );
    }

    /**
     * Warns (does not block) when the document being saved as an active Search document is not the
     * entity's only one: search reads just the oldest, so the other's vectors are never searched.
     */
    private warnIfSecondSearchDocument(entityID: string, selfID: string | null, selfCreatedAt: Date | null): void {
        const other = FindOtherActiveSearchDocument(KnowledgeHubMetadataEngine.Instance.EntityDocuments, entityID, selfID);
        if (other) {
            MJNotificationService.Instance.CreateSimpleNotification(SecondSearchDocumentWarning(other, selfCreatedAt), 'warning', 8000);
        }
    }

    /**
     * Populate required foreign key fields on an Entity Document before saving.
     * Throws if prerequisites are not met.
     */
    private async populateEntityDocumentFKs(entityDoc: MJEntityDocumentEntity): Promise<void> {
        if (!this.PrerequisitesMet) {
            const missing: string[] = [];
            if (!this.HasVectorDB) missing.push('Vector Database');
            if (!this.HasEmbeddingModel) missing.push('Embedding Model');
            throw new Error(`Prerequisites not configured: ${missing.join(', ')}. Go to the Configuration tab to set these up.`);
        }

        // TypeID — from the use case the user actually chose. This used to be hardcoded to
        // 'Record Duplicate', so picking "search" in the dialog silently produced a
        // duplicate-detection document: the selection was discarded and the document was the
        // wrong type. A vector pool is typed — Provider.SearchEntity and the Search Entity
        // action read Search-typed documents — so the mislabelled document is also invisible
        // to the feature that asked for it.
        const wantedTypeName = EntityDocumentTypeForUseCase(this.SuggestUseCase);
        if (!wantedTypeName) {
            throw new Error(
                `No Entity Document Type is defined for the "${this.SuggestUseCase}" use case. ` +
                `Known use cases: ${Object.keys(ENTITY_DOCUMENT_TYPE_BY_USE_CASE).join(', ')}.`
            );
        }

        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const typeResult = await rv.RunView<{ ID: string; Name: string }>({
            EntityName: 'MJ: Entity Document Types',
            ResultType: 'simple',
            Fields: ['ID', 'Name']
        });
        const availableTypes = typeResult.Success ? typeResult.Results : [];
        // Trimmed, case-insensitive comparison — the same match EntityDocumentCache
        // .GetDocumentTypeByName makes server-side, so the dialog and the syncer agree.
        const wanted = wantedTypeName.trim().toLowerCase();
        const matchedType = availableTypes.find(t => t.Name?.trim().toLowerCase() === wanted);
        if (matchedType) {
            entityDoc.TypeID = matchedType.ID;
        } else {
            // Never substitute a type that happens to exist: that is the defect above.
            const names = availableTypes.map(t => t.Name).sort();
            throw new Error(
                `Entity Document Type "${wantedTypeName}" not found in database. It is the type the ` +
                `"${this.SuggestUseCase}" use case needs, and no other type will be used in its place. ` +
                (names.length > 0
                    ? `Types that do exist: ${names.join(', ')}. Add "${wantedTypeName}" to MJ: Entity Document Types.`
                    : 'No Entity Document Types exist at all.')
            );
        }

        // An explicitly chosen index fixes the DB + model. "Auto (create/find matching index)" resolves
        // (or creates) the index for the chosen DB + model, so the syncer always has a VectorIndexID:
        // it refuses to run without one, which made the Auto choice a dead end before.
        // Only an index that matches the database and model shown counts as chosen, so the stored
        // database and model are always the ones the dropdowns displayed.
        const chosen = ChosenIndexForSave(this.suggestSelection, this.AvailableVectorIndexes);
        if (chosen) {
            entityDoc.VectorDatabaseID = chosen.VectorDatabaseID;
            entityDoc.AIModelID = chosen.EmbeddingModelID;
            entityDoc.VectorIndexID = chosen.ID;
        } else {
            const vectorDatabaseID = this.SelectedVectorDBID || this.vectorDatabases[0].ID;
            const aiModelID = this.SelectedEmbeddingModelID || this.findEmbeddingModel()!.ID;
            entityDoc.VectorDatabaseID = vectorDatabaseID;
            entityDoc.AIModelID = aiModelID;
            entityDoc.VectorIndexID = await this.resolveOrCreateVectorIndex(vectorDatabaseID, aiModelID, this.SuggestEntityName);
        }

        // TemplateID — create a Template record with the generated template content
        await this.createTemplateForDocument(entityDoc);
    }

    /**
     * "Auto (create/find matching index)": reuse the index already built for this vector database +
     * embedding model, or create the `MJ: Vector Indexes` record for one. Only the metadata row is
     * written here and the save returns as soon as it is stored; the server-side entity hook then
     * provisions the index in the provider (bounded by its own timeout) and writes the provider
     * metadata back, so this request is never held while the provider works.
     * Returns the index ID to store on the document.
     */
    private async resolveOrCreateVectorIndex(vectorDatabaseID: string, aiModelID: string, entityName: string): Promise<string> {
        const existing = FindMatchingVectorIndex(this.vectorIndexes, vectorDatabaseID, aiModelID);
        if (existing) {
            return existing.ID;
        }

        const md = this.ProviderToUse;
        const modelName = this.aiModels.find(m => UUIDsEqual(m.ID, aiModelID))?.Name ?? null;
        const index = await md.GetEntityObject<MJVectorIndexEntity>('MJ: Vector Indexes');
        index.NewRecord();
        index.Name = BuildAutoVectorIndexName(entityName, modelName);
        index.VectorDatabaseID = vectorDatabaseID;
        index.EmbeddingModelID = aiModelID;
        index.Description = `Auto-created for the "${entityName}" entity document (${modelName ?? 'embedding model'})`;

        const saved = await index.Save();
        if (!saved) {
            throw new Error(
                `Could not create a vector index for "${entityName}": ${index.LatestResult?.CompleteMessage || 'unknown error'}`
            );
        }
        this.vectorIndexes.push(index);
        this.AvailableVectorIndexes.push({
            ID: index.ID,
            Name: index.Name,
            VectorDatabaseID: index.VectorDatabaseID,
            EmbeddingModelID: index.EmbeddingModelID,
        });
        return index.ID;
    }

    /** Create a Template + TemplateContent record for the entity document */
    private async createTemplateForDocument(entityDoc: MJEntityDocumentEntity): Promise<void> {
        const md = this.ProviderToUse;
        const templateText = this.EditableTemplate || this.SuggestionResult?.template || '';
        if (!templateText) {
            throw new Error('No template content to save');
        }

        // LAYER 2: the template is hand-editable after the model returns, so a user can type
        // a field the picker never offered. Refuse before anything is written — once values
        // reach the vector index they are retrievable by similarity search, outside the
        // entity permissions that guard the source column, and not fully reversible.
        const sensitive = SensitiveFieldsInTemplate(templateText, this.vectorFieldPurpose(this.SuggestUseCase));
        if (sensitive.length > 0) {
            throw new Error(
                `This template references ${sensitive.length === 1 ? 'a field' : 'fields'} that must not be ` +
                `vectorized: ${sensitive.join(', ')}. Embedding copies the values into the vector index, ` +
                `where they are retrievable by similarity search rather than by an authorized query. ` +
                `Remove ${sensitive.length === 1 ? 'it' : 'them'} from the template and save again.`
            );
        }

        // The field list is unbounded and comes straight from a prompt, and the template stays
        // hand-editable after the model returns — so the authoritative bound is here, on what
        // actually gets embedded, not on the model's own description of what it picked.
        const capRefusal = TemplateFieldCapRefusal(templateText);
        if (capRefusal) {
            throw new Error(capRefusal);
        }

        // Find-or-create, so a retry after a mid-flow failure converges on one set of rows.
        const templateName = this.templateNameForDocument();
        const template = await this.findOrCreateTemplate(templateName, entityDoc.TemplateID);
        template.Name = templateName;
        template.Description = `Auto-generated template for entity document: ${this.SaveDocumentName}`;
        // An adopted template keeps its owner; only a new one is the current user's.
        if (!template.UserID) {
            template.UserID = md.CurrentUser.ID;
        }
        template.IsActive = true;
        const templateSaved = await template.Save();
        if (!templateSaved) {
            throw new Error(`Failed to create template: ${template.LatestResult?.CompleteMessage || 'unknown error'}`);
        }

        entityDoc.TemplateID = template.ID;

        // Find 'Text' content type
        const contentTypeResult = await RunView.FromMetadataProvider(this.ProviderToUse).RunView<{ ID: string }>({
            EntityName: 'MJ: Template Content Types',
            ExtraFilter: "Name = 'Text'",
            ResultType: 'simple',
            Fields: ['ID']
        });
        if (!contentTypeResult.Success || contentTypeResult.Results.length === 0) {
            throw new Error('Template Content Type "Text" not found');
        }

        // Create TemplateContent record with the template text
        // Server-side MJTemplateContentEntityServer hook auto-creates Scalar params
        // for each {{FieldName}} — GetTemplateData() handles them via the flat convention.
        const content = await this.findOrCreateTemplateContent(template.ID);
        content.TemplateID = template.ID;
        content.TypeID = contentTypeResult.Results[0].ID;
        content.TemplateText = templateText;
        content.Priority = 1;
        content.IsActive = true;
        const contentSaved = await content.Save();
        if (!contentSaved) {
            throw new Error(`Failed to create template content: ${content.LatestResult?.CompleteMessage || 'unknown error'}`);
        }
    }

    /** The Template name this dialog deterministically gives the current document. */
    private templateNameForDocument(): string {
        return `Template for ${this.SaveDocumentName}`;
    }

    /**
     * The Entity Document for the current dialog, reusing the row an earlier attempt created
     * rather than adding a second one.
     *
     * This flow writes three rows — Template, Template Content, Entity Document — in that
     * order, and only the last is protected by a unique index (`UQ_EntityDocument_Name` on
     * `EntityDocument.Name`). So a duplicate was not a rare partial-failure case: that index
     * guarantees a second attempt with the same name fails at the final step, *after* the
     * Template and Template Content rows have been written again. Orphans accumulated one
     * pair per retry.
     *
     * Matched on Name, because that is the identity the database itself enforces.
     *
     * An existing document is adopted only when this dialog created it — its TemplateID points
     * at the template named `Template for <document name>` — and only for the same entity, so a
     * retry never moves another entity's document. A collision with a document
     * authored anywhere else is refused, because silently overwriting somebody's configured
     * document is worse than asking for a different name.
     */
    private async findOrCreateEntityDocument(): Promise<MJEntityDocumentEntity> {
        const md = this.ProviderToUse;
        const rv = RunView.FromMetadataProvider(md);
        const existing = await rv.RunView<MJEntityDocumentEntity>({
            EntityName: 'MJ: Entity Documents',
            ExtraFilter: `Name='${EscapeSQLString(this.SaveDocumentName)}'`,
            ResultType: 'entity_object',
            MaxRows: 1,
            SkipTotalRowCount: true,
        });

        if (existing.Success && existing.Results.length > 0) {
            const priorDoc = existing.Results[0];
            const ownTemplate = priorDoc.TemplateID
                ? await this.templateHasName(priorDoc.TemplateID, this.templateNameForDocument())
                : false;
            if (!ownTemplate) {
                throw new Error(
                    `An Entity Document named "${this.SaveDocumentName}" already exists and was not ` +
                    `created here, so it will not be overwritten. Choose a different name.`
                );
            }
            // Adopting a document for another entity would move it to this one.
            const entity = md.Entities.find(e => e.Name === this.SuggestEntityName);
            if (entity && priorDoc.EntityID && !UUIDsEqual(priorDoc.EntityID, entity.ID)) {
                throw new Error(
                    `An Entity Document named "${this.SaveDocumentName}" already exists for ` +
                    `${priorDoc.Entity || 'another entity'}, so it will not be reused. Choose a different name.`
                );
            }
            return priorDoc;
        }

        const entityDoc = await md.GetEntityObject<MJEntityDocumentEntity>('MJ: Entity Documents');
        entityDoc.NewRecord();
        return entityDoc;
    }

    /**
     * The Template for the current document, reusing an earlier attempt's row.
     *
     * An adopted Entity Document already points at its template (findOrCreateEntityDocument
     * checked its name), so that row is reused by ID. Matching it on Name + UserID instead
     * misses it when another user created it, writes a second template, re-points the document
     * and orphans the first Template and Template Content.
     *
     * For a new document, matched on Name + UserID: `Template` carries no unique index, and that
     * pair is exactly what this flow writes, so it identifies our own prior row without claiming
     * anyone else's.
     */
    private async findOrCreateTemplate(templateName: string, adoptedTemplateId?: string | null): Promise<MJTemplateEntity> {
        const md = this.ProviderToUse;
        const rv = RunView.FromMetadataProvider(md);
        const existing = await rv.RunView<MJTemplateEntity>({
            EntityName: 'MJ: Templates',
            ExtraFilter: adoptedTemplateId
                ? `ID='${EscapeSQLString(adoptedTemplateId)}'`
                : `Name='${EscapeSQLString(templateName)}' AND UserID='${md.CurrentUser.ID}'`,
            ResultType: 'entity_object',
            MaxRows: 1,
            SkipTotalRowCount: true,
        });
        if (existing.Success && existing.Results.length > 0) {
            return existing.Results[0];
        }
        const template = await md.GetEntityObject<MJTemplateEntity>('MJ: Templates');
        template.NewRecord();
        return template;
    }

    /**
     * The Template Content row for a template, reusing the one it already has.
     *
     * `Priority ASC`, first row, is how loadEditDocTemplate and saveEditDocTemplate already
     * identify "the" content of a template — this follows that convention rather than adding
     * a second one.
     */
    private async findOrCreateTemplateContent(templateId: string): Promise<MJTemplateContentEntity> {
        const md = this.ProviderToUse;
        const rv = RunView.FromMetadataProvider(md);
        const existing = await rv.RunView<MJTemplateContentEntity>({
            EntityName: 'MJ: Template Contents',
            ExtraFilter: `TemplateID='${templateId}'`,
            ResultType: 'entity_object',
            OrderBy: 'Priority ASC',
            MaxRows: 1,
            SkipTotalRowCount: true,
        });
        if (existing.Success && existing.Results.length > 0) {
            return existing.Results[0];
        }
        const content = await md.GetEntityObject<MJTemplateContentEntity>('MJ: Template Contents');
        content.NewRecord();
        return content;
    }

    /** True when the template with this ID carries the given name. */
    private async templateHasName(templateId: string, name: string): Promise<boolean> {
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const result = await rv.RunView<{ Name: string }>({
            EntityName: 'MJ: Templates',
            ExtraFilter: `ID='${templateId}'`,
            Fields: ['Name'],
            ResultType: 'simple',
            MaxRows: 1,
            SkipTotalRowCount: true,
        });
        return result.Success && result.Results.length > 0 && result.Results[0].Name === name;
    }


    /** Build grouped entity list from metadata, grouped by SchemaName */
    private loadEntityGroups(): void {
        const md = this.ProviderToUse;
        const groupMap = new Map<string, { Name: string; ID: string }[]>();

        for (const entity of md.Entities) {
            // The picker used to list every entity in metadata, so MJ's own internal entities
            // were offered as vectorization targets. See vector-document-rules.ts for the rule
            // and the precedent it follows.
            if (!IsVectorizableEntity(entity)) {
                continue;
            }
            const schema = entity.SchemaName || '__default';
            const existing = groupMap.get(schema);
            if (existing) {
                existing.push({ Name: entity.Name, ID: entity.ID });
            } else {
                groupMap.set(schema, [{ Name: entity.Name, ID: entity.ID }]);
            }
        }

        this.EntityGroups = Array.from(groupMap.entries())
            .map(([schemaName, entities]) => ({
                SchemaName: schemaName,
                Entities: entities.sort((a, b) => a.Name.localeCompare(b.Name))
            }))
            .sort((a, b) => a.SchemaName.localeCompare(b.SchemaName));

        this.FilteredEntityGroups = this.EntityGroups;
    }

    private updateRowStatus(entityDocumentId: string, status: EntitySyncRow['Status']): void {
        const row = this.SyncRows.find(r => UUIDsEqual(r.EntityDocumentID, entityDocumentId));
        if (row) {
            row.Status = status;
        }
    }

    private updateRowProgress(entityDocumentId: string, percentComplete: number): void {
        const row = this.SyncRows.find(r => UUIDsEqual(r.EntityDocumentID, entityDocumentId));
        if (row) {
            row.PercentComplete = percentComplete;
        }
    }

    /** Refresh a single sync row's vector count and status from the DB */
    private async refreshSyncRow(entityDocumentId: string): Promise<void> {
        const row = this.SyncRows.find(r => UUIDsEqual(r.EntityDocumentID, entityDocumentId));
        if (!row) return;

        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const result = await rv.RunView<{ __mj_UpdatedAt: string }>({
            EntityName: 'MJ: Entity Record Documents',
            ExtraFilter: `EntityDocumentID='${entityDocumentId}' AND VectorID IS NOT NULL`,
            Fields: ['__mj_UpdatedAt'],
            OrderBy: '__mj_UpdatedAt DESC',
            ResultType: 'simple',
            MaxRows: 1,
            BypassCache: true,
        });

        if (result.Success) {
            row.VectorCount = result.TotalRowCount ?? 0;
            row.LastSynced = result.Results.length > 0 ? new Date(result.Results[0].__mj_UpdatedAt) : (row.LastSynced ?? new Date());
            row.Status = row.VectorCount > 0 ? 'Synced' : 'Pending';
            row.PercentComplete = 100;

            const doc = this.entityDocuments.find(d => UUIDsEqual(d.ID, entityDocumentId));
            const docId = doc?.ID ?? row.EntityDocumentID;
            for (const key of this.erdStats.keys()) {
                if (UUIDsEqual(key, docId)) {
                    this.erdStats.delete(key);
                }
            }
            this.erdStats.set(docId, { vectorCount: row.VectorCount, lastSynced: row.LastSynced });
            this.buildKPICards();
            this.buildSidebarData();
            this.emitAgentContext();
            this.cdr.detectChanges();
        } else {
            console.error(`[VectorManagement] Failed to refresh sync row for ${entityDocumentId}:`, result.ErrorMessage);
            row.Status = row.VectorCount > 0 ? 'Synced' : 'Error';
            this.buildKPICards();
            this.buildSidebarData();
            this.emitAgentContext();
            this.cdr.detectChanges();
        }
    }

    /**
     * Calls the "Entity Document Suggestion" AI prompt via GraphQL to generate
     * a natural language template optimized for vector embeddings.
     */
    private async callSuggestionPrompt(entityName: string, useCase: string): Promise<DocumentSuggestionResult | null> {
        const md = this.ProviderToUse;
        const entity = md.Entities.find(e => e.Name === entityName);
        if (!entity) {
            throw new Error(`Entity "${entityName}" not found in metadata`);
        }

        // AIEngineBase is deferred at startup; ensure loaded before findSuggestionPrompt reads .Prompts.
        await AIEngineBase.Instance.EnsureLoaded();
        const prompt = this.findSuggestionPrompt();
        const provider = this.ProviderToUse as GraphQLDataProvider;
        if (!provider) {
            throw new Error('GraphQL provider not available');
        }

        const aiClient = new GraphQLAIClient(provider);
        const data = this.buildPromptData(entity, useCase);

        const result = await aiClient.RunAIPrompt({
            promptId: prompt.ID,
            data,
        });

        if (!result.success) {
            throw new Error(result.error || 'AI prompt execution failed');
        }

        const parsed = result.parsedResult as DocumentSuggestionResult;
        if (!parsed?.template) {
            throw new Error('AI returned no template in response');
        }

        return parsed;
    }

    /** Find the Entity Document Suggestion prompt from AIEngineBase */
    private findSuggestionPrompt(): MJAIPromptEntityExtended {
        const prompt = AIEngineBase.Instance.Prompts.find(
            (p: MJAIPromptEntityExtended) => p.Name === 'Entity Document Suggestion'
        );
        if (!prompt) {
            throw new Error(
                'AI Prompt "Entity Document Suggestion" not found. ' +
                'Run "npx mj sync push --dir=metadata --include=prompts" to install it.'
            );
        }
        return prompt;
    }

    /**
     * What a document for this use case embeds its fields for. Only a duplicate-detection document
     * may embed a date of birth (see sensitive-fields.ts).
     */
    private vectorFieldPurpose(useCase: string): VectorFieldPurpose {
        return EntityDocumentTypeForUseCase(useCase) === 'Record Duplicate' ? 'duplicate-detection' : 'other';
    }

    /** Build the data payload for the suggestion prompt */
    private buildPromptData(entity: EntityInfo, useCase: string): Record<string, unknown> {
        // LAYER 1 of the sensitive-field refusal: the model never sees these columns, so it
        // cannot suggest them. See sensitive-fields.ts for why this cannot live in the prompt.
        const purpose = this.vectorFieldPurpose(useCase);
        const fields = WithoutSensitiveFields(entity.Fields, purpose).map(f => ({
            Name: f.Name,
            Type: f.Type,
            IsPrimaryKey: f.IsPrimaryKey,
            IsUnique: f.IsUnique,
            MaxLength: f.MaxLength,
            AllowsNull: f.AllowsNull,
            Description: f.Description || '',
        }));

        const md = this.ProviderToUse;
        const relationships = entity.RelatedEntities
            .filter(r => r.Type === 'One to Many' || r.Type === 'Many to One')
            .slice(0, 20)
            .map(r => {
                const relatedEntity = md.Entities.find(e => e.Name === r.RelatedEntity);
                // Layer 1 covers related entities too: their fields reach the model here.
                const relFields = relatedEntity
                    ? WithoutSensitiveFields(relatedEntity.Fields, purpose)
                        .filter(f => !f.IsPrimaryKey && f.Type !== 'datetimeoffset')
                        .map(f => f.Name)
                    : [];
                return {
                    Name: r.RelatedEntityJoinField || r.RelatedEntity,
                    RelatedEntity: r.RelatedEntity,
                    Fields: relFields,
                    ForeignKeyField: r.RelatedEntityJoinField || '',
                };
            });

        return {
            EntityName: entity.Name,
            FieldsJSON: JSON.stringify(fields, null, 2),
            RelationshipsJSON: JSON.stringify(relationships, null, 2),
            UseCase: useCase,
        };
    }
}

export function LoadVectorManagementResource(): void {
    // Prevents tree-shaking
}
