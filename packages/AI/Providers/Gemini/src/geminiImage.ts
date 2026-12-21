import { GoogleGenAI, Modality, GenerateContentResponse } from "@google/genai";
import { RegisterClass } from "@memberjunction/global";
import {
    BaseImageGenerator,
    ImageGenerationParams,
    ImageGenerationResult,
    ImageEditParams,
    ImageVariationParams,
    ImageModelInfo,
    GeneratedImage,
    ErrorAnalyzer,
    IsRequestAborted,
    ThrowIfAborted
} from "@memberjunction/ai";

/**
 * The model used when a caller pins none. Google's flagship Nano Banana 3 (`gemini-nano-banana-3`).
 * Callers that go through MJ's AI model catalog (the image runner, Generate Image) pin a model
 * from the catalog/prompt bindings and never see this fallback default.
 */
const DEFAULT_IMAGE_MODEL = 'gemini-nano-banana-3';

/** Gemini imageSize resolution tier thresholds (longest side in pixels) for WxH inputs. */
const IMAGE_SIZE_8K_MIN_PX = 6144; // 8K tier boundary (7680x4320, 8192x8192)
const IMAGE_SIZE_4K_MIN_PX = 3072; // 4K tier boundary (3840x2160, 4096x4096)
const IMAGE_SIZE_2K_MIN_PX = 1537; // 2K tier boundary (2048x2048; keeps 1536x1024 in 1K)
const IMAGE_SIZE_1K_MIN_PX = 513;  // 1K tier boundary (1024x1024; keeps 512x512 in 512px)

/** Aspect ratios supported by Gemini's generateContent imageConfig.aspectRatio. */
const SUPPORTED_ASPECT_RATIOS: ReadonlyArray<{ label: string; ratio: number }> = [
    { label: '1:1', ratio: 1 },
    { label: '2:3', ratio: 2 / 3 },
    { label: '3:2', ratio: 3 / 2 },
    { label: '3:4', ratio: 3 / 4 },
    { label: '4:3', ratio: 4 / 3 },
    { label: '9:16', ratio: 9 / 16 },
    { label: '16:9', ratio: 16 / 9 },
    { label: '21:9', ratio: 21 / 9 }
];

/**
 * Google Gemini image models (the Nano Banana family) implementation of the BaseImageGenerator class.
 * Supports Google's most advanced image generation and editing models with up to 8K resolution support.
 *
 * Default model: gemini-nano-banana-3 (Nano Banana 3); the catalog also pins gemini-nano-banana-2.1,
 * gemini-3-pro-image (Nano Banana Pro, Stable), gemini-3.1-flash-image (Nano Banana 2), and
 * gemini-3.1-flash-lite-image (Nano Banana 2 Lite). The -preview ID is legacy.
 * - Native multimodal image generation via generateContent
 * - High resolution output (1K, 2K, 4K, and up to 8K on Nano Banana 3)
 * - Advanced style control and prompt understanding
 *
 * A request's `CancellationToken` is handed to the SDK as `config.abortSignal`, so cancelling it tears
 * the HTTP request down, and no further image of an `n`-image request is asked for. The call then
 * resolves as cancelled, never as a failure to fail over.
 */
@RegisterClass(BaseImageGenerator, 'GeminiImageGenerator')
export class GeminiImageGenerator extends BaseImageGenerator {
    protected _gemini: GoogleGenAI | null = null;
    private _geminiPromise: Promise<GoogleGenAI> | null = null;

    constructor(apiKey: string) {
        super(apiKey);
    }

    /**
     * Factory method to create the GoogleGenAI client instance.
     * Subclasses can override this to provide custom configuration.
     */
    protected async createClient(): Promise<GoogleGenAI> {
        return new GoogleGenAI({ apiKey: this.apiKey });
    }

    /**
     * Ensure the Gemini client is initialized before use.
     */
    private async ensureGeminiClient(): Promise<GoogleGenAI> {
        if (this._gemini) {
            return this._gemini;
        }

        if (!this._geminiPromise) {
            this._geminiPromise = this.createClient();
        }

        this._gemini = await this._geminiPromise;
        return this._gemini;
    }

