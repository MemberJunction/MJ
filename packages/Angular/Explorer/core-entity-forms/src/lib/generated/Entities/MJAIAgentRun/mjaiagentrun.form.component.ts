import { Component } from '@angular/core';
import { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: AI Agent Runs') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaiagentrun-form',
    templateUrl: './mjaiagentrun.form.component.html'
})
export class MJAIAgentRunFormComponent extends BaseFormComponent {
    public record!: MJAIAgentRunEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'runIdentificationHierarchy', sectionName: 'Run Identification & Hierarchy', isExpanded: true },
            { sectionKey: 'executionDetailsOutcome', sectionName: 'Execution Details & Outcome', isExpanded: true },
            { sectionKey: 'contextualRelationships', sectionName: 'Contextual Relationships', isExpanded: true },
            { sectionKey: 'resourceUsageCost', sectionName: 'Resource Usage & Cost', isExpanded: true },
            { sectionKey: 'configurationOverrides', sectionName: 'Configuration & Overrides', isExpanded: true },
            { sectionKey: 'testingValidation', sectionName: 'Testing & Validation', isExpanded: true },
            { sectionKey: 'scopeMultiTenant', sectionName: 'Scope & Multi-Tenant', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJAIAgentExamples', sectionName: 'AI Agent Examples', isExpanded: false },
            { sectionKey: 'mJAIAgentNotes', sectionName: 'AI Agent Notes', isExpanded: false },
            { sectionKey: 'mJAIAgentRequestsOriginatingAgentRunID', sectionName: 'AI Agent Requests (Originating Agent Run)', isExpanded: false },
            { sectionKey: 'mJAIAgentRunMedias', sectionName: 'AI Agent Run Medias', isExpanded: false },
            { sectionKey: 'mJAIAgentRunSteps', sectionName: 'AI Agent Run Steps', isExpanded: false },
            { sectionKey: 'mJAIAgentRunsParentRunID', sectionName: 'AI Agent Runs (Parent Run)', isExpanded: false },
            { sectionKey: 'mJAIAgentRequestsResumingAgentRunID', sectionName: 'AI Agent Requests (Resuming Agent Run)', isExpanded: false },
            { sectionKey: 'mJAIAgentRunsLastRunID', sectionName: 'AI Agent Runs (Last Run)', isExpanded: false },
            { sectionKey: 'mJProcessRunDetails', sectionName: 'Process Run Details', isExpanded: false },
            { sectionKey: 'mJDuplicateRunDetailMatches', sectionName: 'Duplicate Run Detail Matches', isExpanded: false },
            { sectionKey: 'mJExperimentSessionIterations', sectionName: 'Experiment Session Iterations', isExpanded: false },
            { sectionKey: 'mJExperimentSessions', sectionName: 'Experiment Sessions', isExpanded: false },
            { sectionKey: 'mJTasks', sectionName: 'Tasks', isExpanded: false },
            { sectionKey: 'mJUserRoutineRuns', sectionName: 'User Routine Runs', isExpanded: false },
            { sectionKey: 'mJConversationSkills', sectionName: 'Conversation Skills', isExpanded: false },
            { sectionKey: 'mJRubricEvaluations', sectionName: 'Rubric Evaluations', isExpanded: false },
            { sectionKey: 'mJAIAgentContextItems', sectionName: 'AI Agent Context Items', isExpanded: false },
            { sectionKey: 'mJTourRuns', sectionName: 'Tour Runs', isExpanded: false },
            { sectionKey: 'mJAIAgentLearningCycleProposalSources', sectionName: 'AI Agent Learning Cycle Proposal Sources', isExpanded: false },
            { sectionKey: 'mJAIAgentLearningCycles', sectionName: 'AI Agent Learning Cycles', isExpanded: false },
            { sectionKey: 'mJAgentDecisionLogsSessionRunID', sectionName: 'Agent Decision Logs (Session Run)', isExpanded: false },
            { sectionKey: 'mJAgentDecisionLogsAgentRunID', sectionName: 'Agent Decision Logs (Agent Run)', isExpanded: false },
            { sectionKey: 'mJMLBuildApprovalClaims', sectionName: 'ML Build Approval Claims', isExpanded: false },
            { sectionKey: 'mJSplitTestRunObservations', sectionName: 'Split Test Run Observations', isExpanded: false },
            { sectionKey: 'mJInboxMessagesInitiatedByAgentRunID', sectionName: 'Inbox Messages (Initiated By Agent Run ID)', isExpanded: false },
            { sectionKey: 'mJRecordDigests', sectionName: 'Record Digests', isExpanded: false },
            { sectionKey: 'mJInboxMessagesAgentHandledByRunID', sectionName: 'Inbox Messages (Agent Handled By Run ID)', isExpanded: false }
        ]);
    }
}

