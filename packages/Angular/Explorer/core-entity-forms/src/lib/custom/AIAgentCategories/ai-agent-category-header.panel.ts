import { Component, ChangeDetectionStrategy, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RegisterClassEx } from '@memberjunction/global';
import { BaseFormPanel } from '@memberjunction/ng-base-forms';
import { MJAIAgentCategoryEntity, UserInfoEngine } from '@memberjunction/core-entities';

const SETTING_KEY = 'mj.form.aiAgentCategories.headerCollapsed';

@RegisterClassEx(BaseFormPanel, {
    key: 'form-panel:MJ: AI Agent Categories:header',
    metadata: {
        entity: 'MJ: AI Agent Categories',
        // A hero is a bare strip in before-fields. Its sortKey is above the overview's
        // (higher draws first), so it draws above the overview cards.
        slot: 'before-fields',
        presentation: 'bare',
        contributionKey: 'ai-agent-categories:header',
        sortKey: 300,
    },
})
@Component({
    selector: 'mj-ai-agent-category-header-panel',
    standalone: true,
    imports: [CommonModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        @if (Category) {
            <div class="mj-entity-hero-header">
                <div class="mj-hero-top">
                    <div class="mj-hero-identity">
                        <div class="mj-hero-avatar" style="background: linear-gradient(135deg, #8b5cf6, #6366f1);">
                            <i class="fa-solid fa-layer-group"></i>
                        </div>
                        <div>
                            <h1 class="mj-hero-title">{{ Category.Name || 'AI Agent Category' }}</h1>
                            <div class="mj-hero-subline">
                                <span>{{ Category.Description || 'Operational Agent Cluster' }}</span>
                            </div>
                        </div>
                    </div>
                    <div class="mj-hero-actions">
                        <button type="button" class="mj-hero-toggle-btn" (click)="ToggleCollapsed()" [title]="IsCollapsed ? 'Expand Header' : 'Collapse Header'">
                            <i class="fa-solid" [class.fa-chevron-up]="!IsCollapsed" [class.fa-chevron-down]="IsCollapsed"></i>
                        </button>
                    </div>
                </div>

                @if (!IsCollapsed) {
                    <div class="mj-hero-metrics-row">
                        <div class="mj-hero-metric">
                            <span class="mj-hero-metric-label">Status</span>
                            <span class="mj-hero-metric-val" style="color: #10b981;">Active Cluster</span>
                        </div>
                        <div class="mj-hero-metric">
                            <span class="mj-hero-metric-label">Category Code</span>
                            <span class="mj-hero-metric-val">{{ Category.ID?.substring(0, 8) }}</span>
                        </div>
                    </div>
                }
            </div>
        }
    `,
    styles: [`
        :host { display: block; width: 100%; }
        .mj-entity-hero-header {
            background: linear-gradient(180deg, var(--mj-bg-surface, #111a2e) 0%, var(--mj-bg-surface-card, #141f36) 100%);
            border-bottom: 1px solid var(--mj-border-default, #223254);
            padding: 16px 24px;
        }
        .mj-hero-top { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
        .mj-hero-identity { display: flex; align-items: center; gap: 14px; }
        /* Let the identity column shrink so a long title (an email, say) wraps instead of pushing
           the toggle past the edge and making the panel column scroll sideways on a phone. */
        .mj-hero-top, .mj-hero-identity, .mj-hero-identity > div { min-width: 0; }
        .mj-hero-identity { flex: 1 1 auto; }
        .mj-hero-title { overflow-wrap: anywhere; }
        .mj-hero-subline, .mj-hero-metrics-row { flex-wrap: wrap; }
        .mj-hero-avatar {
            width: 44px; height: 44px; border-radius: 10px;
            display: flex; align-items: center; justify-content: center;
            font-size: 18px; color: #fff; flex-shrink: 0;
        }
        .mj-hero-title { font-size: 18px; font-weight: 800; color: var(--mj-text-primary, #f8fafc); }
        .mj-hero-subline { font-size: 12.5px; color: var(--mj-text-secondary, #94a3b8); margin-top: 2px; }
        .mj-hero-toggle-btn {
            background: none; border: 1px solid var(--mj-border-default, #223254);
            color: var(--mj-text-muted, #64748b); border-radius: 6px;
            padding: 6px 10px; cursor: pointer;
        }
        .mj-hero-metrics-row {
            display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
            gap: 12px; margin-top: 14px; padding-top: 12px;
            border-top: 1px solid rgba(255, 255, 255, 0.05);
        }
        .mj-hero-metric { display: flex; flex-direction: column; gap: 2px; }
        .mj-hero-metric-label { font-size: 10.5px; font-weight: 700; color: var(--mj-text-muted, #64748b); text-transform: uppercase; }
        .mj-hero-metric-val { font-size: 14px; font-weight: 700; color: var(--mj-text-primary, #f8fafc); font-family: monospace; }
    `]
})
export class AIAgentCategoryHeaderPanel extends BaseFormPanel<MJAIAgentCategoryEntity> {
    public IsCollapsed = false;

    public ngOnInit(): void {
        const raw = UserInfoEngine.Instance.GetSetting(SETTING_KEY);
        if (raw) this.IsCollapsed = raw === 'true';
    }

    public get Category(): MJAIAgentCategoryEntity | null {
        return this.Record;
    }

    public ToggleCollapsed(): void {
        this.IsCollapsed = !this.IsCollapsed;
        UserInfoEngine.Instance.SetSettingDebounced(SETTING_KEY, String(this.IsCollapsed));
    }
}
