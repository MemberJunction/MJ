import { Component } from '@angular/core';
import { MJCommunicationSubscriptionEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Communication Subscriptions') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjcommunicationsubscription-form',
    templateUrl: './mjcommunicationsubscription.form.component.html'
})
export class MJCommunicationSubscriptionFormComponent extends BaseFormComponent {
    public record!: MJCommunicationSubscriptionEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'subscriptionDetails', sectionName: 'Subscription Details', isExpanded: true },
            { sectionKey: 'webhookAndConfiguration', sectionName: 'Webhook and Configuration', isExpanded: true },
            { sectionKey: 'lifecycleAndStatus', sectionName: 'Lifecycle and Status', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

