import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

let backing: Record<string, unknown[]> = {};
let loadedConfigs: Array<Record<string, unknown>> = [];
const logErrorSpy = vi.fn();

const mockRunViewResults = new Map<string, { Success: boolean; Results: unknown[]; ErrorMessage?: string }>();

vi.mock('@memberjunction/core', () => ({
    BaseEngine: class MockBaseEngine {
        protected ProviderToUse: unknown;
        protected ContextUser: unknown;
        static getInstance<T>(): T {
            const ctor = this as unknown as { _testInstance?: T; new (): T };
            if (!ctor._testInstance) ctor._testInstance = new ctor();
            return ctor._testInstance;
        }
        async Load(configs: Array<Record<string, unknown>>, provider?: unknown, _force?: boolean, contextUser?: unknown): Promise<void> {
            loadedConfigs = configs;
            if (provider !== undefined) this.ProviderToUse = provider;
            if (contextUser !== undefined) this.ContextUser = contextUser;
        }
        GetConfigData<T>(prop: string): T[] {
            return (backing[prop] ?? []) as T[];
        }
        ObserveProperty(prop: string) {
            return { prop };
        }
    },
    RunView: {
        FromMetadataProvider: (provider?: { RunView?: (params: { EntityName: string }, user?: unknown) => Promise<{ Success: boolean; Results: unknown[]; ErrorMessage?: string }> }) => ({
            RunView: async (params: { EntityName: string }, user?: unknown) => {
                if (mockRunViewResults.has(params.EntityName)) {
                    return mockRunViewResults.get(params.EntityName)!;
                }
                if (provider && typeof provider.RunView === 'function') {
                    return provider.RunView(params, user);
                }
                return { Success: true, Results: [] };
            },
        }),
    },
    TransactionVariable: class MockTransactionVariable {
        constructor(
            public readonly Name: string,
            public readonly EntityObject: unknown,
            public readonly FieldName: string,
            public readonly Type: 'Define' | 'Use',
        ) {}
    },
    LogError: (...args: unknown[]) => logErrorSpy(...args),
    BaseEnginePropertyConfig: class {},
    IMetadataProvider: class {},
    UserInfo: class {},
}));

import { ThemeEngine } from '@memberjunction/theme-engine';
import {
    BrandKitEngine,
    DEFAULT_BRAND_GENERATION_POLICY,
    LoadBrandKitThemeSync,
    type IBrandKitConfiguration,
    type IBrandKitAssetSnapshotItem,
} from '../engines/BrandKitEngine';
import type { MJBrandKitEntity } from '../generated/entity_subclasses';

const ORG_KIT_ID = '11111111-1111-4111-8111-111111111111';
const COMPANY_A_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
const COMPANY_B_ID = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';
const COMPANY_A_KIT_ID = '22222222-2222-4222-8222-222222222222';
const COMPANY_B_KIT_ID = '33333333-3333-4333-8333-333333333333';
const INACTIVE_KIT_ID = '44444444-4444-4444-8444-444444444444';
const BRAND_PARENT_ID = '66666666-6666-4666-8666-666666666666';
const BRAND_CHILD_ID = '77777777-7777-4777-8777-777777777777';
const VERSION_1_ID = '88888888-8888-4888-8888-888888888881';
const VERSION_2_ID = '88888888-8888-4888-8888-888888888882';
const VERSION_NEW_ID = '88888888-8888-4888-8888-888888888899';

function makeBrand(overrides: Record<string, unknown> = {}) {
    return {
        ID: BRAND_PARENT_ID,
        Name: 'Acme Corp',
        Slug: 'acme-corp',
        ParentBrandID: null,
        Status: 'Active',
        ...overrides,
    };
}

function makeKit(overrides: Record<string, unknown>) {
    return {
        ID: ORG_KIT_ID,
        Name: 'MemberJunction',
        CompanyID: null,
        BrandID: null,
        CurrentPublishedVersionID: null,
        IsDefault: false,
        Status: 'Active',
        Style: null,
        StyleObject: null,
        Voice: null,
        VoiceObject: null,
        Configuration: null,
        ConfigurationObject: null,
        GenerationPolicy: null,
        GenerationPolicyObject: null,
        NeverInvent: null,
        NeverInventObject: null,
        ...overrides,
    };
}

function makeAsset(overrides: Record<string, unknown>) {
    return {
        ID: '55555555-5555-4555-8555-555555555555',
        BrandKitID: ORG_KIT_ID,
        FileID: 'f-logo-1',
        Name: 'Primary Logo',
        AssetType: 'Logo',
        IsPrimary: true,
        Sequence: 1,
        IsGenerationReference: false,
        Configuration: null,
        ConfigurationObject: null,
        ...overrides,
    };
}

function makeVersion(overrides: Record<string, unknown>) {
    return {
        ID: VERSION_1_ID,
        BrandKitID: ORG_KIT_ID,
        VersionNumber: 1,
        Status: 'Published',
        Configuration: null,
        ConfigurationObject: null,
        AssetSnapshot: null,
        AssetSnapshotObject: null,
        ChangeSummary: 'Initial release',
        PublishedAt: new Date('2026-01-01T00:00:00Z'),
        PublishedByUserID: null,
        ...overrides,
    };
}

interface MockEntityStore {
    kits: Map<string, Record<string, unknown>>;
    versions: Map<string, Record<string, unknown>>;
    assets: Record<string, unknown>[];
    failKitSave?: boolean;
    failSupersedeSave?: boolean;
    failNewVersionSave?: boolean;
    useTransactionGroup?: boolean;
    tgSubmitSucceeds?: boolean;
    tgSubmittedCount: number;
    tgVariables: unknown[];
}

function createMockPublishProvider(store: MockEntityStore) {
    const attachEntityMethods = (entityName: string, row: Record<string, unknown>, isNew: boolean) => {
        const entity: Record<string, unknown> = {
            ...row,
            TransactionGroup: null as unknown,
            LatestResult: { CompleteMessage: '' },
            NewRecord() {
                entity.ID = VERSION_NEW_ID;
            },
            async Load(id: string) {
                const map = entityName === 'MJ: Brand Kits' ? store.kits : store.versions;
                const found = map.get(id.toLowerCase());
                if (!found) return false;
                Object.assign(entity, found);
                return true;
            },
            async Save() {
                if (entity.TransactionGroup) {
                    return true;
                }
                if (entityName === 'MJ: Brand Kit Versions') {
                    if (isNew && store.failNewVersionSave) {
                        entity.LatestResult = { CompleteMessage: 'Version save failed' };
                        return false;
                    }
                    if (!isNew && entity.Status === 'Superseded' && store.failSupersedeSave) {
                        entity.LatestResult = { CompleteMessage: 'Supersede save failed' };
                        return false;
                    }
                    const id = String(entity.ID || VERSION_NEW_ID);
                    entity.ID = id;
                    store.versions.set(id.toLowerCase(), { ...entity });
                    return true;
                }
                if (entityName === 'MJ: Brand Kits') {
                    if (store.failKitSave) {
                        entity.LatestResult = { CompleteMessage: 'Kit CurrentPublishedVersionID save failed' };
                        return false;
                    }
                    const id = String(entity.ID);
                    store.kits.set(id.toLowerCase(), { ...entity });
                    return true;
                }
                return true;
            },
            async Delete() {
                if (entityName === 'MJ: Brand Kit Versions' && entity.ID) {
                    store.versions.delete(String(entity.ID).toLowerCase());
                }
                return true;
            },
        };
        return entity;
    };

    const provider: Record<string, unknown> = {
        async GetEntityObject(entityName: string) {
            return attachEntityMethods(entityName, {}, true);
        },
        async RunView(params: { EntityName: string }) {
            if (params.EntityName === 'MJ: Brand Kit Versions') {
                return {
                    Success: true,
                    Results: Array.from(store.versions.values()).map(v => attachEntityMethods(params.EntityName, v, false)),
                };
            }
            if (params.EntityName === 'MJ: Brand Kit Assets') {
                return { Success: true, Results: store.assets };
            }
            return { Success: true, Results: [] };
        },
    };

    if (store.useTransactionGroup) {
        provider.CreateTransactionGroup = async () => ({
            AddVariable: (v: unknown) => {
                store.tgVariables.push(v);
            },
            Submit: async () => {
                store.tgSubmittedCount++;
                return store.tgSubmitSucceeds !== false;
            },
        });
    }

    return provider;
}

