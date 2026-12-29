import { Component } from '@angular/core';
import { MJInboxCategoryEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Inbox Categories') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjinboxcategory-form',
    templateUrl: './mjinboxcategory.form.component.html'
})
export class MJInboxCategoryFormComponent extends BaseFormComponent {
    public record!: MJInboxCategoryEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJInboxThreads', sectionName: 'Inbox Threads', isExpanded: false },
            { sectionKey: 'mJInboxCategories', sectionName: 'Inbox Categories', isExpanded: false }
        ]);
    }
}

