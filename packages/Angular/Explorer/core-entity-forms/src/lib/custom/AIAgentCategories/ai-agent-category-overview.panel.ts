import { Component, ChangeDetectionStrategy, OnInit, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RunView } from '@memberjunction/core';
import { EscapeSQLString, RegisterClassEx } from '@memberjunction/global';
import { BaseFormPanel, BaseFormsModule } from '@memberjunction/ng-base-forms';
import { MJAIAgentCategoryEntity, MJAIAgentEntity } from '@memberjunction/core-entities';
import {
    MJBadgeComponent,
    MJCardBodyDirective,
    MJCardComponent,
    MJCardHeaderDirective,
    MJRowComponent,
    MJRowContentDirective,
    MJRowTrailingDirective,
    MJStatTileComponent,
    MJSurfaceComponent,
} from '@memberjunction/ui-primitives-core/angular';

interface AgentRow {
    ID: string;
    Name: string;
    Status: MJAIAgentEntity['Status'];
}

@RegisterClassEx(BaseFormPanel, {
    key: 'form-panel:MJ: AI Agent Categories:overview',
    skipNullKeyWarning: true,
    metadata: {
        entity: 'MJ: AI Agent Categories',
        slot: 'before-fields',
        sortKey: 250,
        contributionKey: 'overview',
        sectionKey: 'overview',
        inclusion: 'Primary',
        count: false,
    },
})
@Component({
    selector: 'mj-ai-agent-category-overview-panel',
    standalone: true,
    imports: [
        CommonModule,
        BaseFormsModule,
        MJSurfaceComponent,
        MJCardComponent,
        MJCardHeaderDirective,
        MJCardBodyDirective,
        MJStatTileComponent,
        MJBadgeComponent,
        MJRowComponent,
        MJRowContentDirective,
        MJRowTrailingDirective,
    ],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <mj-collapsible-panel
            SectionKey="overview"
            SectionName="Overview"
            Icon="fa-solid fa-gauge-high"
            [Order]="DisplayOrder"
            [Form]="FormComponent"
            [FormContext]="FormContext"
            [DefaultExpanded]="true">
            <mj-surface class="mj-overview-frameless" Level="base" Padding="none" Radius="none">
                <div class="mj-category-overview-stats">
                    <mj-stat-tile
                        Label="Registered Agents"
                        [Value]="LoadError ? '—' : Agents.length"
                        IconName="activity"
                        IconTone="info"
                        Size="sm"
                        Level="elevated"
                        Elevation="sm" />
                    <mj-stat-tile
                        Label="Category Status"
                        [Value]="Category?.Status || 'Active'"
                        [Tone]="Category?.Status === 'Disabled' ? 'error' : Category?.Status === 'Pending' ? 'warning' : 'success'"
                        IconName="check"
                        [IconTone]="Category?.Status === 'Disabled' ? 'error' : Category?.Status === 'Pending' ? 'warning' : 'success'"
                        Size="sm"
                        Level="elevated"
                        Elevation="sm" />
                </div>

                <div class="mj-category-overview-grid">
                    <!-- Card 1: Active Category Agents -->
                    <mj-card Level="elevated" Elevation="sm" Padding="none" Gap="none">
                        <div mjCardHeader class="mj-card-header">
                            <div class="mj-card-title">
                                <i class="fa-solid fa-robot mj-title-icon--brand" aria-hidden="true"></i>
                                <span>Active Agents in Category</span>
                            </div>
                            @if (!LoadError) {
                                <span class="mj-card-badge">
                                    <mj-badge Tone="neutral" Variant="subtle" Size="xs" Pill>{{ Agents.length }} Registered</mj-badge>
                                </span>
                            }
                        </div>
                        <div mjCardBody class="mj-card-body">
                            @if (LoadError) {
                                <span class="mj-load-error">{{ LoadError }}</span>
                            } @else if (Agents.length === 0) {
                                <span class="mj-empty-note">No agents assigned to this category yet.</span>
                            } @else {
                                @for (agent of Agents; track agent.ID) {
                                    <mj-row Density="sm" class="mj-metric-row">
                                        <span mjRowContent class="mj-metric-label">{{ agent.Name }}</span>
                                        <span mjRowTrailing>
                                            <mj-badge [Tone]="agent.Status === 'Disabled' ? 'error' : agent.Status === 'Pending' ? 'warning' : 'success'" Variant="subtle" Size="xs" Pill>
                                                {{ agent.Status || 'Active' }}
                                            </mj-badge>
                                        </span>
                                    </mj-row>
                                }
                            }
                        </div>
                    </mj-card>

                    <!-- Card 2: Hierarchy & Governance -->
                    <mj-card Level="elevated" Elevation="sm" Padding="none" Gap="none">
                        <div mjCardHeader class="mj-card-header">
                            <div class="mj-card-title">
                                <i class="fa-solid fa-microchip mj-title-icon--accent" aria-hidden="true"></i>
                                <span>Category Governance</span>
                            </div>
                            <span class="mj-card-badge">
                                <mj-badge Tone="neutral" Variant="outline" Size="xs" Pill>Governance</mj-badge>
                            </span>
                        </div>
                        <div mjCardBody class="mj-card-body">
                            <mj-row Density="sm" class="mj-metric-row">
                                <span mjRowContent class="mj-metric-label">Parent Category</span>
                                <span mjRowTrailing class="mj-metric-val">{{ Category?.Parent || 'Root Category' }}</span>
                            </mj-row>
                            <mj-row Density="sm" class="mj-metric-row">
                                <span mjRowContent class="mj-metric-label">Default Configuration</span>
                                <span mjRowTrailing class="mj-metric-val">{{ Category?.DefaultConfiguration ? 'Explicit Defaults' : 'Inherited' }}</span>
                            </mj-row>
                            <mj-row Density="sm" class="mj-metric-row">
                                <span mjRowContent class="mj-metric-label">Assignment Strategy</span>
                                <span mjRowTrailing class="mj-metric-val">{{ Category?.AssignmentStrategy ? 'Configured' : 'Inherited' }}</span>
                            </mj-row>
                        </div>
                    </mj-card>
                </div>
            </mj-surface>
        </mj-collapsible-panel>
    `,
    styles: [`
        .mj-overview-frameless { background: transparent; border: none; box-shadow: none; padding: 0; }
        :host { display: contents; }
        .mj-category-overview-stats {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
            gap: 12px;
            margin-bottom: 16px;
        }
        .mj-category-overview-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
            gap: 16px;
        }
        .mj-card-header {
            padding: 10px 14px;
            background: var(--mj-bg-surface);
            border-bottom: 1px solid var(--mj-border-default);
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
        }
        .mj-card-title {
            font-size: 12.5px;
            font-weight: 700;
            color: var(--mj-text-primary);
            display: flex;
            align-items: center;
            gap: 8px;
        }
        .mj-title-icon--brand { color: var(--mj-brand-primary); }
        .mj-title-icon--accent { color: var(--mj-text-violet); }
        .mj-card-badge { display: contents; }
        .mj-card-body {
            padding: 12px 14px;
            display: flex;
            flex-direction: column;
            gap: 6px;
        }
        .mj-metric-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            font-size: 12px;
        }
        .mj-metric-label { color: var(--mj-text-secondary); }
        .mj-metric-val { font-weight: 600; color: var(--mj-text-primary); font-family: monospace; }
        .mj-empty-note { font-size: 12px; color: var(--mj-text-muted); }
        .mj-load-error { font-size: 12px; color: var(--mj-status-error); }
    `]
})
export class AIAgentCategoryOverviewPanel extends BaseFormPanel<MJAIAgentCategoryEntity> implements OnInit {
    private cdr = inject(ChangeDetectorRef);
    public Agents: AgentRow[] = [];
    /** Set when the query fails, so the card shows the failure instead of an empty list. */
    public LoadError: string | null = null;

    public get Category(): MJAIAgentCategoryEntity | null {
        return this.Record ?? null;
    }

    public ngOnInit(): void {
        void this.loadCategoryAgents();
    }

    private async loadCategoryAgents(): Promise<void> {
        if (!this.Record?.ID) return;
        try {
            const provider = this.FormComponent?.ProviderToUse;
            const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
            const res = await rv.RunView<AgentRow>({
                EntityName: 'MJ: AI Agents',
                ExtraFilter: `CategoryID = '${EscapeSQLString(this.Record.ID)}'`,
                Fields: ['ID', 'Name', 'Status'],
                MaxRows: 20,
                ResultType: 'simple'
            });
            if (res.Success) {
                this.Agents = res.Results ?? [];
            } else {
                this.showLoadError(res.ErrorMessage);
            }
        } catch (e) {
            console.error('Failed to load category agents:', e);
            this.showLoadError(e instanceof Error ? e.message : undefined);
        }
        this.cdr.markForCheck();
    }

    /** Shows a short "could not load" line, with the underlying message when there is one. */
    private showLoadError(detail: string | undefined): void {
        this.LoadError = detail ? `Could not load agents: ${detail}` : 'Could not load agents.';
    }
}
