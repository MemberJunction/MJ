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
            { sectionKey: 'messageContext', sectionName: 'Message Context', isExpanded: true },
            { sectionKey: 'messageDetails', sectionName: 'Message Details', isExpanded: true },
            { sectionKey: 'governanceAndProvenance', sectionName: 'Governance and Provenance', isExpanded: true },
            { sectionKey: 'senderAndRecipients', sectionName: 'Sender and Recipients', isExpanded: true },
            { sectionKey: 'messageContent', sectionName: 'Message Content', isExpanded: true },
            { sectionKey: 'securityAndCompliance', sectionName: 'Security and Compliance', isExpanded: true },
            { sectionKey: 'datesAndTimeline', sectionName: 'Dates and Timeline', isExpanded: true },
            { sectionKey: 'outboxAndDispatch', sectionName: 'Outbox and Dispatch', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJInboxEntityLinks', sectionName: 'Inbox Entity Links', isExpanded: false }
        ]);
    }
}

