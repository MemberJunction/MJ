/**
 * Unit tests for `MJAgentChannelParticipantEntityServer` (`F-01` / `H2`):
 * - Blocks arbitrary user self-enrollment into private Agent Channels (`Save` and `ValidateAsync`).
 * - Allows parent conversation owner, existing `Initiator`, System, and Owner-type users on active channels.
 * - Blocks enrollment, update, and deletion on missing or soft-deleted (`__mj_DeletedAt != null`) channels.
 * - Blocks `'Use'` transaction variables targeting `AgentChannelID`, `UserID`, `Role`, or `ID`.
 * - Prevents regular `Participant` role escalation (`Role` / `AgentID` mutation) and immutable key changes,
 *   while allowing a participant to update their own `LastSeenDetailID`.
 * - Restricts `Delete()` to self, channel owner, existing `Initiator`, or System/Owner.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntityResult,
    type IMetadataProvider,
    RunView,
    type RunViewParams,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { MJAgentChannelParticipantEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { UUIDsEqual } from '@memberjunction/global';
import { MJAgentChannelParticipantEntityServer } from '../custom/MJAgentChannelParticipantEntityServer.server';

const SYSTEM_ID = '00000000-0000-4000-8000-000000000001';
const OWNER_TYPE_ID = '00000000-0000-4000-8000-000000000002';
const ALICE_OWNER_ID = '11111111-1111-4111-8111-111111111111';
const BOB_INITIATOR_ID = '22222222-2222-4222-8222-222222222222';
const CHARLIE_PARTICIPANT_ID = '33333333-3333-4333-8333-333333333333';
const MALLORY_OUTSIDER_ID = '44444444-4444-4444-8444-444444444444';

const CHANNEL_ACTIVE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const CHANNEL_DELETED_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const CHANNEL_MISSING_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9';
const AGENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const PART_ROW_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';

function makeUser(id: string, type: 'User' | 'Owner' = 'User', anonymous = false): UserInfo {
    const user = new UserInfo(null, {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        Type: type,
        IsActive: true,
    });
    if (anonymous) {
        Object.defineProperty(user, 'IsMagicLinkAnonymous', { value: true, configurable: true });
    }
    return user;
}

interface FieldMock {
    Name: string;
    Dirty: boolean;
    OldValue: unknown;
    Value: unknown;
}

interface ParticipantBuilderOptions {
    provider: IMetadataProvider;
    actor: UserInfo | null;
    isSaved: boolean;
    agentChannelId: string;
    userId: string;
    role?: 'Initiator' | 'Participant';
    dirtyFields?: Partial<Record<'AgentChannelID' | 'UserID' | 'Role' | 'AgentID' | 'LastSeenDetailID', { oldValue: unknown; value: unknown }>>;
    txVariables?: Array<{ EntityObject: object; Type: 'Define' | 'Use'; FieldName: string }>;
}

function buildParticipantEntity(opts: ParticipantBuilderOptions): {
    entity: MJAgentChannelParticipantEntityServer;
    history: BaseEntityResult[];
} {
    const entity = Object.create(MJAgentChannelParticipantEntityServer.prototype) as MJAgentChannelParticipantEntityServer;
    const history: BaseEntityResult[] = [];
    const fields = new Map<string, FieldMock>([
        ['ID', { Name: 'ID', Dirty: false, OldValue: opts.isSaved ? PART_ROW_ID : null, Value: PART_ROW_ID }],
        ['AgentChannelID', { Name: 'AgentChannelID', Dirty: false, OldValue: opts.isSaved ? opts.agentChannelId : null, Value: opts.agentChannelId }],
        ['UserID', { Name: 'UserID', Dirty: false, OldValue: opts.isSaved ? opts.userId : null, Value: opts.userId }],
        ['AgentID', { Name: 'AgentID', Dirty: false, OldValue: opts.isSaved ? AGENT_ID : null, Value: AGENT_ID }],
        ['Role', { Name: 'Role', Dirty: false, OldValue: opts.isSaved ? (opts.role ?? 'Participant') : null, Value: opts.role ?? 'Participant' }],
        ['LastSeenDetailID', { Name: 'LastSeenDetailID', Dirty: false, OldValue: null, Value: null }],
    ]);
    if (opts.dirtyFields) {
        for (const [name, change] of Object.entries(opts.dirtyFields)) {
            if (change) {
                fields.set(name, { Name: name, Dirty: true, OldValue: change.oldValue, Value: change.value });
            }
        }
    }

    Object.defineProperties(entity, {
        ID: { value: PART_ROW_ID, writable: true, configurable: true },
        AgentChannelID: {
            get: () => fields.get('AgentChannelID')?.Value as string,
            set: (v: string) => {
                const f = fields.get('AgentChannelID');
                if (f) f.Value = v;
            },
            configurable: true,
        },
        UserID: {
            get: () => fields.get('UserID')?.Value as string,
            set: (v: string) => {
                const f = fields.get('UserID');
                if (f) f.Value = v;
            },
            configurable: true,
        },
        AgentID: { value: AGENT_ID, writable: true, configurable: true },
        Role: {
            get: () => fields.get('Role')?.Value as 'Initiator' | 'Participant',
            set: (v: 'Initiator' | 'Participant') => {
                const f = fields.get('Role');
                if (f) f.Value = v;
            },
            configurable: true,
        },
        IsSaved: { value: opts.isSaved, writable: true, configurable: true },
        ContextCurrentUser: { value: opts.actor, writable: true, configurable: true },
        ProviderToUse: { value: opts.provider, configurable: true },
        TransactionGroup: {
            value: opts.txVariables ? { Variables: opts.txVariables } : null,
            writable: true,
            configurable: true,
        },
        GetFieldByName: {
            value: (name: string) => fields.get(name),
            configurable: true,
        },
        RegisterResultHistoryEntry: {
            value: (entry: BaseEntityResult) => history.push(entry),
            configurable: true,
        },
        LatestResult: {
            get: () => (history.length > 0 ? history[history.length - 1] : null),
            configurable: true,
        },
    });
    return { entity, history };
}

function buildMockChannelProvider(): IMetadataProvider {
    const provider = {
        ProviderType: 'Database',
        RunView: vi.fn(async (params: RunViewParams) => {
            const filter = String(params.ExtraFilter ?? '');
            if (params.EntityName === 'MJ: Conversations') {
                if (filter.includes(CHANNEL_ACTIVE_ID)) {
                    return { Success: true, Results: [{ ID: CHANNEL_ACTIVE_ID, UserID: ALICE_OWNER_ID, __mj_DeletedAt: null }] };
                }
                if (filter.includes(CHANNEL_DELETED_ID)) {
                    return { Success: true, Results: [{ ID: CHANNEL_DELETED_ID, UserID: ALICE_OWNER_ID, __mj_DeletedAt: new Date() }] };
                }
                return { Success: true, Results: [] };
            }
            if (params.EntityName === 'MJ: Agent Channels') {
                if (filter.includes(CHANNEL_ACTIVE_ID)) {
                    return { Success: true, Results: [{ ID: CHANNEL_ACTIVE_ID, __mj_DeletedAt: null }] };
                }
                if (filter.includes(CHANNEL_DELETED_ID)) {
                    return { Success: true, Results: [{ ID: CHANNEL_DELETED_ID, __mj_DeletedAt: new Date() }] };
                }
                return { Success: true, Results: [] };
            }
            if (params.EntityName === 'MJ: Agent Channel Participants') {
                if (filter.includes(CHANNEL_ACTIVE_ID) && filter.includes(BOB_INITIATOR_ID)) {
                    return { Success: true, Results: [{ ID: 'p-bob', Role: 'Initiator', AgentChannelID: CHANNEL_ACTIVE_ID, UserID: BOB_INITIATOR_ID }] };
                }
                if (filter.includes(CHANNEL_ACTIVE_ID) && filter.includes(CHARLIE_PARTICIPANT_ID)) {
                    return { Success: true, Results: [{ ID: 'p-charlie', Role: 'Participant', AgentChannelID: CHANNEL_ACTIVE_ID, UserID: CHARLIE_PARTICIPANT_ID }] };
                }
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        }),
    };
    return provider as unknown as IMetadataProvider;
}

describe('MJAgentChannelParticipantEntityServer (F-01 / H2)', () => {
    const systemUser = makeUser(SYSTEM_ID, 'Owner');
    const ownerTypeUser = makeUser(OWNER_TYPE_ID, 'Owner');
    const aliceOwner = makeUser(ALICE_OWNER_ID, 'User');
    const bobInitiator = makeUser(BOB_INITIATOR_ID, 'User');
    const charlieParticipant = makeUser(CHARLIE_PARTICIPANT_ID, 'User');
    const malloryOutsider = makeUser(MALLORY_OUTSIDER_ID, 'User');
    const anonUser = makeUser(MALLORY_OUTSIDER_ID, 'User', true);

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function setupSystemMocks() {
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && UUIDsEqual(u.ID, SYSTEM_ID))
        );
        vi.spyOn(MJAgentChannelParticipantEntity.prototype, 'Validate').mockReturnValue({ Success: true, Errors: [] });
        vi.spyOn(MJAgentChannelParticipantEntity.prototype, 'ValidateAsync').mockImplementation(async () => ({ Success: true, Errors: [] }));
        const superSave = vi.spyOn(MJAgentChannelParticipantEntity.prototype, 'Save').mockResolvedValue(true);
        const superDelete = vi.spyOn(MJAgentChannelParticipantEntity.prototype, 'Delete').mockResolvedValue(true);
        return { superSave, superDelete };
    }

    it('rejects arbitrary non-system caller self-enrollment into a private Agent Channel in Save() and ValidateAsync()', async () => {
        const { superSave } = setupSystemMocks();
        const provider = buildMockChannelProvider();

        const { entity, history } = buildParticipantEntity({
            provider,
            actor: malloryOutsider,
            isSaved: false,
            agentChannelId: CHANNEL_ACTIVE_ID,
            userId: MALLORY_OUTSIDER_ID,
            role: 'Participant',
        });

        expect(await entity.Save()).toBe(false);
        expect(history[0]?.Message).toMatch(/Only the Agent Channel owner or an existing Initiator/i);
        expect(superSave).not.toHaveBeenCalled();

        const valResult = await entity.ValidateAsync();
        expect(valResult.Success).toBe(false);
        expect(valResult.Errors[0]?.Message).toMatch(/Only the Agent Channel owner or an existing Initiator/i);
    });

    it('rejects a regular Participant (non-Initiator) from adding new participants', async () => {
        const { superSave } = setupSystemMocks();
        const provider = buildMockChannelProvider();

        const { entity } = buildParticipantEntity({
            provider,
            actor: charlieParticipant,
            isSaved: false,
            agentChannelId: CHANNEL_ACTIVE_ID,
            userId: MALLORY_OUTSIDER_ID,
        });

        expect(await entity.Save()).toBe(false);
        expect(superSave).not.toHaveBeenCalled();
    });

    it('allows channel owner, existing Initiator, System, and Owner-type callers to add participants to an active channel', async () => {
        const { superSave } = setupSystemMocks();
        const provider = buildMockChannelProvider();

        for (const actor of [aliceOwner, bobInitiator, systemUser, ownerTypeUser]) {
            const { entity } = buildParticipantEntity({
                provider,
                actor,
                isSaved: false,
                agentChannelId: CHANNEL_ACTIVE_ID,
                userId: MALLORY_OUTSIDER_ID,
            });
            expect(await entity.Save()).toBe(true);
        }
        expect(superSave).toHaveBeenCalledTimes(4);
    });

    it('rejects adding, modifying, or deleting participants on a soft-deleted or missing Agent Channel', async () => {
        const { superSave, superDelete } = setupSystemMocks();
        const provider = buildMockChannelProvider();

        for (const channelId of [CHANNEL_DELETED_ID, CHANNEL_MISSING_ID]) {
            const createAttempt = buildParticipantEntity({
                provider,
                actor: aliceOwner,
                isSaved: false,
                agentChannelId: channelId,
                userId: CHARLIE_PARTICIPANT_ID,
            });
            expect(await createAttempt.entity.Save()).toBe(false);
            expect(createAttempt.history[0]?.Message).toMatch(/missing or deleted/i);

            const deleteAttempt = buildParticipantEntity({
                provider,
                actor: aliceOwner,
                isSaved: true,
                agentChannelId: channelId,
                userId: CHARLIE_PARTICIPANT_ID,
            });
            expect(await deleteAttempt.entity.Delete()).toBe(false);
            expect(deleteAttempt.history[0]?.Message).toMatch(/missing or deleted/i);
        }
        expect(superSave).not.toHaveBeenCalled();
        expect(superDelete).not.toHaveBeenCalled();
    });

    it('blocks anonymous callers and transaction-variable tampering on AgentChannelID, UserID, Role, and ID', async () => {
        const { superSave } = setupSystemMocks();
        const provider = buildMockChannelProvider();

        const anonAttempt = buildParticipantEntity({
            provider,
            actor: anonUser,
            isSaved: false,
            agentChannelId: CHANNEL_ACTIVE_ID,
            userId: MALLORY_OUTSIDER_ID,
        });
        expect(await anonAttempt.entity.Save()).toBe(false);

        for (const fieldName of ['AgentChannelID', 'UserID', 'Role', 'AgentID', 'ID']) {
            const { entity } = buildParticipantEntity({
                provider,
                actor: aliceOwner,
                isSaved: false,
                agentChannelId: CHANNEL_ACTIVE_ID,
                userId: CHARLIE_PARTICIPANT_ID,
            });
            Object.defineProperty(entity, 'TransactionGroup', {
                value: { Variables: [{ EntityObject: entity, Type: 'Use', FieldName: fieldName }] },
                configurable: true,
            });
            expect(entity.Validate().Success).toBe(false);
            expect(await entity.Save()).toBe(false);
        }
        expect(superSave).not.toHaveBeenCalled();
    });

    it('P2-6: initiator lookup filters Role = Initiator in SQL so dual-row participants are never masked by MaxRows: 1', async () => {
        const { superSave } = setupSystemMocks();
        const participantFilters: string[] = [];
        const dualRowProvider = {
            ProviderType: 'Database',
            RunView: vi.fn(async (params: RunViewParams) => {
                const filter = String(params.ExtraFilter ?? '');
                if (params.EntityName === 'MJ: Conversations') {
                    return { Success: true, Results: [{ ID: CHANNEL_ACTIVE_ID, UserID: ALICE_OWNER_ID, __mj_DeletedAt: null }] };
                }
                if (params.EntityName === 'MJ: Agent Channels') {
                    return { Success: true, Results: [{ ID: CHANNEL_ACTIVE_ID, __mj_DeletedAt: null }] };
                }
                if (params.EntityName === 'MJ: Agent Channel Participants') {
                    participantFilters.push(filter);
                    // Simulate Bob having BOTH a 'Participant' row (returned first without Role filter) and an 'Initiator' row!
                    const allRows = [
                        { ID: 'p-bob-part', Role: 'Participant', AgentChannelID: CHANNEL_ACTIVE_ID, UserID: BOB_INITIATOR_ID },
                        { ID: 'p-bob-init', Role: 'Initiator', AgentChannelID: CHANNEL_ACTIVE_ID, UserID: BOB_INITIATOR_ID },
                    ];
                    const filtered = filter.includes("Role = 'Initiator'")
                        ? allRows.filter((r) => r.Role === 'Initiator')
                        : allRows;
                    return { Success: true, Results: filtered.slice(0, params.MaxRows ?? filtered.length) };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const { entity } = buildParticipantEntity({
            provider: dualRowProvider,
            actor: bobInitiator,
            isSaved: false,
            agentChannelId: CHANNEL_ACTIVE_ID,
            userId: MALLORY_OUTSIDER_ID,
        });
        expect(await entity.Save()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(1);
        expect(participantFilters[0]).toContain("Role = 'Initiator'");
    });

    it('blocks regular participant from escalating Role or mutating AgentChannelID/UserID, while allowing own LastSeenDetailID update', async () => {
        const { superSave } = setupSystemMocks();
        const provider = buildMockChannelProvider();

        const escalateRole = buildParticipantEntity({
            provider,
            actor: charlieParticipant,
            isSaved: true,
            agentChannelId: CHANNEL_ACTIVE_ID,
            userId: CHARLIE_PARTICIPANT_ID,
            role: 'Initiator',
            dirtyFields: { Role: { oldValue: 'Participant', value: 'Initiator' } },
        });
        expect(await escalateRole.entity.Save()).toBe(false);
        expect(escalateRole.history[0]?.Message).toMatch(/Role or AgentID/i);

        const moveChannel = buildParticipantEntity({
            provider,
            actor: aliceOwner,
            isSaved: true,
            agentChannelId: CHANNEL_ACTIVE_ID,
            userId: CHARLIE_PARTICIPANT_ID,
            dirtyFields: { AgentChannelID: { oldValue: CHANNEL_ACTIVE_ID, value: CHANNEL_DELETED_ID } },
        });
        expect(await moveChannel.entity.Save()).toBe(false);
        expect(moveChannel.history[0]?.Message).toMatch(/immutable/i);

        const markRead = buildParticipantEntity({
            provider,
            actor: charlieParticipant,
            isSaved: true,
            agentChannelId: CHANNEL_ACTIVE_ID,
            userId: CHARLIE_PARTICIPANT_ID,
            dirtyFields: { LastSeenDetailID: { oldValue: null, value: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1' } },
        });
        expect(await markRead.entity.Save()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(1);
    });

    it('enforces Delete() authorization: allows self, owner, Initiator, System/Owner; rejects outsider or non-initiator removing someone else', async () => {
        const { superDelete } = setupSystemMocks();
        const provider = buildMockChannelProvider();

        // Outsider trying to delete Charlie -> REJECTED
        const outsiderDel = buildParticipantEntity({
            provider,
            actor: malloryOutsider,
            isSaved: true,
            agentChannelId: CHANNEL_ACTIVE_ID,
            userId: CHARLIE_PARTICIPANT_ID,
        });
        expect(await outsiderDel.entity.Delete()).toBe(false);

        // Regular participant Charlie trying to remove Bob -> REJECTED
        const peerDel = buildParticipantEntity({
            provider,
            actor: charlieParticipant,
            isSaved: true,
            agentChannelId: CHANNEL_ACTIVE_ID,
            userId: BOB_INITIATOR_ID,
        });
        expect(await peerDel.entity.Delete()).toBe(false);
        expect(superDelete).not.toHaveBeenCalled();

        // Self (Charlie), Channel Owner (Alice), Initiator (Bob), System, Owner-type -> ALLOWED
        for (const actor of [charlieParticipant, aliceOwner, bobInitiator, systemUser, ownerTypeUser]) {
            const del = buildParticipantEntity({
                provider,
                actor,
                isSaved: true,
                agentChannelId: CHANNEL_ACTIVE_ID,
                userId: CHARLIE_PARTICIPANT_ID,
            });
            expect(await del.entity.Delete()).toBe(true);
        }
        expect(superDelete).toHaveBeenCalledTimes(5);
    });
});
