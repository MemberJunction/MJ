import { Component, OnInit, AfterViewInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { CompositeKey, RunView } from '@memberjunction/core';
import {
    MJAICredentialBindingEntity,
    MJAIVendorAgreementCredentialEntity,
    MJAIVendorAgreementEntity,
    ResourceData,
} from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BuildGovernanceAgentContext } from '../../governance/ai-governance-core';

interface CredentialSummaryRow {
    ID: string;
    Name: string;
    CredentialType?: string | null;
    IsActive?: boolean | null;
}

interface LinkDraftForm {
    CredentialID: string;
    AgreementID: string;
    EffectiveFrom: string;
    ProviderOrganizationId: string;
    BillingProjectId: string;
    RegionBinding: string;
    Notes: string;
}

/**
 * Govern → Credential Bindings & Agreement Links.
 *
 * Manages `MJ: AI Vendor Agreement Credentials` linking `MJ: Credentials` accounts to their
 * governing `MJ: AI Vendor Agreements`, displays `MJ: AI Credential Bindings` runtime scopes,
 * and surfaces transparent env-var fallback guidance (agreements & credentials are OPTIONAL!).
 *
 * 🚨 SAFETY BOUNDARY: Never reads or surfaces credential secret values — reads ONLY ID, Name,
 * CredentialType, and IsActive. Exposes zero mutation tools to the AI agent.
 */
