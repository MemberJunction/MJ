import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityInfo } from '@memberjunction/core';
import { DocumentLiveBlockEngine, QueryEngine, type MJQueryEntityEntity, type MJQueryEntityExtended, type MJQuerySQLEntity } from '@memberjunction/core-entities';
import { ApiRoute } from '../../apiRoot.js';
import { ArtifactSnapshotStore } from '../../artifactHosting/ArtifactSnapshotStore.js';
import { ArtifactSnapshotService } from '../../artifactHosting/ArtifactSnapshotService.js';
import { AssertPublishingIdentity, ResolveSnapshotPublisher } from '../../artifactHosting/SnapshotPublisherResolver.js';
import { CapturePageArtifactSnapshotsServerOperation, PublishArtifactToPageServerOperation } from '../../operations/PublishArtifactToPageServerOperation.js';
import { SnapshotDigest } from '../../artifactHosting/ArtifactSnapshotSigner.js';
import { ARTIFACT, BLOCK, Fixture, NOW, PAGE, PIN, PUBLISHER, RENDITION, SYSTEM, VERSION } from './fixture.js';

// These unit fixtures route through ApiRoute without loading a deployment's database settings.
vi.mock('../../config.js', () => ({ configInfo: { apiBasePath: '/api', publicUrl: 'https://service.example.org/api' } }));

afterEach(() => vi.unstubAllEnvs());

async function capture(world: ReturnType<typeof Fixture>) {
    const service = new ArtifactSnapshotService(world.signer);
    await service.CapturePageVersionSnapshots(world.provider, await world.draft(), world.spec, world.publisher, { Now: NOW });
    world.version.Status = 'Published';
    const row = world.provider.Rows('MJ: Artifact Renditions')[0];
    row.RequestedByUserID = SYSTEM;
    return service;
}

function restrict(world: ReturnType<typeof Fixture>) {
    world.provider.Insert('MJ: Artifact Renditions', { ID: RENDITION, ContainsRestrictedData: true,
        SourceArtifactVersionID: PIN, Status: 'Published', DataPolicyJSON: null });
}

function queryFixture(sql = "SELECT 'West' AS Region", dialectSQL = sql) {
    const world = Fixture();
    const props = world.spec.Blocks[0].Props;
    props.SnapshotPolicy = { Mode: 'Scheduled', Schedule: { Frequency: 'Hourly' } };
    props.ApprovedColumns = { data: ['Region'] };
    world.source.Content = ':::mj-block\n' + JSON.stringify({
        BlockID: 'data', Kind: 'SavedQuery', Mode: 'Live', QueryID: RENDITION
    }) + '\n:::\n';
    const current = world.provider.Insert('MJ: Queries', { ID: RENDITION, Status: 'Approved', SQL: sql });
    world.provider.Insert('MJ: Query Entities', { QueryID: RENDITION, EntityID: PAGE });
    const entity = world.provider.EntityByName('Teams');
    Object.defineProperties(entity, {
        FieldLevelSecurityApplies: { value: false }, GetDeniedReadFields: { value: () => new Set<string>() },
        GetUserRowLevelSecurityWhereClause: { value: () => '' }
    });
    world.provider.EntityByID = () => entity;
    const engine = QueryEngine.GetProviderInstance(world.provider, QueryEngine) as QueryEngine;
    vi.spyOn(engine, 'Config').mockResolvedValue();
    vi.spyOn(engine, 'Queries', 'get').mockReturnValue([Object.assign({} as MJQueryEntityExtended, {
        ID: RENDITION, SQL: current.SQL, UserCanRun: () => ({ canRun: true })
    })]);
    vi.spyOn(engine, 'QueryEntities', 'get').mockReturnValue([{ QueryID: RENDITION, EntityID: PAGE } as MJQueryEntityEntity]);
    const dialect = world.provider.Insert('MJ: Query SQLs', { QueryID: RENDITION, SQLDialectID: PAGE, SQL: dialectSQL });
    vi.spyOn(engine, 'QuerySQLs', 'get').mockReturnValue([{ QueryID: RENDITION, SQLDialectID: PAGE, SQL: dialectSQL } as MJQuerySQLEntity]);
    vi.spyOn(engine, 'QueryDependencies', 'get').mockReturnValue([]);
    const execute = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockResolvedValue({
        BlockID: 'data', Kind: 'SavedQuery', Mode: 'Live', Success: true, Columns: [], Rows: [{ Region: 'West' }], TotalRowCount: 1
    });
    return { world, current, dialect, execute };
}

