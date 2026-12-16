import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';
import { BrandKitEngine, MJPageEntity, MJPageVersionEntity } from '@memberjunction/core-entities';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { ParseAndSanitizePageSpec } from '@memberjunction/public-pages-core';
import {
    BRANDKIT_PIN_FAILED_CODE,
    PARTIAL_ROLLBACK_PREVENTED_PREFIX,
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
    const provider = CreateFakeProvider<FakePage | FakeVersion | PersistedPointerRow>({
        runViewResults: (params: RunViewParams) => (params.EntityName === 'MJ: Pages' ? pagesRows(params) : params.EntityName === 'MJ: Page Versions' ? [draft, live, ...extra] : []),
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
