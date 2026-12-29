import 'reflect-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { InstanceConfigEngine } from '@memberjunction/core-entities';
import {
    NOTETAKER_APPLICATION_ID,
    NOTETAKER_ENABLED_CONFIG_KEY,
    NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY,
} from '@memberjunction/ai-agents';
import { RealtimeClientSessionResolver } from '../resolvers/RealtimeClientSessionResolver.js';
import type { AppContext } from '../types.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_AGENT_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';

function makeContext(): AppContext {
    const user = new UserInfo(null, { ID: USER_ID, Name: 'Alice', Email: 'alice@test.local', Type: 'User', IsActive: true });
    const provider = {
        CurrentUser: user,
        Entities: [],
        Roles: [],
        Applications: [],
        GetEntityObject: vi.fn(),
    };
    return {
        userPayload: {
            userRecord: user,
            email: 'alice@test.local',
            sessionId: 'sess-1',
        },
        providers: [
            {
                provider,
                type: 'Read-Write',
            },
        ],
    } as unknown as AppContext;
}

function stubOrgFlags(values: Record<string, boolean>): void {
    const fakeEngine = {
        Loaded: true,
        Config: vi.fn().mockResolvedValue(undefined),
        GetBoolean: vi.fn((key: string, defaultValue: boolean = true) =>
            key in values ? values[key] : defaultValue
        ),
    } as unknown as InstanceConfigEngine;
    vi.spyOn(InstanceConfigEngine, 'GetProviderInstance').mockReturnValue(fakeEngine);
}

describe('RealtimeClientSessionResolver — Notetaker org governance fail-closed checks', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(
            new UserInfo(null, { ID: USER_ID, Name: 'System', Type: 'Owner', IsActive: true }),
        );
    });

    it('rejects StartRealtimeClientSession for Notetaker when Notetaker.LiveCallAgent.Enabled is false (default)', async () => {
        stubOrgFlags({
            [NOTETAKER_ENABLED_CONFIG_KEY]: true,
            [NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY]: false,
        });
        const resolver = new RealtimeClientSessionResolver();
        const ctx = makeContext();

        await expect(
            resolver.StartRealtimeClientSession(
                TARGET_AGENT_ID,
                ctx,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                NOTETAKER_APPLICATION_ID,
            ),
        ).rejects.toThrow(/Live Call Agent is disabled for this organization/i);
    });

    it('rejects StartRealtimeClientSession for Notetaker when Notetaker.Enabled is false', async () => {
        stubOrgFlags({
            [NOTETAKER_ENABLED_CONFIG_KEY]: false,
            [NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY]: true,
        });
        const resolver = new RealtimeClientSessionResolver();
        const ctx = makeContext();

        await expect(
            resolver.StartRealtimeClientSession(
                TARGET_AGENT_ID,
                ctx,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                NOTETAKER_APPLICATION_ID,
            ),
        ).rejects.toThrow(/Notetaker is disabled for this organization/i);
    });

    it('fails closed on RefreshRealtimeClientSessionToken when Notetaker.LiveCallAgent.Enabled is toggled false', async () => {
        stubOrgFlags({
            [NOTETAKER_ENABLED_CONFIG_KEY]: true,
            [NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY]: false,
        });
        const resolver = new RealtimeClientSessionResolver();
        const ctx = makeContext();

        // Stub loadOwnedActiveSession to return a Notetaker-scoped active session
        vi.spyOn(
            resolver as unknown as { loadOwnedActiveSession: (...args: unknown[]) => Promise<unknown> },
            'loadOwnedActiveSession',
        ).mockResolvedValue({
            ID: SESSION_ID,
            UserID: USER_ID,
            Status: 'Active',
            Config_: JSON.stringify({
                targetAgentID: TARGET_AGENT_ID,
                applicationID: NOTETAKER_APPLICATION_ID,
            }),
        });

        const res = await resolver.RefreshRealtimeClientSessionToken(SESSION_ID, ctx);
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toContain('Live Call Agent is disabled for this organization');
    });
});
