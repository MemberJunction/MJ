import { Component, ChangeDetectionStrategy } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { RegisterClass } from '@memberjunction/global';
import { AIWorkspaceSection, BaseAIWorkspaceContainerComponent } from './base-ai-workspace-container.component';

/**
 * AI App — Group 3: Infra.
 * Houses the full searchable/filterable Models & Vendors catalog (`AIModelsResource`),
 * Configurations & Routing (`AIConfigResource`), Realtime Voice/SIP Bridges
 * (`AIRealtimeBridgesResource`), and Stored Credentials (`CredentialsListResource`).
 */
@RegisterClass(BaseResourceComponent, 'AIInfraResource')
@Component({
    standalone: false,
    selector: 'mj-ai-infra-container',
    templateUrl: './ai-workspace-container.component.html',
    styleUrls: ['./ai-workspace-container.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AIInfraContainerComponent extends BaseAIWorkspaceContainerComponent {
    public readonly GroupKey = 'infra';
    public readonly GroupTitle = 'Infra';
    public readonly GroupIcon = 'fa-solid fa-server';

    public readonly Sections: ReadonlyArray<AIWorkspaceSection> = [
        {
            Id: 'models',
            Aliases: ['models-vendors', 'vendors'],
            Group: 'Infrastructure',
            Label: 'Models & Vendors',
            Icon: 'fa-solid fa-microchip',
            Description: 'Full All-Models catalog, multi-facet filters, HostingType & ZDR Vendor Matrix, and Vendors directory',
            DriverClass: 'AIModelsResource',
        },
        {
            Id: 'configurations',
            Aliases: ['configuration', 'config', 'system-config', 'routing'],
            Group: 'Infrastructure',
            Label: 'Configurations & Routing',
            Icon: 'fa-solid fa-sliders',
            Description: 'AI Configuration inheritance chains, default privacy requirements, linked prompts, and parameters',
            DriverClass: 'AIConfigResource',
        },
        {
            Id: 'realtime',
            Aliases: ['realtime-bridges', 'realtime-management'],
            Group: 'Infrastructure',
            Label: 'Realtime Bridges',
            Icon: 'fa-solid fa-tower-broadcast',
            Description: 'Live voice sessions, bridge providers, agent identities, channels, and co-agents',
            DriverClass: 'AIRealtimeBridgesResource',
        },
        {
            Id: 'credentials',
            Aliases: ['vault', 'stored-credentials'],
            Group: 'Infrastructure',
            Label: 'Credentials',
            Icon: 'fa-solid fa-vault',
            Description: 'Manage stored MJ: Credentials accounts used by AI vendors and MCP connections',
            DriverClass: 'CredentialsListResource',
        },
    ];
}

export function LoadAIInfraContainer(): void {
    // Tree-shaking prevention
}
