import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CARDS_CHANNEL_KEY, CARDS_STATE_SCHEMA_VERSION } from '@memberjunction/ai-core-plus';
import { type IMetadataProvider, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    AI_AGENT_SESSION_CHANNEL_ENTITY,
    AI_AGENT_SESSION_ENTITY,
    AttachNotetakerLiveAgentSession,
    LoadNotetakerSessionCardContext,
    NOTETAKER_LIVE_AGENT_SESSION_CONFIG_KEY,
    NOTETAKER_NOTE_ENTITY,
    NOTETAKER_PARTICIPANT_ENTITY,
    NOTETAKER_SESSION_ENTITY,
    NOTETAKER_TRANSCRIPT_ENTITY,
    NOTETAKER_TRANSCRIPT_SEGMENT_ENTITY,
    NOTETAKER_TYPE_ENTITY,
    NotetakerPolicyError,
    ReadAttachedLiveAgentSessionId,
    StandardNotetaker,
} from '../notetaker';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const NOTETAKER_SESSION_ID = '33333333-3333-4333-8333-333333333333';
const LIVE_AGENT_SESSION_ID = '44444444-4444-4444-8444-444444444444';
const TRANSCRIPT_ID = '55555555-5555-4555-8555-555555555555';
const RUN_ID = '66666666-6666-4666-8666-666666666666';
const TYPE_ID = '77777777-7777-4777-8777-777777777777';
const NOTE_ID = '88888888-8888-4888-8888-888888888888';

function makeUser(id: string, name: string): UserInfo {
    return new UserInfo(null, { ID: id, Name: name, Type: 'User', UserRoles: [] });
}

