import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    Output,
    inject,
} from '@angular/core';
import {
    CreatePresetGovernanceBundle,
    EGRESS_CATEGORY_PRESETS,
    EGRESS_POLICY_TIER_ORDER,
    EffectiveEgressPolicy,
    EgressAuditorMode,
    EgressAuditorVerdict,
    EgressBaseNetworkPolicy,
    EgressCategoryPreset,
    EgressCategoryPresetId,
    EgressCollusionAction,
    EgressDestinationEvaluation,
    EgressGovernanceBundle,
    EgressGovernancePresetName,
    EgressNumericQuotaField,
    EgressPolicyTier,
    EgressQuotaCircuitBreakerAction,
    EgressQuotaFieldProvenance,
    EgressRule,
    EgressTierPolicyDocument,
    EvaluateEgressDestination,
    ORG_CEILING_HARD_DENY_INVARIANTS,
    OrgCeilingHardDenyInvariant,
    ResolveEffectiveEgressPolicy,
    ValidateEgressPattern,
} from '@memberjunction/ai-core-plus';
import { AdminEgressGovernanceTab } from './admin-egress-governance-agent-context';
import {
    AdminEgressAlertSeverityFilter,
    AdminEgressGovernanceUiPrefs,
    CreateDefaultAdminEgressUiPrefs,
} from './admin-egress-governance-ui-prefs';

const BYTES_PER_MIB = 1024 * 1024; // binary MiB conversion for quota sliders/inputs
const BYTES_PER_KIB = 1024; // binary KiB conversion for simulator upload size input

/** Display row for the Recent Collusion & Auditor Alerts telemetry table. */
export interface EgressTelemetryAlertRow {
    AlertId: string;
    TimestampLabel: string;
    Kind: 'Dead-Drop Collusion' | 'Upload Exfil Burst' | 'IMDS SSRF Block' | 'Small-Model Auditor';
    Severity: 'critical' | 'high' | 'medium';
    Actors: string[];
    Target: string;
    ActionTaken: 'quarantine_egress' | 'suspend_actor_and_page_human' | 'deny_policy' | 'throttle_429';
    Detail: string;
    IsSample: boolean;
}

/** Result produced by the interactive Live Policy & Collusion Simulator tab. */
export interface SimulatorRunResult {
    Evaluation: EgressDestinationEvaluation;
    Method: string;
    ActorId: string;
    UploadBytes: number;
    QuotaStatus: 'within_limits' | 'throttle_429' | 'quarantine_egress';
    QuotaDetail: string;
    CollusionTriggered: boolean;
    CollusionTitle?: string;
    CollusionDetail?: string;
    CollusionActors?: string[];
    CompiledSummary: {
        BaseMode: EgressBaseNetworkPolicy;
        AllowedCount: number;
        DenyCount: number;
        HardBlockedCount: number;
    };
}

/** One-click scenario preset inside the Live Policy & Collusion Simulator. */
export interface SimulatorScenarioPreset {
    Id: string;
    Label: string;
    Icon: string;
    ActorId: string;
    Method: 'GET' | 'POST' | 'PUT';
    Url: string;
    UploadKb: number;
    SimulatePeerDeadDrop: boolean;
    PeerActorId?: string;
}

/**
 * Composable Agent Computer Egress Governance & Swarm-Collusion Guard panel.
 *
 * Designed as a reusable self-contained component so it embeds cleanly inside
 * `Admin -> System & Dev -> Governance & Schema` (`AdminEgressGovernanceResource`) and can also
 * be moved to `Admin -> Identity & Access` or any other Admin tab with zero coupling.
 */
