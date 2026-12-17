import { Component, ChangeDetectionStrategy, OnInit, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { IMetadataProvider, LogError, Metadata, RunView } from '@memberjunction/core';
import { EscapeSQLString, RegisterClassEx } from '@memberjunction/global';
import { BaseFormPanel, BaseFormsModule } from '@memberjunction/ng-base-forms';
import { ConversationEngine, MJConversationDetailEntity, MJConversationEntity } from '@memberjunction/core-entities';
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

interface ConversationDetailRow {
    ID: string;
    Role: MJConversationDetailEntity['Role'];
    Message: string;
    CreatedAt: string;
}

/** Number of newest messages the Recent Turns card shows. */
const RECENT_MESSAGE_COUNT = 4;

@RegisterClassEx(BaseFormPanel, {
    key: 'form-panel:MJ: Conversations:overview',
    skipNullKeyWarning: true,
    metadata: {
        entity: 'MJ: Conversations',
        slot: 'before-fields',
        sortKey: 250,
        contributionKey: 'overview',
        sectionKey: 'overview',
        inclusion: 'Primary',
        count: false,
    },
})
@Component({
    selector: 'mj-conversation-overview-panel',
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
                <div class="mj-convo-overview-stats">
                    <mj-stat-tile
                        Label="Total Messages"
                        [Value]="LoadError ? '—' : TotalMessageCount"
                        IconName="activity"
                        IconTone="info"
                        Size="sm"
                        Level="elevated"
                        Elevation="sm" />
                    <mj-stat-tile
                        Label="User Prompts"
                        [Value]="LoadError ? '—' : UserMessageCount"
                        IconName="user"
                        IconTone="info"
                        Size="sm"
                        Level="elevated"
                        Elevation="sm" />
                    <mj-stat-tile
                        Label="Agent Responses"
                        [Value]="LoadError ? '—' : AgentMessageCount"
                        IconName="check"
                        IconTone="success"
                        Size="sm"
                        Level="elevated"
                        Elevation="sm" />
                </div>

                <div class="mj-convo-overview-grid">
                    <!-- Card 1: Message Flow Metrics -->
                    <mj-card Level="elevated" Elevation="sm" Padding="none" Gap="none">
                        <div mjCardHeader class="mj-card-header">
                            <div class="mj-card-title">
                                <i class="fa-solid fa-comments mj-title-icon--brand" aria-hidden="true"></i>
                                <span>Turn Summary</span>
                            </div>
                            @if (!LoadError) {
                                <span class="mj-card-badge">
                                    <mj-badge Tone="neutral" Variant="subtle" Size="xs" Pill>{{ TotalMessageCount }} Turns</mj-badge>
                                </span>
                            }
                        </div>
                        <div mjCardBody class="mj-card-body">
                            @if (LoadError) {
                                <span class="mj-load-error">{{ LoadError }}</span>
                            } @else {
                                <mj-row Density="sm" class="mj-metric-row">
                                    <span mjRowContent class="mj-metric-label">Total Messages</span>
                                    <span mjRowTrailing class="mj-metric-val">{{ TotalMessageCount }}</span>
                                </mj-row>
                                @if (ForkCount > 0) {
                                    <div class="mj-fork-note">plus {{ ForkCount }} {{ ForkCount === 1 ? 'fork' : 'forks' }}</div>
                                }
                                <mj-row Density="sm" class="mj-metric-row">
                                    <span mjRowContent class="mj-metric-label">User Prompts</span>
                                    <span mjRowTrailing class="mj-metric-val">{{ UserMessageCount }}</span>
                                </mj-row>
                                <mj-row Density="sm" class="mj-metric-row">
                                    <span mjRowContent class="mj-metric-label">Agent Responses</span>
                                    <span mjRowTrailing class="mj-metric-val">{{ AgentMessageCount }}</span>
                                </mj-row>
                            }
                        </div>
                    </mj-card>

                    <!-- Card 2: Recent Activity Stream -->
                    <mj-card Level="elevated" Elevation="sm" Padding="none" Gap="none">
                        <div mjCardHeader class="mj-card-header">
                            <div class="mj-card-title">
                                <i class="fa-solid fa-clock-rotate-left mj-title-icon--success" aria-hidden="true"></i>
                                <span>Recent Turns</span>
                            </div>
                            <span class="mj-card-badge">
                                <mj-badge Tone="neutral" Variant="outline" Size="xs" Pill>History</mj-badge>
                            </span>
                        </div>
                        <div mjCardBody class="mj-card-body">
                            @if (LoadError) {
                                <span class="mj-load-error">{{ LoadError }}</span>
                            } @else if (Messages.length === 0) {
                                <span class="mj-empty-note">No messages in this conversation yet.</span>
                            } @else {
                                @for (msg of RecentMessages; track msg.ID) {
                                    <mj-row Density="sm" class="mj-metric-row">
                                        <span mjRowContent class="mj-metric-label mj-msg-preview">
                                            <strong>{{ msg.Role }}:</strong> {{ msg.Message }}
                                        </span>
                                        <span mjRowTrailing>
                                            <span class="mj-pill" [class.mj-pill-blue]="IsUserTurn(msg)" [class.mj-pill-green]="IsAgentTurn(msg)">
                                                <mj-badge [Tone]="IsUserTurn(msg) ? 'info' : IsAgentTurn(msg) ? 'success' : 'error'" Variant="subtle" Size="xs" Pill>
                                                    {{ msg.Role }}
                                                </mj-badge>
                                            </span>
                                        </span>
                                    </mj-row>
                                }
                            }
                        </div>
                    </mj-card>
                </div>
            </mj-surface>
        </mj-collapsible-panel>
    `,
    styles: [`
        .mj-overview-frameless { background: transparent; border: none; box-shadow: none; padding: 0; }
        :host { display: contents; }
        .mj-convo-overview-stats {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
            gap: 12px;
            margin-bottom: 16px;
        }
        .mj-convo-overview-grid {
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
        .mj-title-icon--success { color: var(--mj-status-success); }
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
        .mj-msg-preview {
            text-overflow: ellipsis;
            overflow: hidden;
            white-space: nowrap;
            max-width: 200px;
        }
        .mj-fork-note { font-size: 11px; color: var(--mj-text-muted); padding: 0 4px; }
        .mj-metric-val { font-weight: 600; color: var(--mj-text-primary); font-family: monospace; }
        .mj-empty-note { font-size: 12px; color: var(--mj-text-muted); }
        .mj-load-error { font-size: 12px; color: var(--mj-status-error); }
        .mj-pill { display: contents; }
    `]
})
export class ConversationOverviewPanel extends BaseFormPanel<MJConversationEntity> implements OnInit {
    private cdr = inject(ChangeDetectorRef);
    /** The newest messages in Main, newest first. */
    public Messages: ConversationDetailRow[] = [];
    /** Messages in Main. */
    public TotalMessageCount = 0;
    /** User messages in Main. */
    public UserMessageCount = 0;
    /** AI messages in Main. */
    public AgentMessageCount = 0;
    /** Forks of the conversation. */
    public ForkCount = 0;
    /** Set when a read fails, so the cards show the failure instead of zero messages. */
    public LoadError: string | null = null;

    public ngOnInit(): void {
        this.loadConversationMessages();
    }

    /** A turn the user sent. `Role` is stored as 'User', 'AI' or 'Error'. */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected IsUserTurn(detail: ConversationDetailRow): boolean {
        return detail.Role === 'User';
    }

    /** A turn an agent sent. An 'Error' turn is neither a user turn nor an agent turn. */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected IsAgentTurn(detail: ConversationDetailRow): boolean {
        return detail.Role === 'AI';
    }

    public get RecentMessages(): ConversationDetailRow[] {
        return this.Messages.slice(0, RECENT_MESSAGE_COUNT);
    }

    /** The host form's provider, or the default provider when the panel has no host form. */
    private get providerToUse(): IMetadataProvider {
        return this.FormComponent?.ProviderToUse ?? Metadata.Provider; // global-provider-ok: BaseFormPanel has no Provider input; a panel without a host form uses the default provider
    }

    /**
     * Loads the counts and newest messages in Main, and the conversation's fork count, in one
     * batch. When a detail read fails, the cards show the failure.
     */
    private async loadConversationMessages(): Promise<void> {
        if (!this.Record?.ID) return;
        const provider = this.providerToUse;
        const scope = ConversationEngine.TrunkScope(this.Record.ID);
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const [total, user, agent, recent, forks] = await rv.RunViews<ConversationDetailRow>([
                {
                    EntityName: 'MJ: Conversation Details',
                    ExtraFilter: ConversationEngine.ScopeFilter(scope),
                    ResultType: 'count_only',
                },
                {
                    EntityName: 'MJ: Conversation Details',
                    ExtraFilter: `${ConversationEngine.ScopeFilter(scope)} AND [Role]='User'`,
                    ResultType: 'count_only',
                },
                {
                    EntityName: 'MJ: Conversation Details',
                    ExtraFilter: `${ConversationEngine.ScopeFilter(scope)} AND [Role]='AI'`,
                    ResultType: 'count_only',
                },
                {
                    EntityName: 'MJ: Conversation Details',
                    ExtraFilter: ConversationEngine.ScopeFilter(scope),
                    Fields: ['ID', 'Role', 'Message', '__mj_CreatedAt'],
                    OrderBy: 'Sequence DESC',
                    MaxRows: RECENT_MESSAGE_COUNT,
                    ResultType: 'simple',
                },
                {
                    EntityName: 'MJ: Conversation Branches',
                    ExtraFilter: `ConversationID='${EscapeSQLString(this.Record.ID)}'`,
                    ResultType: 'count_only',
                },
            ], provider.CurrentUser);
            const detailReads = [total, user, agent, recent];
            const failed = detailReads.findIndex(r => !r?.Success);
            if (failed >= 0) {
                this.showLoadError(detailReads[failed]?.ErrorMessage);
            } else {
                this.TotalMessageCount = total?.TotalRowCount ?? 0;
                this.UserMessageCount = user?.TotalRowCount ?? 0;
                this.AgentMessageCount = agent?.TotalRowCount ?? 0;
                this.Messages = recent?.Results ?? [];
            }
            this.ForkCount = forks?.Success ? forks.TotalRowCount ?? 0 : 0;
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            LogError(`Conversation overview: could not load the details of conversation ${this.Record.ID}: ${message}`);
            this.showLoadError(message);
        }
        this.cdr.markForCheck();
    }

    /** Shows a short "could not load" line, with the underlying message when there is one. */
    private showLoadError(detail: string | undefined): void {
        this.LoadError = detail ? `Could not load messages: ${detail}` : 'Could not load messages.';
    }
}
