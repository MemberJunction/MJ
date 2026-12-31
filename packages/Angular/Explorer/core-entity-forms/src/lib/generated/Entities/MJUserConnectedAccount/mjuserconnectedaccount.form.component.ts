import { Component } from '@angular/core';
import { MJUserConnectedAccountEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: User Connected Accounts') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjuserconnectedaccount-form',
    templateUrl: './mjuserconnectedaccount.form.component.html'
})
export class MJUserConnectedAccountFormComponent extends BaseFormComponent {
    public record!: MJUserConnectedAccountEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJUserWorkSurfacePreferences', sectionName: 'User Work Surface Preferences', isExpanded: false },
            { sectionKey: 'mJWorkActivities', sectionName: 'Work Activities', isExpanded: false },
            { sectionKey: 'mJUserConnectedAccountBindings', sectionName: 'User Connected Account Bindings', isExpanded: false },
            { sectionKey: 'mJInboxAccounts', sectionName: 'Inbox Accounts', isExpanded: false },
            { sectionKey: 'mJCalendarAvailabilityAccounts', sectionName: 'Calendar Availability Accounts', isExpanded: false }
        ]);
    }
}

