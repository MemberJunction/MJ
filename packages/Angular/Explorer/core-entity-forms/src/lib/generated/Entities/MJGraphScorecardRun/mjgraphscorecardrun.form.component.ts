import { Component } from '@angular/core';
import { MJGraphScorecardRunEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Graph Scorecard Runs') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjgraphscorecardrun-form',
    templateUrl: './mjgraphscorecardrun.form.component.html'
})
export class MJGraphScorecardRunFormComponent extends BaseFormComponent {
    public record!: MJGraphScorecardRunEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'executionStatus', sectionName: 'Execution & Status', isExpanded: true },
            { sectionKey: 'governanceMetrics', sectionName: 'Governance Metrics', isExpanded: true },
            { sectionKey: 'narrativeReports', sectionName: 'Narrative Reports', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJGraphScorecardMeasures', sectionName: 'Graph Scorecard Measures', isExpanded: false }
        ]);
    }
}

