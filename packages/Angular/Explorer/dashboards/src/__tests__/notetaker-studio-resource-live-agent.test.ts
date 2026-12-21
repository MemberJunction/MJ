import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import { CompositeKey, type EntityInfo } from '@memberjunction/core';
import { InstanceConfigEngine } from '@memberjunction/core-entities';
import {
    IsSafeHttpsExternalUrl,
    NotetakerStudioResourceComponent,
} from '../Notetaker/notetaker-studio-resource.component';

const ACCOUNT_ENTITY_PK = 'AccountNumber';
const CRM_APP_ID = '11111111-1111-4111-8111-111111111111';

function createFakeEntityInfo(name: string, pkName: string): EntityInfo {
    return {
        Name: name,
        PrimaryKeys: [{ Name: pkName, IsPrimaryKey: true }],
        FirstPrimaryKey: { Name: pkName, IsPrimaryKey: true },
        Fields: [{ Name: pkName, IsPrimaryKey: true }],
    } as unknown as EntityInfo;
}

describe('NotetakerStudioResourceComponent L3 Live Call Agent navigation & confirmation', () => {
    function buildResource() {
        const openEntityRecord = vi.fn<(entityName: string, key: CompositeKey) => Promise<void>>(
            async () => undefined,
        );
        const switchToApp = vi.fn(async () => undefined);
        const openExternalUrl = vi.fn();
        const submitAskLiveAgent = vi.fn();
        const markForCheck = vi.fn();
        const onConfirmed = vi.fn(async () => undefined);

        const accountEntity = createFakeEntityInfo('CRM: Accounts', ACCOUNT_ENTITY_PK);
        const agentSessionEntity = createFakeEntityInfo('MJ: AI Agent Sessions', 'ID');
        const provider = {
            EntityByName: vi.fn((name: string) => {
                const lower = name.toLowerCase();
                if (lower === 'crm: accounts') return accountEntity;
                if (lower === 'mj: ai agent sessions') return agentSessionEntity;
                return undefined;
            }),
            Applications: [],
        };

        const resource = Object.create(NotetakerStudioResourceComponent.prototype) as NotetakerStudioResourceComponent;
        Object.assign(resource, {
            cdr: { markForCheck },
            Provider: provider,
            appManager: {
                GetAllApps: () => [{ ID: CRM_APP_ID, Name: 'CRM' }],
            },
            StudioComponent: {
                SubmitAskLiveAgent: submitAskLiveAgent,
            },
            navigationService: {
                OpenEntityRecord: openEntityRecord,
                SwitchToApp: switchToApp,
                SetAgentContext: vi.fn(),
                SetAgentClientTools: vi.fn(),
            },
            PendingProposedAction: null,
            OpenExternalUrl: openExternalUrl,
            OnProposedActionConfirmed: onConfirmed,
        });

        return {
            resource,
            provider,
            openEntityRecord,
            switchToApp,
            openExternalUrl,
            submitAskLiveAgent,
            onConfirmed,
            accountEntity,
        };
    }

    it('routes OpenEntityRecord using EntityByName + CompositeKey.FromURLSegment (never assumes ID PK)', async () => {
        const { resource, openEntityRecord, accountEntity } = buildResource();

        await resource.OnOpenEntityRecord({
            EntityName: 'crm: accounts',
            RecordID: 'ACCT-42',
            SourceChannel: 'Cards',
        });

        expect(openEntityRecord).toHaveBeenCalledTimes(1);
        const [entityName, key] = openEntityRecord.mock.calls[0];
        expect(entityName).toBe(accountEntity.Name);
        expect(key.KeyValuePairs).toEqual([{ FieldName: ACCOUNT_ENTITY_PK, Value: 'ACCT-42' }]);

        // Unknown entity fails closed (no navigation)
        await resource.OnOpenEntityRecord({
            EntityName: 'Unknown: Entity',
            RecordID: '123',
            SourceChannel: 'Cards',
        });
        expect(openEntityRecord).toHaveBeenCalledTimes(1);

        // Phase 4B: "View Call Agent Session" routes MJ: AI Agent Sessions via NavigationService
        await resource.OnOpenEntityRecord({
            EntityName: 'MJ: AI Agent Sessions',
            RecordID: '66666666-6666-4666-8666-666666666666',
            SourceChannel: 'Notetaker',
        });
        expect(openEntityRecord).toHaveBeenCalledTimes(2);
        const [sessionEntityName, sessionKey] = openEntityRecord.mock.calls[1];
        expect(sessionEntityName).toBe('MJ: AI Agent Sessions');
        expect(sessionKey.KeyValuePairs).toEqual([
            { FieldName: 'ID', Value: '66666666-6666-4666-8666-666666666666' },
        ]);
    });

    it('routes OpenApp by application name or UUID through NavigationService.SwitchToApp', async () => {
        const { resource, switchToApp } = buildResource();

        await resource.OnOpenApp({
            AppNameOrID: 'CRM',
            NavItemName: 'Accounts',
            RouteParams: { view: 'renewals' },
            SourceChannel: 'Cards',
        });

        expect(switchToApp).toHaveBeenCalledWith(CRM_APP_ID, 'Accounts', { view: 'renewals' });
    });

    it('opens strictly validated https:// URLs in a new tab and rejects unsafe schemes', () => {
        const { resource, openExternalUrl } = buildResource();

        expect(IsSafeHttpsExternalUrl('https://docs.memberjunction.org/guide')).toBe(true);
        expect(IsSafeHttpsExternalUrl('http://insecure.example.com')).toBe(false);
        expect(IsSafeHttpsExternalUrl('javascript:alert(1)')).toBe(false);
        expect(IsSafeHttpsExternalUrl('data:text/html,<script>alert(1)</script>')).toBe(false);

        resource.OnOpenUrl({ Url: 'javascript:alert(1)' });
        resource.OnOpenUrl({ Url: 'http://insecure.example.com' });
        expect(openExternalUrl).not.toHaveBeenCalled();

        resource.OnOpenUrl({ Url: 'https://docs.memberjunction.org/guide' });
        expect(openExternalUrl).toHaveBeenCalledWith('https://docs.memberjunction.org/guide');
    });

    it('delegates safe navigational/ask proposed actions and requires explicit confirmation for execute-action', async () => {
        const { resource, openEntityRecord, switchToApp, openExternalUrl, submitAskLiveAgent, onConfirmed } =
            buildResource();

        await resource.OnRunProposedAction({
            CardID: 'c1',
            ActionID: 'a-entity',
            ActionType: 'open-entity',
            Params: { EntityName: 'CRM: Accounts', RecordID: 'ACCT-99' },
            RequiresConfirmation: false,
        });
        expect(openEntityRecord).toHaveBeenCalledTimes(1);

        await resource.OnRunProposedAction({
            CardID: 'c1',
            ActionID: 'a-app',
            ActionType: 'open-app',
            Params: { AppNameOrID: 'CRM', NavItemName: 'Deals' },
            RequiresConfirmation: false,
        });
        expect(switchToApp).toHaveBeenCalledWith(CRM_APP_ID, 'Deals', undefined);

        await resource.OnRunProposedAction({
            CardID: 'c1',
            ActionID: 'a-url',
            ActionType: 'open-url',
            Params: { Url: 'https://memberjunction.org' },
            RequiresConfirmation: false,
        });
        expect(openExternalUrl).toHaveBeenCalledWith('https://memberjunction.org');

        await resource.OnRunProposedAction({
            CardID: 'c1',
            ActionID: 'a-ask',
            ActionType: 'ask-agent',
            ActionName: 'Summarize Q4 risk',
            RequiresConfirmation: false,
        });
        expect(submitAskLiveAgent).toHaveBeenCalledWith('Summarize Q4 risk');

        // execute-action MUST NOT auto-execute; it opens confirmation dialog state first
        const execAction = {
            CardID: 'c1',
            ActionID: 'a-exec',
            ActionType: 'execute-action' as const,
            ActionName: 'Create Follow-Up Task',
            RequiresConfirmation: true,
        };
        await resource.OnRunProposedAction(execAction);
        expect(resource.PendingProposedAction).toEqual(execAction);
        expect(onConfirmed).not.toHaveBeenCalled();

        // Cancel clears without executing
        resource.CancelPendingProposedAction();
        expect(resource.PendingProposedAction).toBeNull();
        expect(onConfirmed).not.toHaveBeenCalled();

        // Confirm executes after human click
        await resource.OnRunProposedAction(execAction);
        await resource.ConfirmPendingProposedAction();
        expect(resource.PendingProposedAction).toBeNull();
        expect(onConfirmed).toHaveBeenCalledWith(execAction);
    });

    it('Phase 4: evaluates Notetaker.Enabled org switch via InstanceConfigEngine so org-disabled banner renders when false', () => {
        const { resource } = buildResource();
        const getBoolSpy = vi
            .spyOn(InstanceConfigEngine, 'GetProviderInstance')
            .mockReturnValue({
                GetBoolean: vi.fn((key: string, def = true) => (key === 'Notetaker.Enabled' ? false : def)),
            } as unknown as InstanceConfigEngine);

        try {
            expect(resource.RefreshOrgEnabledState()).toBe(false);
            expect(resource.IsNotetakerEnabledByOrg).toBe(false);
        } finally {
            getBoolSpy.mockRestore();
        }

        const enabledSpy = vi
            .spyOn(InstanceConfigEngine, 'GetProviderInstance')
            .mockReturnValue({
                GetBoolean: vi.fn((key: string, def = true) => (key === 'Notetaker.Enabled' ? true : def)),
            } as unknown as InstanceConfigEngine);

        try {
            expect(resource.RefreshOrgEnabledState()).toBe(true);
            expect(resource.IsNotetakerEnabledByOrg).toBe(true);
        } finally {
            enabledSpy.mockRestore();
        }
    });
});
