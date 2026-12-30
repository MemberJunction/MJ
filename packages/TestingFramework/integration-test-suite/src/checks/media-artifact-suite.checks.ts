import 'reflect-metadata';
import { UserCache } from '@memberjunction/generic-database-provider';
/** IT260 exercises the MJ Media Artifact Suite (Image, Video, Audio, Renditions, Brand Kit, CRDT, Tools, Synthesis & Security) in memory with fictional ICF fixtures. */
import { MediaToolLibrary } from '@memberjunction/ai-agents';
import { BaseArtifactToolLibrary, type ArtifactToolArgs } from '@memberjunction/ai-core-plus';
import {
    ComputeMediaMasterTimeline,
    CreateAudioMediaProjectSpec,
    BuildMediaBeatStripItems,
    BuildTranscriptCuesFromMediaSpec,
    BuildTTSCatalogModelsFromRawRecords,
    ClampTTSSettingsForCapabilities,
    ComputeContainedImageRect,
    CreateStarterMediaProjectSpec,
    FormatTTSSelectionSummary,
    ParseWaveformPeaksJson,
    ParseWebVtt,
    ResolveEffectiveTTSSettings,
    ResolveMediaStudioRenderAction,
    ResolveMediaStudioStatus,
    CreateImageMediaProjectSpec,
    CreateVideoMediaProjectSpec,
    GenerateOrderKeySequence,
    MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS,
    ParseMediaProjectContent,
    ReassignNarrationLineBeat,
    RecomputeTimelineAnchorSeconds,
    ResolveMediaBrandKitPolicy,
    ValidateMediaCommentAnchor,
    ValidateMediaProjectSpec,
    ValidateMediaProjectYjsRoundTrip,
    VerifyThemeWcagAA,
    type MediaBrandKitCandidate,
} from '@memberjunction/artifacts-core';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import {
    ArtifactPermissionEngine,
    ArtifactSynthesisEngine,
    EvaluateDirectRestrictedRenditionEntitlement,
    ParseRenditionDataPolicy,
} from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry, type NamedCheck } from '@memberjunction/testing-integration';
import { ComputeNarrationStemDigest } from '@memberjunction/video-studio';
import {
    CompileScene,
    MediaProjectSpecToVideoGenerationSpec,
    ValidateVideoGenerationSpec,
    VideoGenerationSpecToMediaProjectSpec,
    type VideoGenerationSpec,
} from '@memberjunction/video-studio-core';

function icfProducer(): UserInfo {
    return new UserInfo(undefined, {
        ID: '3feea63a-a62c-41c8-95de-5279f90876ba',
        Name: 'Claire Dubois',
        Email: 'claire.dubois@icf.example',
        Type: 'User',
        UserRoles: [],
    });
}