    /**
     * Generate image(s) from a text prompt using Gemini Nano Banana image models.
     */
    public async GenerateImage(params: ImageGenerationParams): Promise<ImageGenerationResult> {
        const startTime = new Date();

        try {
            ThrowIfAborted(params.CancellationToken, 'Gemini');
            const client = await this.ensureGeminiClient();
            const modelName = params.model || DEFAULT_IMAGE_MODEL;

            // Build the generation config
            const generateConfig = this.buildGenerationConfig(params);

            // Generate images
            const images: GeneratedImage[] = [];
            const numImages = params.n || 1;

            // Generate images one at a time for consistency
            for (let i = 0; i < numImages; i++) {
                ThrowIfAborted(params.CancellationToken, 'Gemini');
                const response = await client.models.generateContent({
                    model: modelName,
                    contents: params.prompt,
                    config: generateConfig
                });

                const generatedImage = this.extractImageFromResponse(response, i, params);
                if (generatedImage) {
                    images.push(generatedImage);
                }
            }

            if (images.length === 0) {
                return this.createErrorResult(startTime, 'No images were generated');
            }

            return this.createSuccessResult(startTime, images);
        } catch (error) {
            return this.handleError(error, startTime, params.CancellationToken);
        }
    }

    /**
     * Edit an existing image using Gemini's multimodal capabilities.
     * Uses image-to-image generation with the original image as context.
     */
    public async EditImage(params: ImageEditParams): Promise<ImageGenerationResult> {
        const startTime = new Date();

        try {
            ThrowIfAborted(params.CancellationToken, 'Gemini');
            const client = await this.ensureGeminiClient();
            const modelName = params.model || DEFAULT_IMAGE_MODEL;

            // Normalize the input image
            const imageInput = await this.normalizeImageInput(params.image);

            // Build multimodal content with the image and edit prompt
            const content = [
                {
                    inlineData: {
                        data: imageInput.base64,
                        mimeType: 'image/png'
                    }
                },
                {
                    text: `Edit this image: ${params.prompt}`
                }
            ];

            const generateConfig = this.buildGenerationConfig({
                ...params,
                prompt: params.prompt
            } as ImageGenerationParams);

            const response = await client.models.generateContent({
                model: modelName,
                contents: content,
                config: generateConfig
            });

            const generatedImage = this.extractImageFromResponse(response, 0, params as unknown as ImageGenerationParams);
            if (!generatedImage) {
                return this.createErrorResult(startTime, 'Image editing did not produce a result');
            }

            return this.createSuccessResult(startTime, [generatedImage]);
        } catch (error) {
            return this.handleError(error, startTime, params.CancellationToken);
        }
    }

    /**
     * Create variations of an existing image.
     * Uses the original image as context with a variation prompt.
     */
    public async CreateVariation(params: ImageVariationParams): Promise<ImageGenerationResult> {
        const startTime = new Date();

        try {
            ThrowIfAborted(params.CancellationToken, 'Gemini');
            const client = await this.ensureGeminiClient();
            const modelName = params.model || DEFAULT_IMAGE_MODEL;

            // Normalize the input image
            const imageInput = await this.normalizeImageInput(params.image);

            const variationPrompt = params.prompt || 'Create a variation of this image with similar style and content but with subtle creative differences';

            // Build multimodal content with the image and variation prompt
            const content = [
                {
                    inlineData: {
                        data: imageInput.base64,
                        mimeType: 'image/png'
                    }
                },
                {
                    text: variationPrompt
                }
            ];

            const generateConfig = this.buildGenerationConfig({
                ...params,
                prompt: variationPrompt
            } as ImageGenerationParams);

            const images: GeneratedImage[] = [];
            const numVariations = params.n || 1;

            for (let i = 0; i < numVariations; i++) {
                ThrowIfAborted(params.CancellationToken, 'Gemini');
                const response = await client.models.generateContent({
                    model: modelName,
                    contents: content,
                    config: generateConfig
                });

                const generatedImage = this.extractImageFromResponse(response, i, params as unknown as ImageGenerationParams);
                if (generatedImage) {
                    images.push(generatedImage);
                }
            }

            if (images.length === 0) {
                return this.createErrorResult(startTime, 'No image variations were generated');
            }

            return this.createSuccessResult(startTime, images);
        } catch (error) {
            return this.handleError(error, startTime, params.CancellationToken);
        }
    }

