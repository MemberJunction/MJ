import '@angular/compiler';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseDashboardPart, DiscoverCompiledWidgets } from '@memberjunction/ng-dashboard-viewer';
import {
    AI_AGENT_ACTIVITY_WIDGET_CLASS,
    AIAgentActivityWidgetComponent,
    LoadAIAgentActivityWidget,
} from '../components/widgets/ai-agent-activity-widget.component';

const here = dirname(fileURLToPath(import.meta.url));
const aiDir = resolve(here, '..');
const dashboardsSrcDir = resolve(aiDir, '..');

function readRelative(relPath: string): string {
    return readFileSync(resolve(dashboardsSrcDir, relPath), 'utf8');
}

describe('AI Primitives & AIAgentActivityWidgetComponent (Wave S5 Slice 3)', () => {
    it('registers AIAgentActivityWidgetComponent under BaseDashboardPart in ClassFactory and exposes complete WidgetDiscoveryMetadata', () => {
        LoadAIAgentActivityWidget();

        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, AI_AGENT_ACTIVITY_WIDGET_CLASS);
        expect(reg).toBeDefined();
        expect(reg?.SubClass).toBe(AIAgentActivityWidgetComponent);

        const discovered = DiscoverCompiledWidgets(BaseDashboardPart);
        const match = discovered.find(w => w.CompiledWidgetClassName === AI_AGENT_ACTIVITY_WIDGET_CLASS);
        expect(match).toBeDefined();
        expect(match?.Title).toBe('AI Agent Activity');
        expect(match?.SupportedSurfaces).toEqual(['home', 'dashboard', 'companion']);
        expect(match?.DefaultSizeClass).toBe('md');
        expect(match?.DefaultColSpan).toBe(6);
        expect(match?.DefaultRowSpan).toBe(2);
        expect(match?.Properties?.map(p => p.name)).toEqual(['maxItems', 'failedOnly']);
        expect(match?.SettingsSchema?.properties).toHaveProperty('failedOnly');
        expect(match?.SettingsSchema?.properties).toHaveProperty('maxItems');
    });

    it('exports and retains AIAgentActivityWidgetComponent and UI primitives inside ai-dashboards.module.ts without editing public-api.ts', () => {
        const aiModuleSource = readRelative('ai-dashboards.module.ts');
        expect(aiModuleSource).toContain("from '@memberjunction/ui-primitives-core/angular'");
        expect(aiModuleSource).toContain('MJSurfaceComponent');
        expect(aiModuleSource).toContain('MJCardComponent');
        expect(aiModuleSource).toContain('MJStatTileComponent');
        expect(aiModuleSource).toContain('MJMetricComponent');
        expect(aiModuleSource).toContain('MJBadgeComponent');
        expect(aiModuleSource).toContain('MJRowComponent');
        expect(aiModuleSource).toContain('AIAgentActivityWidgetComponent');
        expect(aiModuleSource).toContain('LoadAIAgentActivityWidget()');

        const publicApiSource = readRelative('public-api.ts');
        expect(publicApiSource).toContain("export * from './ai-dashboards.module'");
    });

    it('composes verified UI primitives across upgraded AI dashboards and widgets', () => {
        const widgetHtml = readRelative('AI/components/widgets/ai-agent-activity-widget.component.html');
        expect(widgetHtml).toContain('<mj-surface');
        expect(widgetHtml).toContain('<mj-stat-tile');
        expect(widgetHtml).toContain('<mj-card');
        expect(widgetHtml).toContain('<mj-metric');
        expect(widgetHtml).toContain('<mj-badge');
        expect(widgetHtml).toContain('<mj-row');
        expect(widgetHtml).toContain('<mj-icon');

        const overviewTs = readRelative('AI/components/overview/ai-overview-hub.component.ts');
        expect(overviewTs).toContain('<mj-surface');
        expect(overviewTs).toContain('<mj-stat-tile');
        expect(overviewTs).toContain('<mj-card');
        expect(overviewTs).toContain('<mj-badge');

        const execSummaryTs = readRelative('AI/components/analytics/executive-summary/executive-summary.component.ts');
        expect(execSummaryTs).toContain('<mj-surface');
        expect(execSummaryTs).toContain('<mj-card');
        expect(execSummaryTs).toContain('<mj-badge');

        const agentRunsTs = readRelative('AI/components/analytics/agent-runs/agent-run-analysis.component.ts');
        expect(agentRunsTs).toContain('<mj-surface');
        expect(agentRunsTs).toContain('<mj-card');
        expect(agentRunsTs).toContain('<mj-badge');

        const promptRunsTs = readRelative('AI/components/analytics/prompt-runs/prompt-run-analysis.component.ts');
        expect(promptRunsTs).toContain('<mj-surface');
        expect(promptRunsTs).toContain('<mj-card');
        expect(promptRunsTs).toContain('<mj-badge');

        const costBudgetTs = readRelative('AI/components/analytics/cost-budget/cost-budget.component.ts');
        expect(costBudgetTs).toContain('<mj-surface');
        expect(costBudgetTs).toContain('<mj-card');
        expect(costBudgetTs).toContain('<mj-badge');

        const modelsHtml = readRelative('AI/components/models/model-management.component.html');
        expect(modelsHtml).toContain('<mj-card');
        expect(modelsHtml).toContain('<mj-badge');

        const promptsHtml = readRelative('AI/components/prompts/prompt-management.component.html');
        expect(promptsHtml).toContain('<mj-card');
        expect(promptsHtml).toContain('<mj-badge');

        const agentsHtml = readRelative('AI/components/agents/agent-configuration.component.html');
        expect(agentsHtml).toContain('<mj-card');
        expect(agentsHtml).toContain('<mj-badge');
    });

    it('enforces strict typing, zero localStorage, and semantic --mj-* tokens in new AI widget files', () => {
        const widgetTs = readRelative('AI/components/widgets/ai-agent-activity-widget.component.ts');
        expect(widgetTs).not.toMatch(/:\s*any\b|\bas\s+any\b/);
        expect(widgetTs).not.toMatch(/\.Get\s*\(|\.Set\s*\(/);
        expect(widgetTs).not.toMatch(/\blocalStorage\b|\bsessionStorage\b/);

        const widgetCss = readRelative('AI/components/widgets/ai-agent-activity-widget.component.css');
        expect(widgetCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
        expect(widgetCss).not.toMatch(/\brgba?\s*\(|\bhsla?\s*\(/);
        expect(widgetCss).toContain('--mj-');
    });
});
