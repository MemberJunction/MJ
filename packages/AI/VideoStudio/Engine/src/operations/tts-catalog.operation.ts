/**
 * @fileoverview Server implementations of `MediaStudio.GetTTSCatalog` and
 * `MediaStudio.PreviewTTSVoice` Remote Operations.
 *
 * - `MediaStudio.GetTTSCatalog`: reads active TTS models from `AIEngine.Instance`, evaluates
 *   credential readiness per inference vendor via `BaseModelRunner.HasCredentialsAvailable`,
 *   performs bounded live voice discovery (`BaseTextToSpeech.GetVoices`) for configured drivers,
 *   and merges discovered voices with curated L0 defaults so Media Studio always presents rich,
 *   model-aware voice pickers.
 * - `MediaStudio.PreviewTTSVoice`: synthesizes a short sample clip (`<= 240` chars) through
 *   `AITextToSpeechRunner` using the requested `ModelID`, optional `VendorID`, `VoiceID`, and
 *   capability-clamped tuning settings, returning base64 audio + MIME type.
 *
 * @module @memberjunction/video-studio
 */

import { BaseTextToSpeech, type VoiceInfo, type VoiceSettings } from '@memberjunction/ai';
import { AIPromptParams } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import { AITextToSpeechRunner } from '@memberjunction/ai-prompts';
import {
    ClampTTSSettingsForCapabilities,
    GetDefaultCatalogVoicesForDriver,
    InferTTSCapabilities,
    InferTTSModelTiers,
    IsSafeAudioPreviewUrl,
    MergeTTSVoices,
    SortCatalogTTSModels,
    type MediaTTSModelOption,
    type MediaTTSVendorOption,
    type MediaTTSVoiceGender,
    type MediaTTSVoiceOption,
} from '@memberjunction/artifacts-core';
import { BaseRemotableOperation, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    MEDIA_STUDIO_GET_TTS_CATALOG_KEY,
    MEDIA_STUDIO_PREVIEW_TTS_VOICE_KEY,
    MediaStudioGetTTSCatalogOperation,
    MediaStudioPreviewTTSVoiceOperation,
    type MediaStudioGetTTSCatalogInput,
    type MediaStudioGetTTSCatalogOutput,
    type MediaStudioPreviewTTSVoiceInput,
    type MediaStudioPreviewTTSVoiceOutput,
} from '@memberjunction/core-entities';
import { MJGlobal, NormalizeUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

/** Default preview sentence synthesized when the caller does not pass custom preview text. */
export const DEFAULT_TTS_PREVIEW_TEXT =
    'Welcome to MemberJunction Media Studio. Here is how this voice sounds for your upcoming production.';

/** Hard character ceiling on preview synthesis text so preview calls remain fast and low-cost. */
export const MAX_TTS_PREVIEW_TEXT_CHARS = 240; // Caps voice audition requests to a ~15-second clip

/** Timeout for live `driver.GetVoices()` discovery per provider driver (milliseconds). */
const VOICE_DISCOVERY_TIMEOUT_MS = 3_500; // Keeps catalog listing responsive even if a vendor API is slow

/** TTL for cached live driver voice lists per `(driverClass, vendorId)` (milliseconds). */
const VOICE_CACHE_TTL_MS = 5 * 60 * 1_000; // 5-minute TTL avoids hammering vendor /voices endpoints

/** Timeout for a single TTS voice preview synthesis request (milliseconds). */
const PREVIEW_SYNTHESIS_TIMEOUT_MS = 20_000; // Bounds preview latency before returning an actionable error

/** Maximum entries retained in the in-process live voice cache across users/vendors. */
const MAX_VOICE_CACHE_ENTRIES = 128; // Bounds in-process memory usage for multi-tenant MJAPI servers

interface CachedVoicesEntry {
    ExpiresAt: number;
    Voices: MediaTTSVoiceOption[];
}

const liveVoiceCache = new Map<string, CachedVoicesEntry>();

/** Clears the in-process live voice discovery cache (useful in tests). */
export function ResetMediaStudioTTSVoiceCache(): void {
    liveVoiceCache.clear();
}

/**
 * Thin subclass exposing `BaseModelRunner`'s credential checks using the exact same platform
 * credential + environment key precedence that `AITextToSpeechRunner` uses during execution.
 */
class TTSCatalogCredentialInspector extends AITextToSpeechRunner {
    public HasVendorCredentials(
        driverClass: string,
        promptId: string | undefined,
        modelId: string,
        vendorId: string | undefined,
        contextUser: UserInfo,
    ): boolean {
        const params = new AIPromptParams();
        params.contextUser = contextUser;
        return this.HasCredentialsAvailable(driverClass, promptId, modelId, vendorId, params);
    }

    public async ResolveVendorAPIKey(
        driverClass: string,
        promptId: string | undefined,
        modelId: string,
        vendorId: string | undefined,
        contextUser: UserInfo,
    ): Promise<string | null> {
        try {
            const params = new AIPromptParams();
            params.contextUser = contextUser;
            const key = await this.ResolveCredentialForExecution(driverClass, promptId, modelId, vendorId, params);
            return key?.trim() || null;
        } catch {
            return null;
        }
    }
}

function isTtsCatalogModelType(modelType: string | null | undefined): boolean {
    const normalized = (modelType ?? '').trim().toLowerCase();
    return normalized === 'tts' || normalized === 'audio generation';
}

function detectAudioMimeType(audioBytes: Buffer): string {
    if (
        audioBytes.byteLength >= 12 &&
        audioBytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
        audioBytes.subarray(8, 12).toString('ascii') === 'WAVE'
    ) {
        return 'audio/wav';
    }
    if (audioBytes.byteLength >= 4 && audioBytes.subarray(0, 4).toString('ascii') === 'OggS') {
        return 'audio/ogg';
    }
    if (audioBytes.byteLength >= 4 && audioBytes.subarray(0, 4).toString('ascii') === 'fLaC') {
        return 'audio/flac';
    }
    return 'audio/mpeg';
}

function extractVoiceLabelField(labels: object[] | undefined, key: string): string | undefined {
    if (!Array.isArray(labels)) {
        return undefined;
    }
    for (const entry of labels) {
        if (!entry || typeof entry !== 'object') {
            continue;
        }
        const record = entry as Record<string, unknown>;
        const val = record[key];
        if (typeof val === 'string' && val.trim().length > 0) {
            return val.trim();
        }
    }
    return undefined;
}

function normalizeVoiceGender(raw: string | undefined): MediaTTSVoiceGender | undefined {
    const lower = raw?.trim().toLowerCase();
    if (lower === 'female' || lower === 'male' || lower === 'neutral') {
        return lower;
    }
    return undefined;
}

function mapDriverVoiceToOption(voice: VoiceInfo): MediaTTSVoiceOption | null {
    const id = voice.id?.trim();
    if (!id) {
        return null;
    }
    const name = voice.name?.trim() || id;
    const rawGender = extractVoiceLabelField(voice.labels, 'gender');
    const gender = normalizeVoiceGender(rawGender);
    const accent = extractVoiceLabelField(voice.labels, 'accent');
    const style =
        extractVoiceLabelField(voice.labels, 'use_case') ??
        extractVoiceLabelField(voice.labels, 'description');
    const tags: string[] = [];
    if (gender) tags.push(gender);
    if (accent) tags.push(accent);
    if (style) tags.push(style);
    if (voice.category?.trim() && !tags.includes(voice.category.trim())) {
        tags.push(voice.category.trim());
    }
    const safePreviewUrl =
        voice.previewUrl?.trim() && IsSafeAudioPreviewUrl(voice.previewUrl.trim())
            ? voice.previewUrl.trim()
            : undefined;
    return {
        VoiceID: id,
        Name: name,
        ...(voice.description?.trim() ? { Description: voice.description.trim() } : {}),
        ...(gender ? { Gender: gender } : {}),
        ...(accent ? { Accent: accent } : {}),
        ...(style ? { Style: style } : {}),
        ...(tags.length > 0 ? { Tags: tags } : {}),
        ...(safePreviewUrl ? { PreviewUrl: safePreviewUrl } : {}),
        ...(voice.category?.trim() ? { Category: voice.category.trim() } : {}),
    };
}

async function discoverDriverVoicesWithTimeout(
    driverClass: string,
    apiKey: string,
): Promise<MediaTTSVoiceOption[]> {
    const resolved = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseTextToSpeech>(
        BaseTextToSpeech,
        driverClass,
        apiKey,
    );
    if (!resolved.Resolved || !resolved.Instance || typeof resolved.Instance.GetVoices !== 'function') {
        return [];
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const rawVoices = await Promise.race<VoiceInfo[]>([
            resolved.Instance.GetVoices(),
            new Promise<VoiceInfo[]>((_, reject) => {
                timer = setTimeout(
                    () => reject(new Error(`Voice discovery timed out for ${driverClass}`)),
                    VOICE_DISCOVERY_TIMEOUT_MS,
                );
            }),
        ]);
        if (!Array.isArray(rawVoices)) {
            return [];
        }
        return rawVoices
            .map(mapDriverVoiceToOption)
            .filter((voice): voice is MediaTTSVoiceOption => voice !== null);
    } catch {
        return [];
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    }
}

/**
 * Server-side implementation of `MediaStudio.GetTTSCatalog`.
 */
@RegisterClass(BaseRemotableOperation, MEDIA_STUDIO_GET_TTS_CATALOG_KEY)
export class MediaStudioGetTTSCatalogServerOperation extends MediaStudioGetTTSCatalogOperation {
    protected override async Authorize(_input: MediaStudioGetTTSCatalogInput, user: UserInfo): Promise<boolean> {
        return Boolean(user?.ID);
    }

    protected override async InternalExecute(
        input: MediaStudioGetTTSCatalogInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<MediaStudioGetTTSCatalogOutput> {
        await AIEngine.Instance.Config(false, user, provider);
        const engine = AIEngine.Instance;
        const inspector = new TTSCatalogCredentialInspector();
        const carrierPrompt = engine.Prompts.find(
            (p) => p.Name?.trim().toLowerCase() === AITextToSpeechRunner.DEFAULT_PROMPT_NAME.toLowerCase(),
        );
        const includeUnconfigured = input?.IncludeUnconfigured !== false;
        const refreshVoices = input?.RefreshVoices !== false;

        const activeTtsModels = (engine.Models ?? []).filter(
            (m) =>
                m?.IsActive &&
                isTtsCatalogModelType(m.AIModelType) &&
                Array.isArray(m.ModelVendors) &&
                m.ModelVendors.some((mv) => mv?.Status === 'Active' && engine.IsInferenceProvider(mv)),
        );

        const options: MediaTTSModelOption[] = [];
        for (const model of activeTtsModels) {
            const activeVendors = model.ModelVendors
                .filter((mv) => mv?.Status === 'Active' && engine.IsInferenceProvider(mv))
                .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));

            const vendors: MediaTTSVendorOption[] = activeVendors.map((mv) => ({
                VendorID: mv.VendorID,
                VendorName: mv.Vendor?.trim() || mv.DriverClass || 'Vendor',
                DriverClass: mv.DriverClass?.trim() || '',
                ...(mv.APIName?.trim() ? { APIName: mv.APIName.trim() } : {}),
                Priority: mv.Priority ?? 0,
                IsConfigured: mv.DriverClass
                    ? inspector.HasVendorCredentials(mv.DriverClass, carrierPrompt?.ID, model.ID, mv.VendorID, user)
                    : false,
            }));

            const isConfigured = vendors.some((v) => v.IsConfigured);
            if (!includeUnconfigured && !isConfigured) {
                continue;
            }

            const primaryVendor = vendors.find((v) => v.IsConfigured) ?? vendors[0];
            const driverClass = primaryVendor?.DriverClass ?? '';
            const apiName = primaryVendor?.APIName ?? model.APIName ?? undefined;
            const capabilities = InferTTSCapabilities(driverClass, apiName, model.Name);
            const tiers = InferTTSModelTiers(model.Name, apiName, model.PowerRank ?? 0);
            const curatedVoices = GetDefaultCatalogVoicesForDriver(driverClass, apiName);

            let liveVoices: MediaTTSVoiceOption[] = [];
            if (refreshVoices && primaryVendor?.IsConfigured && driverClass) {
                liveVoices = await this.getCachedOrLiveVoices(
                    inspector,
                    driverClass,
                    carrierPrompt?.ID,
                    model.ID,
                    primaryVendor.VendorID,
                    user,
                );
            }

            options.push({
                ModelID: model.ID,
                ModelName: model.Name,
                ...(model.Description?.trim() ? { Description: model.Description.trim() } : {}),
                ...(apiName ? { APIName: apiName } : {}),
                PowerRank: model.PowerRank ?? 0,
                IsActive: true,
                QualityTier: tiers.QualityTier,
                LatencyTier: tiers.LatencyTier,
                Vendors: vendors,
                Capabilities: capabilities,
                Voices: MergeTTSVoices(liveVoices, curatedVoices),
            });
        }

        return {
            Success: true,
            Models: SortCatalogTTSModels(options),
        };
    }

    private async getCachedOrLiveVoices(
        inspector: TTSCatalogCredentialInspector,
        driverClass: string,
        promptId: string | undefined,
        modelId: string,
        vendorId: string,
        user: UserInfo,
    ): Promise<MediaTTSVoiceOption[]> {
        const cacheKey = `${NormalizeUUID(user.ID)}::${driverClass}::${NormalizeUUID(vendorId)}`;
        const cached = liveVoiceCache.get(cacheKey);
        if (cached && cached.ExpiresAt > Date.now()) {
            return cached.Voices;
        }
        const apiKey = await inspector.ResolveVendorAPIKey(driverClass, promptId, modelId, vendorId, user);
        if (!apiKey) {
            return [];
        }
        const voices = await discoverDriverVoicesWithTimeout(driverClass, apiKey);
        // Only cache non-empty results so transient timeouts/errors do not poison discovery for 5 minutes.
        if (voices.length > 0) {
            if (liveVoiceCache.size >= MAX_VOICE_CACHE_ENTRIES) {
                const oldestKey = liveVoiceCache.keys().next().value;
                if (oldestKey !== undefined) {
                    liveVoiceCache.delete(oldestKey);
                }
            }
            liveVoiceCache.set(cacheKey, {
                ExpiresAt: Date.now() + VOICE_CACHE_TTL_MS,
                Voices: voices,
            });
        }
        return voices;
    }
}

