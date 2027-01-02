import { describe, it, expect, vi, beforeEach } from 'vitest';

type RunViewResult = { Success: boolean; Results?: unknown[]; ErrorMessage?: string };

const state = vi.hoisted(() => ({
    runView: (): { Success: boolean; Results?: unknown[]; ErrorMessage?: string } => ({ Success: true, Results: [] }),
    lastProcessMessage: null as unknown,
    processMessageResult: { success: true } as unknown,
    /** What the runtime's mention parser reports for the composed text. */
    /** Fires when the mocked runner actually runs, so ordering can be asserted honestly. */
    onProcessMessage: null as (() => void) | null,
    /** What `MentionAutocomplete.getAvailableAgents()` returns to the send path. */
    agentRoster: [] as Array<{ ID: string; Name: string; Description?: string | null }>,
    currentUser: { ID: 'user-1' } as { ID: string } | null,
    defaultAgentResolveCalls: [] as Array<{ explicitAgentId?: string | null; contextUser?: unknown }>,
    parsedMentions: {
        mentions: [],
        agentMention: null,
        userMentions: [],
        entityMentions: [],
        skillMentions: [],
    } as {
        mentions: unknown[];
        agentMention: { id: string } | null;
        userMentions: unknown[];
        entityMentions: unknown[];
        skillMentions: Array<{ id: string }>;
    },
    saveResult: true,
    savedDetails: [] as Array<Record<string, unknown>>,
}));

