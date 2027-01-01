import { NgModule } from "@angular/core";
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { DragDropModule } from '@angular/cdk/drag-drop';
import { HIERARCHY_FORM_PANELS } from './HierarchyPanels/hierarchy-form-panels';
import { MJButtonDirective, MJAccordionModule, MJDropdownComponent, MJComboboxComponent, MJSwitchComponent, MJDialogComponent, MJDialogTitlebarComponent, MJDialogActionsComponent, MJNumericInputComponent, MJWindowComponent, MJWindowTitlebarComponent, MJProgressBarComponent, MjSlidePanelComponent, MJEmptyStateComponent, MJAlertComponent, MJTabNavComponent, MJSectionPickerComponent, MJAccordionSectionsComponent } from '@memberjunction/ng-ui-components';
import {
    MJSurfaceComponent,
    MJSurfaceHeaderDirective,
    MJSurfaceBodyDirective,
    MJSurfaceFooterDirective,
    MJCardComponent,
    MJCardHeaderDirective,
    MJCardBodyDirective,
    MJCardFooterDirective,
    MJStatTileComponent,
    MJBadgeComponent,
    MJRowComponent,
    MJRowLeadingDirective,
    MJRowContentDirective,
    MJRowTrailingDirective,
    MJIconComponent,
    MJMetricComponent
} from '@memberjunction/ui-primitives-core/angular';
import { AngularSplitModule } from 'angular-split';
import { AgGridModule } from 'ag-grid-angular';
import { BaseFormsModule, MjFormDialogComponent } from '@memberjunction/ng-base-forms';
import { LinkDirectivesModule } from '@memberjunction/ng-link-directives';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { EntityViewerModule } from '@memberjunction/ng-entity-viewer';
import { MJEntityFormComponentExtended } from "./Entities/entity-form.component";
import { MJFileFormComponentExtended } from "./Files/file-form.component";
import { MJContentItemFormComponentExtended } from "./ContentItems/content-item-form.component";
import { MJContentSourceFormComponentExtended } from "./ContentSources/content-source-form.component";
import { MJTabStripModule } from "@memberjunction/ng-tabstrip";
import { MJEntityActionFormComponentExtended } from "./EntityActions/entityaction.form.component";
import { MJTemplateFormComponentExtended } from "./Templates/templates-form.component";
import { TemplateParamDialogComponent } from "./Templates/template-param-dialog.component";
import { TemplateParamsGridComponent } from "./Templates/template-params-grid.component";
import { TemplateEditorComponent } from "../shared/components/template-editor.component";
import { MJAIPromptFormComponentExtended } from "./AIPrompts/ai-prompt-form.component";
import { AIPromptSamplingFieldsComponent } from "./AIPrompts/ai-prompt-sampling-fields.component";
import { MJAIAgentFormComponentExtended, LoadMJAIAgentFormComponentExtended } from "./AIAgents/ai-agent-form.component";
import { NewAgentDialogComponent } from "./AIAgents/new-agent-dialog.component";
import { NewAgentDialogService } from "./AIAgents/new-agent-dialog.service";
import { AddActionDialogComponent } from "./AIAgents/add-action-dialog.component";
import { PromptSelectorDialogComponent } from "./AIAgents/prompt-selector-dialog.component";
import { AgentPromptAdvancedSettingsDialogComponent } from "./AIAgents/agent-prompt-advanced-settings-dialog.component";
import { SubAgentAdvancedSettingsDialogComponent } from "./AIAgents/sub-agent-advanced-settings-dialog.component";
import { SubAgentSelectorDialogComponent } from "./AIAgents/sub-agent-selector-dialog.component";
import { CreatePromptDialogComponent } from "./AIAgents/create-prompt-dialog.component";
import { CreateSubAgentDialogComponent } from "./AIAgents/create-sub-agent-dialog.component";
import { AIAgentManagementService } from "./AIAgents/ai-agent-management.service";
import { AgentsModule } from "@memberjunction/ng-agents";
import { ArtifactsModule } from "@memberjunction/ng-artifacts";
import { AITestHarnessModule } from "@memberjunction/ng-ai-test-harness";
import { ActionGalleryModule } from "@memberjunction/ng-action-gallery";
import { TestingModule } from "@memberjunction/ng-testing";
import { JoinGridModule } from "@memberjunction/ng-join-grid";
import { CodeEditorModule } from "@memberjunction/ng-code-editor";
import { DeepDiffModule } from "@memberjunction/ng-deep-diff";
import { EntityRelationshipDiagramModule } from '@memberjunction/ng-entity-relationship-diagram';
import { ListManagementModule } from '@memberjunction/ng-list-management';
import { EntitySelectorDialogComponent } from "./shared/entity-selector-dialog.component";
import { MJAIPromptRunFormComponentExtended } from "./AIPromptRuns/ai-prompt-run-form.component";
import { ChatMessageViewerComponent } from "./AIPromptRuns/chat-message-viewer.component";
import { PromptRunDataCaptureNoteComponent } from "./AIPromptRuns/prompt-run-data-capture-note.component";
import { MJActionFormComponentExtended } from "./Actions/action-form.component";
import { MJActionExecutionLogFormComponentExtended } from "./Actions/action-execution-log-form.component";
import { ActionsModule } from "@memberjunction/ng-actions";
import { MJAIAgentRunFormComponentExtended } from "./ai-agent-run/ai-agent-run.component";
import { AIAgentRunTimelineComponent } from "./ai-agent-run/ai-agent-run-timeline.component";
import { AIAgentRunStepNodeComponent } from "./ai-agent-run/ai-agent-run-step-node.component";
import { AIAgentRunAnalyticsComponent } from "./ai-agent-run/ai-agent-run-analytics.component";
import { AIAgentRunStepDetailComponent } from "./ai-agent-run/ai-agent-run-step-detail.component";
import { AIAgentRunFlowComponent } from "./ai-agent-run/flow/agent-run-flow.component";
import { FlameCascadeComponent } from "./ai-agent-run/flow/flame-cascade.component";
import { SubwayLinesComponent } from "./ai-agent-run/flow/subway-lines.component";
import { ConstellationComponent } from "./ai-agent-run/flow/constellation.component";
import { FlowchartComponent } from "./ai-agent-run/flow/flowchart.component";
import { MJQueryFormComponentExtended, LoadMJQueryFormComponentExtended } from "./Queries/query-form.component";
import { QueryHeroHeaderPanel, LoadQueryHeroHeaderPanel } from "../panels/queries/query-hero-header.panel";
import { QueryPreviewStudioPanel, LoadQueryPreviewStudioPanel } from "../panels/queries/query-preview-studio.panel";
import { QuerySqlStudioPanel, LoadQuerySqlStudioPanel } from "../panels/queries/query-sql-studio.panel";
import { QueryRunDialogComponent } from "./Queries/query-run-dialog.component";
import { QueryFieldsGridComponent } from "./Queries/query-fields-grid.component";
import { QueryParametersGridComponent } from "./Queries/query-parameters-grid.component";
import { QueryDiagnosticsComponent, QueryRefreshDialogComponent, QueryViewerModule } from "@memberjunction/ng-query-viewer";
import { DisplayConfigPropSheetComponent, MasterDetailPropSheetComponent } from "@memberjunction/ng-data-viewer";
import { FlowAgentFormSectionComponent } from "./AIAgents/FlowAgentType/flow-agent-form-section.component";
import { FlowEditorModule } from "@memberjunction/ng-flow-editor";
import { TaskGraphEditorModule } from "@memberjunction/ng-task-graph-editor";
import { MarkdownModule } from "@memberjunction/ng-markdown";
import { NgTreesModule } from "@memberjunction/ng-trees";
import { MJTestRunFormComponentExtended } from "./Tests/test-run-form.component";
import { MJTestFormComponentExtended } from "./Tests/test-form.component";
import { MJTestSuiteRunFormComponentExtended } from "./Tests/test-suite-run-form.component";
import { MJTestSuiteFormComponentExtended } from "./Tests/test-suite-form.component";
import { MJTestRunFeedbackFormComponentExtended } from "./Tests/test-run-feedback-form.component";
import { MJTestRubricFormComponentExtended } from "./Tests/test-rubric-form.component";
import { EntityLinkPillComponent } from "./Tests/entity-link-pill.component";
import { MJListFormComponentExtended, LoadMJListFormComponentExtended } from "./Lists/list-form.component";
import { MJProjectFormComponentExtended, LoadMJProjectFormComponentExtended } from "./Projects/project-form.component";
import { ProjectsModule } from "@memberjunction/ng-projects";
// ContentSources: the custom-form override was removed once dynamic
// BaseFormPanel slots landed. Slot-registered panels live in
// `../panels/content-sources/` and self-mount into the generated form via
// the `after-fields` slot. Imported here so the @RegisterClassEx decorators
// run at module load (Angular tree-shaking guard).
import { TagPipelineConfigurationPanel } from "../panels/content-sources/tag-pipeline-configuration.panel";
import { WebsiteCrawlerSettingsPanel } from "../panels/content-sources/website-crawler-settings.panel";
import { GraphOverlayConfigurationPanel, LoadGraphOverlayConfigurationPanel } from "../panels/content-sources/graph-overlay-configuration.panel";
import { MJSearchScopeFormComponentExtended } from "./SearchScopes/searchscope-form.component";
import { MJSearchScopeProviderFormComponentExtended } from "./SearchScopes/searchscopeprovider-form.component";
import { SearchModule } from "@memberjunction/ng-search";
import { MJAIAgentSessionFormComponentExtended } from "./AIAgentSessions/ai-agent-session-form.component";
import { MJAIAgentChannelFormComponentExtended } from "./AIAgentChannels/ai-agent-channel-form.component";
// Realtime Bridges — custom Extended forms (Pattern 2) for the three major bridge entities.
import { MJAIBridgeProviderFormComponentExtended, LoadMJAIBridgeProviderFormComponentExtended } from "./BridgeProviders/bridge-provider-form.component";
import { MJAIAgentSessionBridgeFormComponentExtended, LoadMJAIAgentSessionBridgeFormComponentExtended } from "./SessionBridges/session-bridge-form.component";
import { RecordProcessFormComponentExtended, LoadRecordProcessFormComponentExtended } from "./RecordProcesses/record-process-form.component";
import { RecordProcessEditorComponent, FeaturePipelineBuilderComponent, RecordProcessHistoryComponent } from "@memberjunction/ng-record-process-studio";
import { MJAIBridgeAgentIdentityFormComponentExtended, LoadMJAIBridgeAgentIdentityFormComponentExtended } from "./BridgeAgentIdentities/bridge-agent-identity-form.component";
// AI Agent modern form panels (Pattern 1 — BaseFormPanel slots) & toolbar actions.
// Imported here so the @RegisterClassEx / @RegisterFormToolbarAction decorators run at module load.
import { AgentOverviewPanel } from "../panels/ai-agents/agent-overview.panel";
import { AgentTypeStudioPanel } from "../panels/ai-agents/agent-type-studio.panel";
import { AgentPromptsPanel } from "../panels/ai-agents/agent-prompts.panel";
import { AgentCapabilitiesPanel } from "../panels/ai-agents/agent-capabilities.panel";
import { AgentKnowledgeMemoryPanel } from "../panels/ai-agents/agent-knowledge-memory.panel";
import { AgentGuardrailsPayloadPanel } from "../panels/ai-agents/agent-guardrails-payload.panel";
import { AgentRunsSessionsPanel } from "../panels/ai-agents/agent-runs-sessions.panel";
import { AgentGovernancePanel } from "../panels/ai-agents/agent-governance.panel";
import { AgentRealtimePanel, LoadAgentRealtimePanel } from "../panels/ai-agents/agent-realtime.panel";
import { LoadAIAgentToolbarActions } from "../panels/ai-agents/agent-toolbar-actions";
// Model Predictions — an ENTITY-AGNOSTIC BaseFormPanel (Pattern 1) registered
// against the '*' wildcard entity, so it mounts on every entity form and
// self-hides unless that entity has an active MJ: ML Model Scoring Binding.
// Imported here so the @RegisterClassEx decorator runs at module load.
import { ModelPredictionPanel } from "../panels/model-predictions/model-prediction.panel";
import { FeatureValuesPanel } from "../panels/feature-values/feature-values.panel";
import { RecordDigestFormPanel, LoadRecordDigestFormPanel } from "../panels/record-digests/record-digest-form-panel.component";
import { LoadRecordDigestsToolbarAction } from "../panels/record-digests/record-digests-toolbar-action";
// AI Skills modern form host, panels (Pattern 1 — BaseFormPanel slots), and rich hovercard.
// Imported so the @RegisterClass / @RegisterClassEx decorators run at module load.
import { MJAISkillFormComponentExtended, LoadMJAISkillFormComponentExtended } from "./AISkills/ai-skill-form.component";
import { AISkillOverviewPanel } from "../panels/ai-skills/ai-skill-overview.panel";
import { AISkillInstructionsPanel } from "../panels/ai-skills/ai-skill-instructions.panel";
import { AISkillActionsPanel } from "../panels/ai-skills/ai-skill-actions.panel";
import { AISkillAgentsPanel } from "../panels/ai-skills/ai-skill-agents.panel";
import { AISkillRecordPreviewPopoverComponent, LoadAISkillRecordPreviewPopoverComponent } from "../panels/ai-skills/ai-skill-record-preview-popover.component";
import { AISkillSharingPanel } from "../panels/ai-skill-sharing/ai-skill-sharing-panel.component";
import { RLSEnforcementBadgePanel, LoadRLSEnforcementBadgePanel } from "../panels/rls-enforcement/rls-enforcement-badge-panel.component";
// Revoke / Reactivate toolbar actions for MJ: Diagnostic Sender Registrations. The loader call
// below the imports keeps the file in the bundle so its @RegisterFormToolbarAction decorators run.
import { LoadDiagnosticSenderRegistrationToolbarActions } from "./DiagnosticSenderRegistrations/sender-registration-toolbar-actions";
import { EntityFormChromeEditorComponent } from "../panels/form-chrome/entity-form-chrome-editor.component";
import { EntityRelationshipFormRolePanel } from "../panels/form-chrome/entity-relationship-form-role.panel";
import { EntityCloneConfigEditorComponent } from "../panels/record-clone/entity-clone-config-editor.component";
import { EntityFieldSecurityPanelComponent } from "../panels/field-security/entity-field-security-panel.component";
import { EntityPermissionMatrixComponent } from "../panels/entity-permissions/entity-permission-matrix.component";
import { ClonePlanTreeComponent } from "@memberjunction/ng-record-clone";
import { ResourcePermissionsModule } from "@memberjunction/ng-resource-permissions";
import { MLModelFormComponentExtended, LoadMLModelFormComponentExtended } from "./MLModels/ml-model-form.component";
import { RubricsModule } from "@memberjunction/ng-rubrics";
import { MJRubricFormComponentExtended } from "./Rubrics/rubric-form.component";
import { RubricAuthorPanel, RubricDiffPanel, RubricPublishPanel, RubricVersionsPanel } from "./Rubrics/rubric-form.panels";
import { MJRubricEvaluationFormComponentExtended, RubricEvaluationComparePanel, RubricEvaluationResultPanel } from "./Rubrics/evaluation-form.component";
import { MJRubricScaleFormComponentExtended, RubricScaleLevelsPanel } from "./Rubrics/scale-form.component";
import { MJAIAgentRubricFormComponentExtended, MJRubricBandFormComponentExtended, MJRubricCategoryFormComponentExtended, MJRubricCriterionFormComponentExtended, MJRubricEvaluationScoreFormComponentExtended, MJRubricScaleLevelFormComponentExtended, MJRubricVersionFormComponentExtended, RubricVersionSummaryPanel } from "./Rubrics/record-forms.component";
import { PSModelDetailComponent } from "./MLModels/ps-model-detail.component";
import { BrandKitsModule } from "@memberjunction/ng-brand-kits";
import { PublishAgentAppButtonComponent } from "@memberjunction/ng-messaging-apps";
import { BrandKitAssetsPanelComponent } from "../panels/brand-kits/brand-kit-assets.panel";
import { BrandKitGenerationPolicyPanelComponent } from "../panels/brand-kits/brand-kit-generation-policy.panel";
import { PagesModule } from "@memberjunction/ng-pages";
import { MJBrandKitFormComponentExtended, LoadMJBrandKitFormComponentExtended } from "./BrandKits/brand-kit-form.component";
import { MJSplitTestFormComponentExtended, LoadMJSplitTestFormComponentExtended } from "./SplitTests/split-test-form.component";

