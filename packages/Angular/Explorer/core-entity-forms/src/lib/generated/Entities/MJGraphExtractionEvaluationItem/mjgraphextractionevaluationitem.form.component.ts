import { Component } from '@angular/core';
import { MJGraphExtractionEvaluationItemEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Graph Extraction Evaluation Items') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjgraphextractionevaluationitem-form',
    templateUrl: './mjgraphextractionevaluationitem.form.component.html'
})
export class MJGraphExtractionEvaluationItemFormComponent extends BaseFormComponent {
    public record!: MJGraphExtractionEvaluationItemEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'contextAndTraceability', sectionName: 'Context and Traceability', isExpanded: true },
            { sectionKey: 'evaluationItemDetails', sectionName: 'Evaluation Item Details', isExpanded: true },
            { sectionKey: 'evaluationOutcomeAndAnalysis', sectionName: 'Evaluation Outcome and Analysis', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

