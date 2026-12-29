import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { CompositeKey, RunView } from '@memberjunction/core';
import {
    MJActionEntity,
    MJAIAgentEntity,
    MJAIAgentSkillEntity,
    MJAISkillActionEntity,
    MJAISkillEntity,
    MJAISkillSubAgentEntity,
} from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { ActionEngineBase } from '@memberjunction/actions-base';
import { EscapeSQLString, RegisterClassEx } from '@memberjunction/global';
import {
    BaseFormPanel,
    DETAILS_SECTION_KEY,
    FormChromeCoordinator,
    type FormNavigationEvent,
    MjRecordFormContainerComponent,
} from '@memberjunction/ng-base-forms';
import { NavigationService } from '@memberjunction/ng-shared';
import type { MJAISkillFormComponentExtended } from '../../custom/AISkills/ai-skill-form.component';
import {
    AI_SKILL_SECTION_KEYS,
    BuildSkillSnippet,
    ComputeInstructionMetrics,
    DefaultSkillIcon,
    FormatActivationModeLabel,
    FormatActivationScopeLabel,
    FormatSearchScopeAccessLabel,
    ResolveSkillBoundAgents,
    ResolveSkillLinkedActions,
    ResolveSkillSubAgents,
    type SkillBoundAgentSummary,
    type SkillInstructionMetrics,
    type SkillLinkedActionSummary,
    type SkillSubAgentSummary,
} from './ai-skill-form-helpers';

const MAX_OVERVIEW_BENTO_ITEMS = 6; // Cap Overview quick-jump cards to 6 items; full lists live in their rail tabs

/**
 * Overview Cockpit panel for `MJ: AI Skills` (`before-fields`, `inclusion: 'Primary'`, `sortKey: 250`).
 *
 * Presents:
 * - Hero card with skill icon badge, inline-editable Name / Status / ActivationMode / Description in EditMode,
 *   Category / ActivationScope / Canonical pills, and Search Scope Access metadata
 * - 4 clickable KPI stat chips (Linked Actions, Bound Agents, Sub-Agents & Scopes, Instructions size)
 * - 2-column quick-jump bento linking straight to every bound Action (`MJ: Actions`) and Agent (`MJ: AI Agents`)
 *   with `[mjRecordLink]` hovercards
 * - Crisp Instructions preview card with one-click jump to the Instructions & Triggers section
 */
