import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';
import { BrandKitEngine, type CapturePageArtifactSnapshotsInput, MJPageEntity, MJPageVersionEntity } from '@memberjunction/core-entities';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { NormalizeUUID } from '@memberjunction/global';
import { ParseAndSanitizePageSpec } from '@memberjunction/public-pages-core';
import {
    BRANDKIT_PIN_FAILED_CODE,
    PARTIAL_ROLLBACK_PREVENTED_PREFIX,
    PUBLISH_RECONCILIATION_REQUIRED_CODE,
    PUBLISH_STALE_CODE,
    BrandKitPinResult,
    ConfigurationWithoutPendingSplitTest,
    ExtractPromotedSplitTestID,
    ExtractPublishWarnings,
    PENDING_SPLIT_TEST_CONFIG_KEY,
    PublishPageVersionDirect,
    ReadPendingSplitTestID,
    ResolveBrandKitPinForPage,
    WithPagePublishLock,
} from '../lib/page-publishing';

const PAGE_ID = 'P0000000-0000-4000-8000-000000000001';
const OTHER_PAGE_ID = 'P0000000-0000-4000-8000-000000000002';
const LIVE_ID = 'V0000000-0000-4000-8000-000000000001';
const DRAFT_ID = 'V0000000-0000-4000-8000-000000000002';
const SECOND_DRAFT_ID = 'V0000000-0000-4000-8000-000000000003';
const LEGACY_ID = 'V0000000-0000-4000-8000-000000000004';
const SPLIT_TEST_ID = 'S0000000-0000-4000-8000-000000000001';
const KIT_VERSION_ID = 'K0000000-0000-4000-8000-000000000001';
const VALID_SPEC = JSON.stringify({ SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Hello' } }] });
const USER = { ID: 'U0000000-0000-4000-8000-000000000001' } as Partial<UserInfo> as UserInfo;

/** Records every persisted state so tests can assert what reached the "database". */
class SaveJournal {
    public readonly Entries: string[] = [];
}

class FakeVersion {
    public ID = '';
    public PageID = PAGE_ID;
    public VersionNumber = 1;
    public Status: MJPageVersionEntity['Status'] = 'Draft';
    public SpecJSON = VALID_SPEC;
    public PublishedAt: Date | null = null;
    public PublishedByUserID: string | null = null;
    public PinnedBrandKitVersionID: string | null = null;
    public ConfigurationObject: MJPageVersionEntity['ConfigurationObject'] = null;
    public Configuration: MJPageVersionEntity['Configuration'] = null;
    public LatestResult: { CompleteMessage: string } | null = null;
    public FailSave = false;
    /** When set, only that (1-based) Save() call fails — e.g. 2 fails the compensating save. */
    public FailOnSaveCall: number | null = null;
    public SaveCalls = 0;
    /** The last successfully persisted Status (what a reader of the database would see). */
    public PersistedStatus: MJPageVersionEntity['Status'];
    /** The last successfully persisted SpecJSON text. */
    public PersistedSpecJSON: string;

    constructor(private readonly journal: SaveJournal, init: Partial<FakeVersion>) {
        Object.assign(this, init);
        this.PersistedStatus = this.Status;
        this.PersistedSpecJSON = this.SpecJSON;
    }

    public async Save(): Promise<boolean> {
        this.SaveCalls++;
        if (this.FailSave || this.FailOnSaveCall === this.SaveCalls) {
            this.LatestResult = { CompleteMessage: 'version save refused' };
            return false;
        }
        this.PersistedStatus = this.Status;
        this.PersistedSpecJSON = this.SpecJSON;
        this.journal.Entries.push(`version ${this.VersionNumber} -> ${this.Status}`);
        return true;
    }
}

class FakePage {
    public ID = PAGE_ID;
    public Name = 'Spring Gala';
    public Status: MJPageEntity['Status'] = 'Published';
    public CurrentPublishedVersionID: string | null = LIVE_ID;
    public SplitTestID: string | null = null;
    public BrandID: string | null = null;
    public BrandKitID: string | null = null;
    public LatestResult: { CompleteMessage: string } | null = null;
    public FailSave = false;
    /** When set, only that (1-based) Save() call fails — e.g. 2 fails the pointer-restoring save. */
    public FailOnSaveCall: number | null = null;
    public SaveCalls = 0;
    public PersistedCurrentPublishedVersionID: string | null = LIVE_ID;

    constructor(private readonly journal: SaveJournal, init: Partial<FakePage> = {}) {
        Object.assign(this, init);
        this.PersistedCurrentPublishedVersionID = this.CurrentPublishedVersionID;
    }

    public async Save(): Promise<boolean> {
        this.SaveCalls++;
        if (this.FailSave || this.FailOnSaveCall === this.SaveCalls) {
            this.LatestResult = { CompleteMessage: 'MJ: Pages save refused' };
            return false;
        }
        this.PersistedCurrentPublishedVersionID = this.CurrentPublishedVersionID;
        this.journal.Entries.push(`page -> ${this.Status} @ ${this.CurrentPublishedVersionID}`);
        return true;
    }
}

interface Scenario {
    Journal: SaveJournal;
    Page: FakePage;
    Live: FakeVersion;
    Draft: FakeVersion;
    /** Extra versions requested by the scenario (second draft, legacy double-published version). */
    Extra: FakeVersion[];
    Provider: IMetadataProvider;
}

/** The persisted `MJ: Pages` pointer row a `simple` re-read returns (what the database holds). */
interface PersistedPointerRow {
    ID: string;
    CurrentPublishedVersionID: string | null;
}

/** The persisted `MJ: Page Versions` status row a `simple` re-read returns. */
interface PersistedStatusRow {
    ID: string;
    Status: MJPageVersionEntity['Status'];
}

interface ScenarioOptions {
    Transactional?: boolean;
    Page?: Partial<FakePage>;
    Draft?: Partial<FakeVersion>;
    Extra?: Array<Partial<FakeVersion>>;
}

function scenario(options: ScenarioOptions = {}): Scenario {
    const journal = new SaveJournal();
    const page = new FakePage(journal, options.Page);
    const live = new FakeVersion(journal, { ID: LIVE_ID, VersionNumber: 1, Status: 'Published' });
    const draft = new FakeVersion(journal, { ID: DRAFT_ID, VersionNumber: 2, Status: 'Draft', ...options.Draft });
    const extra = (options.Extra ?? []).map((init) => new FakeVersion(journal, init));
    const pagesRows = (params: RunViewParams): Array<FakePage | PersistedPointerRow> =>
        params.ResultType === 'simple' ? [{ ID: page.ID, CurrentPublishedVersionID: page.PersistedCurrentPublishedVersionID }] : [page];
    // A `simple` read returns what the database holds (the persisted status), never in-memory edits.
    const versionRows = (params: RunViewParams): Array<FakeVersion | PersistedStatusRow> =>
        params.ResultType === 'simple' ? [draft, live, ...extra].map((v) => ({ ID: v.ID, Status: v.PersistedStatus })) : [draft, live, ...extra];
    const provider = CreateFakeProvider<FakePage | FakeVersion | PersistedPointerRow | PersistedStatusRow>({
        runViewResults: (params: RunViewParams) => (params.EntityName === 'MJ: Pages' ? pagesRows(params) : params.EntityName === 'MJ: Page Versions' ? versionRows(params) : []),
    });
    if (options.Transactional) {
        Object.assign(provider, {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: async () => ({ IsNested: false, Commit: vi.fn(async () => undefined), Rollback: vi.fn(async () => undefined) }),
        });
    }
    return { Journal: journal, Page: page, Live: live, Draft: draft, Extra: extra, Provider: provider };
}

/** A pin resolver that yields to the event loop first, so unserialized publishes would interleave. */
const YIELDING_NO_BRAND = async (): Promise<BrandKitPinResult> => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    return { Success: true, BrandKitVersionID: null, Warnings: [] };
};

const NO_BRAND = async (): Promise<BrandKitPinResult> => ({ Success: true, BrandKitVersionID: null, Warnings: [] });

describe('PublishPageVersionDirect (H3 fallback publish)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    const artifactSpec = JSON.stringify({
        SchemaVersion: 1, Blocks: [], VariantOverrides: { B: { ReplaceBlocks: [{
            ID: 'report', Type: 'ArtifactEmbed', Props: { ArtifactID: '76120bbc-33a2-4e46-b472-8dc35cf2ee06',
                VersionID: '525a31f7-4577-4c41-be3a-b5ce29568bff', Audience: 'Public' },
        }] } },
    });

    it('captures replacement artifacts before any write and releases the shared lock during capture', async () => {
        const s = scenario({ Draft: { SpecJSON: artifactSpec } });
        const route = vi.fn(async (_key: string, input: CapturePageArtifactSnapshotsInput) =>
            WithPagePublishLock(input.PageID, async () => {
                expect(s.Journal.Entries).toEqual([]);
                return { Success: true, Output: { Success: true, ...input, SpecDigest: input.ExpectedSpecDigest, CapturedBlockIDs: ['report'] } };
            }));
        Object.assign(s.Provider, { RouteOperation: route });
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result).toMatchObject({ Success: true, PublishedVersionID: DRAFT_ID });
        expect(route).toHaveBeenCalledTimes(1);
        expect(s.Journal.Entries[0]).toBe('version 2 -> Published');
    });

    it.each(['denied', 'changed', 'repointed'])('keeps the draft and the previous live pointer on %s capture', async issue => {
        const s = scenario({ Draft: { SpecJSON: artifactSpec } });
        const route = vi.fn(async (_key: string, input: CapturePageArtifactSnapshotsInput) => {
            if (issue === 'repointed') s.Page.CurrentPublishedVersionID = LEGACY_ID;
            if (issue === 'changed') s.Draft.SpecJSON = VALID_SPEC;
            return { Success: issue !== 'denied', Output: { Success: true, ...input, SpecDigest: input.ExpectedSpecDigest, CapturedBlockIDs: ['report'] } };
        });
        Object.assign(s.Provider, { RouteOperation: route });
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.Success).toBe(false);
        expect(route).toHaveBeenCalledTimes(1);
        if (issue !== 'denied') expect(result.ResultCode).toBe(PUBLISH_STALE_CODE);
        expect(s.Draft.PersistedStatus).toBe('Draft');
        expect(s.Page.PersistedCurrentPublishedVersionID).toBe(LIVE_ID);
        expect(s.Journal.Entries).toEqual([]);
    });

    it('publishes the draft, points the page at it, THEN supersedes the prior version', async () => {
        const s = scenario();
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result).toMatchObject({ Success: true, PublishedVersionID: DRAFT_ID, Path: 'direct', Warnings: [] });
        expect(s.Journal.Entries).toEqual([`version 2 -> Published`, `page -> Published @ ${DRAFT_ID}`, `version 1 -> Superseded`]);
        expect(s.Draft.PublishedByUserID).toBe(USER.ID);
        expect(s.Draft.PublishedAt).toBeInstanceOf(Date);
    });

    it('non-transactional provider: when the MJ: Pages save fails, the version is rolled back to Draft and the live version stays Published', async () => {
        const s = scenario({ Page: { FailSave: true } });
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.Success).toBe(false);
        expect(result.Message).toContain('MJ: Pages save refused');
        expect(result.Message).toContain('rolled back');
        expect(s.Draft.Status).toBe('Draft');
        expect(s.Draft.PersistedStatus).toBe('Draft');
        expect(s.Draft.PublishedAt).toBeNull();
        expect(s.Live.PersistedStatus).toBe('Published');
        expect(s.Page.PersistedCurrentPublishedVersionID).toBe(LIVE_ID);
        expect(s.Page.CurrentPublishedVersionID).toBe(LIVE_ID);
        expect(s.Page.Status).toBe('Published');
    });

    it('non-transactional provider: a failed supersede undoes every earlier write', async () => {
        const s = scenario();
        s.Live.FailSave = true;
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.Success).toBe(false);
        expect(s.Draft.PersistedStatus).toBe('Draft');
        expect(s.Page.PersistedCurrentPublishedVersionID).toBe(LIVE_ID);
        expect(s.Live.Status).toBe('Published');
    });

    it('transactional provider: restores in-memory values without compensating saves (the database rolls back)', async () => {
        const s = scenario({ Transactional: true, Page: { FailSave: true } });
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.Success).toBe(false);
        expect(s.Draft.Status).toBe('Draft');
        expect(s.Journal.Entries).toEqual(['version 2 -> Published']); // no compensating save issued
    });

    it('promotes a staged PendingSplitTestID to Page.SplitTestID and strips it from the published version', async () => {
        const config = { CacheTTLSeconds: 30, Custom: { [PENDING_SPLIT_TEST_CONFIG_KEY]: SPLIT_TEST_ID, Theme: 'spring' } };
        const s = scenario({ Draft: { ConfigurationObject: config, Configuration: JSON.stringify(config) } });
        expect(ReadPendingSplitTestID(s.Draft)).toBe(SPLIT_TEST_ID);
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result).toMatchObject({ Success: true, PromotedSplitTestID: SPLIT_TEST_ID });
        expect(s.Page.SplitTestID).toBe(SPLIT_TEST_ID);
        expect(JSON.parse(s.Draft.Configuration ?? '{}')).toEqual({ CacheTTLSeconds: 30, Custom: { Theme: 'spring' } });
    });

    it('restores the staged configuration and the page split test when a later step fails', async () => {
        const config = { Custom: { [PENDING_SPLIT_TEST_CONFIG_KEY]: SPLIT_TEST_ID } };
        const s = scenario({ Draft: { ConfigurationObject: config, Configuration: JSON.stringify(config) } });
        s.Live.FailSave = true;
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.Success).toBe(false);
        expect(s.Draft.Configuration).toBe(JSON.stringify(config));
        expect(s.Page.SplitTestID).toBeNull();
        expect(ConfigurationWithoutPendingSplitTest({ ConfigurationObject: config, Configuration: JSON.stringify(config) })).toBeNull();
    });

    it('pins the resolved BrandKit version and surfaces its warnings', async () => {
        const s = scenario({ Page: { BrandKitID: 'BK000000-0000-4000-8000-000000000001' } });
        const pin = vi.fn(async (): Promise<BrandKitPinResult> => ({ Success: true, BrandKitVersionID: KIT_VERSION_ID, Warnings: ['BrandKit v1 was published and pinned.'] }));
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: pin });
        expect(result).toMatchObject({ Success: true, PinnedBrandKitVersionID: KIT_VERSION_ID, Warnings: ['BrandKit v1 was published and pinned.'] });
        expect(s.Draft.PinnedBrandKitVersionID).toBe(KIT_VERSION_ID);
    });

    it('FAILS CLOSED when the BrandKit snapshot cannot be pinned — nothing is written', async () => {
        const s = scenario({ Page: { BrandKitID: 'BK000000-0000-4000-8000-000000000001' } });
        const pin = async (): Promise<BrandKitPinResult> => ({ Success: false, BrandKitVersionID: null, Warnings: [] });
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: pin });
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe(BRANDKIT_PIN_FAILED_CODE);
        expect(result.Message.startsWith(BRANDKIT_PIN_FAILED_CODE)).toBe(true);
        expect(result.Message).toContain('BrandKit snapshot could not be pinned');
        expect(s.Journal.Entries).toEqual([]);
        expect(s.Draft.Status).toBe('Draft');
    });

    it('#1 double failure: when restoring the page pointer fails, the new version is NOT demoted (page never points at a Draft)', async () => {
        const s = scenario({ Page: { FailOnSaveCall: 2 } }); // 1st page save (point at v2) ok; 2nd (restore) fails
        s.Live.FailSave = true; // superseding v1 fails → compensation starts
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.Success).toBe(false);
        expect(result.Message).toContain(`${PARTIAL_ROLLBACK_PREVENTED_PREFIX}: page pointer still references v2`);
        expect(result.Message).not.toContain('All changes were rolled back');
        expect(s.Page.PersistedCurrentPublishedVersionID).toBe(DRAFT_ID);
        expect(s.Draft.PersistedStatus).toBe('Published'); // kept live — the pointer still references it
        expect(s.Draft.Status).toBe('Published');
        expect(s.Live.PersistedStatus).toBe('Published');
    });

    it('#1 dependency chain: when a superseded prior cannot be re-published, the pointer and the new version are left in place', async () => {
        const s = scenario({ Extra: [{ ID: LEGACY_ID, VersionNumber: 0, Status: 'Published', FailSave: true }] });
        s.Live.FailOnSaveCall = 2; // supersede v1 ok, then re-publishing v1 during compensation fails
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.Success).toBe(false);
        expect(result.Message).toContain(PARTIAL_ROLLBACK_PREVENTED_PREFIX);
        expect(s.Live.PersistedStatus).toBe('Superseded');
        expect(s.Page.PersistedCurrentPublishedVersionID).toBe(DRAFT_ID); // NOT pointed back at a Superseded v1
        expect(s.Draft.PersistedStatus).toBe('Published');
    });

    it('#1 the demotion checks the PERSISTED pointer: a successful pointer restore lets the version return to Draft', async () => {
        const s = scenario();
        s.Live.FailSave = true;
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.Message).toContain('All changes were rolled back');
        expect(s.Page.PersistedCurrentPublishedVersionID).toBe(LIVE_ID);
        expect(s.Draft.PersistedStatus).toBe('Draft');
    });

    it('#4 restores the exact original SpecJSON text (extra editorial properties included) after every failing write', async () => {
        const original = JSON.stringify({ SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Hello' } }], EditorNotes: 'keep me' }, null, 2);
        const normalized = JSON.stringify(ParseAndSanitizePageSpec(original).Spec);
        expect(normalized).not.toBe(original); // normalization really changes the text

        const pageFails = scenario({ Page: { FailSave: true }, Draft: { SpecJSON: original } });
        expect((await PublishPageVersionDirect(pageFails.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND })).Success).toBe(false);
        expect(pageFails.Draft.PersistedSpecJSON).toBe(original);
        expect(pageFails.Draft.SpecJSON).toBe(original);

        const supersedeFails = scenario({ Draft: { SpecJSON: original } });
        supersedeFails.Live.FailSave = true;
        expect((await PublishPageVersionDirect(supersedeFails.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND })).Success).toBe(false);
        expect(supersedeFails.Draft.PersistedSpecJSON).toBe(original);

        const versionFails = scenario({ Draft: { SpecJSON: original, FailSave: true } });
        expect((await PublishPageVersionDirect(versionFails.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND })).Success).toBe(false);
        expect(versionFails.Draft.SpecJSON).toBe(original);
        expect(versionFails.Draft.PersistedSpecJSON).toBe(original);

        const succeeds = scenario({ Draft: { SpecJSON: original } });
        expect((await PublishPageVersionDirect(succeeds.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND })).Success).toBe(true);
        expect(succeeds.Draft.PersistedSpecJSON).toBe(normalized); // only a committed publish normalizes
    });

    it('#8 rejects a branded page whose resolver reports success with a null/empty pin — before writing', async () => {
        for (const page of [{ BrandKitID: 'BK000000-0000-4000-8000-000000000001' }, { BrandID: 'B0000000-0000-4000-8000-000000000001' }]) {
            for (const pinned of [null, '', '   ']) {
                const s = scenario({ Page: page });
                const pin = async (): Promise<BrandKitPinResult> => ({ Success: true, BrandKitVersionID: pinned, Warnings: [] });
                const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: pin });
                expect(result.Success).toBe(false);
                expect(result.ResultCode).toBe(BRANDKIT_PIN_FAILED_CODE);
                expect(result.Message.startsWith(BRANDKIT_PIN_FAILED_CODE)).toBe(true);
                expect(s.Journal.Entries).toEqual([]);
                expect(s.Live.PersistedStatus).toBe('Published');
                expect(s.Draft.Status).toBe('Draft');
            }
        }
    });

    it('#3 simultaneous publishes of two drafts are serialized: exactly one version ends Published and the page points at it', async () => {
        const s = scenario({ Extra: [{ ID: SECOND_DRAFT_ID, VersionNumber: 3, Status: 'Draft' }] });
        const [first, second] = await Promise.all([
            PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: YIELDING_NO_BRAND }),
            PublishPageVersionDirect(s.Provider, USER, PAGE_ID.toLowerCase(), SECOND_DRAFT_ID, { BrandKitPinResolver: YIELDING_NO_BRAND }), // same page, different casing
        ]);
        expect(first.Success).toBe(true);
        expect(second.Success).toBe(true);
        const all = [s.Live, s.Draft, ...s.Extra];
        expect(all.filter((v) => v.PersistedStatus === 'Published').map((v) => v.ID)).toEqual([SECOND_DRAFT_ID]);
        expect(s.Draft.PersistedStatus).toBe('Superseded');
        expect(s.Live.PersistedStatus).toBe('Superseded');
        expect(s.Page.PersistedCurrentPublishedVersionID).toBe(SECOND_DRAFT_ID);
    });

    it('#3 the same draft published twice at once succeeds once; the second is rejected (no longer a Draft)', async () => {
        const s = scenario();
        const results = await Promise.all([
            PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: YIELDING_NO_BRAND }),
            PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: YIELDING_NO_BRAND }),
        ]);
        expect(results.map((r) => r.Success).sort()).toEqual([false, true]);
        expect(results.find((r) => !r.Success)?.Message).toContain('only Draft');
        expect(s.Journal.Entries).toEqual([`version 2 -> Published`, `page -> Published @ ${DRAFT_ID}`, `version 1 -> Superseded`]);
    });

    it('#3 stale publication: a target that stopped being a Draft between the first read and the write is rejected without writing', async () => {
        const s = scenario();
        const concurrentPublisher = async (): Promise<BrandKitPinResult> => {
            // Another process publishes this draft while ours is resolving its BrandKit pin.
            s.Draft.Status = 'Published';
            s.Draft.PersistedStatus = 'Published';
            return { Success: true, BrandKitVersionID: null, Warnings: [] };
        };
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: concurrentPublisher });
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe(PUBLISH_STALE_CODE);
        expect(s.Journal.Entries).toEqual([]);
    });

    it('#3 stale publication: a page pointer that moved since the first read is rejected without writing', async () => {
        const s = scenario({ Extra: [{ ID: SECOND_DRAFT_ID, VersionNumber: 3, Status: 'Published' }] });
        const pointerMoves = async (): Promise<BrandKitPinResult> => {
            s.Page.CurrentPublishedVersionID = SECOND_DRAFT_ID; // another publisher repointed the page
            return { Success: true, BrandKitVersionID: null, Warnings: [] };
        };
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: pointerMoves });
        expect(result.ResultCode).toBe(PUBLISH_STALE_CODE);
        expect(s.Journal.Entries).toEqual([]);
    });

    it('#3 WithPagePublishLock runs same-page work strictly in order and releases after a failure', async () => {
        const order: string[] = [];
        const slow = WithPagePublishLock(PAGE_ID, async () => {
            order.push('a:start');
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            order.push('a:end');
            throw new Error('boom');
        });
        const next = WithPagePublishLock(PAGE_ID.toLowerCase(), async () => {
            order.push('b');
            return 'ok';
        });
        await expect(slow).rejects.toThrow('boom');
        await expect(next).resolves.toBe('ok');
        expect(order).toEqual(['a:start', 'a:end', 'b']);
        await expect(WithPagePublishLock(OTHER_PAGE_ID, async () => 'free')).resolves.toBe('free');
    });

    it('rejects a version that does not belong to the page, non-drafts, and invalid specs', async () => {
        const foreign = scenario({ Draft: { PageID: OTHER_PAGE_ID } });
        expect((await PublishPageVersionDirect(foreign.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND })).Message).toContain('does not belong');
        const published = scenario();
        expect((await PublishPageVersionDirect(published.Provider, USER, PAGE_ID, LIVE_ID, { BrandKitPinResolver: NO_BRAND })).Message).toContain('only Draft');
        const invalid = scenario({ Draft: { SpecJSON: JSON.stringify({ SchemaVersion: 1, Blocks: [{ ID: 'c', Type: 'cta', Props: { Headline: 'x', ButtonLabel: 'y', ButtonHref: 'javascript:alert(1)' } }] }) } });
        const result = await PublishPageVersionDirect(invalid.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.Success).toBe(false);
        expect(invalid.Journal.Entries).toEqual([]);
    });
});

