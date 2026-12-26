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
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import {
    CreateFakeProvider,
    Query,
    RenderComponentFixture,
    StubLoadingComponent,
} from '@memberjunction/ng-test-utils';
import { AgentConnectedAccountsPanelComponent } from './agent-connected-accounts-panel.component';

const M365_TYPE_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';
const PEPPER_AGENT_ID = 'AAAA1111-2222-4333-8444-555566667777';

describe('AgentConnectedAccountsPanelComponent (DOM)', () => {
    const mockCreateSimpleNotification = vi.fn<(message: string, style?: string, duration?: number) => void>();

    function stubNotifications(): void {
        mockCreateSimpleNotification.mockClear();
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({
            CreateSimpleNotification: mockCreateSimpleNotification,
        } as unknown as MJNotificationService);
    }

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('uses standard Explorer shell toasts (no inline green banner) for bind, unbind, and action errors', async () => {
        stubNotifications();

        let nextSaveSucceeds = true;
        const bindingRows: Array<Record<string, unknown>> = [];
        const makeBindingRecord = (init: Record<string, unknown>): Record<string, unknown> => ({
            ...init,
            LatestResult: null,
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
                                availableScopes: [{ scope: 'Mail.ReadWrite', label: 'Mail' }],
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
            imports: [CommonModule, MJButtonDirective, MJEmptyStateComponent, StubLoadingComponent],
            declarations: [AgentConnectedAccountsPanelComponent],
            inputs: {
                AgentID: PEPPER_AGENT_ID,
                AgentName: 'Pepper',
                Provider: provider,
            },
        });

        await fixture.componentInstance.LoadData();
        fixture.detectChanges(false);

        // Bind -> fires shell toast, NO inline green banner
        await fixture.componentInstance.ToggleAgentBinding(fixture.componentInstance.AccountRows[0]);
        fixture.detectChanges(false);
        expect(mockCreateSimpleNotification).toHaveBeenCalledWith('Bound Microsoft 365 to Pepper.', 'success', 3500);
        expect(Query(fixture, '.ca-alert--success')).toBeNull();

        // Unbind -> fires shell toast
        await fixture.componentInstance.ToggleAgentBinding(fixture.componentInstance.AccountRows[0]);
        fixture.detectChanges(false);
        expect(mockCreateSimpleNotification).toHaveBeenCalledWith(
            'Removed Microsoft 365 binding from Pepper.',
            'success',
            3500
        );

        // Save failure -> fires error shell toast
        nextSaveSucceeds = false;
        await fixture.componentInstance.ToggleAgentBinding(fixture.componentInstance.AccountRows[0]);
        fixture.detectChanges(false);
        expect(mockCreateSimpleNotification).toHaveBeenCalledWith('Binding save rejected.', 'error', 6000);
    });
});