@RegisterClassEx(BaseFormPanel, {
    key: 'ai-skills:overview',
    skipNullKeyWarning: true,
    metadata: {
        entity: 'MJ: AI Skills',
        slot: 'before-fields',
        sortKey: 250,
        contributionKey: AI_SKILL_SECTION_KEYS.Overview,
        sectionKey: AI_SKILL_SECTION_KEYS.Overview,
        inclusion: 'Primary',
        count: false,
        detailEligible: false,
    },
})
@Component({
    standalone: false,
    selector: 'mj-ai-skill-overview-panel',
    templateUrl: './ai-skill-overview.panel.html',
    styleUrls: ['./ai-skill-overview.panel.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AISkillOverviewPanel extends BaseFormPanel<MJAISkillEntity> implements OnInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly chrome = inject(FormChromeCoordinator, { optional: true });
    private readonly container = inject(MjRecordFormContainerComponent, { optional: true });
    private readonly navigationService = inject(NavigationService, { optional: true });
    private readonly destroy$ = new Subject<void>();

    public readonly SectionKeys = AI_SKILL_SECTION_KEYS;
    public readonly DetailsSectionKey = DETAILS_SECTION_KEY;
    public readonly StatusOptions: ReadonlyArray<MJAISkillEntity['Status']> = ['Active', 'Pending', 'Deprecated'];
    public readonly ActivationModeOptions: ReadonlyArray<MJAISkillEntity['ActivationMode']> = ['Auto', 'RequestedOnly'];

    public IsLoading = false;
    public LinkedActions: SkillLinkedActionSummary[] = [];
    public BoundAgents: SkillBoundAgentSummary[] = [];
    public SubAgents: SkillSubAgentSummary[] = [];
    public SearchScopeCount = 0;
    public ConversationSkillCount = 0;

    public get HostForm(): MJAISkillFormComponentExtended | null {
        return (this.FormComponent as unknown as MJAISkillFormComponentExtended) ?? null;
    }

    public get SkillIcon(): string {
        return DefaultSkillIcon(this.Record?.IconClass);
    }

    public get ActivationModeLabel(): string {
        return FormatActivationModeLabel(this.Record?.ActivationMode);
    }

    public get ActivationScopeLabel(): string {
        return FormatActivationScopeLabel(this.Record?.ActivationScope);
    }

    public get SearchScopeAccessLabel(): string {
        return FormatSearchScopeAccessLabel(this.Record?.SearchScopeAccess);
    }

    public get InstructionMetrics(): SkillInstructionMetrics {
        return ComputeInstructionMetrics(this.Record?.Instructions);
    }

    public get InstructionPreview(): string {
        return BuildSkillSnippet(this.Record?.Instructions, 280);
    }

    public get PreviewActions(): SkillLinkedActionSummary[] {
        return this.LinkedActions.slice(0, MAX_OVERVIEW_BENTO_ITEMS);
    }

    public get PreviewAgents(): SkillBoundAgentSummary[] {
        return this.BoundAgents.slice(0, MAX_OVERVIEW_BENTO_ITEMS);
    }

    public get SubAgentsAndScopesTotal(): number {
        return this.SubAgents.length + this.SearchScopeCount;
    }

    public async ngOnInit(): Promise<void> {
        this.HostForm?.SkillSaved$
            ?.pipe(takeUntil(this.destroy$))
            .subscribe(() => {
                void this.loadOverviewData();
            });
        await this.loadOverviewData();
    }

    public ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    public override OnRecordRefreshed(_record: MJAISkillEntity): void {
        void this.loadOverviewData();
    }

    /** Switches the left-nav rail to the target section key. */
    public NavigateToSection(sectionKey: string): void {
        let targetKey = sectionKey;
        const spec = this.chrome?.Spec;
        if (spec) {
            const owner = spec.Groups.find((g) => g.Key === sectionKey || g.SectionKeys.includes(sectionKey));
            if (owner) {
                targetKey = owner.Key;
            }
        }
        if (this.container) {
            this.container.OnChromeGroupActivate(targetKey);
        } else {
            this.chrome?.SetActiveGroup(targetKey);
        }
    }

    /** Opens a related core MJ entity record (e.g. `MJ: Actions` or `MJ: AI Agents`). */
    public OpenRelatedRecord(entityName: string, recordId: string, openInNewTab = false): void {
        if (!recordId) return;
        const provider = this.FormComponent?.ProviderToUse;
        const pk = CompositeKey.FromURLSegment(provider?.EntityByName(entityName), recordId);
        if (this.navigationService) {
            this.navigationService.OpenEntityRecord(entityName, pk, openInNewTab ? { forceNewTab: true } : undefined);
            return;
        }
        this.FormComponent?.OnFormNavigate({
            Kind: 'record',
            EntityName: entityName,
            PrimaryKey: pk,
            OpenInNewTab: openInNewTab,
        });
    }

    /** Relays hovercard navigation events cleanly to Explorer navigation. */
    public OnLinkNavigate(event: FormNavigationEvent): void {
        if (event.Kind !== 'record') return;
        if (this.navigationService) {
            this.navigationService.OpenEntityRecord(
                event.EntityName,
                event.PrimaryKey,
                event.OpenInNewTab ? { forceNewTab: true } : undefined,
            );
            return;
        }
        this.FormComponent?.OnFormNavigate(event);
    }

    private async loadOverviewData(): Promise<void> {
        const skillId = this.Record?.ID;
        if (!skillId || !this.Record?.IsSaved) {
            this.LinkedActions = [];
            this.BoundAgents = [];
            this.SubAgents = [];
            this.SearchScopeCount = 0;
            this.ConversationSkillCount = 0;
            this.cdr.markForCheck();
            return;
        }

        const provider = this.FormComponent?.ProviderToUse;
        this.IsLoading = true;
        this.cdr.markForCheck();

        try {
            if (provider) {
                const aiEngine = AIEngineBase.GetProviderInstance<AIEngineBase>(provider, AIEngineBase) as AIEngineBase;
                const actionEngine = ActionEngineBase.GetProviderInstance<ActionEngineBase>(provider, ActionEngineBase) as ActionEngineBase;
                await Promise.all([aiEngine.Config(false, provider.CurrentUser, provider), actionEngine.Config(false, provider.CurrentUser, provider)]);
                this.LinkedActions = ResolveSkillLinkedActions(
                    skillId,
                    aiEngine.SkillActions ?? [],
                    actionEngine.Actions ?? [],
                );
                this.BoundAgents = ResolveSkillBoundAgents(
                    skillId,
                    aiEngine.AgentSkills ?? [],
                    aiEngine.Agents ?? [],
                );
                this.SubAgents = ResolveSkillSubAgents(
                    skillId,
                    aiEngine.SkillSubAgents ?? [],
                    aiEngine.Agents ?? [],
                );
            } else {
                await this.loadLinksViaRunViews(skillId);
            }

            await this.loadSupplementalCounts(skillId);
        } catch {
            // Keep whatever cached data loaded above
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    private async loadLinksViaRunViews(skillId: string): Promise<void> {
        const rv = RunView.FromMetadataProvider(this.FormComponent.ProviderToUse);
        const filter = `SkillID='${EscapeSQLString(skillId)}'`;
        const [skillActionsRes, agentSkillsRes, subAgentsRes, allActionsRes, allAgentsRes] = await rv.RunViews([
            { EntityName: 'MJ: AI Skill Actions', ExtraFilter: filter, Fields: ['ID', 'SkillID', 'ActionID', 'Action'], ResultType: 'simple' },
            { EntityName: 'MJ: AI Agent Skills', ExtraFilter: filter, Fields: ['ID', 'SkillID', 'AgentID', 'Agent'], ResultType: 'simple' },
            { EntityName: 'MJ: AI Skill Sub Agents', ExtraFilter: filter, Fields: ['ID', 'SkillID', 'SubAgentID', 'SubAgent'], ResultType: 'simple' },
            { EntityName: 'MJ: Actions', Fields: ['ID', 'Name', 'Description', 'Status', 'IconClass', 'Category'], ResultType: 'simple' },
            { EntityName: 'MJ: AI Agents', Fields: ['ID', 'Name', 'Description', 'Status', 'AcceptsSkills', 'SkillActivationMode', 'IconClass', 'LogoURL', 'Category'], ResultType: 'simple' },
        ]);

        const skillActions = (skillActionsRes?.Success ? skillActionsRes.Results : []) as MJAISkillActionEntity[];
        const agentSkills = (agentSkillsRes?.Success ? agentSkillsRes.Results : []) as MJAIAgentSkillEntity[];
        const subAgents = (subAgentsRes?.Success ? subAgentsRes.Results : []) as MJAISkillSubAgentEntity[];
        const allActions = (allActionsRes?.Success ? allActionsRes.Results : []) as MJActionEntity[];
        const allAgents = (allAgentsRes?.Success ? allAgentsRes.Results : []) as MJAIAgentEntity[];

        this.LinkedActions = ResolveSkillLinkedActions(skillId, skillActions, allActions);
        this.BoundAgents = ResolveSkillBoundAgents(skillId, agentSkills, allAgents);
        this.SubAgents = ResolveSkillSubAgents(skillId, subAgents, allAgents);
    }

    private async loadSupplementalCounts(skillId: string): Promise<void> {
        const rv = RunView.FromMetadataProvider(this.FormComponent.ProviderToUse);
        const filter = `SkillID='${EscapeSQLString(skillId)}'`;
        const [scopesRes, convRes] = await rv.RunViews([
            { EntityName: 'MJ: AI Skill Search Scopes', ExtraFilter: filter, ResultType: 'count_only' },
            { EntityName: 'MJ: Conversation Skills', ExtraFilter: filter, ResultType: 'count_only' },
        ]);
        this.SearchScopeCount = scopesRes?.Success ? (scopesRes.TotalRowCount ?? 0) : 0;
        this.ConversationSkillCount = convRes?.Success ? (convRes.TotalRowCount ?? 0) : 0;
    }
}