describe('ResolveBrandKitPinForPage (H6 fail-closed)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    function engineDouble(overrides: Partial<BrandKitEngine>): BrandKitEngine {
        const engine = { Config: vi.fn(async () => undefined), ...overrides } as Partial<BrandKitEngine> as BrandKitEngine;
        vi.spyOn(BrandKitEngine, 'GetProviderInstance').mockReturnValue(engine);
        return engine;
    }

    const provider = CreateFakeProvider();
    const brandedPage = { BrandKitID: 'BK000000-0000-4000-8000-000000000001', BrandID: null, Name: 'Gala' } as Partial<MJPageEntity> as MJPageEntity;

    it('pins nothing only when the page has neither BrandKit nor Brand', async () => {
        const result = await ResolveBrandKitPinForPage({ BrandKitID: null, BrandID: null } as Partial<MJPageEntity> as MJPageEntity, provider, USER);
        expect(result).toEqual({ Success: true, BrandKitVersionID: null, Warnings: [] });
    });

    it('fails closed when the kit cannot be resolved', async () => {
        engineDouble({ ResolveBrandKit: vi.fn(async () => null) });
        const result = await ResolveBrandKitPinForPage(brandedPage, provider, USER);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('never published unpinned');
        expect(result.ErrorMessage?.startsWith(BRANDKIT_PIN_FAILED_CODE)).toBe(true);
    });

    it('fails closed when publishing the snapshot fails', async () => {
        engineDouble({
            ResolveBrandKit: vi.fn(async () => ({ BrandKit: { ID: 'BK1', Name: 'Kit' }, BrandKitVersion: null }) as Awaited<ReturnType<BrandKitEngine['ResolveBrandKit']>>),
            PublishBrandKitVersion: vi.fn(async () => ({ Success: false, SupersededVersionIDs: [], ErrorMessage: 'db down' })),
        });
        const result = await ResolveBrandKitPinForPage(brandedPage, provider, USER);
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('db down');
    });

    it('pins an existing published version', async () => {
        engineDouble({
            ResolveBrandKit: vi.fn(async () => ({ BrandKit: { ID: 'BK1', Name: 'Kit' }, BrandKitVersion: { ID: KIT_VERSION_ID, Status: 'Published' } }) as Awaited<ReturnType<BrandKitEngine['ResolveBrandKit']>>),
        });
        expect(await ResolveBrandKitPinForPage(brandedPage, provider, USER)).toEqual({ Success: true, BrandKitVersionID: KIT_VERSION_ID, Warnings: [] });
    });
});

