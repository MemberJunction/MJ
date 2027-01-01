import { Component } from '@angular/core';
import { MJCalendarAvailabilityAccountEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Calendar Availability Accounts') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjcalendaravailabilityaccount-form',
    templateUrl: './mjcalendaravailabilityaccount.form.component.html'
})
export class MJCalendarAvailabilityAccountFormComponent extends BaseFormComponent {
    public record!: MJCalendarAvailabilityAccountEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJCalendarAvailabilityProjections', sectionName: 'Calendar Availability Projections', isExpanded: false },
            { sectionKey: 'mJSchedulingBookings', sectionName: 'Scheduling Bookings', isExpanded: false },
            { sectionKey: 'mJSchedulingHostPoolMembers', sectionName: 'Scheduling Host Pool Members', isExpanded: false }
        ]);
    }
}

