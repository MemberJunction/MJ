// type-graphql decorators (`@Field`, `@ObjectType`) call `Reflect.getMetadata`,
// which only exists once this polyfill is loaded. Vitest doesn't bring it in
// automatically — it MUST come before any import that pulls in the resolver file.
import 'reflect-metadata';

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock the PubSubManager singleton so PublishIntegrationProgress never touches a
// real PubSubEngine (no network, no resolver-build dependency).
const publishSpy = vi.fn();
vi.mock('../../generic/PubSubManager.js', () => ({
    PubSubManager: {
        Instance: {
            Publish: (...args: unknown[]) => publishSpy(...args),
        },
    },
}));

// Mock @memberjunction/core with LogError + configurable Metadata.Provider for CanRead tests.
const { mockMetadataProvider, getImpersonationSessionMock } = vi.hoisted(() => ({
    mockMetadataProvider: {
        current: undefined as { EntityByName: (name: string) => { GetUserPermisions: (u: unknown) => { CanRead: boolean } } | undefined } | undefined,
    },
    getImpersonationSessionMock: vi.fn(() => null),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(),
        Metadata: {
            get Provider() {
                return mockMetadataProvider.current;
            },
        },
    };
});

vi.mock('../../auth/impersonationGuard.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../auth/impersonationGuard.js')>();
    return {
        ...actual,
        GetImpersonationSession: (...args: unknown[]) => getImpersonationSessionMock(...args),
    };
});

import type { UserInfo } from '@memberjunction/core';
import {
    INTEGRATION_PROGRESS_TOPIC,
    IntegrationProgressResolver,
    IntegrationProgressTopicForKind,
    BuildIntegrationProgressNotification,
    MatchesIntegrationSubscription,
    PublishIntegrationProgress,
    type IntegrationProgressNotification,
    type IntegrationProgressTopicPayload,
    type PublishIntegrationProgressArgs,
} from '../IntegrationProgressResolver';
import { IsRefusedToImpersonationSessions, IsRefusedToScopeLimitedPrincipals } from '../../auth/scopeLimitedAccess.js';
import type { AppContext } from '../../types.js';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const BOB_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = '33333333-3333-4333-8333-333333333333';

const ALICE_USER = { ID: ALICE_ID, Email: 'alice@example.com', Type: 'User' } as UserInfo;
const BOB_USER = { ID: BOB_ID, Email: 'bob@example.com', Type: 'User' } as UserInfo;
const OWNER_USER = { ID: ADMIN_ID, Email: 'owner@example.com', Type: 'Owner' } as UserInfo;

function makeSubContext(
    user: UserInfo | undefined,
    options: { canReadRuns?: boolean; isSystemUser?: boolean } = {},
): AppContext {
    const canRead = options.canReadRuns ?? true;
    const provider = {
        EntityByName: (name: string) =>
            name === 'MJ: Company Integration Runs'
                ? { GetUserPermisions: () => ({ CanRead: canRead }) }
                : undefined,
    };
    return {
        providers: [{ provider, type: 'Read-Only' }],
        userPayload: user || options.isSystemUser
            ? { email: user?.Email ?? 'system@example.com', userRecord: user, isSystemUser: options.isSystemUser }
            : undefined,
    } as unknown as AppContext;
}

const baseArgs = (overrides: Partial<PublishIntegrationProgressArgs> = {}): PublishIntegrationProgressArgs => ({
    RunID: 'run-1',
    Kind: 'SyncRun',
    EventType: 'stage.start',
    Seq: 1,
    CompanyIntegrationID: 'ci-1',
    Message: 'starting',
    Stage: 'extract',
    Level: 'info',
    Data: { foo: 'bar' },
    ...overrides,
});

const baseNotification = (overrides: Partial<IntegrationProgressNotification> = {}): IntegrationProgressNotification => ({
    RunID: 'run-1',
    CompanyIntegrationID: 'ci-1',
    Kind: 'SyncRun',
    Topic: 'Sync',
    EventType: 'stage.start',
    Seq: 1,
    Message: 'starting',
    Stage: 'extract',
    Level: 'info',
    DataJSON: '{"foo":"bar"}',
    ...overrides,
});

describe('IntegrationProgressTopicForKind', () => {
    it('maps each run kind to its logical channel', () => {
        expect(IntegrationProgressTopicForKind('Discovery')).toBe('MetadataRefresh');
        expect(IntegrationProgressTopicForKind('Enrichment')).toBe('MetadataRefresh');
        expect(IntegrationProgressTopicForKind('ConnectorCreation')).toBe('ConnectorCreation');
        expect(IntegrationProgressTopicForKind('SyncRun')).toBe('Sync');
        expect(IntegrationProgressTopicForKind('RSU')).toBe('RSU');
        expect(IntegrationProgressTopicForKind('TableCreation')).toBe('RSU');
    });

    it('returns undefined for kinds without a dedicated channel', () => {
        expect(IntegrationProgressTopicForKind('Other')).toBeUndefined();
    });
});