describe('ExtractPublishWarnings', () => {
    it('reads Warnings from action output params as an array or its JSON serialization', () => {
        expect(ExtractPublishWarnings([{ Name: 'PageID', Value: PAGE_ID, Type: 'Output' }, { Name: 'Warnings', Value: ['a', 'b'], Type: 'Output' }])).toEqual(['a', 'b']);
        expect(ExtractPublishWarnings([{ Name: 'Warnings', Value: '["x"]', Type: 'Output' }])).toEqual(['x']);
        expect(ExtractPublishWarnings({ Params: [{ Name: 'warnings', Value: ['y'] }] })).toEqual(['y']);
        expect(ExtractPublishWarnings(null)).toEqual([]);
        expect(ExtractPublishWarnings([{ Name: 'Warnings', Value: '[]' }])).toEqual([]);
        expect(ExtractPromotedSplitTestID([{ Name: 'PromotedSplitTestID', Value: SPLIT_TEST_ID }])).toBe(SPLIT_TEST_ID);
        expect(ExtractPromotedSplitTestID([{ Name: 'PromotedSplitTestID', Value: null }])).toBeNull();
    });
});

const BRAND_KIT_A = 'BK000000-0000-4000-8000-00000000000A';
const BRAND_KIT_B = 'BK000000-0000-4000-8000-00000000000B';

