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
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

