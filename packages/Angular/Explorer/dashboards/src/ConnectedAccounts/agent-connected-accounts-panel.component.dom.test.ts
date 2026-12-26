import '@angular/compiler';
import { CommonModule } from '@angular/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, type RunViewParams } from '@memberjunction/core';
import {
    USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_ENTITY_NAME,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
} from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { CreateFakeProvider, Query, QueryAll, RenderComponentFixture, Text } from '@memberjunction/ng-test-utils';
import { AgentConnectedAccountsPanelComponent } from './agent-connected-accounts-panel.component';

const M365_TYPE_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';
const PEPPER_AGENT_ID = 'A1111111-1111-4111-8111-111111111111';

describe('AgentConnectedAccountsPanelComponent (DOM — L4A over L1)', () => {
    const mockCreateSimpleNotification = vi.fn();

    function stubNotifications(): void {
        mockCreateSimpleNotification.mockReset();
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
            CreateSimpleNotification: mockCreateSimpleNotification,
        } as unknown as MJNotificationService);
    }

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('mounts L1 MJAgentConnectedAccountsController, batches edits with BaseEntity saves, and fires Explorer shell toasts (zero inline green banner)', async () => {
        stubNotifications();

        let nextSaveSucceeds = true;
        const bindingRows: Array<Record<string, unknown>> = [];
        const makeBindingRecord = (init: Record<string, unknown>): Record<string, unknown> => ({
            ...init,
            LatestResult: null,
            Revert: vi.fn(),
            Save: vi.fn(async function (this: Record<string, unknown>) {
                if (!nextSaveSucceeds) {
                    this['LatestResult'] = { CompleteMessage: 'Binding save rejected.' };
                    return false;
                }
                const idx = bindingRows.findIndex((b) => b['ID'] === this['ID']);
                if (idx === -1) {
                    bindingRows.push(this);
                }
                return true;
            }),
            Delete: vi.fn(async function (this: Record<string, unknown>) {
                const idx = bindingRows.findIndex((b) => b['ID'] === this['ID']);
                if (idx >= 0) {
                    bindingRows.splice(idx, 1);
                }
                return true;
            }),
        });

        let nextBindSeq = 1;
        const provider = CreateFakeProvider<Record<string, unknown>>({
            currentUser: { ID: 'user-1', Name: 'Amith', Email: 'amith@bluecypress.io', Type: 'Owner' },
            entityByName: (name: string) => new EntityInfo({ ID: `ent-${name}`, Name: name, Fields: [] }),
            runViewResults: (params: RunViewParams): Record<string, unknown>[] => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                    return [
                        {
                            ID: M365_TYPE_ID,
                            Name: 'Microsoft 365',
                            Code: 'microsoft365',
                            IconClass: 'fa-brands fa-microsoft',
                            OAuthConfigJSON: JSON.stringify({
                                availableScopes: [
                                    { scope: 'Mail.ReadWrite', label: 'Mail' },
                                    { scope: 'Calendars.ReadWrite', label: 'Calendar' },
                                ],
                            }),
                            FieldSchemaJSON: null,
                        },
                    ];
                }
                if (params.EntityName === USER_CONNECTED_ACCOUNT_ENTITY_NAME) {
                    return [
                        {
                            ID: 'acct-m365-1',
                            TypeID: M365_TYPE_ID,
                            Type: 'Microsoft 365',
                            Label: 'Work',
                            ExternalEmail: 'amith@bluecypress.io',
                            Status: 'Connected',
                        },
                    ];
                }
                if (params.EntityName === USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME) {
                    return [...bindingRows];
                }
                return [];
            },
        });

        Object.assign(provider, {
            GetEntityObject: vi.fn(async () =>
                makeBindingRecord({
                    ID: `bind-new-${nextBindSeq++}`,
                    TargetEntity: 'MJ: AI Agents',
                })
            ),
        });

        const fixture = RenderComponentFixture(AgentConnectedAccountsPanelComponent, {
            imports: [CommonModule],
            declarations: [AgentConnectedAccountsPanelComponent],
            inputs: {
                AgentID: PEPPER_AGENT_ID,
                AgentName: 'Pepper',
                Provider: provider,
            },
        });

        await fixture.componentInstance.LoadData();
        fixture.detectChanges(false);

        expect(Text(fixture, '.mj-ca-agent-heading')).toContain('Connected Accounts for Pepper');
        expect(Query(fixture, '.ca-alert--success')).toBeNull();

        // Bind via L1 UI button and flush immediately -> fires shell toast, NO inline green banner
        const bindBtn = Query(fixture, 'button[data-mj-ca-action="bind"]') as HTMLButtonElement;
        expect(bindBtn).not.toBeNull();
        bindBtn.click();
        expect(fixture.componentInstance.GetControllerState()?.Batcher.PendingOperationCount).toBe(1);

        const bindOk = await fixture.componentInstance.FlushNow();
        expect(bindOk).toBe(true);
        expect(mockCreateSimpleNotification).toHaveBeenCalledWith(
            'Saved 1 connected account change for Pepper.',
            'success',
            3500
        );
        expect(Query(fixture, '.ca-alert--success')).toBeNull();

        // All 2 scopes project as checked in the 3-column grid
        const checkboxes = QueryAll(
            fixture,
            'input[data-mj-ca-action="toggle-scope"]'
        ) as HTMLInputElement[];
        expect(checkboxes).toHaveLength(2);
        expect(checkboxes.every((c) => c.checked)).toBe(true);

        // Unbind and flush -> fires shell toast
        const unbindBtn = Query(fixture, 'button[data-mj-ca-action="unbind"]') as HTMLButtonElement;
        unbindBtn.click();
        await fixture.componentInstance.FlushNow();
        expect(mockCreateSimpleNotification).toHaveBeenCalledWith(
            'Saved 1 connected account change for Pepper.',
            'success',
            3500
        );

        // Save failure -> keeps unsaved draft intact and fires error shell toast
        nextSaveSucceeds = false;
        const bindAgainBtn = Query(fixture, 'button[data-mj-ca-action="bind"]') as HTMLButtonElement;
        bindAgainBtn.click();
        const failOk = await fixture.componentInstance.FlushNow();
        expect(failOk).toBe(false);
        expect(mockCreateSimpleNotification).toHaveBeenCalledWith('Binding save rejected.', 'error', 6000);
        expect(fixture.componentInstance.GetControllerState()?.Batcher.Status).toBe('error');
    });
});
