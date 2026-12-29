import { Component } from '@angular/core';
import { MJMeetingWaitingRoomEntryEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Meeting Waiting Room Entries') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjmeetingwaitingroomentry-form',
    templateUrl: './mjmeetingwaitingroomentry.form.component.html'
})
export class MJMeetingWaitingRoomEntryFormComponent extends BaseFormComponent {
    public record!: MJMeetingWaitingRoomEntryEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

