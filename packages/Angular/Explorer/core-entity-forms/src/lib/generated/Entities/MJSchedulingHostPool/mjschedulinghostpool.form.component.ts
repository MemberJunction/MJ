import { Component } from '@angular/core';
import { MJSchedulingHostPoolEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Scheduling Host Pools') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjschedulinghostpool-form',
    templateUrl: './mjschedulinghostpool.form.component.html'
})
export class MJSchedulingHostPoolFormComponent extends BaseFormComponent {
    public record!: MJSchedulingHostPoolEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJSchedulingBookings', sectionName: 'Scheduling Bookings', isExpanded: false },
            { sectionKey: 'mJSchedulingEventTypes', sectionName: 'Scheduling Event Types', isExpanded: false },
            { sectionKey: 'mJSchedulingHostPoolMembers', sectionName: 'Scheduling Host Pool Members', isExpanded: false }
        ]);
    }
}