    /**
     * Get available Gemini image generation models.
     */
    public async GetModels(): Promise<ImageModelInfo[]> {
        const sizes = ['1024x1024', '1536x1024', '1024x1536', '2048x2048', '3840x2160', '2160x3840'];
        const nanoBanana3Sizes = [...sizes, '7680x4320', '4320x7680'];
        return [
            {
                id: 'gemini-nano-banana-3',
                name: 'Nano Banana 3',
                description: 'Google\'s flagship image generation and editing model (December 2026). 1K, 2K, 4K and 8K output; native multimodal generation, conversational editing, negative prompts and seeds.',
                supportedSizes: nanoBanana3Sizes,
                maxImages: 4,
                supportsEditing: true,
                supportsVariations: true,
                supportsNegativePrompt: true,
                supportsSeed: true
            },
            {
                id: 'gemini-3-pro-image',
                name: 'Nano Banana Pro (Gemini 3 Pro Image)',
                description: 'Google\'s state-of-the-art image generation and editing model. 1K, 2K and 4K output; reference objects, character and style references; negative prompts and seeds.',
                supportedSizes: sizes,
                maxImages: 4,
                supportsEditing: true,
                supportsVariations: true,
                supportsNegativePrompt: true,
                supportsSeed: true
            },
            {
                id: 'gemini-nano-banana-2.1',
                name: 'Nano Banana 2.1',
                description: 'Google\'s current high-efficiency image generation and editing model (October 2026): better visual quality, typography and multi-turn consistency than Nano Banana 2. 1K, 2K and 4K output.',
                supportedSizes: sizes,
                maxImages: 4,
                supportsEditing: true,
                supportsVariations: true,
                supportsNegativePrompt: true,
                supportsSeed: true
            },
            {
                id: 'gemini-3.1-flash-image',
                name: 'Nano Banana 2 (Gemini 3.1 Flash Image)',
                description: 'High-efficiency image generation and editing optimized for speed and volume (February 2026). 0.5K, 1K, 2K and 4K output; up to 14 reference images. Succeeded by Nano Banana 2.1.',
                supportedSizes: ['512x512', ...sizes],
                maxImages: 4,
                supportsEditing: true,
                supportsVariations: true,
                supportsNegativePrompt: true,
                supportsSeed: true
            },
            {
                id: 'gemini-3.1-flash-lite-image',
                name: 'Nano Banana 2 Lite (Gemini 3.1 Flash Lite Image)',
                description: 'Ultra-low-latency, cost-effective image generation and editing for high-volume interactive use (June 2026). 1K output only; not optimized for multiple reference inputs or multi-turn editing.',
                supportedSizes: ['1024x1024', '1536x1024', '1024x1536'],
                maxImages: 4,
                supportsEditing: true,
                supportsVariations: false,
                supportsNegativePrompt: true,
                supportsSeed: true
            },
            {
                id: 'gemini-3-pro-image-preview',
                name: 'Nano Banana Pro (legacy preview ID)',
                description: 'The pre-Stable ID for Nano Banana Pro. Still answers as of October 2026; prefer gemini-3-pro-image.',
                supportedSizes: sizes,
                maxImages: 4,
                supportsEditing: true,
                supportsVariations: true,
                supportsNegativePrompt: true,
                supportsSeed: true
            }
        ];
    }

    /**
     * Get supported methods for this provider.
     */
    public async GetSupportedMethods(): Promise<string[]> {
        return ['GenerateImage', 'EditImage', 'CreateVariation', 'GetModels'];
    }