describe('PublishPageVersionDirect — R3 stale-input checks (#4, #5)', () => {
    it('rejects a draft changed during pinning', async () => {
        const s = scenario();
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, {
            BrandKitPinResolver: async () => {
                s.Draft.SpecJSON = VALID_SPEC.replace('Hello', 'Unreviewed');
                return { Success: true, BrandKitVersionID: null, Warnings: [] };
            },
        });
        expect(result.ResultCode).toBe(PUBLISH_STALE_CODE);
        expect(s.Journal.Entries).toEqual([]);
    });

    it('#5 rejects as stale when an unbranded page gains a BrandKit while the (null) pin is resolved — nothing written', async () => {
        const s = scenario();
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, {
            BrandKitPinResolver: async () => {
                s.Page.BrandKitID = BRAND_KIT_A; // the stored page is branded meanwhile
                return { Success: true, BrandKitVersionID: null, Warnings: [] };
            },
        });
        expect(result.ResultCode).toBe(PUBLISH_STALE_CODE);
        expect(result.Message).toContain('Brand/BrandKit');
        expect(s.Journal.Entries).toEqual([]);
        expect(s.Draft.Status).toBe('Draft');
    });

    it('#5 rejects as stale when the page switches from kit A to kit B while kit A is pinned — nothing written', async () => {
        const s = scenario({ Page: { BrandKitID: BRAND_KIT_A } });
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, {
            BrandKitPinResolver: async () => {
                s.Page.BrandKitID = BRAND_KIT_B;
                return { Success: true, BrandKitVersionID: KIT_VERSION_ID, Warnings: [] };
            },
        });
        expect(result.ResultCode).toBe(PUBLISH_STALE_CODE);
        expect(s.Journal.Entries).toEqual([]);
        expect(s.Draft.PinnedBrandKitVersionID).toBeNull();
    });
});

