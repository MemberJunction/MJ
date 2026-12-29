import { Component } from '@angular/core';
import { MJUserConnectedAccountTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: User Connected Account Types') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjuserconnectedaccounttype-form',
    templateUrl: './mjuserconnectedaccounttype.form.component.html'
})
export class MJUserConnectedAccountTypeFormComponent extends BaseFormComponent {
    public record!: MJUserConnectedAccountTypeEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJUserConnectedAccounts', sectionName: 'User Connected Accounts', isExpanded: false },
            { sectionKey: 'mJInboxChannelTypes', sectionName: 'Inbox Channel Types', isExpanded: false }
        ]);
    }
}

