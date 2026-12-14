import '@angular/compiler';
import { describe, it, expect, vi } from 'vitest';
import {
    CARDS_CHANNEL_CLIENT_PLUGIN_CLASS,
    CARDS_CHANNEL_KEY,
    REALTIME_CHANNEL_CONTRACT_VERSION,
    type RealtimeOpenAppEvent,
    type RealtimeOpenEntityRecordEvent,
    type RealtimeOpenUrlEvent,
    type RealtimeRunProposedActionEvent,
} from '@memberjunction/ai-core-plus';
import { MJGlobal } from '@memberjunction/global';
import {
    BaseRealtimeChannelClient,
    ChannelActionDispatcher,
    type RealtimeChannelContext,
} from '@memberjunction/realtime-runtime';
import {
    LoadRealtimeCardsChannel,
    RealtimeCardsChannel,
} from '../lib/components/realtime/cards/realtime-cards-channel';

function createMockContext(overrides: Partial<RealtimeChannelContext> = {}): RealtimeChannelContext & {
    Notes: string[];
    Saves: string[];
} {
    const notes: string[] = [];
    const saves: string[] = [];
    return {
        AgentName: 'Chief of Staff',
        Provider: null,
        AgentSessionID: 'session-123',
        SendContextNote: vi.fn((text: string) => {
            notes.push(text);
        }),
        RequestSave: vi.fn((stateJson: string) => {
            saves.push(stateJson);
        }),
        SetFocusMode: vi.fn(),
        SaveAsArtifact: vi.fn(async () => null),
        ExecuteServerAction: vi.fn(async () => null),
        Notes: notes,
        Saves: saves,
        ...overrides,
    };
}

