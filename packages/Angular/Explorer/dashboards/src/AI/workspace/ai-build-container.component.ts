import { Component, ChangeDetectionStrategy } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { RegisterClass } from '@memberjunction/global';
import { AIWorkspaceSection, BaseAIWorkspaceContainerComponent } from './base-ai-workspace-container.component';

/**
 * AI App — Group 4: Build.
 * Three dedicated first-class peer subsections: Agents (`AIAgentsResource`),
 * Prompts (`AIPromptsResource`), and MCP (`MCPResource`).
 */
@RegisterClass(BaseResourceComponent, 'AIBuildResource')
@Component({
    standalone: false,
    selector: 'mj-ai-build-container',
    templateUrl: './ai-workspace-container.component.html',
    styleUrls: ['./ai-workspace-container.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AIBuildContainerComponent extends BaseAIWorkspaceContainerComponent {
    public readonly GroupKey = 'build';
    public readonly GroupTitle = 'Build';
    public readonly GroupIcon = 'fa-solid fa-cubes';

    public readonly Sections: ReadonlyArray<AIWorkspaceSection> = [
        {
            Id: 'agents',
            Aliases: ['ai-agents'],
            Group: 'Build',
            Label: 'Agents',
            Icon: 'fa-solid fa-robot',
            Description: 'Full AI Agents directory with Grid/List/Tree views, Privacy badges, Run harness, and Hierarchy editor',
            DriverClass: 'AIAgentsResource',
        },
        {
            Id: 'prompts',
            Aliases: ['ai-prompts'],
            Group: 'Build',
            Label: 'Prompts',
            Icon: 'fa-solid fa-comment-dots',
            Description: 'AI Prompts catalog with Grid/List/Priority Matrix views, Version History & Diff, and Test Runner',
            DriverClass: 'AIPromptsResource',
        },
        {
            Id: 'mcp',
            Aliases: ['mcp-servers', 'tools'],
            Group: 'Build',
            Label: 'MCP',
            Icon: 'fa-solid fa-plug-circle-bolt',
            Description: 'MCP Servers, Connections, Discovered Tools, OAuth/Credentials, and Execution Logs',
            DriverClass: 'MCPResource',
        },
    ];
}

export function LoadAIBuildContainer(): void {
    // Tree-shaking prevention
}
