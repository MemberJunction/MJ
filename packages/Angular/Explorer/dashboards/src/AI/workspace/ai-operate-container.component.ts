import { Component, ChangeDetectionStrategy } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { RegisterClass } from '@memberjunction/global';
import { AIWorkspaceSection, BaseAIWorkspaceContainerComponent } from './base-ai-workspace-container.component';

/**
 * AI App — Group 1: Operate.
 * Houses the Command Center overview (`AIMonitorResource`), Human-in-the-Loop
 * Agent Requests (`AIAgentRequestsResource`), and Live Executions & Traces
 * (`AIExecutionMonitoringResource`).
 */
@RegisterClass(BaseResourceComponent, 'AIOperateResource')
@Component({
    standalone: false,
    selector: 'mj-ai-operate-container',
    templateUrl: './ai-workspace-container.component.html',
    styleUrls: ['./ai-workspace-container.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AIOperateContainerComponent extends BaseAIWorkspaceContainerComponent {
    public readonly GroupKey = 'operate';
    public readonly GroupTitle = 'Operate';
    public readonly GroupIcon = 'fa-solid fa-gauge-high';

    public readonly Sections: ReadonlyArray<AIWorkspaceSection> = [
        {
            Id: 'overview',
            Aliases: ['command-center', 'home'],
            Group: 'Operate',
            Label: 'Command Center',
            Icon: 'fa-solid fa-gauge-high',
            Description: 'Live AI KPIs, ZDR compliance posture, alerts, and quick-jump directory',
            DriverClass: 'AIMonitorResource',
        },
        {
            Id: 'agent-requests',
            Aliases: ['requests', 'hitl'],
            Group: 'Operate',
            Label: 'Agent Requests',
            Icon: 'fa-solid fa-inbox',
            Description: 'Human-in-the-loop approvals, clarifications, and escalations inbox',
            DriverClass: 'AIAgentRequestsResource',
        },
        {
            Id: 'executions',
            Aliases: ['live-executions', 'monitor', 'traces'],
            Group: 'Operate',
            Label: 'Live Executions & Traces',
            Icon: 'fa-solid fa-wave-square',
            Description: 'Real-time execution monitor, latency trends, and performance heatmap',
            DriverClass: 'AIExecutionMonitoringResource',
        },
    ];
}

export function LoadAIOperateContainer(): void {
    // Tree-shaking prevention
}