describe('PublishPageVersionDirect — R3 compensation (#2, #7, #9)', () => {
    it('#2 REGRESSION: v1+v2 Published (pointer v2); publishing v3 fails superseding v1 and restoring v2 → v3 stays Published and live', async () => {
        const s = scenario({ Page: { CurrentPublishedVersionID: DRAFT_ID }, Draft: { Status: 'Published' }, Extra: [{ ID: SECOND_DRAFT_ID, VersionNumber: 3, Status: 'Draft' }] });
        s.Live.FailSave = true; // superseding v1 fails
        s.Draft.FailOnSaveCall = 2; // superseding v2 succeeds; restoring v2 to Published fails
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, SECOND_DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe(PUBLISH_RECONCILIATION_REQUIRED_CODE);
        expect(result.PublishedVersionID).toBe(SECOND_DRAFT_ID);
        expect(s.Page.PersistedCurrentPublishedVersionID).toBe(SECOND_DRAFT_ID);
        expect(s.Extra[0].PersistedStatus).toBe('Published');
        expect(s.Draft.PersistedStatus).toBe('Superseded');
    });

    it('#2 the pointer restore checks the PERSISTED status of the version it points back at (no earlier undo failed)', async () => {
        // Pre-existing inconsistency: the page points at v2 but v2 is already Superseded; v1 is the Published one.
        const s = scenario({ Page: { CurrentPublishedVersionID: DRAFT_ID }, Draft: { Status: 'Superseded' }, Extra: [{ ID: SECOND_DRAFT_ID, VersionNumber: 3, Status: 'Draft' }] });
        s.Live.FailSave = true; // superseding v1 fails → compensation starts with zero failed undos
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, SECOND_DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.ResultCode).toBe(PUBLISH_RECONCILIATION_REQUIRED_CODE);
        expect(result.Message).toContain(`previous version (${DRAFT_ID}) is Superseded, not Published`);
        expect(s.Page.PersistedCurrentPublishedVersionID).toBe(SECOND_DRAFT_ID); // never pointed back at Superseded v2
        expect(s.Extra[0].PersistedStatus).toBe('Published');
    });

    it('#7 a blocked rollback reports ROLLBACK_RECONCILIATION_REQUIRED with the version left live', async () => {
        const s = scenario({ Page: { FailOnSaveCall: 2 } });
        s.Live.FailSave = true;
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result).toMatchObject({ Success: false, ResultCode: PUBLISH_RECONCILIATION_REQUIRED_CODE, PublishedVersionID: DRAFT_ID });
        expect(s.Draft.PersistedStatus).toBe('Published');
    });

    it('#7 a concurrent repoint detected inside the write boundary comes back as STALE after a clean rollback that keeps the winner', async () => {
        const s = scenario({ Extra: [{ ID: SECOND_DRAFT_ID, VersionNumber: 3, Status: 'Published' }] });
        const persistPage = s.Page.Save.bind(s.Page);
        s.Page.Save = async (): Promise<boolean> => {
            const saved = await persistPage();
            if (s.Page.SaveCalls === 1) {
                s.Page.PersistedCurrentPublishedVersionID = SECOND_DRAFT_ID; // another process repoints right after our pointer save
            }
            return saved;
        };
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.ResultCode).toBe(PUBLISH_STALE_CODE);
        expect(result.Message).toContain('All changes were rolled back');
        expect(s.Page.SaveCalls).toBe(1); // the pointer undo was a no-op: the winner's pointer was not clobbered
        expect(s.Page.PersistedCurrentPublishedVersionID).toBe(SECOND_DRAFT_ID);
        expect(s.Draft.PersistedStatus).toBe('Draft');
        expect(s.Live.PersistedStatus).toBe('Published');
    });

    it('#9 a THROWN version save restores the in-memory status and the exact original SpecJSON text', async () => {
        const original = JSON.stringify({ SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Hello' } }], EditorNotes: 'keep me' }, null, 2);
        const s = scenario({ Draft: { SpecJSON: original } });
        s.Draft.Save = async (): Promise<boolean> => {
            throw new Error('connection reset');
        };
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.Success).toBe(false);
        expect(result.Message).toContain('connection reset');
        expect(s.Draft.Status).toBe('Draft');
        expect(s.Draft.SpecJSON).toBe(original);
        expect(s.Draft.PublishedAt).toBeNull();
        expect(s.Journal.Entries).toEqual([]);
    });

    it('#9 a THROWN compensating save is reported and the dependent demotion is blocked (no half-applied rollback)', async () => {
        const s = scenario();
        s.Live.FailSave = true; // superseding v1 fails → compensation
        const persistPage = s.Page.Save.bind(s.Page);
        s.Page.Save = async (): Promise<boolean> => {
            if (s.Page.SaveCalls >= 1) {
                s.Page.SaveCalls++;
                throw new Error('socket closed');
            }
            return persistPage();
        };
        const result = await PublishPageVersionDirect(s.Provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND });
        expect(result.ResultCode).toBe(PUBLISH_RECONCILIATION_REQUIRED_CODE);
        expect(result.Message).toContain('Rolling back MJ: Pages failed: socket closed');
        expect(s.Page.PersistedCurrentPublishedVersionID).toBe(DRAFT_ID);
        expect(s.Draft.PersistedStatus).toBe('Published');
    });
});

