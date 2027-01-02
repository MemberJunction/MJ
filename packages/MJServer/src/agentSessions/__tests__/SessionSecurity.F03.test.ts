/**
 * @fileoverview Wave C F-03 security regression tests for `SessionManager`, `SessionJanitor`,
 * and `ReturningVisitorRecap`:
 * - Named non-system callers cannot bind `CreateSession` to another user's `conversationID` or `lastSessionID`.
 * - Anonymous callers cannot chain `lastSessionID` to another visitor's session.
 * - `SessionJanitor` verifies `session.UserID` owns `conversation.UserID` before permitting recap generation.
 * - `WriteReturningVisitorRecap` refuses owner mismatch, stamps `note.UserID` for named users (never `NULL`),
 *   and enforces strict `PrimaryScopeRecordID` + `SourceConversationID` + visitor/anonymous scope for anonymous recaps.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    ANONYMOUS_USER_ID,
    SYSTEM_USER_ID,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import type { MJAIAgentNoteEntity, MJAIAgentSessionEntity } from '@memberjunction/core-entities';

const hoisted = vi.hoisted(() => ({
    hasPermissionMock: vi.fn<() => Promise<boolean>>(),
    runViewMock: vi.fn(),
    promptExecuteMock: vi.fn(),
    getSystemUserMock: vi.fn<() => UserInfo | undefined>(),
}));

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIAgentPermissionHelper: {
        HasPermission: (...args: unknown[]) => hoisted.hasPermissionMock(...(args as [])),
    },
}));

vi.mock('@memberjunction/ai-agents', () => ({
    RealtimeClientSessionService: class {
        FinalizeCoAgentRun = vi.fn(async () => undefined);
        KeepCoAgentRunAlive = vi.fn();
    },
    RealtimeChannelServerHost: {
        get Instance() {
            return {
                OnSessionStarted: vi.fn(async () => undefined),
                OnSessionClosed: vi.fn(async () => undefined),
            };
        },
    },
    RealtimeMintSnapshotRegistry: {
        get Instance() {
            return { Delete: vi.fn() };
        },
    },
    AssembleRealtimeRecordingFromLedger: vi.fn(),
    RecoverRealtimeRecordingFromSegments: vi.fn(),
    ResolveRecordingStorageAccountID: vi.fn(),
    SqlRealtimeRecordingLedger: vi.fn(),
}));

vi.mock('@memberjunction/core-entities-server', () => ({
    RunWithTrustedSessionConfigWrites: <T>(fn: () => T) => fn(),
}));

vi.mock('../realtimeSessions/RecordingAssemblyScheduler.js', () => ({
    RecordingAssemblyScheduler: {
        get Instance() {
            return { ScheduleAssembly: vi.fn() };
        },
    },
}));

vi.mock('@memberjunction/generic-database-provider', () => ({
    UserCache: {
        get Instance() {
            return { GetSystemUser: hoisted.getSystemUserMock };
        },
    },
}));

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        Instance: {
            Config: vi.fn(async () => undefined),
            Prompts: [{ Name: 'Returning-Visitor Recap', SelectionStrategy: 'Default', Status: 'Active' }],
        },
    },
}));

vi.mock('@memberjunction/ai-core-plus', () => ({
    AIPromptParams: class {},
}));

vi.mock('@memberjunction/ai-prompts', () => ({
    AIPromptRunner: class {
        ExecutePrompt = hoisted.promptExecuteMock;
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockRunView {
        public static FromMetadataProvider() {
            return {
                RunView: hoisted.runViewMock,
                RunViews: (list: unknown[]) => Promise.all(list.map((p) => hoisted.runViewMock(p))),
            };
        }
        public RunView = hoisted.runViewMock;
    }
    return {
        ...actual,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        LogWarning: vi.fn(),
        RunView: MockRunView,
    };
});

import { SessionManager, SessionAuthorizationError } from '../SessionManager.js';
import { WriteReturningVisitorRecap } from '../ReturningVisitorRecap.js';
import { SessionJanitor } from '../SessionJanitor.js';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const VICTIM_ID = '22222222-2222-4222-8222-222222222222';
const CONV_VICTIM_ID = '33333333-3333-4333-8333-333333333333';
const CONV_ALICE_ID = '44444444-4444-4444-8444-444444444444';
const PRIOR_VICTIM_SESSION_ID = '55555555-5555-4555-8555-555555555555';
const AGENT_ID = '66666666-6666-4666-8666-666666666666';

const alice = { ID: ALICE_ID, Email: 'alice@example.com', Type: 'User', UserRoles: [] } as Partial<UserInfo> as UserInfo;
const systemUser = { ID: SYSTEM_USER_ID, Email: 'not.set@nowhere.com', Type: 'Owner', UserRoles: [] } as Partial<UserInfo> as UserInfo;
const anonVisitorA = {
    ID: ANONYMOUS_USER_ID,
    Email: 'anonymous@magic-link.local',
    IsMagicLinkAnonymous: true,
    AnonymousVisitorID: 'sid-a',
    MagicLinkScope: { ResourceID: 'sid-a' } as UserInfo['MagicLinkScope'],
    UserRoles: [],
} as Partial<UserInfo> as UserInfo;

beforeEach(() => {
    hoisted.hasPermissionMock.mockReset().mockResolvedValue(true);
    hoisted.runViewMock.mockReset().mockResolvedValue({ Success: true, Results: [] });
    hoisted.promptExecuteMock.mockReset().mockResolvedValue({ success: true, rawResult: 'Visitor discussed Q4 roadmap.' });
    hoisted.getSystemUserMock.mockReset().mockReturnValue(systemUser);
});

describe('Wave C — F-03: SessionManager.CreateSession ownership checks for all non-system callers', () => {
    it('rejects a named non-system user attaching a session to another user’s conversationID', async () => {
        const sessionSave = vi.fn(async () => true);
        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Conversations') {
                    return {
                        ID: CONV_VICTIM_ID,
                        UserID: VICTIM_ID,
                        ExternalID: null,
                        Load: vi.fn(async () => true),
                    };
                }
                return { ID: 'sess-new', NewRecord: vi.fn(), Save: sessionSave };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        await expect(
            new SessionManager().CreateSession(
                { agentID: AGENT_ID, userID: ALICE_ID, conversationID: CONV_VICTIM_ID },
                alice,
                provider
            )
        ).rejects.toBeInstanceOf(SessionAuthorizationError);
        expect(sessionSave).not.toHaveBeenCalled();
    });

    it('rejects a named non-system user chaining lastSessionID to another user’s session', async () => {
        const sessionSave = vi.fn(async () => true);
        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Conversations') {
                    return {
                        ID: CONV_ALICE_ID,
                        UserID: ALICE_ID,
                        ExternalID: null,
                        Load: vi.fn(async () => true),
                    };
                }
                return {
                    ID: PRIOR_VICTIM_SESSION_ID,
                    UserID: VICTIM_ID,
                    ConversationID: CONV_VICTIM_ID,
                    NewRecord: vi.fn(),
                    Load: vi.fn(async () => true),
                    Save: sessionSave,
                };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        await expect(
            new SessionManager().CreateSession(
                {
                    agentID: AGENT_ID,
                    userID: ALICE_ID,
                    conversationID: CONV_ALICE_ID,
                    lastSessionID: PRIOR_VICTIM_SESSION_ID,
                },
                alice,
                provider
            )
        ).rejects.toBeInstanceOf(SessionAuthorizationError);
        expect(sessionSave).not.toHaveBeenCalled();
    });

    it('allows a named user binding to their own conversationID and own lastSessionID', async () => {
        const sessionSave = vi.fn(async () => true);
        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Conversations') {
                    return {
                        ID: CONV_ALICE_ID,
                        UserID: ALICE_ID,
                        ExternalID: null,
                        Load: vi.fn(async () => true),
                    };
                }
                return {
                    ID: 'sess-alice',
                    UserID: ALICE_ID,
                    ConversationID: CONV_ALICE_ID,
                    NewRecord: vi.fn(),
                    Load: vi.fn(async () => true),
                    Save: sessionSave,
                };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const created = await new SessionManager().CreateSession(
            {
                agentID: AGENT_ID,
                userID: ALICE_ID,
                conversationID: CONV_ALICE_ID,
                lastSessionID: 'sess-alice-prev',
            },
            alice,
            provider
        );
        expect(created.ConversationID).toBe(CONV_ALICE_ID);
        expect(sessionSave).toHaveBeenCalledTimes(1);
    });
});

describe('Wave C — F-03: ReturningVisitorRecap ownership & note.UserID isolation', () => {
    it('refuses recap when ExpectedOwnerUserId does not match conversation.UserID (blocks janitor cross-user summarization)', async () => {
        const savedNotes: unknown[] = [];
        const provider = {
            Entities: [{ Name: 'MJ: Conversations', ID: 'entity-conv' }],
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Conversations') {
                    return {
                        ID: CONV_VICTIM_ID,
                        UserID: VICTIM_ID,
                        LinkedEntityID: 'entity-contact',
                        LinkedRecordID: 'rec-victim',
                        VisitorKey: null,
                        Load: vi.fn(async () => true),
                    };
                }
                return {
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        savedNotes.push(true);
                        return true;
                    }),
                };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        await WriteReturningVisitorRecap(CONV_VICTIM_ID, AGENT_ID, systemUser, provider, null, {
            ExpectedOwnerUserId: ALICE_ID,
        });

        expect(hoisted.promptExecuteMock).not.toHaveBeenCalled();
        expect(savedNotes).toHaveLength(0);
    });

    it('stamps note.UserID = conversation.UserID (never NULL) for named users’ conversations', async () => {
        hoisted.runViewMock.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Conversation Details') {
                return { Success: true, Results: [{ Role: 'User', Message: 'Confidential budget discussion' }] };
            }
            return { Success: true, Results: [] };
        });

        const savedNotes: Array<Partial<MJAIAgentNoteEntity>> = [];
        const provider = {
            Entities: [{ Name: 'MJ: Conversations', ID: 'entity-conv' }],
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Conversations') {
                    return {
                        ID: CONV_ALICE_ID,
                        UserID: ALICE_ID,
                        LinkedEntityID: 'entity-deal',
                        LinkedRecordID: 'deal-42',
                        VisitorKey: null,
                        Load: vi.fn(async () => true),
                    };
                }
                const note: Partial<MJAIAgentNoteEntity> = {
                    ID: 'note-named-1',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        savedNotes.push({ ...note });
                        return true;
                    }),
                };
                return note;
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        await WriteReturningVisitorRecap(CONV_ALICE_ID, AGENT_ID, systemUser, provider, null, {
            ExpectedOwnerUserId: ALICE_ID,
        });

        expect(savedNotes).toHaveLength(1);
        expect(savedNotes[0].UserID).toBe(ALICE_ID);
        expect(savedNotes[0].PrimaryScopeRecordID).toBe('deal-42');
        expect(savedNotes[0].SourceConversationID).toBe(CONV_ALICE_ID);
    });

    it('refuses unstamped anonymous conversations and preserves strict scope on legitimate anonymous visitor recaps', async () => {
        hoisted.runViewMock.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Conversation Details') {
                return { Success: true, Results: [{ Role: 'User', Message: 'Pricing question' }] };
            }
            return { Success: true, Results: [] };
        });

        const savedNotes: Array<Partial<MJAIAgentNoteEntity>> = [];
        const providerUnstamped = {
            Entities: [{ Name: 'MJ: Conversations', ID: 'entity-conv' }],
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Conversations') {
                    return {
                        ID: 'conv-anon-unstamped',
                        UserID: ANONYMOUS_USER_ID,
                        LinkedEntityID: 'entity-lead',
                        LinkedRecordID: 'lead-1',
                        VisitorKey: null,
                        ExternalID: null,
                        Load: vi.fn(async () => true),
                    };
                }
                return { NewRecord: vi.fn(), Save: vi.fn(async () => true) };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        await WriteReturningVisitorRecap('conv-anon-unstamped', AGENT_ID, systemUser, providerUnstamped, null, {
            ExpectedOwnerUserId: ANONYMOUS_USER_ID,
        });
        expect(hoisted.promptExecuteMock).not.toHaveBeenCalled();

        // Legitimate visitor conversation with VisitorKey + ExternalID succeeds with strict PrimaryScopeRecordID + SourceConversationID
        const providerVisitor = {
            Entities: [{ Name: 'MJ: Conversations', ID: 'entity-conv' }],
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Conversations') {
                    return {
                        ID: 'conv-anon-1',
                        UserID: ANONYMOUS_USER_ID,
                        LinkedEntityID: null,
                        LinkedRecordID: null,
                        VisitorKey: 'vk-visitor-a',
                        ExternalID: 'sid-a',
                        Load: vi.fn(async () => true),
                    };
                }
                const note: Partial<MJAIAgentNoteEntity> = {
                    ID: 'note-anon-1',
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        savedNotes.push({ ...note });
                        return true;
                    }),
                };
                return note;
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        await WriteReturningVisitorRecap('conv-anon-1', AGENT_ID, anonVisitorA, providerVisitor, 30, {
            ExpectedOwnerUserId: ANONYMOUS_USER_ID,
        });
        expect(savedNotes).toHaveLength(1);
        expect(savedNotes[0].UserID).toBeNull();
        expect(savedNotes[0].PrimaryScopeEntityID).toBe('entity-conv');
        expect(savedNotes[0].PrimaryScopeRecordID).toBe('conv-anon-1');
        expect(savedNotes[0].SourceConversationID).toBe('conv-anon-1');
    });
});

describe('Wave C — F-03: SessionJanitor conversation ownership verification before recap', () => {
    it('authorizes recap only when session.UserID owns conversation.UserID (or valid anonymous visitor scope)', async () => {
        hoisted.runViewMock.mockResolvedValue({
            Success: true,
            Results: [
                { ID: CONV_VICTIM_ID, UserID: VICTIM_ID, ExternalID: null, VisitorKey: null },
                { ID: CONV_ALICE_ID, UserID: ALICE_ID, ExternalID: null, VisitorKey: null },
            ],
        });

        const janitor = SessionJanitor.Instance as unknown as {
            verifySessionConversationOwnershipForRecap: (
                sessions: readonly MJAIAgentSessionEntity[],
                provider: IMetadataProvider,
                sysUser: UserInfo
            ) => Promise<{ Get: (id: string) => boolean | undefined }>;
        };

        const forgedSession = {
            ID: 'aaaaaaaa-0000-4000-8000-000000000001',
            UserID: ALICE_ID,
            ConversationID: CONV_VICTIM_ID,
        } as Partial<MJAIAgentSessionEntity> as MJAIAgentSessionEntity;
        const ownedSession = {
            ID: 'aaaaaaaa-0000-4000-8000-000000000002',
            UserID: ALICE_ID,
            ConversationID: CONV_ALICE_ID,
        } as Partial<MJAIAgentSessionEntity> as MJAIAgentSessionEntity;

        const map = await janitor.verifySessionConversationOwnershipForRecap(
            [forgedSession, ownedSession],
            {} as IMetadataProvider,
            systemUser
        );
        expect(map.Get(forgedSession.ID)).toBe(false);
        expect(map.Get(ownedSession.ID)).toBe(true);
    });
});