    /**
     * Build generation config for Gemini API (`generateContent`).
     */
    private buildGenerationConfig(params: ImageGenerationParams): Record<string, unknown> {
        const config: Record<string, unknown> = {
            // Request text and image output modalities for Nano Banana models
            responseModalities: [Modality.TEXT, Modality.IMAGE]
        };

        const imageConfig = this.resolveImageConfig(params);
        if (imageConfig) {
            config.imageConfig = imageConfig;
        }

        // Add negative prompt if supported
        if (params.negativePrompt) {
            config.negativePrompt = params.negativePrompt;
        }

        // Add seed for reproducibility
        if (params.seed !== undefined) {
            config.seed = params.seed;
        }

        // Quality setting
        if (params.quality) {
            config.quality = params.quality;
        }

        // Style setting
        if (params.style) {
            config.style = params.style;
        }

        // Merge any provider-specific options (merging nested imageConfig when both are set)
        if (params.providerOptions) {
            const { imageConfig: providerImageConfig, ...restOptions } = params.providerOptions;
            Object.assign(config, restOptions);
            if (providerImageConfig && typeof providerImageConfig === 'object' && !Array.isArray(providerImageConfig)) {
                config.imageConfig = {
                    ...(imageConfig ?? {}),
                    ...(providerImageConfig as Record<string, unknown>)
                };
            }
        }

        // The caller's signal, set last so no provider option replaces it
        if (params.CancellationToken) {
            config.abortSignal = params.CancellationToken;
        }

        return config;
    }

    /**
     * Resolve Gemini's `imageConfig` (`imageSize` and `aspectRatio`) from caller params.
     * Supports resolution tier strings (`1K`, `2K`, `4K`, `8K`, `512px`/`0.5K`) as well as
     * `WIDTHxHEIGHT` dimensions. Explicit `params.aspectRatio` overrides a derived ratio.
     */
    private resolveImageConfig(params: ImageGenerationParams): { imageSize?: string; aspectRatio?: string } | undefined {
        const imageConfig: { imageSize?: string; aspectRatio?: string } = {};

        if (params.size) {
            const trimmedSize = params.size.trim();
            if (/^(1k|2k|4k|8k)$/i.test(trimmedSize)) {
                imageConfig.imageSize = trimmedSize.toUpperCase();
            } else if (/^(0\.5k|512px)$/i.test(trimmedSize)) {
                imageConfig.imageSize = '512px';
            } else {
                const dims = this.parseSizeDimensions(trimmedSize);
                if (dims) {
                    imageConfig.imageSize = this.mapDimensionsToImageSize(dims.width, dims.height);
                    imageConfig.aspectRatio = this.mapDimensionsToAspectRatio(dims.width, dims.height);
                }
            }
        }

        if (params.aspectRatio) {
            imageConfig.aspectRatio = params.aspectRatio;
        }

        return imageConfig.imageSize || imageConfig.aspectRatio ? imageConfig : undefined;
    }

    /**
     * Map explicit pixel dimensions to Gemini's `imageConfig.imageSize` tier (`512px`, `1K`, `2K`, `4K`, `8K`).
     */
    private mapDimensionsToImageSize(width: number, height: number): string {
        const maxDim = Math.max(width, height);
        if (maxDim >= IMAGE_SIZE_8K_MIN_PX) {
            return '8K';
        }
        if (maxDim >= IMAGE_SIZE_4K_MIN_PX) {
            return '4K';
        }
        if (maxDim >= IMAGE_SIZE_2K_MIN_PX) {
            return '2K';
        }
        if (maxDim >= IMAGE_SIZE_1K_MIN_PX) {
            return '1K';
        }
        return '512px';
    }

    /**
     * Map explicit pixel dimensions to the closest supported Gemini aspect ratio label.
     */
    private mapDimensionsToAspectRatio(width: number, height: number): string {
        const target = width / height;
        let bestLabel = '1:1';
        let bestDistance = Number.POSITIVE_INFINITY;

        for (const candidate of SUPPORTED_ASPECT_RATIOS) {
            const distance = Math.abs(Math.log(target / candidate.ratio));
            if (distance < bestDistance) {
                bestDistance = distance;
                bestLabel = candidate.label;
            }
        }

        return bestLabel;
    }

