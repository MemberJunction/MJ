import { Component } from '@angular/core';
import { MJAIAgentLearningCycleProposalEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: AI Agent Learning Cycle Proposals') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaiagentlearningcycleproposal-form',
    templateUrl: './mjaiagentlearningcycleproposal.form.component.html'
})
export class MJAIAgentLearningCycleProposalFormComponent extends BaseFormComponent {
    public record!: MJAIAgentLearningCycleProposalEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'relationshipsScoping', sectionName: 'Relationships & Scoping', isExpanded: true },
            { sectionKey: 'proposalCore', sectionName: 'Proposal Core', isExpanded: true },
            { sectionKey: 'generatorMetrics', sectionName: 'Generator Metrics', isExpanded: true },
            { sectionKey: 'verificationFalsification', sectionName: 'Verification & Falsification', isExpanded: true },
            { sectionKey: 'evaluationMetrics', sectionName: 'Evaluation & Metrics', isExpanded: true },
            { sectionKey: 'promotionReview', sectionName: 'Promotion & Review', isExpanded: true },
            { sectionKey: 'lifecycleMaterialization', sectionName: 'Lifecycle & Materialization', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJAIAgentNotes', sectionName: 'AI Agent Notes', isExpanded: false },
            { sectionKey: 'mJAISkills', sectionName: 'AI Skills', isExpanded: false },
            { sectionKey: 'mJAIAgentLearningCycleProposalSources', sectionName: 'AI Agent Learning Cycle Proposal Sources', isExpanded: false },
            { sectionKey: 'mJAIAgentLearningCycleProposals', sectionName: 'AI Agent Learning Cycle Proposals', isExpanded: false },
            { sectionKey: 'mJAIAgentProposalBlindReviews', sectionName: 'AI Agent Proposal Blind Reviews', isExpanded: false }
        ]);
    }
}

