import { describe, it, expect } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import {
    AgentUserPolicyEngine,
    MinRealtimeToolPolicy,
    NarrowRealtimeHostNarrowing,
    NormalizeRealtimeHostNarrowing,
    ParseRealtimeHostNarrowing,
    ResolveRealtimeChannelScope,
    TypedActionPolicyGuard,
    type RealtimeChannelCandidateInput,
} from '../index';

function makeCandidate(
    key: string,
    overrides: Partial<RealtimeChannelCandidateInput> = {},
): RealtimeChannelCandidateInput {
    return {
        Key: key,
        DefaultAvailability: 'all-sessions',
        DisplayPolicy: 'open-on-start',
        MaxExposure: 'state',
        Registry: 'active',
        ...overrides,
    };
}

describe('RealtimeToolPolicy and RealtimeHostNarrowing', () => {
    it('narrows RealtimeToolPolicy monotonically so read-only is sticky', () => {
        expect(MinRealtimeToolPolicy()).toBe('full');
        expect(MinRealtimeToolPolicy('full', undefined)).toBe('full');
        expect(MinRealtimeToolPolicy('full', 'read-only')).toBe('read-only');
        expect(MinRealtimeToolPolicy('read-only', 'full')).toBe('read-only');
    });

    it('normalizes, parses, and intersects RealtimeHostNarrowing monotonically', () => {
        const parsed = ParseRealtimeHostNarrowing(
            JSON.stringify({
                Channels: { Only: ['Cards', '  Transcript  ', 'cards'], Exclude: ['Avatar'] },
                OutputMode: 'listen-only',
                ToolPolicy: 'read-only',
            }),
        );
        expect(parsed).toEqual({
            Channels: { Only: ['Cards', 'Transcript'], Exclude: ['Avatar'] },
            OutputMode: 'listen-only',
            ToolPolicy: 'read-only',
        });

        const narrowed = NarrowRealtimeHostNarrowing(parsed, {
            Channels: { Only: ['cards', 'whiteboard'], Exclude: ['transcript'] },
            OutputMode: 'audio-and-text',
            ToolPolicy: 'full',
        });
        expect(narrowed?.Channels?.Only).toEqual(['Cards']);
        expect(narrowed?.Channels?.Exclude).toEqual(['Avatar', 'transcript']);
        expect(narrowed?.OutputMode).toBe('listen-only');
        expect(narrowed?.ToolPolicy).toBe('read-only');

        expect(ParseRealtimeHostNarrowing('{not valid json')).toBeUndefined();
        expect(NormalizeRealtimeHostNarrowing({})).toBeUndefined();
    });

    it('enforces post-layer HostNarrowing on ResolveRealtimeChannelScope without ever widening', () => {
        const result = ResolveRealtimeChannelScope({
            Candidates: [
                makeCandidate('cards'),
                makeCandidate('whiteboard'),
                makeCandidate('avatar', { Registry: 'inactive' }),
                makeCandidate('browser', { DefaultAvailability: 'opt-in' }),
                makeCandidate('media'),
            ],
            Config: {
                exclude: ['media'],
            },
            HostNarrowing: {
                Only: ['cards', 'avatar', 'browser', 'media'],
            },
        });

        // Only 'cards' survives: whiteboard excluded by host, avatar inactive, browser opt-in, media excluded by config
        expect(result.Channels.map((c) => c.Key)).toEqual(['cards']);

        const excludedReasons = new Map(result.Excluded.map((e) => [e.Key, e.Reason]));
        expect(excludedReasons.get('whiteboard')).toBe('excluded-by-host');
        expect(excludedReasons.get('avatar')).toBe('inactive-registry-row');
        expect(excludedReasons.get('browser')).toBe('opt-in-not-included');
        expect(excludedReasons.get('media')).toBe('excluded-by-config');
    });

    it('applies HostNarrowing.Exclude veto on top of included channels', () => {
        const result = ResolveRealtimeChannelScope({
            Candidates: [makeCandidate('cards'), makeCandidate('whiteboard')],
            HostNarrowing: { Exclude: ['Whiteboard'] },
        });
        expect(result.Channels.map((c) => c.Key)).toEqual(['cards']);
        expect(result.Excluded).toEqual([{ Key: 'whiteboard', Reason: 'excluded-by-host' }]);
    });
});

describe('AgentUserPolicyEngine and TypedActionPolicyGuard read-only ToolPolicy enforcement', () => {
    const fakeUser = { ID: '00000000-0000-0000-0000-000000000010', Email: 'test@example.com' } as UserInfo;
    const parentAgentId = '00000000-0000-0000-0000-000000000001';
    const childAgentId = '00000000-0000-0000-0000-000000000002';

    it('propagates read-only ToolPolicy monotonically across nested RunWithExecutingAgentContext calls', async () => {
        const engine = AgentUserPolicyEngine.Instance;
        expect(engine.IsActiveExecutingAgentReadOnly()).toBe(false);

        await engine.RunWithExecutingAgentContext(
            parentAgentId,
            async () => {
                expect(engine.IsActiveExecutingAgentReadOnly()).toBe(true);

                // Inner child attempting to widen to 'full' remains strictly 'read-only'
                await engine.RunWithExecutingAgentContext(
                    childAgentId,
                    async () => {
                        expect(engine.IsActiveExecutingAgentReadOnly()).toBe(true);

                        const readDecision = engine.EvaluateEntityAccess({
                            policy: null,
                            entityName: 'MJ: Conversations',
                            operation: 'Read',
                        });
                        expect(readDecision.verdict).toBe('Allow');

                        const writeDecision = engine.EvaluateEntityAccess({
                            policy: null,
                            entityName: 'MJ: Conversations',
                            operation: 'Update',
                        });
                        expect(writeDecision.verdict).toBe('Deny');
                        expect(writeDecision.reason).toContain('read-only');

                        const guardCreate = await TypedActionPolicyGuard.CheckEntityAccess({
                            entityName: 'MJ: Conversations',
                            operation: 'Create',
                            contextUser: fakeUser,
                        });
                        expect(guardCreate.Allowed).toBe(false);
                        expect(guardCreate.ResultCode).toBe('POLICY_DENIED');

                        const guardDelete = await TypedActionPolicyGuard.CheckEntityAccess({
                            entityName: 'MJ: Conversations',
                            operation: 'Delete',
                            contextUser: fakeUser,
                        });
                        expect(guardDelete.Allowed).toBe(false);
                        expect(guardDelete.ResultCode).toBe('POLICY_DENIED');
                    },
                    undefined,
                    'full',
                );
            },
            undefined,
            'read-only',
        );

        expect(engine.IsActiveExecutingAgentReadOnly()).toBe(false);
    });
});
