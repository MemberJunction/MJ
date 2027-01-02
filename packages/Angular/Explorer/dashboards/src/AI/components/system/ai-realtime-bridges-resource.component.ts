import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

/**
 * Infra → Realtime Bridges resource wrapper.
 * Hosts `RealtimeManagementComponent` (all 7 operational sub-tabs: Live Sessions,
 * Bridge Providers, Agent Identities, Channels, Co-Agents, Session History, Metrics)
 * cleanly inside Infra alongside Models & Configurations.
 */
@RegisterClass(BaseResourceComponent, 'AIRealtimeBridgesResource')
@Component({
    standalone: false,
    selector: 'mj-ai-realtime-bridges-resource',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <mj-page-layout>
            <mj-page-header
                data-mj-tour-anchor="ai.infra.realtime.header"
                Title="Realtime Bridges"
                Icon="fa-solid fa-tower-broadcast"
                Subtitle="Live voice/SIP sessions, bridge providers, agent identities, channels, and co-agents">
                <div toolbar>
                    <mj-filter-chip Label="24h" [Active]="TimeRange === '24h'" (Clicked)="TimeRange = '24h'"></mj-filter-chip>
                    <mj-filter-chip Label="7d" [Active]="TimeRange === '7d'" (Clicked)="TimeRange = '7d'"></mj-filter-chip>
                    <mj-filter-chip Label="30d" [Active]="TimeRange === '30d'" (Clicked)="TimeRange = '30d'"></mj-filter-chip>
                </div>
            </mj-page-header>
            <mj-page-body [Padding]="true">
                <app-realtime-management [TimeRange]="TimeRange"></app-realtime-management>
            </mj-page-body>
        </mj-page-layout>
    `,
    styles: [`
        :host {
            display: block;
            height: 100%;
        }
    `],
})
export class AIRealtimeBridgesResourceComponent extends BaseResourceComponent implements OnInit {
    public TimeRange = '7d';

    public override ngOnInit(): void {
        super.ngOnInit();
        this.NotifyLoadComplete();
    }

    public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Realtime Bridges';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-tower-broadcast';
    }
}

export function LoadAIRealtimeBridgesResource(): void {
    // Tree-shaking prevention
}
