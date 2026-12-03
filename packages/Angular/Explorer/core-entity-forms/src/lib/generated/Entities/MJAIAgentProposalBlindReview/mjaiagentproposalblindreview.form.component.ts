import { Component } from '@angular/core';
import { MJAIAgentProposalBlindReviewEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: AI Agent Proposal Blind Reviews') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaiagentproposalblindreview-form',
    templateUrl: './mjaiagentproposalblindreview.form.component.html'
})
export class MJAIAgentProposalBlindReviewFormComponent extends BaseFormComponent {
    public record!: MJAIAgentProposalBlindReviewEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'proposalDetails', sectionName: 'Proposal Details', isExpanded: true },
            { sectionKey: 'aIReviewDecision', sectionName: 'AI Review Decision', isExpanded: true },
            { sectionKey: 'settlementInformation', sectionName: 'Settlement Information', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

