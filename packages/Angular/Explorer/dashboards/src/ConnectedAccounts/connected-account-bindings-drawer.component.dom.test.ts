import '@angular/compiler';
import { CommonModule } from '@angular/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import {
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
} from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { Capture, CreateFakeProvider, Query, QueryAll, RenderComponentFixture, Text } from '@memberjunction/ng-test-utils';
import type { BindingChangeOperation } from '@memberjunction/connected-accounts-core';
import { ConnectedAccountBindingsDrawerComponent } from './connected-account-bindings-drawer.component';
import type {
    ConnectedAccountBindingTargetOption,
    ConnectedAccountTypeCatalogItem,
} from './connected-accounts-helpers';

const M365_TYPE_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';

describe('ConnectedAccountBindingsDrawerComponent (DOM — L4A over L1)', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('mounts L1 MJAccessBindingsDrawerController with 3-tier grouping, scope controls, and 2s debounced batch commit + shell toast', async () => {
        vi.useFakeTimers();
        const mockNotify = vi.fn();
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
            CreateSimpleNotification: mockNotify,
        } as unknown as MJNotificationService);

        const m365Type: ConnectedAccountTypeCatalogItem = {
            TypeId: M365_TYPE_ID,
            Name: 'Microsoft 365',
            Code: 'microsoft365',
            Category: 'Productivity',
            Description: 'Mail and calendar',
            IconClass: 'fa-brands fa-microsoft',
            LogoURL: null,
            AuthFlow: 'OAuth2 PKCE',
            AllowMultiplePerUser: false,
            EnabledForOrg: true,
            Configured: true,
            Available: true,
            FieldSchema: null,
            AvailableScopes: [
                { scope: 'Mail.ReadWrite', label: 'Mail (Read & Draft)' },
                { scope: 'Calendars.ReadWrite', label: 'Calendar (Read & Write)' },
            ],
            Status: 'Active',
            SetupHint: null,
        };
        const account = {
            ID: 'acct-m365-1',
            TypeID: M365_TYPE_ID,
            Type: 'Microsoft 365',
            Status: 'Connected',
            ExternalEmail: 'alex.morgan@northstar.example',
        } as MJUserConnectedAccountEntity;

        const pepper: ConnectedAccountBindingTargetOption = {
            EntityName: 'MJ: AI Agents',
            EntityID: 'ent-agents',
            RecordID: 'agent-pepper',
            Name: 'Pepper',
            Subtitle: 'Personal Executive Assistant',
            IconClass: 'fa-solid fa-robot',
            IsPersonal: true,
            OwnerUserID: 'user-1',
            ActionNames: ['Mail.Read', 'Calendar'],
        };
        const inboxAgent: ConnectedAccountBindingTargetOption = {
            EntityName: 'MJ: AI Agents',
            EntityID: 'ent-agents',
            RecordID: 'agent-inbox',
            Name: 'Inbox Triage Agent',
            Subtitle: 'Triages Outlook email threads',
            IconClass: 'fa-solid fa-robot',
            IsPersonal: false,
        };
        const sqlAgent: ConnectedAccountBindingTargetOption = {
            EntityName: 'MJ: AI Agents',
            EntityID: 'ent-agents',
            RecordID: 'agent-sql',
            Name: 'SQL Optimizer',
            Subtitle: 'Analyzes SQL query plans',
            IconClass: 'fa-solid fa-robot',
            IsPersonal: false,
        };
        const cosApp: ConnectedAccountBindingTargetOption = {
            EntityName: 'MJ: Applications',
            EntityID: 'ent-apps',
            RecordID: 'app-cos',
            Name: 'Work Surfaces',
            Subtitle: 'Ambient workspace observer',
            IconClass: 'fa-solid fa-grid-2',
        };
        const pepperBinding = {
            ID: 'bind-pepper',
            UserConnectedAccountID: 'acct-m365-1',
            TargetEntityID: 'ent-agents',
            TargetEntity: 'MJ: AI Agents',
            TargetRecordID: 'agent-pepper',
            IsEnabled: true,
            AllowedScopesJSON: null,
        } as MJUserConnectedAccountBindingEntity;

        const committedBatches: Array<readonly BindingChangeOperation[]> = [];
        const onCommitBatch = vi.fn(async (ops: readonly BindingChangeOperation[]) => {
            committedBatches.push(ops);
            return { Success: true };
        });

        const provider = CreateFakeProvider({
            currentUser: { ID: 'user-1', Name: 'Alex', Email: 'alex.morgan@northstar.example', Type: 'Owner' },
            entityByName: (name: string) => new EntityInfo({ ID: `ent-${name}`, Name: name, Fields: [] }),
        });

        const fixture = RenderComponentFixture(ConnectedAccountBindingsDrawerComponent, {
            imports: [CommonModule],
            declarations: [ConnectedAccountBindingsDrawerComponent],
            inputs: {
                Visible: true,
                Account: account,
                AccountType: m365Type,
                AccountBindings: [pepperBinding],
                AgentTargets: [pepper, inboxAgent, sqlAgent],
                ApplicationTargets: [cosApp],
                Provider: provider,
                DebounceMs: 2000,
                OnCommitBatch: onCommitBatch,
            },
        });

        const committedEvents = Capture(fixture.componentInstance.BindingsCommitted);
        const closedEvents = Capture(fixture.componentInstance.Closed);

        // Verify 3-tier layout & null -> all scopes checked projection
        expect(Text(fixture, '.mj-ca-drawer-title')).toContain('Access & Bindings — Microsoft 365');
        expect(Text(fixture, '.mj-ca-drawer-body')).toContain('BOUND (1)');
        expect(Text(fixture, '.mj-ca-drawer-body')).toContain('RECOMMENDED FOR MICROSOFT 365 (1)');
        expect(Text(fixture, '.mj-ca-drawer-body')).toContain('Show 1 other agent');

        const checkboxes = QueryAll(
            fixture,
            'input[data-mj-ca-action="toggle-scope"]'
        ) as HTMLInputElement[];
        expect(checkboxes).toHaveLength(2);
        expect(checkboxes[0].checked).toBe(true);
        expect(checkboxes[1].checked).toBe(true);

        // Rapid multi-click: uncheck 1 scope + bind recommended agent -> ZERO immediate commits
        checkboxes[1].click();
        const bindRecommendedBtn = Query(
            fixture,
            'button[data-mj-ca-action="bind-recommended"]'
        ) as HTMLButtonElement;
        bindRecommendedBtn.click();
        expect(onCommitBatch).not.toHaveBeenCalled();
        expect(Text(fixture, '.mj-ca-drawer-footer')).toContain('pending changes');

        // Advance 2,000ms debounce timer -> single batched commit + shell toast
        await vi.advanceTimersByTimeAsync(2050);
        expect(onCommitBatch).toHaveBeenCalledTimes(1);
        expect(committedBatches[0]).toHaveLength(2);
        expect(committedEvents).toHaveLength(1);
        expect(mockNotify).toHaveBeenCalledWith(
            'Saved 2 binding changes for Microsoft 365.',
            'success',
            3500
        );

        // Clicking Done closes cleanly
        const doneBtn = Query(fixture, '.mj-ca-drawer-footer .mj-ca-btn--primary') as HTMLButtonElement;
        doneBtn.click();
        await vi.advanceTimersByTimeAsync(10);
        expect(closedEvents).toHaveLength(1);
    });
});