describe('RealtimeCardsChannel (Descriptor v2, verbs, verification & events)', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        LoadRealtimeCardsChannel();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('registers via ClassFactory and exposes the exact Descriptor v2 contract', () => {
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(
            BaseRealtimeChannelClient,
            CARDS_CHANNEL_CLIENT_PLUGIN_CLASS,
        );
        expect(reg).not.toBeNull();
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseRealtimeChannelClient>(
            BaseRealtimeChannelClient,
            CARDS_CHANNEL_CLIENT_PLUGIN_CLASS,
        );
        expect(instance).toBeInstanceOf(RealtimeCardsChannel);

        const channel = instance as RealtimeCardsChannel;
        const descriptor = channel.GetDescriptor();
        expect(descriptor.Version).toBe(REALTIME_CHANNEL_CONTRACT_VERSION);
        expect(descriptor.Key).toBe(CARDS_CHANNEL_KEY);
        expect(descriptor.DisplayPolicy).toBe('on-demand');
        expect(descriptor.DefaultAvailability).toBe('all-sessions');
        expect(descriptor.MaxExposure).toBe('state');
        expect(descriptor.MultiInstance).toBe(false);
        expect(descriptor.Verbs.filter((v) => v.InvokableBy === 'user').map((v) => v.Name)).toEqual([
            'PinCard',
            'OpenCard',
            'ThumbsUp',
            'ThumbsDown',
            'ExecuteProposedAction',
        ]);
        channel.Dispose();
    });

    it('strictly refuses agent invocation of InvokableBy: user verbs both directly and via ChannelActionDispatcher', async () => {
        const channel = new RealtimeCardsChannel();
        const ctx = createMockContext();
        channel.Initialize(ctx);

        const showRes = await channel.ApplyVerb('ShowCard', { id: 'c1', title: 'Test Card' }, 'agent');
        expect(showRes.Success).toBe(true);

        const userOnlyCalls: Array<{ verb: string; params: Record<string, string | boolean> }> = [
            { verb: 'PinCard', params: { cardId: 'c1', pinned: true } },
            { verb: 'OpenCard', params: { cardId: 'c1' } },
            { verb: 'ThumbsUp', params: { cardId: 'c1' } },
            { verb: 'ThumbsDown', params: { cardId: 'c1', reason: 'noise' } },
            { verb: 'ExecuteProposedAction', params: { cardId: 'c1', actionId: 'act-1' } },
        ];

        // 1. Direct ApplyVerb enforcement
        for (const call of userOnlyCalls) {
            const res = await channel.ApplyVerb(call.verb, call.params, 'agent');
            expect(res.Success).toBe(false);
            expect(res.ErrorCode).toBe('not_invokable_by_agent');
        }

        // 2. ChannelActionDispatcher enforcement
        const dispatcher = new ChannelActionDispatcher({
            FindChannel: () => ({ Plugin: channel, IsOpen: true }),
            ListChannelKeys: () => ['Cards'],
            ActivateChannel: async () => undefined,
        });
        for (const call of userOnlyCalls) {
            const dispatched = await dispatcher.Dispatch({
                Action: call.verb,
                Params: call.params,
                Target: { Channel: 'Cards' },
            });
            expect(dispatched.Success).toBe(false);
            expect(dispatched.ErrorCode).toBe('not_invokable_by_agent');
        }

        channel.Dispose();
    });

    it('supports DedupeKey upsert, pin preservation, ClearCards, feedback context notes, debounced saves, and bounded 50 cards', async () => {
        const channel = new RealtimeCardsChannel();
        const ctx = createMockContext();
        channel.Initialize(ctx);

        await channel.ApplyVerb('ShowCard', { id: 'c1', dedupeKey: 'deal:1', title: 'Acme Deal', body: 'v1' }, 'agent');
        await channel.ApplyVerb('PinCard', { cardId: 'c1', pinned: true }, 'user');
        await channel.ApplyVerb('ThumbsUp', { cardId: 'c1', comment: 'Helpful!' }, 'user');

        // Dedupe upsert keeps pin & feedback
        const upsertRes = await channel.ApplyVerb(
            'ShowCard',
            { dedupeKey: 'deal:1', title: 'Acme Deal Updated', body: 'v2' },
            'agent',
        );
        expect(upsertRes.Success).toBe(true);
        const card = channel.Engine.GetCard('c1');
        expect(card?.Title).toBe('Acme Deal Updated');
        expect(card?.Pinned).toBe(true);
        expect(card?.Feedback).toBe('up');

        // Feedback & pin sent concise background context notes
        expect(ctx.Notes.some((n) => n.includes('pinned card "Acme Deal"'))).toBe(true);
        expect(ctx.Notes.some((n) => n.includes('thumbs-up to "Acme Deal"'))).toBe(true);

        // Add 55 transient cards -> bounded at 50 active, pinned c1 survives
        for (let i = 1; i <= 55; i++) {
            await channel.ApplyVerb('ShowCard', { id: `t-${i}`, title: `Transient ${i}` }, 'agent');
        }
        expect(channel.Engine.ActiveCards).toHaveLength(50);
        expect(channel.Engine.ActiveCards[0].ID).toBe('c1');

        // ClearCards clears unpinned, preserves pinned c1
        await channel.ApplyVerb('ClearCards', {}, 'agent');
        expect(channel.Engine.ActiveCards.map((c) => c.ID)).toEqual(['c1']);

        // Debounced save fires
        vi.advanceTimersByTime(500);
        expect(ctx.Saves.length).toBeGreaterThanOrEqual(1);

        channel.Dispose();
    });

    it('verifies EntityLinks server-side before allowing OpenEntityRecord and emits router-free events on user actions', async () => {
        const channel = new RealtimeCardsChannel();
        const ctx = createMockContext({
            ExecuteServerAction: vi.fn(async () => ({
                ValidateRealtimeCardLinks: [
                    { EntityName: 'Accounts', RecordID: 'acc-ok', Verified: true },
                    { EntityName: 'Accounts', RecordID: 'acc-fake', Verified: false, Reason: 'no-session-provenance' },
                ],
            })) as RealtimeChannelContext['ExecuteServerAction'],
        });
        channel.Initialize(ctx);

        const entityEvents: RealtimeOpenEntityRecordEvent[] = [];
        const appEvents: RealtimeOpenAppEvent[] = [];
        const urlEvents: RealtimeOpenUrlEvent[] = [];
        const actionEvents: RealtimeRunProposedActionEvent[] = [];
        channel.OpenEntityRecord$.subscribe((e) => entityEvents.push(e));
        channel.OpenApp$.subscribe((e) => appEvents.push(e));
        channel.OpenUrl$.subscribe((e) => urlEvents.push(e));
        channel.RunProposedAction$.subscribe((e) => actionEvents.push(e));

        await channel.ApplyVerb(
            'ShowCard',
            {
                id: 'c-links',
                title: 'Account Actions',
                entityLink: { entityName: 'Accounts', recordId: 'acc-ok', verified: true },
                proposedActions: [
                    { id: 'open-ok', label: 'Open OK', kind: 'open-entity', entityName: 'Accounts', recordId: 'acc-ok' },
                    { id: 'open-fake', label: 'Open Fake', kind: 'open-entity', entityName: 'Accounts', recordId: 'acc-fake' },
                    { id: 'open-crm', label: 'Open CRM', kind: 'open-app', appNameOrId: 'CRM', navItemName: 'Accounts' },
                    { id: 'open-doc', label: 'Open Docs', kind: 'open-url', url: 'https://docs.memberjunction.org' },
                    { id: 'bad-url', label: 'Bad URL', kind: 'open-url', url: 'javascript:alert(1)' },
                ],
            },
            'agent',
        );

        // Wait for async verification microtask
        await Promise.resolve();
        await Promise.resolve();

        expect(channel.Engine.GetCard('c-links')?.EntityLink?.Verified).toBe(true);

        // Verified open-entity succeeds and emits OpenEntityRecord$
        const okRes = await channel.ApplyVerb('ExecuteProposedAction', { cardId: 'c-links', actionId: 'open-ok' }, 'user');
        expect(okRes.Success).toBe(true);
        expect(entityEvents).toEqual([
            { EntityName: 'Accounts', RecordID: 'acc-ok', CardID: 'c-links', SourceChannel: 'Cards' },
        ]);

        // Unverified open-entity is refused
        const fakeRes = await channel.ApplyVerb('ExecuteProposedAction', { cardId: 'c-links', actionId: 'open-fake' }, 'user');
        expect(fakeRes.Success).toBe(false);
        expect(fakeRes.ErrorCode).toBe('unverified_entity_link');

        // App link emits OpenApp$
        await channel.ApplyVerb('ExecuteProposedAction', { cardId: 'c-links', actionId: 'open-crm' }, 'user');
        expect(appEvents).toEqual([
            { AppNameOrID: 'CRM', NavItemName: 'Accounts', CardID: 'c-links', SourceChannel: 'Cards' },
        ]);

        // Safe URL emits OpenUrl$; unsafe javascript: URL is refused
        await channel.ApplyVerb('ExecuteProposedAction', { cardId: 'c-links', actionId: 'open-doc' }, 'user');
        expect(urlEvents).toEqual([
            { Url: 'https://docs.memberjunction.org', Label: 'Open Docs', CardID: 'c-links', SourceChannel: 'Cards' },
        ]);
        const badUrlRes = await channel.ApplyVerb('ExecuteProposedAction', { cardId: 'c-links', actionId: 'bad-url' }, 'user');
        expect(badUrlRes.Success).toBe(false);
        expect(badUrlRes.ErrorCode).toBe('unsafe_url');

        expect(actionEvents).toHaveLength(3);
        channel.Dispose();
    });
});
