/*
 * Public API Surface of ng-core-entity-forms
 */

export * from './lib/generated/generated-forms.module';
export * from './lib/custom/custom-forms.module';

// Custom entity form components (must be individually exported for manifest builder)
export { MJEntityFormComponentExtended } from './lib/custom/Entities/entity-form.component';
export { MJFileFormComponentExtended } from './lib/custom/Files/file-form.component';
export { MJContentItemFormComponentExtended, LoadMJContentItemFormComponentExtended } from './lib/custom/ContentItems/content-item-form.component';
export { MJContentSourceFormComponentExtended, LoadMJContentSourceFormComponentExtended } from './lib/custom/ContentSources/content-source-form.component';
export { MJEntityActionFormComponentExtended } from './lib/custom/EntityActions/entityaction.form.component';
export { MJTemplateFormComponentExtended } from './lib/custom/Templates/templates-form.component';
export { MJAIPromptFormComponentExtended } from './lib/custom/AIPrompts/ai-prompt-form.component';
export { MJAIAgentFormComponentExtended, AIAgentFormPolicy, LoadMJAIAgentFormComponentExtended } from './lib/custom/AIAgents/ai-agent-form.component';
export { MJAISkillFormComponentExtended, AISkillFormPolicy, LoadMJAISkillFormComponentExtended } from './lib/custom/AISkills/ai-skill-form.component';
export { MJAIPromptRunFormComponentExtended } from './lib/custom/AIPromptRuns/ai-prompt-run-form.component';
export { MJActionFormComponentExtended } from './lib/custom/Actions/action-form.component';
export { MJActionExecutionLogFormComponentExtended } from './lib/custom/Actions/action-execution-log-form.component';
export { MJAIAgentRunFormComponentExtended } from './lib/custom/ai-agent-run/ai-agent-run.component';
export { MJQueryFormComponentExtended, MJQueryFormPolicy, LoadMJQueryFormComponentExtended } from './lib/custom/Queries/query-form.component';
export { QUERY_SECTION_KEYS, ExtractQueryCompositionReferences, type ParsedQueryCompositionReference } from './lib/panels/queries/query-form-section-keys';
export { QueryHeroHeaderPanel, LoadQueryHeroHeaderPanel } from './lib/panels/queries/query-hero-header.panel';
export { QueryPreviewStudioPanel, LoadQueryPreviewStudioPanel } from './lib/panels/queries/query-preview-studio.panel';
export { QuerySqlStudioPanel, LoadQuerySqlStudioPanel } from './lib/panels/queries/query-sql-studio.panel';
export { MJTestRunFormComponentExtended } from './lib/custom/Tests/test-run-form.component';
export { MJTestFormComponentExtended } from './lib/custom/Tests/test-form.component';
export { MJTestSuiteRunFormComponentExtended } from './lib/custom/Tests/test-suite-run-form.component';
export { MJTestSuiteFormComponentExtended } from './lib/custom/Tests/test-suite-form.component';
export { MJTestRunFeedbackFormComponentExtended } from './lib/custom/Tests/test-run-feedback-form.component';
export { MJTestRubricFormComponentExtended } from './lib/custom/Tests/test-rubric-form.component';
export { MJListFormComponentExtended, MJListFormPolicy, LoadMJListFormComponentExtended } from './lib/custom/Lists/list-form.component';
export { MJProjectFormComponentExtended, MJProjectFormPolicy, LoadMJProjectFormComponentExtended } from './lib/custom/Projects/project-form.component';
export { MJAIAgentSessionFormComponentExtended } from './lib/custom/AIAgentSessions/ai-agent-session-form.component';
export { MJAIAgentChannelFormComponentExtended } from './lib/custom/AIAgentChannels/ai-agent-channel-form.component';
export { MJRubricFormComponentExtended, RubricFormPolicy } from './lib/custom/Rubrics/rubric-form.component';
export { RubricAuthorPanel, RubricDiffPanel, RubricPublishPanel, RubricVersionsPanel } from './lib/custom/Rubrics/rubric-form.panels';
export { MJRubricEvaluationFormComponentExtended, RubricEvaluationComparePanel, RubricEvaluationFormPolicy, RubricEvaluationResultPanel } from './lib/custom/Rubrics/evaluation-form.component';
export { MJRubricScaleFormComponentExtended, RubricScaleFormPolicy, RubricScaleLevelsPanel } from './lib/custom/Rubrics/scale-form.component';
export { MJAIAgentRubricFormComponentExtended, MJRubricBandFormComponentExtended, MJRubricCategoryFormComponentExtended, MJRubricCriterionFormComponentExtended, MJRubricEvaluationScoreFormComponentExtended, MJRubricScaleLevelFormComponentExtended, MJRubricVersionFormComponentExtended, RubricVersionFormPolicy, RubricVersionSummaryPanel } from './lib/custom/Rubrics/record-forms.component';
export { MLModelFormComponentExtended, LoadMLModelFormComponentExtended, MLModelFormPolicy } from './lib/custom/MLModels/ml-model-form.component';
export { MJBrandKitFormComponentExtended, LoadMJBrandKitFormComponentExtended, MJBrandKitFormPolicy } from './lib/custom/BrandKits/brand-kit-form.component';
export { MJSplitTestFormComponentExtended, LoadMJSplitTestFormComponentExtended, MJSplitTestFormPolicy } from './lib/custom/SplitTests/split-test-form.component';
export { RecordProcessFormComponentExtended, LoadRecordProcessFormComponentExtended, RecordProcessFormPolicy } from './lib/custom/RecordProcesses/record-process-form.component';
export { PSModelDetailComponent } from './lib/custom/MLModels/ps-model-detail.component';
export type { PSOpenRecordRequest, PSInitiatorLink } from './lib/custom/MLModels/ps-model-detail-events';
export { PSScoringBindingEditorComponent } from './lib/custom/MLModels/ps-scoring-binding-editor.component';
export * from './lib/custom/MLModels/ml-model-view-models';
export { ModelPredictionLogic, type PanelBindingRow, type PanelValueRow, type PanelRunRow, type PanelOutputBindingRow, type PredictionCard } from './lib/panels/model-predictions/model-prediction.logic';