/**
 * Server-side implementation of `MediaStudio.PreviewTTSVoice`.
 */
@RegisterClass(BaseRemotableOperation, MEDIA_STUDIO_PREVIEW_TTS_VOICE_KEY)
export class MediaStudioPreviewTTSVoiceServerOperation extends MediaStudioPreviewTTSVoiceOperation {
    protected override async Authorize(_input: MediaStudioPreviewTTSVoiceInput, user: UserInfo): Promise<boolean> {
        return Boolean(user?.ID);
    }

    protected override async InternalExecute(
        input: MediaStudioPreviewTTSVoiceInput,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<MediaStudioPreviewTTSVoiceOutput> {
        const modelId = input?.ModelID?.trim();
        const voiceId = input?.VoiceID?.trim();
        if (!modelId || !voiceId) {
            return {
                Success: false,
                ErrorMessage: 'ModelID and VoiceID are required to preview a voice.',
            };
        }

        await AIEngine.Instance.Config(false, user, provider);
        const model = AIEngine.Instance.Models.find(
            (m) => m?.IsActive && isTtsCatalogModelType(m.AIModelType) && UUIDsEqual(m.ID, modelId),
        );
        if (!model) {
            return {
                Success: false,
                ErrorMessage: `TTS model "${modelId}" was not found or is inactive in MJ: AI Models.`,
            };
        }

        const vendorId = input.VendorID?.trim() || undefined;
        const activeVendors = model.ModelVendors
            .filter((mv) => mv.Status === 'Active' && AIEngine.Instance.IsInferenceProvider(mv))
            .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));
        const activeVendor = vendorId
            ? activeVendors.find((mv) => UUIDsEqual(mv.VendorID, vendorId))
            : activeVendors[0];
        if (vendorId && !activeVendor) {
            return {
                Success: false,
                ErrorMessage: `TTS vendor "${vendorId}" is not an active inference vendor for model "${model.Name}".`,
            };
        }

