import { ChangeDetectionStrategy, Component } from '@angular/core';
import { CompositeKey, RunView } from '@memberjunction/core';
import { MJAISkillEntity } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MjRecordPreviewPopoverComponent, type RecordPreviewSummary } from '@memberjunction/ng-base-forms';
import {
    BuildSkillPreviewSummaryFields,
    DefaultSkillIcon,
    type SkillPreviewSnapshot,
} from './ai-skill-form-helpers';

interface SkillSimpleRow {
    ID: string;
    Name: string;
    Description: string | null;
    Status: MJAISkillEntity['Status'] | null;
    Category: string | null;
    ActivationMode: MJAISkillEntity['ActivationMode'] | null;
    ActivationScope: MJAISkillEntity['ActivationScope'] | null;
    SearchScopeAccess: MJAISkillEntity['SearchScopeAccess'] | null;
    IconClass: string | null;
    IsCanonical: boolean | null;
}

/**
 * Rich hovercard preview popover registered for `'MJ: AI Skills'`.
 *
 * Extends {@link MjRecordPreviewPopoverComponent} so it reuses the full `@memberjunction/record-preview-core`
 * hover-intent state machine, viewport positioning, semantic light/dark design tokens, and per-provider
 * 60-second `MJLruCache` — while enriching the card with Activation Mode badge, Category/Status,
 * crisp Description snippet, Linked Actions & Bound Agents counts, and a primary leftmost
 * `"Open Skill →"` footer button.
 */
