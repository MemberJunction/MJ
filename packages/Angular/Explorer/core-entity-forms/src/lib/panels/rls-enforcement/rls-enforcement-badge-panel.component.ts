import { Component } from '@angular/core';
import { RegisterClassEx } from '@memberjunction/global';
import { BaseFormPanel } from '@memberjunction/ng-base-forms';
import { MJRowLevelSecurityFilterEntity } from '@memberjunction/core-entities';

/** Derived directly from the CodeGen-generated entity union (never hand-copied). */
export type RLSEnforcementLayerValue = MJRowLevelSecurityFilterEntity['EnforcementLayer'];

interface ParsedPlatformSummary {
    readonly PlatformLabel: string;
    readonly Layer: RLSEnforcementLayerValue;
    readonly Reasons: readonly string[];
    readonly Tooltip: string;
    readonly CssClass: string;
}

interface ParsedEnforcementAnalysisJSON {
    readonly ClassifierVersion?: string;
    readonly AnalyzedAt?: string;
    readonly Platforms?: {
        readonly sqlserver?: { readonly Layer?: RLSEnforcementLayerValue; readonly Reasons?: readonly string[] };
        readonly postgresql?: { readonly Layer?: RLSEnforcementLayerValue; readonly Reasons?: readonly string[] };
    };
}

/**
 * Displays the deterministic Row-Level Security enforcement layer badge (`Native`, `View`, or
 * `Application` warning) with hover reasons and cross-platform breakdown in the `before-fields`
 * slot of the `MJ: Row Level Security Filters` form.
 */
@RegisterClassEx(BaseFormPanel, {
    key: 'rls-filter:enforcement-badge',
    skipNullKeyWarning: true,
    metadata: { entity: 'MJ: Row Level Security Filters', slot: 'before-fields', sortKey: 10 },
})
@Component({
    standalone: false,
    selector: 'mj-rls-enforcement-badge-panel',
    templateUrl: './rls-enforcement-badge-panel.component.html',
    styleUrls: ['./rls-enforcement-badge-panel.component.css'],
})
export class RLSEnforcementBadgePanel extends BaseFormPanel<MJRowLevelSecurityFilterEntity> {
    public get ActiveLayer(): RLSEnforcementLayerValue {
        return this.Record?.EnforcementLayer ?? null;
    }

    public get IsApplicationWarning(): boolean {
        return this.ActiveLayer === 'Application';
    }

    public get IsViewLayer(): boolean {
        return this.ActiveLayer === 'View';
    }

    public get BadgeLabel(): string {
        switch (this.ActiveLayer) {
            case 'Native':
                return 'Native DB RLS';
            case 'View':
                return 'Filtered View Wrapper';
            case 'Application':
                return 'Application-Only (Warning)';
            default:
                return 'Not Yet Analyzed';
        }
    }

    public get BadgeIconClass(): string {
        switch (this.ActiveLayer) {
            case 'Native':
                return 'fa-solid fa-shield-halved';
            case 'View':
                return 'fa-solid fa-layer-group';
            case 'Application':
                return 'fa-solid fa-triangle-exclamation';
            default:
                return 'fa-regular fa-circle-question';
        }
    }

    public get BadgeCssClass(): string {
        switch (this.ActiveLayer) {
            case 'Native':
                return 'rls-badge rls-badge--native';
            case 'View':
                return 'rls-badge rls-badge--view';
            case 'Application':
                return 'rls-badge rls-badge--application';
            default:
                return 'rls-badge rls-badge--unknown';
        }
    }

    public get PlatformSummaries(): readonly ParsedPlatformSummary[] {
        const parsed = this.parseAnalysis();
        if (!parsed?.Platforms) {
            return [];
        }
        const entries: ParsedPlatformSummary[] = [];
        const addPlatform = (label: string, entry?: { readonly Layer?: RLSEnforcementLayerValue; readonly Reasons?: readonly string[] }): void => {
            if (!entry?.Layer) {
                return;
            }
            const reasons = Array.isArray(entry.Reasons) ? entry.Reasons : [];
            const tooltip = reasons.length > 0
                ? `${label} (${entry.Layer}): ${reasons.join(' | ')}`
                : `${label}: ${entry.Layer} enforcement`;
            entries.push({
                PlatformLabel: label,
                Layer: entry.Layer,
                Reasons: reasons,
                Tooltip: tooltip,
                CssClass: this.layerChipClass(entry.Layer),
            });
        };
        addPlatform('SQL Server', parsed.Platforms.sqlserver);
        addPlatform('PostgreSQL', parsed.Platforms.postgresql);
        return entries;
    }

    public get HoverTooltip(): string {
        const summaries = this.PlatformSummaries;
        if (summaries.length === 0) {
            return this.ActiveLayer
                ? `Enforcement Layer: ${this.ActiveLayer}`
                : 'Save this filter or run CodeGen to compute deterministic RLS enforcement classification.';
        }
        return summaries.map(s => s.Tooltip).join('\n');
    }

    private parseAnalysis(): ParsedEnforcementAnalysisJSON | null {
        const raw = this.Record?.EnforcementAnalysis;
        if (!raw || raw.trim().length === 0) {
            return null;
        }
        try {
            return JSON.parse(raw) as ParsedEnforcementAnalysisJSON;
        } catch {
            return null;
        }
    }

    private layerChipClass(layer: RLSEnforcementLayerValue): string {
        switch (layer) {
            case 'Native':
                return 'rls-platform-chip rls-badge--native';
            case 'View':
                return 'rls-platform-chip rls-badge--view';
            case 'Application':
                return 'rls-platform-chip rls-badge--application';
            default:
                return 'rls-platform-chip rls-badge--unknown';
        }
    }
}

/** Tree-shaking anchor so @RegisterClassEx(BaseFormPanel, ...) runs at module load. */
export function LoadRLSEnforcementBadgePanel(): void {
    // intentionally empty
}