        const capabilities = InferTTSCapabilities(
            activeVendor?.DriverClass ?? '',
            activeVendor?.APIName ?? model.APIName ?? undefined,
            model.Name,
        );
        const clamped = ClampTTSSettingsForCapabilities(
            {
                Speed: input.Speed,
                Stability: input.Stability,
                SimilarityBoost: input.SimilarityBoost,
                Style: input.Style,
                UseSpeakerBoost: input.UseSpeakerBoost,
                Instructions: input.Instructions,
            },
            capabilities,
        );

        const voiceSettings: VoiceSettings = {};
        let hasVoiceSettings = false;
        if (capabilities.SupportsSpeed && clamped.Speed !== undefined) {
            voiceSettings.speed = clamped.Speed;
            hasVoiceSettings = true;
        }
        if (capabilities.SupportsStability && clamped.Stability !== undefined) {
            voiceSettings.stability = clamped.Stability;
            hasVoiceSettings = true;
        }
        if (capabilities.SupportsSimilarityBoost && clamped.SimilarityBoost !== undefined) {
            voiceSettings.similarity_boost = clamped.SimilarityBoost;
            hasVoiceSettings = true;
        }
        if (capabilities.SupportsStyle && clamped.Style !== undefined) {
            voiceSettings.style = clamped.Style;
            hasVoiceSettings = true;
        }
        if (capabilities.SupportsSpeakerBoost && clamped.UseSpeakerBoost !== undefined) {
            voiceSettings.use_speaker_boost = clamped.UseSpeakerBoost;
            hasVoiceSettings = true;
        }

