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
            { sectionKey: 'relationshipsOwnership', sectionName: 'Relationships & Ownership', isExpanded: true },
            { sectionKey: 'messageInformation', sectionName: 'Message Information', isExpanded: true },
            { sectionKey: 'securityGovernance', sectionName: 'Security & Governance', isExpanded: true },
            { sectionKey: 'datesStatus', sectionName: 'Dates & Status', isExpanded: true },
            { sectionKey: 'outboxDelivery', sectionName: 'Outbox & Delivery', isExpanded: true },
            { sectionKey: 'agentExecutionTracking', sectionName: 'Agent & Execution Tracking', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJInboxEntityLinks', sectionName: 'Inbox Entity Links', isExpanded: false }
        ]);
    }
}