async function checkMediaToolLibrary(): Promise<void> {
    const tools = MJGlobal.Instance.ClassFactory.CreateInstance<BaseArtifactToolLibrary>(
        BaseArtifactToolLibrary,
        'MediaToolLibrary',
    );
    if (!(tools instanceof MediaToolLibrary)) {
        throw new Error('ClassFactory did not resolve MediaToolLibrary');
    }

    const context = { contextUser: icfProducer(), agentName: 'Media Producer', isEditor: true };
    const spec = CreateVideoMediaProjectSpec(
        'proj-icf-vid-01',
        'ICF Q4 Artisan Dairy Outlook',
        {
            OneSentence: 'ICF artisan dairy yields climbed 14 percent across 14 partner cooperatives in Q4.',
            Audience: 'ICF Board and regional directors',
            Purpose: 'Confirm Q1 cooperative investment',
            TargetDurationTicks: 18000,
            Formats: ['16:9'],
            Language: 'en-US',
        },
    );
    let content = JSON.stringify(spec);

    const invoke = async (name: string, args: ArtifactToolArgs): Promise<Record<string, unknown>> => {
        const res = await tools.InvokeTool(name, args, content, context);
        if (!res.success || !res.data || typeof res.data !== 'object') {
            throw new Error(`MediaToolLibrary.${name} failed: ${res.errorMessage ?? 'unknown error'}`);
        }
        const data = res.data as Record<string, unknown>;
        if (typeof data['updatedContent'] === 'string') {
            content = data['updatedContent'];
        }
        return data;
    };

    const readResult = await invoke('get_media_project', {});
    AssertEqual((readResult['spec'] as { MediaKind?: string })?.MediaKind, 'video', 'get_media_project must report video MediaKind');

    await invoke('upsert_beat', { beatId: 'b1', label: 'Opening Hook', durationTicks: 4000 });
    await invoke('upsert_beat', { beatId: 'b2', label: 'Regional Results', durationTicks: 5000 });
    await invoke('upsert_beat', { beatId: 'b3', label: 'Closing Action', durationTicks: 4000 });
    await invoke('upsert_beat', { beatId: 'b2_mid', label: 'KPI Deep Dive', durationTicks: 4500, beforeBeatId: 'b3' });

    const badAnchor = await tools.InvokeTool(
        'upsert_beat',
        { beatId: 'b_bad', label: 'Bad', durationTicks: 3000, afterBeatId: 'does-not-exist' },
        content,
        context,
    );
    Assert(!badAnchor.success, 'upsert_beat must reject unknown afterBeatId anchors');

    await invoke('set_narration_line', {
        beatId: 'b1',
        lineId: 'l1',
        text: 'International Cheese Federation artisan yields climbed 14 percent this quarter.',
        durationTicks: 3500,
    });
    const parsed = ParseMediaProjectContent(content);
    Assert(parsed !== null && parsed.MediaKind === 'video', 'Updated video MediaProjectSpec must parse cleanly');
    const timeline = ComputeMediaMasterTimeline(parsed!);
    AssertEqual(
        timeline.Beats.map((b) => b.BeatID).join(','),
        'b1,b2,b2_mid,b3',
        'beforeBeatId:b3 must insert b2_mid directly between b2 and b3',
    );

    const validation = await invoke('validate_media_project', {});
    AssertEqual(validation['valid'], true, 'Edited video MediaProjectSpec must pass validate_media_project');

    const imgSpec = CreateImageMediaProjectSpec(
        'proj-icf-img-01',
        'ICF Summit Hero Poster',
        {
            Objective: 'Hero promotional poster for the ICF 2026 Annual Madison Summit',
            Audience: 'ICF members and artisan cheesemakers',
            Subject: 'Madison artisan cheese tasting pavilion at golden hour',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        },
    );
    imgSpec.Image.VariantsById['var-1'] = {
        VariantID: 'var-1',
        IterationID: 'iter-1',
        Label: 'Golden Hour Pavilion',
        FileID: '44444444-4444-4444-8444-444444444444',
        Format: 'png',
        Width: 1920,
        Height: 1080,
        IsSelected: true, IsPublished: false,
        CreatedAt: new Date().toISOString(),
    };
    content = JSON.stringify(imgSpec);
    await invoke('propose_image_iteration', {
        iterationId: 'iter-1',
        editMode: 'generate',
        prompt: 'Sunlit Madison artisan cheese tasting pavilion at golden hour, editorial photography',
    });
    await invoke('add_region_annotation', {
        annotationId: 'ann-1',
        variantId: 'var-1',
        label: 'Logo safe area',
        x: 0.08,
        y: 0.1,
        width: 0.25,
        height: 0.15,
    });
    const parsedImg = ParseMediaProjectContent(content);
    if (!parsedImg || parsedImg.MediaKind !== 'image') {
        throw new Error('Image Production spec must parse cleanly as image');
    }
    Assert(Boolean(parsedImg.Image.IterationsById['iter-1']), 'propose_image_iteration must record iter-1');
}

