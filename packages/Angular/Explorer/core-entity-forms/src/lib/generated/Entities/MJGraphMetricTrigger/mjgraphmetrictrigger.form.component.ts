import { Component } from '@angular/core';
import { MJGraphMetricTriggerEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Graph Metric Triggers') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjgraphmetrictrigger-form',
    templateUrl: './mjgraphmetrictrigger.form.component.html'
})
export class MJGraphMetricTriggerFormComponent extends BaseFormComponent {
    public record!: MJGraphMetricTriggerEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'graphRelationships', sectionName: 'Graph Relationships', isExpanded: true },
            { sectionKey: 'executionAndActions', sectionName: 'Execution and Actions', isExpanded: true },
            { sectionKey: 'triggerDetails', sectionName: 'Trigger Details', isExpanded: true },
            { sectionKey: 'thresholdConfiguration', sectionName: 'Threshold Configuration', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJGraphMetricTriggerEvents', sectionName: 'Graph Metric Trigger Events', isExpanded: false }
        ]);
    }
}

