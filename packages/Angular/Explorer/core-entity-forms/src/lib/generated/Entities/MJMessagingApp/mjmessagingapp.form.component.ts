import { Component } from '@angular/core';
import { MJMessagingAppEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Messaging Apps') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjmessagingapp-form',
    templateUrl: './mjmessagingapp.form.component.html'
})
export class MJMessagingAppFormComponent extends BaseFormComponent {
    public record!: MJMessagingAppEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'appDetails', sectionName: 'App Details', isExpanded: true },
            { sectionKey: 'integrationAuthentication', sectionName: 'Integration & Authentication', isExpanded: true },
            { sectionKey: 'configurationRouting', sectionName: 'Configuration & Routing', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJScopedNotificationTargets', sectionName: 'Scoped Notification Targets', isExpanded: false },
            { sectionKey: 'mJMessagingAppAgents', sectionName: 'Messaging App Agents', isExpanded: false },
            { sectionKey: 'mJMessagingAppUserConversations', sectionName: 'Messaging App User Conversations', isExpanded: false }
        ]);
    }
}

