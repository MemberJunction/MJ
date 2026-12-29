import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { CompositeKey, RunView } from '@memberjunction/core';
import { MJAIAgentEntity, MJAIAgentSkillEntity, MJAISkillEntity } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { EscapeSQLString, RegisterClassEx } from '@memberjunction/global';
import { BaseFormPanel, type FormNavigationEvent } from '@memberjunction/ng-base-forms';
import { NavigationService } from '@memberjunction/ng-shared';
import type { MJAISkillFormComponentExtended } from '../../custom/AISkills/ai-skill-form.component';
import {
    AI_SKILL_SECTION_KEYS,
    ResolveSkillBoundAgents,
    type SkillBoundAgentSummary,
} from './ai-skill-form-helpers';

/**
 * Agents Using Skill panel for `MJ: AI Skills` (`after-fields`, `sortKey: 140`, `inclusion: 'Primary'`).
 *
 * Claims `MJ: AI Agent Skills` and displays every bound AI Agent with its `AcceptsSkills` and
 * `SkillActivationMode` compatibility badges, `[mjRecordLink]` hovercards, and one-click toggle to
 * the full CRUD `<mj-explorer-entity-data-grid>`.
 */
@RegisterClassEx(BaseFormPanel, {
    key: 'ai-skills:agents',
    skipNullKeyWarning: true,
    metadata: {
        entity: 'MJ: AI Skills',
        slot: 'after-fields',
        sortKey: 140,
        contributionKey: AI_SKILL_SECTION_KEYS.Agents,
        sectionKey: AI_SKILL_SECTION_KEYS.Agents,
        relatedEntity: 'MJ: AI Agent Skills',
        relatedJoinField: 'SkillID',
        inclusion: 'Primary',
        detailEligible: false,
    },
})
@Component({
    standalone: false,
    selector: 'mj-ai-skill-agents-panel',
    templateUrl: './ai-skill-agents.panel.html',
    styleUrls: ['./ai-skill-agents.panel.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AISkillAgentsPanel extends BaseFormPanel<MJAISkillEntity> implements OnInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly navigationService = inject(NavigationService, { optional: true });
    private readonly destroy$ = new Subject<void>();

    public readonly SectionKey = AI_SKILL_SECTION_KEYS.Agents;
    public ViewMode: 'cards' | 'grid' = 'cards';
    public IsLoading = false;
    public Agents: SkillBoundAgentSummary[] = [];

    private get hostForm(): MJAISkillFormComponentExtended | null {
        return (this.FormComponent as unknown as MJAISkillFormComponentExtended) ?? null;
    }

    public async ngOnInit(): Promise<void> {
        this.hostForm?.SkillSaved$
            ?.pipe(takeUntil(this.destroy$))
            .subscribe(() => {
                void this.loadAgents();
            });
        await this.loadAgents();
    }

    public ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    public override OnRecordRefreshed(_record: MJAISkillEntity): void {
        void this.loadAgents();
    }

    public SetViewMode(mode: 'cards' | 'grid'): void {
        this.ViewMode = mode;
        this.cdr.markForCheck();
    }

    public OpenAgent(agentId: string, openInNewTab = false): void {
        if (!agentId) return;
        const pk = CompositeKey.FromID(agentId); // first-pk-ok: MJ: AI Agents uses single-column ID primary key
        if (this.navigationService) {
            this.navigationService.OpenEntityRecord('MJ: AI Agents', pk, openInNewTab ? { forceNewTab: true } : undefined);
            return;
        }
        this.FormComponent?.OnFormNavigate({
            Kind: 'record',
            EntityName: 'MJ: AI Agents',
            PrimaryKey: pk,
            OpenInNewTab: openInNewTab,
        });
    }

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

    public OnGridDataLoaded(totalRowCount: number): void {
        this.FormComponent?.SetSectionRowCount(this.SectionKey, totalRowCount);
    }

    private async loadAgents(): Promise<void> {
        const skillId = this.Record?.ID;
        if (!skillId || !this.Record?.IsSaved) {
            this.Agents = [];
            this.FormComponent?.SetSectionRowCount(this.SectionKey, 0);
            this.cdr.markForCheck();
            return;
        }

        const provider = this.FormComponent?.ProviderToUse;
        if (!provider) {
            this.cdr.markForCheck();
            return;
        }
        this.IsLoading = true;
        this.cdr.markForCheck();

        try {
            const aiEngine = AIEngineBase.GetProviderInstance<AIEngineBase>(provider, AIEngineBase) as AIEngineBase;
            await aiEngine.Config(false, provider.CurrentUser, provider);
            const resolved = ResolveSkillBoundAgents(
                skillId,
                aiEngine.AgentSkills ?? [],
                aiEngine.Agents ?? [],
            );
            if (resolved.length > 0 || aiEngine.Loaded) {
                this.Agents = resolved;
            } else {
                const rv = RunView.FromMetadataProvider(provider);
                const [linksRes, allAgentsRes] = await rv.RunViews([
                    {
                        EntityName: 'MJ: AI Agent Skills',
                        ExtraFilter: `SkillID='${EscapeSQLString(skillId)}'`,
                        Fields: ['ID', 'SkillID', 'AgentID', 'Agent'],
                        ResultType: 'simple',
                    },
                    {
                        EntityName: 'MJ: AI Agents',
                        Fields: ['ID', 'Name', 'Description', 'Status', 'AcceptsSkills', 'SkillActivationMode', 'IconClass', 'LogoURL', 'Category'],
                        ResultType: 'simple',
                    },
                ]);
                const links = (linksRes?.Success ? linksRes.Results : []) as MJAIAgentSkillEntity[];
                const allAgents = (allAgentsRes?.Success ? allAgentsRes.Results : []) as MJAIAgentEntity[];
                this.Agents = ResolveSkillBoundAgents(skillId, links, allAgents);
            }
            this.FormComponent?.SetSectionRowCount(this.SectionKey, this.Agents.length);
        } catch {
            // Keep existing list on transient error
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }
}