async function checkCrdtAnchorsAndBrandKit(): Promise<void> {
    const audioSpec = CreateAudioMediaProjectSpec(
        'proj-icf-aud-01',
        'ICF Weekly Market Briefing',
        {
            Objective: 'Weekly audio briefing covering artisan export metrics',
            Audience: 'ICF members and cooperative buyers',
            FormatStyle: 'briefing',
            Language: 'en-US',
        },
    );
    const [k1, k2] = GenerateOrderKeySequence(2);
    audioSpec.Audio.BeatsById['ch1'] = {
        BeatID: 'ch1',
        OrderKey: k1,
        Label: 'Opening Summary',
        DurationTicks: 5000,
        Purpose: 'Summarize Q4 market trends',
        OnScreenText: [],
        DataRefs: [],
        AssetRefs: [],
        LayoutNotes: { '16:9': 'Centered editorial split' },
    };
    audioSpec.Audio.BeatsById['ch2'] = {
        BeatID: 'ch2',
        OrderKey: k2,
        Label: 'Producer Spotlight',
        DurationTicks: 6000,
        Purpose: 'Highlight Alpine cooperatives',
        OnScreenText: [],
        DataRefs: [],
        AssetRefs: [],
        LayoutNotes: { '16:9': 'Centered editorial split' },
    };
    audioSpec.Audio.NarrationLinesById['line1'] = 'Welcome to the International Cheese Federation briefing.';
    audioSpec.Audio.LineMetaById['line1'] = {
        LineID: 'line1',
        BeatID: 'ch1',
        OrderKey: k1,
        DurationTicks: 4000,
    };

    const validation = ValidateMediaProjectSpec(audioSpec);
    Assert(validation.Valid, 'Audio spec should be valid: ' + validation.Errors.map((e) => e.Message).join('; '));

    const rt = ValidateMediaProjectYjsRoundTrip(audioSpec);
    Assert(rt.Written, 'Yjs round-trip failed: ' + rt.Errors.join('; '));

    const overCap = structuredClone(audioSpec);
    overCap.Audio.MaxDurationSeconds = MEDIA_DEFAULT_AUDIO_MAX_DURATION_SECONDS + 300;
    const overCapRes = ValidateMediaProjectSpec(overCap);
    Assert(!overCapRes.Valid, 'Audio MaxDurationSeconds > 900s must fail validation');

    const tlAnchor = RecomputeTimelineAnchorSeconds(audioSpec, {
        AnchorType: 'TimelineRange',
        BeatID: 'ch2',
        StartOffsetTicks: 500,
        EndOffsetTicks: 2500,
    });
    AssertEqual(tlAnchor.ComputedStartSec, 5.5, 'TimelineRange anchor must track ch2 start + offset');
    AssertEqual(tlAnchor.ComputedEndSec, 7.5, 'TimelineRange anchor must track ch2 end + offset');

    const imgAnchorValidation = ValidateMediaCommentAnchor({
        AnchorType: 'ImageRegion',
        VariantID: 'var-1',
        X: 0.1,
        Y: 0.2,
        Width: 0.3,
        Height: 0.25,
    });
    Assert(imgAnchorValidation.Valid, 'Valid normalized ImageRegion anchor must pass');

    const kitA: MediaBrandKitCandidate = {
        Status: 'Active',
        BrandKit: { ID: '11111111-1111-4111-8111-111111111111', Name: 'ICF Primary' },
    };
    const kitB: MediaBrandKitCandidate = {
        Status: 'Active',
        BrandKit: { ID: '22222222-2222-4222-8222-222222222222', Name: 'ICF Summit' },
    };
    const zeroRes = ResolveMediaBrandKitPolicy([]);
    AssertEqual(zeroRes.Mode, 'neutral-fallback', '0 active Brand Kits must use neutral-fallback');
    if (zeroRes.Mode === 'neutral-fallback') {
        Assert(VerifyThemeWcagAA(zeroRes.Theme).Passed, 'Neutral fallback theme must meet WCAG AA');
    }
    AssertEqual(ResolveMediaBrandKitPolicy([kitA]).Mode, 'auto-applied', '1 active Brand Kit must auto-apply');
    AssertEqual(ResolveMediaBrandKitPolicy([kitA, kitB]).Mode, 'selection-required', '>1 active Brand Kits must prompt selection');
    AssertEqual(ResolveMediaBrandKitPolicy([kitA, kitB], kitB.BrandKit.ID).Mode, 'pinned', 'Pinned Brand Kit must resolve as pinned');
}

