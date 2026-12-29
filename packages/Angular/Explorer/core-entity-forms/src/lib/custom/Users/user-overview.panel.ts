import { Component, ChangeDetectionStrategy, OnInit, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RunView } from '@memberjunction/core';
import { EscapeSQLString, RegisterClassEx } from '@memberjunction/global';
import { BaseFormPanel, BaseFormsModule } from '@memberjunction/ng-base-forms';
import { MJUserEntity } from '@memberjunction/core-entities';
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

interface UserRoleRow {
    ID: string;
    Role: string;
}

@RegisterClassEx(BaseFormPanel, {
    key: 'form-panel:MJ: Users:overview',
    skipNullKeyWarning: true,
    metadata: {
        entity: 'MJ: Users',
        slot: 'before-fields',
        sortKey: 250,
        contributionKey: 'overview',
        sectionKey: 'overview',
        inclusion: 'Primary',
        count: false,
    },
})
@Component({
    selector: 'mj-user-overview-panel',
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
                <div class="mj-user-overview-stats">
                    <mj-stat-tile
                        Label="Assigned Roles"
                        [Value]="LoadError ? '—' : Roles.length"
                        IconName="user"
                        IconTone="info"
                        Size="sm"
                        Level="elevated"
                        Elevation="sm" />
                    <mj-stat-tile
                        Label="Account Status"
                        [Value]="User?.IsActive ? 'Active' : 'Disabled'"
                        [Tone]="User?.IsActive ? 'success' : 'error'"
                        IconName="check"
                        [IconTone]="User?.IsActive ? 'success' : 'error'"
                        Size="sm"
                        Level="elevated"
                        Elevation="sm" />
                </div>

                <div class="mj-user-overview-grid">
                    <!-- Card 1: Assigned Roles -->
                    <mj-card Level="elevated" Elevation="sm" Padding="none" Gap="none">
                        <div mjCardHeader class="mj-card-header">
                            <div class="mj-card-title">
                                <i class="fa-solid fa-shield-halved mj-title-icon--brand" aria-hidden="true"></i>
                                <span>Assigned Security Roles</span>
                            </div>
                            @if (!LoadError) {
                                <span class="mj-card-badge">
                                    <mj-badge Tone="neutral" Variant="subtle" Size="xs" Pill>{{ Roles.length }} Roles</mj-badge>
                                </span>
                            }
                        </div>
                        <div mjCardBody class="mj-card-body">
                            @if (LoadError) {
                                <span class="mj-load-error">{{ LoadError }}</span>
                            } @else if (Roles.length === 0) {
                                <span class="mj-empty-note">No explicit roles assigned. Default permissions apply.</span>
                            } @else {
                                @for (role of Roles; track role.ID) {
                                    <mj-row Density="sm" class="mj-metric-row">
                                        <span mjRowContent class="mj-metric-label">{{ role.Role }}</span>
                                        <span mjRowTrailing>
                                            <mj-badge Tone="info" Variant="subtle" Size="xs" Pill>Granted</mj-badge>
                                        </span>
                                    </mj-row>
                                }
                            }
                        </div>
                    </mj-card>

                    <!-- Card 2: Account Health & Status -->
                    <mj-card Level="elevated" Elevation="sm" Padding="none" Gap="none">
                        <div mjCardHeader class="mj-card-header">
                            <div class="mj-card-title">
                                <i class="fa-solid fa-user-check mj-title-icon--success" aria-hidden="true"></i>
                                <span>Account Health</span>
                            </div>
                            <span class="mj-card-badge">
                                <mj-badge Tone="neutral" Variant="outline" Size="xs" Pill>Security</mj-badge>
                            </span>
                        </div>
                        <div mjCardBody class="mj-card-body">
                            <mj-row Density="sm" class="mj-metric-row">
                                <span mjRowContent class="mj-metric-label">Account Active</span>
                                <span mjRowTrailing>
                                    <mj-badge [Tone]="User?.IsActive ? 'success' : 'error'" Variant="subtle" Size="xs" Pill>
                                        {{ User?.IsActive ? 'Active' : 'Disabled' }}
                                    </mj-badge>
                                </span>
                            </mj-row>
                            <mj-row Density="sm" class="mj-metric-row">
                                <span mjRowContent class="mj-metric-label">User Type</span>
                                <span mjRowTrailing class="mj-metric-val">{{ User?.Type || 'Standard User' }}</span>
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
        .mj-user-overview-stats {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
            gap: 12px;
            margin-bottom: 16px;
        }
        .mj-user-overview-grid {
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
        .mj-metric-val { font-weight: 600; color: var(--mj-text-primary); font-family: monospace; }
        .mj-empty-note { font-size: 12px; color: var(--mj-text-muted); }
        .mj-load-error { font-size: 12px; color: var(--mj-status-error); }
    `]
})
export class UserOverviewPanel extends BaseFormPanel<MJUserEntity> implements OnInit {
    private cdr = inject(ChangeDetectorRef);
    public Roles: UserRoleRow[] = [];
    /** Set when the query fails, so the card shows the failure instead of an empty list. */
    public LoadError: string | null = null;

    public get User(): MJUserEntity | null {
        return this.Record ?? null;
    }

    public ngOnInit(): void {
        void this.loadUserRoles();
    }

    private async loadUserRoles(): Promise<void> {
        if (!this.Record?.ID) return;
        try {
            const provider = this.FormComponent?.ProviderToUse;
            const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
            const res = await rv.RunView<UserRoleRow>({
                EntityName: 'MJ: User Roles',
                ExtraFilter: `UserID = '${EscapeSQLString(this.Record.ID)}'`,
                Fields: ['ID', 'Role'],
                MaxRows: 20,
                ResultType: 'simple'
            });
            if (res.Success) {
                this.Roles = res.Results ?? [];
            } else {
                this.showLoadError(res.ErrorMessage);
            }
        } catch (e) {
            console.error('Failed to load user roles:', e);
            this.showLoadError(e instanceof Error ? e.message : undefined);
        }
        this.cdr.markForCheck();
    }

    /** Shows a short "could not load" line, with the underlying message when there is one. */
    private showLoadError(detail: string | undefined): void {
        this.LoadError = detail ? `Could not load roles: ${detail}` : 'Could not load roles.';
    }
}
