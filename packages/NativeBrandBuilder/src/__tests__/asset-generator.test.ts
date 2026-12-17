import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
    EncodeIcnsFromPngMap,
    EncodeMultiSizeIco,
    GenerateNativeBrandAssets,
    ParsePngDimensions,
    RasterizeBadgePng,
    RasterizeMonochromeTemplatePng,
    VerifyIcnsBuffer,
    VerifyIcoBuffer,
} from '../AssetGenerator.js';
import { LoadNativeBrandConfigFromFile } from '../BrandAppSchema.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, '..', '..');
const exampleConfigPath = path.join(pkgRoot, 'examples', 'acme-member-hub', 'brand-app.config.json');

const tempDirs: string[] = [];

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        if (dir) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
});

describe('AssetGenerator (PNG, ICO, ICNS, adaptive, splash, tray)', () => {
    it('rasterizes deterministic RGBA badge and monochrome template PNGs with valid CRC32 headers', () => {
        const png1 = RasterizeBadgePng(128, '#0F2A44', '#E86F3A');
        const png2 = RasterizeBadgePng(128, '#0F2A44', '#E86F3A');
        expect(png1.equals(png2)).toBe(true);
        expect(ParsePngDimensions(png1)).toEqual({ Width: 128, Height: 128 });

        const tray16 = RasterizeMonochromeTemplatePng(16);
        expect(ParsePngDimensions(tray16)).toEqual({ Width: 16, Height: 16 });

        // Rejects tampered CRC32
        const corrupted = Buffer.from(png1);
        corrupted[30] ^= 0xff;
        expect(() => ParsePngDimensions(corrupted)).toThrow(/CRC32/);
    });

    it('encodes valid multi-size ICO and ICNS containers', () => {
        const frames = [16, 32, 64, 128, 256].map((Size) => ({
            Size,
            Png: RasterizeBadgePng(Size, '#0F2A44', '#E86F3A'),
        }));
        const ico = EncodeMultiSizeIco(frames);
        expect(VerifyIcoBuffer(ico)).toEqual({ FrameCount: 5 });

        const map = new Map<number, Buffer>(frames.map((f) => [f.Size, f.Png]));
        const icns = EncodeIcnsFromPngMap(map);
        expect(VerifyIcnsBuffer(icns).ByteLength).toBe(icns.length);
    });

    it('generates full mobile and desktop asset suites from SVG sources', () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-native-brand-assets-svg-'));
        tempDirs.push(outDir);
        const loaded = LoadNativeBrandConfigFromFile(exampleConfigPath);

        const result = GenerateNativeBrandAssets({
            Config: loaded.Config,
            ConfigDir: loaded.ConfigDir,
            OutputDir: outDir,
            Target: 'all',
        });

        expect(result.Mobile).toBeDefined();
        expect(result.Desktop).toBeDefined();

        expect(ParsePngDimensions(fs.readFileSync(result.Mobile!.iconPath))).toEqual({ Width: 1024, Height: 1024 });
        expect(ParsePngDimensions(fs.readFileSync(result.Mobile!.adaptiveIconPath))).toEqual({
            Width: 1024,
            Height: 1024,
        });
        expect(ParsePngDimensions(fs.readFileSync(result.Mobile!.splashIconPath))).toEqual({
            Width: 1024,
            Height: 1024,
        });
        expect(ParsePngDimensions(fs.readFileSync(result.Mobile!.notificationIconPath))).toEqual({
            Width: 96,
            Height: 96,
        });
        expect(ParsePngDimensions(fs.readFileSync(result.Mobile!.faviconPath))).toEqual({ Width: 48, Height: 48 });

        expect(VerifyIcnsBuffer(fs.readFileSync(result.Desktop!.icnsPath)).ByteLength).toBeGreaterThan(100);
        expect(VerifyIcoBuffer(fs.readFileSync(result.Desktop!.icoPath)).FrameCount).toBe(7);
        expect(ParsePngDimensions(fs.readFileSync(result.Desktop!.pngPath))).toEqual({ Width: 512, Height: 512 });
        expect(ParsePngDimensions(fs.readFileSync(result.Desktop!.trayTemplatePath))).toEqual({
            Width: 16,
            Height: 16,
        });
        expect(ParsePngDimensions(fs.readFileSync(result.Desktop!.trayTemplate2xPath))).toEqual({
            Width: 32,
            Height: 32,
        });
        for (const size of [16, 32, 48, 64, 128, 256, 512]) {
            const linuxPng = path.join(result.Desktop!.linuxIconsDir, `${size}x${size}.png`);
            expect(ParsePngDimensions(fs.readFileSync(linuxPng))).toEqual({ Width: size, Height: size });
        }
    });

    it('resizes real PNG source icons deterministically without native toolchains', () => {
        const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-native-brand-assets-png-'));
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-native-brand-assets-png-out-'));
        tempDirs.push(fixtureDir, outDir);

        fs.writeFileSync(path.join(fixtureDir, 'icon.png'), RasterizeBadgePng(256, '#14532D', '#22C55E'));
        fs.writeFileSync(path.join(fixtureDir, 'tray.png'), RasterizeMonochromeTemplatePng(64));

        const loaded = LoadNativeBrandConfigFromFile(exampleConfigPath);
        const pngConfig = {
            ...loaded.Config,
            assets: {
                iconSourceSvgOrPng: './icon.png',
                splashBackgroundColor: '#14532D',
                trayTemplateIcon: './tray.png',
            },
        };

        const result = GenerateNativeBrandAssets({
            Config: pngConfig,
            ConfigDir: fixtureDir,
            OutputDir: outDir,
            Target: 'desktop',
        });

        expect(result.Mobile).toBeUndefined();
        expect(result.Desktop).toBeDefined();
        expect(ParsePngDimensions(fs.readFileSync(result.Desktop!.pngPath))).toEqual({ Width: 512, Height: 512 });
        expect(ParsePngDimensions(fs.readFileSync(result.Desktop!.trayTemplatePath))).toEqual({
            Width: 16,
            Height: 16,
        });
        expect(VerifyIcoBuffer(fs.readFileSync(result.Desktop!.icoPath)).FrameCount).toBe(7);
        expect(VerifyIcnsBuffer(fs.readFileSync(result.Desktop!.icnsPath)).ByteLength).toBeGreaterThan(100);
    });
});
