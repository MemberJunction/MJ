import '@angular/compiler';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';
import type { IMetadataProvider } from '@memberjunction/core';
import type { MJAIAgentUserPolicyEntity } from '@memberjunction/core-entities';
import type { AgentUserPolicySettingsSchema } from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ChiefOfStaffGovernanceComponent } from '../ChiefOfStaff/chief-of-staff-governance.component';
import {
    BuildPolicyDraftFromEntity,
    CalculateChiefOfStaffMetrics,
    CreateDefaultPolicyDraft,
    HasVisibleChannelPolicyFields,
    HasVisibleGuardrailPolicyFields,
    IsStandardPolicyFieldVisible,
    type SelectableGovernanceAgent,
} from '../ChiefOfStaff/chief-of-staff-agent-context';

const AGENT_COS: SelectableGovernanceAgent = {
    ID: 'A0000000-0000-0000-0000-000000000001',
    Name: 'Chief of Staff',
};
const AGENT_JUAN: SelectableGovernanceAgent = {
    ID: 'A0000000-0000-0000-0000-000000000002',
    Name: 'Juan',
};

const COS_SCHEMA: AgentUserPolicySettingsSchema = {
    version: 1,
    settings: [
        {
            key: 'briefingTone',
            label: 'Briefing Style',
            description: 'Format for executive recaps',
            type: 'enum',
            defaultValue: 'ExecutiveBullets',
            group: 'Briefings & Communication',
            order: 1,
            options: [
                { value: 'Concise', label: 'Concise' },
                { value: 'ExecutiveBullets', label: 'Executive Bullets' },
                { value: 'Detailed', label: 'Detailed' },
            ],
        },
        {
            key: 'dailyBriefingMaxItems',
            label: 'Max Briefing Highlights',
            type: 'number',
            defaultValue: 5,
            min: 1,
            max: 15,
            step: 1,
            group: 'Briefings & Communication',
            order: 2,
        },
        {
            key: 'quietHoursRespect',
            label: 'Respect Quiet Hours',
            type: 'boolean',
            defaultValue: true,
            group: 'Focus & Escalation',
            order: 1,
        },
        {
            key: 'escalationNote',
            label: 'Escalation Guidance',
            type: 'string',
            defaultValue: '',
            placeholder: 'e.g., Board members',
            maxLength: 40,
            group: 'Focus & Escalation',
            order: 2,
        },
    ],
    standardDefaults: {
        RequireApprovalForFinancials: true,
        AutoApproveAmountThreshold: 150,
        PhoneChannelMode: 'Disabled',
    },
    hiddenStandardFields: ['PhoneChannelMode', 'AutoApproveAmountThreshold'],
};

interface GovernanceHarness {
    component: ChiefOfStaffGovernanceComponent;
    markForCheck: ReturnType<typeof vi.fn>;
}

function createHarness(
    policyEntity: MJAIAgentUserPolicyEntity | null,
    schema: AgentUserPolicySettingsSchema | null
): GovernanceHarness {
    const raw: object = Object.create(ChiefOfStaffGovernanceComponent.prototype) as object;
    const component = raw as ChiefOfStaffGovernanceComponent;
    const markForCheck = vi.fn();

    const internal = raw as Record<string, unknown>;
    internal['_loadGeneration'] = 0;
    internal['chiefOfStaffAgentId'] = AGENT_COS.ID;
    internal['destroy$'] = new Subject<void>();
    internal['cdr'] = { markForCheck, detectChanges: vi.fn() };
    internal['confirmService'] = null;
    internal['navigationService'] = {
        IsResourceDetached: () => false,
        SetAgentContext: vi.fn(),
        ResourceReattached$: new Subject<ChiefOfStaffGovernanceComponent>(),
    };
    internal['UpdateQueryParams'] = vi.fn();

    component.IsLoading = false;
    component.IsSavingPolicy = false;
    component.PolicyDirty = false;
    component.FeedbackBanner = null;
    component.SearchText = '';
    component.AvailableAgents = [AGENT_COS, AGENT_JUAN];
    component.SelectedAgentID = AGENT_JUAN.ID;
    component.SelectedAgentName = AGENT_JUAN.Name;
    component.PolicyEntity = policyEntity;
    component.DraftPolicy = BuildPolicyDraftFromEntity(policyEntity, AGENT_JUAN.Name, schema);
    component.PolicySettingValidationErrors = {};
    component.PolicyChannelRows = [];
    component.PolicyProjectRows = [];
    component.AccessibleProjects = [];
    component.DraftUntrustedSenders = { Email: 'Ignore', SMS: 'Ignore', Phone: 'Ignore' };
    component.DraftAllowInboxOrganization = false;
    component.Routines = [];
    component.Requests = [];
    component.Metrics = CalculateChiefOfStaffMetrics([], []);

    Object.defineProperty(component, 'aiEngine', {
        get: () =>
            ({
                GetEffectiveAgentUserPolicySettingsSchema: vi.fn(() => schema),
                Agents: [],
            }) as unknown as AIEngineBase,
        configurable: true,
    });

    Object.defineProperty(component, 'ProviderToUse', {
        get: () =>
            ({
                CurrentUser: { ID: 'U0000000-0000-0000-0000-000000000099' },
            }) as Partial<IMetadataProvider> as IMetadataProvider,
        configurable: true,
    });

    return { component, markForCheck };
}

