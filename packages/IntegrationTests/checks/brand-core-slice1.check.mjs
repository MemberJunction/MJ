import assert from 'node:assert/strict';
import { BRAND_CORE_WORLD, countSeededBrandCoreWorldRecords } from '../world/brand-core-world.mjs';
import { EntityInfo, UserInfo } from '../../MJCore/dist/index.js';
import {
    BrandKitEngine,
    CanonGraphEngine,
    GraphEngine,
    LoadBrandKitThemeSync,
} from '../../MJCoreEntities/dist/index.js';
import { ThemeEngine } from '../../ThemeEngine/dist/index.js';
import { CommunicationEngineBase } from '../../Communication/base-types/dist/index.js';
import { CommunicationSendService } from '../../Communication/engine/dist/index.js';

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
