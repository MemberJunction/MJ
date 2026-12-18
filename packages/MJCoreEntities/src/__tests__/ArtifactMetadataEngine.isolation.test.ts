import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BaseEnginePropertyConfig, IMetadataProvider, ProviderType, RunViewParams, UserInfo } from '@memberjunction/core';

const state = vi.hoisted(() => ({
    providerType: 'Database' as ProviderType,
    runViewCalls: [] as Array<{ params: RunViewParams; user: UserInfo | undefined }>,
    getEntityObjectCalls: [] as Array<{ entityName: string; user: UserInfo | undefined }>,
    loadVersionCalls: [] as Array<{ versionId: string; user: UserInfo | undefined }>,
    versionsByUser: new Map<string, Array<{ ID: string; ArtifactID: string; VersionNumber: number; Content: string }>>(),
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: object) => target,
        MJGlobal: { Instance: { GetGlobalObjectStore: () => ({}) } },
    };
});

vi.mock('@memberjunction/core', () => ({
    ProviderType: { Database: 'Database', Network: 'Network' },
    BaseEngine: class MockBaseEngine {
        static getInstance<T>(): T {
            const ctor = this as unknown as { _testInstance?: T; new (): T };
            if (!ctor._testInstance) {
                ctor._testInstance = new ctor();
            }
            return ctor._testInstance;
        }
        get ProviderToUse() {
            return makeMockProvider(state.providerType);
        }
        get RunViewProviderToUse() {
            return makeMockProvider(state.providerType);
        }
        protected SetProvider(): void {}
        protected emitPropertyChange(): void {}
        protected GetConfigData<E>(name: string): E[] {
            return ((this as unknown as Record<string, unknown>)[name] as E[]) ?? [];
        }
        async Load(_configs: Partial<BaseEnginePropertyConfig>[]): Promise<void> {}
    },
    LogStatus: vi.fn(),
    RunView: class MockRunView {
        async RunView(params: RunViewParams, user?: UserInfo) {
            state.runViewCalls.push({ params, user });
            const rows = state.versionsByUser.get(user?.ID ?? 'none') ?? [];
            return { Success: true, Results: rows, ErrorMessage: '' };
        }
    },
}));

vi.mock('../generated/entity_subclasses', () => ({
    MJArtifactTypeEntity: class {},
    MJArtifactEntity: class {},
    MJArtifactVersionEntity: class {},
}));

function makeMockProvider(providerType: ProviderType): IMetadataProvider {
    return {
        ProviderType: providerType,
        async GetEntityObject(_entityName: string, contextUser?: UserInfo) {
            state.getEntityObjectCalls.push({ entityName: _entityName, user: contextUser });
            let loadedRecord: { ID: string; ArtifactID: string; VersionNumber: number; Content: string } | undefined;
            return {
                get ID() {
                    return loadedRecord?.ID;
                },
                get Content() {
                    return loadedRecord?.Content;
                },
                async Load(versionId: string) {
                    state.loadVersionCalls.push({ versionId, user: contextUser });
                    const rows = state.versionsByUser.get(contextUser?.ID ?? 'none') ?? [];
                    const match = rows.find((r) => r.ID === versionId);
                    if (!match) return false;
                    loadedRecord = match;
                    return true;
                },
            };
        },
    } as unknown as IMetadataProvider;
}

import { ArtifactMetadataEngine } from '../engines/artifacts';

