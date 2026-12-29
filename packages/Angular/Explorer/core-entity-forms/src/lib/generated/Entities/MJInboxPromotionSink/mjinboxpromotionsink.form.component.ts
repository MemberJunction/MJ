import { Component } from '@angular/core';
import { MJInboxPromotionSinkEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Inbox Promotion Sinks') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjinboxpromotionsink-form',
    templateUrl: './mjinboxpromotionsink.form.component.html'
})
export class MJInboxPromotionSinkFormComponent extends BaseFormComponent {
    public record!: MJInboxPromotionSinkEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJInboxEntityLinks', sectionName: 'Inbox Entity Links', isExpanded: false }
        ]);
    }
}

