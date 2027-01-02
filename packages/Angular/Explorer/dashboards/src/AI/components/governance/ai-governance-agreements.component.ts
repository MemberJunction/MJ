import { Component, OnInit, AfterViewInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { CompositeKey } from '@memberjunction/core';
import {
    MJAIVendorAgreementEntity,
    MJAIVendorAgreementTermEntity,
    MJAIVendorEntity,
    ResourceData,
} from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
    AgreementRenewalEvaluation,
    BuildGovernanceAgentContext,
    ComputeVendorGovernanceHealthList,
    EvaluateAgreementRenewal,
    EvaluateTermFreshness,
    IsTermEffectiveAt,
    ParseAgreementConfiguration,
    TermFreshnessEvaluation,
    VendorGovernanceHealth,
} from '../../governance/ai-governance-core';
import { ValidateStringParam } from '../../../shared/agent-tool-validation';

interface AgreementDraftForm {
    Id: string | null;
    VendorID: string;
    Name: string;
    Description: string;
    AgreementType: MJAIVendorAgreementEntity['AgreementType'];
    Status: MJAIVendorAgreementEntity['Status'];
    DocumentURL: string;
    EffectiveFrom: string;
    EffectiveTo: string;
    AccountIdentifier: string;
    ContractReference: string;
    RenewalReminderDays: string;
}

interface TermRolloverDraftForm {
    ModelID: string;
    AppliesOnAllPlatforms: boolean;
    MaxRetentionDays: string;
    CacheStorage: string;
    TrainsOnData: string;
    HumanReview: string;
    ClaimsContentRights: string;
    EffectiveFrom: string;
    SourceURL: string;
    Notes: string;
    ExemptionApprovalReference: string;
    VerificationNotes: string;
}

/**
 * Govern → Vendor Agreements & Append-Only Terms.
 *
 * Manages `MJ: AI Vendor Agreements` (`Standard` vs `Custom`) and effective-dated append-only
 * `MJ: AI Vendor Agreement Terms` rows, including renewal alerts, one-click `Verify Terms`,
 * and atomic term rollover (`+ New Effective Version`).
 *
 * 🚨 SAFETY BOUNDARY: Exposes only read-only vendor/agreement selection and history filtering
 * to the AI agent — agreement/term saves and verifications require explicit human UI clicks.
 */