async function checkVideoCompatSceneTemplatesAndStemCache(): Promise<void> {
    const legacySpec: VideoGenerationSpec = {
        SpecVersion: '1.0',
        Status: 'Storyboarded',
        Archetype: { Name: 'KPI Briefing' },
        Film: {
            OneSentence: 'ICF artisan cooperative exports rose 18 percent in Q4.',
            Audience: 'ICF Board',
            Purpose: 'Review Q4 export trajectory',
            DurationSeconds: 12,
            Formats: ['16:9'],
            Language: 'en-US',
        },
        Assets: { Approved: [], Required: [], Generate: [], NeverInvent: ['ICF logo'] },
        Style: {
            Palette: [
                { Name: 'background.primary', Value: '#0f172a', Usage: 'Stage background' },
                { Name: 'text.primary', Value: '#f8fafc', Usage: 'Headline' },
                { Name: 'accent.positive', Value: '#14b8a6', Usage: 'Positive metric' },
            ],
            Typography: [{ Role: 'Headline', FontFamily: 'Inter', Weight: 700, SizeByFormat: { '16:9': '64px' }, LineHeight: '1.1' }],
            Composition: 'Clean split editorial layout',
            Pacing: { AvgSecondsBetweenChanges: 6, HoldRules: 'Hold 3s', MinBeatDurationSeconds: 4, MaxBeatDurationSeconds: 10 },
            MotionRules: [{ ObjectClass: 'Headline', Easing: 'ease-out', DurationMs: 360, Notes: 'Fade up' }],
            Keep: ['High contrast'],
            Avoid: ['Clutter'],
            References: [],
        },
        StateList: ['S0', 'S1', 'S2'],
        Beats: [
            {
                Key: 'b1',
                Label: 'Opening',
                StartSeconds: 0,
                EndSeconds: 6,
                EntryState: 'S0',
                ExitState: 'S1',
                Purpose: 'Introduce Q4 surge',
                OnScreenText: ['Artisan Export Growth'],
                DataRefs: [],
                AssetRefs: [],
                NarrationKey: 'l1',
                LayoutNotes: { '16:9': 'Centered editorial split' },
            },
            {
                Key: 'b2',
                Label: 'Summary',
                StartSeconds: 6,
                EndSeconds: 12,
                EntryState: 'S1',
                ExitState: 'S2',
                Purpose: 'Summarize regional impact',
                OnScreenText: ['Regional Partner Cooperatives'],
                DataRefs: [],
                AssetRefs: [],
                NarrationKey: 'l2',
                LayoutNotes: { '16:9': 'Centered editorial split' },
            },
        ],
        DataBindings: [],
        Audio: {
            Narration: {
                Enabled: true,
                VoiceID: 'icf-claire-en',
                Provider: 'ElevenLabs',
                Script: [
                    { Key: 'l1', BeatKey: 'b1', Text: 'Q4 artisan exports climbed 18 percent.', StartSeconds: 0.2, DurationSeconds: 4 },
                    { Key: 'l2', BeatKey: 'b2', Text: 'Fourteen regional cooperatives led the expansion.', StartSeconds: 6.2, DurationSeconds: 4 },
                ],
            },
            Cues: [],
            Captions: 'Sidecar',
        },
        Render: { Renderer: 'HyperFrames', RendererVersion: '0.0.0', Fps: 30, Seed: 7, Quality: 'standard' },
        Interaction: { Mode: 'Autonomous', MaxRepairRounds: 2 },
        Deliverables: { Formats: ['16:9'], Poster: false, ContactSheets: false, Source: false, Captions: true },
        Review: { Gates: [], Rounds: [] },
    };

    const legacyCheck = ValidateVideoGenerationSpec(legacySpec);
    Assert(legacyCheck.Valid, 'Fixture VideoGenerationSpec 1.0 must be valid: ' + legacyCheck.Errors.map((e) => e.Code + ':' + e.Message).join('; '));
    const mediaSpec = VideoGenerationSpecToMediaProjectSpec(legacySpec);
    const roundTripped = MediaProjectSpecToVideoGenerationSpec(mediaSpec);
    AssertEqual(roundTripped.Film.DurationSeconds, 12, 'Round-tripped VideoGenerationSpec must preserve duration');

    const moved = ReassignNarrationLineBeat(mediaSpec.Video.LineMetaById['l1'], 'b2');
    AssertEqual(moved.BeatID, 'b2', 'ReassignNarrationLineBeat must move BeatID');
    AssertEqual(moved.OffsetInBeatTicks, undefined, 'Cross-beat move must clear stale OffsetInBeatTicks');

    const compiled = CompileScene(
        {
            Kind: 'KpiChart',
            BeatKey: 'kpi-q4',
            StartSeconds: 0,
            EndSeconds: 6,
            Title: 'Q4 Artisan Exports +18%',
            KpiLabel: 'YoY Volume Growth',
            KpiValue: '+18.4%',
            KpiDelta: '+4.2 pts',
            KpiDeltaDirection: 'positive',
        },
        { Format: '16:9', MinFontPx: 18 },
    );
    Assert(compiled.MinFontPx >= 18, 'Compiled KpiChart scene must enforce MinFontPx >= 18');
    Assert(compiled.SlottedModule.SlotSchema.length > 0, 'Compiled KpiChart scene must expose typed editable slots');
    Assert((compiled.Files[compiled.ModuleFile] ?? '').includes('OnFrame'), 'Compiled scene module must export OnFrame(t) runtime hook');

    const d1 = ComputeNarrationStemDigest({ Text: 'Hello ICF', VoiceID: 'claire', Speed: 1.0 });
    const d2 = ComputeNarrationStemDigest({ Text: 'Hello ICF', VoiceID: 'claire', Speed: 1.0 });
    const d3 = ComputeNarrationStemDigest({ Text: 'Hello ICF', VoiceID: 'claire', Speed: 1.15 });
    AssertEqual(d1, d2, 'Identical narration inputs must produce identical stem digest');
    Assert(d1 !== d3, 'Changing speed must invalidate narration stem digest');
}

