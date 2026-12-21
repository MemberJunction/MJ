import { Component, OnInit } from '@angular/core';
import { TEAMS_PROVIDER_NAME, type ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { PLATFORM_TEXTS } from '@memberjunction/ng-messaging-apps';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

const TEXTS = PLATFORM_TEXTS[TEAMS_PROVIDER_NAME];

/** The Microsoft Teams page of the Agent Relay app: the Teams apps of MJ agents. */
@RegisterClass(BaseResourceComponent, 'AgentRelayTeamsResource')
@Component({
    standalone: false,
    selector: 'mj-agent-relay-teams-resource',
    template: `
    <mj-page-layout>
      <mj-page-header [Title]="Texts.Title" [Icon]="Texts.Icon" [Subtitle]="Texts.HeaderLine"></mj-page-header>
      <mj-page-body>
        <mj-messaging-app-list [Provider]="ProviderToUse" Platform="Microsoft Teams"></mj-messaging-app-list>
      </mj-page-body>
    </mj-page-layout>
    `,
})
export class AgentRelayTeamsResourceComponent extends BaseResourceComponent implements OnInit {
    public readonly Texts = TEXTS;

    public override ngOnInit(): void {
        super.ngOnInit();
        this.NotifyLoadComplete();
    }

    public async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return TEXTS.Title;
    }

    public async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return TEXTS.Icon;
    }
}
