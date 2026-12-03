import { Component, OnInit } from '@angular/core';
import type { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

/** The Chat Apps tab of the Communication app: Teams bots and the Teams publisher details. */
@RegisterClass(BaseResourceComponent, 'CommunicationChatAppsResource')
@Component({
    standalone: false,
    selector: 'mj-communication-chat-apps-resource',
    template: `
    <mj-page-layout>
      <mj-page-header
        Title="Chat Apps"
        Icon="fa-brands fa-microsoft"
        Subtitle="Teams bots for MJ agents: the main bot, one app per agent, and the publisher details">
      </mj-page-header>
      <mj-page-body>
        <mj-messaging-bot-list [Provider]="ProviderToUse"></mj-messaging-bot-list>
      </mj-page-body>
    </mj-page-layout>
    `,
})
export class CommunicationChatAppsResourceComponent extends BaseResourceComponent implements OnInit {
    public override ngOnInit(): void {
        super.ngOnInit();
        this.NotifyLoadComplete();
    }

    public async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Chat Apps';
    }

    public async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-brands fa-microsoft';
    }
}
