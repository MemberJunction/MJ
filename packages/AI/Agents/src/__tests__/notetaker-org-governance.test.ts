import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, RemoteOperationError, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { InstanceConfigEngine } from '@memberjunction/core-entities';
import {
    AssertNotetakerEnabledByOrg,
    AssertNotetakerLiveCallAgentEnabledByOrg,
    IsNotetakerEnabledByOrg,
    IsNotetakerLiveCallAgentEnabledByOrg,
    IsNotetakerLiveCallAgentMintTarget,
    NOTETAKER_APPLICATION_ID,
    NOTETAKER_ENABLED_CONFIG_KEY,
    NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY,
    NotetakerAppendScratchpadAnchorOperation,
    NotetakerAttachLiveAgentSessionOperation,
    NotetakerFinalizeAndTranscribeOperation,
    NotetakerGenerateEnhancedNotesOperation,
    NotetakerIngestShardOperation,
    NotetakerPolicyError,
    NotetakerPublishNoteToArtifactOperation,
    NotetakerStartSessionOperation,
} from '../notetaker';
import { RealtimeClientSessionService } from '../realtime/realtime-client-session-service';

const CALLER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_APP_ID = '99999999-9999-4999-8999-999999999999';

function makeUser(): UserInfo {
    return new UserInfo(null, { ID: CALLER_ID, Name: 'Alice', Type: 'User', IsActive: true, UserRoles: [] });
}

function makeFakeProvider(): IMetadataProvider {
    return {
        CurrentUser: makeUser(),
        Entities: [],
        Roles: [],
        Applications: [],
    } as unknown as IMetadataProvider;
}

function stubInstanceConfigs(values: Record<string, boolean>) {
    const fakeEngine = {
        Loaded: true,
        Config: vi.fn().mockResolvedValue(undefined),
        GetBoolean: vi.fn((key: string, defaultValue: boolean = true) =>
            key in values ? values[key] : defaultValue
        ),
    } as unknown as InstanceConfigEngine;
    vi.spyOn(InstanceConfigEngine, 'GetProviderInstance').mockReturnValue(fakeEngine);
    return fakeEngine;
}

