import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import type { MJInteractionEventEntity } from '@memberjunction/core-entities';
import {
    InteractionLifecycleService,
    ROOM_OBSERVATION_AUDIT_CATEGORY,
    type ObservationAuditDetails,
    type ObservationTransitionType,
} from '../telephony/interactionLifecycle.js';

const USER = new UserInfo(null, { ID: 'user-observer-1', Name: 'Observer', Email: 'observer@example.com' });
const HERE = dirname(fileURLToPath(import.meta.url));

type MockInteractionEventRow = Pick<
    MJInteractionEventEntity,
    'ID' | 'InteractionID' | 'EventType' | 'OccurredAt' | 'ActorUserID' | 'ActorAgentID' | 'Details' | 'Save'
>;

type MockAuditProvider = Pick<IMetadataProvider, 'GetEntityObject'> & {
    RunView: ReturnType<typeof vi.fn>;
};

function createAuditMockProvider(options?: { runViewInteractionId?: string | null }) {
    const savedEvents: MJInteractionEventEntity[] = [];

    const GetEntityObject = vi.fn(async (entityName: string) => {
        if (entityName !== 'MJ: Interaction Events') {
            throw new Error(`Unexpected entity ${entityName}`);
        }
        const row: MockInteractionEventRow = {
            ID: `evt-${savedEvents.length + 1}`,
            InteractionID: '',
            EventType: 'Created',
            OccurredAt: new Date(),
            ActorUserID: null,
            ActorAgentID: null,
            Details: null,
            Save: vi.fn(async () => {
                savedEvents.push(row as MJInteractionEventEntity);
                return true;
            }),
        };
        return row as MJInteractionEventEntity;
    }) as IMetadataProvider['GetEntityObject'];

    const RunView = vi.fn(async () => ({
        Success: true,
        Results: options?.runViewInteractionId ? [{ ID: options.runViewInteractionId }] : [],
    }));

    const mockProvider: MockAuditProvider = {
        GetEntityObject,
        RunView,
    };
    const provider = mockProvider as IMetadataProvider;

    return { provider, savedEvents, RunView };
}

