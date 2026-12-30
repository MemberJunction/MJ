import { Component } from '@angular/core';
import { MJAIPromptEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: AI Prompts') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaiprompt-form',
    templateUrl: './mjaiprompt.form.component.html'
})
export class MJAIPromptFormComponent extends BaseFormComponent {
    public record!: MJAIPromptEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'promptDefinitionMetadata', sectionName: 'Prompt Definition & Metadata', isExpanded: false },
            { sectionKey: 'modelSelectionExecutionSettings', sectionName: 'Model Selection & Execution Settings', isExpanded: true },
            { sectionKey: 'outputValidation', sectionName: 'Output & Validation', isExpanded: true },
            { sectionKey: 'retryFailoverPolicies', sectionName: 'Retry & Failover Policies', isExpanded: true },
            { sectionKey: 'cachingPerformance', sectionName: 'Caching & Performance', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJAIAgentActions', sectionName: 'AI Agent Actions', isExpanded: false },
            { sectionKey: 'mJAIAgentTypesSystemPromptID', sectionName: 'AI Agent Types (System Prompt)', isExpanded: false },
            { sectionKey: 'mJAIConfigurationsDefaultPromptForContextSummarizationID', sectionName: 'AI Configurations (Default Prompt For Context Summarization)', isExpanded: false },
            { sectionKey: 'mJAIResultCache', sectionName: 'AI Result Cache', isExpanded: false },
            { sectionKey: 'mJAIConfigurationsDefaultPromptForContextCompressionID', sectionName: 'AI Configurations (Default Prompt For Context Compression)', isExpanded: false },
            { sectionKey: 'mJAIPrompts', sectionName: 'AI Prompts', isExpanded: false },
            { sectionKey: 'mJAIAgentPrompts', sectionName: 'AI Agent Prompts', isExpanded: false },
            { sectionKey: 'mJAIAgentSteps', sectionName: 'AI Agent Steps', isExpanded: false },
            { sectionKey: 'mJAIPromptModels', sectionName: 'AI Prompt Models', isExpanded: false },
            { sectionKey: 'mJAIPromptRunsChildPromptID', sectionName: 'AI Prompt Runs (Child Prompt)', isExpanded: false },
            { sectionKey: 'mJAIPromptRunsPromptID', sectionName: 'AI Prompt Runs (Prompt)', isExpanded: false },
            { sectionKey: 'mJAIPromptRunsJudgeID', sectionName: 'AI Prompt Runs (Judge Prompt)', isExpanded: false },
            { sectionKey: 'mJAIAgentsContextCompressionPromptID', sectionName: 'AI Agents', isExpanded: false },
            { sectionKey: 'mJActions', sectionName: 'Actions', isExpanded: false },
            { sectionKey: 'mJRecordProcesses', sectionName: 'Record Processes', isExpanded: false },
            { sectionKey: 'mJEntityDocuments', sectionName: 'Entity Documents', isExpanded: false },
            { sectionKey: 'mJScopedPromptParts', sectionName: 'Scoped Prompt Parts', isExpanded: false },
            { sectionKey: 'mJScopedPromptConfigs', sectionName: 'Scoped Prompt Configs', isExpanded: false },
            { sectionKey: 'mJAIAgentsConversationSummaryPromptID', sectionName: 'AI Agents (Conversation Summary Prompt ID)', isExpanded: false },
            { sectionKey: 'mJAIAgentTypesContextCompressionPromptID', sectionName: 'AI Agent Types (Context Compression Prompt ID)', isExpanded: false },
            { sectionKey: 'mJAIAgentTypesConversationSummaryPromptID', sectionName: 'AI Agent Types (Conversation Summary Prompt ID)', isExpanded: false },
            { sectionKey: 'mJTasks', sectionName: 'Tasks', isExpanded: false },
            { sectionKey: 'mJFeatureValues', sectionName: 'Feature Values', isExpanded: false },
            { sectionKey: 'mJFeatureValueCaches', sectionName: 'Feature Value Caches', isExpanded: false },
            { sectionKey: 'mJFeaturePipelineVersions', sectionName: 'Feature Pipeline Versions', isExpanded: false },
            { sectionKey: 'mJNotetakerTypesEnhancementPromptID', sectionName: 'Notetaker Types (Enhancement Prompt ID)', isExpanded: false },
            { sectionKey: 'mJNotetakerTypesLiveAssistPromptID', sectionName: 'Notetaker Types (Live Assist Prompt ID)', isExpanded: false },
            { sectionKey: 'mJGraphExtractionEvaluationRuns', sectionName: 'Graph Extraction Evaluation Runs', isExpanded: false },
            { sectionKey: 'mJInboxGovernancePoliciesDefaultTriagePromptID', sectionName: 'Inbox Governance Policies (Default Triage Prompt ID)', isExpanded: false },
            { sectionKey: 'mJInboxGovernancePoliciesDefaultDraftPromptID', sectionName: 'Inbox Governance Policies (Default Draft Prompt ID)', isExpanded: false },
            { sectionKey: 'mJInboxGovernancePoliciesDefaultEntityLinkPromptID', sectionName: 'Inbox Governance Policies (Default Entity Link Prompt ID)', isExpanded: false },
            { sectionKey: 'mJRecordDigestTypes', sectionName: 'Record Digest Types', isExpanded: false }
        ]);
    }
}