async function checkSynthesisAndRestrictedRenditionGuard(): Promise<void> {
    const engine = ArtifactSynthesisEngine.Instance;
    const sourceId = '11111111-1111-4111-8111-111111111111';
    const digest = {
        ArtifactID: sourceId,
        Name: 'ICF Q4 Board Memo',
        ArtifactType: 'Markdown Document',
        SummaryText: 'ICF artisan exports grew 18.4% YoY across 14 regional cooperatives.',
        Sections: ['Executive Summary', 'Regional Breakdown'],
        EmbeddedCharts: [],
        CharCount: 70,
    };

    const imgFallback = engine.BuildDeterministicFallbackSynthesis(
        [digest],
        'image',
        'ICF Summit Hero Visual',
        'Create an editorial hero visual for the ICF summit',
    );
    AssertEqual(imgFallback.ArtifactTypeName, 'Image Production', 'image synthesis target must map to Image Production');
    const parsedImg = ParseMediaProjectContent(imgFallback.Content);
    Assert(parsedImg !== null && parsedImg.MediaKind === 'image', 'Deterministic image synthesis must emit valid MediaProjectSpec');

    const audFallback = engine.BuildDeterministicFallbackSynthesis(
        [digest],
        'audio',
        'ICF Q4 Audio Executive Briefing',
        'Create an executive audio briefing',
    );
    AssertEqual(audFallback.ArtifactTypeName, 'Audio Production', 'audio synthesis target must map to Audio Production');
    const parsedAud = ParseMediaProjectContent(audFallback.Content);
    Assert(parsedAud !== null && parsedAud.MediaKind === 'audio', 'Deterministic audio synthesis must emit valid MediaProjectSpec');

    let threwUnknown = false;
    try {
        engine.NormalizeTargetKind('hologram');
    } catch {
        threwUnknown = true;
    }
    Assert(threwUnknown, 'Unknown synthesis target kind must throw an explicit error');

    const rawPolicy = JSON.stringify({
        EntitledUserIDs: ['3feea63a-a62c-41c8-95de-5279f90876ba'],
        EntitledRoleIDs: ['99999999-9999-4999-8999-999999999999'],
    });
    const parsedPolicy = ParseRenditionDataPolicy(rawPolicy);
    if (!parsedPolicy) {
        throw new Error('ParseRenditionDataPolicy must parse valid restricted policy JSON');
    }

    const unauthorizedUser = new UserInfo(undefined, {
        ID: '55555555-5555-4555-8555-555555555555',
        Name: 'External Guest',
        Email: 'guest@external.example',
        Type: 'User',
        UserRoles: [],
    });
    const stubProvider = { Entities: [] } as unknown as IMetadataProvider;
    const decision = EvaluateDirectRestrictedRenditionEntitlement(parsedPolicy, unauthorizedUser, stubProvider);
    Assert(!decision.Allowed, 'Unauthorized viewer without restricted role/user allowlist must be denied access');

    const entitledDecision = EvaluateDirectRestrictedRenditionEntitlement(parsedPolicy, icfProducer(), stubProvider);
    Assert(entitledDecision.Allowed, 'Entitled producer on allowlist must be allowed access');
}