@RegisterClass(BaseResourceComponent, 'AIGovernanceCredentialsResource')
@Component({
    standalone: false,
    selector: 'mj-ai-governance-credentials',
    templateUrl: './ai-governance-credentials.component.html',
    styleUrls: ['./ai-governance-shared.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AIGovernanceCredentialsComponent extends BaseResourceComponent implements OnInit, AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly confirmService = inject(MJConfirmService);

    public IsLoading = false;
    public IsSaving = false;
    public LoadError: string | null = null;
    public SearchTerm = '';

    public Credentials: CredentialSummaryRow[] = [];
    public CredentialsById = new UUIDMap<CredentialSummaryRow>();
    public ShowLinkDialog = false;
    public LinkDraft: LinkDraftForm = this.createEmptyLinkDraft();

    public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Credential Bindings';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-key';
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

    public get ActiveAgreements(): MJAIVendorAgreementEntity[] {
        return this.Engine.VendorAgreements
            .filter((a) => a.Status === 'Active')
            .sort((a, b) => a.Name.localeCompare(b.Name));
    }

    public get AgreementLinks(): MJAIVendorAgreementCredentialEntity[] {
        const q = this.SearchTerm.trim().toLowerCase();
        return this.Engine.VendorAgreementCredentials.filter((link) => {
            if (!q) return true;
            const credName = this.GetCredentialName(link.CredentialID).toLowerCase();
            const agName = this.GetAgreementName(link.AgreementID).toLowerCase();
            const vendorName = this.GetAgreementVendorName(link.AgreementID).toLowerCase();
            return credName.includes(q) || agName.includes(q) || vendorName.includes(q);
        });
    }

    public get RuntimeBindings(): MJAICredentialBindingEntity[] {
        const q = this.SearchTerm.trim().toLowerCase();
        return this.Engine.CredentialBindings.filter((b) => {
            if (!q) return true;
            const credName = this.GetCredentialName(b.CredentialID).toLowerCase();
            const bindingType = (b.BindingType ?? '').toLowerCase();
            return credName.includes(q) || bindingType.includes(q);
        });
    }

    public get UnlinkedCredentials(): CredentialSummaryRow[] {
        const linkedIds = new UUIDSet(
            this.Engine.VendorAgreementCredentials
                .filter((c) => c.Status === 'Active')
                .map((c) => c.CredentialID),
        );
        return this.Credentials.filter(
            (cred) => cred.IsActive !== false && !linkedIds.Has(cred.ID),
        );
    }

    public async LoadData(forceRefresh: boolean = false): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();
        try {
            await this.Engine.Config(forceRefresh, this.ProviderToUse.CurrentUser, this.ProviderToUse);
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const res = await rv.RunView<CredentialSummaryRow>({
                EntityName: 'MJ: Credentials',
                Fields: ['ID', 'Name', 'CredentialType', 'IsActive'],
                OrderBy: 'Name ASC',
                ResultType: 'simple',
            });
            if (res.Success) {
                this.Credentials = res.Results ?? [];
                this.CredentialsById = new UUIDMap(this.Credentials.map((c) => [c.ID, c]));
            } else {
                this.LoadError = res.ErrorMessage || 'Could not load MJ: Credentials list.';
            }
            this.publishAgentContext();
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : 'Failed to load credential bindings.';
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public GetCredentialName(credentialId: string): string {
        return this.CredentialsById.Get(credentialId)?.Name ?? credentialId;
    }

    public GetCredentialType(credentialId: string): string {
        return this.CredentialsById.Get(credentialId)?.CredentialType ?? 'Credential';
    }

    public GetAgreement(agreementId: string): MJAIVendorAgreementEntity | null {
        return this.Engine.VendorAgreements.find((a) => UUIDsEqual(a.ID, agreementId)) ?? null;
    }

    public GetAgreementName(agreementId: string): string {
        return this.GetAgreement(agreementId)?.Name ?? agreementId;
    }

    public GetAgreementVendorName(agreementId: string): string {
        const ag = this.GetAgreement(agreementId);
        if (!ag) return '—';
        return this.Engine.Vendors.find((v) => UUIDsEqual(v.ID, ag.VendorID))?.Name ?? ag.Vendor ?? '—';
    }

    public GetLinkMetadataSummary(link: MJAIVendorAgreementCredentialEntity): string {
        const cfg = link.ConfigurationObject;
        if (!cfg) return '—';
        const parts: string[] = [];
        if (cfg.ProviderOrganizationId) parts.push(`Org: ${cfg.ProviderOrganizationId}`);
        if (cfg.BillingProjectId) parts.push(`Proj: ${cfg.BillingProjectId}`);
        if (cfg.RegionBinding) parts.push(`Region: ${cfg.RegionBinding}`);
        return parts.join(' · ') || '—';
    }

    public OpenLinkDialog(preselectedCredentialId?: string): void {
        this.LinkDraft = this.createEmptyLinkDraft(preselectedCredentialId);
        this.ShowLinkDialog = true;
        this.cdr.markForCheck();
    }

    public CloseLinkDialog(): void {
        this.ShowLinkDialog = false;
        this.cdr.markForCheck();
    }

    public async SaveCredentialLink(): Promise<void> {
        if (!this.LinkDraft.CredentialID || !this.LinkDraft.AgreementID) {
            MJNotificationService.Instance?.CreateSimpleNotification(
                'Select both a Credential and a Vendor Agreement.',
                'warning',
                3500,
            );
            return;
        }
        this.IsSaving = true;
        this.cdr.markForCheck();
        try {
            const provider = this.ProviderToUse;
            const entity = await provider.GetEntityObject<MJAIVendorAgreementCredentialEntity>(
                'MJ: AI Vendor Agreement Credentials',
                provider.CurrentUser,
            );
            entity.CredentialID = this.LinkDraft.CredentialID;
            entity.AgreementID = this.LinkDraft.AgreementID;
            entity.Status = 'Active';
            entity.EffectiveFrom = this.LinkDraft.EffectiveFrom
                ? new Date(`${this.LinkDraft.EffectiveFrom}T00:00:00Z`)
                : null;
            entity.Notes = this.LinkDraft.Notes.trim() || null;
            entity.ConfigurationObject = {
                ...(this.LinkDraft.ProviderOrganizationId.trim()
                    ? { ProviderOrganizationId: this.LinkDraft.ProviderOrganizationId.trim() }
                    : {}),
                ...(this.LinkDraft.BillingProjectId.trim()
                    ? { BillingProjectId: this.LinkDraft.BillingProjectId.trim() }
                    : {}),
                ...(this.LinkDraft.RegionBinding.trim()
                    ? { RegionBinding: this.LinkDraft.RegionBinding.trim() }
                    : {}),
            };

            const saved = await entity.Save();
            if (!saved) {
                const msg = entity.LatestResult?.CompleteMessage ?? 'Failed to link credential to agreement.';
                MJNotificationService.Instance?.CreateSimpleNotification(msg, 'error', 5000);
                return;
            }
            this.ShowLinkDialog = false;
            MJNotificationService.Instance?.CreateSimpleNotification('Linked credential to agreement.', 'success', 3000);
            await this.LoadData(true);
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Unexpected error while linking credential.';
            MJNotificationService.Instance?.CreateSimpleNotification(msg, 'error', 5000);
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    public async EndLink(link: MJAIVendorAgreementCredentialEntity): Promise<void> {
        const credName = this.GetCredentialName(link.CredentialID);
        const agName = this.GetAgreementName(link.AgreementID);
        const confirmed = await this.confirmService.Confirm({
            title: 'End Credential Agreement Link',
            message: `End the active binding between "${credName}" and "${agName}"?`,
            detail: 'Immediately changes runtime privacy enforcement: runs using this credential will fall back to vendor Standard terms (or fail closed under RequireCredentialAgreement = true).',
        });
        if (!confirmed) return;

        this.IsSaving = true;
        this.cdr.markForCheck();
        try {
            const provider = this.ProviderToUse;
            const freshLink = await provider.GetEntityObject<MJAIVendorAgreementCredentialEntity>(
                'MJ: AI Vendor Agreement Credentials',
                provider.CurrentUser,
            );
            const loaded = await freshLink.Load(link.ID);
            if (!loaded) {
                MJNotificationService.Instance?.CreateSimpleNotification(
                    'Could not load credential agreement link record.',
                    'error',
                    5000,
                );
                return;
            }
            const now = new Date();
            freshLink.Status = 'Ended';
            // Respect CK_AIVendorAgreementCredential_EffectiveDates (EffectiveTo > EffectiveFrom).
            // For future-dated links, leave EffectiveTo null so marking Status = 'Ended' never trips the CHECK constraint.
            const effFromMs = freshLink.EffectiveFrom ? new Date(freshLink.EffectiveFrom).getTime() : null;
            if (effFromMs === null || now.getTime() > effFromMs) {
                freshLink.EffectiveTo = now;
            }
            const saved = await freshLink.Save();
            if (!saved) {
                const msg = freshLink.LatestResult?.CompleteMessage ?? 'Failed to end credential agreement link.';
                MJNotificationService.Instance?.CreateSimpleNotification(msg, 'error', 5000);
                return;
            }
            MJNotificationService.Instance?.CreateSimpleNotification('Marked credential link as Ended.', 'success', 3000);
            await this.LoadData(true);
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Unexpected error while ending credential link.';
            MJNotificationService.Instance?.CreateSimpleNotification(msg, 'error', 5000);
        } finally {
            this.IsSaving = false;
            this.cdr.markForCheck();
        }
    }

    public RepublishAgentContext(): void {
        this.publishAgentContext();
    }

    public OpenLinkRecord(linkId: string): void {
        this.navigationService.OpenEntityRecord('MJ: AI Vendor Agreement Credentials', CompositeKey.FromID(linkId));
    }

    private createEmptyLinkDraft(credentialId?: string): LinkDraftForm {
        return {
            CredentialID: credentialId ?? this.UnlinkedCredentials[0]?.ID ?? '',
            AgreementID: this.ActiveAgreements[0]?.ID ?? '',
            EffectiveFrom: new Date().toISOString().slice(0, 10),
            ProviderOrganizationId: '',
            BillingProjectId: '',
            RegionBinding: '',
            Notes: '',
        };
    }

    private publishAgentContext(): void {
        if (!this.navigationService) return;
        this.navigationService.SetAgentContext(
            this,
            BuildGovernanceAgentContext({
                Surface: 'AI Governance — Credential Bindings',
                ActiveSection: 'credentials',
                ItemCount: this.Engine.VendorAgreementCredentials.length,
                Extras: {
                    ActiveLinkCount: this.Engine.VendorAgreementCredentials.filter((c) => c.Status === 'Active').length,
                    RuntimeBindingCount: this.Engine.CredentialBindings.length,
                    UnlinkedCredentialCount: this.UnlinkedCredentials.length,
                },
            }),
        );
        this.navigationService.SetAgentClientTools(this, []);
    }
}

export function LoadAIGovernanceCredentials(): void {
    // Tree-shaking prevention
}
