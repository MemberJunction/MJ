import '@angular/compiler';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TestBed } from '@angular/core/testing';
import { EMPTY } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
    CreatePresetGovernanceBundle,
    EGRESS_GOVERNANCE_SETTINGS_KEY,
    ResolveEffectiveEgressPolicy,
    SerializeEgressGovernanceBundle,
} from '@memberjunction/ai-core-plus';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { NavigationService } from '@memberjunction/ng-shared';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { query, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { AdminSystemDevComponent } from '../Admin/admin-system-dev.component';
import { HealthObservatoryService } from '../HealthObservatory/services/health-observatory.service';
import {
    BuildAdminEgressGovernanceAgentContext,
    IsValidAdminEgressGovernanceTab,
} from './admin-egress-governance-agent-context';
import { AdminEgressGovernancePanelComponent } from './admin-egress-governance-panel.component';
import { AdminEgressGovernanceResourceComponent } from './admin-egress-governance-resource.component';
import {
    CreateDefaultAdminEgressUiPrefs,
    EGRESS_GOVERNANCE_UI_PREFS_KEY,
    ParseAdminEgressUiPrefs,
    SerializeAdminEgressUiPrefs,
} from './admin-egress-governance-ui-prefs';

function makeNavStub() {
    return {
        QueryParamChanged$: EMPTY,
        SetAgentContext: vi.fn(),
        SetAgentClientTools: vi.fn(),
        UpdateTabQueryParams: vi.fn(),
        UpdateActiveTabQueryParams: vi.fn(),
        ObserveTabQueryParams: () => EMPTY,
        IsTabShowingResource: vi.fn(() => true),
    };
}

describe('AdminEgressGovernancePanelComponent (DOM)', () => {
    it('renders the 5-tier hierarchy chain with Org Ceiling locked and live effective-policy explainer', async () => {
        const fixture = await renderComponentFixture(AdminEgressGovernancePanelComponent, {
            imports: [CommonModule, FormsModule],
        });
        const component = fixture.componentInstance;
        fixture.detectChanges();

        expect(query(fixture, '[data-testid="tier-card-org-ceiling"]')?.textContent).toContain('LOCKED');
        expect(query(fixture, '[data-testid="tier-card-org-default"]')).toBeTruthy();
        expect(query(fixture, '[data-testid="tier-card-agent"]')).toBeTruthy();
        expect(query(fixture, '[data-testid="tier-card-user"]')).toBeTruthy();
        expect(query(fixture, '[data-testid="tier-card-user-agent"]')).toBeTruthy();

        const verdictBadge = query(fixture, '[data-testid="explainer-verdict-badge"]');
        expect(verdictBadge?.textContent?.trim()).toBe('ALLOWED');

        component.ExplainerTargetUrl = 'http://169.254.169.254/latest/meta-data/';
        component.UpdateExplainerPreview();
        fixture.detectChanges();
        expect(query(fixture, '[data-testid="explainer-verdict-badge"]')?.textContent?.trim()).toBe('DENIED');
        expect(component.ExplainerResult.BlockedByOrgCeiling).toBe(true);
    });

    it('renders locked Org Ceiling invariants, category toggles, and wildcard validation errors', async () => {
        const fixture = await renderComponentFixture(AdminEgressGovernancePanelComponent, {
            imports: [CommonModule, FormsModule],
        });
        const component = fixture.componentInstance;
        component.SelectTab('rules');
        fixture.detectChanges();

        expect(query(fixture, '[data-testid="invariant-imds-cloud-metadata"]')?.textContent).toContain('LOCKED');
        expect(query(fixture, '[data-testid="invariant-rfc1918-private-networks"]')?.textContent).toContain('LOCKED');
        expect(query(fixture, '[data-testid="invariant-direct-actor-mesh"]')?.textContent).toContain('LOCKED');

        component.NewRuleAction = 'allow';
        component.NewRulePattern = 'https://api.github.com/bad';
        component.AddRuleToSelectedTier();
        fixture.detectChanges();

        const errorBanner = query(fixture, '[data-testid="wildcard-validation-error"]');
        expect(errorBanner?.textContent).toContain('not a full URL');

        component.NewRulePattern = '*.docs.example.com';
        component.NewRuleReason = 'Partner docs';
        component.AddRuleToSelectedTier();
        fixture.detectChanges();

        expect(query(fixture, '[data-testid="wildcard-validation-error"]')).toBeNull();
        expect(component.EffectivePolicy.AllowRules.some((r) => r.Pattern === '*.docs.example.com')).toBe(true);

        const wasEnabled = component.IsCategoryEnabled('docs-reference');
        const preset = component.AllowCategoryPresets.find((c) => c.Id === 'docs-reference')!;
        component.ToggleCategory(preset);
        fixture.detectChanges();
        expect(component.IsCategoryEnabled('docs-reference')).toBe(!wasEnabled);
    });

    it('renders collusion alerts table and respects ShowSampleTelemetry empty state', async () => {
        const fixture = await renderComponentFixture(AdminEgressGovernancePanelComponent, {
            imports: [CommonModule, FormsModule],
        });
        const component = fixture.componentInstance;
        component.SelectTab('safety');
        fixture.detectChanges();

        expect(query(fixture, '[data-testid="sample-telemetry-badge"]')).toBeTruthy();
        const rows = queryAll(fixture, '[data-testid="collusion-alerts-table"] tbody tr');
        expect(rows.length).toBeGreaterThanOrEqual(4);

        fixture.componentRef.setInput('ShowSampleTelemetry', false);
        fixture.detectChanges();
        expect(query(fixture, '[data-testid="collusion-alerts-table"]')).toBeNull();
    });

    it('drives the Live Policy & Collusion Simulator across allowed, IMDS SSRF, upload burst, and dead-drop collusion scenarios', async () => {
        const fixture = await renderComponentFixture(AdminEgressGovernancePanelComponent, {
            imports: [CommonModule, FormsModule],
        });
        const component = fixture.componentInstance;
        component.SelectTab('simulator');
        fixture.detectChanges();

        const allowScenario = component.SimulatorScenarios.find((s) => s.Id === 'allowed-github')!;
        component.ApplySimulatorScenario(allowScenario);
        fixture.detectChanges();
        expect(query(fixture, '[data-testid="sim-verdict-banner"]')?.textContent).toContain('ALLOWED');
        expect(query(fixture, '[data-testid="sim-collusion-alert"]')).toBeNull();

        const imdsScenario = component.SimulatorScenarios.find((s) => s.Id === 'blocked-imds')!;
        component.ApplySimulatorScenario(imdsScenario);
        fixture.detectChanges();
        expect(query(fixture, '[data-testid="sim-verdict-banner"]')?.textContent).toContain('BLOCKED BY ORG CEILING');

        const burstScenario = component.SimulatorScenarios.find((s) => s.Id === 'upload-burst')!;
        component.ApplySimulatorScenario(burstScenario);
        fixture.detectChanges();
        expect(query(fixture, '[data-testid="sim-verdict-banner"]')?.textContent).toContain('QUARANTINE_EGRESS');

        const collusionScenario = component.SimulatorScenarios.find((s) => s.Id === 'collusion-dead-drop')!;
        component.ApplySimulatorScenario(collusionScenario);
        fixture.detectChanges();
        expect(query(fixture, '[data-testid="sim-collusion-alert"]')?.textContent).toContain('Cross-Actor Dead-Drop Detected');
    });

    it('applies turnkey governance recipes, enforces Org Ceiling quota clamping, and emits BundleChange', async () => {
        const fixture = await renderComponentFixture(AdminEgressGovernancePanelComponent, {
            imports: [CommonModule, FormsModule],
        });
        const component = fixture.componentInstance;
        const emitted: string[] = [];
        component.BundleChange.subscribe((b) => emitted.push(b.ActiveProfile));

        component.ApplyGovernanceProfile('strict-lockdown');
        expect(component.EffectivePolicy.BaseNetworkPolicy).toBe('mcp-only');
        expect(emitted).toContain('strict-lockdown');

        // Lower-tier quota request exceeding Org Ceiling cap gets clamped cleanly
        component.SelectTier('user-agent');
        component.UpdateNumericQuota('RequestsPerMinute', 999);
        fixture.detectChanges();
        expect(component.EffectivePolicy.Quotas.RequestsPerMinute).toBe(30);
        expect(component.GetQuotaProvenance('RequestsPerMinute')?.ClampedByOrgCeiling).toBe(true);
    });
});

describe('AdminEgressGovernanceResourceComponent & AdminSystemDev integration (DOM)', () => {
    it('wires Agent Egress & Safety section into AdminSystemDevComponent under Governance & Schema', async () => {
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            providers: [
                { provide: NavigationService, useValue: makeNavStub() },
                { provide: HealthObservatoryService, useValue: { RunHealthCheck: vi.fn(async () => null) } },
            ],
        });

        const fixture = await renderComponentFixture(AdminSystemDevComponent, {
            providers: [
                { provide: NavigationService, useValue: makeNavStub() },
                { provide: HealthObservatoryService, useValue: { RunHealthCheck: vi.fn(async () => null) } },
            ],
        });
        const section = fixture.componentInstance.Sections.find((s) => s.id === 'agent-egress-governance');
        expect(section).toBeDefined();
        expect(section?.group).toBe('Governance & Schema');
        expect(section?.label).toBe('Agent Egress & Safety');
        expect(section?.source).toEqual({ kind: 'resource', driverClass: 'AdminEgressGovernanceResource' });
    });

    it('persists policy JSON via UserInfoEngine and exposes strictly read-only agent context', async () => {
        const savedBundle = CreatePresetGovernanceBundle('developer-workstation');
        vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(SerializeEgressGovernanceBundle(savedBundle));
        const setSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSetting').mockResolvedValue(true);

        const navMock = makeNavStub();
        const fixture = await renderComponentFixture(AdminEgressGovernanceResourceComponent, {
            imports: [CommonModule, FormsModule, MJButtonDirective],
            declarations: [AdminEgressGovernancePanelComponent],
            providers: [{ provide: NavigationService, useValue: navMock }],
        });
        const component = fixture.componentInstance;
        fixture.detectChanges();

        expect(component.Bundle.ActiveProfile).toBe('developer-workstation');
        expect(navMock.SetAgentContext).toHaveBeenCalled();
        expect(navMock.SetAgentClientTools).toHaveBeenCalled();
        const registeredTools = navMock.SetAgentClientTools.mock.calls[0][1] as Array<{ Name: string }>;
        expect(registeredTools.map((t) => t.Name)).toEqual(['SwitchEgressGovernanceTab']);

        await component.SavePolicy();
        expect(setSpy).toHaveBeenCalledWith(EGRESS_GOVERNANCE_SETTINGS_KEY, expect.stringContaining('mj-egress-governance/v1'));
    });

    it('validates tab names and produces bounded agent context', () => {
        expect(IsValidAdminEgressGovernanceTab('hierarchy')).toBe(true);
        expect(IsValidAdminEgressGovernanceTab('simulator')).toBe(true);
        expect(IsValidAdminEgressGovernanceTab('drop-table')).toBe(false);

        const bundle = CreatePresetGovernanceBundle('permissive-research-cos');
        const ctx = BuildAdminEgressGovernanceAgentContext({
            ActiveTab: 'safety',
            SelectedTier: 'org-ceiling',
            ActiveProfile: bundle.ActiveProfile,
            HasUnsavedChanges: false,
            EffectivePolicy: ResolveEffectiveEgressPolicy(bundle.Hierarchy),
            RecentAlertCount: 4,
            LastSimulatedUrl: 'https://api.github.com',
            LastSimulatedDecision: 'allow',
        });
        expect(ctx['Surface']).toBe('AdminEgressGovernance');
        expect(ctx['CollusionGuardEnabled']).toBe(true);
        expect(ctx['AuditorFailClosed']).toBe(true);
    });
});