async function checkPublishMediaRenditionResolver(): Promise<void> {
    // Load @memberjunction/server lazily inside MAS5 so importing this module in DB-free unit tests
    // never triggers server config validation at module load time.
    const envKeys = ['DB_DATABASE', 'DB_USERNAME', 'DB_PASSWORD'] as const;
    const savedEnv = new Map<string, string | undefined>();
    for (const k of envKeys) {
        if (!process.env[k]) {
            savedEnv.set(k, process.env[k]);
            process.env[k] = 'it260-placeholder';
        }
    }
    let ArtifactFileResolverCtor: (typeof import('@memberjunction/server'))['ArtifactFileResolver'];
    try {
        const mod = await import('@memberjunction/server');
        ArtifactFileResolverCtor = mod.ArtifactFileResolver;
    } finally {
        for (const [k, prev] of savedEnv.entries()) {
            if (prev === undefined) {
                delete process.env[k];
            } else {
                process.env[k] = prev;
            }
        }
    }
    const resolver = new ArtifactFileResolverCtor();
    const srcArtifactId = '11111111-1111-4111-8111-1111111111a1';
    const srcVersionId = '22222222-2222-4222-8222-2222222222a1';
    const srcFileId = '33333333-3333-4333-8333-3333333333a1';
    const rendId = '44444444-4444-4444-8444-4444444444a1';
    const baseInput = {
        SourceArtifactID: srcArtifactId,
        SourceArtifactVersionID: srcVersionId,
        SourceFileID: srcFileId,
        RenditionID: rendId,
        RecipeKey: 'image-editorial-v1',
        TargetKind: 'Image',
        Format: 'png',
        MimeType: 'image/png',
        Title: 'ICF Summit Hero Poster',
    };

    // Auth-negative 1: unauthenticated caller must be refused with Unauthorized
    let unauthErr = '';
    try {
        await resolver.PublishMediaRendition(baseInput, {
            userPayload: {},
            providers: [],
        } as never);
    } catch (err) {
        unauthErr = err instanceof Error ? err.message : String(err);
    }
    Assert(/unauthorized/i.test(unauthErr), `PublishMediaRendition must reject unauthenticated callers with Unauthorized (got: ${unauthErr})`);

    // Auth-negative 2: impersonation session must be refused with impersonation error
    let impErr = '';
    try {
        await resolver.PublishMediaRendition(baseInput, {
            userPayload: { userRecord: icfProducer(), impersonationSession: { apiKeyId: 'imp-it260', actorUserId: icfProducer().ID, targetUserId: icfProducer().ID, mode: 'RW' } },
            providers: [],
        } as never);
    } catch (err) {
        impErr = err instanceof Error ? err.message : String(err);
    }
    Assert(/impersonat/i.test(impErr), `PublishMediaRendition must reject impersonation sessions (got: ${impErr})`);

    // Auth-negative 3: magic-link anonymous user must be refused with access-denied error
    const magicUser = new UserInfo(undefined, {
        ID: '66666666-6666-4666-8666-666666666666',
        Name: 'Magic Link Guest',
        Email: 'magic@icf.example',
        Type: 'User',
        UserRoles: [],
    });
    Object.defineProperty(magicUser, 'IsMagicLinkAnonymous', { value: true, configurable: true });
    const origGetUser = (resolver as unknown as { GetUserFromPayload: (p: unknown) => UserInfo | null }).GetUserFromPayload;
    const origCheckApiScope = (resolver as unknown as { CheckAPIKeyScopeAuthorization: (...args: unknown[]) => Promise<void> }).CheckAPIKeyScopeAuthorization;
    (resolver as unknown as { GetUserFromPayload: (p: unknown) => UserInfo | null }).GetUserFromPayload = () => magicUser;
    let magicErr = '';
    try {
        await resolver.PublishMediaRendition(baseInput, {
            userPayload: { email: magicUser.Email },
            providers: [],
        } as never);
    } catch (err) {
        magicErr = err instanceof Error ? err.message : String(err);
    } finally {
        (resolver as unknown as { GetUserFromPayload: (p: unknown) => UserInfo | null }).GetUserFromPayload = origGetUser;
    }
    Assert(/access denied|not permitted|permission/i.test(magicErr), `PublishMediaRendition must reject magic-link anonymous callers (got: ${magicErr})`);

    // Happy-path: authorized ICF producer invokes PublishMediaRendition via resolver
    const producer = icfProducer();
    const outArtId = '77777777-7777-4777-8777-7777777777a1';
    const outVerId = '88888888-8888-4888-8888-8888888888a1';
    const stubProvider = {
        ProviderType: 'Database',
        Entities: [],
        EntityByName: (name: string) =>
            name === 'MJ: Artifacts' ? { ID: '99999999-9999-4999-8999-999999999999', Name: name } : null,
        RunView: async (params: { EntityName: string; ExtraFilter?: string }) => {
            if (params.EntityName === 'MJ: Artifact Versions') {
                return { Success: true, Results: [{ ID: srcVersionId, ArtifactID: srcArtifactId }] };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return { Success: true, Results: [{ ID: srcArtifactId, UserID: producer.ID, EnvironmentID: '12345678-1234-4123-8123-123456789012' }] };
            }
            if (params.EntityName === 'MJ: Files') {
                return { Success: true, Results: [{ ID: srcFileId }] };
            }
            if (params.EntityName === 'MJ: Artifact Renditions') {
                return {
                    Success: true,
                    Results: [{
                        ID: rendId,
                        SourceArtifactVersionID: srcVersionId,
                        FileID: srcFileId,
                        ContainsRestrictedData: false,
                        DataPolicyJSON: null,
                    }],
                };
            }
            if (params.EntityName === 'MJ: Artifact Permissions') {
                return { Success: true, Results: [{ ArtifactID: srcArtifactId, UserID: producer.ID, CanRead: true, CanEdit: true, CanShare: true }] };
            }
            return { Success: true, Results: [] };
        },
        RunViews: async () => [],
        GetEntityObject: async (entityName: string) => {
            const state: Record<string, unknown> = {
                ID: entityName === 'MJ: Artifacts' ? outArtId : entityName === 'MJ: Artifact Versions' ? outVerId : rendId,
                SourceArtifactVersionID: srcVersionId,
                FileID: srcFileId,
                ContainsRestrictedData: false,
                DataPolicyJSON: null,
                Status: 'Ready',
                LatestResult: { Message: '' },
            };
            return new Proxy(state, {
                get(target, prop: string) {
                    if (prop === 'NewRecord') return () => true;
                    if (prop === 'Load') return async () => true;
                    if (prop === 'Save') return async () => true;
                    return target[prop];
                },
                set(target, prop: string, val) {
                    target[prop] = val;
                    return true;
                },
            });
        },
    };
    const origGetSystemUser = UserCache.Instance.GetSystemUser;
    const origResolvePerms = ArtifactPermissionEngine.Instance.ResolvePermissions;
    UserCache.Instance.GetSystemUser = () => producer;
    ArtifactPermissionEngine.Instance.ResolvePermissions = async () => ({
        CanRead: true,
        CanEdit: true,
        CanShare: true,
        CanDelete: false,
    }) as Awaited<ReturnType<typeof ArtifactPermissionEngine.Instance.ResolvePermissions>>;
    (resolver as unknown as { GetUserFromPayload: (p: unknown) => UserInfo | null }).GetUserFromPayload = () => producer;
    (resolver as unknown as { CheckAPIKeyScopeAuthorization: (...args: unknown[]) => Promise<void> }).CheckAPIKeyScopeAuthorization = async () => {};
    try {
        // Auth-negative 4: CanEdit = false must return Success = false
        ArtifactPermissionEngine.Instance.ResolvePermissions = async () => ({
            CanRead: true,
            CanEdit: false,
            CanShare: false,
            CanDelete: false,
        }) as Awaited<ReturnType<typeof ArtifactPermissionEngine.Instance.ResolvePermissions>>;
        const denyRes = await resolver.PublishMediaRendition(baseInput, {
            userPayload: { email: producer.Email },
            providers: [{ provider: stubProvider, type: 'Read-Write', label: 'rw' }],
        } as never);
        Assert(!denyRes.Success, 'PublishMediaRendition must refuse callers without CanEdit on source artifact');

        // Happy-path: authorized editor succeeds and returns ChildArtifactID + ChildArtifactVersionID
        ArtifactPermissionEngine.Instance.ResolvePermissions = async () => ({
            CanRead: true,
            CanEdit: true,
            CanShare: true,
            CanDelete: false,
        }) as Awaited<ReturnType<typeof ArtifactPermissionEngine.Instance.ResolvePermissions>>;
        const res = await resolver.PublishMediaRendition(baseInput, {
            userPayload: { email: producer.Email },
            providers: [{ provider: stubProvider, type: 'Read-Write', label: 'rw' }],
        } as never);
        Assert(res.Success, `PublishMediaRendition happy path must succeed: ${res.ErrorMessage ?? ''}`);
        AssertEqual(res.ChildArtifactID, outArtId, 'PublishMediaRendition must return ChildArtifactID');
        AssertEqual(res.ChildArtifactVersionID, outVerId, 'PublishMediaRendition must return ChildArtifactVersionID');
    } finally {
        UserCache.Instance.GetSystemUser = origGetSystemUser;
        ArtifactPermissionEngine.Instance.ResolvePermissions = origResolvePerms;
        (resolver as unknown as { GetUserFromPayload: (p: unknown) => UserInfo | null }).GetUserFromPayload = origGetUser;
        (resolver as unknown as { CheckAPIKeyScopeAuthorization: (...args: unknown[]) => Promise<void> }).CheckAPIKeyScopeAuthorization = origCheckApiScope;
    }
}