/** A `MJ: Pages` row in the shared in-memory "database" used by the race tests. */
interface StoredPageRow {
    ID: string;
    Name: string;
    Status: MJPageEntity['Status'];
    CurrentPublishedVersionID: string | null;
    SplitTestID: string | null;
    BrandID: string | null;
    BrandKitID: string | null;
}

/** A `MJ: Page Versions` row in the shared in-memory "database" used by the race tests. */
interface StoredVersionRow {
    ID: string;
    PageID: string;
    VersionNumber: number;
    Status: MJPageVersionEntity['Status'];
    SpecJSON: string;
    PublishedAt: Date | null;
    PublishedByUserID: string | null;
    PinnedBrandKitVersionID: string | null;
    Configuration: string | null;
}

/** Rows shared by independent publishers; every read hands out a fresh copy, every save writes one back. */
class RowStore {
    public Page: StoredPageRow = { ID: PAGE_ID, Name: 'Race', Status: 'Published', CurrentPublishedVersionID: LIVE_ID, SplitTestID: null, BrandID: null, BrandKitID: null };
    public readonly Versions = new Map<string, StoredVersionRow>();
    /** Awaited before every save lands, so tests can interleave publishers. */
    public Interleave: (operation: string) => Promise<void> = async () => undefined;
    /** Awaited right after every save lands (before the saver continues). */
    public AfterSave: (operation: string) => Promise<void> = async () => undefined;
}

