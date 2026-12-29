import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { CompositeKey, RunView } from '@memberjunction/core';
import { MJActionEntity, MJAISkillActionEntity, MJAISkillEntity } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { ActionEngineBase } from '@memberjunction/actions-base';
import { EscapeSQLString, RegisterClassEx } from '@memberjunction/global';
import { BaseFormPanel, type FormNavigationEvent } from '@memberjunction/ng-base-forms';
import { NavigationService } from '@memberjunction/ng-shared';
import type { MJAISkillFormComponentExtended } from '../../custom/AISkills/ai-skill-form.component';
import {
    AI_SKILL_SECTION_KEYS,
    ResolveSkillLinkedActions,
    type SkillLinkedActionSummary,
} from './ai-skill-form-helpers';

/**
 * Linked Actions panel for `MJ: AI Skills` (`after-fields`, `sortKey: 160`, `inclusion: 'Primary'`).
 *
 * Claims `MJ: AI Skill Actions` and renders either rich quick-jump action cards (with `[mjRecordLink]`
 * hovercards) or the full CRUD `<mj-explorer-entity-data-grid>` so users can inspect, jump to,
 * or manage action grants in one place.
 */
@RegisterClassEx(BaseFormPanel, {
    key: 'ai-skills:actions',
    skipNullKeyWarning: true,
    metadata: {
        entity: 'MJ: AI Skills',
        slot: 'after-fields',
        sortKey: 160,
        contributionKey: AI_SKILL_SECTION_KEYS.Actions,
        sectionKey: AI_SKILL_SECTION_KEYS.Actions,
        relatedEntity: 'MJ: AI Skill Actions',
        relatedJoinField: 'SkillID',
        inclusion: 'Primary',
        detailEligible: false,
    },
})
@Component({
    standalone: false,
    selector: 'mj-ai-skill-actions-panel',
    templateUrl: './ai-skill-actions.panel.html',
    styleUrls: ['./ai-skill-actions.panel.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AISkillActionsPanel extends BaseFormPanel<MJAISkillEntity> implements OnInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly navigationService = inject(NavigationService, { optional: true });
    private readonly destroy$ = new Subject<void>();

    public readonly SectionKey = AI_SKILL_SECTION_KEYS.Actions;
    public ViewMode: 'cards' | 'grid' = 'cards';
    public IsLoading = false;
    public Actions: SkillLinkedActionSummary[] = [];

    private get hostForm(): MJAISkillFormComponentExtended | null {
        return (this.FormComponent as unknown as MJAISkillFormComponentExtended) ?? null;
    }

    public async ngOnInit(): Promise<void> {
        this.hostForm?.SkillSaved$
            ?.pipe(takeUntil(this.destroy$))
            .subscribe(() => {
                void this.loadActions();
            });
        await this.loadActions();
    }

    public ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
    }

    public override OnRecordRefreshed(_record: MJAISkillEntity): void {
        void this.loadActions();
    }

    public SetViewMode(mode: 'cards' | 'grid'): void {
        this.ViewMode = mode;
        this.cdr.markForCheck();
    }

    public OpenAction(actionId: string, openInNewTab = false): void {
        if (!actionId) return;
        const pk = CompositeKey.FromID(actionId); // first-pk-ok: MJ: Actions uses single-column ID primary key
        if (this.navigationService) {
            this.navigationService.OpenEntityRecord('MJ: Actions', pk, openInNewTab ? { forceNewTab: true } : undefined);
            return;
        }
        this.FormComponent?.OnFormNavigate({
            Kind: 'record',
            EntityName: 'MJ: Actions',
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

    private async loadActions(): Promise<void> {
        const skillId = this.Record?.ID;
        if (!skillId || !this.Record?.IsSaved) {
            this.Actions = [];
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
            const actionEngine = ActionEngineBase.GetProviderInstance<ActionEngineBase>(provider, ActionEngineBase) as ActionEngineBase;
            await Promise.all([
                aiEngine.Config(false, provider.CurrentUser, provider),
                actionEngine.Config(false, provider.CurrentUser, provider),
            ]);
            const resolved = ResolveSkillLinkedActions(
                skillId,
                aiEngine.SkillActions ?? [],
                actionEngine.Actions ?? [],
            );
            if (resolved.length > 0 || aiEngine.Loaded) {
                this.Actions = resolved;
            } else {
                const rv = RunView.FromMetadataProvider(provider);
                const [linksRes, allActionsRes] = await rv.RunViews([
                    {
                        EntityName: 'MJ: AI Skill Actions',
                        ExtraFilter: `SkillID='${EscapeSQLString(skillId)}'`,
                        Fields: ['ID', 'SkillID', 'ActionID', 'Action'],
                        ResultType: 'simple',
                    },
                    {
                        EntityName: 'MJ: Actions',
                        Fields: ['ID', 'Name', 'Description', 'Status', 'IconClass', 'Category'],
                        ResultType: 'simple',
                    },
                ]);
                const links = (linksRes?.Success ? linksRes.Results : []) as MJAISkillActionEntity[];
                const allActions = (allActionsRes?.Success ? allActionsRes.Results : []) as MJActionEntity[];
                this.Actions = ResolveSkillLinkedActions(skillId, links, allActions);
            }
            this.FormComponent?.SetSectionRowCount(this.SectionKey, this.Actions.length);
        } catch {
            // Keep existing list on transient error
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }
}