        const rawText = input.Text?.trim() || DEFAULT_TTS_PREVIEW_TEXT;
        const previewText = rawText.slice(0, MAX_TTS_PREVIEW_TEXT_CHARS);

        const runner = new AITextToSpeechRunner();
        runner.Provider = provider;
        const runResult = await runner.RunTextToSpeech({
            text: previewText,
            voice: voiceId,
            ModelID: model.ID,
            ...(vendorId ? { VendorID: vendorId } : {}),
            ...(hasVoiceSettings ? { voice_settings: voiceSettings } : {}),
            ...(capabilities.SupportsInstructions && clamped.Instructions ? { instructions: clamped.Instructions } : {}),
            output_format: 'mp3_44100_128',
            TimeoutMS: PREVIEW_SYNTHESIS_TIMEOUT_MS,
            ContextUser: user,
        });

        if (!runResult.Success || !runResult.SpeechResult) {
            return {
                Success: false,
                ErrorMessage: runResult.ErrorMessage || 'Voice preview synthesis failed.',
            };
        }

        const audioBytes = Buffer.isBuffer(runResult.SpeechResult.data)
            ? runResult.SpeechResult.data
            : runResult.SpeechResult.data
              ? Buffer.from(runResult.SpeechResult.data)
              : Buffer.from(runResult.SpeechResult.content ?? '', 'base64');

        if (audioBytes.byteLength === 0) {
            return {
                Success: false,
                ErrorMessage: 'TTS driver returned empty preview audio.',
            };
        }

        return {
            Success: true,
            AudioBase64: audioBytes.toString('base64'),
            MimeType: detectAudioMimeType(audioBytes),
            ModelName: runResult.ModelName ?? model.Name,
            DriverClass: runResult.DriverClass ?? activeVendor?.DriverClass ?? undefined,
        };
    }
}

/** Tree-shaking prevention hook referenced by server bootstrap manifests. */
export function LoadMediaStudioTTSOperations(): void {
    void MediaStudioGetTTSCatalogServerOperation;
    void MediaStudioPreviewTTSVoiceServerOperation;
}
