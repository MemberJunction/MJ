import { Component } from '@angular/core';
import { MJGraphEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Graphs') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjgraph-form',
    templateUrl: './mjgraph.form.component.html'
})
export class MJGraphFormComponent extends BaseFormComponent {
    public record!: MJGraphEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'graphOverview', sectionName: 'Graph Overview', isExpanded: true },
            { sectionKey: 'configurationAndPolicies', sectionName: 'Configuration and Policies', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJGraphConcepts', sectionName: 'Graph Concepts', isExpanded: false },
            { sectionKey: 'mJGraphEdges', sectionName: 'Graph Edges', isExpanded: false },
            { sectionKey: 'mJGraphEdgeProviders', sectionName: 'Graph Edge Providers', isExpanded: false },
            { sectionKey: 'mJGraphEdgeTypes', sectionName: 'Graph Edge Types', isExpanded: false },
            { sectionKey: 'mJContentSources', sectionName: 'Content Sources', isExpanded: false },
            { sectionKey: 'mJSearchScopeGraphs', sectionName: 'Search Scope Graphs', isExpanded: false },
            { sectionKey: 'mJGraphPermissions', sectionName: 'Graph Permissions', isExpanded: false },
            { sectionKey: 'mJGraphDecisionClasses', sectionName: 'Graph Decision Classes', isExpanded: false },
            { sectionKey: 'mJGraphLinks', sectionName: 'Graph Links', isExpanded: false },
            { sectionKey: 'mJGraphMetricTriggers', sectionName: 'Graph Metric Triggers', isExpanded: false },
            { sectionKey: 'mJGraphScorecardRuns', sectionName: 'Graph Scorecard Runs', isExpanded: false },
            { sectionKey: 'mJGraphMetricTriggerEvents', sectionName: 'Graph Metric Trigger Events', isExpanded: false },
            { sectionKey: 'mJGraphExtractionEvaluationRuns', sectionName: 'Graph Extraction Evaluation Runs', isExpanded: false },
            { sectionKey: 'mJGraphContradictionSweepVerdicts', sectionName: 'Graph Contradiction Sweep Verdicts', isExpanded: false }
        ]);
    }
}