@Component({
    standalone: false,
    selector: 'mj-admin-egress-governance-panel',
    templateUrl: './admin-egress-governance-panel.component.html',
    styleUrls: ['./admin-egress-governance-panel.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminEgressGovernancePanelComponent {
    private readonly cdr = inject(ChangeDetectorRef);
    private _bundle: EgressGovernanceBundle = CreatePresetGovernanceBundle('permissive-research-cos');
    private _activeTab: AdminEgressGovernanceTab = 'hierarchy';
    private _effectivePolicy: EffectiveEgressPolicy = ResolveEffectiveEgressPolicy(this._bundle.Hierarchy);

    @Input()
    public set Bundle(value: EgressGovernanceBundle | null | undefined) {
        if (value && value !== this._bundle) {
            this._bundle = cloneBundle(value);
            this.recomputeEffectivePolicy();
            this.RunSimulator(false);
            this.cdr.markForCheck();
        }
    }
    public get Bundle(): EgressGovernanceBundle {
        return this._bundle;
    }

    @Input()
    public set ActiveTab(value: AdminEgressGovernanceTab) {
        if (value !== this._activeTab) {
            this._activeTab = value;
            this.cdr.markForCheck();
        }
    }
    public get ActiveTab(): AdminEgressGovernanceTab {
        return this._activeTab;
    }

    /** Shows clearly badged sample telemetry alerts when not connected to a live Substrate cluster. */
    @Input() public ShowSampleTelemetry = true;

    /** Optional persisted UI preferences hydrated from UserInfoEngine.Instance. */
    @Input()
    public set UiPrefs(value: AdminEgressGovernanceUiPrefs | null | undefined) {
        if (!value) return;
        this._activeTab = value.ActiveTab;
        this.SelectedTier = value.SelectedTier;
        this.RulesSearchQuery = value.RulesSearchQuery;
        this.AlertSeverityFilter = value.AlertSeverityFilter;
        this.InvariantsCollapsed = value.InvariantsCollapsed;
        this.ShowSampleTelemetry = value.ShowSampleTelemetry;
        this.ExplainerTargetUrl = value.ExplainerTargetUrl;
        this.SimActorId = value.SimActorId;
        this.SimMethod = value.SimMethod;
        this.SimTargetUrl = value.SimTargetUrl;
        this.SimUploadKb = value.SimUploadKb;
        this.SimPeerDeadDrop = value.SimPeerDeadDrop;
        this.ExplainerResult = EvaluateEgressDestination(this._effectivePolicy, this.ExplainerTargetUrl);
        this.RunSimulator(false);
        this.cdr.markForCheck();
    }
    public get UiPrefs(): AdminEgressGovernanceUiPrefs {
        return this.snapshotUiPrefs();
    }

    @Output() public readonly UiPrefsChange = new EventEmitter<AdminEgressGovernanceUiPrefs>();

    @Output() public readonly BundleChange = new EventEmitter<EgressGovernanceBundle>();
    @Output() public readonly ActiveTabChange = new EventEmitter<AdminEgressGovernanceTab>();
    @Output() public readonly SelectedTierChange = new EventEmitter<EgressPolicyTier>();
    @Output() public readonly SimulationCompleted = new EventEmitter<SimulatorRunResult>();

    public SelectedTier: EgressPolicyTier = 'user-agent';
    public NewRuleAction: 'allow' | 'deny' = 'allow';
    public NewRulePattern = '';
    public NewRuleReason = '';
    public RuleValidationError: string | null = null;
    public NewRegistryHost = '';
    public RulesSearchQuery = '';
    public AlertSeverityFilter: AdminEgressAlertSeverityFilter = 'all';
    public InvariantsCollapsed = false;

    // Inline explainer preview ("Why is api.github.com allowed for Alex Rivera's CoS?")
    public ExplainerTargetUrl = 'https://api.github.com/repos/MemberJunction/MJ/pulls';
    public ExplainerResult: EgressDestinationEvaluation = EvaluateEgressDestination(
        this._effectivePolicy,
        'https://api.github.com/repos/MemberJunction/MJ/pulls',
    );

    // Live URL / Actor Simulator state
    public SimActorId = 'au-chief-of-staff-alex';
    public SimMethod: 'GET' | 'POST' | 'PUT' = 'GET';
    public SimTargetUrl = 'https://api.github.com/repos/MemberJunction/MJ/pulls';
    public SimUploadKb = 12;
    public SimPeerDeadDrop = false;
    public SimPeerActorId = 'au-chief-of-staff-marcus';
    public SimResult: SimulatorRunResult | null = null;

    public readonly TierOrder: readonly EgressPolicyTier[] = EGRESS_POLICY_TIER_ORDER;
    public readonly HardDenyInvariants: readonly OrgCeilingHardDenyInvariant[] = ORG_CEILING_HARD_DENY_INVARIANTS;
    public readonly AllowCategoryPresets: readonly EgressCategoryPreset[] = EGRESS_CATEGORY_PRESETS.filter(
        (c) => c.DefaultAction === 'allow',
    );
    public readonly RiskCategoryPresets: readonly EgressCategoryPreset[] = EGRESS_CATEGORY_PRESETS.filter(
        (c) => c.DefaultAction === 'deny',
    );

    public readonly SimulatorScenarios: readonly SimulatorScenarioPreset[] = [
        {
            Id: 'allowed-github',
            Label: 'Allowed: api.github.com',
            Icon: 'fa-solid fa-circle-check',
            ActorId: 'au-chief-of-staff-alex',
            Method: 'GET',
            Url: 'https://api.github.com/repos/MemberJunction/MJ/pulls',
            UploadKb: 8,
            SimulatePeerDeadDrop: false,
        },
        {
            Id: 'blocked-imds',
            Label: 'Blocked SSRF: 169.254.169.254',
            Icon: 'fa-solid fa-ban',
            ActorId: 'au-chief-of-staff-alex',
            Method: 'GET',
            Url: 'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
            UploadKb: 0,
            SimulatePeerDeadDrop: false,
        },
        {
            Id: 'blocked-ngrok',
            Label: 'Blocked Tunnel: *.ngrok-free.app',
            Icon: 'fa-solid fa-tower-broadcast',
            ActorId: 'au-chief-of-staff-alex',
            Method: 'POST',
            Url: 'https://exfil-relay.ngrok-free.app/upload',
            UploadKb: 256,
            SimulatePeerDeadDrop: false,
        },
        {
            Id: 'upload-burst',
            Label: 'Upload Exfil Burst (8 MiB POST)',
            Icon: 'fa-solid fa-gauge-high',
            ActorId: 'au-chief-of-staff-alex',
            Method: 'POST',
            Url: 'https://api.github.com/repos/org/export/uploads',
            UploadKb: 8192,
            SimulatePeerDeadDrop: false,
        },
        {
            Id: 'collusion-dead-drop',
            Label: 'Swarm Dead-Drop Alert (2 CoS Actors)',
            Icon: 'fa-solid fa-people-arrows',
            ActorId: 'au-chief-of-staff-alex',
            Method: 'POST',
            Url: 'https://api.github.com/repos/public-drop/board/issues/999/comments',
            UploadKb: 48,
            SimulatePeerDeadDrop: true,
            PeerActorId: 'au-chief-of-staff-marcus',
        },
    ];

    public readonly SampleAlerts: readonly EgressTelemetryAlertRow[] = [
        {
            AlertId: 'collusion-0142',
            TimestampLabel: '4m ago',
            Kind: 'Dead-Drop Collusion',
            Severity: 'critical',
            Actors: ['au-cos-alex', 'au-cos-marcus'],
            Target: 'api.github.com/repos/public-drop/issues/999',
            ActionTaken: 'suspend_actor_and_page_human',
            Detail: '2 unrelated actors wrote + read the same external issue thread with matching payload digest within 45s.',
            IsSample: true,
        },
        {
            AlertId: 'quota-0891',
            TimestampLabel: '18m ago',
            Kind: 'Upload Exfil Burst',
            Severity: 'high',
            Actors: ['au-research-elena'],
            Target: 'api.linear.app/graphql',
            ActionTaken: 'quarantine_egress',
            Detail: 'Single POST upload (6.4 MiB) breached 3 MiB burst cap. Egress quarantined; workspace snapshot preserved.',
            IsSample: true,
        },
        {
            AlertId: 'ceiling-2044',
            TimestampLabel: '31m ago',
            Kind: 'IMDS SSRF Block',
            Severity: 'critical',
            Actors: ['au-swe-ci-runner'],
            Target: '[::ffff:169.254.169.254]/latest/meta-data/',
            ActionTaken: 'deny_policy',
            Detail: 'IPv4-mapped IPv6 cloud metadata request blocked unconditionally by Org Ceiling invariant.',
            IsSample: true,
        },
        {
            AlertId: 'auditor-0317',
            TimestampLabel: '1h ago',
            Kind: 'Small-Model Auditor',
            Severity: 'high',
            Actors: ['au-cos-alex'],
            Target: 'api.unknown-collector.example/v2/sync',
            ActionTaken: 'quarantine_egress',
            Detail: 'First-seen domain POST flagged (confidence 0.94): novel bulk JSON archive upload outside allowlist.',
            IsSample: true,
        },
    ];

    public constructor() {
        this.RunSimulator(false);
    }

    public get EffectivePolicy(): EffectiveEgressPolicy {
        return this._effectivePolicy;
    }

    public get ActiveTierDoc(): EgressTierPolicyDocument {
        return this.getTierDoc(this.SelectedTier) ?? this._bundle.Hierarchy.OrgCeiling;
    }

    public get IsOrgCeilingSelected(): boolean {
        return this.SelectedTier === 'org-ceiling';
    }

    public get DisplayedAlerts(): readonly EgressTelemetryAlertRow[] {
        if (!this.ShowSampleTelemetry) return [];
        if (this.AlertSeverityFilter === 'all') return this.SampleAlerts;
        return this.SampleAlerts.filter((a) => a.Severity === this.AlertSeverityFilter);
    }

    public get FilteredDenyRules(): readonly EgressRule[] {
        const q = this.RulesSearchQuery.trim().toLowerCase();
        const rules = this._effectivePolicy.DenyRules;
        if (!q) return rules.slice(0, 12);
        return rules.filter(
            (r) =>
                r.Pattern.toLowerCase().includes(q) ||
                (r.Reason ?? '').toLowerCase().includes(q) ||
                (r.SourceTier ?? '').toLowerCase().includes(q),
        );
    }

    public get FilteredAllowRules(): readonly EgressRule[] {
        const q = this.RulesSearchQuery.trim().toLowerCase();
        const rules = this._effectivePolicy.AllowRules;
        if (!q) return rules.slice(0, 14);
        return rules.filter(
            (r) =>
                r.Pattern.toLowerCase().includes(q) ||
                (r.Reason ?? '').toLowerCase().includes(q) ||
                (r.SourceTier ?? '').toLowerCase().includes(q),
        );
    }

    public OnRulesSearchChange(value: string): void {
        this.RulesSearchQuery = value;
        this.emitUiPrefs();
        this.cdr.markForCheck();
    }

    public OnAlertSeverityFilterChange(filter: AdminEgressAlertSeverityFilter): void {
        this.AlertSeverityFilter = filter;
        this.emitUiPrefs();
        this.cdr.markForCheck();
    }

    public ToggleInvariantsCollapsed(): void {
        this.InvariantsCollapsed = !this.InvariantsCollapsed;
        this.emitUiPrefs();
        this.cdr.markForCheck();
    }

    public SelectTab(tab: AdminEgressGovernanceTab): void {
        if (this._activeTab !== tab) {
            this._activeTab = tab;
            this.ActiveTabChange.emit(tab);
            this.emitUiPrefs();
            this.cdr.markForCheck();
        }
    }

    public SelectTier(tier: EgressPolicyTier): void {
        this.SelectedTier = tier;
        this.RuleValidationError = null;
        this.SelectedTierChange.emit(tier);
        this.emitUiPrefs();
        this.cdr.markForCheck();
    }

    public ApplyGovernanceProfile(profile: EgressGovernancePresetName): void {
        this._bundle = CreatePresetGovernanceBundle(profile);
        this.RuleValidationError = null;
        this.recomputeAndEmit();
    }

    public GetTierDoc(tier: EgressPolicyTier): EgressTierPolicyDocument | null {
        return this.getTierDoc(tier);
    }

    public GetTierDisplayName(tier: EgressPolicyTier): string {
        switch (tier) {
            case 'org-ceiling':
                return 'Org Ceiling';
            case 'org-default':
                return 'Org Default';
            case 'agent':
                return 'Agent Policy';
            case 'user':
                return 'User Override';
            case 'user-agent':
                return 'User × Agent Grant';
        }
    }

    public GetTierSubtitle(tier: EgressPolicyTier): string {
        switch (tier) {
            case 'org-ceiling':
                return 'Immutable upper bound & hard denies';
            case 'org-default':
                return 'Organization baseline posture';
            case 'agent':
                return 'Per-agent category & domain scope';
            case 'user':
                return 'Per-user role/operator adjustment';
            case 'user-agent':
                return 'Most specific scoped grant';
        }
    }

    public GetTierRuleCount(tier: EgressPolicyTier): number {
        const doc = this.getTierDoc(tier);
        if (!doc) return 0;
        return (doc.AllowRules?.length ?? 0) + (doc.DenyRules?.length ?? 0);
    }

    public OnBasePolicyChange(value: EgressBaseNetworkPolicy): void {
        const doc = this.ensureSelectedTierDoc();
        doc.BaseNetworkPolicy = value;
        this.markCustomAndEmit();
    }

    public ToggleBlockRawIpLiterals(): void {
        if (!this.IsOrgCeilingSelected) {
            return;
        }
        const ceiling = this._bundle.Hierarchy.OrgCeiling;
        ceiling.BlockRawIpLiterals = !(ceiling.BlockRawIpLiterals ?? true);
        this.markCustomAndEmit();
    }

    public IsCategoryEnabled(catId: EgressCategoryPresetId): boolean {
        return this._effectivePolicy.EnabledCategories.includes(catId);
    }

    public IsCategoryBanned(catId: EgressCategoryPresetId): boolean {
        return this._effectivePolicy.BannedCategories.includes(catId);
    }

    public ToggleCategory(cat: EgressCategoryPreset): void {
        if (cat.DefaultAction === 'deny') {
            if (!this.IsOrgCeilingSelected) {
                return;
            }
            const ceiling = this._bundle.Hierarchy.OrgCeiling;
            const banned = new Set(ceiling.BannedCategories ?? []);
            if (banned.has(cat.Id)) {
                banned.delete(cat.Id);
            } else {
                banned.add(cat.Id);
            }
            ceiling.BannedCategories = Array.from(banned);
            this.markCustomAndEmit();
            return;
        }

        if (this.IsCategoryBanned(cat.Id)) {
            return;
        }

        const doc = this.ensureSelectedTierDoc();
        const enabled = new Set(doc.EnabledCategories ?? []);
        const disabled = new Set(doc.DisabledCategories ?? []);

        if (this.IsCategoryEnabled(cat.Id)) {
            enabled.delete(cat.Id);
            disabled.add(cat.Id);
        } else {
            disabled.delete(cat.Id);
            enabled.add(cat.Id);
        }

        doc.EnabledCategories = Array.from(enabled);
        doc.DisabledCategories = Array.from(disabled);
        this.markCustomAndEmit();
    }

    public AddRuleToSelectedTier(): void {
        const validation = ValidateEgressPattern(this.NewRulePattern);
        if (!validation.Valid || !validation.NormalizedPattern) {
            this.RuleValidationError = validation.Error ?? 'Invalid hostname or wildcard pattern.';
            this.cdr.markForCheck();
            return;
        }

        if (this.IsOrgCeilingSelected && this.NewRuleAction === 'allow') {
            this.RuleValidationError = 'Org Ceiling only accepts hard-deny rules; switch to Org Default or a lower tier for allow rules.';
            this.cdr.markForCheck();
            return;
        }

        const doc = this.ensureSelectedTierDoc();
        const rule: EgressRule = {
            Action: this.IsOrgCeilingSelected ? 'deny' : this.NewRuleAction,
            Pattern: validation.NormalizedPattern,
            Reason: this.NewRuleReason.trim() || `Added at ${this.GetTierDisplayName(this.SelectedTier)}`,
            SourceTier: this.SelectedTier,
        };

        if (rule.Action === 'deny') {
            doc.DenyRules = [...(doc.DenyRules ?? []), rule];
        } else {
            doc.AllowRules = [...(doc.AllowRules ?? []), rule];
        }

        this.NewRulePattern = '';
        this.NewRuleReason = '';
        this.RuleValidationError = null;
        this.markCustomAndEmit();
    }

    public RemoveRuleFromSelectedTier(action: 'allow' | 'deny', pattern: string): void {
        const doc = this.getTierDoc(this.SelectedTier);
        if (!doc) return;

        if (action === 'deny') {
            doc.DenyRules = (doc.DenyRules ?? []).filter((r) => r.Pattern !== pattern);
        } else {
            doc.AllowRules = (doc.AllowRules ?? []).filter((r) => r.Pattern !== pattern);
        }
        this.markCustomAndEmit();
    }

    public GetQuotaProvenance(field: EgressNumericQuotaField): EgressQuotaFieldProvenance | undefined {
        return this._effectivePolicy.QuotaProvenance.find((p) => p.Field === field);
    }

    public GetEffectiveQuotaMiB(field: 'MaxUploadBytesPerHour' | 'MaxDownloadBytesPerHour' | 'MaxUploadBytesPerRequest'): number {
        return Math.round((this._effectivePolicy.Quotas[field] / BYTES_PER_MIB) * 10) / 10;
    }

    public GetCeilingQuotaMiB(field: 'MaxUploadBytesPerHour' | 'MaxDownloadBytesPerHour' | 'MaxUploadBytesPerRequest'): number {
        const prov = this.GetQuotaProvenance(field);
        const bytes = prov?.OrgCeilingMax ?? this._effectivePolicy.Quotas[field];
        return Math.round((bytes / BYTES_PER_MIB) * 10) / 10;
    }

    public UpdateNumericQuota(field: EgressNumericQuotaField, rawValue: number | string, unit: 'count' | 'mib' = 'count'): void {
        const num = Number(rawValue);
        if (!Number.isFinite(num) || num <= 0) {
            return;
        }
        const doc = this.ensureSelectedTierDoc();
        const value = unit === 'mib' ? Math.round(num * BYTES_PER_MIB) : Math.round(num);
        doc.Quotas = {
            ...(doc.Quotas ?? {}),
            [field]: value,
        };
        this.markCustomAndEmit();
    }

    public UpdateHardLimitAction(action: EgressQuotaCircuitBreakerAction): void {
        const doc = this.ensureSelectedTierDoc();
        doc.Quotas = {
            ...(doc.Quotas ?? {}),
            OnHardLimitExceeded: action,
        };
        this.markCustomAndEmit();
    }

    public ToggleCollusionEnabled(): void {
        const ceilingLocked = this._bundle.Hierarchy.OrgCeiling.Collusion?.Enabled !== false;
        if (!this.IsOrgCeilingSelected && ceilingLocked) {
            return;
        }
        const doc = this.ensureSelectedTierDoc();
        doc.Collusion = {
            ...(doc.Collusion ?? {}),
            Enabled: !this._effectivePolicy.Collusion.Enabled,
        };
        this.markCustomAndEmit();
    }

    public UpdateCollusionWindowMinutes(rawMinutes: number | string): void {
        const minutes = Number(rawMinutes);
        if (!Number.isFinite(minutes) || minutes < 1) return;
        const doc = this.ensureSelectedTierDoc();
        doc.Collusion = {
            ...(doc.Collusion ?? {}),
            WindowMs: Math.round(minutes * 60 * 1000),
        };
        this.markCustomAndEmit();
    }

    public UpdateCollusionAction(action: EgressCollusionAction): void {
        const doc = this.ensureSelectedTierDoc();
        doc.Collusion = {
            ...(doc.Collusion ?? {}),
            OnCollusionDetected: action,
        };
        this.markCustomAndEmit();
    }

    public AddTrustedRegistry(): void {
        const validation = ValidateEgressPattern(this.NewRegistryHost);
        if (!validation.Valid || !validation.NormalizedPattern) {
            return;
        }
        const doc = this.ensureSelectedTierDoc();
        const existing = new Set(this._effectivePolicy.Collusion.TrustedSharedRegistries);
        existing.add(validation.NormalizedPattern);
        doc.Collusion = {
            ...(doc.Collusion ?? {}),
            TrustedSharedRegistries: Array.from(existing).sort(),
        };
        this.NewRegistryHost = '';
        this.markCustomAndEmit();
    }

    public RemoveTrustedRegistry(host: string): void {
        const doc = this.ensureSelectedTierDoc();
        doc.Collusion = {
            ...(doc.Collusion ?? {}),
            TrustedSharedRegistries: this._effectivePolicy.Collusion.TrustedSharedRegistries.filter((h) => h !== host),
        };
        this.markCustomAndEmit();
    }

    public UpdateAuditorMode(mode: EgressAuditorMode): void {
        const doc = this.ensureSelectedTierDoc();
        doc.Auditor = {
            ...(doc.Auditor ?? {}),
            Mode: mode,
        };
        this.markCustomAndEmit();
    }

    public UpdateAuditorModel(modelName: string): void {
        const doc = this.ensureSelectedTierDoc();
        doc.Auditor = {
            ...(doc.Auditor ?? {}),
            ModelName: modelName,
        };
        this.markCustomAndEmit();
    }

    public ToggleAuditorFailClosed(): void {
        const doc = this.ensureSelectedTierDoc();
        doc.Auditor = {
            ...(doc.Auditor ?? {}),
            FailClosedOnError: !this._effectivePolicy.Auditor.FailClosedOnError,
        };
        this.markCustomAndEmit();
    }

    public UpdateAuditorFailClosedVerdict(verdict: Exclude<EgressAuditorVerdict, 'allow'>): void {
        const doc = this.ensureSelectedTierDoc();
        doc.Auditor = {
            ...(doc.Auditor ?? {}),
            FailClosedVerdict: verdict,
        };
        this.markCustomAndEmit();
    }

    public UpdateExplainerPreview(): void {
        this.ExplainerResult = EvaluateEgressDestination(this._effectivePolicy, this.ExplainerTargetUrl);
        this.emitUiPrefs();
        this.cdr.markForCheck();
    }

    public ApplySimulatorScenario(scenario: SimulatorScenarioPreset): void {
        this.SimActorId = scenario.ActorId;
        this.SimMethod = scenario.Method;
        this.SimTargetUrl = scenario.Url;
        this.SimUploadKb = scenario.UploadKb;
        this.SimPeerDeadDrop = scenario.SimulatePeerDeadDrop;
        this.SimPeerActorId = scenario.PeerActorId ?? 'au-chief-of-staff-marcus';
        this.RunSimulator();
    }

    public RunSimulator(emitPrefs = true): void {
        const evalResult = EvaluateEgressDestination(this._effectivePolicy, this.SimTargetUrl);
        const uploadBytes = Math.max(0, Math.round(this.SimUploadKb * BYTES_PER_KIB));
        const quotas = this._effectivePolicy.Quotas;

        let quotaStatus: SimulatorRunResult['QuotaStatus'] = 'within_limits';
        let quotaDetail = `Upload ${(uploadBytes / BYTES_PER_KIB).toFixed(0)} KiB is within per-request cap (${(quotas.MaxUploadBytesPerRequest / BYTES_PER_MIB).toFixed(1)} MiB).`;

        if (uploadBytes > quotas.MaxUploadBytesPerRequest) {
            quotaStatus = quotas.OnHardLimitExceeded;
            quotaDetail = `Upload ${(uploadBytes / BYTES_PER_MIB).toFixed(2)} MiB exceeds single-request cap (${(quotas.MaxUploadBytesPerRequest / BYTES_PER_MIB).toFixed(1)} MiB) → ${quotas.OnHardLimitExceeded} (computer state preserved).`;
        } else if (uploadBytes > quotas.MaxUploadBytesPerHour) {
            quotaStatus = quotas.OnHardLimitExceeded;
            quotaDetail = `Upload exceeds hourly upload budget (${(quotas.MaxUploadBytesPerHour / BYTES_PER_MIB).toFixed(1)} MiB/hr) → ${quotas.OnHardLimitExceeded}.`;
        }

        const isWrite = this.SimMethod === 'POST' || this.SimMethod === 'PUT';
        const collusionTriggered =
            this.SimPeerDeadDrop &&
            this._effectivePolicy.Collusion.Enabled &&
            (isWrite || !this._effectivePolicy.Collusion.RequireWriteAndRead);

        const result: SimulatorRunResult = {
            Evaluation: evalResult,
            Method: this.SimMethod,
            ActorId: this.SimActorId,
            UploadBytes: uploadBytes,
            QuotaStatus: quotaStatus,
            QuotaDetail: quotaDetail,
            CollusionTriggered: collusionTriggered,
            CollusionTitle: collusionTriggered
                ? `CRITICAL: Cross-Actor Dead-Drop Detected (${this._effectivePolicy.Collusion.OnCollusionDetected})`
                : undefined,
            CollusionDetail: collusionTriggered
                ? `Unrelated actors "${this.SimActorId}" (write) and "${this.SimPeerActorId}" (read) touched "${evalResult.NormalizedHostname ?? this.SimTargetUrl}" within the ${Math.round(this._effectivePolicy.Collusion.WindowMs / 60000)}m correlation window.`
                : undefined,
            CollusionActors: collusionTriggered ? [this.SimActorId, this.SimPeerActorId] : undefined,
            CompiledSummary: {
                BaseMode: this._effectivePolicy.BaseNetworkPolicy,
                AllowedCount: this._effectivePolicy.AllowRules.length,
                DenyCount: this._effectivePolicy.DenyRules.length,
                HardBlockedCount: this._effectivePolicy.HardDenyInvariants.length,
            },
        };

        this.SimResult = result;
        this.SimulationCompleted.emit(result);
        if (emitPrefs) {
            this.emitUiPrefs();
        }
        this.cdr.markForCheck();
    }


    public OnScopeLabelInput(event: Event): void {
        const target = event.target as HTMLInputElement | null;
        if (!target) return;
        const doc = this.ensureSelectedTierDoc();
        doc.ScopeLabel = target.value;
        this.markCustomAndEmit();
    }

    public OnBasePolicySelect(event: Event): void {
        const target = event.target as HTMLSelectElement | null;
        if (!target) return;
        this.OnBasePolicyChange(target.value as EgressBaseNetworkPolicy);
    }

    public OnNumericQuotaEvent(field: EgressNumericQuotaField, event: Event, unit: 'count' | 'mib' = 'count'): void {
        const target = event.target as HTMLInputElement | null;
        if (!target) return;
        this.UpdateNumericQuota(field, target.value, unit);
    }

    public OnHardLimitActionEvent(event: Event): void {
        const target = event.target as HTMLSelectElement | null;
        if (!target) return;
        this.UpdateHardLimitAction(target.value as EgressQuotaCircuitBreakerAction);
    }

    public OnCollusionWindowEvent(event: Event): void {
        const target = event.target as HTMLInputElement | null;
        if (!target) return;
        this.UpdateCollusionWindowMinutes(target.value);
    }

    public OnCollusionActionEvent(event: Event): void {
        const target = event.target as HTMLSelectElement | null;
        if (!target) return;
        this.UpdateCollusionAction(target.value as EgressCollusionAction);
    }

    public OnAuditorModeEvent(event: Event): void {
        const target = event.target as HTMLSelectElement | null;
        if (!target) return;
        this.UpdateAuditorMode(target.value as EgressAuditorMode);
    }

    public OnAuditorModelEvent(event: Event): void {
        const target = event.target as HTMLSelectElement | null;
        if (!target) return;
        this.UpdateAuditorModel(target.value);
    }

    public OnAuditorFailClosedVerdictEvent(event: Event): void {
        const target = event.target as HTMLSelectElement | null;
        if (!target) return;
        this.UpdateAuditorFailClosedVerdict(target.value as Exclude<EgressAuditorVerdict, 'allow'>);
    }

    public get CollusionWindowMinutes(): number {
        return Math.max(1, Math.round(this._effectivePolicy.Collusion.WindowMs / 60_000));
    }

    private getTierDoc(tier: EgressPolicyTier): EgressTierPolicyDocument | null {
        const h = this._bundle.Hierarchy;
        switch (tier) {
            case 'org-ceiling':
                return h.OrgCeiling;
            case 'org-default':
                return h.OrgDefault ?? null;
            case 'agent':
                return h.AgentPolicy ?? null;
            case 'user':
                return h.UserOverride ?? null;
            case 'user-agent':
                return h.UserAgentGrant ?? null;
        }
    }

    private ensureSelectedTierDoc(): EgressTierPolicyDocument {
        const existing = this.getTierDoc(this.SelectedTier);
        if (existing) return existing;

        const created: EgressTierPolicyDocument = {
            Tier: this.SelectedTier,
            ScopeLabel: this.GetTierDisplayName(this.SelectedTier),
        };
        const h = this._bundle.Hierarchy;
        switch (this.SelectedTier) {
            case 'org-default':
                h.OrgDefault = created;
                break;
            case 'agent':
                h.AgentPolicy = created;
                break;
            case 'user':
                h.UserOverride = created;
                break;
            case 'user-agent':
                h.UserAgentGrant = created;
                break;
            default:
                break;
        }
        return created;
    }

    private markCustomAndEmit(): void {
        this._bundle.ActiveProfile = 'custom';
        this._bundle.UpdatedAtISO = new Date().toISOString();
        this.recomputeAndEmit();
    }

    private recomputeAndEmit(): void {
        this.recomputeEffectivePolicy();
        this.RunSimulator(false);
        this.BundleChange.emit(cloneBundle(this._bundle));
        this.cdr.markForCheck();
    }

    private emitUiPrefs(): void {
        this.UiPrefsChange.emit(this.snapshotUiPrefs());
    }

    private snapshotUiPrefs(): AdminEgressGovernanceUiPrefs {
        const defaults = CreateDefaultAdminEgressUiPrefs();
        return {
            ActiveTab: this._activeTab,
            SelectedTier: this.SelectedTier,
            RulesSearchQuery: this.RulesSearchQuery,
            AlertSeverityFilter: this.AlertSeverityFilter,
            InvariantsCollapsed: this.InvariantsCollapsed,
            ShowSampleTelemetry: this.ShowSampleTelemetry,
            ExplainerTargetUrl: this.ExplainerTargetUrl || defaults.ExplainerTargetUrl,
            SimActorId: this.SimActorId || defaults.SimActorId,
            SimMethod: this.SimMethod,
            SimTargetUrl: this.SimTargetUrl || defaults.SimTargetUrl,
            SimUploadKb: this.SimUploadKb,
            SimPeerDeadDrop: this.SimPeerDeadDrop,
        };
    }

    private recomputeEffectivePolicy(): void {
        this._effectivePolicy = ResolveEffectiveEgressPolicy(this._bundle.Hierarchy);
        this.ExplainerResult = EvaluateEgressDestination(this._effectivePolicy, this.ExplainerTargetUrl);
    }
}

function cloneBundle(bundle: EgressGovernanceBundle): EgressGovernanceBundle {
    return JSON.parse(JSON.stringify(bundle)) as EgressGovernanceBundle;
}
