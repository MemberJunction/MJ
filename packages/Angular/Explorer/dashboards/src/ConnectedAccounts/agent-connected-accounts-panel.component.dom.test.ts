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
const SECOND_AGENT_ID = 'B2222222-2222-4222-8222-222222222222';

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

    it('mounts L1 MJAgentConnectedAccountsController, batches saves without spinner flicker, handles Pause/Resume, and awaits flush on AgentID switch', async () => {
        stubNotifications();

        let nextSaveSucceeds = true;
        const bindingRows: Array<Record<string, unknown>> = [];
        const makeBindingRecord = (init: Record<string, unknown>): Record<string, unknown> => ({
            ...init,
            LatestResult: null,
            Revert: vi.fn(),
            Load: vi.fn(async () => true),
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
        let seenTypeResultType: string | undefined;
        const provider = CreateFakeProvider<Record<string, unknown>>({
            currentUser: { ID: 'user-1', Name: 'Alex', Email: 'alex.morgan@northstar.example', Type: 'Owner' },
            entityByName: (name: string) => new EntityInfo({ ID: `ent-${name}`, Name: name, Fields: [] }),
            runViewResults: (params: RunViewParams): Record<string, unknown>[] => {
                if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
                    seenTypeResultType = params.ResultType;
                    return [
                        {
                            ID: M365_TYPE_ID,
                            Name: 'Microsoft 365',
                            Code: 'microsoft365',
                            Category: 'Productivity',
                            IconClass: 'fa-brands fa-microsoft',
                            LogoURL: null,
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
                            ExternalEmail: 'alex.morgan@northstar.example',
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

        // Verify read-only account types query uses ResultType: 'simple' (L16)
        expect(seenTypeResultType).toBe('simple');
        expect(Text(fixture, '.mj-ca-agent-heading')).toContain('Connected Accounts for Pepper');
        expect(Query(fixture, '.ca-alert--success')).toBeNull();

        // Bind via L1 UI button and flush immediately -> background refresh does NOT wipe list to spinner (M4)
        const bindBtn = Query(fixture, 'button[data-mj-ca-action="bind"]') as HTMLButtonElement;
        bindBtn.click();
        const bindOk = await fixture.componentInstance.FlushNow();
        expect(bindOk).toBe(true);
        expect(Query(fixture, '.mj-ca-state-box')).toBeNull(); // Zero loading spinner replacement!
        expect(mockCreateSimpleNotification).toHaveBeenCalledWith(
            'Saved 1 connected account change for Pepper.',
            'success',
            3500
        );

        // All 2 scopes project as checked in the 3-column grid
        const checkboxes = QueryAll(
            fixture,
            'input[data-mj-ca-action="toggle-scope"]'
        ) as HTMLInputElement[];
        expect(checkboxes).toHaveLength(2);
        expect(checkboxes.every((c) => c.checked)).toBe(true);

        // Pause -> stays visible as "Paused" with "Resume" button (M3)
        const pauseBtn = Query(fixture, 'button[data-mj-ca-action="toggle-pause"]') as HTMLButtonElement;
        pauseBtn.click();
        await fixture.componentInstance.FlushNow();
        expect(Text(fixture, '.mj-ca-agent-list')).toContain('Paused');
        expect(Text(fixture, '.mj-ca-agent-list')).toContain('Resume');

        // Unbind and flush -> fires shell toast
        const unbindBtn = Query(fixture, 'button[data-mj-ca-action="unbind"]') as HTMLButtonElement;
        unbindBtn.click();
        await fixture.componentInstance.FlushNow();
        expect(bindingRows).toHaveLength(0);

        // Pending edit + AgentID switch awaits flush before switching to SECOND_AGENT_ID (C1)
        const bindBeforeSwitch = Query(fixture, 'button[data-mj-ca-action="bind"]') as HTMLButtonElement;
        bindBeforeSwitch.click();
        fixture.componentInstance.AgentID = SECOND_AGENT_ID;
        fixture.componentInstance.AgentName = 'Second Agent';
        await vi.waitFor(() =>
            expect(fixture.componentInstance.GetControllerState()?.AgentId).toBe(SECOND_AGENT_ID)
        );
        // Pepper's binding was persisted before switching and is NOT deleted by switching to Second Agent!
        expect(bindingRows).toHaveLength(1);
        expect(bindingRows[0]?.['TargetRecordID']).toBe(PEPPER_AGENT_ID);
        // Second Agent renders cleanly as unbound
        expect(Text(fixture, '.mj-ca-agent-list')).toContain('Not bound');

        // Save failure -> keeps unsaved draft intact and fires error shell toast
        nextSaveSucceeds = false;
        const bindSecondBtn = Query(fixture, 'button[data-mj-ca-action="bind"]') as HTMLButtonElement;
        bindSecondBtn.click();
        const failOk = await fixture.componentInstance.FlushNow();
        expect(failOk).toBe(false);
        expect(mockCreateSimpleNotification).toHaveBeenCalledWith('Binding save rejected.', 'error', 6000);
        expect(fixture.componentInstance.GetControllerState()?.Batcher.Status).toBe('error');

        // M2 + M3: Switching AgentID + AgentName while pending save fails keeps current agent in error state
        // without showing the new agent's name over the old agent's rows!
        fixture.componentInstance.AgentID = PEPPER_AGENT_ID;
        fixture.componentInstance.AgentName = 'Pepper';
        await vi.waitFor(() =>
            expect(fixture.componentInstance.GetControllerState()?.Batcher.Status).toBe('error')
        );
        expect(fixture.componentInstance.GetControllerState()?.AgentId).toBe(SECOND_AGENT_ID);
        expect(Text(fixture, '.mj-ca-agent-heading')).toContain('Connected Accounts for Second Agent');

        // N3: Once the user resolves the error (via Retry or Undo), the deferred switch to Pepper completes automatically!
        fixture.componentInstance.UndoPending();
        await vi.waitFor(() =>
            expect(fixture.componentInstance.GetControllerState()?.AgentId).toBe(PEPPER_AGENT_ID)
        );
        expect(Text(fixture, '.mj-ca-agent-heading')).toContain('Connected Accounts for Pepper');
    });
});