async function checkCatalogTTSAndMediaStudioL0Contracts(): Promise<void> {
    const models = BuildTTSCatalogModelsFromRawRecords([
        {
            ID: 'F2B9433E-F36B-1410-8DA0-00021F8B792E',
            Name: 'OpenAI TTS',
            Description: 'Broadcast TTS',
            APIName: 'gpt-4o-mini-tts',
            AIModelType: 'TTS',
            IsActive: true,
            PowerRank: 85,
            ActiveInferenceVendors: [
                {
                    VendorID: 'v-openai',
                    VendorName: 'OpenAI',
                    DriverClass: 'OpenAIAudioGenerator',
                    APIName: 'gpt-4o-mini-tts',
                    Priority: 10,
                    IsConfigured: true,
                },
            ],
        },
    ]);
    AssertEqual(models.length, 1, 'MAS6: expected 1 active TTS catalog model');
    Assert(models[0].Voices.length > 0, 'MAS6: OpenAI TTS model must hydrate curated voices');

    const resolved = ResolveEffectiveTTSSettings(
        { InheritFromBrandKit: true, Speed: 9.0 },
        {
            TTSModelID: models[0].ModelID,
            TTSModelName: 'OpenAI TTS',
            TTSVendorName: 'OpenAI',
            VoiceID: 'coral',
            VoiceName: 'Coral',
            Speed: 1.15,
        },
        models,
    );
    AssertEqual(resolved.Effective.VoiceID, 'coral', 'MAS6: Brand Kit inheritance must supply default voice');
    const clamped = ClampTTSSettingsForCapabilities({ Speed: 9.5 }, models[0].Capabilities);
    Assert(
        (clamped.Speed ?? 0) <= models[0].Capabilities.SpeedMax,
        'MAS6: ClampTTSSettingsForCapabilities must enforce model SpeedMax',
    );
    Assert(
        FormatTTSSelectionSummary(resolved).includes('OpenAI TTS'),
        'MAS6: FormatTTSSelectionSummary must include resolved model name',
    );

    const starter = CreateStarterMediaProjectSpec('video', 'ICF Q4 Export Briefing', {
        Prompt: 'Summarize ICF Q4 Alpine Reserve exports',
        Audience: 'ICF Board',
        VideoDurationSeconds: 45,
        NarrationSettings: resolved.Effective,
    });
    AssertEqual(starter.MediaKind, 'video', 'MAS6: starter spec kind');
    AssertEqual(ResolveMediaStudioStatus(starter, false).Label, 'Draft', 'MAS6: unrendered production must never claim Rendered');
    AssertEqual(ResolveMediaStudioStatus(starter, true).Label, 'Rendered', 'MAS6: rendered production must report Rendered');
    AssertEqual(ResolveMediaStudioRenderAction('video', false).Label, 'Render Video', 'MAS6: unrendered video CTA label');
    AssertEqual(BuildMediaBeatStripItems(starter).length, 1, 'MAS6: starter video must include initial beat');

    const cues = ParseWebVtt('WEBVTT\n\n00:00:00.000 --> 00:00:04.000\n<v Claire Dubois>ICF Q4 rose 18.4%.</v>\n');
    AssertEqual(cues.length, 1, 'MAS6: ParseWebVtt must parse voice-tagged cue');
    AssertEqual(cues[0].SpeakerLabel, 'Claire Dubois', 'MAS6: ParseWebVtt must extract speaker label');
    const peaks = ParseWaveformPeaksJson('{"peaks":[0.2, 0.8, 0.4]}');
    Assert(peaks !== null && peaks.length === 3 && peaks[1] === 1, 'MAS6: ParseWaveformPeaksJson must normalize peaks');
    const rect = ComputeContainedImageRect(400, 200, 1000, 1000);
    Assert(rect !== null && rect.Left === 100 && rect.Width === 200, 'MAS6: ComputeContainedImageRect must handle pillarbox');
    const audioStarter = CreateStarterMediaProjectSpec('audio', 'ICF Audio Cut');
    if (audioStarter.MediaKind === 'audio') {
        audioStarter.Audio.NarrationLinesById['l1'] = 'Opening ICF summary.';
        audioStarter.Audio.LineMetaById['l1'] = { LineID: 'l1', BeatID: 'beat-intro', OrderKey: 'a0' };
    }
    AssertEqual(BuildTranscriptCuesFromMediaSpec(audioStarter).length, 1, 'MAS6: BuildTranscriptCuesFromMediaSpec must project audio cues');
}