/** A fresh entity copy of the stored page. */
class StoredPage implements StoredPageRow {
    public ID = '';
    public Name = '';
    public Status: MJPageEntity['Status'] = 'Draft';
    public CurrentPublishedVersionID: string | null = null;
    public SplitTestID: string | null = null;
    public BrandID: string | null = null;
    public BrandKitID: string | null = null;
    public LatestResult: { CompleteMessage: string } | null = null;

    constructor(private readonly store: RowStore) {
        Object.assign(this, store.Page);
    }

    public async Save(): Promise<boolean> {
        await this.store.Interleave('Save:MJ: Pages');
        const { ID, Name, Status, CurrentPublishedVersionID, SplitTestID, BrandID, BrandKitID } = this;
        this.store.Page = { ID, Name, Status, CurrentPublishedVersionID, SplitTestID, BrandID, BrandKitID };
        await this.store.AfterSave('Save:MJ: Pages');
        return true;
    }
}

/** A fresh entity copy of one stored version. */
class StoredVersion implements StoredVersionRow {
    public ID = '';
    public PageID = '';
    public VersionNumber = 0;
    public Status: MJPageVersionEntity['Status'] = 'Draft';
    public SpecJSON = '';
    public PublishedAt: Date | null = null;
    public PublishedByUserID: string | null = null;
    public PinnedBrandKitVersionID: string | null = null;
    public Configuration: string | null = null;
    public ConfigurationObject: MJPageVersionEntity['ConfigurationObject'] = null;
    public LatestResult: { CompleteMessage: string } | null = null;

    constructor(private readonly store: RowStore, row: StoredVersionRow) {
        Object.assign(this, row);
    }

    public async Save(): Promise<boolean> {
        await this.store.Interleave('Save:MJ: Page Versions');
        const { ID, PageID, VersionNumber, Status, SpecJSON, PublishedAt, PublishedByUserID, PinnedBrandKitVersionID, Configuration } = this;
        this.store.Versions.set(ID, { ID, PageID, VersionNumber, Status, SpecJSON, PublishedAt, PublishedByUserID, PinnedBrandKitVersionID, Configuration });
        await this.store.AfterSave('Save:MJ: Page Versions');
        return true;
    }
}

/** A provider WITHOUT entity transactions over a {@link RowStore}. */
function rowStoreProvider(store: RowStore): IMetadataProvider {
    const versionRows = (params: RunViewParams): Array<StoredVersion | PersistedStatusRow> => {
        const rows = [...store.Versions.values()].sort((a, b) => b.VersionNumber - a.VersionNumber);
        return params.ResultType === 'simple' ? rows.map((r) => ({ ID: r.ID, Status: r.Status })) : rows.map((r) => new StoredVersion(store, r));
    };
    const pageRows = (params: RunViewParams): Array<StoredPage | PersistedPointerRow> =>
        params.ResultType === 'simple' ? [{ ID: store.Page.ID, CurrentPublishedVersionID: store.Page.CurrentPublishedVersionID }] : [new StoredPage(store)];
    return CreateFakeProvider<StoredPage | StoredVersion | PersistedPointerRow | PersistedStatusRow>({
        runViewResults: (params: RunViewParams) => (params.EntityName === 'MJ: Pages' ? pageRows(params) : params.EntityName === 'MJ: Page Versions' ? versionRows(params) : []),
    });
}

