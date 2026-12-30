import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BaseEntity, IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';
import { ArtifactMetadataEngine, ArtifactPermissionEngine, MJArtifactTypeEntity } from '@memberjunction/core-entities';
import type { ArtifactToolExecutionContext } from '@memberjunction/ai-core-plus';
import {
    CreateAudioMediaProjectSpec,
    CreateImageMediaProjectSpec,
    CreateVideoMediaProjectSpec,
    ValidateMediaProjectSpec,
    type MediaBrandKitCandidate,
    type MediaProjectSpec,
} from '@memberjunction/artifacts-core';
import { ArtifactToolManager } from '../ArtifactToolManager';
import {
    LoadMediaToolLibrary,
    MediaToolLibrary,
    RegisterMediaToolRuntimeHost,
    type IMediaToolRuntimeHost,
} from '../artifact-tools/MediaToolLibrary';
import { GovernedArtifactService } from '../GovernedArtifactService';
import {
    ExtractAgentTargetLocation,
    FormatAgentActionSummary,
    MUTATING_ARTIFACT_TOOL_NAMES,
    ResolvePresenceDomain,
} from '../artifact-presence-locator';
import {
    ARTIFACT_WORKSPACE_MEDIA_TYPE_NAMES,
    IsArtifactWorkspaceSupportedType,
    ResolveArtifactWorkspaceDefaultDriverClass,
    ResolveArtifactWorkspaceDomain,
} from '../realtime/artifact-workspace-channel-server';

LoadMediaToolLibrary();

const ARTIFACT_ID = '11111111-1111-4111-8111-111111111111';
const KIT_A_ID = '22222222-2222-4222-8222-222222222222';
const KIT_B_ID = '33333333-3333-4333-8333-333333333333';

function makeContext(overrides: Partial<ArtifactToolExecutionContext> = {}): ArtifactToolExecutionContext {
    return {
        artifactId: ARTIFACT_ID,
        contextUser: { ID: '44444444-4444-4444-8444-444444444444', Name: 'Producer' } as UserInfo,
        provider: {} as IMetadataProvider,
        isEditor: true,
        ...overrides,
    };
}

function makeBrandKit(id: string, name: string): MediaBrandKitCandidate {
    return {
        BrandKit: { ID: id, Name: name, IsDefault: false },
    };
}

