import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const generateContentMock = vi.hoisted(() => vi.fn());

vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = { generateContent: generateContentMock };
  },
  Modality: { IMAGE: 'IMAGE', TEXT: 'TEXT' },
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/global')>();
  return { ...actual, RegisterClass: () => (target: Function) => target };
});

import type { ImageModelInfo } from '@memberjunction/ai';
import { GeminiImageGenerator } from '../geminiImage';

/**
 * GeminiImageGenerator's model surface: the models GetModels() advertises, the model a request
 * runs on when the caller pins none, imageConfig / generateContent request construction (1K–8K),
 * and the tie between the driver's model IDs and MJ's AI model catalog (`metadata/ai-models/.*.json`).
 * NO network: the SDK client is mocked.
 */

/** Mirrors DEFAULT_IMAGE_MODEL in geminiImage.ts; a change there should fail here. */
const DEFAULT_IMAGE_MODEL = 'gemini-nano-banana-3';

/** The pre-Stable ID GetModels() still lists. It has no catalog row of its own. */
const LEGACY_ALIAS = 'gemini-3-pro-image-preview';

const FULL_SIZES = ['1024x1024', '1536x1024', '1024x1536', '2048x2048', '3840x2160', '2160x3840'];
const NANO_BANANA_3_SIZES = [...FULL_SIZES, '7680x4320', '4320x7680'];

/** A response carrying one image. */
const IMAGE_RESPONSE = { candidates: [{ content: { parts: [{ inlineData: { data: 'aGk=', mimeType: 'image/png' } }] } }] };

/** The model each generateContent call was sent. */
function modelsSent(): string[] {
  return generateContentMock.mock.calls.map((c) => (c[0] as { model: string }).model);
}

/** The sizes and editing/variation support that differ between the advertised models. */
function capabilities(m: ImageModelInfo) {
  return {
    supportedSizes: m.supportedSizes,
    supportsEditing: m.supportsEditing,
    supportsVariations: m.supportsVariations,
  };
}

/** The request object passed to the Nth generateContent call. */
function requestOf(callIndex: number): {
  model: string;
  contents: unknown;
  config: Record<string, unknown>;
} {
  return generateContentMock.mock.calls[callIndex][0] as {
    model: string;
    contents: unknown;
    config: Record<string, unknown>;
  };
}

/**
 * Walks up from this test file to the `metadata/ai-models` catalog directory,
 * so the check does not depend on how deep the package sits in the repo.
 */
function findCatalogDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = join(dir, 'metadata', 'ai-models');
    if (existsSync(join(candidate, '.ai-models.json'))) {
      return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error('metadata/ai-models directory not found above the Gemini package');
    }
    dir = parent;
  }
}

interface CatalogVendorRow {
  fields: { VendorID?: string; TypeID?: string; APIName?: string; DriverClass?: string; Status?: string };
}
interface CatalogModel {
  fields: { Name: string; IsActive?: boolean };
  relatedEntities?: { 'MJ: AI Model Vendors'?: CatalogVendorRow[] };
}

/** APIName of every active Google inference-provider row across all catalog files whose driver is GeminiImageGenerator. */
function catalogGeminiImageAPINames(): Set<string> {
  const dir = findCatalogDir();
  const files = readdirSync(dir).filter((f) => f.startsWith('.') && f.endsWith('.json') && f !== '.mj-sync.json');
  const names = new Set<string>();
  for (const file of files) {
    const parsed = JSON.parse(readFileSync(join(dir, file), 'utf8')) as CatalogModel | CatalogModel[];
    const models = Array.isArray(parsed) ? parsed : [parsed];
    for (const model of models) {
      if (model.fields.IsActive === false) {
        continue;
      }
      for (const row of model.relatedEntities?.['MJ: AI Model Vendors'] ?? []) {
        const f = row.fields;
        if (
          f.VendorID === '@lookup:MJ: AI Vendors.Name=Google' &&
          f.TypeID === '@lookup:MJ: AI Vendor Type Definitions.Name=Inference Provider' &&
          f.DriverClass === 'GeminiImageGenerator' &&
          (f.Status ?? 'Active') === 'Active' &&
          f.APIName
        ) {
          names.add(f.APIName);
        }
      }
    }
  }
  return names;
}