function viewFixture() {
    const world = Fixture();
    const props = world.spec.Blocks[0].Props;
    props.SnapshotPolicy = { Mode: 'Scheduled', Schedule: { Frequency: 'Hourly' } };
    props.ApprovedColumns = { data: ['Team'] };
    world.source.Content = ':::mj-block\n' + JSON.stringify({
        BlockID: 'data', Kind: 'EntityView', Mode: 'Live', ViewID: RENDITION
    }) + '\n:::\n';
    const view = world.provider.Insert('MJ: User Views', {
        ID: RENDITION, EntityID: PAGE, Entity: 'Teams', WhereClause: "Region='West'",
        DisplayState: JSON.stringify({ alternateBaseView: 'Active' }), Properties: '[]'
    });
    const entity = world.provider.EntityByName('Teams');
    Object.defineProperties(entity, {
        Fields: { value: [{ Name: 'Team', CodeName: 'Team' }] },
        FieldLevelSecurityApplies: { value: false }, GetDeniedReadFields: { value: () => new Set<string>() },
        GetUserRowLevelSecurityWhereClause: { value: () => '' }
    });
    world.provider.EntityByID = () => entity;
    const execute = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockResolvedValue({
        BlockID: 'data', Kind: 'EntityView', Mode: 'Live', Success: true, Columns: [], EntityName: 'Teams',
        Rows: [{ Team: 'Approved team' }], TotalRowCount: 1
    });
    return { world, view, execute };
}

