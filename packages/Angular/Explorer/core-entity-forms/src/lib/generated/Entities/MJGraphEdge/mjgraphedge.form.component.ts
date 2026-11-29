import { Component } from '@angular/core';
import { MJGraphEdgeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Graph Edges') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjgraphedge-form',
    templateUrl: './mjgraphedge.form.component.html'
})
export class MJGraphEdgeFormComponent extends BaseFormComponent {
    public record!: MJGraphEdgeEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJAIAgentLearningCycleProposals', sectionName: 'AI Agent Learning Cycle Proposals', isExpanded: false },
            { sectionKey: 'mJAIAgentLearningCycleProposalSources', sectionName: 'AI Agent Learning Cycle Proposal Sources', isExpanded: false }
        ]);
    }
}