const USER_A = { ID: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' } as UserInfo;
const USER_B = { ID: 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB' } as UserInfo;
const ARTIFACT_ID = '11111111-1111-4111-8111-111111111111';
const VERSION_ID = '22222222-2222-4222-8222-222222222222';

function createFreshEngine(): ArtifactMetadataEngine {
    const Ctor = ArtifactMetadataEngine as unknown as { new (): ArtifactMetadataEngine };
    return new Ctor();
}

describe('ArtifactMetadataEngine — server vs client cache isolation (#7528 §7)', () => {
    beforeEach(() => {
        state.providerType = 'Database';
        state.runViewCalls = [];
        state.getEntityObjectCalls = [];
        state.loadVersionCalls = [];
        state.versionsByUser.clear();
        state.versionsByUser.set(USER_A.ID, [
            { ID: VERSION_ID, ArtifactID: ARTIFACT_ID, VersionNumber: 1, Content: 'Alice Confidential Artifact' },
        ]);
        // Bob is denied access by RLS on MJ: Artifact Versions -> empty result
        state.versionsByUser.set(USER_B.ID, []);
    });

    it('never memoizes LoadVersionsForArtifact or GetVersionContent across users on server Database providers', async () => {
        const engine = createFreshEngine();

        const aliceVersions = await engine.LoadVersionsForArtifact(ARTIFACT_ID, USER_A);
        expect(aliceVersions).toHaveLength(1);
        expect(aliceVersions[0].Content).toBe('Alice Confidential Artifact');

        // User B MUST NOT see Alice's memoized versions or populate _versionsByArtifact/_versionCache
        const bobVersions = await engine.LoadVersionsForArtifact(ARTIFACT_ID, USER_B);
        expect(bobVersions).toEqual([]);
        expect(state.runViewCalls).toHaveLength(2);
        expect(engine.GetCachedVersionsForArtifact(ARTIFACT_ID)).toEqual([]);
        expect(engine.FindCachedArtifactVersionByID(VERSION_ID)).toBeUndefined();
        expect(engine.CachedArtifactVersions).toEqual([]);

        // GetVersionContent also MUST NOT hit Alice's entry when User B asks for the same versionId
        const aliceVersion = await engine.GetVersionContent(VERSION_ID, USER_A);
        expect(aliceVersion?.Content).toBe('Alice Confidential Artifact');

        const bobVersion = await engine.GetVersionContent(VERSION_ID, USER_B);
        expect(bobVersion).toBeUndefined();
        expect(state.loadVersionCalls).toHaveLength(2);
        expect(engine.FindCachedArtifactVersionByID(VERSION_ID)).toBeUndefined();
    });

    it('still honors explicit Database provider override even when global provider is Network', async () => {
        state.providerType = 'Network';
        const engine = createFreshEngine();
        const serverOverride = makeMockProvider('Database');

        await engine.GetVersionContent(VERSION_ID, USER_A, serverOverride);
        const bobVersion = await engine.GetVersionContent(VERSION_ID, USER_B, serverOverride);
        expect(bobVersion).toBeUndefined();
        expect(state.loadVersionCalls).toHaveLength(2);
    });

    it('preserves session memoization for single-user client Network providers', async () => {
        state.providerType = 'Network';
        const engine = createFreshEngine();

        const first = await engine.LoadVersionsForArtifact(ARTIFACT_ID, USER_A);
        expect(first).toHaveLength(1);
        expect(state.runViewCalls).toHaveLength(1);
        expect(engine.GetCachedVersionsForArtifact(ARTIFACT_ID)).toHaveLength(1);
        expect(engine.FindCachedArtifactVersionByID(VERSION_ID)).toBeDefined();

        // Second LoadVersionsForArtifact and GetVersionContent serve from single-user client cache
        const second = await engine.LoadVersionsForArtifact(ARTIFACT_ID, USER_A);
        const version = await engine.GetVersionContent(VERSION_ID, USER_A);
        expect(second).toHaveLength(1);
        expect(version?.Content).toBe('Alice Confidential Artifact');
        expect(state.runViewCalls).toHaveLength(1);
        expect(state.loadVersionCalls).toHaveLength(0);
    });

    it('returns cached versions when an explicit Network provider is passed even if ProviderToUse is Database', async () => {
        state.providerType = 'Database';
        const engine = createFreshEngine();
        const clientOverride = makeMockProvider('Network');

        const first = await engine.LoadVersionsForArtifact(ARTIFACT_ID, USER_A, clientOverride);
        expect(first).toHaveLength(1);
        expect(first[0].Content).toBe('Alice Confidential Artifact');
        expect(state.runViewCalls).toHaveLength(1);

        // Cache hit using the explicit Network provider must NOT check this.ProviderToUse ('Database') and return []
        const second = await engine.LoadVersionsForArtifact(ARTIFACT_ID, USER_B, clientOverride);
        expect(second).toHaveLength(1);
        expect(second[0].Content).toBe('Alice Confidential Artifact');
        expect(state.runViewCalls).toHaveLength(1);
        expect(engine.GetCachedVersionsForArtifact(ARTIFACT_ID, clientOverride)).toHaveLength(1);
    });
});
