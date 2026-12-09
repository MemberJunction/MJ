import { describe, it, expect } from 'vitest';
import {
    ApplyCardLinkVerifications,
    BuildCardsDescriptorSummary,
    CanonicalCardEntityLinkKey,
    ClearUnpinnedRealtimeCards,
    CreateEmptyCardsChannelState,
    DEFAULT_MAX_ACTIVE_CARDS,
    DismissRealtimeCard,
    ExtractCardEntityLinks,
    GetActiveRealtimeCards,
    IsSafeRealtimeCardUrl,
    NormalizeCardsChannelState,
    SetRealtimeCardFeedback,
    SetRealtimeCardPinned,
    UpdateRealtimeCard,
    UpsertRealtimeCard,
} from '../realtime-cards';

describe('realtime-cards pure state reducers', () => {
    it('creates cards and upserts by DedupeKey while preserving ID, Pinned, and Feedback', () => {
        let now = 1000;
        let state = CreateEmptyCardsChannelState();

        const first = UpsertRealtimeCard(
            state,
            {
                ID: 'card-1',
                DedupeKey: 'account:acme',
                Kind: 'info',
                Title: 'Acme Corp',
                Body: 'Initial summary',
            },
            { Now: () => now },
        );
        expect(first.Created).toBe(true);
        state = first.State;

        state = SetRealtimeCardPinned(state, 'card-1', true).State;
        state = SetRealtimeCardFeedback(state, 'card-1', 'up', 'Very useful').State;

        now = 2000;
        const second = UpsertRealtimeCard(
            state,
            {
                DedupeKey: 'ACCOUNT:ACME',
                Kind: 'suggestion',
                Title: 'Acme Corp (Updated)',
                Body: 'Enriched summary',
                Reason: 'Renewal mentioned',
            },
            { Now: () => now },
        );

        expect(second.Created).toBe(false);
        expect(second.Card.ID).toBe('card-1');
        expect(second.Card.Pinned).toBe(true);
        expect(second.Card.Feedback).toBe('up');
        expect(second.Card.FeedbackReason).toBe('Very useful');
        expect(second.Card.Title).toBe('Acme Corp (Updated)');
        expect(second.Card.Kind).toBe('suggestion');
        expect(GetActiveRealtimeCards(second.State)).toHaveLength(1);
    });

    it('enforces bounded max active cards (default 50), evicting oldest unpinned while preserving pinned cards', () => {
        let state = CreateEmptyCardsChannelState();
        expect(DEFAULT_MAX_ACTIVE_CARDS).toBe(50);

        const pinned = UpsertRealtimeCard(
            state,
            { ID: 'pinned-1', Title: 'Pinned card' },
            { Now: () => 100 },
        );
        state = SetRealtimeCardPinned(pinned.State, 'pinned-1', true).State;

        for (let i = 1; i <= 55; i++) {
            state = UpsertRealtimeCard(
                state,
                { ID: `card-${i}`, Title: `Card ${i}` },
                { Now: () => 100 + i },
            ).State;
        }

        const active = GetActiveRealtimeCards(state);
        expect(active).toHaveLength(50);
        expect(active[0].ID).toBe('pinned-1');
        expect(active[0].Pinned).toBe(true);
        // Oldest unpinned cards (card-1..card-6) were evicted; newest 49 unpinned remain
        expect(active.some((c) => c.ID === 'card-1')).toBe(false);
        expect(active.some((c) => c.ID === 'card-55')).toBe(true);
    });

    it('patches cards via UpdateRealtimeCard without disturbing pinned position or feedback', () => {
        let state = CreateEmptyCardsChannelState();
        state = UpsertRealtimeCard(state, { ID: 'c1', Title: 'Old' }, { Now: () => 500 }).State;
        state = SetRealtimeCardPinned(state, 'c1', true).State;
        state = SetRealtimeCardFeedback(state, 'c1', 'up').State;

        const updated = UpdateRealtimeCard(
            state,
            'c1',
            { Title: 'New Title', Body: 'Details' },
            { Now: () => 9999 },
        );
        expect(updated.Card).not.toBeNull();
        expect(updated.Card?.Title).toBe('New Title');
        expect(updated.Card?.Pinned).toBe(true);
        expect(updated.Card?.Feedback).toBe('up');
        // Preserves pinned TimestampMs so pinned ordering stays stable
        expect(updated.Card?.TimestampMs).toBe(500);
    });

    it('dismisses cards and clears only unpinned cards while preserving pinned ones', () => {
        let state = CreateEmptyCardsChannelState();
        state = UpsertRealtimeCard(state, { ID: 'c1', Title: 'Keep me' }, { Now: () => 10 }).State;
        state = UpsertRealtimeCard(state, { ID: 'c2', Title: 'Clear me' }, { Now: () => 20 }).State;
        state = UpsertRealtimeCard(state, { ID: 'c3', Title: 'Dismiss me' }, { Now: () => 30 }).State;
        state = SetRealtimeCardPinned(state, 'c1', true).State;

        const dismissed = DismissRealtimeCard(state, 'c3');
        expect(dismissed.Card?.Dismissed).toBe(true);
        expect(dismissed.State.DismissedCount).toBe(1);

        const cleared = ClearUnpinnedRealtimeCards(dismissed.State);
        expect(cleared.ClearedCount).toBe(1);
        expect(cleared.State.DismissedCount).toBe(2);
        const remaining = GetActiveRealtimeCards(cleared.State);
        expect(remaining.map((c) => c.ID)).toEqual(['c1']);
    });

    it('validates safe http/https URLs and rejects dangerous schemes', () => {
        expect(IsSafeRealtimeCardUrl('https://docs.memberjunction.org/guide')).toBe(true);
        expect(IsSafeRealtimeCardUrl('http://localhost:4201/test')).toBe(true);
        expect(IsSafeRealtimeCardUrl('javascript:alert(1)')).toBe(false);
        expect(IsSafeRealtimeCardUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
        expect(IsSafeRealtimeCardUrl('vbscript:msgbox(1)')).toBe(false);
        expect(IsSafeRealtimeCardUrl('file:///etc/passwd')).toBe(false);
        expect(IsSafeRealtimeCardUrl('')).toBe(false);
        expect(IsSafeRealtimeCardUrl('not a url')).toBe(false);
    });

    it('extracts and applies link verifications (stamping vs stripping unverified)', () => {
        let state = CreateEmptyCardsChannelState();
        const res = UpsertRealtimeCard(state, {
            ID: 'c1',
            Title: 'Records',
            EntityLink: { EntityName: 'MJ: Users', RecordID: 'u-1', Verified: false },
            ProposedActions: [
                { ID: 'a1', Label: 'Open valid', Kind: 'open-entity', EntityName: 'MJ: Users', RecordID: 'u-1' },
                { ID: 'a2', Label: 'Open fake', Kind: 'open-entity', EntityName: 'MJ: Users', RecordID: 'fake-999' },
                { ID: 'a3', Label: 'Ask agent', Kind: 'ask-agent', ActionName: 'Summarize' },
            ],
        });
        state = res.State;

        const refs = ExtractCardEntityLinks(res.Card);
        expect(refs).toHaveLength(2);

        const verifications = new Map<string, boolean>([
            [CanonicalCardEntityLinkKey('MJ: Users', 'u-1'), true],
            [CanonicalCardEntityLinkKey('MJ: Users', 'fake-999'), false],
        ]);

        const stamped = ApplyCardLinkVerifications(state, verifications, false);
        expect(stamped.Cards[0].EntityLink?.Verified).toBe(true);
        expect(stamped.Cards[0].ProposedActions?.find((a) => a.ID === 'a1')?.Verified).toBe(true);
        expect(stamped.Cards[0].ProposedActions?.find((a) => a.ID === 'a2')?.Verified).toBe(false);

        const stripped = ApplyCardLinkVerifications(state, verifications, true);
        expect(stripped.Cards[0].EntityLink?.Verified).toBe(true);
        expect(stripped.Cards[0].ProposedActions?.map((a) => a.ID)).toEqual(['a1', 'a3']);
    });

    it('normalizes serialized state tolerantly and builds descriptor summary', () => {
        const normalized = NormalizeCardsChannelState({
            cards: [
                { id: 'c1', title: 'Hello', kind: 'coaching', pinned: true, timestampMs: 1234 },
                { id: '', title: 'Invalid' },
            ],
            dismissedCount: 3,
        });
        expect(normalized).not.toBeNull();
        expect(normalized?.Cards).toHaveLength(1);
        expect(normalized?.DismissedCount).toBe(3);

        const summary = BuildCardsDescriptorSummary(normalized!);
        expect(summary['dismissedCount']).toBe(3);
        expect(Array.isArray(summary['cards'])).toBe(true);
        expect(NormalizeCardsChannelState('not-an-object')).toBeNull();
    });
});