@RegisterClass(BaseResourceComponent, 'AIGovernanceAgreementsResource')
@Component({
    standalone: false,
    selector: 'mj-ai-governance-agreements',
    templateUrl: './ai-governance-agreements.component.html',
    styleUrls: ['./ai-governance-shared.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AIGovernanceAgreementsComponent extends BaseResourceComponent implements OnInit, AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);

    public IsLoading = false;
    public IsSaving = false;
    public LoadError: string | null = null;
    public VendorSearch = '';
    public ShowTermHistory = false;

    public VendorHealthList: VendorGovernanceHealth[] = [];
    public SelectedVendorId: string | null = null;
    public SelectedAgreementId: string | null = null;

    // Dialog states
    public ShowAgreementDialog = false;
    public AgreementDraft: AgreementDraftForm = this.createEmptyAgreementDraft('');
    public ShowTermRolloverDialog = false;
    public TermRolloverDraft: TermRolloverDraftForm = this.createEmptyTermDraft();

    public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Vendor Agreements & Terms';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-file-contract';
    }

    public override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        await this.LoadData(false);
        this.applyQueryParams(this.GetQueryParams());
        this.NotifyLoadComplete();
    }

    public ngAfterViewInit(): void {
        this.publishAgentContext();
    }

    public override ngOnDestroy(): void {
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        this.applyQueryParams(params);
        this.cdr.markForCheck();
    }

    public ApplyNavigationConfig(config: Record<string, unknown>): void {
        const params: Record<string, string> = {};
        if (typeof config['vendorId'] === 'string' && config['vendorId']) {
            params['vendorId'] = config['vendorId'];
        }
        if (typeof config['agreementId'] === 'string' && config['agreementId']) {
            params['agreementId'] = config['agreementId'];
        }
        if (Object.keys(params).length > 0) {
            this.applyQueryParams(params);
            this.cdr.markForCheck();
        }
    }

    public get Engine(): AIEngineBase {
        return (AIEngineBase.GetProviderInstance<AIEngineBase>(this.ProviderToUse, AIEngineBase) as AIEngineBase | undefined) ?? AIEngineBase.Instance;
    }

    public get FilteredVendors(): VendorGovernanceHealth[] {
        const q = this.VendorSearch.trim().toLowerCase();
        if (!q) return this.VendorHealthList;
        return this.VendorHealthList.filter((v) => v.VendorName.toLowerCase().includes(q));
    }

    public get SelectedVendor(): MJAIVendorEntity | null {
        if (!this.SelectedVendorId) return null;
        return this.Engine.Vendors.find((v) => UUIDsEqual(v.ID, this.SelectedVendorId)) ?? null;
    }

    public get SelectedVendorHealth(): VendorGovernanceHealth | null {
        if (!this.SelectedVendorId) return null;
        return this.VendorHealthList.find((v) => UUIDsEqual(v.VendorID, this.SelectedVendorId)) ?? null;
    }

    public get SelectedVendorAgreements(): MJAIVendorAgreementEntity[] {
        if (!this.SelectedVendorId) return [];
        return this.Engine.VendorAgreements
            .filter((a) => UUIDsEqual(a.VendorID, this.SelectedVendorId))
            .sort((a, b) => {
                if (a.Status === 'Active' && b.Status !== 'Active') return -1;
                if (b.Status === 'Active' && a.Status !== 'Active') return 1;
                return a.Name.localeCompare(b.Name);
            });
    }

    public get SelectedAgreement(): MJAIVendorAgreementEntity | null {
        if (!this.SelectedAgreementId) return null;
        return this.SelectedVendorAgreements.find((a) => UUIDsEqual(a.ID, this.SelectedAgreementId)) ?? null;
    }

    public get SelectedAgreementTerms(): MJAIVendorAgreementTermEntity[] {
        const ag = this.SelectedAgreement;
        if (!ag) return [];
        const all = this.Engine.VendorAgreementTerms
            .filter((t) => UUIDsEqual(t.AgreementID, ag.ID))
            .sort((a, b) => new Date(b.EffectiveFrom).getTime() - new Date(a.EffectiveFrom).getTime());
        if (this.ShowTermHistory) {
            return all;
        }
        return all.filter((t) => IsTermEffectiveAt(t));
    }

    public get SelectedAgreementAllTermCount(): number {
        const ag = this.SelectedAgreement;
        if (!ag) return 0;
        return this.Engine.VendorAgreementTerms.filter((t) => UUIDsEqual(t.AgreementID, ag.ID)).length;
    }

    public get ActiveAlertCount(): number {
        return this.VendorHealthList.filter((v) => v.HasStaleTerms || v.RenewalAlertCount > 0 || v.HasUnknownFields).length;
    }

    public async LoadData(forceRefresh: boolean = false): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();
        try {
            await this.Engine.Config(forceRefresh, this.ProviderToUse.CurrentUser, this.ProviderToUse);
            this.rebuildVendorHealth();
            this.ensureValidSelection();
            this.publishAgentContext();
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : 'Failed to load AI vendor agreements.';
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public SelectVendor(vendorId: string): void {
        this.SelectedVendorId = vendorId;
        const firstAg = this.SelectedVendorAgreements[0] ?? null;
        this.SelectedAgreementId = firstAg?.ID ?? null;
        this.UpdateQueryParams({ vendorId, agreementId: this.SelectedAgreementId });
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public SelectAgreement(agreementId: string): void {
        this.SelectedAgreementId = agreementId;
        this.UpdateQueryParams({ vendorId: this.SelectedVendorId, agreementId });
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public SetShowTermHistory(showHistory: boolean): void {
        this.ShowTermHistory = showHistory;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public GetBoundCredentialCount(agreementId: string): number {
        return this.Engine.VendorAgreementCredentials.filter(
            (c) => c.Status === 'Active' && UUIDsEqual(c.AgreementID, agreementId),
        ).length;
    }

    public GetRenewalInfo(agreement: MJAIVendorAgreementEntity): AgreementRenewalEvaluation {
        return EvaluateAgreementRenewal(agreement);
    }

    public GetTermFreshness(term: MJAIVendorAgreementTermEntity): TermFreshnessEvaluation {
        return EvaluateTermFreshness(term);
    }

    public IsTermHistorical(term: MJAIVendorAgreementTermEntity): boolean {
        return !IsTermEffectiveAt(term);
    }

    public IsCustomExemptionTerm(term: MJAIVendorAgreementTermEntity): boolean {
        return this.SelectedAgreement?.AgreementType === 'Custom' && Boolean(term.ModelID);
    }

    public GetModelName(modelId: string | null): string {
        if (!modelId) return 'All Models (General Default)';
        return this.Engine.Models.find((m) => UUIDsEqual(m.ID, modelId))?.Name ?? modelId;
    }

    public GetAgreementRefLabel(agreement: MJAIVendorAgreementEntity): string {
        const cfg = ParseAgreementConfiguration(agreement);
        const parts: string[] = [];
        if (cfg.ContractReference) parts.push(`Ref: ${cfg.ContractReference}`);
        if (cfg.AccountIdentifier) parts.push(`Acct: ${cfg.AccountIdentifier}`);
        return parts.join(' · ');
    }

    public FormatDateShort(val: Date | string | null | undefined): string {
        if (!val) return 'Open-ended';
        const dt = val instanceof Date ? val : new Date(val);
        return Number.isNaN(dt.getTime()) ? String(val) : dt.toISOString().slice(0, 10);
    }

    public OpenCreateAgreementDialog(): void {
        if (!this.SelectedVendorId) return;
        this.AgreementDraft = this.createEmptyAgreementDraft(this.SelectedVendorId);
        this.ShowAgreementDialog = true;
        this.cdr.markForCheck();
    }

    public OpenEditAgreementDialog(agreement: MJAIVendorAgreementEntity): void {
        const cfg = ParseAgreementConfiguration(agreement);
        this.AgreementDraft = {
            Id: agreement.ID,
            VendorID: agreement.VendorID,
            Name: agreement.Name,
            Description: agreement.Description ?? '',
            AgreementType: agreement.AgreementType,
            Status: agreement.Status,
            DocumentURL: agreement.DocumentURL ?? '',
            EffectiveFrom: agreement.EffectiveFrom ? new Date(agreement.EffectiveFrom).toISOString().slice(0, 10) : '',
            EffectiveTo: agreement.EffectiveTo ? new Date(agreement.EffectiveTo).toISOString().slice(0, 10) : '',
            AccountIdentifier: cfg.AccountIdentifier ?? '',
            ContractReference: cfg.ContractReference ?? '',
            RenewalReminderDays: cfg.RenewalReminderDays != null ? String(cfg.RenewalReminderDays) : '',
        };
        this.ShowAgreementDialog = true;
        this.cdr.markForCheck();
    }

    public CloseAgreementDialog(): void {
        this.ShowAgreementDialog = false;
        this.cdr.markForCheck();
    }

    public async SaveAgreementDraft(): Promise<void> {
        if (!this.AgreementDraft.Name.trim() || !this.AgreementDraft.VendorID) {
            MJNotificationService.Instance.CreateSimpleNotification('Agreement name and vendor are required.', 'warning', 3500);
            return;
        }
        this.IsSaving = true;
        this.cdr.markForCheck();
        try {
            const provider = this.ProviderToUse;
            const entity = await provider.GetEntityObject<MJAIVendorAgreementEntity>(
                'MJ: AI Vendor Agreements',
                provider.CurrentUser,
            );
            if (this.AgreementDraft.Id) {
                const loaded = await entity.Load(this.AgreementDraft.Id);
                if (!loaded) {
                    throw new Error('Could not load selected agreement record.');
                }
            } else {
                entity.VendorID = this.AgreementDraft.VendorID;
                entity.AgreementType = this.AgreementDraft.AgreementType;
            }

            entity.Name = this.AgreementDraft.Name.trim();
            entity.Description = this.AgreementDraft.Description.trim() || null;
            entity.Status = this.AgreementDraft.Status;
            entity.DocumentURL = this.AgreementDraft.DocumentURL.trim() || null;
            entity.EffectiveFrom = this.AgreementDraft.EffectiveFrom ? new Date(`${this.AgreementDraft.EffectiveFrom}T00:00:00Z`) : null;
            entity.EffectiveTo = this.AgreementDraft.EffectiveTo ? new Date(`${this.AgreementDraft.EffectiveTo}T00:00:00Z`) : null;

            const reminderNum = this.AgreementDraft.RenewalReminderDays.trim()
                ? Number(this.AgreementDraft.RenewalReminderDays)
                : undefined;
            entity.ConfigurationObject = {
                ...(this.AgreementDraft.AccountIdentifier.trim() ? { AccountIdentifier: this.AgreementDraft.AccountIdentifier.trim() } : {}),
                ...(this.AgreementDraft.ContractReference.trim() ? { ContractReference: this.AgreementDraft.ContractReference.trim() } : {}),
                ...(reminderNum && Number.isFinite(reminderNum) && reminderNum > 0 ? { RenewalReminderDays: reminderNum } : {}),
            };

            const saved = await entity.Save();
            if (!saved) {
                const msg = entity.LatestResult?.CompleteMessage ?? 'Failed to save agreement.';
                MJNotificationService.Instance.CreateSimpleNotification(msg, 'error', 5000);
                return;
            }

            this.ShowAgreementDialog = false;
            this.SelectedAgreementId = entity.ID;
            MJNotificationService.Instance.CreateSimpleNotification(`Saved agreement "${entity.Name}".`, 'success', 3000);
            await this.LoadData(true);
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    public async VerifyActiveTerms(): Promise<void> {
        const ag = this.SelectedAgreement;
        if (!ag) return;
        const activeTerms = this.Engine.VendorAgreementTerms.filter(
            (t) => UUIDsEqual(t.AgreementID, ag.ID) && IsTermEffectiveAt(t),
        );
        if (activeTerms.length === 0) {
            MJNotificationService.Instance.CreateSimpleNotification(
                'No active terms to verify. Append a term version first.',
                'warning',
                3500,
            );
            return;
        }

        this.IsSaving = true;
        this.cdr.markForCheck();
        try {
            const now = new Date();
            const userId = this.ProviderToUse.CurrentUser?.ID ?? null;
            let verifiedCount = 0;
            for (const term of activeTerms) {
                term.LastVerifiedAt = now;
                if (userId) {
                    term.VerifiedByUserID = userId;
                }
                const saved = await term.Save();
                if (!saved) {
                    const msg = term.LatestResult?.CompleteMessage ?? 'Failed to verify term.';
                    MJNotificationService.Instance.CreateSimpleNotification(msg, 'error', 5000);
                    return;
                }
                verifiedCount++;
            }
            MJNotificationService.Instance.CreateSimpleNotification(
                `Verified ${verifiedCount} active term(s) on "${ag.Name}".`,
                'success',
                3000,
            );
            await this.LoadData(true);
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    public OpenTermRolloverDialog(): void {
        const ag = this.SelectedAgreement;
        if (!ag) return;
        const currentGeneral = this.SelectedAgreementTerms.find((t) => !t.ModelID) ?? this.SelectedAgreementTerms[0] ?? null;
        this.TermRolloverDraft = this.createEmptyTermDraft(currentGeneral);
        this.ShowTermRolloverDialog = true;
        this.cdr.markForCheck();
    }

    public CloseTermRolloverDialog(): void {
        this.ShowTermRolloverDialog = false;
        this.cdr.markForCheck();
    }

    public async SaveNewTermVersion(): Promise<void> {
        const ag = this.SelectedAgreement;
        if (!ag) return;
        const effFromStr = this.TermRolloverDraft.EffectiveFrom.trim();
        if (!effFromStr) {
            MJNotificationService.Instance.CreateSimpleNotification('EffectiveFrom date is required.', 'warning', 3500);
            return;
        }
        const effectiveFrom = new Date(`${effFromStr}T00:00:00Z`);
        const targetModelId = this.TermRolloverDraft.ModelID || null;

        this.IsSaving = true;
        this.cdr.markForCheck();
        try {
            // 1. Close any currently open-ended term matching the same (AgreementID, ModelID)
            const openPrior = this.Engine.VendorAgreementTerms.filter(
                (t) =>
                    UUIDsEqual(t.AgreementID, ag.ID) &&
                    ((!targetModelId && !t.ModelID) || (targetModelId != null && UUIDsEqual(t.ModelID, targetModelId))) &&
                    !t.EffectiveTo,
            );
            for (const prior of openPrior) {
                prior.EffectiveTo = effectiveFrom;
                const closed = await prior.Save();
                if (!closed) {
                    const msg = prior.LatestResult?.CompleteMessage ?? 'Could not close prior open-ended term row.';
                    MJNotificationService.Instance.CreateSimpleNotification(msg, 'error', 5000);
                    return;
                }
            }

            // 2. Append new immutable term version
            const provider = this.ProviderToUse;
            const term = await provider.GetEntityObject<MJAIVendorAgreementTermEntity>(
                'MJ: AI Vendor Agreement Terms',
                provider.CurrentUser,
            );
            term.AgreementID = ag.ID;
            term.ModelID = targetModelId;
            term.AppliesOnAllPlatforms = Boolean(this.TermRolloverDraft.AppliesOnAllPlatforms && targetModelId);
            term.MaxRetentionDays = this.TermRolloverDraft.MaxRetentionDays.trim() !== ''
                ? Number(this.TermRolloverDraft.MaxRetentionDays)
                : null;
            term.CacheStorage = (this.TermRolloverDraft.CacheStorage || null) as MJAIVendorAgreementTermEntity['CacheStorage'];
            term.TrainsOnData = this.TermRolloverDraft.TrainsOnData === ''
                ? null
                : this.TermRolloverDraft.TrainsOnData === 'true';
            term.HumanReview = (this.TermRolloverDraft.HumanReview || null) as MJAIVendorAgreementTermEntity['HumanReview'];
            term.ClaimsContentRights = this.TermRolloverDraft.ClaimsContentRights === ''
                ? null
                : this.TermRolloverDraft.ClaimsContentRights === 'true';
            term.EffectiveFrom = effectiveFrom;
            term.EffectiveTo = null;
            term.LastVerifiedAt = new Date();
            if (provider.CurrentUser?.ID) {
                term.VerifiedByUserID = provider.CurrentUser.ID;
            }
            term.SourceURL = this.TermRolloverDraft.SourceURL.trim() || ag.DocumentURL || null;
            term.Notes = this.TermRolloverDraft.Notes.trim() || null;
            term.ConfigurationObject = {
                ...(this.TermRolloverDraft.ExemptionApprovalReference.trim()
                    ? { ExemptionApprovalReference: this.TermRolloverDraft.ExemptionApprovalReference.trim() }
                    : {}),
                ...(this.TermRolloverDraft.VerificationNotes.trim()
                    ? { VerificationNotes: this.TermRolloverDraft.VerificationNotes.trim() }
                    : {}),
            };

            const saved = await term.Save();
            if (!saved) {
                const msg = term.LatestResult?.CompleteMessage ?? 'Failed to append new term version.';
                MJNotificationService.Instance.CreateSimpleNotification(msg, 'error', 5000);
                return;
            }

            this.ShowTermRolloverDialog = false;
            this.ShowTermHistory = true;
            MJNotificationService.Instance.CreateSimpleNotification(
                'Appended new effective-dated term version.',
                'success',
                3000,
            );
            await this.LoadData(true);
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    public OpenAgreementRecord(agreementId: string): void {
        this.navigationService.OpenEntityRecord('MJ: AI Vendor Agreements', CompositeKey.FromID(agreementId));
    }

    public OpenTermRecord(termId: string): void {
        this.navigationService.OpenEntityRecord('MJ: AI Vendor Agreement Terms', CompositeKey.FromID(termId));
    }

    private rebuildVendorHealth(): void {
        this.VendorHealthList = ComputeVendorGovernanceHealthList(
            this.Engine.Vendors,
            this.Engine.VendorAgreements,
            this.Engine.VendorAgreementTerms,
            this.Engine.ModelVendors,
            (mv) => this.Engine.IsModelDeveloper(mv),
            (mv) => this.Engine.IsInferenceProvider(mv),
        ).sort((a, b) => {
            if (b.ActiveAgreementCount !== a.ActiveAgreementCount) {
                return b.ActiveAgreementCount - a.ActiveAgreementCount;
            }
            return a.VendorName.localeCompare(b.VendorName);
        });
    }

    private ensureValidSelection(): void {
        if (!this.SelectedVendorId || !this.VendorHealthList.some((v) => UUIDsEqual(v.VendorID, this.SelectedVendorId))) {
            this.SelectedVendorId = this.VendorHealthList[0]?.VendorID ?? null;
        }
        const agreements = this.SelectedVendorAgreements;
        if (!this.SelectedAgreementId || !agreements.some((a) => UUIDsEqual(a.ID, this.SelectedAgreementId))) {
            this.SelectedAgreementId = agreements[0]?.ID ?? null;
        }
    }

    private applyQueryParams(params: Record<string, string>): void {
        if (params['vendorId']) {
            const foundVendor = this.VendorHealthList.find((v) => UUIDsEqual(v.VendorID, params['vendorId']));
            if (foundVendor) {
                this.SelectedVendorId = foundVendor.VendorID;
            }
        }
        if (params['agreementId']) {
            const foundAg = this.SelectedVendorAgreements.find((a) => UUIDsEqual(a.ID, params['agreementId']));
            if (foundAg) {
                this.SelectedAgreementId = foundAg.ID;
            }
        }
        this.ensureValidSelection();
    }

    private createEmptyAgreementDraft(vendorId: string): AgreementDraftForm {
        return {
            Id: null,
            VendorID: vendorId,
            Name: '',
            Description: '',
            AgreementType: 'Custom',
            Status: 'Active',
            DocumentURL: '',
            EffectiveFrom: new Date().toISOString().slice(0, 10),
            EffectiveTo: '',
            AccountIdentifier: '',
            ContractReference: '',
            RenewalReminderDays: '30',
        };
    }

    private createEmptyTermDraft(seed?: MJAIVendorAgreementTermEntity | null): TermRolloverDraftForm {
        const cfg = seed?.ConfigurationObject ?? null;
        return {
            ModelID: seed?.ModelID ?? '',
            AppliesOnAllPlatforms: seed?.AppliesOnAllPlatforms ?? false,
            MaxRetentionDays: seed?.MaxRetentionDays != null ? String(seed.MaxRetentionDays) : '',
            CacheStorage: seed?.CacheStorage ?? '',
            TrainsOnData: seed?.TrainsOnData == null ? '' : String(seed.TrainsOnData),
            HumanReview: seed?.HumanReview ?? '',
            ClaimsContentRights: seed?.ClaimsContentRights == null ? '' : String(seed.ClaimsContentRights),
            EffectiveFrom: new Date().toISOString().slice(0, 10),
            SourceURL: seed?.SourceURL ?? '',
            Notes: '',
            ExemptionApprovalReference: cfg?.ExemptionApprovalReference ?? '',
            VerificationNotes: cfg?.VerificationNotes ?? '',
        };
    }

    private publishAgentContext(): void {
        if (!this.navigationService) return;
        this.navigationService.SetAgentContext(
            this,
            BuildGovernanceAgentContext({
                Surface: 'AI Governance — Vendor Agreements & Terms',
                ActiveSection: 'agreements',
                ItemCount: this.Engine.VendorAgreements.length,
                AlertCount: this.ActiveAlertCount,
                VisibleNames: this.FilteredVendors.map((v) => v.VendorName),
                Extras: {
                    SelectedVendorName: this.SelectedVendor?.Name ?? null,
                    SelectedAgreementName: this.SelectedAgreement?.Name ?? null,
                    ShowTermHistory: this.ShowTermHistory,
                },
            }),
        );
        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'SelectGovernanceVendor',
                Description: 'Select an AI vendor by ID or name to inspect its agreements and terms',
                ParameterSchema: {
                    type: 'object',
                    properties: { vendor: { type: 'string', description: 'Vendor ID or name' } },
                    required: ['vendor'],
                },
                Handler: async (params: Record<string, unknown>) => {
                    const checked = ValidateStringParam(params['vendor'], 'vendor');
                    if (!checked.ok) return checked.result;
                    const needle = checked.value.trim().toLowerCase();
                    const match =
                        this.VendorHealthList.find((v) => UUIDsEqual(v.VendorID, checked.value)) ??
                        this.VendorHealthList.find((v) => v.VendorName.toLowerCase() === needle) ??
                        this.VendorHealthList.find((v) => v.VendorName.toLowerCase().includes(needle));
                    if (!match) {
                        return { Success: false, ErrorMessage: `Vendor "${checked.value}" not found.` };
                    }
                    this.SelectVendor(match.VendorID);
                    return { Success: true, VendorName: match.VendorName, ActiveAgreements: match.ActiveAgreementCount };
                },
            },
        ]);
    }
}

export function LoadAIGovernanceAgreements(): void {
    // Tree-shaking prevention
}
