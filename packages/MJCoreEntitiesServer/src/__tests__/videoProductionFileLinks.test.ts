import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
    EntityInfo,
    TransactionGroupBase,
    TransactionItem,
    TransactionResult,
    UserInfo,
    type IMetadataProvider,
} from '@memberjunction/core';

const { mockRunView, mockWellKnownUserSource, mockArtifactPermEngine, mockLogError } = vi.hoisted(() => ({
    mockRunView: vi.fn(),
    mockWellKnownUserSource: {
        GetSystemUser: vi.fn(),
    },
    mockArtifactPermEngine: {
        ResolvePermissions: vi.fn(),
        MarkPermissionResolutionRecursionGuard: vi.fn(),
    },
    mockLogError: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockRunView {
        public Provider?: unknown;
        constructor(provider?: unknown) {
            this.Provider = provider;
        }
        public static FromMetadataProvider(provider?: unknown) {
            return new MockRunView(provider);
        }
        public RunView = mockRunView;
    }
    return {
        ...actual,
        RunView: MockRunView,
        LogError: mockLogError,
        WellKnownUserSource: {
            get Instance() {
                return mockWellKnownUserSource;
            },
        },
    };
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return {
        ...actual,
        ArtifactPermissionEngine: {
            get Instance() {
                return mockArtifactPermEngine;
            },
            MarkPermissionResolutionRecursionGuard: mockArtifactPermEngine.MarkPermissionResolutionRecursionGuard,
        },
    };
});

import {
    ExtractVideoProductionFileIDsFromJson,
    ExtractVideoProductionPosterFileIDFromJson,
    PrepareVideoProductionVersionSaveConfig,
    ReconcileVideoProductionArtifactFileLinks,
    RepairVideoProductionArtifactFileLinks,
    StampVerifiedVideoProductionPosterConfig,
    WithVideoProductionArtifactLock,
} from '../custom/videoProductionFileLinks.js';

const ARTIFACTS_ENTITY_ID = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD';
const ARTIFACT_ID = '11111111-1111-4111-8111-111111111111';
const MP4_16_9 = '22222222-2222-4222-8222-222222222222';
const MP4_9_16 = '33333333-3333-4333-8333-333333333333';
const POSTER_ID = '44444444-4444-4444-8444-444444444444';
const CAPTIONS_ID = '55555555-5555-4555-8555-555555555555';
const SHEET_ID = '66666666-6666-4666-8666-666666666666';
const REVIEW_ROUND_SHEET_ID = '67676767-6767-4676-8676-676767676767';
const STEM_ID = '77777777-7777-4777-8777-777777777777';
const SNAPSHOT_ID = '88888888-8888-4888-8888-888888888888';
const GEN_ASSET_ID = '99999999-9999-4999-8999-999999999999';
const BRAND_ASSET_ID = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
const VICTIM_SECRET_FILE_ID = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';
const OLD_MP4_ID = 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC';
const PREEXISTING_USER_PDF_ID = 'DDDDDDDD-DDDD-4DDD-8DDD-DDDDDDDDDDDD';
const VERSION_1_ID = 'EEEEEEEE-EEEE-4EEE-8EEE-EEEEEEEEEEEE';

const UI_AUTHOR = new UserInfo(null, { ID: 'user-author-1', Email: 'author@example.com' });
const SYSTEM_USER = new UserInfo(null, { ID: 'user-system-1', Email: 'system@example.com', Type: 'Owner' });

function makeSpecJson(overrides?: Record<string, unknown>): string {
    return JSON.stringify({
        SpecVersion: '1.0',
        Status: 'Delivered',
        Film: { OneSentence: 'Q4 board summary', Formats: ['16:9', '9:16'] },
        Assets: {
            Approved: [
                { Key: 'gen-bg', Kind: 'Image', FileID: GEN_ASSET_ID, Provenance: 'Generated' },
                { Key: 'brand:logo', Kind: 'Logo', FileID: BRAND_ASSET_ID, Provenance: 'BrandKit' },
            ],
            Required: [],
            NeverInvent: [],
        },
        DataSnapshot: {
            FileID: SNAPSHOT_ID,
            AsOf: '2026-12-28T00:00:00.000Z',
            Sources: ['Query:Q1'],
        },
        Audio: {
            Narration: {
                Script: [
                    { Key: 'line-1', BeatKey: 'beat-1', Text: 'Hello', AudioFileID: STEM_ID },
                    { Key: 'line-2', BeatKey: 'beat-2', Text: 'Temp', AudioFileID: 'inline:11111111-1111-4111-8111-111111111111' },
                ],
            },
            Captions: 'Sidecar',
            Cues: [],
        },
        Review: {
            Rounds: [
                {
                    RoundNumber: 1,
                    ContactSheetFileIDs: { '16:9': [REVIEW_ROUND_SHEET_ID] },
                },
            ],
        },
        Output: {
            Videos: {
                '16:9': { Format: '16:9', FileID: MP4_16_9 },
                '9:16': { Format: '9:16', FileID: MP4_9_16 },
            },
            PosterFileID: POSTER_ID,
            CaptionsFileID: CAPTIONS_ID,
            ContactSheetFileIDs: {
                '16:9': [SHEET_ID, 'inline:22222222-2222-4222-8222-222222222222'],
            },
        },
        ...overrides,
    });
}

interface CreatedLinkRow {
    FileID: string;
    EntityID: string;
    RecordID: string;
    ActorID: string;
    TransactionGroup: TransactionGroupBase | null;
    Deleted: boolean;
}

class StubTransactionGroup extends TransactionGroupBase {
    public get PendingCount(): number {
        return this.PendingTransactions.length;
    }
    protected async HandleSubmit(): Promise<TransactionResult[]> {
        return [];
    }
}

function createMockEntity<T extends BaseEntity>(props: Record<string, unknown>): T {
    return Object.defineProperties(
        Object.create(BaseEntity.prototype),
        Object.getOwnPropertyDescriptors(props),
    );
}

function createProviderMock(opts?: {
    failSaveForFileId?: string;
    failDeleteForCompensation?: boolean;
    failVersionLoad?: boolean;
    failVersionSaveForId?: string;
    failVersionSaveOnAttempt?: number;
    savedVersionConfigSink?: string[];
    savedVersionConfigsById?: Map<string, string>;
}) {
    const createdLinks: CreatedLinkRow[] = [];
    let versionSaveCount = 0;
    const artifactsEntity = new EntityInfo({ ID: ARTIFACTS_ENTITY_ID, Name: 'MJ: Artifacts' });

    async function mockGetEntityObject<T extends BaseEntity>(
        entityName: string,
        contextUser?: UserInfo,
    ): Promise<T>;
    async function mockGetEntityObject<T extends BaseEntity>(
        entityName: string,
        loadKey: CompositeKey,
        contextUser?: UserInfo,
    ): Promise<T>;
    async function mockGetEntityObject<T extends BaseEntity>(
        entityName: string,
        keyOrUser?: CompositeKey | UserInfo,
        maybeUser?: UserInfo,
    ): Promise<T> {
        const user = keyOrUser instanceof CompositeKey ? maybeUser : keyOrUser;
        if (entityName === 'MJ: Artifact Versions') {
            let loadedVersionId = '';
            let config: string | null = null;
            return createMockEntity<T>({
                get Configuration() {
                    return config;
                },
                set Configuration(v: string | null) {
                    config = v;
                },
                Load: vi.fn(async (id: string) => {
                    loadedVersionId = id;
                    return opts?.failVersionLoad !== true;
                }),
                Save: vi.fn(async () => {
                    versionSaveCount += 1;
                    if (
                        (opts?.failVersionSaveForId && loadedVersionId === opts.failVersionSaveForId) ||
                        (opts?.failVersionSaveOnAttempt && versionSaveCount >= opts.failVersionSaveOnAttempt)
                    ) {
                        return false;
                    }
                    if (config && opts?.savedVersionConfigSink) {
                        opts.savedVersionConfigSink.push(config);
                    }
                    if (config !== null && opts?.savedVersionConfigsById) {
                        opts.savedVersionConfigsById.set(loadedVersionId, config);
                    }
                    return true;
                }),
                LatestResult: { CompleteMessage: 'Simulated version save failure' },
            });
        }
        const row: CreatedLinkRow = {
            FileID: '',
            EntityID: '',
            RecordID: '',
            ActorID: user?.ID ?? '',
            TransactionGroup: null,
            Deleted: false,
        };
        return createMockEntity<T>({
            get FileID() {
                return row.FileID;
            },
            set FileID(v: string) {
                row.FileID = v;
            },
            get EntityID() {
                return row.EntityID;
            },
            set EntityID(v: string) {
                row.EntityID = v;
            },
            get RecordID() {
                return row.RecordID;
            },
            set RecordID(v: string) {
                row.RecordID = v;
            },
            get TransactionGroup() {
                return row.TransactionGroup;
            },
            set TransactionGroup(g: TransactionGroupBase | null) {
                row.TransactionGroup = g;
            },
            NewRecord: vi.fn(),
            LatestResult: { CompleteMessage: 'Simulated link save failure' },
            Save: vi.fn(async () => {
                if (opts?.failSaveForFileId && row.FileID === opts.failSaveForFileId) {
                    return false;
                }
                createdLinks.push(row);
                return true;
            }),
            Delete: vi.fn(async () => {
                if (opts?.failDeleteForCompensation) {
                    return false;
                }
                row.Deleted = true;
                return true;
            }),
        });
    }

    const provider: Pick<IMetadataProvider, 'EntityByName' | 'GetEntityObject'> = {
        EntityByName: vi.fn((name: string) =>
            name.toLowerCase() === 'mj: artifacts' ? artifactsEntity : undefined,
        ),
        GetEntityObject: mockGetEntityObject,
    };
    return { provider: provider as IMetadataProvider, createdLinks };
}

describe('videoProductionFileLinks — MJ: File Entity Record Links, provenance, transactions & IDOR protection', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockWellKnownUserSource.GetSystemUser.mockResolvedValue(SYSTEM_USER);
        mockArtifactPermEngine.ResolvePermissions.mockResolvedValue({
            CanRead: true,
            CanEdit: true,
            CanShare: true,
            CanDelete: true,
            Source: 'Owner',
        });
    });

    it('extracts all Video Production media FileIDs including historical Review.Rounds contact sheets while excluding ephemeral inline: IDs and global BrandKit assets (M5)', () => {
        const ids = ExtractVideoProductionFileIDsFromJson(makeSpecJson());
        expect(ids).toEqual(
            expect.arrayContaining([
                MP4_16_9,
                MP4_9_16,
                POSTER_ID,
                CAPTIONS_ID,
                SHEET_ID,
                REVIEW_ROUND_SHEET_ID,
                STEM_ID,
                SNAPSHOT_ID,
                GEN_ASSET_ID,
            ]),
        );
        expect(ids).not.toContain(BRAND_ASSET_ID);
        expect(ids.some((id) => id.startsWith('inline:'))).toBe(false);
        expect(ExtractVideoProductionPosterFileIDFromJson(makeSpecJson())).toBe(POSTER_ID);
    });

    it('preserves pre-existing attachments despite copied RawConfiguration.managedVideoFileIds and inherits persisted v1 provenance into v2 (H3)', async () => {
        const { provider } = createProviderMock();

        // Case 1: Pre-existing attachment already linked on artifact; caller copies managedVideoFileIds into RawConfiguration
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [{ FileID: POSTER_ID }] }) // existing links
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: POSTER_ID }] }) // caller readable
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: VERSION_1_ID, Configuration: null }] }); // persisted versions have NO managed provenance for POSTER_ID

        const copiedRes = await PrepareVideoProductionVersionSaveConfig({
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            ArtifactID: ARTIFACT_ID,
            Content: JSON.stringify({ Output: { PosterFileID: POSTER_ID } }),
            RawConfiguration: JSON.stringify({ managedVideoFileIds: [POSTER_ID] }),
        });

        expect(copiedRes.Success).toBe(true);
        expect(copiedRes.ManagedFileIDs).toEqual([]);

        // Case 2: Version 2 with fresh RawConfiguration=null inherits managed provenance from persisted Version 1
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [{ FileID: MP4_16_9 }] }) // existing link created by v1
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: MP4_16_9 }] }) // caller readable
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: VERSION_1_ID, Configuration: JSON.stringify({ managedVideoFileIds: [MP4_16_9] }) }],
            }); // persisted v1 owns MP4_16_9

        const secondVersionRes = await PrepareVideoProductionVersionSaveConfig({
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            ArtifactID: ARTIFACT_ID,
            Content: JSON.stringify({ Output: { Videos: { '16:9': { FileID: MP4_16_9 } } } }),
            RawConfiguration: null,
        });

        expect(secondVersionRes.Success).toBe(true);
        expect(secondVersionRes.ManagedFileIDs).toEqual([MP4_16_9]);
    });

    it('fails closed in PrepareVideoProductionVersionSaveConfig and Reconcile when any referenced FileID is unreadable (H1 + IDOR prevention)', async () => {
        const { provider, createdLinks } = createProviderMock();
        const specWithInjectedFile = makeSpecJson({
            Output: {
                Videos: {
                    '16:9': { Format: '16:9', FileID: MP4_16_9 },
                    '9:16': { Format: '9:16', FileID: VICTIM_SECRET_FILE_ID },
                },
                PosterFileID: POSTER_ID,
                CaptionsFileID: CAPTIONS_ID,
            },
        });

        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValueOnce({
                Success: true,
                Results: [
                    { ID: MP4_16_9 },
                    { ID: POSTER_ID },
                    { ID: CAPTIONS_ID },
                    { ID: REVIEW_ROUND_SHEET_ID },
                    { ID: STEM_ID },
                    { ID: SNAPSHOT_ID },
                    { ID: GEN_ASSET_ID },
                ],
            });

        const prep = await PrepareVideoProductionVersionSaveConfig({
            ArtifactID: ARTIFACT_ID,
            RawConfiguration: null,
            Content: specWithInjectedFile,
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });
        expect(prep.Success).toBe(false);
        expect(prep.RejectedFileIDs).toEqual([VICTIM_SECRET_FILE_ID]);

        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValueOnce({
                Success: true,
                Results: [
                    { ID: MP4_16_9 },
                    { ID: POSTER_ID },
                    { ID: CAPTIONS_ID },
                    { ID: REVIEW_ROUND_SHEET_ID },
                    { ID: STEM_ID },
                    { ID: SNAPSHOT_ID },
                    { ID: GEN_ASSET_ID },
                ],
            });

        const result = await ReconcileVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            CurrentContent: specWithInjectedFile,
            PreviousContent: null,
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });
        expect(result.Success).toBe(false);
        expect(result.RejectedFileIDs).toEqual([VICTIM_SECRET_FILE_ID]);
        expect(createdLinks).toHaveLength(0);
    });

    it('reconciles TransactionGroup updates against effective final state, deduplicates queued inserts, and re-creates links after queued delete-then-re-add (H2 + Round 3 H3)', async () => {
        const fakeTxGroup = new StubTransactionGroup();
        const { provider, createdLinks } = createProviderMock();
        const oldLink = {
            ID: 'link-old-1',
            FileID: OLD_MP4_ID,
            EntityID: ARTIFACTS_ENTITY_ID,
            RecordID: ARTIFACT_ID,
            TransactionGroup: null as TransactionGroupBase | null,
            Delete: vi.fn().mockResolvedValue(true),
            LatestResult: { CompleteMessage: '' },
        };

        const prevSpec = JSON.stringify({ Output: { Videos: { '16:9': { FileID: OLD_MP4_ID } } } });
        const nextSpec = JSON.stringify({ Output: { Videos: { '16:9': { FileID: MP4_16_9 } } } });

        // 1. Update VERSION_1_ID replacing OLD_MP4_ID -> MP4_16_9 inside TransactionGroup.
        // DB still holds stale VERSION_1_ID with OLD_MP4_ID! Overlay MUST see it's updated and remove OLD_MP4_ID!
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [oldLink] }) // existing links
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: MP4_16_9 }] }) // readable
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: VERSION_1_ID, Content: prevSpec, FileID: null }],
            }); // stale DB row before group commit

        const updateRes = await ReconcileVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            CurrentVersionID: VERSION_1_ID,
            CurrentContent: nextSpec,
            PreviousContent: prevSpec,
            PreviousConfiguration: JSON.stringify({ managedVideoFileIds: [OLD_MP4_ID] }),
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: fakeTxGroup,
        });

        expect(updateRes.Success).toBe(true);
        expect(updateRes.LinkedFileIDs).toEqual([MP4_16_9]);
        expect(updateRes.RemovedFileIDs).toEqual([OLD_MP4_ID]);
        expect(oldLink.TransactionGroup).toBe(fakeTxGroup);
        expect(oldLink.Delete).toHaveBeenCalledTimes(1);
        expect(createdLinks).toHaveLength(1);

        // 2. Second queued version in the SAME TransactionGroup references MP4_16_9 -> deduplicated (no duplicate INSERT!)
        mockRunView.mockResolvedValueOnce({ Success: true, Results: [oldLink] });
        const secondQueuedRes = await ReconcileVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            CurrentContent: nextSpec,
            PreviousContent: null,
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: fakeTxGroup,
        });
        expect(secondQueuedRes.Success).toBe(true);
        expect(secondQueuedRes.LinkedFileIDs).toEqual([]);
        expect(createdLinks).toHaveLength(1);

        // 3. Round 3 H3: Another version in the SAME TransactionGroup re-references OLD_MP4_ID whose link
        // was just queued for deletion -> MUST queue a replacement link so final effective link count is 1!
        mockRunView.mockResolvedValueOnce({
            Success: true,
            Results: [oldLink],
        });
        const readded = await ReconcileVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            CurrentContent: prevSpec,
            PreviousContent: null,
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: fakeTxGroup,
            PreVerifiedAuthorizedFileIDs: [OLD_MP4_ID],
        });
        expect(readded.Success).toBe(true);
        expect(
            1 - oldLink.Delete.mock.calls.length + createdLinks.filter((link) => link.FileID === OLD_MP4_ID).length,
        ).toBe(1);
    });

    it('returns Success: false, compensates created links, and preserves uncompensated IDs when compensation Delete returns false (H1 + M3)', async () => {
        // Successful compensation clears LinkedFileIDs
        const okComp = createProviderMock({ failSaveForFileId: POSTER_ID });
        const spec = JSON.stringify({
            Output: { Videos: { '16:9': { FileID: MP4_16_9 } }, PosterFileID: POSTER_ID },
        });
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: MP4_16_9 }, { ID: POSTER_ID }] })
            .mockResolvedValueOnce({ Success: true, Results: [] });

        const res = await ReconcileVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            CurrentContent: spec,
            PreviousContent: null,
            Provider: okComp.provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });
        expect(res.Success).toBe(false);
        expect(res.LinkedFileIDs).toEqual([]);
        expect(okComp.createdLinks[0].Deleted).toBe(true);

        // Failed compensation retains surviving ID in LinkedFileIDs rather than hiding it (M3)
        const failComp = createProviderMock({
            failSaveForFileId: POSTER_ID,
            failDeleteForCompensation: true,
        });
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: MP4_16_9 }, { ID: POSTER_ID }] })
            .mockResolvedValueOnce({ Success: true, Results: [] });

        const resFailComp = await ReconcileVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            CurrentContent: spec,
            PreviousContent: null,
            Provider: failComp.provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });
        expect(resFailComp.Success).toBe(false);
        expect(resFailComp.LinkedFileIDs).toEqual([MP4_16_9]);
    });

    it('RepairVideoProductionArtifactFileLinks records managed provenance for created links and fails when latest version Load() returns false (H3 + M6 + L3)', async () => {
        const savedConfigs: string[] = [];
        const { provider, createdLinks } = createProviderMock({ savedVersionConfigSink: savedConfigs });
        const existingSpec = JSON.stringify({
            Output: { Videos: { '16:9': { FileID: MP4_16_9 } }, PosterFileID: POSTER_ID },
        });

        mockRunView
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: VERSION_1_ID, VersionNumber: 1, Content: existingSpec, Configuration: null }],
            })
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: MP4_16_9 }, { ID: POSTER_ID }] })
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: POSTER_ID }] });

        const repair = await RepairVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });

        expect(repair.Success).toBe(true);
        expect(repair.LinkedFileIDs).toEqual([MP4_16_9, POSTER_ID]);
        expect(repair.PosterStamped).toBe(true);
        expect(createdLinks).toHaveLength(2);
        const persistedCfg = JSON.parse(savedConfigs[0]);
        expect(persistedCfg.posterFileId).toBe(POSTER_ID);
        expect(persistedCfg.managedVideoFileIds).toEqual(expect.arrayContaining([MP4_16_9, POSTER_ID]));

        // Failed Load() returns Success: false (L3)
        const failLoadMock = createProviderMock({ failVersionLoad: true });
        mockRunView
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: VERSION_1_ID, VersionNumber: 1, Content: existingSpec, Configuration: null }],
            })
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: MP4_16_9 }, { ID: POSTER_ID }] });

        const failedRepair = await RepairVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            Provider: failLoadMock.provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });
        expect(failedRepair.Success).toBe(false);
        expect(failedRepair.PosterStamped).toBe(false);
        expect(failedRepair.LinkedFileIDs).toEqual([]);
        expect(failedRepair.ErrorMessage).toMatch(/Failed loading artifact version/i);
    });

    it('RepairVideoProductionArtifactFileLinks attaches provenance to referencing historical versions so deleting v1 cleans up the repaired link, and compensates on version save failure (Round 3 H4 + M2)', async () => {
        const VERSION_2_ID = '82828282-8282-4828-8828-828282828282';
        const savedById = new Map<string, string>();
        const { provider, createdLinks } = createProviderMock({ savedVersionConfigsById: savedById });
        const firstVersionSpec = JSON.stringify({ Output: { Videos: { '16:9': { FileID: MP4_16_9 } } } });
        const secondVersionSpec = JSON.stringify({});

        // Repair with version 1 referencing MP4_16_9 and latest version 2 containing '{}'
        mockRunView
            .mockResolvedValueOnce({
                Success: true,
                Results: [
                    { ID: VERSION_2_ID, VersionNumber: 2, Content: secondVersionSpec, Configuration: null },
                    { ID: VERSION_1_ID, VersionNumber: 1, Content: firstVersionSpec, Configuration: null },
                ],
            })
            .mockResolvedValueOnce({ Success: true, Results: [] }) // existing links
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: MP4_16_9 }] }); // readable

        const repair = await RepairVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });
        expect(repair.Success).toBe(true);
        expect(repair.LinkedFileIDs).toEqual([MP4_16_9]);
        expect(createdLinks).toHaveLength(1);

        // Both v1 (referencing version) and v2 (latest) carry managed provenance for MP4_16_9
        const v1Config = savedById.get(VERSION_1_ID);
        expect(v1Config).toBeDefined();
        expect(JSON.parse(v1Config!).managedVideoFileIds).toContain(MP4_16_9);

        // Deleting v1 now removes MP4_16_9's link because provenance is persisted on v1 (and artifact-wide)!
        const repairedLinkEntity = {
            ID: 'repaired-link-1',
            FileID: MP4_16_9,
            EntityID: ARTIFACTS_ENTITY_ID,
            RecordID: ARTIFACT_ID,
            Delete: vi.fn().mockResolvedValue(true),
            LatestResult: { CompleteMessage: '' },
        };
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [repairedLinkEntity] }) // existing links
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: VERSION_2_ID, Content: secondVersionSpec, FileID: null }],
            }); // remaining versions (only version 2 with '{}')

        const deleteCleanup = await ReconcileVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            CurrentContent: null,
            PreviousContent: firstVersionSpec,
            PreviousConfiguration: v1Config ?? null,
            DeletedVersionID: VERSION_1_ID,
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });
        expect(deleteCleanup.Success).toBe(true);
        expect(deleteCleanup.RemovedFileIDs).toEqual([MP4_16_9]);
        expect(repairedLinkEntity.Delete).toHaveBeenCalledTimes(1);

        // Round 3 M2: Failed repair when latest version Save() fails compensates links and keeps PosterStamped = false
        const failSaveMock = createProviderMock({ failVersionSaveForId: VERSION_1_ID });
        const posterSpec = JSON.stringify({
            Output: { Videos: { '16:9': { FileID: MP4_16_9 } }, PosterFileID: POSTER_ID },
        });
        mockRunView
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: VERSION_1_ID, VersionNumber: 1, Content: posterSpec, Configuration: null }],
            })
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: MP4_16_9 }, { ID: POSTER_ID }] })
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: POSTER_ID }] });

        const failedSaveRepair = await RepairVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            Provider: failSaveMock.provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });
        expect(failedSaveRepair.Success).toBe(false);
        expect(failedSaveRepair.PosterStamped).toBe(false);
        expect(failedSaveRepair.LinkedFileIDs).toEqual([]);
        expect(failSaveMock.createdLinks.every((l) => l.Deleted)).toBe(true);
    });

    it('removes the last pending reference when a file is added and then removed within the same TransactionGroup, including unchanged persisted PreviousContent and unsaved Delete() refusal (Round 4 H2 + Round 5 H2)', async () => {
        const txGroup = new StubTransactionGroup();
        const { provider, createdLinks } = createProviderMock();
        const args = {
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            ArtifactID: ARTIFACT_ID,
            CurrentVersionID: VERSION_1_ID,
            TransactionGroup: txGroup,
            PreVerifiedAuthorizedFileIDs: [POSTER_ID],
        };
        mockRunView.mockResolvedValue({ Success: true, Results: [] });
        const spec = JSON.stringify({ Output: { PosterFileID: POSTER_ID } });
        const added = await ReconcileVideoProductionArtifactFileLinks({
            ...args,
            PreviousContent: '{}',
            CurrentContent: spec,
        });
        expect(added.Success).toBe(true);
        const removed = await ReconcileVideoProductionArtifactFileLinks({
            ...args,
            PreviousContent: spec,
            CurrentContent: '{}',
        });
        expect(removed.Success).toBe(true);
        expect(removed.RemovedFileIDs).toEqual([POSTER_ID]);
        expect(createdLinks.filter((link) => !link.Deleted)).toHaveLength(0);

        // Round 5 H2: Real TransactionGroup queuing where unsaved entity.Delete() returns false (like DatabaseProviderBase)
        // AND the second queued update passes unchanged persisted PreviousContent: '{}' (stale BaseEntity.OldValue)!
        const realGroup = new StubTransactionGroup();
        const artifactsEntity = new EntityInfo({ ID: ARTIFACTS_ENTITY_ID, Name: 'MJ: Artifacts' });
        async function queuedGetEntityObject<T extends BaseEntity>(
            entityName: string,
            contextUser?: UserInfo,
        ): Promise<T>;
        async function queuedGetEntityObject<T extends BaseEntity>(
            entityName: string,
            loadKey: CompositeKey,
            contextUser?: UserInfo,
        ): Promise<T>;
        async function queuedGetEntityObject<T extends BaseEntity>(): Promise<T> {
            let groupRef: TransactionGroupBase | null = null;
            let fileId = '';
            const entity = createMockEntity<T>({
                get FileID() {
                    return fileId;
                },
                set FileID(v: string) {
                    fileId = v;
                },
                EntityID: '',
                RecordID: '',
                get TransactionGroup() {
                    return groupRef;
                },
                set TransactionGroup(g: TransactionGroupBase | null) {
                    groupRef = g;
                },
                NewRecord: vi.fn(),
                LatestResult: { CompleteMessage: 'Unsaved entity cannot be deleted' },
                Save: vi.fn(async () => {
                    if (groupRef) {
                        groupRef.AddTransaction(
                            new TransactionItem(entity, 'Create', '', {}, {}, () => undefined),
                        );
                    }
                    return true;
                }),
                // Simulates DatabaseProviderBase.Delete() refusing unsaved entities (IsSaved === false)
                Delete: vi.fn().mockResolvedValue(false),
            });
            return entity;
        }
        const realQueueProvider: Pick<IMetadataProvider, 'EntityByName' | 'GetEntityObject'> = {
            EntityByName: vi.fn((name: string) =>
                name.toLowerCase() === 'mj: artifacts' ? artifactsEntity : undefined,
            ),
            GetEntityObject: queuedGetEntityObject,
        };

        const r1 = await ReconcileVideoProductionArtifactFileLinks({
            Provider: realQueueProvider as IMetadataProvider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            ArtifactID: ARTIFACT_ID,
            CurrentVersionID: VERSION_1_ID,
            TransactionGroup: realGroup,
            PreVerifiedAuthorizedFileIDs: [POSTER_ID],
            PreviousContent: '{}',
            CurrentContent: spec,
        });
        expect(r1.Success).toBe(true);
        expect(realGroup.PendingCount).toBe(1);

        // Second update passes unchanged persisted PreviousContent: '{}' -> MUST still detect removal & cancel queued Create!
        const r2 = await ReconcileVideoProductionArtifactFileLinks({
            Provider: realQueueProvider as IMetadataProvider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            ArtifactID: ARTIFACT_ID,
            CurrentVersionID: VERSION_1_ID,
            TransactionGroup: realGroup,
            PreVerifiedAuthorizedFileIDs: [],
            PreviousContent: '{}',
            CurrentContent: '{}',
        });
        expect(r2.Success).toBe(true);
        expect(r2.RemovedFileIDs).toEqual([POSTER_ID]);
        expect(realGroup.PendingCount).toBe(0);
    });

    it('retains a managed link still referenced by CurrentVersionFileID when Content no longer references it (Round 6 M4)', async () => {
        const { provider } = createProviderMock();
        const existingLink = {
            ID: 'link-col-1',
            FileID: MP4_16_9,
            EntityID: ARTIFACTS_ENTITY_ID,
            RecordID: ARTIFACT_ID,
            Delete: vi.fn().mockResolvedValue(true),
            LatestResult: { CompleteMessage: '' },
        };
        mockRunView.mockResolvedValueOnce({ Success: true, Results: [existingLink] });

        const res = await ReconcileVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            CurrentVersionID: VERSION_1_ID,
            CurrentVersionFileID: MP4_16_9,
            CurrentContent: '{}',
            PreviousContent: JSON.stringify({ Output: { Videos: { '16:9': { FileID: MP4_16_9 } } } }),
            PreviousConfiguration: JSON.stringify({ managedVideoFileIds: [MP4_16_9] }),
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });

        expect(res.Success).toBe(true);
        expect(res.RemovedFileIDs).toEqual([]);
        expect(existingLink.Delete).not.toHaveBeenCalled();
    });

    it('reports failed compensating configuration restoration when repair fails on a second version and restore Save() returns false (Round 4 M1)', async () => {
        const VERSION_2_ID = '82828282-8282-4828-8828-828282828282';
        // Attempt 1 (v2 save) succeeds; attempt 2 (v1 save) fails; attempt 3 (compensating restore of v2) ALSO returns false!
        const { provider } = createProviderMock({ failVersionSaveOnAttempt: 2 });
        const firstVersionSpec = JSON.stringify({ Output: { Videos: { '16:9': { FileID: MP4_16_9 } } } });
        const secondVersionSpec = JSON.stringify({ Output: { PosterFileID: POSTER_ID } });

        mockRunView
            .mockResolvedValueOnce({
                Success: true,
                Results: [
                    { ID: VERSION_2_ID, VersionNumber: 2, Content: secondVersionSpec, Configuration: null },
                    { ID: VERSION_1_ID, VersionNumber: 1, Content: firstVersionSpec, Configuration: null },
                ],
            })
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: POSTER_ID }, { ID: MP4_16_9 }] })
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: POSTER_ID }] });

        const repair = await RepairVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });
        expect(repair.Success).toBe(false);
        expect(repair.ErrorMessage).toMatch(/compensating configuration restoration failed/i);
        expect(repair.ErrorMessage).toContain(VERSION_2_ID);
        expect(repair.PosterStamped).toBe(true);
        expect(mockLogError).toHaveBeenCalledWith(expect.stringMatching(/repair compensation failed restoring configuration/i));
    });

    it('stamps verified posterFileId into Configuration JSON and refuses unreadable posterFileId', async () => {
        const { provider } = createProviderMock();
        const spec = JSON.stringify({ Output: { PosterFileID: POSTER_ID } });

        mockRunView.mockResolvedValueOnce({ Success: true, Results: [{ ID: POSTER_ID }] });
        const stamped = await StampVerifiedVideoProductionPosterConfig(
            JSON.stringify({ existingFlag: true }),
            spec,
            provider,
            UI_AUTHOR,
            false,
        );
        expect(JSON.parse(stamped!)).toEqual({ existingFlag: true, posterFileId: POSTER_ID });

        mockRunView.mockResolvedValueOnce({ Success: true, Results: [] });
        const refused = await StampVerifiedVideoProductionPosterConfig(
            JSON.stringify({ existingFlag: true, posterFileId: POSTER_ID }),
            JSON.stringify({ Output: { PosterFileID: VICTIM_SECRET_FILE_ID } }),
            provider,
            UI_AUTHOR,
            false,
        );
        expect(JSON.parse(refused!)).toEqual({ existingFlag: true });
    });

    it('retains a link reused by a competing writer before grouped deletion submits (Round 8 H2)', async () => {
        const { provider } = createProviderMock();
        const group = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                return this.PendingTransactions.map((t) => new TransactionResult(t, {}, true));
            }
        })();

        const spec = JSON.stringify({ Output: { PosterFileID: POSTER_ID } });
        let linked = true;
        const link = createMockEntity<BaseEntity>({
            ProviderToUse: null,
            FileID: POSTER_ID,
            TransactionGroup: null,
            Delete: async () => {
                group.AddTransaction(
                    new TransactionItem(link, 'Delete', '', {}, {}, () => {
                        linked = false;
                    }),
                );
                return true;
            },
        });

        const args = {
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        };

        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [link] })
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValue({ Success: true, Results: [link] });

        const a = await ReconcileVideoProductionArtifactFileLinks({
            ...args,
            TransactionGroup: group,
            DeletedVersionID: VERSION_1_ID,
            PreviousConfiguration: JSON.stringify({ managedVideoFileIds: [POSTER_ID] }),
            PreviousContent: spec,
            CurrentContent: null,
        });

        const b = await ReconcileVideoProductionArtifactFileLinks({
            ...args,
            PreviousContent: null,
            CurrentContent: spec,
        });

        expect(a.Success && b.Success).toBe(true);
        expect(await group.Submit()).toBe(true);
        expect(linked || b.LinkedFileIDs.includes(POSTER_ID)).toBe(true);

        // Cross-process / out-of-band DB revalidation at Submit() time: if another process saved a
        // version referencing POSTER_ID before group.Submit(), ShouldExecuteBeforeSubmit prunes the delete!
        const group2 = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                return this.PendingTransactions.map((t) => new TransactionResult(t, {}, true));
            }
        })();
        let linked2 = true;
        const link2 = createMockEntity<BaseEntity>({
            ProviderToUse: null,
            FileID: POSTER_ID,
            TransactionGroup: null,
            Delete: async () => {
                group2.AddTransaction(
                    new TransactionItem(link2, 'Delete', '', {}, {}, () => {
                        linked2 = false;
                    }),
                );
                return true;
            },
        });
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [link2] }) // Writer A existing links
            .mockResolvedValueOnce({ Success: true, Results: [] }) // Writer A remaining versions at queue time
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: '92929292-9292-4929-8929-929292929292', Content: spec, FileID: null }],
            }); // Live DB at Submit() time shows another process saved a referencing version!

        const a2 = await ReconcileVideoProductionArtifactFileLinks({
            ...args,
            TransactionGroup: group2,
            DeletedVersionID: VERSION_1_ID,
            PreviousConfiguration: JSON.stringify({ managedVideoFileIds: [POSTER_ID] }),
            PreviousContent: spec,
            CurrentContent: null,
        });
        expect(a2.Success).toBe(true);
        expect(await group2.Submit()).toBe(true);
        expect(linked2).toBe(true);
    });

    it('RepairVideoProductionArtifactFileLinks merges onto freshly loaded Configuration so concurrent thumbnailDataUrl edits survive (Round 8 M2)', async () => {
        const artifactsEntity = new EntityInfo({ ID: ARTIFACTS_ENTITY_ID, Name: 'MJ: Artifacts' });
        const spec = JSON.stringify({ Output: { Videos: { '16:9': { FileID: MP4_16_9 } }, PosterFileID: POSTER_ID } });
        let persistedConfig: string | null = null;

        async function mergeGetEntityObject<T extends BaseEntity>(
            entityName: string,
            contextUser?: UserInfo,
        ): Promise<T>;
        async function mergeGetEntityObject<T extends BaseEntity>(
            entityName: string,
            loadKey: CompositeKey,
            contextUser?: UserInfo,
        ): Promise<T>;
        async function mergeGetEntityObject<T extends BaseEntity>(entityName: string): Promise<T> {
            if (entityName === 'MJ: Artifact Versions') {
                let config: string | null = null;
                let content: string | null = null;
                return createMockEntity<T>({
                    Load: async () => {
                        // Simulate a concurrent edit that added thumbnailDataUrl AFTER the initial scan!
                        config = JSON.stringify({ thumbnailDataUrl: 'data:image/png;base64,CONCURRENT' });
                        content = spec;
                        return true;
                    },
                    get Configuration() {
                        return config;
                    },
                    set Configuration(v: string | null) {
                        config = v;
                    },
                    get Content() {
                        return content;
                    },
                    Save: async () => {
                        persistedConfig = config;
                        return true;
                    },
                    LatestResult: { CompleteMessage: '' },
                });
            }
            return createMockEntity<T>({
                FileID: '',
                EntityID: '',
                RecordID: '',
                NewRecord: () => undefined,
                Save: async () => true,
                Delete: async () => true,
                LatestResult: { CompleteMessage: '' },
            });
        }

        const provider: IMetadataProvider = {
            Entities: [artifactsEntity],
            EntityByName: (name: string) => (name === 'MJ: Artifacts' ? artifactsEntity : undefined),
            GetEntityObject: mergeGetEntityObject,
        } as Partial<IMetadataProvider> as IMetadataProvider;

        mockRunView
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: VERSION_1_ID, VersionNumber: 1, Content: spec, Configuration: null }],
            })
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: MP4_16_9 }, { ID: POSTER_ID }] })
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: POSTER_ID }] });

        const repair = await RepairVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });
        expect(repair.Success).toBe(true);
        expect(persistedConfig).not.toBeNull();
        const parsed = JSON.parse(persistedConfig!) as Record<string, unknown>;
        expect(parsed['thumbnailDataUrl']).toBe('data:image/png;base64,CONCURRENT');
        expect(parsed['posterFileId']).toBe(POSTER_ID);
        expect(parsed['managedVideoFileIds']).toEqual(expect.arrayContaining([MP4_16_9, POSTER_ID]));
    });

    it('coordinates cross-group reuse/delete across all queue orders, abandoned groups, and separate providers (Round 9 H2 + M3)', async () => {
        const { provider } = createProviderMock();
        const spec = JSON.stringify({ Output: { PosterFileID: POSTER_ID } });
        const args = {
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        };

        // Sequence 1 (Astra R9-H2 reproducer): B queues reuse in writer, A queues delete in group,
        // A submits FIRST, then B submits -> B's BeforeSubmitHook recreates the deleted link!
        const groupA = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                return this.PendingTransactions.map((t) => new TransactionResult(t, {}, true));
            }
        })();
        const writerB = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                return this.PendingTransactions.map((t) => new TransactionResult(t, {}, true));
            }
        })();
        let linked = true;
        const link = createMockEntity<BaseEntity>({
            ProviderToUse: null,
            FileID: POSTER_ID,
            TransactionGroup: null,
            Delete: async () => {
                groupA.AddTransaction(
                    new TransactionItem(link, 'Delete', '', {}, {}, () => {
                        linked = false;
                    }),
                );
                return true;
            },
        });
        mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => ({
            Success: true,
            Results: linked && EntityName === 'MJ: File Entity Record Links' ? [link] : [],
        }));

        const reuse = await ReconcileVideoProductionArtifactFileLinks({
            ...args,
            TransactionGroup: writerB,
            CurrentVersionID: MP4_16_9,
            PreviousContent: null,
            CurrentContent: spec,
        });
        const removal = await ReconcileVideoProductionArtifactFileLinks({
            ...args,
            TransactionGroup: groupA,
            DeletedVersionID: VERSION_1_ID,
            PreviousConfiguration: JSON.stringify({ managedVideoFileIds: [POSTER_ID] }),
            PreviousContent: spec,
            CurrentContent: null,
        });
        expect(reuse.Success && removal.Success).toBe(true);
        expect(await groupA.Submit()).toBe(true);
        expect(await writerB.Submit()).toBe(true);
        expect(linked || reuse.LinkedFileIDs.includes(POSTER_ID)).toBe(true);

        // Sequence 2: A queues delete, B queues reuse and ABANDONS -> A's Submit() MUST delete link!
        const groupA2 = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                return this.PendingTransactions.map((t) => new TransactionResult(t, {}, true));
            }
        })();
        const abandonedB = new StubTransactionGroup();
        let linked2 = true;
        const link2 = createMockEntity<BaseEntity>({
            ProviderToUse: null,
            FileID: POSTER_ID,
            TransactionGroup: null,
            Delete: async () => {
                groupA2.AddTransaction(
                    new TransactionItem(link2, 'Delete', '', {}, {}, () => {
                        linked2 = false;
                    }),
                );
                return true;
            },
        });
        mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => ({
            Success: true,
            Results: linked2 && EntityName === 'MJ: File Entity Record Links' ? [link2] : [],
        }));

        const rem2 = await ReconcileVideoProductionArtifactFileLinks({
            ...args,
            TransactionGroup: groupA2,
            DeletedVersionID: VERSION_1_ID,
            PreviousConfiguration: JSON.stringify({ managedVideoFileIds: [POSTER_ID] }),
            PreviousContent: spec,
            CurrentContent: null,
        });
        const reuse2 = await ReconcileVideoProductionArtifactFileLinks({
            ...args,
            TransactionGroup: abandonedB,
            CurrentVersionID: MP4_16_9,
            PreviousContent: null,
            CurrentContent: spec,
        });
        expect(rem2.Success && reuse2.Success).toBe(true);
        abandonedB.Abort();
        expect(await groupA2.Submit()).toBe(true);
        expect(linked2).toBe(false);

        // R9-M3: Separate providers with the same ArtifactID & FileID MUST NOT cancel each other!
        const { provider: otherDbProvider } = createProviderMock();
        const groupDb1 = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                return this.PendingTransactions.map((t) => new TransactionResult(t, {}, true));
            }
        })();
        let db1Linked = true;
        const db1Link = createMockEntity<BaseEntity>({
            ProviderToUse: null,
            FileID: POSTER_ID,
            TransactionGroup: null,
            Delete: async () => {
                groupDb1.AddTransaction(
                    new TransactionItem(db1Link, 'Delete', '', {}, {}, () => {
                        db1Linked = false;
                    }),
                );
                return true;
            },
        });
        mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => ({
            Success: true,
            Results: db1Linked && EntityName === 'MJ: File Entity Record Links' ? [db1Link] : [],
        }));
        await ReconcileVideoProductionArtifactFileLinks({
            ...args,
            Provider: provider,
            TransactionGroup: groupDb1,
            DeletedVersionID: VERSION_1_ID,
            PreviousConfiguration: JSON.stringify({ managedVideoFileIds: [POSTER_ID] }),
            PreviousContent: spec,
            CurrentContent: null,
        });
        // Standalone reuse on OTHER database provider MUST NOT cancel groupDb1's delete!
        await ReconcileVideoProductionArtifactFileLinks({
            ...args,
            Provider: otherDbProvider,
            PreviousContent: null,
            CurrentContent: spec,
        });
        expect(await groupDb1.Submit()).toBe(true);
        expect(db1Linked).toBe(false);
    });

    it('RepairVideoProductionArtifactFileLinks fails closed and compensates created links when Configuration is malformed JSON (Round 9 M5)', async () => {
        const artifactsEntity = new EntityInfo({ ID: ARTIFACTS_ENTITY_ID, Name: 'MJ: Artifacts' });
        const spec = JSON.stringify({ Output: { Videos: { '16:9': { FileID: MP4_16_9 } } } });
        let compensatedDelete = false;

        async function badCfgGetEntityObject<T extends BaseEntity>(
            entityName: string,
            contextUser?: UserInfo,
        ): Promise<T>;
        async function badCfgGetEntityObject<T extends BaseEntity>(
            entityName: string,
            loadKey: CompositeKey,
            contextUser?: UserInfo,
        ): Promise<T>;
        async function badCfgGetEntityObject<T extends BaseEntity>(entityName: string): Promise<T> {
            if (entityName === 'MJ: Artifact Versions') {
                return createMockEntity<T>({
                    Load: async () => true,
                    Configuration: 'not-valid-json{{{',
                    Content: spec,
                    Save: async () => true,
                    LatestResult: { CompleteMessage: '' },
                });
            }
            return createMockEntity<T>({
                FileID: '',
                EntityID: '',
                RecordID: '',
                NewRecord: () => undefined,
                Save: async () => true,
                Delete: async () => {
                    compensatedDelete = true;
                    return true;
                },
                LatestResult: { CompleteMessage: '' },
            });
        }

        const provider: IMetadataProvider = {
            Entities: [artifactsEntity],
            EntityByName: (name: string) => (name === 'MJ: Artifacts' ? artifactsEntity : undefined),
            GetEntityObject: badCfgGetEntityObject,
        } as Partial<IMetadataProvider> as IMetadataProvider;

        mockRunView
            .mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: VERSION_1_ID, VersionNumber: 1, Content: spec, Configuration: null }],
            })
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValueOnce({ Success: true, Results: [{ ID: MP4_16_9 }] });

        const res = await RepairVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toMatch(/not a valid JSON object/i);
        expect(compensatedDelete).toBe(true);
    });

    it.each([true, false])(
        'serializes concurrent artifact groups without deadlock and never lets a failed writer cancel another group deletion (Round 10 H1 + H2, parallel=%s)',
        async (parallel) => {
            const { provider } = createProviderMock();
            const groups = [new StubTransactionGroup(), new StubTransactionGroup()];
            const [a, b] = groups;

            const rows = [POSTER_ID, CAPTIONS_ID, MP4_16_9].map((FileID, i) => {
                const row: BaseEntity = createMockEntity<BaseEntity>({
                    FileID,
                    ProviderToUse: null,
                    TransactionGroup: null,
                    async Delete() {
                        groups[i].AddTransaction(
                            new TransactionItem(row, 'Delete', '', {}, {}, () => {}),
                        );
                        return true;
                    },
                });
                return row;
            });

            mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => ({
                Success: true,
                Results: EntityName === 'MJ: File Entity Record Links' ? rows : [],
            }));

            const spec = (PosterFileID: string) => JSON.stringify({ Output: { PosterFileID } });

            for (const [i, group] of groups.entries()) {
                const id = [POSTER_ID, CAPTIONS_ID][i];
                const result = await ReconcileVideoProductionArtifactFileLinks({
                    Provider: provider,
                    ArtifactID: ARTIFACT_ID,
                    Actor: UI_AUTHOR,
                    IsSystemActor: false,
                    TransactionGroup: group,
                    CurrentVersionID: [VERSION_1_ID, MP4_9_16][i],
                    PreviousConfiguration: JSON.stringify({
                        managedVideoFileIds: [id],
                    }),
                    PreviousContent: spec(id),
                    CurrentContent: spec(i === 0 || parallel ? MP4_16_9 : POSTER_ID),
                });
                expect(result.Success).toBe(true);
            }

            if (parallel) {
                const outcomes = await Promise.all([a.Submit(), b.Submit()]);
                expect(outcomes).toEqual([true, true]);
            } else {
                expect(a.PendingCount).toBe(1);
                const item = new TransactionItem(rows[2], 'Update', '', {}, {}, () => {});
                item.CheckBeforeSubmit = async () => false;
                b.AddTransaction(item);
                expect(await b.Submit()).toBe(false);
                expect(a.PendingCount).toBe(1);
            }
        },
        5000,
    );

    it('reevaluates deferred removal candidates at submit, prunes duplicate concurrent creates, and propagates retained-version lookup errors (Round 10 M1 + M2 + M3)', async () => {
        const { provider } = createProviderMock();
        const spec = JSON.stringify({ Output: { PosterFileID: POSTER_ID } });
        const version2Id = MP4_9_16;

        // R10-M1: Two groups remove the final two references; initially each sees the other persisted version.
        const dbVersions = new Map<string, string>([
            [VERSION_1_ID, spec],
            [version2Id, spec],
        ]);
        let linkExists = true;
        const makeGroup = (removedVersionId: string) =>
            new (class extends TransactionGroupBase {
                protected async HandleSubmit(): Promise<TransactionResult[]> {
                    dbVersions.delete(removedVersionId);
                    return this.PendingTransactions.map((t) => new TransactionResult(t, {}, true));
                }
            })();
        const group1 = makeGroup(VERSION_1_ID);
        const group2 = makeGroup(version2Id);
        // Enqueue each group's version-delete TransactionItem (as MJArtifactVersionEntityServer.Delete does)
        group1.AddTransaction(new TransactionItem(createMockEntity<BaseEntity>({}), 'Delete', '', {}, {}, () => {}));
        group2.AddTransaction(new TransactionItem(createMockEntity<BaseEntity>({}), 'Delete', '', {}, {}, () => {}));

        const makeLinkRow = (targetGroup: TransactionGroupBase): BaseEntity => {
            const row: BaseEntity = createMockEntity<BaseEntity>({
                FileID: POSTER_ID,
                ProviderToUse: null,
                TransactionGroup: null,
                async Delete() {
                    targetGroup.AddTransaction(
                        new TransactionItem(row, 'Delete', '', {}, {}, () => {
                            linkExists = false;
                        }),
                    );
                    return true;
                },
            });
            return row;
        };

        let activeDeleteGroup: TransactionGroupBase = group1;
        mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => {
            if (EntityName === 'MJ: File Entity Record Links') {
                return { Success: true, Results: linkExists ? [makeLinkRow(activeDeleteGroup)] : [] };
            }
            if (EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: Array.from(dbVersions.entries()).map(([ID, Content]) => ({
                        ID,
                        Content,
                        FileID: null,
                    })),
                };
            }
            return { Success: true, Results: [] };
        });

        const r1 = await ReconcileVideoProductionArtifactFileLinks({
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: group1,
            DeletedVersionID: VERSION_1_ID,
            PreviousConfiguration: JSON.stringify({ managedVideoFileIds: [POSTER_ID] }),
            PreviousContent: spec,
            CurrentContent: null,
        });
        const r2 = await ReconcileVideoProductionArtifactFileLinks({
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: group2,
            DeletedVersionID: version2Id,
            PreviousConfiguration: JSON.stringify({ managedVideoFileIds: [POSTER_ID] }),
            PreviousContent: spec,
            CurrentContent: null,
        });
        expect(r1.Success && r2.Success).toBe(true);
        activeDeleteGroup = group1;
        expect(await group1.Submit()).toBe(true);
        expect(linkExists).toBe(true); // version2 still retained it
        activeDeleteGroup = group2;
        expect(await group2.Submit()).toBe(true);
        expect(linkExists).toBe(false); // deferred removal executed when last reference disappeared!

        // R10-M2: Two groups queue creation of the same missing link; the second prunes its duplicate insert at Submit().
        let createdCount = 0;
        let dbHasPosterLink = false;
        const createGroupA = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                for (const item of this.PendingTransactions) {
                    if (item.OperationType === 'Create') {
                        createdCount++;
                        dbHasPosterLink = true;
                    }
                }
                return this.PendingTransactions.map((t) => new TransactionResult(t, {}, true));
            }
        })();
        const createGroupB = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                for (const item of this.PendingTransactions) {
                    if (item.OperationType === 'Create') {
                        createdCount++;
                        dbHasPosterLink = true;
                    }
                }
                return this.PendingTransactions.map((t) => new TransactionResult(t, {}, true));
            }
        })();

        const { provider: createProvider } = createProviderMock();
        const origGetEntity = createProvider.GetEntityObject.bind(createProvider);
        vi.spyOn(createProvider, 'GetEntityObject').mockImplementation((async (entityName: string, ...rest: unknown[]) => {
            const ent = await (origGetEntity as (n: string, ...r: unknown[]) => Promise<BaseEntity>)(entityName, ...rest);
            if (entityName === 'MJ: File Entity Record Links') {
                const origSave = ent.Save.bind(ent);
                ent.Save = async () => {
                    const tg = ent.TransactionGroup;
                    if (tg) {
                        tg.AddTransaction(new TransactionItem(ent, 'Create', '', {}, {}, () => {}));
                        return true;
                    }
                    return origSave();
                };
            }
            return ent;
        }) as typeof createProvider.GetEntityObject);

        mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => {
            if (EntityName === 'MJ: File Entity Record Links') {
                return { Success: true, Results: dbHasPosterLink ? [{ FileID: POSTER_ID }] : [] };
            }
            if (EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: dbHasPosterLink
                        ? [{ ID: VERSION_1_ID, Configuration: JSON.stringify({ managedVideoFileIds: [POSTER_ID] }) }]
                        : [],
                };
            }
            if (EntityName === 'MJ: Files') {
                return { Success: true, Results: [{ ID: POSTER_ID }] };
            }
            return { Success: true, Results: [] };
        });

        await ReconcileVideoProductionArtifactFileLinks({
            Provider: createProvider,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: createGroupA,
            CurrentVersionID: VERSION_1_ID,
            PreviousContent: null,
            CurrentContent: spec,
        });
        await ReconcileVideoProductionArtifactFileLinks({
            Provider: createProvider,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: createGroupB,
            CurrentVersionID: version2Id,
            PreviousContent: null,
            CurrentContent: spec,
        });
        expect(await createGroupA.Submit()).toBe(true);
        expect(await createGroupB.Submit()).toBe(true);
        expect(createdCount).toBe(1);

        // R10-M3: Failed retained-version lookup at Submit() fails the transaction instead of silently pruning.
        const errGroup = new StubTransactionGroup();
        const errRow: BaseEntity = createMockEntity<BaseEntity>({
            FileID: POSTER_ID,
            ProviderToUse: null,
            TransactionGroup: null,
            async Delete() {
                errGroup.AddTransaction(new TransactionItem(errRow, 'Delete', '', {}, {}, () => {}));
                return true;
            },
        });
        let failVersionLookup = false;
        mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => {
            if (EntityName === 'MJ: File Entity Record Links') {
                return { Success: true, Results: [errRow] };
            }
            if (EntityName === 'MJ: Artifact Versions' && failVersionLookup) {
                return { Success: false, Results: [], ErrorMessage: 'Transient DB lookup failure' };
            }
            return { Success: true, Results: [] };
        });
        await ReconcileVideoProductionArtifactFileLinks({
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: errGroup,
            DeletedVersionID: VERSION_1_ID,
            PreviousConfiguration: JSON.stringify({ managedVideoFileIds: [POSTER_ID] }),
            PreviousContent: spec,
            CurrentContent: null,
        });
        failVersionLookup = true;
        expect(await errGroup.Submit()).toBe(false);
    });

    it('supports reentrant in-transaction hooks, cross-provider concurrency, retry after pruned insert, manual-attachment conflict guard, and file-backed delete cleanup (Round 11 H1 + H2 + H3 + H6 + M2 + M3)', async () => {
        const spec = JSON.stringify({ Output: { PosterFileID: POSTER_ID } });
        const version2Id = MP4_9_16;

        // R11-H1: Reentrant standalone Reconcile inside an in-transaction AfterSave hook MUST NOT deadlock!
        const { provider: reentrantProvider } = createProviderMock();
        const origGet = reentrantProvider.GetEntityObject.bind(reentrantProvider);
        vi.spyOn(reentrantProvider, 'GetEntityObject').mockImplementation((async (entityName: string, ...rest: unknown[]) => {
            const ent = await (origGet as (n: string, ...r: unknown[]) => Promise<BaseEntity>)(entityName, ...rest);
            if (entityName === 'MJ: File Entity Record Links') {
                const origSave = ent.Save.bind(ent);
                ent.Save = async () => {
                    if (ent.TransactionGroup) {
                        ent.TransactionGroup.AddTransaction(new TransactionItem(ent, 'Create', '', {}, {}, () => {}));
                        return true;
                    }
                    return origSave();
                };
            }
            return ent;
        }) as typeof reentrantProvider.GetEntityObject);

        let reentrantDbHasPoster = false;
        const reentrantGroup = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                for (const item of this.PendingTransactions) {
                    if (item.OperationType === 'Create') {
                        reentrantDbHasPoster = true;
                    }
                }
                return this.PendingTransactions.map((t) => new TransactionResult(t, {}, true));
            }
        })();
        mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => {
            if (EntityName === 'MJ: File Entity Record Links') {
                return { Success: true, Results: reentrantDbHasPoster ? [{ FileID: POSTER_ID }] : [] };
            }
            if (EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: reentrantDbHasPoster
                        ? [{ ID: VERSION_1_ID, Configuration: JSON.stringify({ managedVideoFileIds: [POSTER_ID] }) }]
                        : [],
                };
            }
            if (EntityName === 'MJ: Files') {
                return { Success: true, Results: [{ ID: POSTER_ID }] };
            }
            return { Success: true, Results: [] };
        });

        await ReconcileVideoProductionArtifactFileLinks({
            Provider: reentrantProvider,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: reentrantGroup,
            CurrentVersionID: VERSION_1_ID,
            PreviousContent: null,
            CurrentContent: spec,
        });
        const pendingLinkItem = reentrantGroup.GetAllPendingItemsSnapshot()[0];
        reentrantGroup.RegisterInTransactionAfterSave(pendingLinkItem.BaseEntity, async () => {
            await ReconcileVideoProductionArtifactFileLinks({
                Provider: reentrantProvider,
                ArtifactID: ARTIFACT_ID,
                Actor: UI_AUTHOR,
                IsSystemActor: false,
                CurrentVersionID: VERSION_1_ID,
                PreviousContent: null,
                CurrentContent: spec,
            });
        });
        expect(
            await Promise.race([
                reentrantGroup.Submit(),
                new Promise((resolve) => setTimeout(() => resolve(reentrantGroup.Status), 300)),
            ]),
        ).toBe(true);

        // R11-H3: A pruned duplicate insert survives a failed sibling CheckBeforeSubmit and inserts on Submit(true)!
        const retryGroup = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                for (const item of this.PendingTransactions) {
                    if (item.OperationType === 'Create') {
                        reentrantDbHasPoster = true;
                    }
                }
                return this.PendingTransactions.map((t) => new TransactionResult(t, {}, true));
            }
        })();
        reentrantDbHasPoster = false;
        await ReconcileVideoProductionArtifactFileLinks({
            Provider: reentrantProvider,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: retryGroup,
            CurrentVersionID: version2Id,
            PreviousContent: null,
            CurrentContent: spec,
        });
        // Another managed Video Production commit inserts POSTER_ID before retryGroup's first attempt:
        reentrantDbHasPoster = true;
        const sibling = new TransactionItem(createMockEntity<BaseEntity>({}), 'Update', '', {}, {}, () => {});
        sibling.CheckBeforeSubmit = async () => false;
        retryGroup.AddTransaction(sibling);
        expect(await retryGroup.Submit()).toBe(false);

        // Competing link disappears before retry -> Submit(true) MUST execute the restored insert!
        reentrantDbHasPoster = false;
        sibling.CheckBeforeSubmit = async () => true;
        expect(await retryGroup.Submit(true)).toBe(true);
        expect(reentrantDbHasPoster).toBe(true);

        // R11-H6: If a MANUAL attachment (NOT owned by any version's managedVideoFileIds) arrives
        // before Submit(), commit MUST fail rather than committing false managed provenance!
        const manualGroup = new StubTransactionGroup();
        let manualLinkPresent = false;
        mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => {
            if (EntityName === 'MJ: File Entity Record Links') {
                return { Success: true, Results: manualLinkPresent ? [{ FileID: POSTER_ID }] : [] };
            }
            if (EntityName === 'MJ: Artifact Versions') {
                return { Success: true, Results: [] }; // NO version owns POSTER_ID -> manual attachment!
            }
            if (EntityName === 'MJ: Files') {
                return { Success: true, Results: [{ ID: POSTER_ID }] };
            }
            return { Success: true, Results: [] };
        });
        await ReconcileVideoProductionArtifactFileLinks({
            Provider: reentrantProvider,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: manualGroup,
            CurrentVersionID: VERSION_1_ID,
            PreviousContent: null,
            CurrentContent: spec,
        });
        manualLinkPresent = true;
        expect(await manualGroup.Submit()).toBe(false);

        // R11-H2: Concurrent final-reference removal across TWO SEPARATE PROVIDERS serializes and removes orphan!
        const { provider: providerA } = createProviderMock();
        const { provider: providerB } = createProviderMock();
        const dbVers = new Map<string, string>([
            [VERSION_1_ID, spec],
            [version2Id, spec],
        ]);
        let sharedLinkExists = true;
        const makeDelGroup = (verId: string) =>
            new (class extends TransactionGroupBase {
                protected async HandleSubmit(): Promise<TransactionResult[]> {
                    dbVers.delete(verId);
                    return this.PendingTransactions.map((t) => new TransactionResult(t, {}, true));
                }
            })();
        const g1 = makeDelGroup(VERSION_1_ID);
        const g2 = makeDelGroup(version2Id);
        g1.AddTransaction(new TransactionItem(createMockEntity<BaseEntity>({}), 'Delete', '', {}, {}, () => {}));
        g2.AddTransaction(new TransactionItem(createMockEntity<BaseEntity>({}), 'Delete', '', {}, {}, () => {}));
        const makeLinkForAnyGroup = (): BaseEntity => {
            const row: BaseEntity = createMockEntity<BaseEntity>({
                FileID: POSTER_ID,
                ProviderToUse: null,
                TransactionGroup: null,
                async Delete() {
                    row.TransactionGroup?.AddTransaction(
                        new TransactionItem(row, 'Delete', '', {}, {}, () => {
                            sharedLinkExists = false;
                        }),
                    );
                    return true;
                },
            });
            return row;
        };
        mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => {
            if (EntityName === 'MJ: File Entity Record Links') {
                return { Success: true, Results: sharedLinkExists ? [makeLinkForAnyGroup()] : [] };
            }
            if (EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: Array.from(dbVers.entries()).map(([ID, Content]) => ({ ID, Content, FileID: null })),
                };
            }
            return { Success: true, Results: [] };
        });
        await ReconcileVideoProductionArtifactFileLinks({
            Provider: providerA,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: g1,
            DeletedVersionID: VERSION_1_ID,
            PreviousConfiguration: JSON.stringify({ managedVideoFileIds: [POSTER_ID] }),
            PreviousContent: spec,
            CurrentContent: null,
        });
        await ReconcileVideoProductionArtifactFileLinks({
            Provider: providerB,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: g2,
            DeletedVersionID: version2Id,
            PreviousConfiguration: JSON.stringify({ managedVideoFileIds: [POSTER_ID] }),
            PreviousContent: spec,
            CurrentContent: null,
        });
        expect(await Promise.all([g1.Submit(), g2.Submit()])).toEqual([true, true]);
        expect(sharedLinkExists).toBe(false);

        // R11-M3: Deleting the final file-backed version (`DeletedVersionFileID`) removes the managed link!
        const fileBackedLink = createMockEntity<BaseEntity>({
            FileID: MP4_16_9,
            Delete: vi.fn().mockResolvedValue(true),
            LatestResult: { CompleteMessage: '' },
        });
        mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => {
            if (EntityName === 'MJ: File Entity Record Links') {
                return { Success: true, Results: [fileBackedLink] };
            }
            return { Success: true, Results: [] };
        });
        const delFileRes = await ReconcileVideoProductionArtifactFileLinks({
            Provider: providerA,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            DeletedVersionID: version2Id,
            DeletedVersionFileID: MP4_16_9,
            PreviousConfiguration: JSON.stringify({ managedVideoFileIds: [MP4_16_9] }),
            PreviousContent: null,
            CurrentContent: null,
        });
        expect(delFileRes.Success).toBe(true);
        expect(delFileRes.RemovedFileIDs).toEqual([MP4_16_9]);
        expect(fileBackedLink.Delete).toHaveBeenCalledTimes(1);
    });

    it('enforces lock-order deadlock prevention, revocable lock leases, strict link matching, retry suppression for late creates, and file-backed repair (Round 12 H1 + M1 + M5 + M6 + M7)', async () => {
        // R12-H1 (Astra reproducer): Concurrent inverse cross-artifact hook acquisitions settle without deadlock!
        const runInverse = (a: string, b: string) => {
            const g = new StubTransactionGroup();
            g.RegisterPreTransactionLock(a, (fn) => WithVideoProductionArtifactLock(a, fn));
            g.RegisterBeforeSubmitHook(() => WithVideoProductionArtifactLock(b, async () => {}));
            return g.Submit();
        };
        const inverseOutcomes = await Promise.allSettled([
            runInverse(ARTIFACT_ID, POSTER_ID),
            runInverse(POSTER_ID, ARTIFACT_ID),
        ]);
        expect(inverseOutcomes).toHaveLength(2);
        // The ascending lock order (ARTIFACT_ID < POSTER_ID) succeeds; the descending acquisition rejects cleanly instead of deadlocking.
        expect(inverseOutcomes.some((o) => o.status === 'fulfilled' && o.value === true)).toBe(true);
        expect(inverseOutcomes.some((o) => o.status === 'fulfilled' && o.value === false)).toBe(true);

        // R12-M1: A detached continuation that outlives its parent lock scope MUST NOT bypass the mutex while another writer holds it!
        let detachedPromise!: Promise<void>;
        let writerTwoActive = false;
        let detachedSawConcurrentWriter = false;
        let releaseWriterTwo!: () => void;
        const writerTwoEntered = new Promise<void>((resolve) => {
            void WithVideoProductionArtifactLock(ARTIFACT_ID, async () => {
                detachedPromise = (async () => {
                    await writerTwoEntered;
                    await WithVideoProductionArtifactLock(ARTIFACT_ID, async () => {
                        if (writerTwoActive) {
                            detachedSawConcurrentWriter = true;
                        }
                    });
                })();
            }).then(() => {
                void WithVideoProductionArtifactLock(ARTIFACT_ID, async () => {
                    writerTwoActive = true;
                    resolve();
                    await new Promise<void>((r) => {
                        releaseWriterTwo = r;
                    });
                    writerTwoActive = false;
                });
            });
        });
        await writerTwoEntered;
        await Promise.resolve();
        await Promise.resolve();
        releaseWriterTwo();
        await detachedPromise;
        expect(detachedSawConcurrentWriter).toBe(false);

        // R12-M5: Pending Create for ANOTHER artifact carrying the same FileID MUST NOT suppress creating this artifact's link!
        const otherArtifactId = '99999999-9999-4999-8999-999999999999';
        const { provider } = createProviderMock();
        let createdForTarget = 0;
        let lastRecreatedLink: BaseEntity | null = null;
        provider.GetEntityObject = vi.fn().mockImplementation(async () => {
            const linkEnt = createMockEntity<BaseEntity>({
                EntityInfo: { Name: 'MJ: File Entity Record Links' },
                NewRecord: vi.fn(),
                Save: vi.fn().mockImplementation(async function (this: BaseEntity & { TransactionGroup?: TransactionGroupBase | null }) {
                    if (this.TransactionGroup) {
                        this.TransactionGroup.AddTransaction(
                            new TransactionItem(this, 'Create', 'INSERT', {}, {}, () => {}),
                        );
                    }
                    return true;
                }),
                LatestResult: { CompleteMessage: '' },
            });
            lastRecreatedLink = linkEnt;
            return linkEnt;
        });
        let failNextSubmit = false;
        let onExecuteItem: ((item: TransactionItem) => void) | null = null;
        const gM5 = new (class extends TransactionGroupBase {
            protected async HandleSubmit(): Promise<TransactionResult[]> {
                const items = this.PendingTransactions;
                if (failNextSubmit) {
                    return items.map((t) => new TransactionResult(t, new Error('simulated failure'), false));
                }
                for (const item of items) {
                    onExecuteItem?.(item);
                }
                return items.map((t) => new TransactionResult(t, {}, true));
            }
        })();
        const otherArtLink = createMockEntity<BaseEntity>({
            EntityInfo: { Name: 'MJ: File Entity Record Links' },
            EntityID: ARTIFACTS_ENTITY_ID,
            RecordID: otherArtifactId,
            FileID: MP4_16_9,
        });
        gM5.AddTransaction(new TransactionItem(otherArtLink, 'Create', 'OTHER_LINK', {}, {}, () => {}));

        // First call sees existing link (reuse), then link disappears before Submit() so BeforeSubmitHook must recreate it!
        const liveLinkInitially = createMockEntity<BaseEntity>({ FileID: MP4_16_9 });
        let liveLinkPresent = true;
        mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => {
            if (EntityName === 'MJ: File Entity Record Links') {
                return { Success: true, Results: liveLinkPresent ? [liveLinkInitially] : [] };
            }
            if (EntityName === 'MJ: Files') {
                return { Success: true, Results: [{ ID: MP4_16_9 }] };
            }
            return { Success: true, Results: [] };
        });

        await ReconcileVideoProductionArtifactFileLinks({
            Provider: provider,
            ArtifactID: ARTIFACT_ID,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            TransactionGroup: gM5,
            CurrentVersionID: VERSION_1_ID,
            CurrentContent: JSON.stringify({ Output: { Videos: { '16:9': { FileID: MP4_16_9 } } } }),
            PreviousContent: null,
        });
        liveLinkPresent = false;
        failNextSubmit = true;
        // Attempt 1 recreates the missing link for ARTIFACT_ID (not suppressed by otherArtifactId's link!), then fails HandleSubmit.
        expect(await gM5.Submit()).toBe(false);
        expect(lastRecreatedLink).not.toBeNull();
        expect(gM5.GetPendingItemsForEntity(lastRecreatedLink!)).toHaveLength(1);

        // R12-M6: Concurrent Video Production writer restores the link before Submit(true) retry ->
        // late-created link's ShouldExecuteBeforeSubmit skips the duplicate insert cleanly!
        liveLinkPresent = true;
        mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => {
            if (EntityName === 'MJ: File Entity Record Links') {
                return { Success: true, Results: [liveLinkInitially] };
            }
            if (EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [{ ID: VERSION_1_ID, Configuration: JSON.stringify({ managedVideoFileIds: [MP4_16_9] }) }],
                };
            }
            return { Success: true, Results: [] };
        });
        failNextSubmit = false;
        onExecuteItem = (item) => {
            if (item.BaseEntity === lastRecreatedLink) {
                createdForTarget++;
            }
        };
        expect(await gM5.Submit(true)).toBe(true);
        expect(createdForTarget).toBe(0);

        // R12-M7: RepairVideoProductionArtifactFileLinks restores missing link for file-backed version (Content=null, FileID set)!
        const { provider: repairProvider } = createProviderMock();
        const savedRepairLinks: string[] = [];
        const loadedVersionEntity = createMockEntity<BaseEntity>({
            ID: VERSION_1_ID,
            Content: null,
            FileID: MP4_16_9,
            Configuration: null,
            Load: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
            LatestResult: { CompleteMessage: '' },
        });
        repairProvider.GetEntityObject = vi.fn().mockImplementation(async (name: string) => {
            if (name === 'MJ: Artifact Versions') {
                return loadedVersionEntity;
            }
            const linkObj = createMockEntity<BaseEntity>({
                NewRecord: vi.fn(),
                Save: vi.fn().mockImplementation(async function (this: { FileID?: string }) {
                    if (this.FileID) savedRepairLinks.push(this.FileID);
                    return true;
                }),
                LatestResult: { CompleteMessage: '' },
            });
            return linkObj;
        });
        mockRunView.mockImplementation(async ({ EntityName }: { EntityName: string }) => {
            if (EntityName === 'MJ: Artifact Versions') {
                return {
                    Success: true,
                    Results: [{ ID: VERSION_1_ID, VersionNumber: 1, Content: null, FileID: MP4_16_9, Configuration: null }],
                };
            }
            if (EntityName === 'MJ: File Entity Record Links') {
                return { Success: true, Results: [] };
            }
            if (EntityName === 'MJ: Files') {
                return { Success: true, Results: [{ ID: MP4_16_9 }] };
            }
            return { Success: true, Results: [] };
        });
        const repairRes = await RepairVideoProductionArtifactFileLinks({
            Provider: repairProvider,
            ArtifactID: ARTIFACT_ID,
            Actor: SYSTEM_USER,
            IsSystemActor: true,
        });
        expect(repairRes.Success).toBe(true);
        expect(repairRes.LinkedFileIDs).toEqual([MP4_16_9]);
        expect(savedRepairLinks).toEqual([MP4_16_9]);
    });

    it('extracts MediaProjectSpec Video Production FileIDs and PosterFileID, keeps BrandKit and tombstone exclusions, and rejects unreadable files (F-2)', async () => {
        const TRACK_FILE_ID = '10101010-1010-4010-8010-101010101010';
        const RENDITION_FILE_ID = '20202020-2020-4020-8020-202020202020';
        const BINDING_SNAPSHOT_ID = '30303030-3030-4030-8030-303030303030';
        const TOMBSTONED_SOURCE_ID = '40404040-4040-4040-8040-404040404040';
        const TOMBSTONED_TRACK_ID = '50505050-5050-4050-8050-505050505050';

        const makeMediaSpecJson = (extraTrackFileId?: string): string =>
            JSON.stringify({
                SpecVersion: '1.0',
                ProjectID: 'icf-q3-video-media',
                Title: 'ICF Q3 Civic Transit Film',
                MediaKind: 'video',
                TimebaseTicksPerSecond: 1000,
                SourcesById: {
                    'gen-bg': {
                        SourceID: 'gen-bg',
                        Kind: 'file',
                        Label: 'Generated plaza backdrop',
                        FileID: GEN_ASSET_ID,
                        Provenance: 'Generated',
                    },
                    'brand-logo': {
                        SourceID: 'brand-logo',
                        Kind: 'brand-asset',
                        Label: 'ICF Logo',
                        FileID: BRAND_ASSET_ID,
                        Provenance: 'BrandKit',
                    },
                    'deleted-src': {
                        SourceID: 'deleted-src',
                        Kind: 'file',
                        Label: 'Removed backdrop',
                        FileID: TOMBSTONED_SOURCE_ID,
                        Provenance: 'Supplied',
                        DeletedAt: '2026-10-01T12:00:00.000Z',
                    },
                },
                DataBindingsById: {
                    'bind-kpi': {
                        BindingID: 'bind-kpi',
                        Key: 'kpi.ridership',
                        SourceKind: 'Query',
                        SnapshotFileID: BINDING_SNAPSHOT_ID,
                    },
                },
                RenditionsById: {
                    'ren-16x9': {
                        RenditionID: 'ren-16x9',
                        FileID: RENDITION_FILE_ID,
                        Format: 'mp4',
                    },
                },
                Video: {
                    Status: 'Delivered',
                    Brief: {
                        OneSentence: 'ICF Q3 corridor briefing',
                        Audience: 'ICF Directors',
                        Purpose: 'Funding approval',
                        TargetDurationTicks: 20_000,
                        Formats: ['16:9', '9:16'],
                    },
                    SpeakersById: {},
                    BeatsById: {},
                    NarrationLinesById: { 'line-1': 'Hello from Claire Dubois.' },
                    LineMetaById: {
                        'line-1': {
                            LineID: 'line-1',
                            BeatID: 'beat-1',
                            OrderKey: 'V',
                            AudioFileID: STEM_ID,
                        },
                        'line-inline': {
                            LineID: 'line-inline',
                            BeatID: 'beat-1',
                            OrderKey: 'W',
                            AudioFileID: 'inline:11111111-1111-4111-8111-111111111111',
                        },
                    },
                    AudioTracksById: {
                        'track-sfx': {
                            TrackID: 'track-sfx',
                            OrderKey: 'V',
                            Kind: 'sfx',
                            StartTicks: 1000,
                            FileID: extraTrackFileId ?? TRACK_FILE_ID,
                        },
                        'track-deleted': {
                            TrackID: 'track-deleted',
                            OrderKey: 'W',
                            Kind: 'music',
                            StartTicks: 0,
                            FileID: TOMBSTONED_TRACK_ID,
                            DeletedAt: '2026-10-01T12:00:00.000Z',
                        },
                    },
                    CaptionsMode: 'Sidecar',
                    DataSnapshot: {
                        FileID: SNAPSHOT_ID,
                        AsOf: '2026-10-01T00:00:00.000Z',
                        Sources: ['ICF Audit'],
                    },
                    Review: {
                        Gates: [],
                        Rounds: [
                            {
                                RoundNumber: 1,
                                ContactSheetFileIDs: { '16:9': [REVIEW_ROUND_SHEET_ID] },
                            },
                        ],
                    },
                    OutputManifest: {
                        Videos: {
                            '16:9': { Format: '16:9', FileID: MP4_16_9 },
                            '9:16': { Format: '9:16', FileID: MP4_9_16 },
                        },
                        PosterFileID: POSTER_ID,
                        CaptionsFileID: CAPTIONS_ID,
                        ContactSheetFileIDs: {
                            '16:9': [SHEET_ID, 'inline:22222222-2222-4222-8222-222222222222'],
                        },
                    },
                },
            });

        const mediaJson = makeMediaSpecJson();
        const extractedIds = ExtractVideoProductionFileIDsFromJson(mediaJson);
        const expectedIds = [
            GEN_ASSET_ID,
            RENDITION_FILE_ID,
            BINDING_SNAPSHOT_ID,
            MP4_16_9,
            MP4_9_16,
            POSTER_ID,
            CAPTIONS_ID,
            SHEET_ID,
            REVIEW_ROUND_SHEET_ID,
            SNAPSHOT_ID,
            STEM_ID,
            TRACK_FILE_ID,
        ];
        expect(extractedIds).toEqual(expect.arrayContaining(expectedIds));
        expect(extractedIds).toHaveLength(expectedIds.length);
        expect(extractedIds).not.toContain(BRAND_ASSET_ID);
        expect(extractedIds).not.toContain(TOMBSTONED_SOURCE_ID);
        expect(extractedIds).not.toContain(TOMBSTONED_TRACK_ID);
        expect(ExtractVideoProductionPosterFileIDFromJson(mediaJson)).toBe(POSTER_ID);

        // PrepareVideoProductionVersionSaveConfig stamps posterFileId + managedVideoFileIds and Reconcile creates links
        const { provider, createdLinks } = createProviderMock();
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [] }) // existing links
            .mockResolvedValueOnce({ Success: true, Results: expectedIds.map((ID) => ({ ID })) }); // caller readable
        const prep = await PrepareVideoProductionVersionSaveConfig({
            ArtifactID: ARTIFACT_ID,
            RawConfiguration: null,
            Content: mediaJson,
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });
        expect(prep.Success).toBe(true);
        expect(prep.DesiredFileIDs).toEqual(expect.arrayContaining(expectedIds));
        const parsedCfg = JSON.parse(prep.Configuration ?? '{}') as {
            posterFileId?: string;
            managedVideoFileIds?: string[];
        };
        expect(parsedCfg.posterFileId).toBe(POSTER_ID);
        expect(parsedCfg.managedVideoFileIds).toEqual(expect.arrayContaining(expectedIds));

        mockRunView.mockResolvedValueOnce({ Success: true, Results: [] }); // existing links
        const rec = await ReconcileVideoProductionArtifactFileLinks({
            ArtifactID: ARTIFACT_ID,
            CurrentContent: mediaJson,
            PreviousContent: null,
            CurrentConfiguration: prep.Configuration,
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
            PreVerifiedAuthorizedFileIDs: prep.DesiredFileIDs,
        });
        expect(rec.Success).toBe(true);
        expect(createdLinks.map((l) => l.FileID)).toEqual(expect.arrayContaining(expectedIds));

        // Unreadable FileID inside MediaProjectSpec AudioTracksById fails closed before save
        const badMediaJson = makeMediaSpecJson(VICTIM_SECRET_FILE_ID);
        mockRunView
            .mockResolvedValueOnce({ Success: true, Results: [] })
            .mockResolvedValueOnce({
                Success: true,
                Results: expectedIds.filter((id) => id !== TRACK_FILE_ID).map((ID) => ({ ID })),
            });
        const badPrep = await PrepareVideoProductionVersionSaveConfig({
            ArtifactID: ARTIFACT_ID,
            RawConfiguration: null,
            Content: badMediaJson,
            Provider: provider,
            Actor: UI_AUTHOR,
            IsSystemActor: false,
        });
        expect(badPrep.Success).toBe(false);
        expect(badPrep.RejectedFileIDs).toEqual([VICTIM_SECRET_FILE_ID]);
    });
});