describe('LoadNotetakerSessionCardContext & AttachNotetakerLiveAgentSession', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(makeUser(OWNER_ID, 'System'));
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);
    });

    it('prioritizes Pinned > Upvoted > Opened cards, strictly excludes Dismissed & Downvoted cards, and strips unverified EntityLinks', async () => {
        const owner = makeUser(OWNER_ID, 'Alice');
        const persistedCardsState = {
            SchemaVersion: CARDS_STATE_SCHEMA_VERSION,
            DismissedCount: 1,
            Cards: [
                {
                    ID: 'card-regular',
                    Kind: 'info',
                    Format: 'structured',
                    Title: 'Regular Card',
                    Body: 'General note',
                    TimestampMs: 1000,
                    Pinned: false,
                    Dismissed: false,
                    EntityLink: {
                        EntityName: 'CRM: Accounts',
                        RecordID: 'fake-unverified-id',
                        DisplayText: 'Unverified Account',
                        Verified: false,
                    },
                },
                {
                    ID: 'card-opened',
                    Kind: 'info',
                    Format: 'structured',
                    Title: 'Opened Reference',
                    Opened: true,
                    TimestampMs: 1100,
                    Pinned: false,
                    Dismissed: false,
                },
                {
                    ID: 'card-upvoted',
                    Kind: 'suggestion',
                    Format: 'structured',
                    Title: 'Upvoted Talking Point',
                    Feedback: 'up',
                    TimestampMs: 1200,
                    Pinned: false,
                    Dismissed: false,
                    ProposedActions: [
                        {
                            ID: 'act-verified',
                            Label: 'Open Deal',
                            Kind: 'open-entity',
                            EntityName: 'CRM: Deals',
                            RecordID: 'deal-1',
                            Verified: true,
                        },
                        {
                            ID: 'act-forged',
                            Label: 'Forged Deal',
                            Kind: 'open-entity',
                            EntityName: 'CRM: Deals',
                            RecordID: 'deal-forged',
                            Verified: false,
                        },
                    ],
                },
                {
                    ID: 'card-pinned',
                    Kind: 'coaching',
                    Format: 'structured',
                    Title: 'Pinned Renewal Terms',
                    Body: 'Renewal closes Dec 31',
                    Reason: 'Speaker asked about renewal date',
                    SourceAgentName: 'Chief of Staff',
                    TimestampMs: 900,
                    Pinned: true,
                    Dismissed: false,
                    EntityLink: {
                        EntityName: 'CRM: Contracts',
                        RecordID: 'contract-42',
                        DisplayText: 'Acme 2026 MSA',
                        Verified: true,
                    },
                },
                {
                    ID: 'card-dismissed',
                    Kind: 'warning',
                    Format: 'structured',
                    Title: 'Dismissed Noise',
                    TimestampMs: 2000,
                    Pinned: true,
                    Dismissed: true,
                },
                {
                    ID: 'card-downvoted',
                    Kind: 'suggestion',
                    Format: 'structured',
                    Title: 'Downvoted Hallucination',
                    Feedback: 'down',
                    TimestampMs: 2100,
                    Pinned: false,
                    Dismissed: false,
                },
            ],
        };

        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === AI_AGENT_SESSION_ENTITY) {
                    return {
                        ID: LIVE_AGENT_SESSION_ID,
                        UserID: OWNER_ID,
                        Load: vi.fn(async (id: string) => id === LIVE_AGENT_SESSION_ID),
                    };
                }
                throw new Error(`Unexpected entity: ${entityName}`);
            }),
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === AI_AGENT_SESSION_CHANNEL_ENTITY) {
                    return {
                        Success: true,
                        Results: [
                            { Channel: 'Whiteboard', Config: '{"shapes":[]}' },
                            { Channel: CARDS_CHANNEL_KEY, Config: JSON.stringify(persistedCardsState) },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const result = await LoadNotetakerSessionCardContext(LIVE_AGENT_SESSION_ID, owner, provider);

        // Dismissed + Downvoted cards are strictly excluded
        expect(result.ExcludedCardCount).toBe(2);
        expect(result.CardCitations.map((c) => c.CardID)).toEqual([
            'card-pinned',
            'card-upvoted',
            'card-opened',
            'card-regular',
        ]);

        // Verified links preserved; unverified links strictly stripped
        expect(result.CardCitations[0].VerifiedEntityLinks).toEqual([
            { EntityName: 'CRM: Contracts', RecordID: 'contract-42', DisplayText: 'Acme 2026 MSA' },
        ]);
        expect(result.CardCitations[1].VerifiedEntityLinks).toEqual([
            { EntityName: 'CRM: Deals', RecordID: 'deal-1', DisplayText: 'Open Deal' },
        ]);
        expect(result.CardCitations[3].VerifiedEntityLinks).toEqual([]);

        // Prompt section includes prioritized cards & verified links, excludes dismissed/downvoted/unverified
        expect(result.PromptContextSection).toContain('[PINNED] **Pinned Renewal Terms**');
        expect(result.PromptContextSection).toContain('[CRM: Contracts:contract-42]');
        expect(result.PromptContextSection).toContain('[UPVOTED] **Upvoted Talking Point**');
        expect(result.PromptContextSection).toContain('[CRM: Deals:deal-1]');
        expect(result.PromptContextSection).not.toContain('Dismissed Noise');
        expect(result.PromptContextSection).not.toContain('Downvoted Hallucination');
        expect(result.PromptContextSection).not.toContain('fake-unverified-id');
        expect(result.PromptContextSection).not.toContain('deal-forged');
    });

    it('denies cross-user access when caller does not own the Live Call Agent session', async () => {
        const attacker = makeUser(OTHER_USER_ID, 'Mallory');
        const provider = {
            GetEntityObject: vi.fn(async () => ({
                ID: LIVE_AGENT_SESSION_ID,
                UserID: OWNER_ID, // Owned by Alice, NOT Mallory
                Load: vi.fn(async () => true),
            })),
            RunView: vi.fn(),
        } as unknown as IMetadataProvider;

        await expect(
            LoadNotetakerSessionCardContext(LIVE_AGENT_SESSION_ID, attacker, provider),
        ).rejects.toMatchObject({
            name: 'NotetakerPolicyError',
            Code: 'UNAUTHORIZED',
        });
        expect(provider.RunView).not.toHaveBeenCalled();
    });

    it('attaches an owned LiveAgentSessionID onto a Recording NotetakerSession and refuses cross-user or non-recording attachment', async () => {
        const owner = makeUser(OWNER_ID, 'Alice');
        const systemUser = makeUser(OWNER_ID, 'System');
        const ntSession = {
            ID: NOTETAKER_SESSION_ID,
            OwnerUserID: OWNER_ID,
            Status: 'Recording',
            LiveAgentSessionID: null as string | null,
            ConfigurationJSON: JSON.stringify({ existingKey: true }),
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        let agentSessionOwner = OWNER_ID;

        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === NOTETAKER_SESSION_ENTITY) {
                    return ntSession;
                }
                if (entityName === AI_AGENT_SESSION_ENTITY) {
                    return {
                        ID: LIVE_AGENT_SESSION_ID,
                        UserID: agentSessionOwner,
                        Load: vi.fn(async () => true),
                    };
                }
                throw new Error(`Unexpected entity: ${entityName}`);
            }),
        } as unknown as IMetadataProvider;

        const attached = await AttachNotetakerLiveAgentSession(
            { SessionID: NOTETAKER_SESSION_ID, LiveAgentSessionID: LIVE_AGENT_SESSION_ID },
            owner,
            provider,
            systemUser,
        );
        expect(attached).toEqual({
            SessionID: NOTETAKER_SESSION_ID,
            LiveAgentSessionID: LIVE_AGENT_SESSION_ID,
            Attached: true,
        });
        expect(ntSession.LiveAgentSessionID).toBe(LIVE_AGENT_SESSION_ID);
        expect(ReadAttachedLiveAgentSessionId(ntSession)).toBe(LIVE_AGENT_SESSION_ID);
        expect(ReadAttachedLiveAgentSessionId({ LiveAgentSessionID: LIVE_AGENT_SESSION_ID, ConfigurationJSON: null })).toBe(
            LIVE_AGENT_SESSION_ID,
        );
        expect(JSON.parse(ntSession.ConfigurationJSON)).toEqual({
            existingKey: true,
            [NOTETAKER_LIVE_AGENT_SESSION_CONFIG_KEY]: LIVE_AGENT_SESSION_ID,
        });

        // Cross-user AIAgentSession ownership is denied
        agentSessionOwner = OTHER_USER_ID;
        await expect(
            AttachNotetakerLiveAgentSession(
                { SessionID: NOTETAKER_SESSION_ID, LiveAgentSessionID: LIVE_AGENT_SESSION_ID },
                owner,
                provider,
                systemUser,
            ),
        ).rejects.toBeInstanceOf(NotetakerPolicyError);

        // Non-Recording/Paused NotetakerSession status is rejected
        agentSessionOwner = OWNER_ID;
        ntSession.Status = 'Completed';
        await expect(
            AttachNotetakerLiveAgentSession(
                { SessionID: NOTETAKER_SESSION_ID, LiveAgentSessionID: LIVE_AGENT_SESSION_ID },
                owner,
                provider,
                systemUser,
            ),
        ).rejects.toMatchObject({ Code: 'INVALID_STATE' });
    });

    it('injects LiveCallCardContext into BaseNotetaker.GenerateEnhancedNotes and returns verified CardCitations', async () => {
        const owner = makeUser(OWNER_ID, 'Alice');
        const ntSession = {
            ID: NOTETAKER_SESSION_ID,
            OwnerUserID: OWNER_ID,
            Title: 'Q4 Renewal Call',
            Status: 'Enhancing',
            TranscriptID: TRANSCRIPT_ID,
            NotetakerTypeID: TYPE_ID,
            TemplateID: null,
            ScratchpadMarkdown: 'Follow up on renewal discount',
            ScratchpadAnchorsJSONObject: [],
            LiveAgentSessionID: LIVE_AGENT_SESSION_ID,
            ConfigurationJSON: null,
            ErrorMessage: null,
            __mj_UpdatedAt: new Date(),
            Load: vi.fn(async () => true),
            Save: vi.fn(async () => true),
        };
        const savedNote = {
            ID: NOTE_ID,
            NewRecord: vi.fn(),
            Save: vi.fn(async () => true),
        };

        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === NOTETAKER_SESSION_ENTITY) return ntSession;
                if (entityName === NOTETAKER_TRANSCRIPT_ENTITY) {
                    return {
                        ID: TRANSCRIPT_ID,
                        ActiveTranscriptionRunID: RUN_ID,
                        Status: 'Ready',
                        Load: vi.fn(async () => true),
                    };
                }
                if (entityName === NOTETAKER_TYPE_ENTITY) {
                    return {
                        ID: TYPE_ID,
                        Code: 'Standard',
                        Name: 'Standard',
                        DriverClass: 'StandardNotetaker',
                        EnhancementPromptID: null,
                        Load: vi.fn(async () => true),
                    };
                }
                if (entityName === NOTETAKER_NOTE_ENTITY) return savedNote;
                if (entityName === AI_AGENT_SESSION_ENTITY) {
                    return {
                        ID: LIVE_AGENT_SESSION_ID,
                        UserID: OWNER_ID,
                        Load: vi.fn(async () => true),
                    };
                }
                throw new Error(`Unexpected entity: ${entityName}`);
            }),
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === NOTETAKER_TRANSCRIPT_SEGMENT_ENTITY) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: 'seg-1',
                                Sequence: 1,
                                StartMs: 0,
                                EndMs: 5000,
                                AudioChannel: 'Mic',
                                SpeakerKey: 'You',
                                SpeakerLabel: 'Alice',
                                SpeakerUserID: OWNER_ID,
                                Text: 'Let us confirm the Acme contract renewal.',
                            },
                        ],
                    };
                }
                if (params.EntityName === NOTETAKER_PARTICIPANT_ENTITY) {
                    return { Success: true, Results: [] };
                }
                if (params.EntityName === NOTETAKER_TYPE_ENTITY) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: TYPE_ID,
                                Code: 'Standard',
                                Name: 'Standard',
                                DriverClass: 'StandardNotetaker',
                                EnhancementPromptID: null,
                            },
                        ],
                    };
                }
                if (params.EntityName === NOTETAKER_NOTE_ENTITY) {
                    return { Success: true, Results: [] };
                }
                if (params.EntityName === AI_AGENT_SESSION_CHANNEL_ENTITY) {
                    return {
                        Success: true,
                        Results: [
                            {
                                Channel: CARDS_CHANNEL_KEY,
                                Config: JSON.stringify({
                                    SchemaVersion: CARDS_STATE_SCHEMA_VERSION,
                                    DismissedCount: 0,
                                    Cards: [
                                        {
                                            ID: 'c-pin',
                                            Kind: 'info',
                                            Format: 'structured',
                                            Title: 'Acme Renewal Brief',
                                            Pinned: true,
                                            Dismissed: false,
                                            TimestampMs: 1000,
                                            EntityLink: {
                                                EntityName: 'CRM: Accounts',
                                                RecordID: 'acct-1',
                                                DisplayText: 'Acme Corp',
                                                Verified: true,
                                            },
                                        },
                                    ],
                                }),
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const enhanceNotesSpy = vi.fn(async () => ({
            Success: true,
            MarkdownBody: '# Q4 Renewal Call\nReferenced Acme Corp [CRM: Accounts:acct-1].',
            AIPromptRunID: null,
        }));

        const notetaker = new StandardNotetaker({
            Provider: provider,
            Enhancer: { EnhanceNotes: enhanceNotesSpy },
        });

        const res = await notetaker.GenerateEnhancedNotes({ SessionID: NOTETAKER_SESSION_ID }, owner);

        expect(enhanceNotesSpy).toHaveBeenCalledTimes(1);
        const callParam = enhanceNotesSpy.mock.calls[0][0];
        expect(callParam.LiveCallCardContext).toContain('Acme Renewal Brief');
        expect(callParam.LiveCallCardContext).toContain('[CRM: Accounts:acct-1]');
        expect(callParam.DomainContext.AdditionalPromptContext).toContain('Acme Renewal Brief');
        expect(res.CardCitations).toHaveLength(1);
        expect(res.CardCitations![0].CardID).toBe('c-pin');
        expect(res.CardCitations![0].VerifiedEntityLinks).toEqual([
            { EntityName: 'CRM: Accounts', RecordID: 'acct-1', DisplayText: 'Acme Corp' },
        ]);
    });
});
