import { Component } from '@angular/core';
import { MJCalendarAvailabilityProjectionEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Calendar Availability Projections') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjcalendaravailabilityprojection-form',
    templateUrl: './mjcalendaravailabilityprojection.form.component.html'
})
export class MJCalendarAvailabilityProjectionFormComponent extends BaseFormComponent {
    public record!: MJCalendarAvailabilityProjectionEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

