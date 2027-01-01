import { Component } from '@angular/core';
import { MJInboxMessageEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Inbox Messages') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjinboxmessage-form',
    templateUrl: './mjinboxmessage.form.component.html'
})
export class MJInboxMessageFormComponent extends BaseFormComponent {
    public record!: MJInboxMessageEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJInboxEntityLinks', sectionName: 'Inbox Entity Links', isExpanded: false },
            { sectionKey: 'mJUserNotifications', sectionName: 'User Notifications', isExpanded: false }
        ]);
    }
}