describe('Notetaker org governance (Notetaker.Enabled & Notetaker.LiveCallAgent.Enabled)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(makeUser());
    });

    it('identifies Notetaker application IDs case-insensitively and ignores other apps', () => {
        expect(IsNotetakerLiveCallAgentMintTarget(NOTETAKER_APPLICATION_ID)).toBe(true);
        expect(IsNotetakerLiveCallAgentMintTarget(NOTETAKER_APPLICATION_ID.toLowerCase())).toBe(true);
        expect(IsNotetakerLiveCallAgentMintTarget(OTHER_APP_ID)).toBe(false);
        expect(IsNotetakerLiveCallAgentMintTarget(undefined)).toBe(false);
    });

    it('defaults Notetaker.Enabled to true and Notetaker.LiveCallAgent.Enabled fail-closed to false', async () => {
        stubInstanceConfigs({});
        const provider = makeFakeProvider();
        const user = makeUser();

        expect(await IsNotetakerEnabledByOrg(provider, user)).toBe(true);
        expect(await IsNotetakerLiveCallAgentEnabledByOrg(provider, user)).toBe(false);
        await expect(AssertNotetakerEnabledByOrg(provider, user)).resolves.toBeUndefined();
        await expect(AssertNotetakerLiveCallAgentEnabledByOrg(provider, user)).rejects.toMatchObject({
            name: 'NotetakerPolicyError',
            Code: 'DISABLED_BY_ORG',
        } satisfies Partial<NotetakerPolicyError>);
    });

    it('fails closed with DISABLED_BY_ORG across all Notetaker Remote Operations when Notetaker.Enabled is false', async () => {
        stubInstanceConfigs({ [NOTETAKER_ENABLED_CONFIG_KEY]: false, [NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY]: true });
        const provider = makeFakeProvider();
        const user = makeUser();
        const serverCtx = {} as Parameters<NotetakerStartSessionOperation['Execute']>[3];

        const ops = [
            {
                op: new NotetakerStartSessionOperation(),
                input: {
                    DisclosureMethod: 'Posted To Meeting' as const,
                    DisclosureNoticeText: 'Recording started',
                    DisclosurePostedAt: new Date().toISOString(),
                },
            },
            {
                op: new NotetakerIngestShardOperation(),
                input: {
                    SessionID: '22222222-2222-4222-8222-222222222222',
                    AudioChannel: 'Mic' as const,
                    ShardDataBase64: 'AAAA',
                    RecordedAt: new Date().toISOString(),
                },
            },
            {
                op: new NotetakerAppendScratchpadAnchorOperation(),
                input: {
                    SessionID: '22222222-2222-4222-8222-222222222222',
                    NoteLine: 'Note',
                    RecordingOffsetMs: 1000,
                },
            },
            {
                op: new NotetakerFinalizeAndTranscribeOperation(),
                input: { SessionID: '22222222-2222-4222-8222-222222222222' },
            },
            {
                op: new NotetakerGenerateEnhancedNotesOperation(),
                input: { SessionID: '22222222-2222-4222-8222-222222222222' },
            },
            {
                op: new NotetakerPublishNoteToArtifactOperation(),
                input: { NoteID: '33333333-3333-4333-8333-333333333333' },
            },
            {
                op: new NotetakerAttachLiveAgentSessionOperation(),
                input: {
                    SessionID: '22222222-2222-4222-8222-222222222222',
                    LiveAgentSessionID: '44444444-4444-4444-8444-444444444444',
                },
            },
        ];

        for (const { op, input } of ops) {
            await expect(
                (op as unknown as { InternalExecute: (...args: unknown[]) => Promise<unknown> }).InternalExecute(
                    input,
                    provider,
                    user,
                    serverCtx,
                ),
            ).rejects.toSatisfy((err: unknown) => err instanceof RemoteOperationError && err.ResultCode === 'DISABLED_BY_ORG');
        }
    });

    it('fails closed on Notetaker.AttachLiveAgentSession when Notetaker.Enabled is true but Notetaker.LiveCallAgent.Enabled is false', async () => {
        stubInstanceConfigs({
            [NOTETAKER_ENABLED_CONFIG_KEY]: true,
            [NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY]: false,
        });
        const provider = makeFakeProvider();
        const user = makeUser();
        const op = new NotetakerAttachLiveAgentSessionOperation();

        await expect(
            (op as unknown as { InternalExecute: (...args: unknown[]) => Promise<unknown> }).InternalExecute(
                {
                    SessionID: '22222222-2222-4222-8222-222222222222',
                    LiveAgentSessionID: '44444444-4444-4444-8444-444444444444',
                },
                provider,
                user,
            ),
        ).rejects.toSatisfy(
            (err: unknown) =>
                err instanceof RemoteOperationError &&
                err.ResultCode === 'DISABLED_BY_ORG' &&
                err.message.includes('Live Call Agent is disabled'),
        );
    });

    it('fails closed on RealtimeClientSessionService.PrepareClientSession when ApplicationID is Notetaker and toggle is false', async () => {
        stubInstanceConfigs({
            [NOTETAKER_ENABLED_CONFIG_KEY]: true,
            [NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY]: false,
        });
        const service = new RealtimeClientSessionService();
        const prepareParamsSpy = vi.spyOn(service, 'PrepareRealtimeSessionParams');

        const res = await service.PrepareClientSession(
            {
                TargetAgentID: '55555555-5555-4555-8555-555555555555',
                AgentSessionID: '66666666-6666-4666-8666-666666666666',
                ApplicationID: NOTETAKER_APPLICATION_ID,
            },
            makeUser(),
            makeFakeProvider(),
        );

        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toContain('Live Call Agent is disabled');
        expect(prepareParamsSpy).not.toHaveBeenCalled();

        // Also blocks when Notetaker.Enabled is false even if LiveCallAgent flag is true
        stubInstanceConfigs({
            [NOTETAKER_ENABLED_CONFIG_KEY]: false,
            [NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY]: true,
        });
        const resDisabledApp = await service.PrepareClientSession(
            {
                TargetAgentID: '55555555-5555-4555-8555-555555555555',
                AgentSessionID: '66666666-6666-4666-8666-666666666666',
                ApplicationID: NOTETAKER_APPLICATION_ID,
            },
            makeUser(),
            makeFakeProvider(),
        );
        expect(resDisabledApp.Success).toBe(false);
        expect(resDisabledApp.ErrorMessage).toContain('Notetaker is disabled');
        expect(prepareParamsSpy).not.toHaveBeenCalled();
    });
});