    /**
     * Parse strict `WIDTHxHEIGHT` (case-insensitive) positive integer dimensions.
     */
    private parseSizeDimensions(size?: string): { width: number; height: number } | null {
        if (!size) {
            return null;
        }
        const match = /^(\d+)x(\d+)$/i.exec(size.trim());
        if (!match) {
            return null;
        }
        const width = Number(match[1]);
        const height = Number(match[2]);
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
            return null;
        }
        return { width, height };
    }

    /**
     * Determine whether `params.size` still accurately describes the generated image's dimensions.
     * Skips stamping dimensions when `providerOptions.imageConfig` overrides `imageSize` or
     * `aspectRatio`, or when `params.aspectRatio` overrides the aspect ratio derived from `params.size`.
     */
    private resolveStampedDimensions(params: ImageGenerationParams): { width: number; height: number } | null {
        const dims = this.parseSizeDimensions(params.size);
        if (!dims) {
            return null;
        }

        const providerImageConfig = params.providerOptions?.imageConfig;
        if (providerImageConfig && typeof providerImageConfig === 'object' && !Array.isArray(providerImageConfig)) {
            const override = providerImageConfig as Record<string, unknown>;
            if (override.imageSize !== undefined || override.aspectRatio !== undefined) {
                return null;
            }
        }

        if (params.aspectRatio) {
            const derivedRatio = this.mapDimensionsToAspectRatio(dims.width, dims.height);
            if (params.aspectRatio.trim() !== derivedRatio) {
                return null;
            }
        }

        return dims;
    }

    /**
     * Extract image data from Gemini response.
     */
    private extractImageFromResponse(
        response: GenerateContentResponse,
        index: number,
        params: ImageGenerationParams
    ): GeneratedImage | null {
        const candidates = response.candidates;
        if (!candidates || candidates.length === 0) {
            return null;
        }

        const candidate = candidates[0];
        if (!candidate.content || !candidate.content.parts) {
            return null;
        }

        // Find the image part in the response
        for (const part of candidate.content.parts) {
            // Check for inline data (base64 image)
            if (part.inlineData && part.inlineData.data) {
                const generatedImage = new GeneratedImage();
                generatedImage.base64 = part.inlineData.data;
                generatedImage.data = Buffer.from(part.inlineData.data, 'base64');
                generatedImage.format = this.getMimeTypeFormat(part.inlineData.mimeType || 'image/png');
                generatedImage.index = index;

                // Set dimensions from params only when not overridden by aspectRatio or providerOptions.imageConfig
                const dims = this.resolveStampedDimensions(params);
                if (dims) {
                    generatedImage.width = dims.width;
                    generatedImage.height = dims.height;
                }

                return generatedImage;
            }

            // Check for file data (URL reference)
            if (part.fileData && part.fileData.fileUri) {
                const generatedImage = new GeneratedImage();
                generatedImage.url = part.fileData.fileUri;
                generatedImage.format = this.getMimeTypeFormat(part.fileData.mimeType || 'image/png');
                generatedImage.index = index;
                return generatedImage;
            }
        }

        return null;
    }

    /**
     * Convert MIME type to image format.
     */
    private getMimeTypeFormat(mimeType: string): 'png' | 'jpg' | 'jpeg' | 'webp' | 'gif' {
        if (mimeType.includes('jpeg') || mimeType.includes('jpg')) {
            return 'jpeg';
        }
        if (mimeType.includes('webp')) {
            return 'webp';
        }
        if (mimeType.includes('gif')) {
            return 'gif';
        }
        return 'png';
    }

    /**
     * Handle errors and create error result. A request its signal aborted is classified by why it was
     * aborted, not as a provider error: a caller cancellation is reported as cancelled (never failed
     * over), and an abort caused by a timeout as a retriable network error.
     */
    private handleError(error: unknown, startTime: Date, signal?: AbortSignal): ImageGenerationResult {
        if (IsRequestAborted(error, signal)) {
            return this.CancelledResult(signal, error);
        }
        const errorInfo = ErrorAnalyzer.analyzeError(error, 'Gemini');
        const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';

        console.error('Gemini Image Generation error:', errorMessage, errorInfo);

        const result = this.createErrorResult(startTime, errorMessage);
        result.errorInfo = errorInfo;

        return result;
    }
}

