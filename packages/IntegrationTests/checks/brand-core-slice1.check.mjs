import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { BRAND_CORE_WORLD, countSeededBrandCoreWorldRecords } from '../world/brand-core-world.mjs';
import { EntityInfo, RunView, SetProvider, UserInfo } from '../../MJCore/dist/index.js';
import { UserCache } from '../../GenericDatabaseProvider/dist/index.js';
import { PostgreSQLDataProvider, PostgreSQLProviderConfigData } from '../../PostgreSQLDataProvider/dist/index.js';
import { SQLServerDataProvider, SQLServerProviderConfigData } from '../../SQLServerDataProvider/dist/index.js';
import {
    BrandKitEngine,
    CanonGraphEngine,
    GraphEngine,
    LoadBrandKitThemeSync,
} from '../../MJCoreEntities/dist/index.js';
import { ThemeEngine } from '../../ThemeEngine/dist/index.js';
import { CommunicationEngineBase } from '../../Communication/base-types/dist/index.js';
import { CommunicationSendService } from '../../Communication/engine/dist/index.js';

const require = createRequire(import.meta.url);

export function buildWorldEntityInfos() {
    const { entities, roles } = BRAND_CORE_WORLD;
    const editorRole = roles[0];
    const restrictedRole = roles[1];
    const makeEntity = (id, name, nameField = 'Name') =>
        new EntityInfo({
            ID: id,
            Name: name,
            DisplayName: name,
            Status: 'Active',
            EntityFields: [
                { ID: `${id}-pk`, EntityID: id, Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', ReadOnly: false, AllowUpdateAPI: true },
                { ID: `${id}-name`, EntityID: id, Name: nameField, IsPrimaryKey: false, IsNameField: true, Type: 'nvarchar', ReadOnly: false, AllowUpdateAPI: true },
            ],
            EntityPermissions: [
                {
                    ID: `${id}-perm-editor`,
                    EntityID: id,
                    RoleID: editorRole.ID,
                    RoleName: editorRole.Name,
                    CanRead: true,
                    CanCreate: true,
                    CanUpdate: true,
                    CanDelete: false,
                },
                {
                    ID: `${id}-perm-restricted`,
                    EntityID: id,
                    RoleID: restrictedRole.ID,
                    RoleName: restrictedRole.Name,
                    CanRead: true,
                    CanCreate: false,
                    CanUpdate: false,
                    CanDelete: false,
                },
            ],
        });

    return [
        makeEntity(entities.Brands, 'MJ: Brands'),
        makeEntity(entities.BrandKits, 'MJ: Brand Kits'),
        makeEntity(entities.BrandKitAssets, 'MJ: Brand Kit Assets'),
        makeEntity(entities.BrandKitVersions, 'MJ: Brand Kit Versions'),
        makeEntity(entities.Graphs, 'MJ: Graphs'),
        makeEntity(entities.GraphTypes, 'MJ: Graph Types'),
        makeEntity(entities.GraphPermissions, 'MJ: Graph Permissions', 'ID'),
        makeEntity(entities.CommunicationSenders, 'MJ: Communication Senders'),
        makeEntity(entities.CommunicationSenderTypes, 'MJ: Communication Sender Types'),
        makeEntity(entities.Themes, 'MJ: Themes'),
    ];
}

export async function runBrandCoreSlice1Check(provider) {
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);

    const editorSpec = BRAND_CORE_WORLD.users[0];
    const restrictedSpec = BRAND_CORE_WORLD.users[1];
    const editorUser = new UserInfo(null, {
        ID: editorSpec.ID,
        Name: editorSpec.Name,
        Email: editorSpec.Email,
        Type: editorSpec.Type,
        IsActive: true,
        UserRoles: editorSpec.Roles.map((r) => ({ UserID: editorSpec.ID, RoleID: r.RoleID, Role: r.Role })),
    });
    const restrictedUser = new UserInfo(null, {
        ID: restrictedSpec.ID,
        Name: restrictedSpec.Name,
        Email: restrictedSpec.Email,
        Type: restrictedSpec.Type,
        IsActive: true,
        UserRoles: restrictedSpec.Roles.map((r) => ({ UserID: restrictedSpec.ID, RoleID: r.RoleID, Role: r.Role })),
    });

    // 1. Configure engines against the real seeded provider
    LoadBrandKitThemeSync();
    await BrandKitEngine.Instance.Config(true, editorUser, provider);
    await GraphEngine.Instance.Config(true, editorUser, provider);
    await CommunicationEngineBase.Instance.Config(true, editorUser, provider);

    assert.equal(BrandKitEngine.Instance.Brands.length, BRAND_CORE_WORLD.brands.length);
    assert.equal(BrandKitEngine.Instance.BrandKits.length, BRAND_CORE_WORLD.brandKits.length);
    assert.equal(BrandKitEngine.Instance.BrandKitAssets.length, BRAND_CORE_WORLD.brandKitAssets.length);
    assert.equal(BrandKitEngine.Instance.BrandKitVersions.length, BRAND_CORE_WORLD.brandKitVersions.length);
    recordAssertion('brand-kit-engine-multi-entity-cache-loaded');

    // 2. Verify initial ResolveBrandKit (v1) and Video Studio TTS Voice vs EditorialVoice parity
    const meridianKitId = BRAND_CORE_WORLD.brandKits[0].ID;
    const v1Id = BRAND_CORE_WORLD.brandKitVersions[0].ID;
    const v1Resolved = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: meridianKitId });
    assert.ok(v1Resolved);
    assert.equal(v1Resolved.VersionNumber, 1);
    assert.equal(v1Resolved.IsPinnedVersion, false);
    assert.equal(v1Resolved.Voice?.VoiceID, 'meridian-tts-v1');
    assert.deepEqual(v1Resolved.EditorialVoice?.ToneTraits, ['Grounded', 'Analytical']);
    recordAssertion('initial-follow-latest-and-voice-separation');

    // 3. Mutate live BrandKit and call PublishBrandKitVersion to cut v2 atomically
    const liveKit = await provider.GetEntityObject('MJ: Brand Kits', editorUser);
    assert.equal(await liveKit.Load(meridianKitId), true);
    liveKit.Style = JSON.stringify({
        Palette: [
            { Name: 'Primary', Value: '#0F172A' },
            { Name: 'Accent', Value: '#10B981' },
        ],
        Typography: [
            { Role: 'Body', FontFamily: 'DM Sans, sans-serif' },
            { Role: 'Headline', FontFamily: 'Playfair Display, serif' },
        ],
    });
    liveKit.Configuration = JSON.stringify({
        EditorialVoice: {
            ToneTraits: ['Confident', 'Concise'],
            BannedPhrases: ['guaranteed return', 'zero risk'],
        },
        WebTokens: {
            BorderRadiusPx: 12,
            ButtonStyle: 'pill',
            Density: 'spacious',
        },
    });
    assert.equal(await liveKit.Save(), true);

    const publishResult = await BrandKitEngine.Instance.PublishBrandKitVersion({
        brandKitId: meridianKitId,
        changeSummary: 'Meridian Q4 brand refresh',
        publishedByUser: editorUser,
        provider,
    });
    assert.equal(publishResult.Success, true);
    assert.ok(publishResult.Version);
    assert.equal(publishResult.Version.VersionNumber, 2);
    assert.equal(publishResult.Version.Status, 'Published');
    assert.deepEqual(publishResult.SupersededVersionIDs, [v1Id]);
    recordAssertion('publish-brand-kit-version-supersedes-v1');

    // 4. Verify follow-latest sees v2 while pinned v1 remains immutable
    const latestAfterPublish = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: meridianKitId });
    assert.ok(latestAfterPublish);
    assert.equal(latestAfterPublish.VersionNumber, 2);
    assert.equal(latestAfterPublish.IsPinnedVersion, false);
    assert.equal(latestAfterPublish.Style?.Palette[0].Value, '#0F172A');
    assert.deepEqual(latestAfterPublish.EditorialVoice?.ToneTraits, ['Confident', 'Concise']);
    assert.equal(latestAfterPublish.Voice?.VoiceID, 'meridian-tts-v1');
    assert.equal(latestAfterPublish.WebTokens?.BorderRadiusPx, 12);

    const pinnedV1 = await BrandKitEngine.Instance.ResolveBrandKit({
        brandKitId: meridianKitId,
        brandKitVersionId: v1Id,
    });
    assert.ok(pinnedV1);
    assert.equal(pinnedV1.IsPinnedVersion, true);
    assert.equal(pinnedV1.VersionNumber, 1);
    assert.equal(pinnedV1.Style?.Palette[0].Value, '#1D4ED8');
    assert.deepEqual(pinnedV1.EditorialVoice?.ToneTraits, ['Grounded', 'Analytical']);
    assert.equal(pinnedV1.WebTokens?.BorderRadiusPx, 8);
    recordAssertion('pin-vs-follow-latest-immutability-verified');

    // 5. Verify ThemeEngine sync for BrandKit-linked vs standalone Theme
    const syncedTheme = await ThemeEngine.ResolveThemeWithBrandKit(BRAND_CORE_WORLD.themes[0]);
    assert.equal(syncedTheme.brandKitOverrides['--mj-brand-primary'], '#0f172a');
    assert.equal(syncedTheme.brandKitOverrides['--mj-brand-accent'], '#10b981');
    assert.equal(syncedTheme.brandKitOverrides['--mj-radius-md'], '12px');
    assert.equal(syncedTheme.brandKitOverrides['--mj-radius-control'], '9999px');
    assert.equal(syncedTheme.brandKitOverrides['--mj-control-height-md'], '48px');
    assert.equal(syncedTheme.brandKitOverrides['--mj-font-family'], 'DM Sans, sans-serif');
    assert.ok(syncedTheme.overlayCss.includes('--mj-brand-primary: #0f172a;'));

    const standaloneTheme = await ThemeEngine.ResolveThemeWithBrandKit(BRAND_CORE_WORLD.themes[1]);
    assert.equal(standaloneTheme.brandKit, null);
    assert.deepEqual(standaloneTheme.brandKitOverrides, {});
    assert.equal(standaloneTheme.overrides['--mj-border-focus'], '#0f766e');
    recordAssertion('theme-engine-brand-kit-sync-and-standalone-safe');

    // 6. Verify CommunicationSender BrandKit inheritance (parent + inheriting child + overriding child)
    const commSendService = new CommunicationSendService();
    const inheritingSenderCtx = await commSendService.ResolveSenderTemplateContext(
        BRAND_CORE_WORLD.senders[2].ID,
        editorUser,
    );
    assert.equal(inheritingSenderCtx['ComplianceEntity'], 'Meridian Financial Group LLC');
    assert.equal(inheritingSenderCtx['CampaignTag'], 'quarterly-digest');
    assert.equal(inheritingSenderCtx['PrimaryColor'], '#0F172A');
    assert.deepEqual(inheritingSenderCtx['EditorialVoice'], {
        ToneTraits: ['Confident', 'Concise'],
        BannedPhrases: ['guaranteed return', 'zero risk'],
    });
    assert.equal(inheritingSenderCtx['WebTokens'].BorderRadiusPx, 12);

    const summitChildCtx = await commSendService.ResolveSenderTemplateContext(
        BRAND_CORE_WORLD.senders[1].ID,
        editorUser,
    );
    assert.equal(summitChildCtx['EventCode'], 'SUMMIT-2026');
    assert.equal(summitChildCtx['PrimaryColor'], '#7C3AED');
    assert.equal(summitChildCtx['WebTokens'].ButtonStyle, 'pill');
    recordAssertion('communication-sender-brand-kit-inheritance-verified');

    // 7. Verify CanonGraphEngine polymorphic scope lookups + Read permission filtering
    const summitBrandId = BRAND_CORE_WORLD.brands[1].ID;
    const directBrandGraphs = await CanonGraphEngine.Instance.GetGraphsForBrand(summitBrandId, editorUser, {
        Provider: provider,
    });
    assert.deepEqual(
        directBrandGraphs.map((g) => g.Name),
        ['Meridian Summit Brand Canon'],
    );

    const hierarchyGraphs = await CanonGraphEngine.Instance.GetGraphsForBrand(summitBrandId, editorUser, {
        Provider: provider,
        IncludeParentBrands: true,
        IncludeOrgWide: true,
    });
    assert.deepEqual(
        hierarchyGraphs.map((g) => g.Name),
        ['Meridian Corp Brand Canon', 'Meridian Summit Brand Canon', 'Org Global Canon'],
    );

    const restrictedHierarchyGraphs = await CanonGraphEngine.Instance.GetGraphsForBrand(summitBrandId, restrictedUser, {
        Provider: provider,
        IncludeParentBrands: true,
        IncludeOrgWide: true,
    });
    assert.deepEqual(
        restrictedHierarchyGraphs.map((g) => g.Name),
        ['Meridian Summit Brand Canon'],
    );
    recordAssertion('canon-graph-polymorphic-brand-scoping-and-permissions');

    return {
        check: 'brand-core-slice1',
        passed: true,
        seedRecordCount: countSeededBrandCoreWorldRecords(),
        assertionsPassed: assertions.length,
        assertions,
    };
}

