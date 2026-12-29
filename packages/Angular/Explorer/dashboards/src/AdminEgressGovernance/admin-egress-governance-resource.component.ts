import {
    AfterViewInit,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    OnDestroy,
    OnInit,
    inject,
} from '@angular/core';
import {
    CreatePresetGovernanceBundle,
    EGRESS_GOVERNANCE_SETTINGS_KEY,
    EgressGovernanceBundle,
    EgressPolicyTier,
    ParseEgressGovernanceBundle,
    ResolveEffectiveEgressPolicy,
    SerializeEgressGovernanceBundle,
} from '@memberjunction/ai-core-plus';
import { ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import {
    AdminEgressGovernanceTab,
    BuildAdminEgressGovernanceAgentContext,
    IsValidAdminEgressGovernanceTab,
} from './admin-egress-governance-agent-context';
import { SimulatorRunResult } from './admin-egress-governance-panel.component';
import {
    AdminEgressGovernanceUiPrefs,
    CreateDefaultAdminEgressUiPrefs,
    EGRESS_GOVERNANCE_UI_PREFS_KEY,
    ParseAdminEgressUiPrefs,
    SerializeAdminEgressUiPrefs,
} from './admin-egress-governance-ui-prefs';

/**
 * Admin -> System & Dev -> Agent Egress & Safety (`BaseResourceComponent`, `'AdminEgressGovernanceResource'`).
 *
 * Thin Explorer resource shell wrapping the composable `<mj-admin-egress-governance-panel>`:
 * - Renders `<mj-page-header-interior>` (sub-page inside Admin's left-nav shell — never doubled chrome)
 * - Persists hierarchical egress policy JSON AND all per-user UI preferences (active tab, selected tier,
 *   search/alert filters, simulator inputs, collapsed invariants) via `UserInfoEngine.Instance` (`MJ: User Settings`)
 * - Round-trips `?tab=` query params via `OnQueryParamsChanged`
 * - Publishes read-only Admin agent context and navigational client tools
 *
 * 🚨 SAFETY BOUNDARY: AI agent tools registered by this Admin surface are strictly read-only
 * and navigational (SwitchEgressGovernanceTab). Policy saves, preset resets, and ceiling changes
 * require explicit human operator confirmation in the UI.
 */
@RegisterClass(BaseResourceComponent, 'AdminEgressGovernanceResource')
@Component({
    standalone: false,
    selector: 'mj-admin-egress-governance-resource',
    templateUrl: './admin-egress-governance-resource.component.html',
    styleUrls: ['./admin-egress-governance-resource.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminEgressGovernanceResourceComponent
    extends BaseResourceComponent
    implements OnInit, AfterViewInit, OnDestroy
{
    public UiPrefs: AdminEgressGovernanceUiPrefs = CreateDefaultAdminEgressUiPrefs();
    public ActiveTab: AdminEgressGovernanceTab = 'hierarchy';
    public SelectedTier: EgressPolicyTier = 'user-agent';
    public Bundle: EgressGovernanceBundle = CreatePresetGovernanceBundle('permissive-research-cos');
    public HasUnsavedChanges = false;
    public IsSaving = false;
    public FeedbackMessage: string | null = null;
    public ErrorMessage: string | null = null;
    public LastSimulatedUrl = 'https://api.github.com/repos/MemberJunction/MJ/pulls';
    public LastSimulatedDecision: 'allow' | 'deny' | null = 'allow';

    private readonly cdr = inject(ChangeDetectorRef);
    private isDestroyed = false;

    public async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Agent Egress & Safety';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-shield-virus';
    }

    public override ngOnInit(): void {
        super.ngOnInit();
        this.loadPersistedBundle();
        this.loadPersistedUiPrefs();
        this.applyQueryParams(this.GetQueryParams());
        queueMicrotask(() => {
            if (!this.isDestroyed) {
                this.NotifyLoadComplete();
                this.cdr.markForCheck();
            }
        });
    }

    public ngAfterViewInit(): void {
        this.publishAgentContext();
    }

    public override ngOnDestroy(): void {
        this.isDestroyed = true;
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(
        params: Record<string, string>,
        _source: 'popstate' | 'deeplink',
    ): void {
        this.applyQueryParams(params);
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public OnTabChange(tab: AdminEgressGovernanceTab): void {
        if (this.ActiveTab !== tab) {
            this.ActiveTab = tab;
            this.UiPrefs = { ...this.UiPrefs, ActiveTab: tab };
            this.persistUiPrefs();
            this.UpdateQueryParams({ tab });
            this.publishAgentContext();
            this.cdr.markForCheck();
        }
    }

    public OnSelectedTierChange(tier: EgressPolicyTier): void {
        this.SelectedTier = tier;
        this.UiPrefs = { ...this.UiPrefs, SelectedTier: tier };
        this.persistUiPrefs();
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public OnUiPrefsChange(prefs: AdminEgressGovernanceUiPrefs): void {
        this.UiPrefs = { ...prefs };
        this.ActiveTab = prefs.ActiveTab;
        this.SelectedTier = prefs.SelectedTier;
        this.persistUiPrefs();
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public OnBundleChange(updated: EgressGovernanceBundle): void {
        this.Bundle = updated;
        this.HasUnsavedChanges = true;
        this.FeedbackMessage = null;
        this.ErrorMessage = null;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public OnSimulationCompleted(result: SimulatorRunResult): void {
        this.LastSimulatedUrl = result.Evaluation.InputTarget;
        this.LastSimulatedDecision = result.Evaluation.Decision;
        this.publishAgentContext();
    }

    public async SavePolicy(): Promise<void> {
        this.IsSaving = true;
        this.ErrorMessage = null;
        this.FeedbackMessage = null;
        this.cdr.markForCheck();
        try {
            const payload = SerializeEgressGovernanceBundle({
                ...this.Bundle,
                UpdatedAtISO: new Date().toISOString(),
                UpdatedBy: this.ProviderToUse?.CurrentUser?.Email ?? this.ProviderToUse?.CurrentUser?.Name ?? 'Admin',
            });
            await UserInfoEngine.Instance.SetSetting(EGRESS_GOVERNANCE_SETTINGS_KEY, payload);
            this.HasUnsavedChanges = false;
            this.FeedbackMessage = 'Agent egress governance policy saved to MJ: User Settings.';
        } catch (error) {
            this.ErrorMessage = error instanceof Error ? error.message : 'Failed to save egress governance policy.';
        } finally {
            this.IsSaving = false;
            this.publishAgentContext();
            this.cdr.markForCheck();
        }
    }

    public DiscardChanges(): void {
        this.loadPersistedBundle();
        this.HasUnsavedChanges = false;
        this.FeedbackMessage = 'Reverted unsaved policy edits.';
        this.ErrorMessage = null;
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    private loadPersistedBundle(): void {
        try {
            const raw = UserInfoEngine.Instance.GetSetting(EGRESS_GOVERNANCE_SETTINGS_KEY);
            const parsed = ParseEgressGovernanceBundle(raw, 'permissive-research-cos');
            this.Bundle = parsed.Bundle;
        } catch {
            this.Bundle = CreatePresetGovernanceBundle('permissive-research-cos');
        }
    }

    private loadPersistedUiPrefs(): void {
        try {
            const raw = UserInfoEngine.Instance.GetSetting(EGRESS_GOVERNANCE_UI_PREFS_KEY);
            this.UiPrefs = ParseAdminEgressUiPrefs(raw);
        } catch {
            this.UiPrefs = CreateDefaultAdminEgressUiPrefs();
        }
        this.ActiveTab = this.UiPrefs.ActiveTab;
        this.SelectedTier = this.UiPrefs.SelectedTier;
        this.LastSimulatedUrl = this.UiPrefs.SimTargetUrl;
    }

    private persistUiPrefs(): void {
        try {
            UserInfoEngine.Instance.SetSettingDebounced(
                EGRESS_GOVERNANCE_UI_PREFS_KEY,
                SerializeAdminEgressUiPrefs(this.UiPrefs),
            );
        } catch {
            // Non-fatal in offline/test shells without UserInfoEngine backing store
        }
    }

    private applyQueryParams(params: Record<string, string>): void {
        const tab = params['tab'];
        if (tab && IsValidAdminEgressGovernanceTab(tab)) {
            this.ActiveTab = tab;
            this.UiPrefs = { ...this.UiPrefs, ActiveTab: tab };
        }
    }

    private publishAgentContext(): void {
        if (!this.navigationService) {
            return;
        }
        const effective = ResolveEffectiveEgressPolicy(this.Bundle.Hierarchy);
        this.navigationService.SetAgentContext(
            this,
            BuildAdminEgressGovernanceAgentContext({
                ActiveTab: this.ActiveTab,
                SelectedTier: this.SelectedTier,
                ActiveProfile: this.Bundle.ActiveProfile,
                HasUnsavedChanges: this.HasUnsavedChanges,
                EffectivePolicy: effective,
                RecentAlertCount: 4,
                LastSimulatedUrl: this.LastSimulatedUrl,
                LastSimulatedDecision: this.LastSimulatedDecision,
            }),
        );

        this.navigationService.SetAgentClientTools(this, [
            {
                Name: 'SwitchEgressGovernanceTab',
                Description: 'Switch between Policy Hierarchy, Categories & Rules, Quotas & Breakers, Collusion & Auditor, and Live Simulator tabs (read-only navigation).',
                ParameterSchema: {
                    type: 'object',
                    properties: {
                        tab: {
                            type: 'string',
                            enum: ['hierarchy', 'rules', 'quotas', 'safety', 'simulator'],
                        },
                    },
                    required: ['tab'],
                },
                Handler: async (params) => {
                    const tab = String(params['tab'] ?? '');
                    if (!IsValidAdminEgressGovernanceTab(tab)) {
                        return { Success: false, ErrorMessage: `Unknown tab "${tab}".` };
                    }
                    this.OnTabChange(tab);
                    return { Success: true, Data: { ActiveTab: this.ActiveTab } };
                },
            },
        ]);
    }
}

/** Retains `AdminEgressGovernanceResourceComponent` against bundler tree-shaking. */
export function LoadAdminEgressGovernanceResource(): void {
    void AdminEgressGovernanceResourceComponent;
}
