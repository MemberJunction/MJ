/**
 * @fileoverview Server-enforced Remote Operations for the 5-step Turnkey Admin Communications Setup
 * screen (`CommsSetup.GetState` and `CommsSetup.SaveOrgAgentPolicies`).
 *
 * Persists org-wide Agent Inbox policies (including Emergency Pause All Agent Inboxes, org spend
 * caps, and colleague domains) to `MJ: Application Settings` (`AgentInbox.OrgPoliciesJSON`), which
 * `AgentChannelSafetyGuard` reads and enforces on every inbound turn (C1, H5).
 *
 * @module @memberjunction/ai-agents
 */

import {
    AGENT_INBOX_ORG_POLICY_SETTING_NAME,
    COMMS_SETUP_GET_STATE_OP_KEY,
    COMMS_SETUP_SAVE_ORG_POLICIES_OP_KEY,
    COMMUNICATION_APPLICATION_ID,
    ParseAgentInboxOrgPolicyConfig,
    type AgentInboxOrgPolicyConfig,
    type CommsSetupGetStateOutput,
    type CommsSetupProviderSnapshot,
    type CommsSetupSaveOrgPoliciesInput,
    type CommsSetupSaveOrgPoliciesOutput,
} from '@memberjunction/ai-core-plus';
import {
    BaseRemotableOperation,
    RemoteOperationError,
    RunView,
    type IMetadataProvider,
    type RemoteOpServerContext,
    type UserInfo,
} from '@memberjunction/core';
import type { MJApplicationSettingEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass } from '@memberjunction/global';

const MAX_PROVIDERS_RETURNED = 50; // Caps returned communication providers list

function isOrgAdminUser(user: UserInfo): boolean {
    if (!user?.ID || user.IsActive === false) return false;
    if (user.Type === 'Owner') return true;
    return (user.UserRoles ?? []).some((ur) => {
        const roleName = (ur.Role ?? '').trim().toLowerCase();
        return roleName === 'administrator' || roleName === 'agent administrator' || roleName === 'developer';
    });
}

@RegisterClass(BaseRemotableOperation, COMMS_SETUP_GET_STATE_OP_KEY)
export class CommsSetupGetStateOperation extends BaseRemotableOperation<
    Record<string, never>,
    CommsSetupGetStateOutput