// Custom form supporting components
export { TemplateEditorComponent } from './lib/shared/components/template-editor.component';
export { ChatMessageViewerComponent } from './lib/custom/AIPromptRuns/chat-message-viewer.component';
export { PromptRunDataCaptureNoteComponent } from './lib/custom/AIPromptRuns/prompt-run-data-capture-note.component';
export { AIAgentRunTimelineComponent } from './lib/custom/ai-agent-run/ai-agent-run-timeline.component';
export { AIAgentRunStepNodeComponent } from './lib/custom/ai-agent-run/ai-agent-run-step-node.component';
export { AIAgentRunAnalyticsComponent } from './lib/custom/ai-agent-run/ai-agent-run-analytics.component';
export { EntityLinkPillComponent } from './lib/custom/Tests/entity-link-pill.component';

// Hero Headers and Overview Mini-Dashboard Panels
export { AIAgentCategoryHeaderPanel } from './lib/custom/AIAgentCategories/ai-agent-category-header.panel';
export { AIAgentCategoryOverviewPanel } from './lib/custom/AIAgentCategories/ai-agent-category-overview.panel';
export { ConversationHeaderPanel } from './lib/custom/Conversations/conversation-header.panel';
export { ConversationOverviewPanel } from './lib/custom/Conversations/conversation-overview.panel';
export { EmployeeHeaderPanel } from './lib/custom/Employees/employee-header.panel';
export { EmployeeOverviewPanel } from './lib/custom/Employees/employee-overview.panel';
export { CompanyHeaderPanel } from './lib/custom/Companies/company-header.panel';
export { CompanyOverviewPanel } from './lib/custom/Companies/company-overview.panel';
export { UserHeaderPanel } from './lib/custom/Users/user-header.panel';
export { UserOverviewPanel } from './lib/custom/Users/user-overview.panel';

// Agent Dialog components and service
export { NewAgentDialogComponent } from './lib/custom/AIAgents/new-agent-dialog.component';
export { NewAgentDialogService } from './lib/custom/AIAgents/new-agent-dialog.service';

// Flow Agent components
export { FlowAgentFormSectionComponent } from './lib/custom/AIAgents/FlowAgentType/flow-agent-form-section.component';