async function createRealPlatformProvider() {
    const platform = (process.env.DB_PLATFORM ?? 'sqlserver').trim().toLowerCase();
    const host = process.env.DB_HOST ?? process.env.PG_HOST ?? 'localhost';
    const port = Number(process.env.DB_PORT ?? process.env.PG_PORT ?? (platform === 'postgresql' ? 5432 : 1433));
    const database = process.env.DB_DATABASE ?? process.env.PG_DATABASE ?? '';
    const user = process.env.DB_USERNAME ?? process.env.PG_USERNAME ?? (platform === 'postgresql' ? 'mj_admin' : 'sa');
    const password = process.env.DB_PASSWORD ?? process.env.PG_PASSWORD ?? '';
    const coreSchema = process.env.MJ_CORE_SCHEMA ?? '__mj';

    if (platform === 'postgresql') {
        const cfg = new PostgreSQLProviderConfigData(
            { Host: host, Port: port, Database: database, User: user, Password: password },
            coreSchema,
            30,
            undefined,
            undefined,
            false,
        );
        const provider = new PostgreSQLDataProvider();
        const configured = await provider.Config(cfg);
        assert.equal(configured, true, 'PostgreSQLDataProvider.Config must succeed');
        return {
            platform,
            provider,
            async close() {
                if (typeof provider.Dispose === 'function') {
                    await provider.Dispose();
                } else if (typeof provider.Close === 'function') {
                    await provider.Close();
                } else if (provider.Pool && typeof provider.Pool.end === 'function') {
                    await provider.Pool.end();
                }
            },
        };
    }

    const mssql = require('../../SQLServerDataProvider/node_modules/mssql');
    const pool = await new mssql.ConnectionPool({
        server: host,
        port,
        database,
        user,
        password,
        options: {
            encrypt: false,
            trustServerCertificate: true,
        },
    }).connect();
    const cfg = new SQLServerProviderConfigData(pool, coreSchema, 0, undefined, undefined, false);
    const provider = new SQLServerDataProvider();
    await provider.Config(cfg);
    return {
        platform: 'sqlserver',
        provider,
        async close() {
            await pool.close();
        },
    };
}

