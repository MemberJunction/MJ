import { Component } from '@angular/core';
import { MJGraphExtractionEvaluationRunEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Graph Extraction Evaluation Runs') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjgraphextractionevaluationrun-form',
    templateUrl: './mjgraphextractionevaluationrun.form.component.html'
})
export class MJGraphExtractionEvaluationRunFormComponent extends BaseFormComponent {
    public record!: MJGraphExtractionEvaluationRunEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'runConfiguration', sectionName: 'Run Configuration', isExpanded: true },
            { sectionKey: 'aIConfigurationAndProvenance', sectionName: 'AI Configuration and Provenance', isExpanded: true },
            { sectionKey: 'auditAndVerification', sectionName: 'Audit and Verification', isExpanded: true },
            { sectionKey: 'extractionAndPerformanceMetrics', sectionName: 'Extraction and Performance Metrics', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJGraphScorecardRuns', sectionName: 'Graph Scorecard Runs', isExpanded: false },
            { sectionKey: 'mJGraphExtractionEvaluationItems', sectionName: 'Graph Extraction Evaluation Items', isExpanded: false }
        ]);
    }
}