describe('ChiefOfStaffGovernance — dynamic UserPolicySettingsSchema UI & persistence', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
            CreateSimpleNotification: vi.fn(),
        } as unknown as MJNotificationService);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('applies base-agent standardDefaults and schema setting defaults into PolicyDraft', () => {
        const draft = CreateDefaultPolicyDraft('Juan', COS_SCHEMA);
        expect(draft.AutoApproveAmountThreshold).toBe(150);
        expect(draft.PhoneChannelMode).toBe('Disabled');
        expect(draft.UserPolicySettings).toEqual({
            briefingTone: 'ExecutiveBullets',
            dailyBriefingMaxItems: 5,
            quietHoursRespect: true,
            escalationNote: '',
        });
    });

    it('respects hiddenStandardFields and collapses standard sections when all fields in a section are hidden', () => {
        expect(IsStandardPolicyFieldVisible(COS_SCHEMA, 'PhoneChannelMode')).toBe(false);
        expect(IsStandardPolicyFieldVisible(COS_SCHEMA, 'AutoApproveAmountThreshold')).toBe(false);
        expect(IsStandardPolicyFieldVisible(COS_SCHEMA, 'EmailChannelMode')).toBe(true);
        expect(IsStandardPolicyFieldVisible(null, 'PhoneChannelMode')).toBe(true);

        expect(HasVisibleChannelPolicyFields(COS_SCHEMA)).toBe(true);
        expect(HasVisibleGuardrailPolicyFields(COS_SCHEMA)).toBe(true);

        const allHiddenSchema: AgentUserPolicySettingsSchema = {
            settings: [],
            hiddenStandardFields: [
                'EmailChannelMode',
                'CalendarChannelMode',
                'PhoneChannelMode',
                'MessagingChannelMode',
                'RequireApprovalForExternalComms',
                'RequireApprovalForFinancials',
                'RequireApprovalForDestructiveActions',
                'AllowInterAgentCoordination',
                'AutoApproveAmountThreshold',
                'InstructionsOverride',
            ],
        };
        expect(HasVisibleChannelPolicyFields(allHiddenSchema)).toBe(false);
        expect(HasVisibleGuardrailPolicyFields(allHiddenSchema)).toBe(false);
    });

    it('groups schema settings, tracks customized badges/counts, and supports single/group/all Reset to defaults', () => {
        const { component } = createHarness(null, COS_SCHEMA);

        expect(component.HasAgentSpecificPolicySettings).toBe(true);
        expect(component.PolicySettingGroups.map((g) => g.GroupName)).toEqual([
            'Briefings & Communication',
            'Focus & Escalation',
        ]);
        expect(component.CustomizedPolicySettingCount).toBe(0);
        expect(component.IsStandardFieldVisible('PhoneChannelMode')).toBe(false);
        expect(component.IsStandardFieldVisible('EmailChannelMode')).toBe(true);

        component.SetAgentEnumSetting(COS_SCHEMA.settings[0], 'Concise');
        component.ToggleAgentBooleanSetting(COS_SCHEMA.settings[2]);
        expect(component.PolicyDirty).toBe(true);
        expect(component.CustomizedPolicySettingCount).toBe(2);
        expect(component.IsAgentSettingCustomized(COS_SCHEMA.settings[0])).toBe(true);
        expect(component.IsAgentSettingCustomized(COS_SCHEMA.settings[1])).toBe(false);

        // Single setting reset
        component.ResetAgentSettingToDefault(COS_SCHEMA.settings[0]);
        expect(component.DraftPolicy.UserPolicySettings.briefingTone).toBe('ExecutiveBullets');
        expect(component.CustomizedPolicySettingCount).toBe(1);

        // Re-customize both groups then reset one group
        component.DraftPolicy.UserPolicySettings.dailyBriefingMaxItems = 12;
        expect(component.CustomizedPolicySettingCount).toBe(2);
        component.ResetGroupSettingsToDefaults(component.PolicySettingGroups[0]);
        expect(component.DraftPolicy.UserPolicySettings.dailyBriefingMaxItems).toBe(5);
        expect(component.DraftPolicy.UserPolicySettings.quietHoursRespect).toBe(false);
        expect(component.CustomizedPolicySettingCount).toBe(1);

        // Reset all
        component.ResetAllAgentSettingsToDefaults();
        expect(component.DraftPolicy.UserPolicySettings.quietHoursRespect).toBe(true);
        expect(component.CustomizedPolicySettingCount).toBe(0);
    });

    it('blocks SavePolicy when agent-specific settings fail schema validation', async () => {
        const saveSpy = vi.fn(async () => true);
        const policyEntity = {
            ID: 'P-1',
            AgentID: AGENT_JUAN.ID,
            Settings: null,
            Save: saveSpy,
            LatestResult: null,
        } as unknown as MJAIAgentUserPolicyEntity;

        const { component } = createHarness(policyEntity, COS_SCHEMA);
        component.DraftPolicy.UserPolicySettings.dailyBriefingMaxItems = 99;
        component.DraftPolicy.UserPolicySettings.escalationNote = 'x'.repeat(50);

        await component.SaveGovernancePolicy();

        expect(saveSpy).not.toHaveBeenCalled();
        expect(component.PolicySettingValidationErrors['dailyBriefingMaxItems']).toBeTruthy();
        expect(component.PolicySettingValidationErrors['escalationNote']).toBeTruthy();
        expect(component.FeedbackBanner?.Type).toBe('error');
    });

    it('persists updated UserPolicySettings into entity.Settings while preserving unrelated keys', async () => {
        const saveSpy = vi.fn(async () => true);
        const policyEntity = {
            ID: 'P-1',
            AgentID: AGENT_JUAN.ID,
            Status: 'Active',
            AgentDisplayName: 'Juan',
            CoordinationMode: 'Coordinator',
            DefaultDataAccessMode: 'UserCeiling',
            EmailChannelMode: 'DraftOnly',
            CalendarChannelMode: 'ProposeWithApproval',
            PhoneChannelMode: 'Disabled',
            MessagingChannelMode: 'DraftOnly',
            RequireApprovalForExternalComms: true,
            RequireApprovalForFinancials: true,
            RequireApprovalForDestructiveActions: true,
            AllowInterAgentCoordination: true,
            AutoApproveAmountThreshold: 150,
            StandingInstructions: null,
            Settings: JSON.stringify({
                futureFeatureKey: { preserved: true },
                UserPolicySettings: {
                    briefingTone: 'ExecutiveBullets',
                    dailyBriefingMaxItems: 5,
                    quietHoursRespect: true,
                    escalationNote: '',
                },
            }),
            Save: saveSpy,
            LatestResult: null,
        } as unknown as MJAIAgentUserPolicyEntity;

        const { component } = createHarness(policyEntity, COS_SCHEMA);
        component.SetAgentEnumSetting(COS_SCHEMA.settings[0], 'Detailed');
        component.DraftPolicy.UserPolicySettings.dailyBriefingMaxItems = 8;
        component.ToggleAgentBooleanSetting(COS_SCHEMA.settings[2]);
        component.DraftPolicy.UserPolicySettings.escalationNote = 'Board members only';

        await component.SaveGovernancePolicy();

        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(component.PolicyDirty).toBe(false);
        expect(component.PolicySettingValidationErrors).toEqual({});
        const savedBag = JSON.parse(policyEntity.Settings!) as {
            futureFeatureKey?: { preserved: boolean };
            UserPolicySettings?: Record<string, unknown>;
        };
        expect(savedBag.futureFeatureKey).toEqual({ preserved: true });
        expect(savedBag.UserPolicySettings).toEqual({
            briefingTone: 'Detailed',
            dailyBriefingMaxItems: 8,
            quietHoursRespect: false,
            escalationNote: 'Board members only',
        });
    });
});