// SendMessage and ResolveTargetAgent delegate orchestration and default-agent resolution to
// ConversationsRuntime. Mocking that boundary keeps this suite fast and deterministic under Node.
vi.mock('@memberjunction/conversations-runtime', () => {
    class MockDefaultAgentResolver {
        static readonly SETTING_NAME = 'Conversations.DefaultAgentID';
        static readonly LEGACY_USER_SETTING_NAME = 'chat.defaultAgentId';
        static readonly FALLBACK_AGENT_NAME = 'Sage';
        async Resolve(options: { explicitAgentId?: string | null; contextUser?: unknown } = {}) {
            state.defaultAgentResolveCalls.push(options);
            if (options.explicitAgentId) {
                const match = state.agentRoster.find(
                    (a) => a.ID.toLowerCase() === options.explicitAgentId!.toLowerCase(),
                );
                if (match) return match;
            }
            const sage = state.agentRoster.find((a) => (a.Name ?? '').toLowerCase() === 'sage');
            if (sage) return sage;
            throw new Error('DefaultAgentResolver: no default agent configured');
        }
    }
    const defaultAgent = new MockDefaultAgentResolver();
    return {
        DefaultAgentResolver: MockDefaultAgentResolver,
        MentionAutocomplete: {
            Instance: {
                initialize: async () => undefined,
                getAvailableAgents: () => state.agentRoster,
            },
        },
        ConversationsRuntime: {
            Instance: {
                Config: async () => undefined,
                DefaultAgent: defaultAgent,
                Mentions: {
                    parseMentions: (
                        text: string,
                        roster: Array<{ ID: string; Name?: string }>,
                    ) => {
                        if (state.parsedMentions.agentMention || state.parsedMentions.skillMentions.length > 0) {
                            return state.parsedMentions;
                        }
                        const match = text.match(/@([\w-]+)/);
                        if (match) {
                            const needle = match[1].toLowerCase();
                            const found = roster.find((a) =>
                                (a.Name ?? '').toLowerCase().replace(/\s+/g, '').includes(needle),
                            );
                            if (found) {
                                return {
                                    ...state.parsedMentions,
                                    agentMention: { id: found.ID },
                                };
                            }
                        }
                        return state.parsedMentions;
                    },
                },
                AgentRunner: {
                    processMessage: async (input: { onReplyAccepted?: (reply: { ConversationDetailId: string; CreatedAt: Date }) => void }) => {
                        state.onProcessMessage?.();
                        state.lastProcessMessage = input;
                        // The server accepts the run and names the reply row it created.
                        input.onReplyAccepted?.({ ConversationDetailId: 'server-reply-1', CreatedAt: new Date('2026-10-12T10:00:00.000Z') });
                        return state.processMessageResult;
                    },
                },
            },
        },
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    let seq = 0;
    class FakeDetail {
        ID = `detail-${++seq}`;
        ConversationID = '';
        Message = '';
        Role = '';
        Status = '';
        ParentID: string | undefined;
        AgentID: string | undefined;
        UserID: string | undefined;
        HiddenToUser = false;
        LatestResult = { CompleteMessage: 'save blew up' };
        NewRecord(): void {}
        async Save(): Promise<boolean> {
            if (!state.saveResult) return false;
            state.savedDetails.push({
                ID: this.ID, Role: this.Role, Status: this.Status, Message: this.Message,
                ParentID: this.ParentID, AgentID: this.AgentID, UserID: this.UserID,
                ConversationID: this.ConversationID,
            });
            return true;
        }
    }
    class Metadata {
        get CurrentUser() {
            return state.currentUser;
        }
        async GetEntityObject(): Promise<FakeDetail> {
            return new FakeDetail();
        }
    }
    class RunView {
        async RunView(): Promise<RunViewResult> {
            return state.runView();
        }
    }
    return { ...actual, Metadata, RunView };
});

import { GetCachedTargetAgent, GetThinkingAgent, LoadAgents, ResolveTargetAgent, SaveConversationNote, SendMessage } from '@/data/services/agents';

function agentRows(...rows: Array<{ ID: string; Name: string; Description?: string | null; LogoURL?: string; IconClass?: string }>): void {
    // `LoadAgents` now reads the permission-filtered roster from `MentionAutocomplete` rather than
    // running its own unfiltered view, so the pickers and the `@` picker cannot disagree about who
    // the user may address. Seeding both keeps the RunView-based tests in this file honest.
    state.agentRoster = rows;
    state.runView = () => ({ Success: true, Results: rows });
}

beforeEach(() => {
    state.runView = () => ({ Success: true, Results: [] });
    state.agentRoster = [];
    state.defaultAgentResolveCalls = [];
    state.parsedMentions = {
        mentions: [],
        agentMention: null,
        userMentions: [],
        entityMentions: [],
        skillMentions: [],
    };
    // Reset here too: the "no user signed in" test below sets this to null, and without a reset
    // every later test in this file would run as a signed-out user.
    state.currentUser = { ID: 'user-1' };
});

describe('LoadAgents', () => {
    it('maps result rows into AgentOption shape', async () => {
        agentRows(
            { ID: '1', Name: 'Sage', Description: 'default' },
            { ID: '2', Name: 'Research Agent', Description: null },
        );
        const agents = await LoadAgents();
        expect(agents).toEqual([
            { id: '1', name: 'Sage', description: 'default' },
            { id: '2', name: 'Research Agent', description: null },
        ]);
    });

    it('substitutes a placeholder name for unnamed agents', async () => {
        agentRows({ ID: '1', Name: null as unknown as string });
        const agents = await LoadAgents();
        expect(agents[0].name).toBe('(unnamed agent)');
    });

    it('returns nothing rather than throwing when no user is signed in', async () => {
        // `LoadAgents` no longer runs its own view — it reads the permission-filtered roster from
        // `MentionAutocomplete`, so the failure it has to handle is "nobody is signed in yet",
        // which a cold launch hits before the provider has a token.
        state.currentUser = null;
        await expect(LoadAgents()).resolves.toEqual([]);
    });
});

describe('ResolveTargetAgent', () => {
    it('identifies the mentioned agent before sending, including avatar metadata', async () => {
        const avatar = { LogoURL: 'https://example.org/pepper.png', IconClass: 'fa-robot' };
        agentRows({ ID: '1', Name: 'Sage' }, { ID: '2', Name: 'Pepper', ...avatar });
        expect(GetThinkingAgent('Pepper is thinking...')).toMatchObject({ name: 'Pepper', ...avatar });
        expect(GetCachedTargetAgent('hello', '1')).toMatchObject({ name: 'Sage' });
        expect(GetCachedTargetAgent('@Pepper hello', '1')).toMatchObject({ name: 'Pepper', ...avatar });
        expect(await ResolveTargetAgent('@Pepper hello', '1')).toMatchObject({ name: 'Pepper', ...avatar });
    });

    it('returns null when no agents exist', async () => {
        agentRows();
        expect(await ResolveTargetAgent('hello')).toBeNull();
    });

    it('resolves an @mention against the agent roster (ignoring spaces/case)', async () => {
        agentRows({ ID: '1', Name: 'Sage' }, { ID: '2', Name: 'Research Agent' });
        const agent = await ResolveTargetAgent('@research please look into this');
        expect(agent?.id).toBe('2');
    });

    it('lets an @mention outrank the caller’s preferred agent', async () => {
        // Naming someone is the most specific signal a user can give; a stored default must not
        // override what they just typed.
        agentRows({ ID: '1', Name: 'Sage' }, { ID: '2', Name: 'Research Agent' });
        const agent = await ResolveTargetAgent('@research look into this', '1');
        expect(agent?.id).toBe('2');
    });

    it('uses the preferred agent when there is no mention', async () => {
        // The bug this covers: voice mode passed nothing here, so the user's chosen default was
        // ignored and resolution fell through to an alphabetical accident — "Actionsmith" on a
        // stock deployment.
        agentRows({ ID: '1', Name: 'Actionsmith' }, { ID: '2', Name: 'Sage' }, { ID: '3', Name: 'Analyst' });
        const agent = await ResolveTargetAgent('', '3');
        expect(agent?.id).toBe('3');
    });

    it('matches the preferred agent id case-insensitively — UUID casing differs by platform', async () => {
        agentRows({ ID: 'AAAA-BBBB', Name: 'Analyst' }, { ID: '2', Name: 'Sage' });
        expect((await ResolveTargetAgent('', 'aaaa-bbbb'))?.id).toBe('AAAA-BBBB');
    });

    it('falls through to Sage when the preferred agent no longer exists', async () => {
        // A stale preference — an agent since deleted, or access revoked — must not fail the turn.
        agentRows({ ID: '1', Name: 'Actionsmith' }, { ID: '2', Name: 'Sage' });
        const agent = await ResolveTargetAgent('', 'deleted-agent');
        expect(agent?.name).toBe('Sage');
    });

    it('prefers Sage when there is no mention and no preference', async () => {
        // MJ's own code-const fallback, so a mobile turn lands on the same agent a web turn would.
        agentRows({ ID: '1', Name: 'Actionsmith' }, { ID: '2', Name: 'Sage' });
        const agent = await ResolveTargetAgent('just a question');
        expect(agent?.id).toBe('2');
    });

    it('falls back to Sage when an @mention matches nothing', async () => {
        agentRows({ ID: '1', Name: 'Actionsmith' }, { ID: '2', Name: 'Sage' });
        const agent = await ResolveTargetAgent('@nobody are you there');
        expect(agent?.name).toBe('Sage');
    });

    it('falls back to the first agent when the deployment has no Sage', async () => {
        agentRows({ ID: '9', Name: 'Analyst' }, { ID: '8', Name: 'Forecaster' });
        const agent = await ResolveTargetAgent('plain message');
        expect(agent?.id).toBe('9');
    });
});

describe('SendMessage', () => {
    beforeEach(() => {
        state.savedDetails = [];
        state.lastProcessMessage = null;
        state.processMessageResult = { success: true };
    state.parsedMentions = {
        mentions: [],
        agentMention: null,
        userMentions: [],
        entityMentions: [],
        skillMentions: [],
    };
        state.saveResult = true;
    });

    it("saves only the user's row: the agent's reply row is the server's to write", async () => {
        const result = await SendMessage({ conversationId: 'conv-1', text: 'hello' });
        expect(result.success).toBe(true);

        expect(state.savedDetails).toHaveLength(1);
        expect(state.savedDetails[0]).toMatchObject({ Role: 'User', Status: 'Complete', Message: 'hello', UserID: 'user-1' });
    });

    it("hands the user's row to the runtime and no reply row", async () => {
        await SendMessage({ conversationId: 'conv-1', text: 'hi' });
        const input = state.lastProcessMessage as Record<string, unknown> & { message: { ID: string } };
        expect(input.message.ID).toBe(state.savedDetails[0].ID);
        expect(input).not.toHaveProperty('conversationDetailId');
    });

    it('passes an explicit agent through, and leaves resolution to the runtime otherwise', async () => {
        await SendMessage({ conversationId: 'c', text: 'x', agentId: 'agent-7' });
        expect((state.lastProcessMessage as { explicitAgentId: string }).explicitAgentId).toBe('agent-7');

        state.savedDetails = [];
        await SendMessage({ conversationId: 'c', text: 'x' });
        expect((state.lastProcessMessage as { explicitAgentId: string | null }).explicitAgentId).toBeNull();
    });

    it("reports the user's row and the reply row the server named, so a caller can attach files and track the reply", async () => {
        const result = await SendMessage({ conversationId: 'c', text: 'x' });
        expect(result.UserMessageId).toBe(state.savedDetails[0].ID);
        expect(result.AiMessageId).toBe('server-reply-1');
    });

    it('fails cleanly when the user message cannot be saved', async () => {
        state.saveResult = false;
        const result = await SendMessage({ conversationId: 'c', text: 'x' });
        expect(result.success).toBe(false);
        expect(state.lastProcessMessage).toBeNull();
    });

    it('reports a null result — no agent could be resolved — as a failure', async () => {
        state.processMessageResult = null;
        const result = await SendMessage({ conversationId: 'c', text: 'x' });
        expect(result.success).toBe(false);
        expect(result.errorMessage).toContain('No agent');
    });

    it('reports a FAILED run as a failure, and carries its message', async () => {
        // `processMessage` never throws. It returns null only when no agent resolved; a quota
        // rejection, an agent that threw, or a transport failure all come back as a well-formed
        // result with success:false. Testing only for null reported those as successes, leaving a
        // permanently spinning bubble and no error anywhere in the UI.
        state.processMessageResult = { success: false, errorMessage: 'Agent quota exceeded' };
        const result = await SendMessage({ conversationId: 'c', text: 'x' });
        expect(result.success).toBe(false);
        expect(result.errorMessage).toBe('Agent quota exceeded');
    });

    it('falls back to a readable message when a failed run carries none', async () => {
        state.processMessageResult = { success: false };
        const result = await SendMessage({ conversationId: 'c', text: 'x' });
        expect(result).toMatchObject({ success: false, errorMessage: 'The agent run failed.' });
    });

    it('runs onUserMessageSaved BEFORE the agent, with the saved user row', async () => {
        // Ordering is the whole assertion. An attachment uploaded after the run produces an agent
        // that answers "I don't see an attachment" while the file appears a second later.
        const calls: string[] = [];
        let seenId: string | null = null;
        state.processMessageResult = { success: true };
        // 'run' is recorded by the mocked runtime when it is ACTUALLY invoked — not by this test
        // after the await. Recording it here would make the assertion unconditionally true:
        // reverse the order inside SendMessage and the old version still passed.
        state.onProcessMessage = () => calls.push('run');
        await SendMessage({
            conversationId: 'c',
            text: 'x',
            onUserMessageSaved: async (id) => {
                calls.push('attach');
                seenId = id;
            },
        });
        expect(calls).toEqual(['attach', 'run']);
        expect(seenId).toBe(state.savedDetails[0].ID);
        expect(state.lastProcessMessage).not.toBeNull();
    });

    it('fails the send when onUserMessageSaved throws, without running the agent', async () => {
        const result = await SendMessage({
            conversationId: 'c',
            text: 'x',
            onUserMessageSaved: async () => {
                throw new Error('upload refused');
            },
        });
        expect(result).toMatchObject({ success: false, errorMessage: 'upload refused' });
        expect(state.lastProcessMessage).toBeNull();
    });

    it('routes the turn to an @mentioned agent, outranking the caller\'s choice', async () => {
        // Naming someone is the most specific signal a user can give; the same rule the web follows.
        state.parsedMentions.agentMention = { id: 'mentioned-agent' };
        await SendMessage({ conversationId: 'c', text: '@sage hello', agentId: 'default-agent' });
        expect((state.lastProcessMessage as { explicitAgentId: string }).explicitAgentId).toBe('mentioned-agent');
    });

    it('passes /skill mentions through as requestedSkillIDs', async () => {
        // The composer serializes a picked skill into the same JSON token the web produces, so the
        // server intersects it against the agent's accepted skills and the user's Run permission
        // exactly as it would for a browser turn.
        state.parsedMentions.skillMentions = [{ id: 'skill-1' }, { id: 'skill-2' }];
        await SendMessage({ conversationId: 'c', text: 'do it /summarize' });
        expect((state.lastProcessMessage as { requestedSkillIDs: string[] }).requestedSkillIDs).toEqual([
            'skill-1',
            'skill-2',
        ]);
    });

    it('omits requestedSkillIDs entirely when no skill was mentioned', async () => {
        // An empty array is not the same as absent — the runtime only forwards the field when set.
        await SendMessage({ conversationId: 'c', text: 'plain message' });
        expect(state.lastProcessMessage as Record<string, unknown>).not.toHaveProperty('requestedSkillIDs');
    });
});

describe('SaveConversationNote (persist-only, no agent run)', () => {
    beforeEach(() => {
        state.savedDetails = [];
        state.lastProcessMessage = null;
        state.saveResult = true;
        state.currentUser = { ID: 'user-1' };
    });

    it('persists a User/Complete row without calling AgentRunner even with @mentions and /skills (F-4)', async () => {
        const result = await SaveConversationNote({
            ConversationId: 'conv-notes',
            Text: 'Discussed rollout with @sage /summarize later',
        });
        expect(result.Success).toBe(true);
        expect(result.UserMessageId).toBe(state.savedDetails[0].ID);
        expect(state.savedDetails).toHaveLength(1);
        expect(state.savedDetails[0]).toMatchObject({
            ConversationID: 'conv-notes',
            Role: 'User',
            Status: 'Complete',
            UserID: 'user-1',
            Message: 'Discussed rollout with @sage /summarize later',
        });
        expect(state.lastProcessMessage).toBeNull();
    });

    it('reports failure from Save() without running an agent', async () => {
        state.saveResult = false;
        const result = await SaveConversationNote({
            ConversationId: 'conv-notes',
            Text: 'Private meeting notes',
        });
        expect(result.Success).toBe(false);
        expect(result.UserMessageId).toBe('');
        expect(result.ErrorMessage).toBe('save blew up');
        expect(state.lastProcessMessage).toBeNull();
    });
});
