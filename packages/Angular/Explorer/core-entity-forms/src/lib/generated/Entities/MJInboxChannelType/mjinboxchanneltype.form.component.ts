import { Component } from '@angular/core';
import { MJInboxChannelTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Inbox Channel Types') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjinboxchanneltype-form',
    templateUrl: './mjinboxchanneltype.form.component.html'
})
export class MJInboxChannelTypeFormComponent extends BaseFormComponent {
    public record!: MJInboxChannelTypeEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJInboxAccounts', sectionName: 'Inbox Accounts', isExpanded: false }
        ]);
    }
}