> {
    public readonly OperationKey = COMMS_SETUP_GET_STATE_OP_KEY;
    public override readonly RequiredScope = 'entity:read';

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(_input: Record<string, never>, user: UserInfo): Promise<boolean> {
        return isOrgAdminUser(user);
    }

    protected override async InternalExecute(
        _input: Record<string, never>,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<CommsSetupGetStateOutput> {
        const rv = RunView.FromMetadataProvider(provider);
        const [settingRes, provRes, senderRes] = await Promise.all([
            rv.RunView<{ Value?: string | null }>(
                {
                    EntityName: 'MJ: Application Settings',
                    Fields: ['Value'],
                    ExtraFilter: `Name = '${EscapeSQLString(AGENT_INBOX_ORG_POLICY_SETTING_NAME)}'`,
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                user,
            ),
            rv.RunView<{
                Name: string;
                Status?: string | null;
                SupportsSending?: boolean | null;
                SupportsReceiving?: boolean | null;
            }>(
                {
                    EntityName: 'MJ: Communication Providers',
                    Fields: ['Name', 'Status', 'SupportsSending', 'SupportsReceiving'],
                    MaxRows: MAX_PROVIDERS_RETURNED,
                    ResultType: 'simple',
                },
                user,
            ),
            rv.RunView<{ ID: string }>(
                {
                    EntityName: 'MJ: Communication Senders',
                    Fields: ['ID'],
                    ExtraFilter: "Status = 'Active'",
                    ResultType: 'count_only',
                },
                user,
            ),
        ]);

        if (!settingRes.Success || !provRes.Success) {
            throw new RemoteOperationError(
                'LOAD_FAILED',
                settingRes.ErrorMessage || provRes.ErrorMessage || 'Failed to load communications setup state.',
            );
        }

        const orgPolicies = ParseAgentInboxOrgPolicyConfig(settingRes.Results?.[0]?.Value ?? null);
        const providers: CommsSetupProviderSnapshot[] = (provRes.Results ?? []).map((p) => ({
            Name: p.Name,
            Status: p.Status ?? 'Inactive',
            SupportsSending: Boolean(p.SupportsSending),
            SupportsReceiving: Boolean(p.SupportsReceiving),
        }));

        return {
            Success: true,
            OrgPolicies: orgPolicies,
            Providers: providers,
            ActiveSenderCount: senderRes.Success ? (senderRes.TotalRowCount ?? 0) : 0,
        };
    }
}

@RegisterClass(BaseRemotableOperation, COMMS_SETUP_SAVE_ORG_POLICIES_OP_KEY)
export class CommsSetupSaveOrgPoliciesOperation extends BaseRemotableOperation<
    CommsSetupSaveOrgPoliciesInput,
    CommsSetupSaveOrgPoliciesOutput
> {
    public readonly OperationKey = COMMS_SETUP_SAVE_ORG_POLICIES_OP_KEY;
    public override readonly RequiredScope = 'entity:update';

    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    protected override async Authorize(_input: CommsSetupSaveOrgPoliciesInput, user: UserInfo): Promise<boolean> {
        return isOrgAdminUser(user);
    }

    protected override async InternalExecute(
        input: CommsSetupSaveOrgPoliciesInput,
        provider: IMetadataProvider,
        user: UserInfo,
        _context: RemoteOpServerContext,
    ): Promise<CommsSetupSaveOrgPoliciesOutput> {
        if (!input || typeof input !== 'object') {
            throw new RemoteOperationError('INVALID_INPUT', 'Org policies payload is required.');
        }
        if (input.DailySpendCapUSD !== null && (!Number.isFinite(input.DailySpendCapUSD) || input.DailySpendCapUSD < 0)) {
            throw new RemoteOperationError('INVALID_INPUT', 'DailySpendCapUSD must be a non-negative number or null.');
        }
        if (
            input.PerSenderDailySpendCapUSD !== null &&
            (!Number.isFinite(input.PerSenderDailySpendCapUSD) || input.PerSenderDailySpendCapUSD < 0)
        ) {
            throw new RemoteOperationError(
                'INVALID_INPUT',
                'PerSenderDailySpendCapUSD must be a non-negative number or null.',
            );
        }

        const sanitizedDomains = Array.from(
            new Set(
                (Array.isArray(input.ColleagueDomains) ? input.ColleagueDomains : [])
                    .filter((d): d is string => typeof d === 'string')
                    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
                    .filter((d) => d.length > 0 && d.includes('.')),
            ),
        );

        const nextConfig: AgentInboxOrgPolicyConfig = {
            DailySpendCapUSD: input.DailySpendCapUSD,
            PerSenderDailySpendCapUSD: input.PerSenderDailySpendCapUSD,
            ColleagueDomains: sanitizedDomains,
            AllAgentInboxesPaused: input.AllAgentInboxesPaused === true,
            AgentEmailSubdomain:
                typeof input.AgentEmailSubdomain === 'string' && input.AgentEmailSubdomain.trim().length > 0
                    ? input.AgentEmailSubdomain.trim().toLowerCase()
                    : null,
            UpdatedAtIso: new Date().toISOString(),
            UpdatedByUserID: user.ID,
        };

        const rv = RunView.FromMetadataProvider(provider);
        const existingRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Application Settings',
                Fields: ['ID'],
                ExtraFilter: `Name = '${EscapeSQLString(AGENT_INBOX_ORG_POLICY_SETTING_NAME)}'`,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            user,
        );
        if (!existingRes.Success) {
            throw new RemoteOperationError('LOAD_FAILED', existingRes.ErrorMessage || 'Failed to query org settings.');
        }

        const settingEntity = await provider.GetEntityObject<MJApplicationSettingEntity>(
            'MJ: Application Settings',
            user,
        );
        const existingId = existingRes.Results?.[0]?.ID;
        if (existingId) {
            const loaded = await settingEntity.Load(existingId);
            if (!loaded) {
                throw new RemoteOperationError('LOAD_FAILED', 'Failed to load existing org policy setting.');
            }
        } else {
            settingEntity.NewRecord();
            settingEntity.ApplicationID = COMMUNICATION_APPLICATION_ID;
            settingEntity.Name = AGENT_INBOX_ORG_POLICY_SETTING_NAME;
            settingEntity.Comments = 'Org-wide Agent Inbox spend ceilings, colleague domains, and emergency pause state.';
        }
        settingEntity.Value = JSON.stringify(nextConfig);
        const saved = await settingEntity.Save();
        if (!saved) {
            throw new RemoteOperationError(
                'SAVE_FAILED',
                settingEntity.LatestResult?.CompleteMessage ?? 'Failed to save org-wide agent inbox policies.',
            );
        }

        return {
            Success: true,
            OrgPolicies: nextConfig,
        };
    }
}
