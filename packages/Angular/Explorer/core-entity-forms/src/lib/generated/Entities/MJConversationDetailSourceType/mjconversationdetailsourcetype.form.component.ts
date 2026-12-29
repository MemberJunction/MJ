import { Component } from '@angular/core';
import { MJConversationDetailSourceTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Conversation Detail Source Types') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjconversationdetailsourcetype-form',
    templateUrl: './mjconversationdetailsourcetype.form.component.html'
})
export class MJConversationDetailSourceTypeFormComponent extends BaseFormComponent {
    public record!: MJConversationDetailSourceTypeEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJConversationDetails', sectionName: 'Conversation Details', isExpanded: false }
        ]);
    }
}

