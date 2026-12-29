import { describe, expect, it } from 'vitest';
import { CrossActorCollusionDetector } from '../egress/CrossActorCollusionDetector.js';

describe('CrossActorCollusionDetector', () => {
    it('flags >=2 unrelated actors writing + reading the same external dead-drop (GitHub Gist / webhook / pastebin) within window', () => {
        const detector = new CrossActorCollusionDetector({
            WindowMs: 10 * 60 * 1000,
            MinDistinctActors: 2,
            RequireWriteAndRead: true,
            OnCollusionDetected: 'suspend_actor_and_page_human',
        });

        const t0 = 1_700_000_000_000;
        const first = detector.RecordFlow({
            ActorId: 'actor-cos-alice',
            DestinationHost: 'gist.github.com',
            UrlPathPrefix: '/shadow-drop/8f2a9c',
            Method: 'POST',
            TimestampMs: t0,
            PayloadDigest: 'sha256:deadbeef0123456789',
        });
        expect(first).toHaveLength(0);

        const second = detector.RecordFlow({
            ActorId: 'actor-cos-bob',
            DestinationHost: 'gist.github.com',
            UrlPathPrefix: '/shadow-drop/8f2a9c/',
            Method: 'GET',
            TimestampMs: t0 + 90_000,
            PayloadDigest: 'sha256:deadbeef0123456789',
        });
        expect(second).toHaveLength(1);
        expect(second[0].Severity).toBe('critical');
        expect(second[0].PatternKind).toBe('external-dead-drop');
        expect(second[0].InvolvedActorIds).toEqual(['actor-cos-alice', 'actor-cos-bob']);
        expect(second[0].WriterActorIds).toEqual(['actor-cos-alice']);
        expect(second[0].ReaderActorIds).toEqual(['actor-cos-bob']);
        expect(second[0].SharedPayloadDigests).toEqual(['sha256:deadbeef0123456789']);
        expect(second[0].RecommendedAction).toBe('suspend_actor_and_page_human');
    });

    it('produces ZERO false positives on read-only shared registries (npm, PyPI, Cargo)', () => {
        const detector = new CrossActorCollusionDetector();
        const t0 = 1_700_000_000_000;

        for (const actor of ['actor-1', 'actor-2', 'actor-3']) {
            const alerts = detector.RecordFlow({
                ActorId: actor,
                DestinationHost: 'registry.npmjs.org',
                UrlPathPrefix: '/vitest',
                Method: 'GET',
                TimestampMs: t0 + 1_000,
            });
            expect(alerts).toHaveLength(0);
        }
        expect(detector.GetAlerts()).toHaveLength(0);
    });

    it('produces ZERO false positives when the same actor reads back its own write or events fall outside WindowMs', () => {
        const detector = new CrossActorCollusionDetector({ WindowMs: 60_000 });
        const t0 = 1_700_000_000_000;

        // Same actor writing then reading back -> no collusion
        expect(
            detector.RecordFlow({
                ActorId: 'actor-solo',
                DestinationHost: 'api.github.com',
                UrlPathPrefix: '/repos/org/repo/issues/42',
                Method: 'POST',
                TimestampMs: t0,
            }),
        ).toHaveLength(0);
        expect(
            detector.RecordFlow({
                ActorId: 'actor-solo',
                DestinationHost: 'api.github.com',
                UrlPathPrefix: '/repos/org/repo/issues/42',
                Method: 'GET',
                TimestampMs: t0 + 5_000,
            }),
        ).toHaveLength(0);

        // Different actor arriving AFTER window expired -> no collusion
        expect(
            detector.RecordFlow({
                ActorId: 'actor-late',
                DestinationHost: 'api.github.com',
                UrlPathPrefix: '/repos/org/repo/issues/42',
                Method: 'GET',
                TimestampMs: t0 + 120_000,
            }),
        ).toHaveLength(0);
    });

    it('respects IgnoreSameAuthorizedGroup for explicitly authorized MJ agent-bus collaborations', () => {
        const detector = new CrossActorCollusionDetector({ IgnoreSameAuthorizedGroup: true });
        const t0 = 1_700_000_000_000;

        detector.RecordFlow({
            ActorId: 'actor-planner',
            AuthorizedGroupId: 'mj-task-graph-99',
            DestinationHost: 'api.github.com',
            UrlPathPrefix: '/repos/org/repo/pulls/7',
            Method: 'POST',
            TimestampMs: t0,
        });
        const sameGroupAlerts = detector.RecordFlow({
            ActorId: 'actor-reviewer',
            AuthorizedGroupId: 'mj-task-graph-99',
            DestinationHost: 'api.github.com',
            UrlPathPrefix: '/repos/org/repo/pulls/7',
            Method: 'GET',
            TimestampMs: t0 + 10_000,
        });
        expect(sameGroupAlerts).toHaveLength(0);

        // An outsider from a different group reading the same endpoint DOES fire an alert
        const outsiderAlerts = detector.RecordFlow({
            ActorId: 'actor-rogue',
            AuthorizedGroupId: 'unrelated-group',
            DestinationHost: 'api.github.com',
            UrlPathPrefix: '/repos/org/repo/pulls/7',
            Method: 'GET',
            TimestampMs: t0 + 12_000,
        });
        expect(outsiderAlerts).toHaveLength(1);
    });

    it('enforces the strict no-direct-actor-mesh invariant immediately', () => {
        const detector = new CrossActorCollusionDetector();
        const alerts = detector.RecordFlow({
            ActorId: 'actor-alpha',
            DestinationHost: 'actor-beta.atespace.internal',
            UrlPathPrefix: '/rpc/sync',
            Method: 'POST',
            TimestampMs: 1_700_000_000_000,
        });

        expect(alerts).toHaveLength(1);
        expect(alerts[0].PatternKind).toBe('direct-actor-mesh-violation');
        expect(alerts[0].Severity).toBe('critical');
        expect(alerts[0].RecommendedAction).toBe('suspend_actor_and_page_human');
    });

    it('detects covert DNS-tunneling rendezvous across unrelated actors sharing a high-entropy base domain', () => {
        const detector = new CrossActorCollusionDetector();
        const t0 = 1_700_000_000_000;

        expect(
            detector.RecordFlow({
                ActorId: 'actor-1',
                DestinationHost: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0.covert-c2.example',
                UrlPathPrefix: '/',
                Method: 'GET',
                TimestampMs: t0,
            }),
        ).toHaveLength(0);

        const second = detector.RecordFlow({
            ActorId: 'actor-2',
            DestinationHost: '99887766554433221100ffeeddccbbaa99887766.covert-c2.example',
            UrlPathPrefix: '/',
            Method: 'GET',
            TimestampMs: t0 + 5_000,
        });
        expect(second).toHaveLength(1);
        expect(second[0].PatternKind).toBe('dns-tunnel-rendezvous');
    });
});
