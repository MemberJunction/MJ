import { Component, ChangeDetectionStrategy } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { RegisterClass } from '@memberjunction/global';
import { AIWorkspaceSection, BaseAIWorkspaceContainerComponent } from './base-ai-workspace-container.component';

/**
 * AI App — Group 5: Observe.
 * Unified single-rail Observability workspace combining all `AIAnalyticsResource` views
 * (Executive Summary, Prompt Runs, Agent Runs, Model Performance, Cost & Budget,
 * Error Analysis, Usage Patterns, Usage Explorer, Realtime Overview/Sessions/Transcripts)
 * and `ConversationFeedbackResource` (Testing & Feedback).
 *
 * Uses `SharedCacheKey: 'ai-analytics'` on every analytics rail item so one single
 * `AIAnalyticsResource` instance stays mounted with `embeddedInObserve: true` — zero
 * double left-rails and zero lost state across section switches!
 */
@RegisterClass(BaseResourceComponent, 'AIObserveResource')
@Component({
    standalone: false,
    selector: 'mj-ai-observe-container',
    templateUrl: './ai-workspace-container.component.html',
    styleUrls: ['./ai-workspace-container.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AIObserveContainerComponent extends BaseAIWorkspaceContainerComponent {
    public readonly GroupKey = 'observe';
    public readonly GroupTitle = 'Observe';
    public readonly GroupIcon = 'fa-solid fa-chart-line';

    public readonly Sections: ReadonlyArray<AIWorkspaceSection> = [
        {
            Id: 'executive-summary',
            Aliases: ['executive', 'analytics', 'summary', 'overview'],
            Group: 'Analytics',
            Label: 'Executive Summary',
            Icon: 'fa-solid fa-gauge-high',
            Description: 'Executive KPIs, spend pacing, throughput, and reliability summary',
            DriverClass: 'AIAnalyticsResource',
            SharedCacheKey: 'ai-analytics',
            Config: { embeddedInObserve: true, initialSection: 'executive-summary' },
        },
        {
            Id: 'prompt-runs',
            Group: 'Analytics',
            Label: 'Prompt Runs',
            Icon: 'fa-solid fa-comment-dots',
            Description: 'Prompt execution history, latency, token breakdown, and CSV export',
            DriverClass: 'AIAnalyticsResource',
            SharedCacheKey: 'ai-analytics',
            Config: { embeddedInObserve: true, initialSection: 'prompt-runs' },
        },
        {
            Id: 'agent-runs',
            Group: 'Analytics',
            Label: 'Agent Runs',
            Icon: 'fa-solid fa-robot',
            Description: 'Agent execution trajectories, step telemetry, and completion rates',
            DriverClass: 'AIAnalyticsResource',
            SharedCacheKey: 'ai-analytics',
            Config: { embeddedInObserve: true, initialSection: 'agent-runs' },
        },
        {
            Id: 'model-performance',
            Group: 'Analytics',
            Label: 'Model Performance',
            Icon: 'fa-solid fa-microchip',
            Description: 'Model leaderboard sortable by cost, speed, reliability, and usage',
            DriverClass: 'AIAnalyticsResource',
            SharedCacheKey: 'ai-analytics',
            Config: { embeddedInObserve: true, initialSection: 'model-performance' },
        },
        {
            Id: 'cost-budget',
            Aliases: ['cost', 'tokens'],
            Group: 'Analytics',
            Label: 'Cost & Token Usage',
            Icon: 'fa-solid fa-coins',
            Description: 'Spend analysis, MTD/YTD budgets, and token efficiency trends',
            DriverClass: 'AIAnalyticsResource',
            SharedCacheKey: 'ai-analytics',
            Config: { embeddedInObserve: true, initialSection: 'cost-budget' },
        },
        {
            Id: 'error-analysis',
            Aliases: ['errors'],
            Group: 'Analytics',
            Label: 'Error Analysis',
            Icon: 'fa-solid fa-triangle-exclamation',
            Description: 'Execution errors, rate limits, and privacy refusal trends',
            DriverClass: 'AIAnalyticsResource',
            SharedCacheKey: 'ai-analytics',
            Config: { embeddedInObserve: true, initialSection: 'error-analysis' },
        },
        {
            Id: 'usage-patterns',
            Group: 'Analytics',
            Label: 'Usage Patterns',
            Icon: 'fa-solid fa-calendar-days',
            Description: 'Hourly and daily workload distribution heatmaps',
            DriverClass: 'AIAnalyticsResource',
            SharedCacheKey: 'ai-analytics',
            Config: { embeddedInObserve: true, initialSection: 'usage-patterns' },
        },
        {
            Id: 'usage-explorer',
            Group: 'Analytics',
            Label: 'Usage Explorer',
            Icon: 'fa-solid fa-magnifying-glass-chart',
            Description: 'Ad-hoc slice-and-dice usage exploration across agents, models, and users',
            DriverClass: 'AIAnalyticsResource',
            SharedCacheKey: 'ai-analytics',
            Config: { embeddedInObserve: true, initialSection: 'usage-explorer' },
        },
        {
            Id: 'realtime-overview',
            Group: 'Realtime Voice',
            Label: 'Realtime Overview',
            Icon: 'fa-solid fa-microphone-lines',
            Description: 'Voice session volume, latency, and media health summary',
            DriverClass: 'AIAnalyticsResource',
            SharedCacheKey: 'ai-analytics',
            Config: { embeddedInObserve: true, initialSection: 'realtime-overview' },
        },
        {
            Id: 'realtime-sessions',
            Group: 'Realtime Voice',
            Label: 'Realtime Sessions',
            Icon: 'fa-solid fa-phone-volume',
            Description: 'Individual realtime voice sessions and participant logs',
            DriverClass: 'AIAnalyticsResource',
            SharedCacheKey: 'ai-analytics',
            Config: { embeddedInObserve: true, initialSection: 'realtime-sessions' },
        },
        {
            Id: 'realtime-transcripts',
            Group: 'Realtime Voice',
            Label: 'Realtime Transcripts',
            Icon: 'fa-solid fa-closed-captioning',
            Description: 'Diarized per-room meeting and voice session transcript browser',
            DriverClass: 'AIAnalyticsResource',
            SharedCacheKey: 'ai-analytics',
            Config: { embeddedInObserve: true, initialSection: 'realtime-transcripts' },
        },
        {
            Id: 'feedback',
            Aliases: ['testing', 'testing-feedback', 'user-feedback'],
            Group: 'Quality & Feedback',
            Label: 'Testing & Feedback',
            Icon: 'fa-solid fa-star-half-stroke',
            Description: 'User conversation ratings, sentiment analysis, comments, and evaluation links',
            DriverClass: 'ConversationFeedbackResource',
        },
    ];
}

export function LoadAIObserveContainer(): void {
    // Tree-shaking prevention
}
