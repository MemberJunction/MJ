import { Component } from '@angular/core';
import { MJSchedulingEventTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Scheduling Event Types') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjschedulingeventtype-form',
    templateUrl: './mjschedulingeventtype.form.component.html'
})
export class MJSchedulingEventTypeFormComponent extends BaseFormComponent {
    public record!: MJSchedulingEventTypeEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJSchedulingBookings', sectionName: 'Scheduling Bookings', isExpanded: false }
        ]);
    }
}