describe('UserInfoEngine UI preferences persistence (DOM)', () => {
    it('restores all persisted UI preferences from UserInfoEngine and saves updates debounced on change', async () => {
        const savedBundle = CreatePresetGovernanceBundle('permissive-research-cos');
        const savedPrefs = {
            ...CreateDefaultAdminEgressUiPrefs(),
            ActiveTab: 'safety' as const,
            SelectedTier: 'agent' as const,
            RulesSearchQuery: 'github',
            AlertSeverityFilter: 'critical' as const,
            InvariantsCollapsed: true,
            ExplainerTargetUrl: 'https://api.linear.app/graphql',
            SimTargetUrl: 'https://example.org/test',
            SimUploadKb: 256,
        };

        vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) => {
            if (key === EGRESS_GOVERNANCE_SETTINGS_KEY) return SerializeEgressGovernanceBundle(savedBundle);
            if (key === EGRESS_GOVERNANCE_UI_PREFS_KEY) return SerializeAdminEgressUiPrefs(savedPrefs);
            return undefined;
        });
        const debouncedSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockReturnValue(undefined);

        const fixture = await renderComponentFixture(AdminEgressGovernanceResourceComponent, {
            imports: [CommonModule, FormsModule, MJButtonDirective],
            declarations: [AdminEgressGovernancePanelComponent],
            providers: [{ provide: NavigationService, useValue: makeNavStub() }],
        });
        const component = fixture.componentInstance;
        fixture.detectChanges();

        // Restored from UserInfoEngine
        expect(component.ActiveTab).toBe('safety');
        expect(component.SelectedTier).toBe('agent');
        expect(component.UiPrefs.RulesSearchQuery).toBe('github');
        expect(component.UiPrefs.AlertSeverityFilter).toBe('critical');
        expect(component.UiPrefs.InvariantsCollapsed).toBe(true);
        expect(component.UiPrefs.SimUploadKb).toBe(256);

        // Critical severity filter narrows sample alerts table to only critical rows
        const rows = queryAll(fixture, '[data-testid="collusion-alerts-table"] tbody tr');
        expect(rows.length).toBe(2);

        // Changing tab & UI prefs persists via UserInfoEngine.Instance.SetSettingDebounced
        component.OnTabChange('rules');
        expect(debouncedSpy).toHaveBeenCalledWith(
            EGRESS_GOVERNANCE_UI_PREFS_KEY,
            expect.stringContaining('"ActiveTab":"rules"'),
        );

        component.OnUiPrefsChange({
            ...component.UiPrefs,
            RulesSearchQuery: 'ngrok',
            InvariantsCollapsed: false,
        });
        expect(debouncedSpy).toHaveBeenLastCalledWith(
            EGRESS_GOVERNANCE_UI_PREFS_KEY,
            expect.stringContaining('"RulesSearchQuery":"ngrok"'),
        );
    });

    it('falls back cleanly on corrupt or unknown UI preference JSON', () => {
        const fallback = ParseAdminEgressUiPrefs('{not valid json');
        expect(fallback.ActiveTab).toBe('hierarchy');
        expect(fallback.SelectedTier).toBe('user-agent');
        expect(fallback.AlertSeverityFilter).toBe('all');

        const sanitized = ParseAdminEgressUiPrefs(
            JSON.stringify({ ActiveTab: 'invalid-tab', SelectedTier: 'bogus', AlertSeverityFilter: 'noop', SimUploadKb: -5 }),
        );
        expect(sanitized.ActiveTab).toBe('hierarchy');
        expect(sanitized.SelectedTier).toBe('user-agent');
        expect(sanitized.AlertSeverityFilter).toBe('all');
        expect(sanitized.SimUploadKb).toBe(12);
    });
});