describe('Only the currently authorized signed publisher can release pinned data', () => {
    it('captures replacement blocks separately and reauthorizes Frozen approval without attribution fallback', async () => {
        const world = Fixture();
        world.spec.VariantOverrides = { B: { ReplaceBlocks: [{ ...world.spec.Blocks[0], ID: 'alternative' }] } };
        const service = await capture(world);
        expect(world.provider.Rows('MJ: Artifact Renditions')).toHaveLength(2);
        world.refresh.mockClear();
        const totals = await service.SweepAndRefreshActiveSnapshots(world.provider, new Date(NOW.getTime() + 300_000));
        expect(totals.Authorized).toBe(2);
        expect(world.refresh).toHaveBeenCalledWith([PUBLISHER]);
        expect(world.refresh).not.toHaveBeenCalledWith([SYSTEM]);
    });

    it('refreshes an unchanged scheduled view, then holds the approved rows on RLS drift', async () => {
        const world = Fixture();
        const props = world.spec.Blocks[0].Props;
        props.SnapshotPolicy = { Mode: 'Scheduled', Schedule: { Frequency: 'Hourly' } };
        props.ApprovedColumns = { data: ['Team', 'Salary', 'Comp'] };
        world.source.Content = ':::mj-block\n' + JSON.stringify({
            BlockID: 'data', Kind: 'EntityView', Mode: 'Live', EntityName: 'Teams'
        }) + '\n:::\n';
        let rls = "Region='West'";
        const entity = world.provider.EntityByName('Teams');
        Object.defineProperties(entity, {
            Fields: { value: [{ Name: 'Team', CodeName: 'Team' }, { Name: 'Salary', CodeName: 'Comp' }] },
            FieldLevelSecurityApplies: { value: false }, GetDeniedReadFields: { value: () => new Set(['salary']) },
            GetUserRowLevelSecurityWhereClause: { value: () => rls }
        });
        const originalLookup = vi.mocked(world.provider.EntityByName).getMockImplementation()!;
        vi.mocked(world.provider.EntityByName).mockImplementation(name => name === 'Teams' ? entity as EntityInfo : originalLookup(name));
        let team = 'West';
        const execute = vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockImplementation(async () => ({
            BlockID: 'data', Kind: 'EntityView', Mode: 'Live', Success: true, Columns: [], EntityName: 'Teams',
            Rows: [{ Team: team, Salary: 'confidential', Comp: 'confidential' }], TotalRowCount: 1
        }));
        const service = await capture(world);
        const current = () => world.provider.Rows('MJ: Artifact Renditions')[0];
        const firstDigest = current().InputDigest;
        const later = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000);
        team = 'Reviewed team';
        expect((await service.SweepAndRefreshActiveSnapshots(world.provider, later(1))).Refreshed).toBe(1);
        expect(current().InputDigest).not.toBe(firstDigest);
        expect(current().EvidenceJSON).toContain('Reviewed team');
        expect(current().EvidenceJSON).not.toContain('confidential');
        expect(current().EvidenceJSON).toContain(later(2).toISOString());
        rls = '';
        team = 'Additional rows';
        expect((await service.SweepAndRefreshActiveSnapshots(world.provider, later(2))).ReapprovalRequired).toBe(1);
        expect(current().EvidenceJSON).toContain('Reviewed team');
        expect(current().EvidenceJSON).not.toContain('Additional rows');
        expect(execute).toHaveBeenCalledTimes(2);
    });
    it.each(['primary', 'dialect'])('holds approved data after a %s SQL change before the query cache updates', async variant => {
        const { world, current, dialect, execute } = queryFixture();
        const service = await capture(world);
        const row = variant === 'primary' ? current : dialect;
        row.SQL = "SELECT 'East' AS Region";
        const totals = await service.SweepAndRefreshActiveSnapshots(world.provider, new Date(NOW.getTime() + 3_600_000));
        expect(totals.ReapprovalRequired).toBe(1);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(world.provider.Rows('MJ: Artifact Renditions')[0].EvidenceJSON).toContain('West');
    });
    it.each(['primary', 'dialect', 'dependency'])('refuses composition in the %s before executing a saved query', async variant => {
        const composed = 'SELECT Region FROM {{query:"HR/Comp by Region"}}';
        const { world, execute } = queryFixture(variant === 'primary' ? composed : undefined, variant === 'dialect' ? composed : undefined);
        if (variant === 'dependency') world.provider.Insert('MJ: Query Dependencies', { QueryID: RENDITION, DependsOnQueryID: PAGE });
        await expect(capture(world)).rejects.toThrow(/composed/i);
        expect(execute).not.toHaveBeenCalled();
        expect(world.provider.Rows('MJ: Artifact Renditions')).toHaveLength(0);
    });
    it.each(['MJ: Query Dependencies', 'MJ: Query SQLs'])('refuses capture when %s cannot be verified', async name => {
        const { world, execute } = queryFixture();
        world.provider.Options.FailRunViewOn = [name];
        await expect(capture(world)).rejects.toThrow(/lookup failed/);
        expect(execute).not.toHaveBeenCalled();
    });
    it('retains the approved rows and schedule after a query timeout and retries the due refresh', async () => {
        const { world, execute } = queryFixture();
        const service = await capture(world);
        const current = () => world.provider.Rows('MJ: Artifact Renditions')[0];
        const original = { ...current() };
        execute.mockRejectedValueOnce(new Error('ETIMEDOUT'));
        const due = NOW.getTime() + 3_600_000;
        expect(await service.SweepAndRefreshActiveSnapshots(world.provider, new Date(due)))
            .toMatchObject({ Failed: 1, Refreshed: 0, Withdrawn: 0 });
        expect(current()).toEqual(original);
        expect(await service.SweepAndRefreshActiveSnapshots(world.provider, new Date(due + 300_000)))
            .toMatchObject({ Failed: 0, Refreshed: 1, Withdrawn: 0 });
        expect(execute).toHaveBeenCalledTimes(3);
    });
    it('never refreshes a previously simple query after a dependency is added', async () => {
        const { world, execute } = queryFixture();
        const service = await capture(world);
        world.provider.Insert('MJ: Query Dependencies', { QueryID: RENDITION, DependsOnQueryID: PAGE });
        const totals = await service.SweepAndRefreshActiveSnapshots(world.provider, new Date(NOW.getTime() + 3_600_000));
        expect(totals.Withdrawn).toBe(1);
        expect(execute).toHaveBeenCalledTimes(1);
    });
    it.each([
        ['DisplayState', '{}'], ['Properties', '[{"Name":"Region","Value":"East"}]'],
        ['WhereClause', 'ID IN ({%UserView "Other"%})'], ['FilterState', '{"logic":"or"}'],
        ['SmartFilterWhereClause', 'Active=1'], ['CustomWhereClause', true]
    ] as const)('halts scheduled publication after %s changes', async (field, value) => {
        const { world, view, execute } = viewFixture();
        const service = await capture(world);
        view[field] = value;
        const totals = await service.SweepAndRefreshActiveSnapshots(world.provider, new Date(NOW.getTime() + 3_600_000));
        expect(totals.ReapprovalRequired).toBe(1);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(world.provider.Rows('MJ: Artifact Renditions')[0].EvidenceJSON).toContain('Approved team');
    });
    it.each(['WhereClause', 'SmartFilterWhereClause', 'FilterState'])('refuses nested views in %s during capture', async field => {
        const { world, view, execute } = viewFixture();
        view[field] = 'ID IN ({%UserView "Other"%})';
        await expect(capture(world)).rejects.toThrow(/nested view/i);
        expect(execute).not.toHaveBeenCalled();
    });
    it('keeps an unpublished draft inert without extending its authorization', async () => {
        const world = Fixture();
        const service = await capture(world);
        world.version.Status = 'Draft';
        world.page.Status = 'Draft';
        world.page.CurrentPublishedVersionID = null;
        const original = { ...world.provider.Rows('MJ: Artifact Renditions')[0] };
        expect(await service.SweepAndRefreshActiveSnapshots(world.provider, NOW))
            .toEqual({ Authorized: 0, ReapprovalRequired: 0, Withdrawn: 0, Refreshed: 0, Failed: 0 });
        expect(world.provider.Rows('MJ: Artifact Renditions')[0]).toEqual(original);
    });
    it.each(['inactive', 'cannot share', 'cannot read', 'identity mismatch', 'restricted', 'page archived', 'page draft', 'superseded', 'version draft',
        'missing version', 'missing artifact', 'mismatched version', 'changed source', 'malformed changed source', 'invalid signature'])(
        'withdraws an existing Frozen approval on %s', async reason => {
            const world = Fixture();
            const service = await capture(world);
            if (reason === 'inactive') world.publisher.IsActive = false;
            if (reason === 'cannot share') world.rights.CanShare = false;
            if (reason === 'cannot read') world.rights.CanRead = false;
            if (reason === 'identity mismatch') world.lookup.mockReturnValue(world.system);
            if (reason === 'restricted') restrict(world);
            if (reason === 'page archived') world.page.Status = 'Archived';
            if (reason === 'page draft') world.page.Status = 'Draft';
            if (reason === 'superseded') world.page.CurrentPublishedVersionID = PAGE;
            if (reason === 'version draft') world.version.Status = 'Draft';
            if (reason === 'mismatched version') world.source.ArtifactID = PAGE;
            if (reason === 'malformed changed source') world.source.Content = ':::mj-block\n{bad json}\n:::\n';
            if (reason === 'missing version') world.provider.Rows('MJ: Artifact Versions').length = 0;
            if (reason === 'missing artifact') world.provider.Rows('MJ: Artifacts').length = 0;
            if (reason === 'changed source') world.source.Content = 'edited';
            if (reason === 'invalid signature') world.provider.Rows('MJ: Artifact Renditions')[0].EvidenceJSON = '{}';
            const totals = await service.SweepAndRefreshActiveSnapshots(world.provider, NOW);
            expect(totals.Withdrawn).toBe(1);
            expect(world.provider.Rows('MJ: Artifact Renditions')[0]).toMatchObject({ Status: 'Cancelled', EvidenceJSON: null });
            expect((await service.SweepAndRefreshActiveSnapshots(world.provider, NOW)).Refreshed).toBe(0);
        });
    it.each(['query failure', 'ECONNRESET', 'scan timeout', 'source timeout', 'policy lookup', 'widget registry', 'invalid spec', 'page paused'])(
        'keeps evidence unchanged through %s and recovers on the next healthy sweep', async reason => {
            const world = Fixture();
            const service = await capture(world);
            const row = () => world.provider.Rows('MJ: Artifact Renditions')[0];
            const original = { ...row() };
            if (reason === 'query failure') world.permissions.mockRejectedValueOnce(new Error('Unavailable'));
            if (reason === 'ECONNRESET') world.refresh.mockRejectedValueOnce(new Error('ECONNRESET'));
            if (reason === 'scan timeout') world.provider.Options.FailRunViewOn = ['MJ: Artifact Renditions'];
            if (reason === 'source timeout') world.provider.Options.FailRunViewOn = ['MJ: Artifacts'];
            if (reason === 'policy lookup') world.provider.Options.FailRunViewOn = ['MJ: Artifact Versions'];
            if (reason === 'widget registry') world.provider.Options.FailRunViewOn = ['MJ: Page Widget Types'];
            if (reason === 'invalid spec') world.version.SpecJSON = '{}';
            if (reason === 'page paused') world.page.Status = 'Paused';
            const totals = await service.SweepAndRefreshActiveSnapshots(world.provider, new Date(NOW.getTime() + 300_000));
            expect(totals).toEqual({ Withdrawn: 0, Refreshed: 0, Authorized: 0, ReapprovalRequired: 0, Failed: reason === 'page paused' ? 0 : 1 });
            expect(row()).toEqual(original);
            expect(world.provider.WriteLog).toHaveLength(1);
            world.version.SpecJSON = JSON.stringify(world.spec);
            world.page.Status = 'Published';
            world.provider.Options.FailRunViewOn = [];
            expect((await service.SweepAndRefreshActiveSnapshots(world.provider, new Date(NOW.getTime() + 660_000))).Authorized).toBe(1);
            expect(row().EvidenceJSON).not.toBe(original.EvidenceJSON);
        });
    it('reuses fresh evidence when the same publisher immediately approves the same draft', async () => {
        const world = Fixture();
        const service = new ArtifactSnapshotService(world.signer);
        const draft = await world.draft();
        await service.CapturePageVersionSnapshots(world.provider, draft, world.spec, world.publisher, { Now: NOW });
        const digest = world.provider.Rows('MJ: Artifact Renditions')[0].InputDigest;
        await service.CapturePageVersionSnapshots(world.provider, draft, world.spec, world.publisher, { Now: new Date(NOW.getTime() + 1000) });
        expect(world.provider.Rows('MJ: Artifact Renditions')).toHaveLength(1);
        expect(world.provider.Rows('MJ: Artifact Renditions')[0].InputDigest).toBe(digest);
        expect(world.provider.WriteLog).toHaveLength(1);
    });
    it('refuses a late refresh after the original evidence was withdrawn', async () => {
        const world = Fixture();
        const row = world.store();
        const store = await ArtifactSnapshotStore.ForProvider(world.provider);
        const prior = String(row.InputDigest);
        await store.WithdrawSnapshot(VERSION, BLOCK, prior);
        await expect(store.Save(world.signer.Sign(world.payload), prior)).rejects.toThrow('Stale refresh');
        const withdrawn = await store.Load(VERSION, BLOCK);
        expect(withdrawn?.Status).toBe('Cancelled');
        expect(withdrawn?.EvidenceJSON).toBeNull();
    });
    it('blocks restricted public capture before storing evidence', async () => {
        const world = Fixture();
        restrict(world);
        await expect(capture(world)).rejects.toThrow();
        expect(world.provider.Rows('MJ: Artifact Renditions')).toHaveLength(1);
    });
    it.each(['System', 'Owner', 'Anonymous', 'Magic Link'])('refuses %s identities', async type => {
        const world = Fixture();
        world.publisher.Type = type;
        if (type === 'Anonymous') world.publisher.IsMagicLinkAnonymous = true;
        if (type === 'Magic Link') world.publisher.MagicLinkScope = { ResourceType: 'Artifacts', ResourceID: ARTIFACT };
        expect(() => AssertPublishingIdentity(world.publisher, PUBLISHER)).toThrow();
        await expect(ResolveSnapshotPublisher(world.provider, PUBLISHER)).rejects.toThrow();
    });
    it('executes typed draft capture only for the reviewed specification', async () => {
        const world = Fixture();
        await world.draft();
        const operation = new CapturePageArtifactSnapshotsServerOperation();
        const context = { provider: world.provider, user: world.publisher, emitProgress: () => undefined };
        const input = { PageID: PAGE, PageVersionID: VERSION, ExpectedSpecDigest: SnapshotDigest(world.spec) };
        expect((await operation.ExecuteServer({ ...input, ExpectedSpecDigest: '0'.repeat(64) }, context)).Success).toBe(false);
        const result = await operation.ExecuteServer(input, context);
        expect(result.Success, result.ErrorMessage).toBe(true);
        expect(result.Output?.CapturedBlockIDs).toEqual([BLOCK]);
    });
    it.each(['New', 'Existing'] as const)('resumes a failed %s page capture and replays a lost response without a duplicate block', async kind => {
        const world = Fixture();
        const operation = new PublishArtifactToPageServerOperation();
        const context = { provider: world.provider, user: world.publisher, emitProgress: () => undefined };
        const input = {
            RequestID: RENDITION, ArtifactID: ARTIFACT, VersionID: PIN,
            Destination: kind === 'New' ? { Kind: kind, Name: 'Review', Slug: 'review' } : { Kind: kind, PageID: PAGE },
            Audience: 'Both' as const, PublishImmediately: true
        };
        vi.spyOn(ArtifactSnapshotService.prototype, 'CapturePageVersionSnapshots').mockRejectedValueOnce(new Error('Capture interrupted'));
        expect((await operation.ExecuteServer(input, context)).Success).toBe(false);
        const retry = await operation.ExecuteServer(input, context);
        expect(retry.Success, retry.ErrorMessage).toBe(true);
        const replay = await operation.ExecuteServer(input, context);
        expect(replay.Success, replay.ErrorMessage).toBe(true);
        expect(replay.Output).toEqual(retry.Output);
        expect(world.provider.Rows('MJ: Page Versions')).toHaveLength(2);
        const published = world.provider.Rows('MJ: Page Versions')[1];
        expect(JSON.parse(String(published.SpecJSON)).Blocks).toHaveLength(kind === 'New' ? 1 : 2);
        if (kind === 'New') expect((await operation.ExecuteServer({ ...input, RequestID: PAGE }, context)).Success).toBe(false);
    });
    it('idempotently publishes with a SQL Server sequential publisher ID', async () => {
        const world = Fixture('E0EFC5E2-C8A8-EF11-88CF-002248306D26');
        const operation = new PublishArtifactToPageServerOperation();
        const context = { provider: world.provider, user: world.publisher, emitProgress: () => undefined };
        const input = { RequestID: RENDITION, ArtifactID: ARTIFACT, VersionID: PIN,
            Destination: { Kind: 'New' as const, Name: 'Review', Slug: 'review' }, Audience: 'Public' as const, PublishImmediately: true };
        const first = await operation.ExecuteServer(input, context);
        expect(first.Success, first.ErrorMessage).toBe(true);
        expect((await operation.ExecuteServer(input, context)).Output).toEqual(first.Output);
        expect(world.provider.Rows('MJ: Page Versions')).toHaveLength(2);
    });
    it('publishes a new page through the normal action and pins its artifact version', async () => {
        const world = Fixture();
        const result = await new PublishArtifactToPageServerOperation().ExecuteServer({
            ArtifactID: ARTIFACT, VersionID: PIN, Destination: { Kind: 'New', Name: 'Review', Slug: 'review' },
            Audience: 'Both', PublishImmediately: true
        }, { provider: world.provider, user: world.publisher, emitProgress: () => undefined });
        expect(result.Success, result.ErrorMessage).toBe(true);
        expect(result.Output?.PublicURL).toContain(ApiRoute('/pages/review'));
        expect(world.provider.Rows('MJ: Pages')[1].Status).toBe('Published');
        expect(world.provider.Rows('MJ: Artifact Renditions')[0].SourceArtifactVersionID).toBe(PIN);
    });
});
