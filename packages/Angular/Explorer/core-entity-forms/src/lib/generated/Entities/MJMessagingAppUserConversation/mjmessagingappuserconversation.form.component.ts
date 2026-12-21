import { Component } from '@angular/core';
import { MJMessagingAppUserConversationEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Messaging App User Conversations') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjmessagingappuserconversation-form',
    templateUrl: './mjmessagingappuserconversation.form.component.html'
})
export class MJMessagingAppUserConversationFormComponent extends BaseFormComponent {
    public record!: MJMessagingAppUserConversationEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'conversationDetails', sectionName: 'Conversation Details', isExpanded: true },
            { sectionKey: 'messagingConfiguration', sectionName: 'Messaging Configuration', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

