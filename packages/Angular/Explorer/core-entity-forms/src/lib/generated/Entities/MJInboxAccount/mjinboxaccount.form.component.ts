import { Component } from '@angular/core';
import { MJInboxAccountEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Inbox Accounts') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjinboxaccount-form',
    templateUrl: './mjinboxaccount.form.component.html'
})
export class MJInboxAccountFormComponent extends BaseFormComponent {
    public record!: MJInboxAccountEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'accountConfiguration', sectionName: 'Account Configuration', isExpanded: true },
            { sectionKey: 'syncStatusAndSettings', sectionName: 'Sync Status and Settings', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJInboxThreads', sectionName: 'Inbox Threads', isExpanded: false },
            { sectionKey: 'mJInboxMessages', sectionName: 'Inbox Messages', isExpanded: false },
            { sectionKey: 'mJCalendarAvailabilityAccounts', sectionName: 'Calendar Availability Accounts', isExpanded: false }
        ]);
    }
}

