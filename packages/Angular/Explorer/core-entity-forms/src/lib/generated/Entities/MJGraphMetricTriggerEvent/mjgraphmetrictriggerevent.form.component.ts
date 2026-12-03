import { Component } from '@angular/core';
import { MJGraphMetricTriggerEventEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Graph Metric Trigger Events') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjgraphmetrictriggerevent-form',
    templateUrl: './mjgraphmetrictriggerevent.form.component.html'
})
export class MJGraphMetricTriggerEventFormComponent extends BaseFormComponent {
    public record!: MJGraphMetricTriggerEventEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'relationshipsAndContext', sectionName: 'Relationships and Context', isExpanded: true },
            { sectionKey: 'eventInformation', sectionName: 'Event Information', isExpanded: true },
            { sectionKey: 'acknowledgementAndResolution', sectionName: 'Acknowledgement and Resolution', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