describe('InteractionLifecycleService observation & intervention transition auditing', () => {
    let lifecycle: InteractionLifecycleService;

    beforeEach(() => {
        lifecycle = InteractionLifecycleService.Instance;
        lifecycle.ForgetRoomInteraction('call-obs-room-1');
        lifecycle.ForgetRoomInteraction('call-obs-room-db');
    });

    it('records observation, whisper, barge, and denied transitions via InteractionLifecycleService.RecordEvent', async () => {
        const { provider, savedEvents } = createAuditMockProvider();
        const recordEventSpy = vi.spyOn(lifecycle, 'RecordEvent');

        try {
            const transitions: Array<{
                transition: ObservationTransitionType;
                expectedEventType: MJInteractionEventEntity['EventType'];
                authorized: boolean;
            }> = [
                { transition: 'ObservationStarted', expectedEventType: 'Escalated', authorized: true },
                { transition: 'ObservationDenied', expectedEventType: 'Declined', authorized: false },
                { transition: 'WhisperStarted', expectedEventType: 'Escalated', authorized: true },
                { transition: 'WhisperDenied', expectedEventType: 'Declined', authorized: false },
                { transition: 'WhisperEnded', expectedEventType: 'Resumed', authorized: true },
                { transition: 'BargeStarted', expectedEventType: 'Escalated', authorized: true },
                { transition: 'BargeEnded', expectedEventType: 'Resumed', authorized: true },
                { transition: 'ObservationEnded', expectedEventType: 'Resumed', authorized: true },
            ];

            for (const entry of transitions) {
                const evt = await lifecycle.RecordObservationTransition({
                    InteractionID: 'int-obs-1',
                    Transition: entry.transition,
                    RoomName: 'call-obs-room-1',
                    ObserverIdentity: 'user-observer-1',
                    TargetParticipantIdentity: 'agent-bot-1',
                    Authorized: entry.authorized,
                    Reason: entry.authorized ? 'Authorized by hook' : 'Denied by hook',
                    ActorUserID: USER.ID,
                    ContextUser: USER,
                    MetadataProvider: provider,
                });

                expect(evt).not.toBeNull();
                expect(evt?.EventType).toBe(entry.expectedEventType);
            }

            expect(recordEventSpy).toHaveBeenCalledTimes(transitions.length);
            expect(savedEvents).toHaveLength(transitions.length);

            const firstDetails = JSON.parse(savedEvents[0].Details ?? '{}') as ObservationAuditDetails;
            expect(firstDetails).toMatchObject({
                AuditCategory: ROOM_OBSERVATION_AUDIT_CATEGORY,
                Transition: 'ObservationStarted',
                RoomName: 'call-obs-room-1',
                ObserverIdentity: 'user-observer-1',
                TargetParticipantIdentity: 'agent-bot-1',
                Authorized: true,
                Reason: 'Authorized by hook',
            });

            const deniedDetails = JSON.parse(savedEvents[1].Details ?? '{}') as ObservationAuditDetails;
            expect(deniedDetails.Transition).toBe('ObservationDenied');
            expect(deniedDetails.Authorized).toBe(false);
        } finally {
            recordEventSpy.mockRestore();
        }
    });

    it('resolves room interaction ID and records observation transitions by room name', async () => {
        const { provider, savedEvents, RunView } = createAuditMockProvider({
            runViewInteractionId: 'int-db-resolved-1',
        });

        const evt = await lifecycle.RecordRoomObservationTransition({
            RoomName: 'call-obs-room-db',
            Transition: 'BargeStarted',
            ObserverIdentity: 'user-observer-1',
            Authorized: true,
            ActorUserID: USER.ID,
            Details: { CanPublish: true },
            ContextUser: USER,
            MetadataProvider: provider,
        });

        expect(RunView).toHaveBeenCalledTimes(1);
        expect(evt).not.toBeNull();
        expect(savedEvents).toHaveLength(1);
        expect(savedEvents[0].InteractionID).toBe('int-db-resolved-1');
        expect(savedEvents[0].EventType).toBe('Escalated');
        const details = JSON.parse(savedEvents[0].Details ?? '{}') as ObservationAuditDetails;
        expect(details.AuditCategory).toBe(ROOM_OBSERVATION_AUDIT_CATEGORY);
        expect(details.Transition).toBe('BargeStarted');
        expect(details.CanPublish).toBe(true);
    });

    it('logs a warning/error and returns null when no active interaction exists for a room', async () => {
        const { provider, savedEvents } = createAuditMockProvider({
            runViewInteractionId: null,
        });
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        try {
            const evt = await lifecycle.RecordRoomObservationTransition({
                RoomName: 'missing-room',
                Transition: 'ObservationDenied',
                Authorized: false,
                Reason: 'No authorizer registered',
                ContextUser: USER,
                MetadataProvider: provider,
            });

            expect(evt).toBeNull();
            expect(savedEvents).toHaveLength(0);
            expect(errorSpy).toHaveBeenCalledTimes(1);
            expect(String(errorSpy.mock.calls[0]?.[0] ?? '')).toMatch(/missing-room/);
            expect(String(errorSpy.mock.calls[0]?.[0] ?? '')).toMatch(/ObservationDenied/);
        } finally {
            errorSpy.mockRestore();
        }
    });

    it('contains zero hardcoded contact-center role strings in interactionLifecycle.ts', () => {
        const source = readFileSync(resolve(HERE, '../telephony/interactionLifecycle.ts'), 'utf8');
        const forbiddenPattern = /\b(Supervisor|QueueManager|ContactCenter|CallCenterAgent|TeamLead|FloorManager)\b/i;
        expect(source).not.toMatch(forbiddenPattern);
    });
});

describe('RecordObservationTransition reserved audit keys', () => {
    it('does not let caller Details override AuditCategory, Transition, Authorized or ObserverIdentity', async () => {
        const saved: Array<{ Details: string | null }> = [];
        const provider = {
            async GetEntityObject<T>() {
                const row: Pick<MJInteractionEventEntity, 'Details' | 'Save'> = {
                    Details: null,
                    async Save() {
                        saved.push({ Details: row.Details ?? null });
                        return true;
                    },
                };
                return row as T;
            },
        } as Pick<IMetadataProvider, 'GetEntityObject'> as IMetadataProvider;

        await InteractionLifecycleService.Instance.RecordObservationTransition({
            InteractionID: 'i-1',
            Transition: 'BargeDenied',
            Authorized: false,
            ObserverIdentity: 'obs-1',
            Details: {
                AuditCategory: 'Other',
                Transition: 'ObservationEnded',
                Authorized: true,
                ObserverIdentity: 'someone-else',
                RoomName: 'spoofed-room',
                TargetParticipantIdentity: 'spoofed-target',
                Reason: 'spoofed-reason',
                CustomTag: 'preserved',
            },
            ContextUser: new UserInfo(null, { ID: 'u-1' }),
            MetadataProvider: provider,
        });

        const details = JSON.parse(saved[0].Details as string) as ObservationAuditDetails;
        expect(details.AuditCategory).toBe(ROOM_OBSERVATION_AUDIT_CATEGORY);
        expect(details.Transition).toBe('BargeDenied');
        expect(details.Authorized).toBe(false);
        expect(details.ObserverIdentity).toBe('obs-1');
        expect(details.RoomName).toBeUndefined();
        expect(details.TargetParticipantIdentity).toBeUndefined();
        expect(details.Reason).toBeUndefined();
        expect(details.CustomTag).toBe('preserved');
    });
});
