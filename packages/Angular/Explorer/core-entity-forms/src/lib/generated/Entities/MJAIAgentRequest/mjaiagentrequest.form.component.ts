import { Component } from '@angular/core';
import { MJAIAgentRequestEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: AI Agent Requests') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaiagentrequest-form',
    templateUrl: './mjaiagentrequest.form.component.html'
})
export class MJAIAgentRequestFormComponent extends BaseFormComponent {
    public record!: MJAIAgentRequestEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'requestSummary', sectionName: 'Request Summary', isExpanded: true },
            { sectionKey: 'responseSummary', sectionName: 'Response Summary', isExpanded: true },
            { sectionKey: 'executionContext', sectionName: 'Execution Context', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJAIAgentLearningCycleProposals', sectionName: 'AI Agent Learning Cycle Proposals', isExpanded: false },
            { sectionKey: 'mJAgentDecisionLogs', sectionName: 'Agent Decision Logs', isExpanded: false },
            { sectionKey: 'mJMLBuildApprovalClaims', sectionName: 'ML Build Approval Claims', isExpanded: false },
            { sectionKey: 'mJGraphExtractionEvaluationRuns', sectionName: 'Graph Extraction Evaluation Runs', isExpanded: false },
            { sectionKey: 'mJInboxMessages', sectionName: 'Inbox Messages', isExpanded: false }
        ]);
    }
}