LoadDiagnosticSenderRegistrationToolbarActions();
LoadRecordDigestsToolbarAction();
LoadRecordDigestFormPanel();
LoadMJAIAgentFormComponentExtended();
LoadMJAISkillFormComponentExtended();
LoadAISkillRecordPreviewPopoverComponent();
    LoadMJQueryFormComponentExtended();
    LoadQueryHeroHeaderPanel();
    LoadQueryPreviewStudioPanel();
    LoadQuerySqlStudioPanel();
LoadAIAgentToolbarActions();
LoadRLSEnforcementBadgePanel();
LoadAgentRealtimePanel();
LoadMJListFormComponentExtended();
LoadMJProjectFormComponentExtended();
LoadGraphOverlayConfigurationPanel();
LoadMJBrandKitFormComponentExtended();
LoadMJSplitTestFormComponentExtended();

@NgModule({
    declarations: [
        MJEntityFormComponentExtended,
        MJEntityActionFormComponentExtended,
        MJTemplateFormComponentExtended,
        TemplateParamDialogComponent,
        TemplateParamsGridComponent,
        TemplateEditorComponent,
        MJAIPromptFormComponentExtended,
        AIPromptSamplingFieldsComponent,
        MJAIAgentFormComponentExtended,
        NewAgentDialogComponent,
        AddActionDialogComponent,
        PromptSelectorDialogComponent,
        AgentPromptAdvancedSettingsDialogComponent,
        SubAgentAdvancedSettingsDialogComponent,
        SubAgentSelectorDialogComponent,
        CreatePromptDialogComponent,
        CreateSubAgentDialogComponent,
        EntitySelectorDialogComponent,
        MJAIPromptRunFormComponentExtended,
        ChatMessageViewerComponent,
        PromptRunDataCaptureNoteComponent,
        MJActionFormComponentExtended,
        MJActionExecutionLogFormComponentExtended,
        MJAIAgentRunFormComponentExtended,
        AIAgentRunTimelineComponent,
        AIAgentRunStepNodeComponent,
        AIAgentRunAnalyticsComponent,
        AIAgentRunStepDetailComponent,
        AIAgentRunFlowComponent,
        FlameCascadeComponent,
        SubwayLinesComponent,
        ConstellationComponent,
        FlowchartComponent,
        MJQueryFormComponentExtended,
        QueryHeroHeaderPanel,
        QueryPreviewStudioPanel,
        QuerySqlStudioPanel,
        QueryRunDialogComponent,
        FlowAgentFormSectionComponent,
        MJTestRunFormComponentExtended,
        MJTestFormComponentExtended,
        MJTestSuiteRunFormComponentExtended,
        MJTestSuiteFormComponentExtended,
        MJTestRunFeedbackFormComponentExtended,
        MJTestRubricFormComponentExtended,
        EntityLinkPillComponent,
        MJListFormComponentExtended,
        MJProjectFormComponentExtended,
        MJRubricFormComponentExtended,
        MJRubricEvaluationFormComponentExtended,
        MJRubricScaleFormComponentExtended,
        MJRubricVersionFormComponentExtended,
        MJRubricCriterionFormComponentExtended,
        MJRubricEvaluationScoreFormComponentExtended,
        MJRubricScaleLevelFormComponentExtended,
        MJRubricBandFormComponentExtended,
        MJRubricCategoryFormComponentExtended,
        MJAIAgentRubricFormComponentExtended,
        // ContentSource-specific BaseFormPanel slot components (no custom form override).
        GraphOverlayConfigurationPanel,
        TagPipelineConfigurationPanel,
        WebsiteCrawlerSettingsPanel,
        // Entity-agnostic ('*') Model Predictions panel — mounts on every form, self-hides when N/A.
        ModelPredictionPanel,
        FeatureValuesPanel,
        RecordDigestFormPanel,
        MJAISkillFormComponentExtended,
        AISkillOverviewPanel,
        AISkillInstructionsPanel,
        AISkillActionsPanel,
        AISkillAgentsPanel,
        AISkillRecordPreviewPopoverComponent,
        AISkillSharingPanel,
        RLSEnforcementBadgePanel,
        MJSearchScopeFormComponentExtended,
        MJSearchScopeProviderFormComponentExtended,
        MJAIAgentSessionFormComponentExtended,
        MJAIAgentChannelFormComponentExtended,
        MJAIBridgeProviderFormComponentExtended,
        MJAIAgentSessionBridgeFormComponentExtended,
        MJAIBridgeAgentIdentityFormComponentExtended,
        AgentOverviewPanel,
        AgentTypeStudioPanel,
        AgentPromptsPanel,
        AgentCapabilitiesPanel,
        AgentKnowledgeMemoryPanel,
        AgentGuardrailsPayloadPanel,
        AgentRunsSessionsPanel,
        AgentGovernancePanel,
        AgentRealtimePanel,
        RecordProcessFormComponentExtended,
        EntityFormChromeEditorComponent,
        EntityRelationshipFormRolePanel,
        EntityCloneConfigEditorComponent,
        EntityFieldSecurityPanelComponent,
        EntityPermissionMatrixComponent,
        MJFileFormComponentExtended,
        MJContentItemFormComponentExtended,
        MJContentSourceFormComponentExtended,
        MLModelFormComponentExtended,
        BrandKitAssetsPanelComponent,
        BrandKitGenerationPolicyPanelComponent,
        MJBrandKitFormComponentExtended,
        MJSplitTestFormComponentExtended,
    ],
    imports: [
    ArtifactsModule,
        BrandKitsModule,
        PagesModule,
        CommonModule,
        PublishAgentAppButtonComponent,
        RubricsModule,
        RubricAuthorPanel,
        RubricDiffPanel,
        RubricPublishPanel,
        RubricVersionsPanel,
        RubricVersionSummaryPanel,
        RubricEvaluationResultPanel,
        RubricEvaluationComparePanel,
        RubricScaleLevelsPanel,
        FormsModule,
        ReactiveFormsModule,
        DragDropModule,
        AgGridModule,
        PSModelDetailComponent,
        MJEmptyStateComponent,
        MJAlertComponent,
        MJTabNavComponent,
        MJSectionPickerComponent,
        MJAccordionSectionsComponent,
        MJButtonDirective,
        MJAccordionModule,
        MJDropdownComponent,
        MJComboboxComponent,
        MJSwitchComponent,
        MJDialogComponent,
        MJDialogTitlebarComponent,
        MJDialogActionsComponent,
        MJNumericInputComponent,
        MJWindowComponent,
        MJWindowTitlebarComponent,
        MJProgressBarComponent,
        LinkDirectivesModule,
        JoinGridModule,
        BaseFormsModule,
        ClonePlanTreeComponent,
        MJTabStripModule,
        CodeEditorModule,
        QueryFieldsGridComponent,
        QueryParametersGridComponent,
        QueryViewerModule,
        DisplayConfigPropSheetComponent,
        MasterDetailPropSheetComponent,
        DeepDiffModule,
        AITestHarnessModule,
        ActionGalleryModule,
        TestingModule,
        FlowEditorModule,
        TaskGraphEditorModule,
        SharedGenericModule,
        EntityRelationshipDiagramModule,
        ListManagementModule,
        ActionsModule,
        AgentsModule,
        EntityViewerModule,
        MarkdownModule,
        NgTreesModule,
        AngularSplitModule,
        MjSlidePanelComponent,
        MjFormDialogComponent,
        SearchModule,
        RecordProcessEditorComponent,
        FeaturePipelineBuilderComponent,
        RecordProcessHistoryComponent,
        ResourcePermissionsModule,
        ProjectsModule,
        ...HIERARCHY_FORM_PANELS,
        MJSurfaceComponent,
        MJSurfaceHeaderDirective,
        MJSurfaceBodyDirective,
        MJSurfaceFooterDirective,
        MJCardComponent,
        MJCardHeaderDirective,
        MJCardBodyDirective,
        MJCardFooterDirective,
        MJStatTileComponent,
        MJBadgeComponent,
        MJRowComponent,
        MJRowLeadingDirective,
        MJRowContentDirective,
        MJRowTrailingDirective,
        MJIconComponent,
        MJMetricComponent
    ],
    exports: [
        ...HIERARCHY_FORM_PANELS,
        MJEntityFormComponentExtended,
        MJFileFormComponentExtended,
        MJContentItemFormComponentExtended,
        MJContentSourceFormComponentExtended,
        MJEntityActionFormComponentExtended,
        MJTemplateFormComponentExtended,
        TemplateEditorComponent,
        MJAIPromptFormComponentExtended,
        MJAIAgentFormComponentExtended,
        MJAIPromptRunFormComponentExtended,
        ChatMessageViewerComponent,
        PromptRunDataCaptureNoteComponent,
        MJActionFormComponentExtended,
        MJActionExecutionLogFormComponentExtended,
        MJAIAgentRunFormComponentExtended,
        AIAgentRunTimelineComponent,
        AIAgentRunStepNodeComponent,
        AIAgentRunAnalyticsComponent,
        MJQueryFormComponentExtended,
        QueryHeroHeaderPanel,
        QueryPreviewStudioPanel,
        QuerySqlStudioPanel,
        FlowAgentFormSectionComponent,
        MJTestRunFormComponentExtended,
        MJTestFormComponentExtended,
        MJTestSuiteRunFormComponentExtended,
        MJTestSuiteFormComponentExtended,
        MJTestRunFeedbackFormComponentExtended,
        MJTestRubricFormComponentExtended,
        EntityLinkPillComponent,
        MJListFormComponentExtended,
        MJProjectFormComponentExtended,
        GraphOverlayConfigurationPanel,
        TagPipelineConfigurationPanel,
        WebsiteCrawlerSettingsPanel,
        ModelPredictionPanel,
        FeatureValuesPanel,
        RecordDigestFormPanel,
        MJAISkillFormComponentExtended,
        AISkillOverviewPanel,
        AISkillInstructionsPanel,
        AISkillActionsPanel,
        AISkillAgentsPanel,
        AISkillRecordPreviewPopoverComponent,
        AISkillSharingPanel,
        RLSEnforcementBadgePanel,
        MJSearchScopeFormComponentExtended,
        MJSearchScopeProviderFormComponentExtended,
        MJAIAgentSessionFormComponentExtended,
        MJAIAgentChannelFormComponentExtended,
        MJAIBridgeProviderFormComponentExtended,
        MJAIAgentSessionBridgeFormComponentExtended,
        MJAIBridgeAgentIdentityFormComponentExtended,
        AgentOverviewPanel,
        AgentTypeStudioPanel,
        AgentPromptsPanel,
        AgentCapabilitiesPanel,
        AgentKnowledgeMemoryPanel,
        AgentGuardrailsPayloadPanel,
        AgentRunsSessionsPanel,
        AgentGovernancePanel,
        AgentRealtimePanel,
        ActionsModule,
        RecordProcessFormComponentExtended,
        MLModelFormComponentExtended,
        PSModelDetailComponent,
        BrandKitAssetsPanelComponent,
        BrandKitGenerationPolicyPanelComponent,
        MJBrandKitFormComponentExtended,
        MJSplitTestFormComponentExtended,
    ],
    providers: [
        NewAgentDialogService,
        AIAgentManagementService
    ]
})
export class MemberJunctionCoreEntityFormsModule { }
