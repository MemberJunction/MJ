import { Component } from '@angular/core';
import { MJAvailabilityScheduleEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Availability Schedules') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjavailabilityschedule-form',
    templateUrl: './mjavailabilityschedule.form.component.html'
})
export class MJAvailabilityScheduleFormComponent extends BaseFormComponent {
    public record!: MJAvailabilityScheduleEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJSchedulingEventTypes', sectionName: 'Scheduling Event Types', isExpanded: false },
            { sectionKey: 'mJSchedulingHostPoolMembers', sectionName: 'Scheduling Host Pool Members', isExpanded: false }
        ]);
    }
}