/**
 * Real SQL Server / PostgreSQL dual-database integration check covering BrandKit publication,
 * failed-write transaction rollback & version-pointer consistency, scoped graph queries
 * (mixed-case UUIDs + case-distinct text keys + caller/audience permissions), and
 * caller-specific sender template context reads.
 */
export async function runBrandCoreSlice1DbCheck(providerOverride = null) {
    const conn = providerOverride
        ? { platform: providerOverride.PlatformKey ?? 'custom', provider: providerOverride, close: async () => {} }
        : await createRealPlatformProvider();
    const { provider, platform } = conn;
    const assertions = [];
    const recordAssertion = (name) => assertions.push(name);
    const createdRecords = [];

    try {
        SetProvider(provider);
        if (!providerOverride) {
            await UserCache.Instance.Refresh(provider);
        }

        const systemUser =
            UserCache.Instance?.Users?.find((u) => u.IsActive && u.Type?.trim().toLowerCase() === 'owner') ??
            UserCache.Instance?.Users?.find((u) => u.IsActive) ??
            provider.CurrentUser;
        assert.ok(systemUser, 'Active Owner/System User must exist for DB integration test');

        const restrictedUser = new UserInfo(null, {
            ID: randomUUID(),
            Name: 'Brand Core Restricted Checker',
            Email: `restricted-${randomUUID().slice(0, 8)}@example.org`,
            Type: 'User',
            IsActive: true,
            UserRoles: [],
        });

        const tag = randomUUID().slice(0, 8);
        const trackCleanup = (entityName, id) => {
            if (id) createdRecords.push({ entityName, id });
        };

        // 1. Seed Brand and BrandKit in real DB via BaseEntity
        const brand = await provider.GetEntityObject('MJ: Brands', systemUser);
        brand.NewRecord();
        brand.Name = `Integration Brand ${tag}`;
        brand.Slug = `integration-brand-${tag}`;
        brand.Status = 'Active';
        assert.equal(await brand.Save(), true, `Failed saving Brand: ${brand.LatestResult?.CompleteMessage}`);
        trackCleanup('MJ: Brands', brand.ID);

        const kit = await provider.GetEntityObject('MJ: Brand Kits', systemUser);
        kit.NewRecord();
        kit.Name = `Integration Kit ${tag}`;
        kit.BrandID = brand.ID;
        kit.IsDefault = false;
        kit.Status = 'Active';
        kit.Style = JSON.stringify({
            Palette: [
                { Name: 'Primary', Value: '#0F172A' },
                { Name: 'Accent', Value: '#06B6D4' },
            ],
            Typography: [],
        });
        kit.GenerationPolicy = JSON.stringify({
            AllowGeneratedImages: true,
            AllowGeneratedVideo: false,
            AllowSyntheticPeople: false,
            AvoidSubjects: [],
        });
        kit.NeverInvent = JSON.stringify(['Never fabricate citations']);
        kit.Configuration = JSON.stringify({
            EditorialVoice: { ToneTraits: ['Precise'], VoiceDescription: 'Integration voice' },
            WebTokens: { BorderRadiusPx: 8, ButtonStyle: 'rounded', Density: 'comfortable' },
        });
        assert.equal(await kit.Save(), true, `Failed saving BrandKit: ${kit.LatestResult?.CompleteMessage}`);
        trackCleanup('MJ: Brand Kits', kit.ID);

        await BrandKitEngine.Instance.Config(true, systemUser, provider);

        // 2. Publish v1 & v2 atomically through real DB provider TransactionGroup
        const pub1 = await BrandKitEngine.Instance.PublishBrandKitVersion({
            brandKitId: kit.ID,
            changeSummary: 'v1.0.0',
            publishedByUser: systemUser,
            provider,
        });
        assert.equal(pub1.Success, true, pub1.ErrorMessage);
        trackCleanup('MJ: Brand Kit Versions', pub1.Version.ID);

        const kitForUpdate = await provider.GetEntityObject('MJ: Brand Kits', systemUser);
        assert.equal(await kitForUpdate.Load(kit.ID), true);
        kitForUpdate.Style = JSON.stringify({
            Palette: [
                { Name: 'Primary', Value: '#1D4ED8' },
                { Name: 'Accent', Value: '#10B981' },
            ],
            Typography: [],
        });
        kitForUpdate.GenerationPolicy = JSON.stringify({
            AllowGeneratedImages: true,
            AllowGeneratedVideo: true,
            AllowSyntheticPeople: false,
            AvoidSubjects: [],
        });
        kitForUpdate.NeverInvent = JSON.stringify(['Never fabricate citations']);
        kitForUpdate.Configuration = JSON.stringify({
            EditorialVoice: { ToneTraits: ['Executive'], VoiceDescription: 'Updated voice' },
            WebTokens: { BorderRadiusPx: 12, ButtonStyle: 'pill', Density: 'spacious' },
        });
        assert.equal(await kitForUpdate.Save(), true);

        const pub2 = await BrandKitEngine.Instance.PublishBrandKitVersion({
            brandKitId: kit.ID,
            changeSummary: 'v2.0.0',
            publishedByUser: systemUser,
            provider,
        });
        assert.equal(pub2.Success, true, pub2.ErrorMessage);
        trackCleanup('MJ: Brand Kit Versions', pub2.Version.ID);

        const resolvedV2 = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: kit.ID });
        assert.ok(resolvedV2);
        assert.equal(resolvedV2.Style?.Palette?.[0]?.Value, '#1D4ED8');
        assert.equal(resolvedV2.GenerationPolicy.AllowGeneratedVideo, true);
        assert.deepEqual(resolvedV2.NeverInvent, ['Never fabricate citations']);
        assert.deepEqual(resolvedV2.EditorialVoice?.ToneTraits, ['Executive']);
        assert.equal(resolvedV2.WebTokens?.BorderRadiusPx, 12);

        const rv = RunView.FromMetadataProvider(provider);
        const versionsCheck = await rv.RunView(
            {
                EntityName: 'MJ: Brand Kit Versions',
                ExtraFilter: `BrandKitID='${kit.ID}'`,
                OrderBy: 'VersionNumber ASC',
                ResultType: 'simple',
            },
            systemUser,
        );
        assert.equal(versionsCheck.Success, true);
        assert.equal(versionsCheck.Results.length, 2);
        assert.equal(versionsCheck.Results[0].Status, 'Superseded');
        assert.equal(versionsCheck.Results[1].Status, 'Published');

        const kitCheck = await rv.RunView(
            {
                EntityName: 'MJ: Brand Kits',
                ExtraFilter: `ID='${kit.ID}'`,
                ResultType: 'simple',
            },
            systemUser,
        );
        assert.equal(kitCheck.Success, true);
        assert.equal(kitCheck.Results[0].CurrentPublishedVersionID.toLowerCase(), pub2.Version.ID.toLowerCase());
        recordAssertion('db-publish-v1-v2-atomic-and-pointer-consistent');

        // 3. Failed PublishBrandKitVersion writes keep DB version pointer intact on pub2 and persist no partial v3
        const deniedMissingPrincipal = await BrandKitEngine.Instance.PublishBrandKitVersion({
            brandKitId: kit.ID,
            provider,
        });
        assert.equal(deniedMissingPrincipal.Success, false);

        const nonexistentPublisher = new UserInfo(null, {
            ID: randomUUID(),
            Name: 'Missing DB Publisher',
            Email: `missing-publisher-${tag}@example.org`,
            Type: systemUser.Type,
            IsActive: true,
            UserRoles: systemUser.UserRoles,
        });
        const failedRealPublish = await BrandKitEngine.Instance.PublishBrandKitVersion({
            brandKitId: kit.ID,
            changeSummary: 'Should roll back on FK violation',
            publishedByUser: nonexistentPublisher,
            provider,
        });
        assert.equal(failedRealPublish.Success, false, 'PublishBrandKitVersion with invalid PublishedByUserID FK must fail and roll back');

        const afterFailedVersions = await rv.RunView(
            {
                EntityName: 'MJ: Brand Kit Versions',
                ExtraFilter: `BrandKitID='${kit.ID}'`,
                OrderBy: 'VersionNumber ASC',
                ResultType: 'simple',
            },
            systemUser,
        );
        assert.equal(afterFailedVersions.Success, true);
        assert.equal(afterFailedVersions.Results.length, 2);
        assert.equal(afterFailedVersions.Results[0].Status, 'Superseded');
        assert.equal(afterFailedVersions.Results[1].Status, 'Published');
        const afterFailedKit = await rv.RunView(
            {
                EntityName: 'MJ: Brand Kits',
                ExtraFilter: `ID='${kit.ID}'`,
                ResultType: 'simple',
            },
            systemUser,
        );
        assert.equal(afterFailedKit.Success, true);
        assert.equal(afterFailedKit.Results[0].CurrentPublishedVersionID.toLowerCase(), pub2.Version.ID.toLowerCase());
        const resolvedAfterFailedPublish = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: kit.ID });
        assert.equal(resolvedAfterFailedPublish?.VersionNumber, 2);
        assert.equal(resolvedAfterFailedPublish?.BrandKitVersion?.ID.toLowerCase(), pub2.Version.ID.toLowerCase());
        recordAssertion('db-failed-publish-preserves-version-pointer');

        // 4. Draft rejection & pin-vs-follow-latest against DB-loaded cache
        const draftVersion = await provider.GetEntityObject('MJ: Brand Kit Versions', systemUser);
        draftVersion.NewRecord();
        draftVersion.BrandKitID = kit.ID;
        draftVersion.VersionNumber = 3;
        draftVersion.Status = 'Draft';
        draftVersion.Configuration = JSON.stringify({
            Style: JSON.parse(kitForUpdate.Style),
            EditorialVoice: { ToneTraits: ['Draft'] },
            WebTokens: { BorderRadiusPx: 4, ButtonStyle: 'square', Density: 'compact' },
        });
        assert.equal(await draftVersion.Save(), true);
        trackCleanup('MJ: Brand Kit Versions', draftVersion.ID);

        await BrandKitEngine.Instance.Config(true, systemUser, provider);
        assert.equal(await BrandKitEngine.Instance.ResolveBrandKit({ brandKitVersionId: draftVersion.ID }), null);
        const pinned = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitVersionId: pub1.Version.ID });
        const latest = await BrandKitEngine.Instance.ResolveBrandKit({ brandKitId: kit.ID });
        assert.equal(pinned?.VersionNumber, 1);
        assert.equal(latest?.VersionNumber, 2);
        recordAssertion('db-draft-pin-rejected-and-pin-vs-follow-latest-consistent');

        // 5. Scoped graph queries: mixed-case stored UUID + case-distinct text keys + permission checks
        const graphTypeRes = await rv.RunView(
            {
                EntityName: 'MJ: Graph Types',
                ExtraFilter: 'IsCanon=1',
                MaxRows: 1,
                ResultType: 'simple',
            },
            systemUser,
        );
        assert.equal(graphTypeRes.Success, true, graphTypeRes.ErrorMessage);
        let canonTypeId = graphTypeRes.Results[0]?.ID;
        if (!canonTypeId) {
            const seededGraphType = await provider.GetEntityObject('MJ: Graph Types', systemUser);
            seededGraphType.NewRecord();
            seededGraphType.Name = `Integration Canon Type ${tag}`;
            seededGraphType.IsCanon = true;
            seededGraphType.Rank = 100;
            seededGraphType.Status = 'Active';
            assert.equal(await seededGraphType.Save(), true, seededGraphType.LatestResult?.CompleteMessage);
            trackCleanup('MJ: Graph Types', seededGraphType.ID);
            canonTypeId = seededGraphType.ID;
        }
        assert.ok(canonTypeId, 'Canon Graph Type must exist or be seeded');

        const brandsEntityInfo = provider.EntityByName('MJ: Brands');
        assert.ok(brandsEntityInfo, 'MJ: Brands entity metadata must be loaded');
        const realBrandGraph = await provider.GetEntityObject('MJ: Graphs', systemUser);
        realBrandGraph.NewRecord();
        realBrandGraph.Name = `DB Direct Brand Graph ${tag}`;
        realBrandGraph.GraphTypeID = canonTypeId;
        realBrandGraph.LoadMode = 'Preload';
        realBrandGraph.Status = 'Active';
        realBrandGraph.ScopeEntityID = brandsEntityInfo.ID;
        realBrandGraph.ScopeRecordID = brand.ID.toUpperCase();
        assert.equal(await realBrandGraph.Save(), true, realBrandGraph.LatestResult?.CompleteMessage);
        trackCleanup('MJ: Graphs', realBrandGraph.ID);

        const mixedScopeUuid = `AaBbCcDd-1111-4222-8333-${tag}0001`.slice(0, 36);
        const brandGraph = await provider.GetEntityObject('MJ: Graphs', systemUser);
        brandGraph.NewRecord();
        brandGraph.Name = `DB Brand Scope Graph ${tag}`;
        brandGraph.GraphTypeID = canonTypeId;
        brandGraph.LoadMode = 'Preload';
        brandGraph.Status = 'Active';
        brandGraph.ScopeEntityID = brandsEntityInfo.ID;
        brandGraph.ScopeRecordID = mixedScopeUuid;
        assert.equal(await brandGraph.Save(), true, brandGraph.LatestResult?.CompleteMessage);
        trackCleanup('MJ: Graphs', brandGraph.ID);

        const textKeyGraph = await provider.GetEntityObject('MJ: Graphs', systemUser);
        textKeyGraph.NewRecord();
        textKeyGraph.Name = `DB Text Scope Graph Upper ${tag}`;
        textKeyGraph.GraphTypeID = canonTypeId;
        textKeyGraph.LoadMode = 'Preload';
        textKeyGraph.Status = 'Active';
        textKeyGraph.ScopeEntityID = brandsEntityInfo.ID;
        textKeyGraph.ScopeRecordID = `acct-ABC-${tag}`;
        assert.equal(await textKeyGraph.Save(), true, textKeyGraph.LatestResult?.CompleteMessage);
        trackCleanup('MJ: Graphs', textKeyGraph.ID);

        await GraphEngine.Instance.Config(true, systemUser, provider);
        const positiveBrandControl = await CanonGraphEngine.Instance.GetGraphsForBrand(brand.ID, systemUser, {
            Provider: provider,
        });
        assert.ok(
            positiveBrandControl.some((g) => g.ID.toLowerCase() === realBrandGraph.ID.toLowerCase()),
            'Authorized positive control must retrieve graph scoped to brand.ID',
        );

        const matchedMixed = await CanonGraphEngine.Instance.GetGraphsForScope(
            'MJ: Brands',
            mixedScopeUuid.toLowerCase(),
            systemUser,
            { Provider: provider },
        );
        assert.ok(matchedMixed.some((g) => g.ID.toLowerCase() === brandGraph.ID.toLowerCase()));

        const matchedTextUpper = await CanonGraphEngine.Instance.GetGraphsForScope(
            'MJ: Brands',
            `acct-ABC-${tag}`,
            systemUser,
            { Provider: provider },
        );
        assert.ok(matchedTextUpper.some((g) => g.ID.toLowerCase() === textKeyGraph.ID.toLowerCase()));

        const missedTextWrongCase = await CanonGraphEngine.Instance.GetGraphsForScope(
            'MJ: Brands',
            `acct-abc-${tag}`,
            systemUser,
            { Provider: provider },
        );
        assert.equal(missedTextWrongCase.some((g) => g.ID.toLowerCase() === textKeyGraph.ID.toLowerCase()), false);

        // Negative authorization assertions exercised against the SAME seeded scopes retrieved above
        assert.deepEqual(
            await CanonGraphEngine.Instance.GetGraphsForBrand(brand.ID, { Provider: provider }),
            [],
        );
        assert.deepEqual(
            await CanonGraphEngine.Instance.GetGraphsForBrand(brand.ID, restrictedUser, {
                Provider: provider,
                User: systemUser,
            }),
            [],
        );
        assert.deepEqual(
            await CanonGraphEngine.Instance.GetGraphsForBrand(brand.ID, restrictedUser, {
                Provider: provider,
            }),
            [],
        );
        assert.deepEqual(
            await CanonGraphEngine.Instance.GetGraphsForScope('MJ: Brands', mixedScopeUuid.toLowerCase(), {
                Provider: provider,
            }),
            [],
        );
        assert.deepEqual(
            await CanonGraphEngine.Instance.GetGraphsForScope('MJ: Brands', mixedScopeUuid.toLowerCase(), restrictedUser, {
                Provider: provider,
            }),
            [],
        );
        recordAssertion('db-scoped-graph-mixed-uuid-text-key-and-principal-guards');

        // 6. Caller-specific sender context reads on real provider
        const senderTypeRes = await rv.RunView(
            {
                EntityName: 'MJ: Communication Sender Types',
                ExtraFilter: "Status='Active'",
                MaxRows: 1,
                ResultType: 'simple',
            },
            systemUser,
        );
        assert.equal(senderTypeRes.Success, true, senderTypeRes.ErrorMessage);
        let senderTypeId = senderTypeRes.Results[0]?.ID;
        if (!senderTypeId) {
            const seededSenderType = await provider.GetEntityObject('MJ: Communication Sender Types', systemUser);
            seededSenderType.NewRecord();
            seededSenderType.Name = `Integration Sender Type ${tag}`;
            seededSenderType.Status = 'Active';
            assert.equal(await seededSenderType.Save(), true, seededSenderType.LatestResult?.CompleteMessage);
            trackCleanup('MJ: Communication Sender Types', seededSenderType.ID);
            senderTypeId = seededSenderType.ID;
        }
        assert.ok(senderTypeId, 'Active Communication Sender Type must exist or be seeded');

        await CommunicationEngineBase.Instance.Config(true, systemUser, provider);
        const sender = await provider.GetEntityObject('MJ: Communication Senders', systemUser);
        sender.NewRecord();
        sender.CommunicationSenderTypeID = senderTypeId;
        sender.Name = `DB Brand Sender ${tag}`;
        sender.BrandKitID = kit.ID;
        sender.Status = 'Active';
        sender.IsDefault = false;
        sender.TemplateContext = JSON.stringify({ EnvTag: tag });
        assert.equal(await sender.Save(), true, sender.LatestResult?.CompleteMessage);
        trackCleanup('MJ: Communication Senders', sender.ID);

        const sendService = new CommunicationSendService();
        const sysCtx = await sendService.ResolveSenderTemplateContext(sender.ID, systemUser);
        assert.equal(sysCtx['EnvTag'], tag);
        assert.equal(sysCtx['PrimaryColor'], '#1D4ED8');
        assert.equal(sysCtx['AccentColor'], '#10B981');
        assert.deepEqual(sysCtx['EditorialVoice'], { ToneTraits: ['Executive'], VoiceDescription: 'Updated voice' });
        assert.equal(sysCtx['WebTokens']?.BorderRadiusPx, 12);

        const restrictedCtx = await sendService.ResolveSenderTemplateContext(sender.ID, restrictedUser);
        assert.equal(restrictedCtx['PrimaryColor'], undefined);
        assert.equal(restrictedCtx['WebTokens'], undefined);
        recordAssertion('db-caller-specific-sender-context-verified');

        return {
            check: 'brand-core-slice1',
            platform,
            passed: true,
            assertionsPassed: assertions.length,
            assertions,
        };
    } finally {
        try {
            const cleanupUser =
                UserCache.Instance?.Users?.find((u) => u.IsActive && u.Type?.trim().toLowerCase() === 'owner') ??
                UserCache.Instance?.Users?.find((u) => u.IsActive) ??
                provider.CurrentUser;
            // Clear BrandKit.CurrentPublishedVersionID before deleting versions
            for (const rec of createdRecords) {
                if (rec.entityName === 'MJ: Brand Kits') {
                    const kit = await provider.GetEntityObject('MJ: Brand Kits', cleanupUser);
                    if (await kit.Load(rec.id)) {
                        kit.CurrentPublishedVersionID = null;
                        await kit.Save();
                    }
                }
            }
            for (let i = createdRecords.length - 1; i >= 0; i--) {
                const rec = createdRecords[i];
                const ent = await provider.GetEntityObject(rec.entityName, cleanupUser);
                if (await ent.Load(rec.id)) {
                    await ent.Delete();
                }
            }
        } catch {
            // best-effort test cleanup
        }
        await conn.close();
    }
}
