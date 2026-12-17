import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';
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

    it('preserves alpha transparency when rasterizing monochrome tray and adaptive SVG assets', () => {
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'repro-svg-alpha-'));
        tempDirs.push(outDir);
        const loaded = LoadNativeBrandConfigFromFile(exampleConfigPath);
        const res = GenerateNativeBrandAssets({
            Config: loaded.Config,
            ConfigDir: loaded.ConfigDir,
            OutputDir: outDir,
            Target: 'all',
        });

        const inspectAlphaStats = (pngPath: string): { cornerAlpha: number; transparentPixels: number; opaquePixels: number } => {
            const buf = fs.readFileSync(pngPath);
            const { Width, Height } = ParsePngDimensions(buf);
            let off = 8;
            const idats: Buffer[] = [];
            while (off + 12 <= buf.length) {
                const len = buf.readUInt32BE(off);
                if (buf.subarray(off + 4, off + 8).toString('ascii') === 'IDAT') {
                    idats.push(buf.subarray(off + 8, off + 8 + len));
                }
                off += 12 + len;
            }
            const raw = zlib.inflateSync(Buffer.concat(idats));
            // For RGBA filter=0 scanlines, row 0 byte 0 is filter byte, pixel (0,0) alpha is raw[4]
            const stride = 1 + Width * 4;
            let transparentPixels = 0;
            let opaquePixels = 0;
            for (let y = 0; y < Height; y++) {
                for (let x = 0; x < Width; x++) {
                    const alpha = raw[y * stride + 1 + x * 4 + 3];
                    if (alpha === 0) transparentPixels++;
                    else if (alpha > 0) opaquePixels++;
                }
            }
            return { cornerAlpha: raw[4], transparentPixels, opaquePixels };
        };

        // Corner pixel (0,0) of trayTemplate.svg (viewBox 0 0 64 64, polygon inside 12..52) MUST be transparent (alpha === 0)
        const tray2x = inspectAlphaStats(res.Desktop!.trayTemplate2xPath);
        expect(tray2x.cornerAlpha).toBe(0);
        expect(tray2x.transparentPixels).toBeGreaterThan(0);
        expect(tray2x.opaquePixels).toBeGreaterThan(0);

        const tray1x = inspectAlphaStats(res.Desktop!.trayTemplatePath);
        expect(tray1x.cornerAlpha).toBe(0);
        expect(tray1x.transparentPixels).toBeGreaterThan(0);
        expect(tray1x.opaquePixels).toBeGreaterThan(0);

        const mobileNotif = inspectAlphaStats(res.Mobile!.notificationIconPath);
        expect(mobileNotif.cornerAlpha).toBe(0);
        expect(mobileNotif.transparentPixels).toBeGreaterThan(0);
        expect(mobileNotif.opaquePixels).toBeGreaterThan(0);

        const adaptiveFg = inspectAlphaStats(res.Mobile!.adaptiveIconPath);
        expect(adaptiveFg.cornerAlpha).toBe(0);
        expect(adaptiveFg.transparentPixels).toBeGreaterThan(0);
        expect(adaptiveFg.opaquePixels).toBeGreaterThan(0);
    });

    it('fails closed when a configured SVG source is corrupt instead of silently substituting fallback badges', () => {
        const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-native-brand-bad-svg-'));
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-native-brand-bad-svg-out-'));
        tempDirs.push(fixtureDir, outDir);

        fs.writeFileSync(path.join(fixtureDir, 'broken.svg'), '<<<NOT VALID SVG>>>', 'utf8');
        const loaded = LoadNativeBrandConfigFromFile(exampleConfigPath);
        expect(() =>
            GenerateNativeBrandAssets({
                Config: {
                    ...loaded.Config,
                    assets: {
                        iconSourceSvgOrPng: './broken.svg',
                        splashBackgroundColor: '#0F2A44',
                    },
                },
                ConfigDir: fixtureDir,
                OutputDir: outDir,
                Target: 'desktop',
            })
        ).toThrow(/Failed to rasterize brand SVG/);
    });

    it('blocks symlink escape outside ConfigDir via realpath containment', () => {
        const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-native-brand-outside-'));
        const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-native-brand-inside-'));
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-native-brand-symlink-out-'));
        tempDirs.push(outsideDir, fixtureDir, outDir);

        const outsidePng = path.join(outsideDir, 'secret.png');
        fs.writeFileSync(outsidePng, RasterizeBadgePng(64, '#0F2A44'));
        fs.symlinkSync(outsidePng, path.join(fixtureDir, 'escaped.png'));

        const loaded = LoadNativeBrandConfigFromFile(exampleConfigPath);
        expect(() =>
            GenerateNativeBrandAssets({
                Config: {
                    ...loaded.Config,
                    assets: {
                        iconSourceSvgOrPng: './escaped.png',
                        splashBackgroundColor: '#0F2A44',
                    },
                },
                ConfigDir: fixtureDir,
                OutputDir: outDir,
                Target: 'desktop',
            })
        ).toThrow(/resolves outside the brand config directory/);
    });
});