/** Seeds v1 Published (live) plus drafts v2 and v3. */
function raceStore(): RowStore {
    const store = new RowStore();
    const base = { PageID: PAGE_ID, SpecJSON: VALID_SPEC, PublishedAt: null, PublishedByUserID: null, PinnedBrandKitVersionID: null, Configuration: null };
    store.Versions.set(LIVE_ID, { ...base, ID: LIVE_ID, VersionNumber: 1, Status: 'Published' });
    store.Versions.set(DRAFT_ID, { ...base, ID: DRAFT_ID, VersionNumber: 2, Status: 'Draft' });
    store.Versions.set(SECOND_DRAFT_ID, { ...base, ID: SECOND_DRAFT_ID, VersionNumber: 3, Status: 'Draft' });
    return store;
}

/** Deterministic PRNG (mulberry32) so every seeded interleaving is reproducible. */
function seededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296; // 2^32: maps the 32-bit state onto [0, 1)
    };
}

/** Yields 0–3 microtasks (seeded) so publishers interleave differently per seed. */
async function seededYield(random: () => number): Promise<void> {
    const maxYields = 4; // exclusive upper bound of microtask yields injected per operation
    const yields = Math.floor(random() * maxYields);
    for (let i = 0; i < yields; i++) await Promise.resolve();
}

/** Simulates a publisher in ANOTHER process: it never queues on this process's lock registry. */
const NO_SHARED_LOCK = <T>(_pageID: string, work: () => Promise<T>): Promise<T> => work();

describe('PublishPageVersionDirect — R3 #3 independent publishers', () => {
    function expectSingleLiveVersion(store: RowStore): void {
        const published = [...store.Versions.values()].filter((v) => v.Status === 'Published');
        expect(published).toHaveLength(1);
        expect(store.Page.CurrentPublishedVersionID).toBe(published[0].ID);
    }

    it('two independent publisher instances racing on a provider WITHOUT transactions converge (60 seeded interleavings)', async () => {
        const seeds = 60; // enough distinct interleavings to cover every step ordering class of the two publishers
        for (let seed = 1; seed <= seeds; seed++) {
            const store = raceStore();
            const random = seededRandom(seed);
            store.Interleave = () => seededYield(random);
            const resolver = async (): Promise<BrandKitPinResult> => {
                await seededYield(random);
                return { Success: true, BrandKitVersionID: null, Warnings: [] };
            };
            const provider = rowStoreProvider(store);
            const results = await Promise.all([
                PublishPageVersionDirect(provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: resolver, PublishLock: NO_SHARED_LOCK }),
                PublishPageVersionDirect(provider, USER, PAGE_ID, SECOND_DRAFT_ID, { BrandKitPinResolver: resolver }),
            ]);
            for (const r of results) {
                if (!r.Success) expect(r.ResultCode, `seed ${seed}: ${r.Message}`).toBe(PUBLISH_STALE_CODE);
            }
            expect(results.some((r) => r.Success), `seed ${seed}`).toBe(true);
            expectSingleLiveVersion(store);
            expect(store.Versions.get(LIVE_ID)?.Status).toBe('Superseded');
        }
    });

    it('a publisher whose pointer is overwritten before its persistence check rolls back as STALE without clobbering the winner', async () => {
        const store = raceStore();
        const provider = rowStoreProvider(store);
        let winner: PagePublishResultLike | null = null;
        store.AfterSave = async (operation) => {
            if (!winner && operation === 'Save:MJ: Pages' && store.Page.CurrentPublishedVersionID === DRAFT_ID) {
                // The loser's pointer save landed; another process now publishes v3 start to finish before the loser re-reads.
                winner = await PublishPageVersionDirect(provider, USER, PAGE_ID, SECOND_DRAFT_ID, { BrandKitPinResolver: NO_BRAND, PublishLock: NO_SHARED_LOCK });
            }
        };
        const loser = await PublishPageVersionDirect(provider, USER, PAGE_ID, DRAFT_ID, { BrandKitPinResolver: NO_BRAND, PublishLock: NO_SHARED_LOCK });
        expect(winner).toMatchObject({ Success: true, PublishedVersionID: SECOND_DRAFT_ID });
        expect(loser.ResultCode).toBe(PUBLISH_STALE_CODE);
        expect(store.Page.CurrentPublishedVersionID).toBe(SECOND_DRAFT_ID);
        expect(store.Versions.get(DRAFT_ID)?.Status).toBe('Draft');
        expectSingleLiveVersion(store);
    });

    it('WithPagePublishLock queues on the process-wide Symbol.for registry shared with the server action', async () => {
        type LockHost = typeof globalThis & { [key: symbol]: Map<string, Promise<void>> | undefined };
        const registryKey = Symbol.for('@memberjunction/pages/publishLockByPageId');
        const host: LockHost = globalThis;
        // Simulates the server action's RunWithPageLock holding this page (same registry, same tail-promise contract).
        let releaseServer: () => void = () => undefined;
        const serverHold = new Promise<void>((resolve) => {
            releaseServer = resolve;
        });
        const registry = host[registryKey] ?? new Map<string, Promise<void>>();
        host[registryKey] = registry;
        registry.set(NormalizeUUID(OTHER_PAGE_ID), serverHold);
        const order: string[] = [];
        const queued = WithPagePublishLock(OTHER_PAGE_ID.toLowerCase(), async () => {
            order.push('direct');
            expect(host[registryKey]?.has(NormalizeUUID(OTHER_PAGE_ID))).toBe(true); // held while in flight
        });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(order).toEqual([]); // blocked behind the server action's hold
        order.push('server released');
        releaseServer();
        await queued;
        expect(order).toEqual(['server released', 'direct']);
        expect(host[registryKey]?.has(NormalizeUUID(OTHER_PAGE_ID))).toBe(false);
    });
});

/** The slice of a publish result the race tests inspect. */
type PagePublishResultLike = Awaited<ReturnType<typeof PublishPageVersionDirect>>;