@RegisterClass(MjRecordPreviewPopoverComponent, 'MJ: AI Skills')
@Component({
    standalone: false,
    selector: 'mj-ai-skill-record-preview-popover',
    template: '<div #l1Host class="mj-record-preview-host"></div>',
    host: { 'data-mj-ui-layer': 'L4A', 'data-mj-ui-name': 'mj-ai-skill-record-preview-popover' },
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AISkillRecordPreviewPopoverComponent extends MjRecordPreviewPopoverComponent {
    constructor() {
        super();
        this.AllowQuickEdit = false;
    }

    protected override GetPrimaryActionFirst(): boolean {
        return true;
    }

    protected override GetFooterActions() {
        if (!this.Summary || this.IsLoading) {
            return undefined;
        }
        return [
            {
                ID: 'open-skill',
                Label: 'Open Skill →',
                Icon: 'fa-solid fa-arrow-up-right-from-square',
                Variant: 'primary' as const,
                TestId: 'skill-hovercard-open',
                Title: `Open ${this.Summary.Title}`,
                OnClick: (event: MouseEvent) => this.OnOpenRecord(false, event),
            },
        ];
    }

    protected override async loadSummary(forceRefresh = false): Promise<void> {
        const seq = ++this._loadSeq;
        const entityName = 'MJ: AI Skills';
        const entityInfo = this.ProviderToUse?.EntityByName(entityName);
        const pk = this.resolveCompositeKey(entityInfo);
        if (!pk) {
            this.Summary = null;
            this.IsLoading = false;
            this.RefreshPopover();
            return;
        }

        const skillId = this._recordID?.trim() || pk.Values();
        const cacheKey = this.buildSummaryCacheKey(entityName, skillId);
        if (!forceRefresh) {
            const cached = MjRecordPreviewPopoverComponent.summaryCache.Get(cacheKey);
            if (cached && Date.now() - cached.LoadedAt < MjRecordPreviewPopoverComponent.CACHE_TTL_MS) {
                this.Summary = cached.Summary;
                this.IsLoading = false;
                this.RefreshPopover();
                return;
            }
        }

        const engineSnapshot = this.tryBuildSnapshotFromEngine(skillId);
        if (engineSnapshot) {
            const summary = this.buildSkillSummary(pk, engineSnapshot);
            MjRecordPreviewPopoverComponent.summaryCache.Set(cacheKey, { LoadedAt: Date.now(), Summary: summary });
            this.Summary = summary;
            this.IsLoading = false;
            this.RefreshPopover();
            return;
        }

        this.IsLoading = true;
        this.Summary = this.buildFallbackSummary(pk, skillId);
        this.RefreshPopover();

        try {
            const snapshot = await this.fetchSkillSnapshot(skillId, pk);
            if (this._destroyed || seq !== this._loadSeq) return;
            if (snapshot) {
                const summary = this.buildSkillSummary(pk, snapshot);
                MjRecordPreviewPopoverComponent.summaryCache.Set(cacheKey, { LoadedAt: Date.now(), Summary: summary });
                this.Summary = summary;
            }
        } catch {
            // Keep fallback summary on network/query error
        } finally {
            if (!this._destroyed && seq === this._loadSeq) {
                this.IsLoading = false;
                this.RefreshPopover();
            }
        }
    }

    private tryBuildSnapshotFromEngine(skillId: string): SkillPreviewSnapshot | null {
        const provider = this.ProviderToUse;
        const engine = provider
            ? (AIEngineBase.GetProviderInstance<AIEngineBase>(provider, AIEngineBase) as AIEngineBase)
            : AIEngineBase.Instance;
        if (!engine?.Loaded) {
            return null;
        }
        const skill = engine.Skills?.find((s) => UUIDsEqual(s.ID, skillId));
        if (!skill) {
            return null;
        }
        const linkedActionCount = (engine.SkillActions ?? []).filter((a) => UUIDsEqual(a.SkillID, skillId)).length;
        const boundAgentCount = (engine.AgentSkills ?? []).filter((a) => UUIDsEqual(a.SkillID, skillId)).length;
        const subAgentCount = (engine.SkillSubAgents ?? []).filter((a) => UUIDsEqual(a.SkillID, skillId)).length;

        return {
            ID: skill.ID,
            Name: skill.Name,
            Description: skill.Description,
            Status: skill.Status,
            Category: skill.Category,
            ActivationMode: skill.ActivationMode,
            ActivationScope: skill.ActivationScope,
            SearchScopeAccess: skill.SearchScopeAccess,
            IconClass: skill.IconClass,
            IsCanonical: Boolean(skill.IsCanonical),
            LinkedActionCount: linkedActionCount,
            BoundAgentCount: boundAgentCount,
            SubAgentCount: subAgentCount,
        };
    }

    private async fetchSkillSnapshot(skillId: string, pk: CompositeKey): Promise<SkillPreviewSnapshot | null> {
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const skillFilter = pk.ToWhereClause();
        const childFilter = `SkillID='${EscapeSQLString(skillId)}'`;
        const [skillRes, actionsRes, agentsRes, subAgentsRes] = await rv.RunViews([
            {
                EntityName: 'MJ: AI Skills',
                ExtraFilter: skillFilter,
                Fields: [
                    'ID',
                    'Name',
                    'Description',
                    'Status',
                    'Category',
                    'ActivationMode',
                    'ActivationScope',
                    'SearchScopeAccess',
                    'IconClass',
                    'IsCanonical',
                ],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            {
                EntityName: 'MJ: AI Skill Actions',
                ExtraFilter: childFilter,
                ResultType: 'count_only',
            },
            {
                EntityName: 'MJ: AI Agent Skills',
                ExtraFilter: childFilter,
                ResultType: 'count_only',
            },
            {
                EntityName: 'MJ: AI Skill Sub Agents',
                ExtraFilter: childFilter,
                ResultType: 'count_only',
            },
        ]);

        const row = skillRes?.Success && skillRes.Results?.length > 0 ? (skillRes.Results[0] as SkillSimpleRow) : null;
        if (!row) return null;

        return {
            ID: row.ID,
            Name: row.Name,
            Description: row.Description,
            Status: row.Status,
            Category: row.Category,
            ActivationMode: row.ActivationMode,
            ActivationScope: row.ActivationScope,
            SearchScopeAccess: row.SearchScopeAccess,
            IconClass: row.IconClass,
            IsCanonical: Boolean(row.IsCanonical),
            LinkedActionCount: actionsRes?.Success ? (actionsRes.TotalRowCount ?? 0) : 0,
            BoundAgentCount: agentsRes?.Success ? (agentsRes.TotalRowCount ?? 0) : 0,
            SubAgentCount: subAgentsRes?.Success ? (subAgentsRes.TotalRowCount ?? 0) : 0,
        };
    }

    private buildSkillSummary(pk: CompositeKey, snapshot: SkillPreviewSnapshot): RecordPreviewSummary {
        const isAuto = snapshot.ActivationMode === 'Auto';
        return {
            EntityName: 'MJ: AI Skills',
            EntityDisplayName: 'AI Skill',
            EntityIcon: 'fa-solid fa-wand-magic-sparkles',
            RowIconClass: DefaultSkillIcon(snapshot.IconClass),
            RecordID: snapshot.ID,
            PrimaryKey: pk,
            Title: snapshot.Name || this._displayName || 'AI Skill',
            StatusValue: snapshot.Status ? String(snapshot.Status) : null,
            BadgeLabel: isAuto ? 'Auto Skill' : 'Requested Skill',
            BadgeTone: isAuto ? 'warning' : 'entity',
            VerificationLabel: snapshot.IsCanonical ? 'Canonical' : null,
            VerificationState: snapshot.IsCanonical ? 'verified' : undefined,
            Fields: BuildSkillPreviewSummaryFields(snapshot),
            CanEditRecord: false,
        };
    }

    private buildFallbackSummary(pk: CompositeKey, skillId: string): RecordPreviewSummary {
        return {
            EntityName: 'MJ: AI Skills',
            EntityDisplayName: 'AI Skill',
            EntityIcon: 'fa-solid fa-wand-magic-sparkles',
            RowIconClass: DefaultSkillIcon(null),
            RecordID: skillId,
            PrimaryKey: pk,
            Title: this._displayName?.trim() || 'AI Skill',
            StatusValue: null,
            BadgeLabel: 'AI Skill',
            BadgeTone: 'entity',
            Fields: [],
            CanEditRecord: false,
        };
    }
}

/** Tree-shake guard — keeps the `MJ: AI Skills` hovercard registered. */
export function LoadAISkillRecordPreviewPopoverComponent(): void {
    /* no-op marker */
}
