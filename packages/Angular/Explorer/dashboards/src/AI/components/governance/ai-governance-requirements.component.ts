import { Component, OnInit, AfterViewInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { CompositeKey } from '@memberjunction/core';
import { MJAIPrivacyRequirementEntity, ResourceData } from '@memberjunction/core-entities';
import { AIEngineBase, EffectivePrivacyRequirement } from '@memberjunction/ai-engine-base';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { RegisterClass, UUIDMap } from '@memberjunction/global';
import {
    BuildGovernanceAgentContext,
    CountPrivacyRequirementUsage,
    ParseOptionalNonNegativeInteger,
    ParseOptionalPositiveInteger,
} from '../../governance/ai-governance-core';
import { ValidateEnumParam } from '../../../shared/agent-tool-validation';

interface RequirementDraftForm {
    Id: string | null;
    Name: string;
    Description: string;
    Status: MJAIPrivacyRequirementEntity['Status'];
    MaxRetentionDays: string;
    MaxCacheStorage: string;
    AllowTraining: boolean;
    MaxHumanReview: string;
    AllowContentRights: boolean;
    AllowPartnerHosted: boolean;
    AllowProxied: boolean;
    AllowVendorAddOnFeatures: boolean;
    RequireCredentialAgreement: boolean;
    MaxTermAgeDays: string;
    StaleTermWarningDays: string;
    AuditTag: string;
}

/**
 * Govern → Privacy Requirements Studio.
 *
 * Manages named `MJ: AI Privacy Requirements` policies (Card + Matrix Comparison views) and
 * provides an interactive Monotonic Inheritance Visualizer (`⊔`) executed live against
 * `AIEngineBase.PrivacyEvaluator.ResolveEffectiveRequirement(...)`.
 *
 * 🚨 SAFETY BOUNDARY: Exposes only read-only view switching to the AI agent — policy mutations
 * require explicit user submission via the slide-over editor.
 */
@RegisterClass(BaseResourceComponent, 'AIGovernanceRequirementsResource')
@Component({
    standalone: false,
    selector: 'mj-ai-governance-requirements',
    templateUrl: './ai-governance-requirements.component.html',
    styleUrls: ['./ai-governance-shared.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AIGovernanceRequirementsComponent extends BaseResourceComponent implements OnInit, AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);

    public IsLoading = false;
    public IsSaving = false;
    public LoadError: string | null = null;
    public ViewMode: 'cards' | 'matrix' = 'cards';
    public readonly ViewOptions = [
        { key: 'cards', icon: 'fa-solid fa-grip', title: 'Policy Cards' },
        { key: 'matrix', icon: 'fa-solid fa-table', title: 'Comparison Matrix' },
    ];

    // Interactive Monotonic Inheritance Visualizer tier selections (IDs or '')
    public DemoInstanceReqId = '';
    public DemoConfigReqId = '';
    public DemoAgentReqId = '';
    public DemoPromptReqId = '';
    public DemoEffective: EffectivePrivacyRequirement | null = null;
    public DemoError: string | null = null;

    // Editor drawer state
    public EditorVisible = false;
    public Draft: RequirementDraftForm = this.createEmptyDraft();
    public UsageByRequirement = new UUIDMap<{ Configs: number; Agents: number; Prompts: number; Total: number }>();

    public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Privacy Requirements';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-shield-halved';
    }

    public override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        await this.LoadData(false);
        this.NotifyLoadComplete();
    }

    public ngAfterViewInit(): void {
        this.publishAgentContext();
    }

    public override ngOnDestroy(): void {
        super.ngOnDestroy();
    }

    public get Engine(): AIEngineBase {
        return (AIEngineBase.GetProviderInstance<AIEngineBase>(this.ProviderToUse, AIEngineBase) as AIEngineBase | undefined) ?? AIEngineBase.Instance;
    }

    public get Requirements(): MJAIPrivacyRequirementEntity[] {
        return [...this.Engine.PrivacyRequirements].sort((a, b) => a.Name.localeCompare(b.Name));
    }

    public get ActiveRequirements(): MJAIPrivacyRequirementEntity[] {
        return this.Requirements.filter((r) => r.Status === 'Active');
    }

    public async LoadData(forceRefresh: boolean = false): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();
        try {
            await this.Engine.Config(forceRefresh, this.ProviderToUse.CurrentUser, this.ProviderToUse);
            this.UsageByRequirement = CountPrivacyRequirementUsage(
                this.Engine.PrivacyRequirements,
                this.Engine.Configurations,
                this.Engine.Agents,
                this.Engine.Prompts,
            );
            this.seedInheritanceDemo();
            this.RecomputeInheritanceDemo();
            this.publishAgentContext();
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : 'Failed to load privacy requirements.';
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public SetViewMode(mode: string): void {
        if (mode === 'cards' || mode === 'matrix') {
            this.ViewMode = mode;
            this.publishAgentContext();
            this.cdr.markForCheck();
        }
    }

    public GetUsageSummary(reqId: string): string {
        const u = this.UsageByRequirement.Get(reqId);
        if (!u) return '0 workloads';
        return `${u.Configs} Config · ${u.Agents} Agent · ${u.Prompts} Prompt`;
    }

    public GetConfigSummary(req: MJAIPrivacyRequirementEntity): string {
        const cfg = req.ConfigurationObject;
        if (!cfg) return 'Default (90d warn)';
        const parts: string[] = [];
        if (cfg.StaleTermWarningDays != null) parts.push(`Warn ${cfg.StaleTermWarningDays}d`);
        if (cfg.AuditTag) parts.push(`Tag: ${cfg.AuditTag}`);
        return parts.join(' · ') || 'Default';
    }

    public RecomputeInheritanceDemo(): void {
        this.DemoError = null;
        const selected = [this.DemoInstanceReqId, this.DemoConfigReqId, this.DemoAgentReqId, this.DemoPromptReqId].filter(
            (id) => id.trim().length > 0,
        );
        if (selected.length === 0) {
            this.DemoEffective = null;
            this.cdr.markForCheck();
            return;
        }
        try {
            this.DemoEffective = this.Engine.PrivacyEvaluator.ResolveEffectiveRequirement({
                InheritedRequirementIds: selected,
            });
        } catch (err) {
            this.DemoEffective = null;
            this.DemoError = err instanceof Error ? err.message : String(err);
        }
        this.cdr.markForCheck();
    }

    public OpenCreateDrawer(): void {
        this.Draft = this.createEmptyDraft();
        this.EditorVisible = true;
        this.cdr.markForCheck();
    }

    public OpenEditDrawer(req: MJAIPrivacyRequirementEntity): void {
        const cfg = req.ConfigurationObject;
        this.Draft = {
            Id: req.ID,
            Name: req.Name,
            Description: req.Description ?? '',
            Status: req.Status,
            MaxRetentionDays: req.MaxRetentionDays != null ? String(req.MaxRetentionDays) : '',
            MaxCacheStorage: req.MaxCacheStorage ?? '',
            AllowTraining: req.AllowTraining,
            MaxHumanReview: req.MaxHumanReview ?? '',
            AllowContentRights: req.AllowContentRights,
            AllowPartnerHosted: req.AllowPartnerHosted,
            AllowProxied: req.AllowProxied,
            AllowVendorAddOnFeatures: req.AllowVendorAddOnFeatures,
            RequireCredentialAgreement: req.RequireCredentialAgreement,
            MaxTermAgeDays: req.MaxTermAgeDays != null ? String(req.MaxTermAgeDays) : '',
            StaleTermWarningDays: cfg?.StaleTermWarningDays != null ? String(cfg.StaleTermWarningDays) : '',
            AuditTag: cfg?.AuditTag ?? '',
        };
        this.EditorVisible = true;
        this.cdr.markForCheck();
    }

    public CloseEditor(): void {
        this.EditorVisible = false;
        this.cdr.markForCheck();
    }

    public async SaveRequirement(): Promise<void> {
        if (!this.Draft.Name.trim()) {
            MJNotificationService.Instance?.CreateSimpleNotification('Policy name is required.', 'warning', 3000);
            return;
        }
        const retentionParsed = ParseOptionalNonNegativeInteger(this.Draft.MaxRetentionDays, 'Max Retention Days');
        if (!retentionParsed.Valid) {
            MJNotificationService.Instance?.CreateSimpleNotification(retentionParsed.Error, 'warning', 4000);
            return;
        }
        const maxAgeParsed = ParseOptionalPositiveInteger(this.Draft.MaxTermAgeDays, 'Hard Expiry Days (MaxTermAgeDays)');
        if (!maxAgeParsed.Valid) {
            MJNotificationService.Instance?.CreateSimpleNotification(maxAgeParsed.Error, 'warning', 4000);
            return;
        }
        const warnParsed = ParseOptionalPositiveInteger(this.Draft.StaleTermWarningDays, 'Stale Warning Days');
        if (!warnParsed.Valid) {
            MJNotificationService.Instance?.CreateSimpleNotification(warnParsed.Error, 'warning', 4000);
            return;
        }

        this.IsSaving = true;
        this.cdr.markForCheck();
        try {
            const provider = this.ProviderToUse;
            const entity = await provider.GetEntityObject<MJAIPrivacyRequirementEntity>(
                'MJ: AI Privacy Requirements',
                provider.CurrentUser,
            );
            if (this.Draft.Id) {
                const ok = await entity.Load(this.Draft.Id);
                if (!ok) {
                    MJNotificationService.Instance?.CreateSimpleNotification('Could not load selected privacy requirement.', 'error', 4500);
                    return;
                }
            }
            entity.Name = this.Draft.Name.trim();
            entity.Description = this.Draft.Description.trim() || null;
            entity.Status = this.Draft.Status;
            entity.MaxRetentionDays = retentionParsed.Value;
            entity.MaxCacheStorage = (this.Draft.MaxCacheStorage || null) as MJAIPrivacyRequirementEntity['MaxCacheStorage'];
            entity.AllowTraining = this.Draft.AllowTraining;
            entity.MaxHumanReview = (this.Draft.MaxHumanReview || null) as MJAIPrivacyRequirementEntity['MaxHumanReview'];
            entity.AllowContentRights = this.Draft.AllowContentRights;
            entity.AllowPartnerHosted = this.Draft.AllowPartnerHosted;
            entity.AllowProxied = this.Draft.AllowProxied;
            entity.AllowVendorAddOnFeatures = this.Draft.AllowVendorAddOnFeatures;
            entity.RequireCredentialAgreement = this.Draft.RequireCredentialAgreement;
            entity.MaxTermAgeDays = maxAgeParsed.Value;

            // Preserve any existing JSONType configuration keys not edited in this drawer.
            const existingCfg = (entity.ConfigurationObject && typeof entity.ConfigurationObject === 'object')
                ? { ...entity.ConfigurationObject }
                : {};
            const mergedCfg: Record<string, unknown> = { ...existingCfg };
            if (warnParsed.Value !== null) {
                mergedCfg['StaleTermWarningDays'] = warnParsed.Value;
            } else {
                delete mergedCfg['StaleTermWarningDays'];
            }
            const auditTag = this.Draft.AuditTag.trim();
            if (auditTag) {
                mergedCfg['AuditTag'] = auditTag;
            } else {
                delete mergedCfg['AuditTag'];
            }
            entity.ConfigurationObject = mergedCfg as MJAIPrivacyRequirementEntity['ConfigurationObject'];

            const saved = await entity.Save();
            if (!saved) {
                const msg = entity.LatestResult?.CompleteMessage ?? 'Failed to save privacy requirement.';
                MJNotificationService.Instance?.CreateSimpleNotification(msg, 'error', 5000);
                return;
            }
            this.EditorVisible = false;
            MJNotificationService.Instance?.CreateSimpleNotification(`Saved requirement "${entity.Name}".`, 'success', 3000);
            await this.LoadData(true);
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Unexpected error while saving privacy requirement.';
            MJNotificationService.Instance?.CreateSimpleNotification(msg, 'error', 5000);
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    public RepublishAgentContext(): void {
        this.publishAgentContext();
    }

    public SimulateRequirement(reqId: string): void {
        const cfg = this.Data?.Configuration as { navigateToAISection?: (id: string, c?: Record<string, unknown>) => void } | undefined;
        if (typeof cfg?.navigateToAISection === 'function') {
            cfg.navigateToAISection('simulator', { initialRequirementId: reqId });
            return;
        }
        const params = { section: 'simulator', requirementId: reqId };
        void this.navigationService.OpenNavItemByName('Govern', params, undefined, { queryParams: params });
    }

    public OpenRequirementRecord(reqId: string): void {
        this.navigationService.OpenEntityRecord('MJ: AI Privacy Requirements', CompositeKey.FromID(reqId));
    }

    private seedInheritanceDemo(): void {
        if (this.DemoConfigReqId || this.DemoAgentReqId) return;
        const noTrain = this.ActiveRequirements.find((r) => r.Name.toLowerCase().includes('no training'));
        const zdr = this.ActiveRequirements.find((r) => r.Name.toLowerCase().includes('zdr'));
        this.DemoInstanceReqId = this.Engine.InstanceDefaultPrivacyRequirementID ?? '';
        this.DemoConfigReqId = noTrain?.ID ?? '';
        this.DemoAgentReqId = zdr?.ID ?? '';
        this.DemoPromptReqId = '';
    }

    private createEmptyDraft(): RequirementDraftForm {
        return {
            Id: null,
            Name: '',
            Description: '',
            Status: 'Active',
            MaxRetentionDays: '0',
            MaxCacheStorage: 'Memory Only',
            AllowTraining: false,
            MaxHumanReview: 'Never',
            AllowContentRights: false,
            AllowPartnerHosted: false,
            AllowProxied: false,
            AllowVendorAddOnFeatures: false,
            RequireCredentialAgreement: false,
            MaxTermAgeDays: '',
            StaleTermWarningDays: '90',
            AuditTag: '',
        };
    }

    private publishAgentContext(): void {
        if (!this.navigationService) return;
        this.navigationService.SetAgentContext(
            this,
            BuildGovernanceAgentContext({
                Surface: 'AI Governance — Privacy Requirements',
                ActiveSection: 'requirements',
                ItemCount: this.Requirements.length,
                VisibleNames: this.Requirements.map((r) => r.Name),
                Extras: {
                    ViewMode: this.ViewMode,
                    DemoEffectivePolicy: this.DemoEffective?.DisplayName ?? 'Unconstrained',
                },
            }),
        );
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'SetPrivacyRequirementsViewMode',
                Description: 'Switch Privacy Requirements view between cards and comparison matrix',
                ParameterSchema: {
                    type: 'object',
                    properties: { mode: { type: 'string', enum: ['cards', 'matrix'] } },
                    required: ['mode'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const checked = ValidateEnumParam(params['mode'], ['cards', 'matrix'] as const, 'mode');
                    if (!checked.ok) return checked.result;
                    this.SetViewMode(checked.value);
                    return { Success: true, ViewMode: checked.value };
                },
            },
        ]);
    }
}

export function LoadAIGovernanceRequirements(): void {
    // Tree-shaking prevention
}
