import { Component } from '@angular/core';
import { MJSchedulingBookingEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Scheduling Bookings') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjschedulingbooking-form',
    templateUrl: './mjschedulingbooking.form.component.html'
})
export class MJSchedulingBookingFormComponent extends BaseFormComponent {
    public record!: MJSchedulingBookingEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