export const MediaArtifactSuiteChecks: NamedCheck[] = [
    { Id: 'media-artifact-suite.MAS1', Name: 'MediaToolLibrary edits, anchor ordering, and passive-read safety across Image/Video/Audio', Fn: checkMediaToolLibrary },
    { Id: 'media-artifact-suite.MAS2', Name: 'MediaProjectSpec Yjs CRDT round-trip, 900s audio cap, anchors, and Brand Kit 0/1/N/pinned policy', Fn: checkCrdtAnchorsAndBrandKit },
    { Id: 'media-artifact-suite.MAS3', Name: 'VideoGenerationSpec 1.0 lossless compat, CompileScene fast-path, and narration stem cache digest', Fn: checkVideoCompatSceneTemplatesAndStemCache },
    { Id: 'media-artifact-suite.MAS4', Name: 'ArtifactSynthesisEngine Media targets and RestrictedRenditionPolicy fail-closed check', Fn: checkSynthesisAndRestrictedRenditionGuard },
    { Id: 'media-artifact-suite.MAS5', Name: 'ArtifactFileResolver.PublishMediaRendition auth-negative and happy-path checks', Fn: checkPublishMediaRenditionResolver },
    { Id: 'media-artifact-suite.MAS6', Name: 'Catalog TTS resolution/clamping and Media Studio L0 playback, timeline & status invariants', Fn: checkCatalogTTSAndMediaStudioL0Contracts },
];

for (const check of MediaArtifactSuiteChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