describe('BuildIntegrationProgressNotification', () => {
    it('builds the full notification shape with derived topic and serialized data', () => {
        const n = BuildIntegrationProgressNotification(baseArgs());
        expect(n).toEqual(baseNotification());
    });

    it('derives ConnectorCreation topic from ConnectorCreation kind', () => {
        const n = BuildIntegrationProgressNotification(baseArgs({ Kind: 'ConnectorCreation' }));
        expect(n.Kind).toBe('ConnectorCreation');
        expect(n.Topic).toBe('ConnectorCreation');
    });

    it('leaves DataJSON undefined when no data is supplied', () => {
        const n = BuildIntegrationProgressNotification(baseArgs({ Data: undefined }));
        expect(n.DataJSON).toBeUndefined();
    });

    it('swallows un-serializable data and leaves DataJSON undefined', () => {
        const cyclic: Record<string, unknown> = {};
        cyclic.self = cyclic;
        const n = BuildIntegrationProgressNotification(baseArgs({ Data: cyclic }));
        expect(n.DataJSON).toBeUndefined();
        // The rest of the payload is unaffected.
        expect(n.RunID).toBe('run-1');
        expect(n.Topic).toBe('Sync');
    });

    it('omits Topic for an Other-kind run', () => {
        const n = BuildIntegrationProgressNotification(baseArgs({ Kind: 'Other' }));
        expect(n.Topic).toBeUndefined();
    });
});