describe('GeminiImageGenerator', () => {
  let generator: GeminiImageGenerator;

  beforeEach(() => {
    generateContentMock.mockReset();
    generateContentMock.mockResolvedValue(IMAGE_RESPONSE);
    generator = new GeminiImageGenerator('key');
  });

  describe('GetModels', () => {
    it('lists the six Nano Banana IDs, Nano Banana 3 first and the legacy alias last', async () => {
      const ids = (await generator.GetModels()).map((m) => m.id);
      expect(ids).toEqual([
        'gemini-nano-banana-3',
        'gemini-3-pro-image',
        'gemini-nano-banana-2.1',
        'gemini-3.1-flash-image',
        'gemini-3.1-flash-lite-image',
        LEGACY_ALIAS,
      ]);
    });

    it('gives each model its own sizes and editing/variation support', async () => {
      const byId = new Map((await generator.GetModels()).map((m) => [m.id, capabilities(m)]));

      const full = { supportedSizes: FULL_SIZES, supportsEditing: true, supportsVariations: true };
      expect(byId.get('gemini-nano-banana-3')).toEqual({ ...full, supportedSizes: NANO_BANANA_3_SIZES });
      expect(byId.get('gemini-3-pro-image')).toEqual(full);
      expect(byId.get('gemini-nano-banana-2.1')).toEqual(full);
      expect(byId.get(LEGACY_ALIAS)).toEqual(full);
      // Nano Banana 2 adds 0.5K output.
      expect(byId.get('gemini-3.1-flash-image')).toEqual({ ...full, supportedSizes: ['512x512', ...FULL_SIZES] });
      // Nano Banana 2 Lite is 1K only, and makes no variations.
      expect(byId.get('gemini-3.1-flash-lite-image')).toEqual({
        supportedSizes: ['1024x1024', '1536x1024', '1024x1536'],
        supportsEditing: true,
        supportsVariations: false,
      });
    });

    it('advertises the default model', async () => {
      expect((await generator.GetModels()).map((m) => m.id)).toContain(DEFAULT_IMAGE_MODEL);
    });
  });

  describe('the model a request runs on', () => {
    const image = Buffer.from('png');

    it('is the default (gemini-nano-banana-3) when the caller pins none', async () => {
      await generator.GenerateImage({ prompt: 'a cat' });
      await generator.EditImage({ prompt: 'a cat', image });
      await generator.CreateVariation({ image });

      expect(modelsSent()).toEqual([DEFAULT_IMAGE_MODEL, DEFAULT_IMAGE_MODEL, DEFAULT_IMAGE_MODEL]);
    });

    it('is the pinned model when the caller pins one', async () => {
      const pinned = 'gemini-3.1-flash-image';

      await generator.GenerateImage({ prompt: 'a cat', model: pinned });
      await generator.EditImage({ prompt: 'a cat', image, model: pinned });
      await generator.CreateVariation({ image, model: pinned });

      expect(modelsSent()).toEqual([pinned, pinned, pinned]);
    });

    it('routes Nano Banana 3 generation and editing through generateContent with TEXT and IMAGE modalities', async () => {
      const genResult = await generator.GenerateImage({ prompt: 'a mountain sunrise', model: 'gemini-nano-banana-3' });
      const editResult = await generator.EditImage({ prompt: 'make it sunset', image, model: 'gemini-nano-banana-3' });

      expect(genResult.success).toBe(true);
      expect(editResult.success).toBe(true);
      expect(requestOf(0).model).toBe('gemini-nano-banana-3');
      expect(requestOf(0).contents).toBe('a mountain sunrise');
      expect(requestOf(0).config.responseModalities).toEqual(['TEXT', 'IMAGE']);
      expect(requestOf(1).model).toBe('gemini-nano-banana-3');
      expect(requestOf(1).contents).toEqual([
        { inlineData: { data: image.toString('base64'), mimeType: 'image/png' } },
        { text: 'Edit this image: make it sunset' },
      ]);
      expect(requestOf(1).config.responseModalities).toEqual(['TEXT', 'IMAGE']);
    });
  });

  describe('imageConfig size and aspect ratio mapping', () => {
    it.each([
      ['1K', { imageSize: '1K' }],
      ['2K', { imageSize: '2K' }],
      ['4K', { imageSize: '4K' }],
      ['8K', { imageSize: '8K' }],
      ['8k', { imageSize: '8K' }],
      ['0.5K', { imageSize: '512px' }],
      ['512px', { imageSize: '512px' }],
      ['512x512', { imageSize: '512px', aspectRatio: '1:1' }],
      ['1024x1024', { imageSize: '1K', aspectRatio: '1:1' }],
      ['1536x1024', { imageSize: '1K', aspectRatio: '3:2' }],
      ['1024x1536', { imageSize: '1K', aspectRatio: '2:3' }],
      ['2048x2048', { imageSize: '2K', aspectRatio: '1:1' }],
      ['3840x2160', { imageSize: '4K', aspectRatio: '16:9' }],
      ['2160x3840', { imageSize: '4K', aspectRatio: '9:16' }],
      ['7680x4320', { imageSize: '8K', aspectRatio: '16:9' }],
      ['4320x7680', { imageSize: '8K', aspectRatio: '9:16' }],
    ])('maps size %s to config.imageConfig = %o', async (size, expectedImageConfig) => {
      await generator.GenerateImage({ prompt: 'a lighthouse', size });

      expect(requestOf(0).config.imageConfig).toEqual(expectedImageConfig);
    });

    it('lets explicit aspectRatio override the ratio derived from dimensions', async () => {
      await generator.GenerateImage({ prompt: 'a panorama', size: '7680x4320', aspectRatio: '21:9' });

      expect(requestOf(0).config.imageConfig).toEqual({ imageSize: '8K', aspectRatio: '21:9' });
    });

    it('merges providerOptions.imageConfig without dropping derived fields', async () => {
      await generator.GenerateImage({
        prompt: 'a portrait',
        size: '8K',
        providerOptions: { imageConfig: { aspectRatio: '3:4' } },
      });

      expect(requestOf(0).config.imageConfig).toEqual({ imageSize: '8K', aspectRatio: '3:4' });
    });

    it('accepts uppercase X dimensions and rejects malformed or non-finite dimension strings', async () => {
      await generator.GenerateImage({ prompt: 'uppercase', size: '1024X1024' });
      await generator.GenerateImage({ prompt: 'triple', size: '1024x1024x2' });
      await generator.GenerateImage({ prompt: 'non-finite', size: 'Infinityx1024' });

      expect(requestOf(0).config.imageConfig).toEqual({ imageSize: '1K', aspectRatio: '1:1' });
      expect(requestOf(1).config.imageConfig).toBeUndefined();
      expect(requestOf(2).config.imageConfig).toBeUndefined();
    });
  });

  describe('generated image dimension stamping', () => {
    it('stamps width and height from params.size when no override changes the geometry', async () => {
      const result = await generator.GenerateImage({ prompt: 'a square', size: '1024x1024' });

      expect(result.images[0].width).toBe(1024);
      expect(result.images[0].height).toBe(1024);
    });

    it('stamps width and height when explicit aspectRatio matches the ratio derived from params.size', async () => {
      const result = await generator.GenerateImage({ prompt: 'a square', size: '1024x1024', aspectRatio: '1:1' });

      expect(result.images[0].width).toBe(1024);
      expect(result.images[0].height).toBe(1024);
    });

    it('omits width and height when aspectRatio overrides the ratio derived from params.size', async () => {
      const result = await generator.GenerateImage({ prompt: 'widescreen', size: '1024x1024', aspectRatio: '16:9' });

      expect(result.images[0].width).toBeUndefined();
      expect(result.images[0].height).toBeUndefined();
    });

    it('omits width and height when providerOptions.imageConfig overrides imageSize or aspectRatio', async () => {
      const sizeOverride = await generator.GenerateImage({
        prompt: 'upscaled',
        size: '1024x1024',
        providerOptions: { imageConfig: { imageSize: '4K' } },
      });
      const ratioOverride = await generator.GenerateImage({
        prompt: 'cropped',
        size: '1024x1024',
        providerOptions: { imageConfig: { aspectRatio: '16:9' } },
      });

      expect(sizeOverride.images[0].width).toBeUndefined();
      expect(sizeOverride.images[0].height).toBeUndefined();
      expect(ratioOverride.images[0].width).toBeUndefined();
      expect(ratioOverride.images[0].height).toBeUndefined();
    });
  });

  describe('the AI model catalog', () => {
    it('has a Google inference-provider row for every advertised ID except the legacy alias', async () => {
      const catalog = catalogGeminiImageAPINames();
      const advertised = (await generator.GetModels()).map((m) => m.id).filter((id) => id !== LEGACY_ALIAS);

      expect(advertised.filter((id) => !catalog.has(id))).toEqual([]);
    });
  });
});