describe('BrandKitEngine', () => {
    beforeEach(() => {
        backing = {};
        loadedConfigs = [];
        mockRunViewResults.clear();
        logErrorSpy.mockClear();
        (BrandKitEngine.Instance as unknown as { ProviderToUse?: unknown }).ProviderToUse = undefined;
        (BrandKitEngine.Instance as unknown as { ContextUser?: unknown }).ContextUser = undefined;
    });

    afterEach(() => {
        ThemeEngine.ClearBrandKitResolver();
    });

    it('Config passes the four expected entity configs with CacheLocal: true and exposes Brands/BrandKitVersions observables', async () => {
        await BrandKitEngine.Instance.Config(false);
        expect(loadedConfigs).toEqual([
            {
                Type: 'entity',
                EntityName: 'MJ: Brand Kits',
                PropertyName: '_brandKits',
                CacheLocal: true,
            },
            {
                Type: 'entity',
                EntityName: 'MJ: Brand Kit Assets',
                PropertyName: '_brandKitAssets',
                CacheLocal: true,
            },
            {
                Type: 'entity',
                EntityName: 'MJ: Brands',
                PropertyName: '_brands',
                CacheLocal: true,
            },
            {
                Type: 'entity',
                EntityName: 'MJ: Brand Kit Versions',
                PropertyName: '_brandKitVersions',
                CacheLocal: true,
            },
        ]);
        expect(BrandKitEngine.Instance.Brands$).toEqual({ prop: '_brands' });
        expect(BrandKitEngine.Instance.BrandKitVersions$).toEqual({ prop: '_brandKitVersions' });
    });

    it('GetKitsForCompany returns company kits first (by Name) then org-wide kits, excluding other companies and Inactive kits, comparing companyId case-insensitively', () => {
        backing._brandKits = [
            makeKit({ ID: 'org-z', Name: 'Zeta Org Kit', CompanyID: null, Status: 'Active' }),
            makeKit({ ID: 'org-a', Name: 'Alpha Org Kit', CompanyID: null, Status: 'Active' }),
            makeKit({ ID: COMPANY_A_KIT_ID, Name: 'Zulu Company A Kit', CompanyID: COMPANY_A_ID.toUpperCase(), Status: 'Active' }),
            makeKit({ ID: 'comp-a-2', Name: 'Bravo Company A Kit', CompanyID: COMPANY_A_ID.toLowerCase(), Status: 'Active' }),
            makeKit({ ID: COMPANY_B_KIT_ID, Name: 'Company B Kit', CompanyID: COMPANY_B_ID, Status: 'Active' }),
            makeKit({ ID: INACTIVE_KIT_ID, Name: 'Inactive Company A Kit', CompanyID: COMPANY_A_ID, Status: 'Inactive' }),
            makeKit({ ID: 'inactive-org', Name: 'Inactive Org Kit', CompanyID: null, Status: 'Inactive' }),
        ];

        const kits = BrandKitEngine.Instance.GetKitsForCompany(COMPANY_A_ID.toLowerCase());
        expect(kits.map(k => k.Name)).toEqual([
            'Bravo Company A Kit',
            'Zulu Company A Kit',
            'Alpha Org Kit',
            'Zeta Org Kit',
        ]);
    });

    describe('GetDefaultKit', () => {
        it('returns company default when present, falls back to org-wide default, returns null when none, and ignores Inactive defaults', () => {
            backing._brandKits = [
                makeKit({ ID: INACTIVE_KIT_ID, Name: 'Inactive Company A Default', CompanyID: COMPANY_A_ID, IsDefault: true, Status: 'Inactive' }),
                makeKit({ ID: ORG_KIT_ID, Name: 'Org Default', CompanyID: null, IsDefault: true, Status: 'Active' }),
                makeKit({ ID: COMPANY_A_KIT_ID, Name: 'Company A Default', CompanyID: COMPANY_A_ID, IsDefault: true, Status: 'Active' }),
            ];

            expect(BrandKitEngine.Instance.GetDefaultKit(COMPANY_A_ID.toLowerCase())?.ID).toBe(COMPANY_A_KIT_ID);
            expect(BrandKitEngine.Instance.GetDefaultKit(COMPANY_B_ID)?.ID).toBe(ORG_KIT_ID);
            expect(BrandKitEngine.Instance.GetDefaultKit(null)?.ID).toBe(ORG_KIT_ID);

            backing._brandKits = [
                makeKit({ ID: INACTIVE_KIT_ID, Name: 'Inactive Org Default', CompanyID: null, IsDefault: true, Status: 'Inactive' }),
            ];
            expect(BrandKitEngine.Instance.GetDefaultKit(COMPANY_A_ID)).toBeNull();
            expect(BrandKitEngine.Instance.GetDefaultKit(null)).toBeNull();
        });
    });

    describe('GetAssets and GetGenerationReferenceAssets', () => {
        beforeEach(() => {
            backing._brandKitAssets = [
                makeAsset({ ID: 'a1', BrandKitID: ORG_KIT_ID, Name: 'Zeta Asset', Sequence: 2, IsGenerationReference: true }),
                makeAsset({ ID: 'a2', BrandKitID: ORG_KIT_ID, Name: 'Beta Asset', Sequence: 1, IsGenerationReference: false }),
                makeAsset({ ID: 'a3', BrandKitID: ORG_KIT_ID, Name: 'Alpha Asset', Sequence: 2, IsGenerationReference: true }),
                makeAsset({ ID: 'a4', BrandKitID: COMPANY_A_KIT_ID, Name: 'Other Kit Asset', Sequence: 1, IsGenerationReference: true }),
            ];
        });

        it('GetAssets orders by Sequence ascending then Name', () => {
            const assets = BrandKitEngine.Instance.GetAssets(ORG_KIT_ID.toLowerCase());
            expect(assets.map(a => a.Name)).toEqual(['Beta Asset', 'Alpha Asset', 'Zeta Asset']);
        });

        it('GetGenerationReferenceAssets returns only IsGenerationReference assets in the same order', () => {
            const refs = BrandKitEngine.Instance.GetGenerationReferenceAssets(ORG_KIT_ID);
            expect(refs.map(a => a.Name)).toEqual(['Alpha Asset', 'Zeta Asset']);
        });
    });

    describe('GetEffectiveGenerationPolicy', () => {
        it('returns defaults (images true, video true, people false) when kit is null or policy is NULL or {}', () => {
            expect(DEFAULT_BRAND_GENERATION_POLICY).toEqual({
                AllowGeneratedImages: true,
                AllowGeneratedVideo: true,
                AllowSyntheticPeople: false,
                AvoidSubjects: [],
            });

            expect(BrandKitEngine.Instance.GetEffectiveGenerationPolicy(null)).toEqual({
                AllowGeneratedImages: true,
                AllowGeneratedVideo: true,
                AllowSyntheticPeople: false,
                AvoidSubjects: [],
            });

            const nullPolicyKit = makeKit({ GenerationPolicyObject: null }) as unknown as MJBrandKitEntity;
            expect(BrandKitEngine.Instance.GetEffectiveGenerationPolicy(nullPolicyKit)).toEqual({
                AllowGeneratedImages: true,
                AllowGeneratedVideo: true,
                AllowSyntheticPeople: false,
                AvoidSubjects: [],
            });

            const emptyPolicyKit = makeKit({ GenerationPolicyObject: {} }) as unknown as MJBrandKitEntity;
            expect(BrandKitEngine.Instance.GetEffectiveGenerationPolicy(emptyPolicyKit)).toEqual({
                AllowGeneratedImages: true,
                AllowGeneratedVideo: true,
                AllowSyntheticPeople: false,
                AvoidSubjects: [],
            });
        });

        it('honors boolean AllowSyntheticPeople: true and treats non-boolean values as false', () => {
            const allowPeopleKit = makeKit({
                GenerationPolicyObject: {
                    AllowSyntheticPeople: true,
                    AvoidSubjects: ['competitors', 42, 'stock handshakes'],
                    StylePrompt: 'Clean editorial lighting',
                    MaxGenerationCostPerRun: 12.5,
                },
            }) as unknown as MJBrandKitEntity;

            expect(BrandKitEngine.Instance.GetEffectiveGenerationPolicy(allowPeopleKit)).toEqual({
                AllowGeneratedImages: true,
                AllowGeneratedVideo: true,
                AllowSyntheticPeople: true,
                AvoidSubjects: ['competitors', 'stock handshakes'],
                StylePrompt: 'Clean editorial lighting',
                MaxGenerationCostPerRun: 12.5,
            });

            const stringPeopleKit = makeKit({
                GenerationPolicyObject: { AllowSyntheticPeople: 'yes' },
            }) as unknown as MJBrandKitEntity;

            expect(BrandKitEngine.Instance.GetEffectiveGenerationPolicy(stringPeopleKit)).toEqual({
                AllowGeneratedImages: true,
                AllowGeneratedVideo: true,
                AllowSyntheticPeople: false,
                AvoidSubjects: [],
            });
        });

        it('fails closed (all three booleans false, LogError called once, no throw) when GenerationPolicyObject throws', () => {
            const throwingKit = {
                ID: ORG_KIT_ID,
                Name: 'Broken Kit',
                get GenerationPolicyObject(): never {
                    throw new SyntaxError('Unexpected token in JSON');
                },
            } as unknown as MJBrandKitEntity;

            const policy = BrandKitEngine.Instance.GetEffectiveGenerationPolicy(throwingKit);
            expect(policy).toEqual({
                AllowGeneratedImages: false,
                AllowGeneratedVideo: false,
                AllowSyntheticPeople: false,
                AvoidSubjects: [],
            });
            expect(logErrorSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe('ResolveBrandKit', () => {
        const v1Config: IBrandKitConfiguration = {
            Style: {
                Palette: [{ Name: 'Primary', Value: '#0076B6' }],
                Typography: [{ Role: 'Body', FontFamily: 'Inter, sans-serif' }],
            },
            TTSVoice: { Provider: 'ElevenLabs', VoiceID: 'tts-voice-v1' },
            EditorialVoice: {
                ToneTraits: ['Practical', 'Authoritative'],
                BannedPhrases: ['synergy'],
                PreferredTerms: { customers: 'members' },
            },
            NeverInvent: ['Exact customer logos'],
            WebTokens: { BorderRadiusPx: 6, ButtonStyle: 'rounded', Density: 'comfortable' },
        };

        const v2Config: IBrandKitConfiguration = {
            Style: {
                Palette: [{ Name: 'Primary', Value: '#7C3AED' }],
                Typography: [{ Role: 'Body', FontFamily: 'Plus Jakarta Sans, sans-serif' }],
            },
            TTSVoice: { Provider: 'ElevenLabs', VoiceID: 'tts-voice-v2' },
            EditorialVoice: {
                ToneTraits: ['Bold', 'Modern'],
                BannedPhrases: ['legacy'],
            },
            NeverInvent: ['Unverified ARR numbers'],
            WebTokens: { BorderRadiusPx: 14, ButtonStyle: 'pill', Density: 'spacious' },
        };

        const v1Assets: IBrandKitAssetSnapshotItem[] = [
            {
                AssetID: 'a-1',
                FileID: 'f-1',
                Name: 'V1 Logo',
                AssetType: 'LogoMark',
                IsPrimary: true,
                PublicURL: 'https://cdn.example.com/v1-logo.svg',
                AltText: 'V1 Mark',
            },
        ];

        const v2Assets: IBrandKitAssetSnapshotItem[] = [
            {
                AssetID: 'a-2',
                FileID: 'f-2',
                Name: 'V2 Logo',
                AssetType: 'LogoMark',
                IsPrimary: true,
                PublicURL: 'https://cdn.example.com/v2-logo.svg',
                AltText: 'V2 Mark',
            },
        ];

        beforeEach(() => {
            backing._brands = [
                makeBrand({ ID: BRAND_PARENT_ID, Name: 'Parent Brand', ParentBrandID: null }),
                makeBrand({ ID: BRAND_CHILD_ID, Name: 'Child Event Brand', ParentBrandID: BRAND_PARENT_ID }),
            ];
            backing._brandKits = [
                makeKit({
                    ID: ORG_KIT_ID,
                    Name: 'Parent Brand Kit',
                    BrandID: BRAND_PARENT_ID,
                    CurrentPublishedVersionID: VERSION_2_ID,
                    IsDefault: true,
                    Status: 'Active',
                }),
            ];
            backing._brandKitVersions = [
                makeVersion({
                    ID: VERSION_1_ID,
                    BrandKitID: ORG_KIT_ID,
                    VersionNumber: 1,
                    Status: 'Superseded',
                    ConfigurationObject: v1Config,
                    AssetSnapshotObject: v1Assets,
                }),
                makeVersion({
                    ID: VERSION_2_ID,
                    BrandKitID: ORG_KIT_ID,
                    VersionNumber: 2,
                    Status: 'Published',
                    ConfigurationObject: v2Config,
                    AssetSnapshotObject: v2Assets,
                }),
            ];
        });

        it('follows CurrentPublishedVersionID in follow-latest mode and preserves distinct EditorialVoice vs Video Studio TTS Voice', async () => {
            const resolved = await BrandKitEngine.Instance.ResolveBrandKit({
                brandKitId: ORG_KIT_ID.toLowerCase(),
            });

            expect(resolved).not.toBeNull();
            expect(resolved!.IsPinnedVersion).toBe(false);
            expect(resolved!.VersionNumber).toBe(2);
            expect(resolved!.Brand?.ID).toBe(BRAND_PARENT_ID);
            expect(resolved!.BrandKitVersion?.ID).toBe(VERSION_2_ID);
            expect(resolved!.Voice?.VoiceID).toBe('tts-voice-v2');
            expect(resolved!.EditorialVoice).toEqual(v2Config.EditorialVoice);
            expect(resolved!.NeverInvent).toEqual(['Unverified ARR numbers']);
            expect(resolved!.WebTokens).toEqual(v2Config.WebTokens);
            expect(resolved!.AssetSnapshot).toEqual(v2Assets);
        });

        it('pins to exact immutable version when brandKitVersionId is supplied, unaffected by CurrentPublishedVersionID advancing', async () => {
            const pinned = await BrandKitEngine.Instance.ResolveBrandKit({
                brandKitId: ORG_KIT_ID,
                brandKitVersionId: VERSION_1_ID,
            });

            expect(pinned).not.toBeNull();
            expect(pinned!.IsPinnedVersion).toBe(true);
            expect(pinned!.VersionNumber).toBe(1);
            expect(pinned!.BrandKitVersion?.ID).toBe(VERSION_1_ID);
            expect(pinned!.Voice?.VoiceID).toBe('tts-voice-v1');
            expect(pinned!.EditorialVoice).toEqual(v1Config.EditorialVoice);
            expect(pinned!.NeverInvent).toEqual(['Exact customer logos']);
            expect(pinned!.WebTokens).toEqual(v1Config.WebTokens);
            expect(pinned!.AssetSnapshot).toEqual(v1Assets);
        });

        it('resolves by brandId including ParentBrandID fallback when sub-brand has no direct kit', async () => {
            const resolved = await BrandKitEngine.Instance.ResolveBrandKit({ brandId: BRAND_CHILD_ID });
            expect(resolved).not.toBeNull();
            expect(resolved!.BrandKit.ID).toBe(ORG_KIT_ID);
            expect(resolved!.VersionNumber).toBe(2);
        });

        it('synthesizes resolved kit from live BrandKit and BrandKitAssets when CurrentPublishedVersionID is null (Video Studio back-compat)', async () => {
            backing._brandKits = [
                makeKit({
                    ID: COMPANY_A_KIT_ID,
                    Name: 'Legacy Video Kit',
                    Status: 'Active',
                    CurrentPublishedVersionID: null,
                    VoiceObject: { Provider: 'ElevenLabs', VoiceID: 'legacy-tts-voice', PronunciationNotes: 'Say M-J' },
                    StyleObject: { Palette: [{ Name: 'Primary', Value: '#0076B6' }], Typography: [] },
                    ConfigurationObject: {
                        EditorialVoice: { ToneTraits: ['Warm'] },
                        WebTokens: { BorderRadiusPx: 8 },
                    },
                    NeverInventObject: ['Do not fabricate testimonials'],
                }),
            ];
            backing._brandKitAssets = [
                makeAsset({
                    ID: 'asset-legacy',
                    BrandKitID: COMPANY_A_KIT_ID,
                    FileID: 'file-legacy',
                    Name: 'Legacy Logo',
                    AssetType: 'Logo',
                    IsPrimary: true,
                    ConfigurationObject: { PublicURL: 'https://cdn.example.com/legacy.png', AltText: 'Legacy' },
                }),
            ];

            const resolved = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: COMPANY_A_KIT_ID });
            expect(resolved).not.toBeNull();
            expect(resolved!.BrandKitVersion).toBeNull();
            expect(resolved!.IsPinnedVersion).toBe(false);
            expect(resolved!.Voice).toEqual({
                Provider: 'ElevenLabs',
                VoiceID: 'legacy-tts-voice',
                PronunciationNotes: 'Say M-J',
            });
            expect(resolved!.EditorialVoice).toEqual({ ToneTraits: ['Warm'] });
            expect(resolved!.NeverInvent).toEqual(['Do not fabricate testimonials']);
            expect(resolved!.WebTokens).toEqual({ BorderRadiusPx: 8 });
            expect(resolved!.AssetSnapshot).toEqual([
                {
                    AssetID: 'asset-legacy',
                    FileID: 'file-legacy',
                    Name: 'Legacy Logo',
                    AssetType: 'Logo',
                    IsPrimary: true,
                    PublicURL: 'https://cdn.example.com/legacy.png',
                    AltText: 'Legacy',
                },
            ]);
        });

        it('returns null for unknown brandKitVersionId, mismatched brandKitId+versionId, or unknown brandId', async () => {
            expect(await BrandKitEngine.Instance.ResolveBrandKit({ brandKitVersionId: 'missing-ver' })).toBeNull();
            expect(
                await BrandKitEngine.Instance.ResolveBrandKit({
                    brandKitId: COMPANY_A_KIT_ID,
                    brandKitVersionId: VERSION_1_ID,
                }),
            ).toBeNull();
            expect(await BrandKitEngine.Instance.ResolveBrandKit({ brandId: 'missing-brand' })).toBeNull();
        });

        it('wires ThemeEngine via LoadBrandKitThemeSync without circular imports', async () => {
            LoadBrandKitThemeSync();
            const themeResult = await ThemeEngine.ResolveThemeWithBrandKit({
                ID: 'theme-1',
                Seeds: JSON.stringify({ primary: '#000000' }),
                BrandKitID: ORG_KIT_ID,
            });
            expect(themeResult.brandKitOverrides['--mj-brand-primary']).toBe('#7c3aed');
            expect(themeResult.brandKitOverrides['--mj-radius-md']).toBe('14px');
            expect(themeResult.logos.lightMarkURL).toBe('https://cdn.example.com/v2-logo.svg');
        });

        it('isolates nested values across pinned resolutions', async () => {
            const resolve = () => BrandKitEngine.Instance.ResolveBrandKit({ brandKitVersionId: VERSION_1_ID });
            const first = await resolve();
            first!.Style!.Palette[0].Value = '#ffffff';
            first!.EditorialVoice!.ToneTraits!.push('changed');
            const second = await resolve();
            expect(second!.Style!.Palette[0].Value).toBe('#0076B6');
            expect(second!.EditorialVoice!.ToneTraits).not.toContain('changed');
        });

        it('prevents mutation of cached snapshot state through returned entity references', async () => {
            const first = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitVersionId: VERSION_1_ID });
            expect(() => {
                first!.BrandKitVersion!.ConfigurationObject.Style!.Palette[0].Value = '#111111';
            }).not.toThrow();
            const second = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitVersionId: VERSION_1_ID });
            expect(second!.Style!.Palette[0].Value).toBe('#0076B6');
        });

        it('detaches publication dates from cached versions', async () => {
            const resolve = () => BrandKitEngine.Instance.ResolveBrandKit({ brandKitVersionId: VERSION_1_ID });
            const first = await resolve();
            const original = first!.BrandKitVersion!.PublishedAt!.getTime();
            first!.BrandKitVersion!.PublishedAt!.setTime(0);
            expect((await resolve())!.BrandKitVersion!.PublishedAt!.getTime()).toBe(original);
        });

        it('blocks ORM reload and bulk mutation methods on detached entity snapshots', async () => {
            const versionWithMethods = makeVersion({
                ID: VERSION_1_ID,
                BrandKitID: ORG_KIT_ID,
                VersionNumber: 1,
                Status: 'Superseded',
                Load(newId: string) {
                    (this as Record<string, unknown>).ID = newId;
                    return Promise.resolve(true);
                },
                SetMany(vals: Record<string, unknown>) {
                    Object.assign(this, vals);
                },
                LoadFromData(vals: Record<string, unknown>) {
                    Object.assign(this, vals);
                    return Promise.resolve(true);
                },
                CopyFrom() {
                    return true;
                },
                Save() {
                    return Promise.resolve(true);
                },
                Delete() {
                    return Promise.resolve(true);
                },
                NewRecord() {
                    (this as Record<string, unknown>).ID = 'wiped';
                },
            });
            backing._brandKitVersions = [versionWithMethods, ...backing._brandKitVersions.slice(1)];

            const resolved = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitVersionId: VERSION_1_ID });
            expect(resolved).not.toBeNull();
            const ver = resolved!.BrandKitVersion as unknown as {
                ID: string;
                VersionNumber: number;
                Load: (id: string) => Promise<boolean>;
                SetMany: (vals: Record<string, unknown>) => void;
                LoadFromData: (vals: Record<string, unknown>) => Promise<boolean>;
                CopyFrom: (other: unknown) => boolean;
                Save: () => Promise<boolean>;
                Delete: () => Promise<boolean>;
                NewRecord: () => void;
            };

            expect(() => ver.Load('mutated-id')).toThrow(TypeError);
            expect(() => ver.SetMany({ VersionNumber: 999 })).toThrow(TypeError);
            expect(() => ver.LoadFromData({ ID: 'mutated-id' })).toThrow(TypeError);
            expect(() => ver.CopyFrom({})).toThrow(TypeError);
            expect(() => ver.Save()).toThrow(TypeError);
            expect(() => ver.Delete()).toThrow(TypeError);
            expect(() => ver.NewRecord()).toThrow(TypeError);

            const after = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitVersionId: VERSION_1_ID });
            expect(after).not.toBeNull();
            expect(after!.BrandKitVersion!.ID).toBe(VERSION_1_ID);
            expect(after!.BrandKitVersion!.VersionNumber).toBe(1);
        });

        it('refuses to pin an editable draft', async () => {
            backing._brandKitVersions = [makeVersion({ Status: 'Draft' })];
            expect(await BrandKitEngine.Instance.ResolveBrandKit({ brandKitVersionId: VERSION_1_ID })).toBeNull();
        });

        it('does not substitute live edits for a missing published version', async () => {
            backing._brandKitVersions = [];
            expect(await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: ORG_KIT_ID })).toBeNull();
        });

        it('refuses follow-latest resolution when CurrentPublishedVersionID points to a Draft version', async () => {
            backing._brandKits = [makeKit({ CurrentPublishedVersionID: VERSION_1_ID })];
            backing._brandKitVersions = [makeVersion({ ID: VERSION_1_ID, Status: 'Draft' })];
            expect(await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: ORG_KIT_ID })).toBeNull();
        });

        it('keeps malformed snapshot generation policies fail-closed', async () => {
            backing._brandKits = [makeKit({ CurrentPublishedVersionID: VERSION_1_ID })];
            backing._brandKitVersions = [makeVersion({ Configuration: JSON.stringify({ GenerationPolicy: [] }) })];
            const kit = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: ORG_KIT_ID });
            expect(kit!.GenerationPolicy).toMatchObject({ AllowGeneratedImages: false, AllowGeneratedVideo: false, AllowSyntheticPeople: false });
        });

        it('does not expose the cached version through valueOf', async () => {
            const resolve = () => BrandKitEngine.Instance.ResolveBrandKit({ brandKitVersionId: VERSION_1_ID });
            const first = await resolve();
            const original = first!.BrandKitVersion!.PublishedAt!.getTime();
            const exposed = first!.BrandKitVersion!.valueOf();
            if ('PublishedAt' in exposed && exposed.PublishedAt instanceof Date) {
                exposed.PublishedAt.setTime(0);
            }
            expect((await resolve())!.BrandKitVersion!.PublishedAt!.getTime()).toBe(original);
        });

        it('does not expose cached target through valueOf, Hydrate, or own property descriptors', async () => {
            let hydratedPayload: Record<string, unknown> | null = null;
            const versionWithOrmMethods = makeVersion({
                ID: VERSION_1_ID,
                BrandKitID: ORG_KIT_ID,
                VersionNumber: 1,
                Status: 'Published',
                PublishedAt: new Date('2026-01-01T00:00:00Z'),
                ConfigurationObject: v1Config,
                AssetSnapshotObject: v1Assets,
                Hydrate(data: Record<string, unknown>) {
                    hydratedPayload = data;
                    Object.assign(this, data);
                },
            });
            backing._brandKitVersions = [versionWithOrmMethods];

            const resolved = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitVersionId: VERSION_1_ID });
            expect(resolved).not.toBeNull();
            const ver = resolved!.BrandKitVersion!;
            expect(ver.valueOf()).not.toBe(versionWithOrmMethods);
            expect(Object.prototype.valueOf.call(ver)).not.toBe(versionWithOrmMethods);
            expect(typeof Reflect.get(ver, 'Hydrate')).not.toBe('function');
            expect(hydratedPayload).toBeNull();
            expect(Object.getOwnPropertyDescriptor(ver, 'PublishedAt')?.value).not.toBe(versionWithOrmMethods.PublishedAt);
        });
    });

    describe('PublishBrandKitVersion', () => {
        it('persists a new immutable snapshot, transitions prior Published version to Superseded, and updates CurrentPublishedVersionID', async () => {
            const kitRow = makeKit({
                ID: ORG_KIT_ID,
                Name: 'Acme Kit',
                CurrentPublishedVersionID: VERSION_1_ID,
                StyleObject: {
                    Palette: [{ Name: 'Primary', Value: '#0EA5E9' }],
                    Typography: [{ Role: 'Body', FontFamily: 'Montserrat, sans-serif' }],
                },
                VoiceObject: { Provider: 'OpenAI', VoiceID: 'alloy' },
                ConfigurationObject: {
                    EditorialVoice: { ToneTraits: ['Clear', 'Concise'] },
                    WebTokens: { BorderRadiusPx: 10, ButtonStyle: 'rounded', Density: 'comfortable' },
                },
                NeverInventObject: ['Do not invent pricing'],
            });
            const priorPublishedRow = makeVersion({
                ID: VERSION_1_ID,
                BrandKitID: ORG_KIT_ID,
                VersionNumber: 1,
                Status: 'Published',
            });

            const primaryAssetRow: Record<string, unknown> = {
                ID: 'asset-1',
                BrandKitID: ORG_KIT_ID,
                FileID: 'file-1',
                Name: 'Primary Mark',
                AssetType: 'LogoMark',
                IsPrimary: true,
                Sequence: 1,
                IsGenerationReference: false,
                ConfigurationObject: { PublicURL: 'https://cdn.example.com/mark.svg', AltText: 'Mark' },
            };
            backing._brandKits = [kitRow];
            backing._brandKitVersions = [priorPublishedRow];
            backing._brandKitAssets = [makeAsset(primaryAssetRow)];

            const store: MockEntityStore = {
                kits: new Map([[ORG_KIT_ID.toLowerCase(), { ...kitRow }]]),
                versions: new Map([[VERSION_1_ID.toLowerCase(), { ...priorPublishedRow }]]),
                assets: [primaryAssetRow],
                tgSubmittedCount: 0,
                tgVariables: [],
            };
            const provider = createMockPublishProvider(store);

            const res = await BrandKitEngine.Instance.PublishBrandKitVersion({
                brandKitId: ORG_KIT_ID,
                changeSummary: 'Updated primary color and editorial tone',
                publishedByUser: { ID: 'user-publisher' } as never,
                provider: provider as never,
            });

            expect(res.Success).toBe(true);
            expect(res.Version).toBeDefined();
            expect(res.Version!.ID).toBe(VERSION_NEW_ID);
            expect(res.Version!.VersionNumber).toBe(2);
            expect(res.Version!.Status).toBe('Published');
            expect(res.Version!.PublishedByUserID).toBe('user-publisher');
            expect(res.SupersededVersionIDs).toEqual([VERSION_1_ID]);

            expect(store.versions.get(VERSION_1_ID.toLowerCase())?.Status).toBe('Superseded');
            expect(store.kits.get(ORG_KIT_ID.toLowerCase())?.CurrentPublishedVersionID).toBe(VERSION_NEW_ID);

            const parsedConfig = JSON.parse(String(res.Version!.Configuration)) as IBrandKitConfiguration;
            expect(parsedConfig.TTSVoice?.VoiceID).toBe('alloy');
            expect(parsedConfig.EditorialVoice?.ToneTraits).toEqual(['Clear', 'Concise']);
            expect(parsedConfig.NeverInvent).toEqual(['Do not invent pricing']);
            expect(parsedConfig.WebTokens?.BorderRadiusPx).toBe(10);

            const parsedAssets = JSON.parse(String(res.Version!.AssetSnapshot)) as IBrandKitAssetSnapshotItem[];
            expect(parsedAssets).toHaveLength(1);
            expect(parsedAssets[0].PublicURL).toBe('https://cdn.example.com/mark.svg');

            // Local cache is immediately updated so follow-latest ResolveBrandKit sees v2
            const latestResolved = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: ORG_KIT_ID });
            expect(latestResolved?.VersionNumber).toBe(2);
            expect(latestResolved?.BrandKitVersion?.ID).toBe(VERSION_NEW_ID);
        });

        it('commits via TransactionGroup when provider supports CreateTransactionGroup', async () => {
            const kitRow = makeKit({ ID: ORG_KIT_ID, CurrentPublishedVersionID: VERSION_1_ID });
            const priorRow = makeVersion({ ID: VERSION_1_ID, BrandKitID: ORG_KIT_ID, VersionNumber: 1, Status: 'Published' });
            backing._brandKits = [kitRow];
            backing._brandKitVersions = [priorRow];

            const store: MockEntityStore = {
                kits: new Map([[ORG_KIT_ID.toLowerCase(), { ...kitRow }]]),
                versions: new Map([[VERSION_1_ID.toLowerCase(), { ...priorRow }]]),
                assets: [],
                useTransactionGroup: true,
                tgSubmitSucceeds: true,
                tgSubmittedCount: 0,
                tgVariables: [],
            };
            const provider = createMockPublishProvider(store);

            const res = await BrandKitEngine.Instance.PublishBrandKitVersion({
                brandKitId: ORG_KIT_ID,
                provider: provider as never,
            });

            expect(res.Success).toBe(true);
            expect(store.tgSubmittedCount).toBe(1);
            expect(res.SupersededVersionIDs).toEqual([VERSION_1_ID]);
        });

        it('rolls back superseded prior version and deletes new version if BrandKit.Save fails mid-publish', async () => {
            const kitRow = makeKit({ ID: ORG_KIT_ID, CurrentPublishedVersionID: VERSION_1_ID });
            const priorRow = makeVersion({ ID: VERSION_1_ID, BrandKitID: ORG_KIT_ID, VersionNumber: 1, Status: 'Published' });
            backing._brandKits = [kitRow];
            backing._brandKitVersions = [priorRow];

            const store: MockEntityStore = {
                kits: new Map([[ORG_KIT_ID.toLowerCase(), { ...kitRow }]]),
                versions: new Map([[VERSION_1_ID.toLowerCase(), { ...priorRow }]]),
                assets: [],
                failKitSave: true,
                tgSubmittedCount: 0,
                tgVariables: [],
            };
            const provider = createMockPublishProvider(store);

            const res = await BrandKitEngine.Instance.PublishBrandKitVersion({
                brandKitId: ORG_KIT_ID,
                provider: provider as never,
            });

            expect(res.Success).toBe(false);
            expect(res.ErrorMessage).toContain('Kit CurrentPublishedVersionID save failed');
            expect(store.versions.get(VERSION_1_ID.toLowerCase())?.Status).toBe('Published');
            expect(store.versions.has(VERSION_NEW_ID.toLowerCase())).toBe(false);
            expect(store.kits.get(ORG_KIT_ID.toLowerCase())?.CurrentPublishedVersionID).toBe(VERSION_1_ID);
        });

        it('does not submit when the kit fails transaction enlistment', async () => {
            const kit = makeKit({ Save: async () => false });
            const store: MockEntityStore = { kits: new Map([[ORG_KIT_ID, kit]]), versions: new Map(), assets: [], useTransactionGroup: true, tgSubmittedCount: 0, tgVariables: [] };
            const provider = createMockPublishProvider(store);
            const result = await BrandKitEngine.Instance.PublishBrandKitVersion({ brandKitId: ORG_KIT_ID, provider: provider as never });
            expect(result.Success).toBe(false);
            expect(store.tgSubmittedCount).toBe(0);
        });

        it('does not downgrade failed CreateTransactionGroup initialization to an unprotected publish', async () => {
            const kit = makeKit({});
            const store: MockEntityStore = { kits: new Map([[ORG_KIT_ID, kit]]), versions: new Map(), assets: [], tgSubmittedCount: 0, tgVariables: [] };
            const provider = createMockPublishProvider(store);
            provider.CreateTransactionGroup = async () => {
                throw new Error('Transaction initialization failed');
            };
            const result = await BrandKitEngine.Instance.PublishBrandKitVersion({ brandKitId: ORG_KIT_ID, provider: provider as never });
            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain('Transaction initialization failed');
            expect(store.versions.size).toBe(0);
        });

        it('compensates a rejected kit save', async () => {
            const kit = makeKit({ Save: async () => { throw new Error('write rejected'); } });
            const store: MockEntityStore = { kits: new Map([[ORG_KIT_ID, kit]]), versions: new Map(), assets: [], tgSubmittedCount: 0, tgVariables: [] };
            const provider = createMockPublishProvider(store);
            await BrandKitEngine.Instance.PublishBrandKitVersion({ brandKitId: ORG_KIT_ID, provider: provider as never }).catch(() => undefined);
            expect(store.versions.size).toBe(0);
        });

        it('publishes the selected provider assets instead of cached assets', async () => {
            backing._brandKitAssets = [makeAsset({ Name: 'Provider A logo' })];
            const kit = makeKit({});
            const store: MockEntityStore = { kits: new Map([[ORG_KIT_ID, kit]]), versions: new Map(), assets: [], tgSubmittedCount: 0, tgVariables: [] };
            mockRunViewResults.set('MJ: Brand Kit Assets', { Success: true, Results: [makeAsset({ Name: 'Provider B logo' })] });
            const provider = createMockPublishProvider(store);
            const result = await BrandKitEngine.Instance.PublishBrandKitVersion({ brandKitId: ORG_KIT_ID, provider: provider as never });
            expect(JSON.parse(result.Version!.AssetSnapshot!)[0].Name).toBe('Provider B logo');
        });

        it('isolates two providers with the same kit ID and requires explicit acting principal on server database providers', async () => {
            const kitA = makeKit({ ID: ORG_KIT_ID, CurrentPublishedVersionID: VERSION_1_ID });
            const verA = makeVersion({ ID: VERSION_1_ID, BrandKitID: ORG_KIT_ID, VersionNumber: 1, Status: 'Published' });
            backing._brandKits = [kitA];
            backing._brandKitVersions = [verA];
            backing._brandKitAssets = [makeAsset({ Name: 'Provider A logo' })];
            const providerA = { InstanceConnectionString: 'db-a' };
            await BrandKitEngine.Instance.Config(false, { ID: 'system-user' } as never, providerA as never);

            const kitB = makeKit({ ID: ORG_KIT_ID, CurrentPublishedVersionID: null });
            const storeB: MockEntityStore = {
                kits: new Map([[ORG_KIT_ID.toLowerCase(), kitB]]),
                versions: new Map(),
                assets: [makeAsset({ Name: 'Provider B logo' })],
                tgSubmittedCount: 0,
                tgVariables: [],
            };
            const providerB = createMockPublishProvider(storeB);
            providerB.ProviderType = 'Database';

            // Omitting publishedByUser on a server Database provider must fail closed instead of falling back to BaseEngine.ContextUser
            const denied = await BrandKitEngine.Instance.PublishBrandKitVersion({
                brandKitId: ORG_KIT_ID,
                provider: providerB as never,
            });
            expect(denied.Success).toBe(false);
            expect(storeB.versions.size).toBe(0);

            const ok = await BrandKitEngine.Instance.PublishBrandKitVersion({
                brandKitId: ORG_KIT_ID,
                publishedByUser: { ID: 'publisher-b' } as never,
                provider: providerB as never,
            });
            expect(ok.Success).toBe(true);
            expect(ok.Version!.VersionNumber).toBe(1);
            expect(JSON.parse(ok.Version!.AssetSnapshot!)[0].Name).toBe('Provider B logo');
            // Provider A's cached pointer and version status remain untouched
            expect(kitA.CurrentPublishedVersionID).toBe(VERSION_1_ID);
            expect(verA.Status).toBe('Published');
        });

        it('keeps malformed live generation policy fail-closed after publishing and resolving the snapshot', async () => {
            const kitRow = makeKit({
                ID: ORG_KIT_ID,
                GenerationPolicy: '[]',
                GenerationPolicyObject: [] as unknown,
            });
            const store: MockEntityStore = {
                kits: new Map([[ORG_KIT_ID.toLowerCase(), kitRow]]),
                versions: new Map(),
                assets: [],
                tgSubmittedCount: 0,
                tgVariables: [],
            };
            const provider = createMockPublishProvider(store);
            const beforePolicy = BrandKitEngine.Instance.GetEffectiveGenerationPolicy(kitRow as unknown as MJBrandKitEntity);
            expect(beforePolicy).toMatchObject({ AllowGeneratedImages: false, AllowGeneratedVideo: false, AllowSyntheticPeople: false });

            const published = await BrandKitEngine.Instance.PublishBrandKitVersion({
                brandKitId: ORG_KIT_ID,
                provider: provider as never,
            });
            expect(published.Success).toBe(true);
            backing._brandKits = [kitRow];
            backing._brandKitVersions = [published.Version!];
            const afterResolved = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: ORG_KIT_ID });
            expect(afterResolved!.GenerationPolicy).toMatchObject({ AllowGeneratedImages: false, AllowGeneratedVideo: false, AllowSyntheticPeople: false });
        });

        it('ignores a stale publish completion after a newer version', async () => {
            const engine = BrandKitEngine.Instance;
            const kit = makeKit({ CurrentPublishedVersionID: VERSION_2_ID });
            const newer = makeVersion({ ID: VERSION_2_ID, VersionNumber: 2 });
            const older = makeVersion({ ID: VERSION_1_ID, VersionNumber: 1 });
            backing._brandKits = [kit];
            backing._brandKitVersions = [newer];
            engine['syncLocalCacheAfterPublish'](older as never, [], makeKit({ CurrentPublishedVersionID: VERSION_1_ID }) as never);
            expect((await engine.ResolveBrandKit({ brandKitId: ORG_KIT_ID }))?.VersionNumber).toBe(2);
        });

        it('preserves an explicitly empty AssetSnapshot ([]) on a promoted Draft instead of restoring live assets', async () => {
            const kitRow = makeKit({ ID: ORG_KIT_ID });
            const draftRow = makeVersion({
                ID: VERSION_1_ID,
                BrandKitID: ORG_KIT_ID,
                VersionNumber: 1,
                Status: 'Draft',
                Configuration: JSON.stringify({ Style: { Palette: [], Typography: [] } }),
                AssetSnapshot: '[]',
                AssetSnapshotObject: [],
            });
            const store: MockEntityStore = {
                kits: new Map([[ORG_KIT_ID.toLowerCase(), kitRow]]),
                versions: new Map([[VERSION_1_ID.toLowerCase(), draftRow]]),
                assets: [makeAsset({ Name: 'Live Logo Should Not Return' })],
                tgSubmittedCount: 0,
                tgVariables: [],
            };
            const provider = createMockPublishProvider(store);

            const res = await BrandKitEngine.Instance.PublishBrandKitVersion({
                brandKitId: ORG_KIT_ID,
                sourceDraftVersionId: VERSION_1_ID,
                provider: provider as never,
            });
            expect(res.Success).toBe(true);
            expect(JSON.parse(res.Version!.AssetSnapshot!)).toEqual([]);
        });

        it('aborts publication when reading BrandKitAssets from the provider fails', async () => {
            const kitRow = makeKit({ ID: ORG_KIT_ID });
            const store: MockEntityStore = {
                kits: new Map([[ORG_KIT_ID.toLowerCase(), kitRow]]),
                versions: new Map(),
                assets: [],
                tgSubmittedCount: 0,
                tgVariables: [],
            };
            const provider = createMockPublishProvider(store);
            mockRunViewResults.set('MJ: Brand Kit Assets', { Success: false, Results: [], ErrorMessage: 'Asset query failed' });

            const res = await BrandKitEngine.Instance.PublishBrandKitVersion({
                brandKitId: ORG_KIT_ID,
                provider: provider as never,
            });
            expect(res.Success).toBe(false);
            expect(res.ErrorMessage).toContain('Asset query failed');
            expect(store.versions.size).toBe(0);
        });

        it('aborts when the current publication cannot be loaded', async () => {
            const store: MockEntityStore = { kits: new Map([[ORG_KIT_ID, makeKit({ CurrentPublishedVersionID: VERSION_1_ID })]]), versions: new Map(), assets: [], useTransactionGroup: true, tgSubmittedCount: 0, tgVariables: [] };
            const provider = createMockPublishProvider(store);
            provider.ProviderType = 'Database';
            const result = await BrandKitEngine.Instance.PublishBrandKitVersion({ brandKitId: ORG_KIT_ID, provider: provider as never, publishedByUser: { ID: 'publisher' } as never });
            expect(result.Success).toBe(false);
            expect(store.tgSubmittedCount).toBe(0);
        });

        it('aborts when CurrentPublishedVersionID points to a Published version belonging to another kit', async () => {
            const OTHER_KIT_ID = '99999999-9999-4999-8999-999999999999';
            const OTHER_KIT_VERSION_ID = '88888888-8888-4888-8888-888888888877';
            const kitRow = makeKit({ ID: ORG_KIT_ID, CurrentPublishedVersionID: OTHER_KIT_VERSION_ID });
            const foreignVersionRow = makeVersion({
                ID: OTHER_KIT_VERSION_ID,
                BrandKitID: OTHER_KIT_ID,
                VersionNumber: 4,
                Status: 'Published',
            });
            const store: MockEntityStore = {
                kits: new Map([[ORG_KIT_ID.toLowerCase(), { ...kitRow }]]),
                versions: new Map([[OTHER_KIT_VERSION_ID.toLowerCase(), { ...foreignVersionRow }]]),
                assets: [],
                useTransactionGroup: true,
                tgSubmittedCount: 0,
                tgVariables: [],
            };
            const provider = createMockPublishProvider(store);
            provider.ProviderType = 'Database';

            const result = await BrandKitEngine.Instance.PublishBrandKitVersion({
                brandKitId: ORG_KIT_ID,
                provider: provider as never,
                publishedByUser: { ID: 'publisher' } as never,
            });
            expect(result.Success).toBe(false);
            expect(result.ErrorMessage).toContain(OTHER_KIT_ID);
            expect(store.tgSubmittedCount).toBe(0);
            expect(store.versions.get(OTHER_KIT_VERSION_ID.toLowerCase())?.Status).toBe('Published');
        });
    });

    describe('Public API JSDoc coverage', () => {
        it('documents every exported type alias, interface, class, function, and const with JSDoc', () => {
            const files = [
                path.resolve(__dirname, '../engines/BrandKitEngine.ts'),
                path.resolve(__dirname, '../engines/CanonGraphEngine.ts'),
                path.resolve(__dirname, '../../../ThemeEngine/src/brand-kit-sync.ts'),
            ];
            const exportRe = /^export\s+(?:async\s+)?(?:type|interface|class|function|const)\s+([A-Za-z0-9_]+)/;
            const missing: string[] = [];

            for (const filePath of files) {
                const lines = fs.readFileSync(filePath, 'utf8').split('\n');
                for (let i = 0; i < lines.length; i++) {
                    const match = exportRe.exec(lines[i]);
                    if (!match) continue;
                    const prev = i > 0 ? lines[i - 1].trim() : '';
                    if (!prev.endsWith('*/')) {
                        missing.push(`${path.basename(filePath)}:${i + 1} (${match[1]})`);
                    }
                }
            }

            expect(missing).toEqual([]);
        });
    });

    describe('Reactivity', () => {
        it('returns updated answer from GetDefaultKit when backing array is replaced and exposes BrandKits$ via ObserveProperty', () => {
            backing._brandKits = [
                makeKit({ ID: ORG_KIT_ID, Name: 'Initial Default', CompanyID: null, IsDefault: true, Status: 'Active' }),
            ];
            expect(BrandKitEngine.Instance.GetDefaultKit(null)?.Name).toBe('Initial Default');

            backing._brandKits = [
                makeKit({ ID: 'new-default', Name: 'Updated Default', CompanyID: null, IsDefault: true, Status: 'Active' }),
            ];
            expect(BrandKitEngine.Instance.GetDefaultKit(null)?.Name).toBe('Updated Default');

            expect(BrandKitEngine.Instance.BrandKits$).toEqual({ prop: '_brandKits' });
            expect(BrandKitEngine.Instance.BrandKitAssets$).toEqual({ prop: '_brandKitAssets' });
        });
    });

    describe('ExternalURL asset snapshots', () => {
        it('preserves ExternalURL and populates PublicURL fallback when FileID is null on live kit resolution', async () => {
            backing._brandKits = [
                makeKit({ ID: ORG_KIT_ID, Name: 'External Logo Kit', CompanyID: null, IsDefault: true, Status: 'Active' }),
            ];
            backing._brandKitAssets = [
                makeAsset({
                    ID: 'asset-ext-1',
                    BrandKitID: ORG_KIT_ID,
                    FileID: null,
                    ExternalURL: 'https://cdn.example.com/brand-logo.png',
                    Name: 'CDN Logo',
                    AssetType: 'Logo',
                    IsPrimary: true,
                    Configuration: null,
                    ConfigurationObject: null,
                }),
            ];

            const resolved = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: ORG_KIT_ID });
            expect(resolved).not.toBeNull();
            expect(resolved?.AssetSnapshot).toHaveLength(1);
            expect(resolved?.AssetSnapshot[0]).toMatchObject({
                AssetID: 'asset-ext-1',
                FileID: null,
                ExternalURL: 'https://cdn.example.com/brand-logo.png',
                PublicURL: 'https://cdn.example.com/brand-logo.png',
            });
        });
    });
});