describe('MediaToolLibrary, inheritance override, realtime workspace & AI Skill', () => {
    afterEach(() => {
        RegisterMediaToolRuntimeHost(null);
        vi.restoreAllMocks();
    });

    it('cleanly overrides inherited JSONToolLibrary in GovernedArtifactService for all Media artifact types', () => {
        const jsonType = {
            ID: '10000000-0000-4000-8000-000000000001',
            Name: 'JSON',
            ParentID: null,
            ToolLibraryClass: 'JSONToolLibrary',
        } as unknown as MJArtifactTypeEntity;
        const mediaType = {
            ID: '10000000-0000-4000-8000-000000000002',
            Name: 'Media',
            ParentID: jsonType.ID,
            ToolLibraryClass: 'MediaToolLibrary',
        } as unknown as MJArtifactTypeEntity;
        const imageType = {
            ID: '10000000-0000-4000-8000-000000000003',
            Name: 'Image Production',
            ParentID: mediaType.ID,
            ToolLibraryClass: 'MediaToolLibrary',
        } as unknown as MJArtifactTypeEntity;
        const videoType = {
            ID: '10000000-0000-4000-8000-000000000004',
            Name: 'Video Production',
            ParentID: mediaType.ID,
            ToolLibraryClass: 'MediaToolLibrary',
        } as unknown as MJArtifactTypeEntity;
        const audioType = {
            ID: '10000000-0000-4000-8000-000000000005',
            Name: 'Audio Production',
            ParentID: mediaType.ID,
            ToolLibraryClass: 'MediaToolLibrary',
        } as unknown as MJArtifactTypeEntity;

        const allTypes = [jsonType, mediaType, imageType, videoType, audioType];
        vi.spyOn(ArtifactMetadataEngine.Instance, 'ArtifactTypes', 'get').mockReturnValue(allTypes);
        vi.spyOn(ArtifactMetadataEngine.Instance, 'FindArtifactType').mockImplementation((name: string) =>
            allTypes.find((t) => t.Name.toLowerCase() === name.trim().toLowerCase()),
        );

        for (const typeName of ARTIFACT_WORKSPACE_MEDIA_TYPE_NAMES) {
            const resolved = GovernedArtifactService.Instance.ResolveLibrary(typeName);
            const toolNames = resolved.GetToolList().map((t) => t.name);
            expect(toolNames).toContain('get_media_project');
            expect(toolNames).toContain('set_brief');
            expect(toolNames).toContain('upsert_beat');
            expect(toolNames).toContain('update_beat_slots');
            expect(toolNames).toContain('set_narration_line');
            expect(toolNames).toContain('propose_image_iteration');
            expect(toolNames).toContain('select_image_variant');
            expect(toolNames).toContain('set_brand_kit');
            expect(toolNames).toContain('add_region_annotation');
            expect(toolNames).toContain('request_rendition');
            expect(toolNames).toContain('validate_media_project');
            // Inherited JSONToolLibrary tools MUST NOT leak onto Media artifacts
            expect(toolNames).not.toContain('json_path');
            expect(toolNames).not.toContain('json_keys');
        }
    });

    it('supports Video & Audio timeline, slotted beat edits, and narration tools with 0 paid runtime host invocations', async () => {
        const lib = new MediaToolLibrary();
        const requestRenditionSpy = vi.fn();
        RegisterMediaToolRuntimeHost({ RequestRendition: requestRenditionSpy });

        const videoSpec = CreateVideoMediaProjectSpec('vid-1', 'Q4 Launch Film', {
            OneSentence: 'Launch film for Q4',
            Audience: 'Customers',
            Purpose: 'Announce features',
            TargetDurationTicks: 10000,
            Formats: ['16:9'],
        });
        videoSpec.Video.SlottedModulesById = {
            'mod-kpi': {
                ModuleID: 'mod-kpi',
                BeatKey: 'beat-1',
                Name: 'KPI Highlight',
                RuntimeHook: 'MJVideo.OnFrame',
                TemplateKind: 'kpi-chart',
                SlotSchema: [
                    { Key: 'headline', Label: 'Headline', Type: 'text', Required: true },
                    { Key: 'kpiValue', Label: 'KPI Value', Type: 'text', Required: true },
                ],
                SlotValues: { headline: 'ARR', kpiValue: '$10M' },
            },
        };

        let content = JSON.stringify(videoSpec);
        const ctx = makeContext();

        const readRes = await lib.InvokeTool('get_media_project', {}, content, ctx);
        expect(readRes.success).toBe(true);

        const briefRes = await lib.InvokeTool(
            'set_brief',
            { title: 'Q4 Launch Film Final', brief: { Audience: 'Enterprise CTOs' } },
            content,
            ctx,
        );
        expect(briefRes.success).toBe(true);
        content = String((briefRes.data as { updatedContent: string }).updatedContent);

        const beatRes = await lib.InvokeTool(
            'upsert_beat',
            { beatId: 'beat-1', label: 'ARR Milestone', durationTicks: 5000, slotModuleId: 'mod-kpi' },
            content,
            ctx,
        );
        expect(beatRes.success).toBe(true);
        content = String((beatRes.data as { updatedContent: string }).updatedContent);

        const slotRes = await lib.InvokeTool(
            'update_beat_slots',
            { beatId: 'beat-1', slotValues: { kpiValue: '$12.4M' } },
            content,
            ctx,
        );
        expect(slotRes.success).toBe(true);
        expect((slotRes.data as { requiresLlmRecompose: boolean }).requiresLlmRecompose).toBe(false);
        content = String((slotRes.data as { updatedContent: string }).updatedContent);

        const lineRes = await lib.InvokeTool(
            'set_narration_line',
            { lineId: 'line-1', beatId: 'beat-1', text: 'Annual recurring revenue reached twelve point four million.' },
            content,
            ctx,
        );
        expect(lineRes.success).toBe(true);
        expect((lineRes.data as { ttsInvoked: boolean }).ttsInvoked).toBe(false);
        content = String((lineRes.data as { updatedContent: string }).updatedContent);

        const valRes = await lib.InvokeTool('validate_media_project', {}, content, ctx);
        expect(valRes.success).toBe(true);
        expect((valRes.data as { valid: boolean }).valid).toBe(true);

        const parsed = JSON.parse(content) as Extract<MediaProjectSpec, { MediaKind: 'video' }>;
        expect(parsed.Title).toBe('Q4 Launch Film Final');
        expect(parsed.Video.SlottedModulesById?.['mod-kpi'].SlotValues.kpiValue).toBe('$12.4M');
        expect(parsed.Video.NarrationLinesById['line-1']).toContain('twelve point four million');

        // Passive reads and all spec edits MUST NEVER trigger paid rendering/TTS/image-gen
        expect(requestRenditionSpy).not.toHaveBeenCalled();
    });

    it('supports Image iteration proposals, variant selection, region annotations, Brand Kit policy gate, and explicit request_rendition', async () => {
        const lib = new MediaToolLibrary();
        const requestRenditionSpy = vi.fn().mockResolvedValue({
            Queued: true,
            RenditionID: 'rend-1',
            Status: 'Queued',
            RecipeKey: 'image-16x9-png-generate',
            Message: 'Queued image rendition.',
        });
        const resolveBrandKitsSpy = vi.fn().mockResolvedValue([
            makeBrandKit(KIT_A_ID, 'Brand A'),
            makeBrandKit(KIT_B_ID, 'Brand B'),
        ]);
        const host: IMediaToolRuntimeHost = {
            RequestRendition: requestRenditionSpy,
            ResolveBrandKits: resolveBrandKitsSpy,
        };
        RegisterMediaToolRuntimeHost(host);

        const imgSpec = CreateImageMediaProjectSpec('img-1', 'Hero Shot', {
            Objective: 'Launch graphic',
            Audience: 'Buyers',
            Subject: 'Analytics canvas',
            StylePreset: 'product-hero',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });
        imgSpec.Image.VariantsById['var-1'] = {
            VariantID: 'var-1',
            IterationID: 'iter-0',
            FileID: '55555555-5555-4555-8555-555555555555',
            Width: 1536,
            Height: 864,
            Format: 'png',
            IsSelected: false,
            IsPublished: false,
        };

        let content = JSON.stringify(imgSpec);
        const ctx = makeContext();

        // Propose iteration (0 spend)
        const propRes = await lib.InvokeTool(
            'propose_image_iteration',
            { iterationId: 'iter-1', prompt: 'Clean isometric studio graphic', editMode: 'generate' },
            content,
            ctx,
        );
        expect(propRes.success).toBe(true);
        expect((propRes.data as { imageGenerationInvoked: boolean }).imageGenerationInvoked).toBe(false);
        content = String((propRes.data as { updatedContent: string }).updatedContent);

        // Select variant + add normalized [0..1] annotation (0 spend)
        const selRes = await lib.InvokeTool(
            'select_image_variant',
            { variantId: 'var-1', label: 'Top Pick', reviewNotes: 'Crisp typography' },
            content,
            ctx,
        );
        expect(selRes.success).toBe(true);
        content = String((selRes.data as { updatedContent: string }).updatedContent);

        const annRes = await lib.InvokeTool(
            'add_region_annotation',
            { variantId: 'var-1', x: 0.2, y: 0.3, width: 0.25, height: 0.15, label: 'Logo Zone', note: 'Add spacing' },
            content,
            ctx,
        );
        expect(annRes.success).toBe(true);
        content = String((annRes.data as { updatedContent: string }).updatedContent);
        expect(requestRenditionSpy).not.toHaveBeenCalled();

        // Request rendition with >1 active Brand Kits and none pinned => structured BrandKitSelectionRequired, 0 spend!
        const blockedRes = await lib.InvokeTool(
            'request_rendition',
            { recipeKey: 'image-16x9-png-generate', iterationId: 'iter-1' },
            content,
            ctx,
        );
        expect(blockedRes.success).toBe(true);
        expect((blockedRes.data as { BrandKitSelectionRequired: boolean }).BrandKitSelectionRequired).toBe(true);
        expect(requestRenditionSpy).not.toHaveBeenCalled();

        // Pin Brand Kit A with a version, then switch to Brand Kit B without a version => stale version is cleared (F-9)
        const verA1 = '66666666-6666-4666-8666-666666666666';
        const kitARes = await lib.InvokeTool(
            'set_brand_kit',
            { brandKitId: KIT_A_ID, brandKitVersionId: verA1 },
            content,
            ctx,
        );
        expect(kitARes.success).toBe(true);
        content = String((kitARes.data as { updatedContent: string }).updatedContent);
        expect((JSON.parse(content) as MediaProjectSpec).BrandKitVersionID).toBe(verA1);

        const kitBRes = await lib.InvokeTool('set_brand_kit', { brandKitId: KIT_B_ID }, content, ctx);
        expect(kitBRes.success).toBe(true);
        content = String((kitBRes.data as { updatedContent: string }).updatedContent);
        expect((JSON.parse(content) as MediaProjectSpec).BrandKitID).toBe(KIT_B_ID);
        expect((JSON.parse(content) as MediaProjectSpec).BrandKitVersionID).toBeUndefined();

        // Pin Brand Kit A back, then request_rendition proceeds to runtime host
        const kitRes = await lib.InvokeTool('set_brand_kit', { brandKitId: KIT_A_ID }, content, ctx);
        expect(kitRes.success).toBe(true);
        content = String((kitRes.data as { updatedContent: string }).updatedContent);

        const okRes = await lib.InvokeTool(
            'request_rendition',
            { recipeKey: 'image-16x9-png-generate', iterationId: 'iter-1' },
            content,
            ctx,
        );
        expect(okRes.success).toBe(true);
        expect(requestRenditionSpy).toHaveBeenCalledOnce();
        expect(ValidateMediaProjectSpec(JSON.parse(content) as MediaProjectSpec).Valid).toBe(true);
    });

    it('rejects mutating tools and request_rendition when caller lacks edit access', async () => {
        const lib = new MediaToolLibrary();
        const audioSpec = CreateAudioMediaProjectSpec('aud-1', 'Exec Briefing', {
            Objective: 'Daily update',
            Audience: 'Execs',
        });
        const content = JSON.stringify(audioSpec);
        const viewerCtx = makeContext({ isEditor: false });

        expect((await lib.InvokeTool('get_media_project', {}, content, viewerCtx)).success).toBe(true);
        expect((await lib.InvokeTool('validate_media_project', {}, content, viewerCtx)).success).toBe(true);
        expect((await lib.InvokeTool('set_brief', { title: 'Blocked' }, content, viewerCtx)).success).toBe(false);
        expect((await lib.InvokeTool('request_rendition', {}, content, viewerCtx)).success).toBe(false);
    });

    it('recognizes all Media artifact types in realtime ArtifactWorkspace and presence locator', () => {
        for (const typeName of ['Media', 'Image Production', 'Video Production', 'Audio Production']) {
            expect(IsArtifactWorkspaceSupportedType(typeName)).toBe(true);
            expect(ResolveArtifactWorkspaceDomain(typeName)).toBe('media');
            expect(ResolvePresenceDomain(typeName)).toBe('media');
        }
        expect(ResolveArtifactWorkspaceDefaultDriverClass('Video Production')).toBe('VideoProductionViewerPlugin');
        expect(ResolveArtifactWorkspaceDefaultDriverClass('Image Production')).toBe('MediaStudioViewerPlugin');
        expect(ResolveArtifactWorkspaceDefaultDriverClass('Audio Production')).toBe('MediaStudioViewerPlugin');

        expect(MUTATING_ARTIFACT_TOOL_NAMES.has('update_beat_slots')).toBe(true);
        expect(MUTATING_ARTIFACT_TOOL_NAMES.has('set_narration_line')).toBe(true);
        expect(MUTATING_ARTIFACT_TOOL_NAMES.has('get_media_project')).toBe(false);
        const loc = ExtractAgentTargetLocation('update_beat_slots', { beatId: 'beat-2' }, undefined, 'Video Production');
        expect(loc).toMatchObject({ Domain: 'media', BeatID: 'beat-2' });
        expect(FormatAgentActionSummary('update_beat_slots', { beatId: 'beat-2' }, loc)).toContain('beat-2');
    });

    it('ships declarative Media Producer AI Skill metadata with UUID primaryKey, valid optional sync block, and valid template', () => {
        const skillPath = resolve(__dirname, '../../../../../metadata/ai-skills/.media-producer-skill.json');
        const records = JSON.parse(readFileSync(skillPath, 'utf8')) as Array<{
            fields: Record<string, unknown>;
            primaryKey: { ID: string };
            sync?: unknown;
        }>;
        expect(records).toHaveLength(1);
        expect(records[0].fields['Name']).toBe('Media Producer');
        expect(records[0].fields['Status']).toBe('Active');
        expect(records[0].fields['Instructions']).toBe('@file:templates/media-producer.skill.md');
        expect(records[0].primaryKey.ID).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);
        if (records[0].sync !== undefined) {
            const sync = records[0].sync as Record<string, unknown>;
            expect(typeof sync['lastModified']).toBe('string');
            expect(typeof sync['checksum']).toBe('string');
        }

        const templatePath = resolve(__dirname, '../../../../../metadata/ai-skills/templates/media-producer.skill.md');
        const templateText = readFileSync(templatePath, 'utf8');
        expect(templateText).toContain('MediaToolLibrary');
        expect(templateText).toContain('ImageProductionEngine');
        expect(templateText).toContain('AudioBriefingRenderer');
        expect(templateText).toContain('CompileScene');
        expect(templateText).toContain('Brand Kit');
        expect(templateText).toContain('set_speaker');
        expect(templateText).not.toContain('PNG/WebP/SVG');
    });

    it('clears stale AudioFileID, StagedPath, and DurationTicks when set_narration_line or set_speaker changes speech inputs (F-1, F-4)', async () => {
        const lib = new MediaToolLibrary();
        const audioSpec = CreateAudioMediaProjectSpec('aud-f1', 'Q4 Update', {
            Objective: 'Update',
            Audience: 'Execs',
        });
        audioSpec.Audio.BeatsById['beat-1'] = { BeatID: 'beat-1', OrderKey: 'V', Label: 'Intro', DurationTicks: 4000 };
        audioSpec.Audio.SpeakersById['spk-1'] = {
            SpeakerID: 'spk-1',
            Name: 'Host',
            Provider: 'OpenAI',
            VoiceID: 'alloy',
        };
        audioSpec.Audio.NarrationLinesById['line-1'] = 'Revenue hit $10M.';
        audioSpec.Audio.LineMetaById['line-1'] = {
            LineID: 'line-1',
            BeatID: 'beat-1',
            OrderKey: 'V',
            SpeakerID: 'spk-1',
            AudioFileID: '55555555-5555-4555-8555-555555555555',
            StagedPath: 'audio/narration-stem-old.mp3',
            SpokenText: 'Revenue hit ten million dollars.',
            DurationTicks: 2400,
        };

        const ctx = makeContext();
        const edited = await lib.InvokeTool(
            'set_narration_line',
            { lineId: 'line-1', beatId: 'beat-1', text: 'Revenue hit $12M.' },
            JSON.stringify(audioSpec),
            ctx,
        );
        expect(edited.success, edited.errorMessage).toBe(true);
        const afterTextEdit = JSON.parse(
            String((edited.data as { updatedContent: string }).updatedContent),
        ) as Extract<MediaProjectSpec, { MediaKind: 'audio' }>;
        expect(afterTextEdit.Audio.NarrationLinesById['line-1']).toBe('Revenue hit $12M.');
        expect(afterTextEdit.Audio.LineMetaById['line-1'].AudioFileID).toBeUndefined();
        expect(afterTextEdit.Audio.LineMetaById['line-1'].StagedPath).toBeUndefined();
        expect(afterTextEdit.Audio.LineMetaById['line-1'].DurationTicks).toBeUndefined();
        expect(afterTextEdit.Audio.LineMetaById['line-1'].SpokenText).toBeUndefined();

        // Also test set_speaker updating voiceId clears AudioFileID on assigned lines
        afterTextEdit.Audio.LineMetaById['line-1'].AudioFileID = '66666666-6666-4666-8666-666666666666';
        afterTextEdit.Audio.LineMetaById['line-1'].DurationTicks = 2600;
        const speakerEdited = await lib.InvokeTool(
            'set_speaker',
            { speakerId: 'spk-1', provider: 'OpenAI', voiceId: 'nova' },
            JSON.stringify(afterTextEdit),
            ctx,
        );
        expect(speakerEdited.success, speakerEdited.errorMessage).toBe(true);
        const afterVoiceEdit = JSON.parse(
            String((speakerEdited.data as { updatedContent: string }).updatedContent),
        ) as Extract<MediaProjectSpec, { MediaKind: 'audio' }>;
        expect(afterVoiceEdit.Audio.SpeakersById['spk-1'].VoiceID).toBe('nova');
        expect(afterVoiceEdit.Audio.LineMetaById['line-1'].AudioFileID).toBeUndefined();
        expect(afterVoiceEdit.Audio.LineMetaById['line-1'].DurationTicks).toBeUndefined();
    });

    it('clears stale BrandConstraints when set_brand_kit switches kits or clears the kit (F-2)', async () => {
        const lib = new MediaToolLibrary();
        const imgSpec = CreateImageMediaProjectSpec('img-f2', 'Banner', {
            Objective: 'Launch',
            Audience: 'Buyers',
            Subject: 'Product',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
            BrandKitID: KIT_A_ID,
            BrandConstraints: {
                NeverInvent: ['KitA logo'],
                ProhibitedVisualMotifs: ['KitA-only-subject'],
            },
        });
        imgSpec.BrandKitID = KIT_A_ID;

        const switched = await lib.InvokeTool(
            'set_brand_kit',
            { brandKitId: KIT_B_ID },
            JSON.stringify(imgSpec),
            makeContext(),
        );
        expect(switched.success, switched.errorMessage).toBe(true);
        const parsedSwitched = JSON.parse(
            String((switched.data as { updatedContent: string }).updatedContent),
        ) as Extract<MediaProjectSpec, { MediaKind: 'image' }>;
        expect(parsedSwitched.BrandKitID).toBe(KIT_B_ID);
        expect(parsedSwitched.Image.CreativeBrief.BrandConstraints).toBeUndefined();
    });

    it('BuildInitialContentIsolated generates valid default MediaProjectSpec JSON for Image, Video, and Audio Production and allows immediate set_brief (F-5)', async () => {
        const lib = new MediaToolLibrary();
        const ctx = makeContext();
        const cases: Array<{ typeName: string; expectedMime: string; expectedKind: string }> = [
            { typeName: 'Image Production', expectedMime: 'application/vnd.mj.image-production+json', expectedKind: 'image' },
            { typeName: 'Video Production', expectedMime: 'application/vnd.mj.video-production+json', expectedKind: 'video' },
            { typeName: 'Audio Production', expectedMime: 'application/vnd.mj.audio-production+json', expectedKind: 'audio' },
        ];

        for (const item of cases) {
            const built = await GovernedArtifactService.Instance.BuildInitialContentIsolated(
                item.typeName,
                `My ${item.typeName}`,
            );
            expect(built.mimeType).toBe(item.expectedMime);
            const parsed = JSON.parse(built.content) as MediaProjectSpec;
            expect(parsed.MediaKind).toBe(item.expectedKind);
            expect(ValidateMediaProjectSpec(parsed).Valid).toBe(true);

            const briefRes = await lib.InvokeTool(
                'set_brief',
                { title: `Updated ${item.typeName}` },
                built.content,
                ctx,
            );
            expect(briefRes.success, briefRes.errorMessage).toBe(true);
            const updated = JSON.parse(
                String((briefRes.data as { updatedContent: string }).updatedContent),
            ) as MediaProjectSpec;
            expect(updated.Title).toBe(`Updated ${item.typeName}`);
        }

        // Invalid or mismatched supplied content must be rejected
        await expect(
            GovernedArtifactService.Instance.BuildInitialContentIsolated('Image Production', 'Bad', '# Not JSON'),
        ).rejects.toThrow(/Invalid Media artifact JSON/);

        const audioJson = (
            await GovernedArtifactService.Instance.BuildInitialContentIsolated('Audio Production', 'Audio Only')
        ).content;
        await expect(
            GovernedArtifactService.Instance.BuildInitialContentIsolated('Image Production', 'Wrong Kind', audioJson),
        ).rejects.toThrow(/expected MediaKind "image"/);
    });

    it('rejects svg outputFormat in set_brief and omits svg from request_rendition schema (F-6)', async () => {
        const lib = new MediaToolLibrary();
        const imgSpec = CreateImageMediaProjectSpec('img-f6', 'Hero', {
            Objective: 'Launch',
            Audience: 'Buyers',
            Subject: 'Studio',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });
        const svgRes = await lib.InvokeTool(
            'set_brief',
            { brief: { OutputFormat: 'svg' } },
            JSON.stringify(imgSpec),
            makeContext(),
        );
        expect(svgRes.success).toBe(false);
        expect(svgRes.errorMessage).toContain('OutputFormat');

        const reqDef = lib.GetToolList().find((t) => t.name === 'request_rendition');
        const fmtDesc = String((reqDef?.inputSchema?.properties as Record<string, { description?: string }>)?.format?.description ?? '');
        expect(fmtDesc).not.toContain('svg');
    });

    it('returns success: false for Failed, Unsupported, Cancelled renditions and invalid UpdatedSpec (F-9)', async () => {
        const lib = new MediaToolLibrary();
        const imgSpec = CreateImageMediaProjectSpec('img-f9', 'Hero', {
            Objective: 'Launch',
            Audience: 'Buyers',
            Subject: 'Studio',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });
        const content = JSON.stringify(imgSpec);
        const ctx = makeContext();

        for (const status of ['Failed', 'Unsupported', 'Cancelled'] as const) {
            RegisterMediaToolRuntimeHost({
                RequestRendition: vi.fn().mockResolvedValue({
                    Queued: false,
                    Status: status,
                    Message: `Render ${status.toLowerCase()} reason.`,
                }),
            });
            const res = await lib.InvokeTool('request_rendition', {}, content, ctx);
            expect(res.success).toBe(false);
            expect(res.errorMessage).toContain(status.toLowerCase());
            expect((res.data as { Status: string }).Status).toBe(status);
        }

        // Invalid UpdatedSpec from host MUST return an error instead of being silently dropped
        const corruptedSpec = structuredClone(imgSpec);
        corruptedSpec.Image.CreativeBrief.Subject = 'data:image/png;base64,iVBORw0KGgo=';
        RegisterMediaToolRuntimeHost({
            RequestRendition: vi.fn().mockResolvedValue({
                Queued: false,
                Status: 'Ready',
                Message: 'Done',
                UpdatedSpec: corruptedSpec,
            }),
        });
        const invalidSpecRes = await lib.InvokeTool('request_rendition', {}, content, ctx);
        expect(invalidSpecRes.success).toBe(false);
        expect(invalidSpecRes.errorMessage).toContain('invalid UpdatedSpec');
    });

    it('passes Video CompanyID into Brand Kit pre-check so single-kit companies auto-apply without blocking (F-10)', async () => {
        const COMPANY_A_ID = '77777777-7777-4777-8777-777777777777';
        const lib = new MediaToolLibrary();
        const requestRenditionSpy = vi.fn().mockResolvedValue({
            Queued: false,
            Status: 'Ready',
            RenditionID: 'rend-co-a',
            FileID: '88888888-8888-4888-8888-888888888888',
            Message: 'Rendered.',
        });
        const resolveBrandKitsSpy = vi.fn().mockImplementation(async (req: { CompanyID?: string }) => {
            if (req.CompanyID === COMPANY_A_ID) {
                return [makeBrandKit(KIT_A_ID, 'Company A Kit')];
            }
            return [makeBrandKit(KIT_A_ID, 'Company A Kit'), makeBrandKit(KIT_B_ID, 'Company B Kit')];
        });
        RegisterMediaToolRuntimeHost({
            RequestRendition: requestRenditionSpy,
            ResolveBrandKits: resolveBrandKitsSpy,
        });

        const videoSpec = CreateVideoMediaProjectSpec(
            'vid-co-a',
            'Company A Film',
            {
                OneSentence: 'Update for Company A',
                Audience: 'Team',
                Purpose: 'Inform',
                TargetDurationTicks: 10000,
                Formats: ['16:9'],
            },
            { CompanyID: COMPANY_A_ID },
        );

        const res = await lib.InvokeTool('request_rendition', {}, JSON.stringify(videoSpec), makeContext());
        expect(res.success, res.errorMessage).toBe(true);
        expect(resolveBrandKitsSpy).toHaveBeenCalledWith(
            expect.objectContaining({ CompanyID: COMPANY_A_ID }),
        );
        expect(requestRenditionSpy).toHaveBeenCalledOnce();
    });

    it('persists paid partial image variants through ArtifactToolManager on Failed/Cancelled outcomes with UpdatedSpec while keeping success:false without UpdatedSpec (F-1)', async () => {
        const imgSpec = CreateImageMediaProjectSpec('img-partial-f1', 'Campaign Gallery', {
            Objective: 'Launch visuals',
            Audience: 'Buyers',
            Subject: 'Studio product render',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });

        const buildPartialSpec = () => {
            const partial = structuredClone(imgSpec);
            const now = '2026-12-29T00:00:00.000Z';
            partial.Image.IterationsById['iter-partial-1'] = {
                IterationID: 'iter-partial-1',
                OrderKey: 'V',
                ParentIterationID: null,
                Prompt: 'Studio product render',
                EditMode: 'generate',
                ModelName: 'GeminiImage',
                CreatedAt: now,
            };
            partial.Image.VariantsById['var-1'] = {
                VariantID: 'var-1',
                IterationID: 'iter-partial-1',
                RenditionID: '90000000-0000-4000-8000-000000000001',
                FileID: '91000000-0000-4000-8000-000000000001',
                Width: 1536,
                Height: 864,
                Format: 'png',
                IsSelected: true,
                IsPublished: false,
                Label: 'Variant 1',
                CreatedAt: now,
            };
            partial.Image.VariantsById['var-2'] = {
                VariantID: 'var-2',
                IterationID: 'iter-partial-1',
                RenditionID: '90000000-0000-4000-8000-000000000002',
                FileID: '91000000-0000-4000-8000-000000000002',
                Width: 1536,
                Height: 864,
                Format: 'png',
                IsSelected: false,
                IsPublished: false,
                Label: 'Variant 2',
                CreatedAt: now,
            };
            partial.RenditionsById = {
                '90000000-0000-4000-8000-000000000001': {
                    RenditionID: '90000000-0000-4000-8000-000000000001',
                    FileID: '91000000-0000-4000-8000-000000000001',
                    RecipeKey: 'image-16x9-png',
                    Format: 'png',
                    Width: 1536,
                    Height: 864,
                    Status: 'Ready',
                    CreatedAt: now,
                },
                '90000000-0000-4000-8000-000000000002': {
                    RenditionID: '90000000-0000-4000-8000-000000000002',
                    FileID: '91000000-0000-4000-8000-000000000002',
                    RecipeKey: 'image-16x9-png-slot-2',
                    Format: 'png',
                    Width: 1536,
                    Height: 864,
                    Status: 'Ready',
                    CreatedAt: now,
                },
            };
            return partial;
        };

        // 1. Direct MediaToolLibrary check for both Failed and Cancelled with UpdatedSpec
        const lib = new MediaToolLibrary();
        for (const [hostStatus, expectedStatus] of [
            ['Failed', 'PartiallyFailed'],
            ['Cancelled', 'PartiallyCancelled'],
        ] as const) {
            RegisterMediaToolRuntimeHost({
                RequestRendition: vi.fn().mockResolvedValue({
                    Queued: false,
                    Status: hostStatus,
                    RenditionID: '90000000-0000-4000-8000-000000000001',
                    FileID: '91000000-0000-4000-8000-000000000001',
                    Message: 'Storage 503 while saving variant 3 of 4.',
                    UpdatedSpec: buildPartialSpec(),
                }),
            });
            const directRes = await lib.InvokeTool('request_rendition', { variantCount: 4 }, JSON.stringify(imgSpec), makeContext());
            expect(directRes.success).toBe(true);
            const directData = directRes.data as {
                Status: string;
                OriginalStatus: string;
                PartialFailure: boolean;
                Warning: string;
                warnings: string[];
                FailureMessage: string;
                updatedContent: string;
            };
            expect(directData.Status).toBe(expectedStatus);
            expect(directData.OriginalStatus).toBe(hostStatus);
            expect(directData.PartialFailure).toBe(true);
            expect(directData.Warning).toContain('variant 3 of 4');
            expect(directData.warnings).toHaveLength(1);
            expect(directData.FailureMessage).toContain('variant 3 of 4');
            const parsedDirect = JSON.parse(directData.updatedContent) as Extract<MediaProjectSpec, { MediaKind: 'image' }>;
            expect(Object.keys(parsedDirect.Image.VariantsById)).toEqual(['var-1', 'var-2']);
        }

        // 2. End-to-end through ArtifactToolManager: variants 1-2 MUST be saved to MJ: Artifact Versions & in-memory entry!
        const savedVersions: Array<{ VersionNumber: number; Content: string }> = [];
        const userId = '44444444-4444-4444-8444-444444444444';
        const mockUser = { ID: userId, Name: 'Producer', Email: 'producer@example.com' } as UserInfo;
        const mockProvider = {
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Artifacts') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: ARTIFACT_ID,
                                Name: 'Campaign Gallery',
                                UserID: userId,
                                DelegateEntityID: null,
                                DelegateRecordID: null,
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: '88888888-0000-4000-8000-000000000001',
                                VersionNumber: 1,
                                ContentMode: 'Text',
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
            GetEntityObject: vi.fn(async <T extends BaseEntity>(entityName: string) => {
                if (entityName !== 'MJ: Artifact Versions') {
                    throw new Error(`Unexpected entity ${entityName}`);
                }
                const state: Record<string, unknown> = {
                    ID: '88888888-0000-4000-8000-000000000002',
                    LatestResult: { Success: true, CompleteMessage: '' },
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => {
                        savedVersions.push({
                            VersionNumber: Number(state['VersionNumber']),
                            Content: String(state['Content']),
                        });
                        return true;
                    }),
                };
                return new Proxy(state, {
                    get(target, prop) {
                        return target[prop as string];
                    },
                    set(target, prop, value) {
                        target[prop as string] = value;
                        return true;
                    },
                }) as unknown as T;
            }),
        } as unknown as IMetadataProvider;

        RegisterMediaToolRuntimeHost({
            RequestRendition: vi.fn().mockResolvedValue({
                Queued: false,
                Status: 'Failed',
                RenditionID: '90000000-0000-4000-8000-000000000001',
                FileID: '91000000-0000-4000-8000-000000000001',
                Message: 'Transcoding failed on variant 3 of 4.',
                UpdatedSpec: buildPartialSpec(),
            }),
        });

        const manager = new ArtifactToolManager();
        manager.Initialize(
            [
                {
                    name: 'Campaign Gallery',
                    typeName: 'Image Production',
                    toolLibraryClass: 'MediaToolLibrary',
                    artifactId: ARTIFACT_ID,
                    versionId: '88888888-0000-4000-8000-000000000001',
                    versionNumber: 1,
                    content: JSON.stringify(imgSpec),
                },
            ],
            {
                contextUser: mockUser,
                provider: mockProvider,
                getAgentRun: () => ({ ID: 'run-media-f1', Agent: 'Media Producer' }),
            },
        );

        const storedCall = await manager.ExecuteSingleToolCall({
            artifactId: 'A',
            tool: 'request_rendition',
            input: { variantCount: 4 },
        });
        expect(storedCall.result.success).toBe(true);
        const callData = storedCall.result.data as {
            Status: string;
            PartialFailure: boolean;
            warnings: string[];
            persisted: boolean;
            versionNumber: number;
            updatedContent?: string;
        };
        expect(callData.Status).toBe('PartiallyFailed');
        expect(callData.PartialFailure).toBe(true);
        expect(callData.persisted).toBe(true);
        expect(callData.versionNumber).toBe(2);
        expect(callData.updatedContent).toBeUndefined();
        expect(callData.warnings.join(' ')).toContain('variant 3 of 4');

        // Persisted MJ: Artifact Versions row MUST contain both already-paid variants and the iteration!
        expect(savedVersions).toHaveLength(1);
        const persistedSpec = JSON.parse(savedVersions[0].Content) as Extract<MediaProjectSpec, { MediaKind: 'image' }>;
        expect(Object.keys(persistedSpec.Image.IterationsById)).toContain('iter-partial-1');
        expect(Object.keys(persistedSpec.Image.VariantsById).sort()).toEqual(['var-1', 'var-2']);
        expect(Object.keys(persistedSpec.RenditionsById ?? {})).toHaveLength(2);

        // Subsequent passive read through ArtifactToolManager sees the persisted partial variants
        const readAfter = await manager.ExecuteSingleToolCall({
            artifactId: 'A',
            tool: 'get_media_project',
            input: {},
        });
        expect(readAfter.result.success).toBe(true);
        expect((readAfter.result.data as { imageSummary: { variantCount: number } }).imageSummary.variantCount).toBe(2);

        // 3. Failure WITHOUT UpdatedSpec MUST still return success: false and NOT persist a new version
        RegisterMediaToolRuntimeHost({
            RequestRendition: vi.fn().mockResolvedValue({
                Queued: false,
                Status: 'Failed',
                Message: 'Provider returned no images.',
            }),
        });
        const hardFail = await manager.ExecuteSingleToolCall({
            artifactId: 'A',
            tool: 'request_rendition',
            input: { variantCount: 2 },
        });
        expect(hardFail.result.success).toBe(false);
        expect(hardFail.result.errorMessage).toContain('Provider returned no images');
        expect(savedVersions).toHaveLength(1);

        // 4. GovernedArtifactService.MutateGovernedArtifact ALSO persists paid partial variants and surfaces warnings!
        const governedSavedContents: string[] = [];
        RegisterMediaToolRuntimeHost({
            RequestRendition: vi.fn().mockResolvedValue({
                Queued: false,
                Status: 'Failed',
                RenditionID: '90000000-0000-4000-8000-000000000001',
                FileID: '91000000-0000-4000-8000-000000000001',
                Message: 'Transcoding failed on variant 3 of 4.',
                UpdatedSpec: buildPartialSpec(),
            }),
        });
        const governedProvider = {
            RunView: vi.fn(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Artifacts') {
                    return {
                        Success: true,
                        Results: [{ ID: ARTIFACT_ID, Name: 'Campaign Gallery', TypeID: 'type-img', Type: 'Image Production' }],
                        TotalRowCount: 1,
                    };
                }
                if (params.EntityName === 'MJ: Artifact Types') {
                    return {
                        Success: true,
                        Results: [{
                            ID: 'type-img',
                            Name: 'Image Production',
                            ContentType: 'application/vnd.mj.image-production+json',
                            DriverClass: 'MediaStudioViewerPlugin',
                            ToolLibraryClass: 'MediaToolLibrary',
                            IsEnabled: true,
                        }],
                        TotalRowCount: 1,
                    };
                }
                if (params.EntityName === 'MJ: Artifact Versions') {
                    return {
                        Success: true,
                        Results: [{
                            ID: '88888888-0000-4000-8000-000000000001',
                            VersionNumber: 1,
                            Name: 'Campaign Gallery',
                            ContentMode: 'Text',
                            Content: JSON.stringify(imgSpec),
                            Configuration: '{}',
                            MimeType: 'application/vnd.mj.image-production+json',
                        }],
                        TotalRowCount: 1,
                    };
                }
                return { Success: true, Results: [], TotalRowCount: 0 };
            }),
            GetEntityObject: vi.fn(async () => ({
                ID: '88888888-0000-4000-8000-000000000003',
                NewRecord: () => true,
                Save: async function (this: { Content?: string }) {
                    if (typeof this.Content === 'string') {
                        governedSavedContents.push(this.Content);
                    }
                    return true;
                },
            })),
        } as unknown as IMetadataProvider;
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: ARTIFACT_ID,
            UserID: userId,
            IsOwner: true,
            CanRead: true,
            CanEdit: true,
            CanDelete: true,
            CanShare: true,
            HasDirectPermissions: true,
            GrantedBy: 'owner',
        });

        const governedOutcome = await GovernedArtifactService.Instance.MutateGovernedArtifact({
            provider: governedProvider,
            contextUser: mockUser,
            artifactId: ARTIFACT_ID,
            tool: 'request_rendition',
            input: { variantCount: 4 },
            agentRunId: 'run-gov-f1',
            agentName: 'Media Producer',
        });
        expect(governedOutcome.success, governedOutcome.errorMessage).toBe(true);
        expect(governedOutcome.warnings?.join(' ')).toContain('variant 3 of 4');
        expect(governedSavedContents).toHaveLength(1);
        const govSpec = JSON.parse(governedSavedContents[0]) as Extract<MediaProjectSpec, { MediaKind: 'image' }>;
        expect(Object.keys(govSpec.Image.VariantsById).sort()).toEqual(['var-1', 'var-2']);
    });

    it('records Parameters.RequestedModelName in propose_image_iteration only when modelName is explicitly supplied (F-3)', async () => {
        const lib = new MediaToolLibrary();
        const imgSpec = CreateImageMediaProjectSpec('img-f3-prop', 'Model Pin Proposal', {
            Objective: 'Test',
            Audience: 'Team',
            Subject: 'Diagram',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });

        const withModel = await lib.InvokeTool(
            'propose_image_iteration',
            { iterationId: 'iter-pinned', prompt: 'Pinned prompt', modelName: 'FLUX.1 Pro' },
            JSON.stringify(imgSpec),
            makeContext(),
        );
        expect(withModel.success, withModel.errorMessage).toBe(true);
        const parsedWith = JSON.parse(String((withModel.data as { updatedContent: string }).updatedContent)) as Extract<
            MediaProjectSpec,
            { MediaKind: 'image' }
        >;
        expect(parsedWith.Image.IterationsById['iter-pinned'].ModelName).toBe('FLUX.1 Pro');
        expect(parsedWith.Image.IterationsById['iter-pinned'].Parameters?.['RequestedModelName']).toBe('FLUX.1 Pro');

        const withoutModel = await lib.InvokeTool(
            'propose_image_iteration',
            { iterationId: 'iter-auto', prompt: 'Auto failover prompt' },
            JSON.stringify(imgSpec),
            makeContext(),
        );
        expect(withoutModel.success, withoutModel.errorMessage).toBe(true);
        const parsedWithout = JSON.parse(
            String((withoutModel.data as { updatedContent: string }).updatedContent),
        ) as Extract<MediaProjectSpec, { MediaKind: 'image' }>;
        expect(parsedWithout.Image.IterationsById['iter-auto'].ModelName).toBeUndefined();
        expect(parsedWithout.Image.IterationsById['iter-auto'].Parameters).toBeUndefined();
    });

    it('propagates cancellationToken through MediaToolLibrary, ArtifactToolManager, and GovernedArtifactService and short-circuits pre-aborted signals before spending (F-4)', async () => {
        const lib = new MediaToolLibrary();
        const imgSpec = CreateImageMediaProjectSpec('img-f4-cancel', 'Cancel Propagation', {
            Objective: 'Test cancellation',
            Audience: 'Team',
            Subject: 'Editorial visual',
            StylePreset: 'editorial',
            AspectRatio: '16:9',
            OutputFormat: 'png',
        });

        // 1. Live signal is forwarded through MediaToolLibrary -> IMediaToolRuntimeHost.RequestRendition
        const liveController = new AbortController();
        const requestRenditionSpy = vi.fn().mockResolvedValue({
            Queued: false,
            Status: 'Ready',
            RenditionID: '90000000-0000-4000-8000-000000000099',
            FileID: '91000000-0000-4000-8000-000000000099',
            Message: 'Done',
        });
        const resolveBrandKitsSpy = vi.fn().mockResolvedValue([]);
        RegisterMediaToolRuntimeHost({
            RequestRendition: requestRenditionSpy,
            ResolveBrandKits: resolveBrandKitsSpy,
        });

        const okRes = await lib.InvokeTool(
            'request_rendition',
            {},
            JSON.stringify(imgSpec),
            makeContext({ cancellationToken: liveController.signal }),
        );
        expect(okRes.success, okRes.errorMessage).toBe(true);
        expect(requestRenditionSpy).toHaveBeenCalledTimes(1);
        expect(requestRenditionSpy.mock.calls[0][0].CancellationToken).toBe(liveController.signal);

        // 2. Pre-aborted signal short-circuits BEFORE ResolveBrandKits and RequestRendition (0 spend)
        const abortedController = new AbortController();
        abortedController.abort();
        const preAborted = await lib.InvokeTool(
            'request_rendition',
            {},
            JSON.stringify(imgSpec),
            makeContext({ cancellationToken: abortedController.signal }),
        );
        expect(preAborted.success).toBe(false);
        expect((preAborted.data as { Status: string }).Status).toBe('Cancelled');
        expect(resolveBrandKitsSpy).toHaveBeenCalledTimes(1);
        expect(requestRenditionSpy).toHaveBeenCalledTimes(1);

        // 3. ArtifactToolManager propagates cancellationToken from Initialize() to MediaToolLibrary
        const ARTIFACT_ID = '77777777-0000-4000-8000-000000000044';
        const mockUser = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Editor', Email: 'editor@example.com' } as UserInfo;
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: ARTIFACT_ID,
            UserID: mockUser.ID,
            IsOwner: true,
            CanRead: true,
            CanEdit: true,
            CanDelete: true,
            CanShare: true,
            HasDirectPermissions: true,
            GrantedBy: 'owner',
        });
        const managerSignalController = new AbortController();
        const manager = new ArtifactToolManager();
        manager.Initialize(
            [
                {
                    name: 'Cancel Test Media',
                    typeName: 'Image Production',
                    toolLibraryClass: 'MediaToolLibrary',
                    artifactId: ARTIFACT_ID,
                    versionId: '88888888-0000-4000-8000-000000000044',
                    versionNumber: 1,
                    content: JSON.stringify(imgSpec),
                },
            ],
            {
                contextUser: mockUser,
                provider: {} as IMetadataProvider,
                cancellationToken: managerSignalController.signal,
            },
        );
        const mgrRes = await manager.ExecuteSingleToolCall({
            artifactId: 'A',
            tool: 'request_rendition',
            input: {},
        });
        expect(mgrRes.result.success, mgrRes.result.errorMessage).toBe(true);
        expect(requestRenditionSpy).toHaveBeenCalledTimes(2);
        expect(requestRenditionSpy.mock.calls[1][0].CancellationToken).toBe(managerSignalController.signal);
    });

    it('supports set_narration_settings and extended set_speaker TTS model/tuning fields while invalidating stale audio', async () => {
        const lib = new MediaToolLibrary();
        const audioSpec = CreateAudioMediaProjectSpec('aud-tts-cfg', 'TTS Configurable Briefing', {
            Title: 'TTS Configurable Briefing',
            Objective: 'Verify catalog TTS settings mutation',
            Audience: 'Executives',
            FormatStyle: 'briefing',
        });
        audioSpec.Audio.BeatsById['beat-1'] = { BeatID: 'beat-1', OrderKey: 'V', Label: 'Opening', DurationTicks: 5000 };
        audioSpec.Audio.NarrationLinesById['line-1'] = 'Quarterly highlights.';
        audioSpec.Audio.LineMetaById['line-1'] = {
            LineID: 'line-1',
            BeatID: 'beat-1',
            OrderKey: 'V',
            SpeakerID: 'spk-1',
            AudioFileID: '77777777-7777-4777-8777-777777777777',
            StagedPath: 'audio/narration-stem-old.mp3',
            DurationTicks: 3000,
        };

        const ctx = makeContext();
        const settingsRes = await lib.InvokeTool(
            'set_narration_settings',
            {
                inheritFromBrandKit: false,
                ttsModelId: 'F2B9433E-F36B-1410-8DA0-00021F8B792E',
                ttsModelName: 'OpenAI TTS',
                ttsVendorName: 'OpenAI',
                voiceId: 'coral',
                voiceName: 'Coral',
                speed: 1.05,
                instructions: 'Warm executive broadcast',
            },
            JSON.stringify(audioSpec),
            ctx,
        );
        expect(settingsRes.success, settingsRes.errorMessage).toBe(true);
        const afterSettings = JSON.parse(
            String((settingsRes.data as { updatedContent: string }).updatedContent),
        ) as Extract<MediaProjectSpec, { MediaKind: 'audio' }>;
        expect(afterSettings.Audio.NarrationSettings).toEqual(
            expect.objectContaining({
                InheritFromBrandKit: false,
                TTSModelID: 'F2B9433E-F36B-1410-8DA0-00021F8B792E',
                TTSModelName: 'OpenAI TTS',
                VoiceID: 'coral',
                Speed: 1.05,
                Instructions: 'Warm executive broadcast',
            }),
        );
        expect(afterSettings.Audio.LineMetaById['line-1'].AudioFileID).toBeUndefined();

        const spkRes = await lib.InvokeTool(
            'set_speaker',
            {
                speakerId: 'spk-1',
                name: 'Claire Dubois',
                ttsModelId: 'F2B9433E-F36B-1410-8DA0-00021F8B792E',
                ttsModelName: 'OpenAI TTS',
                provider: 'OpenAI',
                voiceId: 'sage',
                voiceName: 'Sage',
                instructions: 'Calm analytical tone',
            },
            JSON.stringify(afterSettings),
            ctx,
        );
        expect(spkRes.success, spkRes.errorMessage).toBe(true);
        const afterSpk = JSON.parse(
            String((spkRes.data as { updatedContent: string }).updatedContent),
        ) as Extract<MediaProjectSpec, { MediaKind: 'audio' }>;
        expect(afterSpk.Audio.SpeakersById['spk-1'].TTSModelID).toBe('F2B9433E-F36B-1410-8DA0-00021F8B792E');
        expect(afterSpk.Audio.SpeakersById['spk-1'].VoiceName).toBe('Sage');
        expect(afterSpk.Audio.SpeakersById['spk-1'].Instructions).toBe('Calm analytical tone');
    });
});
