import { Component } from '@angular/core';
import { MJMeetingChatMessageEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Meeting Chat Messages') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjmeetingchatmessage-form',
    templateUrl: './mjmeetingchatmessage.form.component.html'
})
export class MJMeetingChatMessageFormComponent extends BaseFormComponent {
    public record!: MJMeetingChatMessageEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJMeetingChatMessages', sectionName: 'Meeting Chat Messages', isExpanded: false }
        ]);
    }
}

