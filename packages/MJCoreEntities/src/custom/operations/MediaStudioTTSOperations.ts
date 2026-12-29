import { BaseRemotableOperation, type RemoteOpExecMode } from '@memberjunction/core';
import type { MediaTTSModelOption } from '@memberjunction/artifacts-core';

/** Operation key for listing active catalog TTS models, vendors, credentials, and voices for Media Studio. */
export const MEDIA_STUDIO_GET_TTS_CATALOG_KEY = 'MediaStudio.GetTTSCatalog' as const;

/** Operation key for synthesizing a short voice preview sample using a selected catalog TTS model and settings. */
export const MEDIA_STUDIO_PREVIEW_TTS_VOICE_KEY = 'MediaStudio.PreviewTTSVoice' as const;

/** Input for `MediaStudio.GetTTSCatalog`. */
export interface MediaStudioGetTTSCatalogInput {
    /** Include active TTS models whose vendors do not currently have credentials configured (defaults to `true`). */
    IncludeUnconfigured?: boolean;
    /** Attempt live driver voice discovery (`BaseTextToSpeech.GetVoices`) for configured providers (defaults to `true`). */
    RefreshVoices?: boolean;
}

/** Output for `MediaStudio.GetTTSCatalog`. */
export interface MediaStudioGetTTSCatalogOutput {
    /** Whether catalog resolution succeeded. */
    Success: boolean;
    /** Active catalog TTS models with capabilities, credential readiness, vendors, and selectable voices. */
    Models: MediaTTSModelOption[];
    /** Optional error message when `Success` is `false`. */
    ErrorMessage?: string;
}

/** Input for `MediaStudio.PreviewTTSVoice`. */
export interface MediaStudioPreviewTTSVoiceInput {
    /** Target `MJ: AI Models.ID` for the TTS model to synthesize with. */
    ModelID: string;
    /** Optional preferred `MJ: AI Vendors.ID` when multiple vendors serve the model. */
    VendorID?: string;
    /** Target provider voice identifier. */
    VoiceID: string;
    /** Optional preview sample text (defaults to a short Media Studio sample; capped server-side). */
    Text?: string;
    /** Optional speaking rate multiplier (`0.5`–`2.0`). */
    Speed?: number;
    /** Optional provider stability (`0`–`1`). */
    Stability?: number;
    /** Optional provider similarity boost (`0`–`1`). */
    SimilarityBoost?: number;
    /** Optional provider style exaggeration (`0`–`1`). */
    Style?: number;
    /** Optional provider speaker boost toggle. */
    UseSpeakerBoost?: boolean;
    /** Optional tone/delivery instructions for instruction-capable TTS models. */
    Instructions?: string;
}

/** Output for `MediaStudio.PreviewTTSVoice`. */
export interface MediaStudioPreviewTTSVoiceOutput {
    /** Whether preview synthesis succeeded. */
    Success: boolean;
    /** Base64-encoded synthesized audio clip when `Success` is `true`. */
    AudioBase64?: string;
    /** Audio MIME type (e.g., `'audio/mpeg'`, `'audio/wav'`). */
    MimeType?: string;
    /** Display name of the TTS model that answered. */
    ModelName?: string;
    /** Driver class that answered. */
    DriverClass?: string;
    /** Optional error message when `Success` is `false`. */
    ErrorMessage?: string;
}

/**
 * Typed client/server Remote Operation shell for listing active `MJ: AI Models` TTS models,
 * credential availability, and model-aware voice lists (`MediaStudio.GetTTSCatalog`).
 * Concrete server execution is registered in `@memberjunction/video-studio`.
 */
export class MediaStudioGetTTSCatalogOperation extends BaseRemotableOperation<
    MediaStudioGetTTSCatalogInput,
    MediaStudioGetTTSCatalogOutput
> {
    public override readonly OperationKey: string = MEDIA_STUDIO_GET_TTS_CATALOG_KEY;
    public override readonly ExecutionMode: RemoteOpExecMode = 'Sync';
}

/**
 * Typed client/server Remote Operation shell for synthesizing a short TTS voice preview
 * (`MediaStudio.PreviewTTSVoice`).
 * Concrete server execution is registered in `@memberjunction/video-studio`.
 */
export class MediaStudioPreviewTTSVoiceOperation extends BaseRemotableOperation<
    MediaStudioPreviewTTSVoiceInput,
    MediaStudioPreviewTTSVoiceOutput
> {
    public override readonly OperationKey: string = MEDIA_STUDIO_PREVIEW_TTS_VOICE_KEY;
    public override readonly ExecutionMode: RemoteOpExecMode = 'Sync';
}