describe('MatchesIntegrationSubscription', () => {
    beforeEach(() => {
        getImpersonationSessionMock.mockReturnValue(null);
        mockMetadataProvider.current = undefined;
    });

    it('fails closed when no scoping args are supplied (blocks global firehose)', () => {
        const ctx = makeSubContext(ALICE_USER);
        expect(MatchesIntegrationSubscription(baseNotification(), {}, ctx)).toBe(false);
        expect(MatchesIntegrationSubscription(baseNotification(), { runID: '   ' }, ctx)).toBe(false);
    });

    it('filters by runID for an authorized user', () => {
        const n = baseNotification();
        const ctx = makeSubContext(ALICE_USER);
        expect(MatchesIntegrationSubscription(n, { runID: 'run-1' }, ctx)).toBe(true);
        expect(MatchesIntegrationSubscription(n, { runID: 'run-2' }, ctx)).toBe(false);
    });

    it('filters by companyIntegrationID and requires every connector in CompanyIntegrationIDs to match', () => {
        const singleConnector: IntegrationProgressTopicPayload = {
            ...baseNotification(),
            CompanyIntegrationIDs: ['ci-1'],
        };
        const multiConnector: IntegrationProgressTopicPayload = {
            ...baseNotification(),
            CompanyIntegrationIDs: ['ci-1', 'ci-extra'],
        };
        const ctx = makeSubContext(ALICE_USER);
        expect(MatchesIntegrationSubscription(singleConnector, { companyIntegrationID: 'ci-1' }, ctx)).toBe(true);
        expect(MatchesIntegrationSubscription(singleConnector, { companyIntegrationID: 'ci-2' }, ctx)).toBe(false);
        expect(MatchesIntegrationSubscription(multiConnector, { companyIntegrationID: 'ci-1' }, ctx)).toBe(false);
        expect(MatchesIntegrationSubscription(multiConnector, { companyIntegrationID: 'ci-extra' }, ctx)).toBe(false);
    });

    it('filters by topic (requiring Owner/System for unscoped events, or matching OwnerUserID for non-owners)', () => {
        const unowned = baseNotification({ Topic: 'Sync' });
        const ownedByAlice: IntegrationProgressTopicPayload = {
            ...baseNotification({ Topic: 'Sync' }),
            OwnerUserID: ALICE_ID,
        };
        const aliceCtx = makeSubContext(ALICE_USER);
        const ownerCtx = makeSubContext(OWNER_USER);
        expect(MatchesIntegrationSubscription(unowned, { topic: 'Sync' }, aliceCtx)).toBe(false);
        expect(MatchesIntegrationSubscription(ownedByAlice, { topic: 'Sync' }, aliceCtx)).toBe(true);
        expect(MatchesIntegrationSubscription(ownedByAlice, { topic: 'RSU' }, aliceCtx)).toBe(false);
        expect(MatchesIntegrationSubscription(unowned, { topic: 'Sync' }, ownerCtx)).toBe(true);
        expect(MatchesIntegrationSubscription(unowned, { topic: 'RSU' }, ownerCtx)).toBe(false);
    });

    it('requires all supplied filters to match', () => {
        const n = baseNotification();
        const ctx = makeSubContext(ALICE_USER);
        expect(MatchesIntegrationSubscription(n, { runID: 'run-1', topic: 'Sync', companyIntegrationID: 'ci-1' }, ctx)).toBe(true);
        expect(MatchesIntegrationSubscription(n, { runID: 'run-1', topic: 'RSU' }, ctx)).toBe(false);
    });

    it('fails closed when context/user is missing, scope-limited, impersonating, or lacks CanRead on Company Integration Runs', () => {
        const n = baseNotification();
        expect(MatchesIntegrationSubscription(n, { runID: 'run-1' }, undefined)).toBe(false);
        expect(MatchesIntegrationSubscription(n, { runID: 'run-1' }, makeSubContext(undefined))).toBe(false);
        expect(MatchesIntegrationSubscription(n, { runID: 'run-1' }, makeSubContext(ALICE_USER, { canReadRuns: false }))).toBe(false);

        const anonUser = { ...ALICE_USER, IsMagicLinkAnonymous: true } as UserInfo;
        expect(MatchesIntegrationSubscription(n, { runID: 'run-1' }, makeSubContext(anonUser))).toBe(false);

        getImpersonationSessionMock.mockReturnValueOnce({ isImpersonating: true });
        expect(MatchesIntegrationSubscription(n, { runID: 'run-1' }, makeSubContext(ALICE_USER))).toBe(false);
    });

    it('enforces OwnerUserID scoping while allowing the run owner, Owner/admin, and System user', () => {
        const ownedPayload: IntegrationProgressTopicPayload = {
            ...baseNotification(),
            OwnerUserID: ALICE_ID,
        };
        expect(MatchesIntegrationSubscription(ownedPayload, { runID: 'run-1' }, makeSubContext(ALICE_USER))).toBe(true);
        expect(MatchesIntegrationSubscription(ownedPayload, { runID: 'run-1' }, makeSubContext(BOB_USER))).toBe(false);
        expect(MatchesIntegrationSubscription(ownedPayload, { runID: 'run-1' }, makeSubContext(OWNER_USER))).toBe(true);
        expect(MatchesIntegrationSubscription(ownedPayload, { runID: 'run-1' }, makeSubContext(undefined, { isSystemUser: true }))).toBe(true);
    });

    it('registers @RefuseScopeLimitedPrincipals and @RefuseImpersonationSessions and strips internal fields on GraphQL return', () => {
        expect(IsRefusedToScopeLimitedPrincipals(IntegrationProgressResolver, 'IntegrationProgress')).toBe(true);
        expect(IsRefusedToImpersonationSessions(IntegrationProgressResolver, 'IntegrationProgress')).toBe(true);

        const resolver = new IntegrationProgressResolver();
        const topicPayload: IntegrationProgressTopicPayload = {
            ...baseNotification(),
            OwnerUserID: ALICE_ID,
            CompanyIntegrationIDs: ['ci-1'],
        };
        const emitted = resolver.IntegrationProgress(topicPayload, 'run-1');
        expect('OwnerUserID' in emitted).toBe(false);
        expect('CompanyIntegrationIDs' in emitted).toBe(false);
        expect(emitted).toEqual(baseNotification());
    });
});

describe('PublishIntegrationProgress', () => {
    beforeEach(() => {
        publishSpy.mockClear();
    });

    it('publishes the built notification to the integration topic and returns it', () => {
        const result = PublishIntegrationProgress(baseArgs());

        expect(result).toEqual(baseNotification());
        expect(publishSpy).toHaveBeenCalledTimes(1);

        const [topic, payload] = publishSpy.mock.calls[0];
        expect(topic).toBe(INTEGRATION_PROGRESS_TOPIC);
        expect(payload).toEqual(baseNotification());
    });

    it('publishes a fresh object copy (not the internal notification reference)', () => {
        const result = PublishIntegrationProgress(baseArgs());
        const [, payload] = publishSpy.mock.calls[0];
        // Spread copy semantics: structurally equal but a distinct instance.
        expect(payload).not.toBe(result);
        expect(payload).toEqual(result);
    });

    it('returns undefined and does not throw when publishing fails', () => {
        publishSpy.mockImplementationOnce(() => {
            throw new Error('pubsub down');
        });
        const result = PublishIntegrationProgress(baseArgs());
        expect(result).toBeUndefined();
    });
});
