import { Component } from '@angular/core';
import { MJCommunicationProviderEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"
import { JoinGridComponent } from "@memberjunction/ng-join-grid"

@RegisterClass(BaseFormComponent, 'MJ: Communication Providers') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjcommunicationprovider-form',
    templateUrl: './mjcommunicationprovider.form.component.html'
})
export class MJCommunicationProviderFormComponent extends BaseFormComponent {
    public record!: MJCommunicationProviderEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'providerDetails', sectionName: 'Provider Details', isExpanded: true },
            { sectionKey: 'operationalSettings', sectionName: 'Operational Settings', isExpanded: true },
            { sectionKey: 'advancedCapabilities', sectionName: 'Advanced Capabilities', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJCommunicationLogs', sectionName: 'Communication Logs', isExpanded: false },
            { sectionKey: 'mJCommunicationProviderMessageTypes', sectionName: 'Message Types', isExpanded: false },
            { sectionKey: 'mJCalendarSyncStates', sectionName: 'Calendar Sync States', isExpanded: false },
            { sectionKey: 'mJCalendarEventLinks', sectionName: 'Calendar Event Links', isExpanded: false },
            { sectionKey: 'mJCommunicationProviderEvents', sectionName: 'Communication Provider Events', isExpanded: false },
            { sectionKey: 'mJCommunicationActivities', sectionName: 'Communication Activities', isExpanded: false },
            { sectionKey: 'mJCommunicationSendingDomains', sectionName: 'Communication Sending Domains', isExpanded: false },
            { sectionKey: 'mJCommunicationSenders', sectionName: 'Communication Senders', isExpanded: false },
            { sectionKey: 'mJCommunicationSubscriptions', sectionName: 'Communication Subscriptions', isExpanded: false },
            { sectionKey: 'mJAIAgentUserPolicyCommunicationChannels', sectionName: 'AI Agent User Policy Communication Channels', isExpanded: false },
            { sectionKey: 'mJMessagingApps', sectionName: 'Messaging Apps', isExpanded: false }
        ]);
    }
}

