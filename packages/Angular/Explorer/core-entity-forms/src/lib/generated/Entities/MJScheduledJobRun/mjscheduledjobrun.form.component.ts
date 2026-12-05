import { Component } from '@angular/core';
import { MJScheduledJobRunEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Scheduled Job Runs') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjscheduledjobrun-form',
    templateUrl: './mjscheduledjobrun.form.component.html'
})
export class MJScheduledJobRunFormComponent extends BaseFormComponent {
    public record!: MJScheduledJobRunEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'jobDetails', sectionName: 'Job Details', isExpanded: true },
            { sectionKey: 'timingQueue', sectionName: 'Timing & Queue', isExpanded: true },
            { sectionKey: 'outcomeStatus', sectionName: 'Outcome & Status', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJProcessRuns', sectionName: 'Process Runs', isExpanded: false },
            { sectionKey: 'mJAIAgentRuns', sectionName: 'AI Agent Runs', isExpanded: false },
            { sectionKey: 'mJCompanyIntegrationRuns', sectionName: 'Company Integration Runs', isExpanded: false },
            { sectionKey: 'mJMLScoringRuns', sectionName: 'ML Scoring Runs', isExpanded: false },
            { sectionKey: 'mJMLMonitoringResults', sectionName: 'ML Monitoring Results', isExpanded: false },
            { sectionKey: 'mJGraphScorecardRuns', sectionName: 'Graph Scorecard Runs', isExpanded: false },
            { sectionKey: 'mJGraphMetricTriggerEvents', sectionName: 'Graph Metric Trigger Events', isExpanded: false },
            { sectionKey: 'mJGraphExtractionEvaluationRuns', sectionName: 'Graph Extraction Evaluation Runs', isExpanded: false }
        ]);
    }
}

