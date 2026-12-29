import { Component } from '@angular/core';
import { MJInboxThreadEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Inbox Threads') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjinboxthread-form',
    templateUrl: './mjinboxthread.form.component.html'
})
export class MJInboxThreadFormComponent extends BaseFormComponent {
    public record!: MJInboxThreadEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJInboxEntityLinks', sectionName: 'Inbox Entity Links', isExpanded: false },
            { sectionKey: 'mJInboxMessages', sectionName: 'Inbox Messages', isExpanded: false }
        ]);
    }
}