// AI Agent Form Panels, Toolbar Actions, and Helpers
export { AgentOverviewPanel } from './lib/panels/ai-agents/agent-overview.panel';
export { AgentTypeStudioPanel } from './lib/panels/ai-agents/agent-type-studio.panel';
export { AgentPromptsPanel } from './lib/panels/ai-agents/agent-prompts.panel';
export { AgentCapabilitiesPanel } from './lib/panels/ai-agents/agent-capabilities.panel';
export { AgentKnowledgeMemoryPanel } from './lib/panels/ai-agents/agent-knowledge-memory.panel';
export { AgentGuardrailsPayloadPanel } from './lib/panels/ai-agents/agent-guardrails-payload.panel';
export { AgentRunsSessionsPanel } from './lib/panels/ai-agents/agent-runs-sessions.panel';
export { AgentGovernancePanel } from './lib/panels/ai-agents/agent-governance.panel';
export { AgentRealtimePanel, LoadAgentRealtimePanel } from './lib/panels/ai-agents/agent-realtime.panel';
export { AIAgentRunToolbarAction, AIAgentPermissionsToolbarAction, LoadAIAgentToolbarActions } from './lib/panels/ai-agents/agent-toolbar-actions';
export * from './lib/panels/ai-agents/agent-form-helpers';

// AI Skill Form Panels, Hovercard, and Helpers
export { AISkillOverviewPanel } from './lib/panels/ai-skills/ai-skill-overview.panel';
export { AISkillInstructionsPanel } from './lib/panels/ai-skills/ai-skill-instructions.panel';
export { AISkillActionsPanel } from './lib/panels/ai-skills/ai-skill-actions.panel';
export { AISkillAgentsPanel } from './lib/panels/ai-skills/ai-skill-agents.panel';
export { AISkillRecordPreviewPopoverComponent, LoadAISkillRecordPreviewPopoverComponent } from './lib/panels/ai-skills/ai-skill-record-preview-popover.component';
export * from './lib/panels/ai-skills/ai-skill-form-helpers';

// Visual Hierarchy & Taxonomy Form Panels
export * from './lib/custom/HierarchyPanels/hierarchy-form-panels';

// Brand Kit Form Panels
export { BrandKitAssetsPanelComponent, LoadBrandKitAssetsPanelComponent } from './lib/panels/brand-kits/brand-kit-assets.panel';
export { BrandKitGenerationPolicyPanelComponent, LoadBrandKitGenerationPolicyPanelComponent } from './lib/panels/brand-kits/brand-kit-generation-policy.panel';

// Row-Level Security Enforcement Form Panel
export { RLSEnforcementBadgePanel, LoadRLSEnforcementBadgePanel, type RLSEnforcementLayerValue } from './lib/panels/rls-enforcement/rls-enforcement-badge-panel.component';

// Content Source Form Panels
export {
    GraphOverlayConfigurationPanel,
    LoadGraphOverlayConfigurationPanel,
    type GraphTargetTaxonomyMode,
    type GraphTargetGroundingMode,
    type GraphTargetConfig,
    type GraphOverlayWithTargets,
    type ContentSourceConfigWithGraphTargets,
    type GraphLookupOption,
    type AuthorityTierLookupOption,
} from './lib/panels/content-sources/graph-overlay-configuration.panel';
// Record Digests Form Toolbar Action, Slide-In Drawer, and Self-Hiding Panel
export { RecordDigestsToolbarAction, LoadRecordDigestsToolbarAction } from './lib/panels/record-digests/record-digests-toolbar-action';
export { RecordDigestDrawerService, type RecordDigestDrawerOptions, type RecordDigestDrawerRef } from './lib/panels/record-digests/record-digest-drawer.service';
export { RecordDigestDrawerComponent } from './lib/panels/record-digests/record-digest-drawer.component';
export { RecordDigestFormPanel, LoadRecordDigestFormPanel, type RecordDigestSummaryCard } from './lib/panels/record-digests/record-digest-form-panel.component';
export {
    GetActiveDigestTypesForEntitySync,
    GetCachedDigestTypeByIdSync,
    EnsureDigestTypesLoaded,
    InvalidateDigestTypesCache,
    type ActiveRecordDigestTypeSummary,
} from './lib/panels/record-digests/record-digest-type-cache';
