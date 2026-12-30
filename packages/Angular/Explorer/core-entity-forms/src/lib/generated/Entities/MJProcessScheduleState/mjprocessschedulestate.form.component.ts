import { Component } from '@angular/core';
import { MJProcessScheduleStateEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Process Schedule States') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjprocessschedulestate-form',
    templateUrl: './mjprocessschedulestate.form.component.html'
})
export class MJProcessScheduleStateFormComponent extends BaseFormComponent {
    public record!: MJProcessScheduleStateEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

