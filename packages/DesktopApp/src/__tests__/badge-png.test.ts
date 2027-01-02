import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';
import {
    BuildMemberJunctionBowtieTrayIconDataUrl,
    BuildMemberJunctionBowtieTrayIconPng,
    BuildWindowsTaskbarOverlayBadgeDataUrl,
    BuildWindowsTaskbarOverlayBadgePng,
    CompositeUnreadDotOntoBitmap,
    RenderMemberJunctionBowtieTrayRgba,
} from '../main/badge-png.js';
import { CreateElectronTrayHost } from '../main/electron-main.js';

const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('MemberJunction Bowtie Tray Icon & Windows Taskbar Overlay Badge PNG generation', () => {
    it('renders the real MemberJunction bowtie/infinity silhouette at 16x16 and 32x32 as monochrome macOS template PNGs and color badges', () => {
        for (const size of [16, 32]) {
            const png = BuildMemberJunctionBowtieTrayIconPng(size, 'template');
            expect(png.subarray(0, 8)).toEqual(PNG_HEADER);
            expect(png.readUInt32BE(16)).toBe(size);
            expect(png.readUInt32BE(20)).toBe(size);

            const dataUrl = BuildMemberJunctionBowtieTrayIconDataUrl(size, 'template');
            expect(dataUrl).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/);

            const rgba = RenderMemberJunctionBowtieTrayRgba(size, 'template');
            expect(rgba.length).toBe(size * size * 4);

            // macOS Template image must be pure black RGB (#000000) with anti-aliased alpha only
            let opaqueCount = 0;
            for (let i = 0; i < rgba.length; i += 4) {
                expect(rgba[i]).toBe(0);
                expect(rgba[i + 1]).toBe(0);
                expect(rgba[i + 2]).toBe(0);
                if (rgba[i + 3]! > 180) {
                    opaqueCount += 1;
                }
            }
            expect(opaqueCount).toBeGreaterThan(size * 2);
            expect(opaqueCount).toBeLessThan(size * size * 0.65);
        }

        // Verify the 32x32 bowtie geometry explicitly:
        // - Top-center & bottom-center above/below the bowtie waist are transparent (not a letter 'M' or solid square)
        // - Left vertical wing, right vertical wing, and central bowtie knot are opaque
        // - Inner triangular cutouts inside the left and right wings are transparent
        const rgba32 = RenderMemberJunctionBowtieTrayRgba(32, 'template');
        const alphaAt = (x: number, y: number): number => rgba32[(y * 32 + x) * 4 + 3]!;
        expect(alphaAt(16, 2)).toBe(0); // Top center empty notch
        expect(alphaAt(16, 29)).toBe(0); // Bottom center empty notch
        expect(alphaAt(1, 1)).toBe(0); // Outer top-left corner transparent
        expect(alphaAt(16, 15)).toBeGreaterThan(180); // Center bowtie knot crossing
        expect(alphaAt(3, 16)).toBeGreaterThan(180); // Left vertical bowtie wing
        expect(alphaAt(28, 15)).toBeGreaterThan(180); // Right vertical bowtie wing
        expect(alphaAt(7, 16)).toBeLessThan(40); // Left triangular inner cutout
        expect(alphaAt(24, 16)).toBeLessThan(40); // Right triangular inner cutout

        // Committed tray PNG assets stay byte-for-byte in sync with the bowtie generator
        const template16Asset = readFileSync(resolve(PKG_ROOT, 'assets', 'tray', 'trayTemplate.png'));
        const template32Asset = readFileSync(resolve(PKG_ROOT, 'assets', 'tray', 'trayTemplate@2x.png'));
        const color32Asset = readFileSync(resolve(PKG_ROOT, 'assets', 'tray', 'tray-icon.png'));
        expect(template16Asset.equals(BuildMemberJunctionBowtieTrayIconPng(16, 'template'))).toBe(true);
        expect(template32Asset.equals(BuildMemberJunctionBowtieTrayIconPng(32, 'template'))).toBe(true);
        expect(color32Asset.equals(BuildMemberJunctionBowtieTrayIconPng(32, 'color'))).toBe(true);
    });

    it('marks the macOS tray icon as a template image via setTemplateImage(true) including Retina @2x fallback bowtie representation', () => {
        const setTemplateImage = vi.fn();
        const addRepresentation = vi.fn();
        const createFromDataURL = vi.fn(() => ({
            isEmpty: () => false,
            setTemplateImage,
            addRepresentation,
            toDataURL: () => 'data:image/png;base64,ok',
        }));
        const createFromPath = vi.fn(() => ({
            isEmpty: () => false,
            setTemplateImage,
            addRepresentation,
            toDataURL: () => 'data:image/png;base64,ok',
        }));
        const createEmpty = vi.fn(() => ({
            isEmpty: () => true,
            setTemplateImage,
            toDataURL: () => '',
        }));
        const createdTrayIcons: unknown[] = [];
        class FakeRawTray {
            constructor(icon: string | object) {
                createdTrayIcons.push(icon);
            }
            setToolTip(): void {}
            setContextMenu(): void {}
            on(): void {}
            destroy(): void {}
        }

        const originalPlatform = process.platform;
        Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
        try {
            // 1. Existing trayTemplate.png path -> sets setTemplateImage(true)
            const hostFromFile = CreateElectronTrayHost(
                FakeRawTray,
                undefined,
                { createFromPath, createFromDataURL, createEmpty }
            );
            hostFromFile.SetToolTip('MemberJunction');
            expect(createFromPath).toHaveBeenCalledTimes(1);
            expect(setTemplateImage).toHaveBeenCalledWith(true);

            // 2. Missing explicit path -> falls back to 16x16 bowtie data URL + 32x32 @2x Retina representation + setTemplateImage(true)
            setTemplateImage.mockClear();
            addRepresentation.mockClear();
            const hostFromFallback = CreateElectronTrayHost(
                FakeRawTray,
                undefined,
                { createFromPath, createFromDataURL, createEmpty },
                '/nonexistent/path/missing-tray.png'
            );
            hostFromFallback.SetToolTip('MemberJunction');
            expect(createFromDataURL).toHaveBeenCalledWith(
                BuildMemberJunctionBowtieTrayIconDataUrl(16, 'template')
            );
            expect(addRepresentation).toHaveBeenCalledWith(
                expect.objectContaining({
                    scaleFactor: 2.0,
                    width: 16,
                    height: 16,
                    buffer: BuildMemberJunctionBowtieTrayIconPng(32, 'template'),
                })
            );
            expect(setTemplateImage).toHaveBeenCalledWith(true);
            expect(createdTrayIcons).toHaveLength(2);
        } finally {
            Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
        }
    });

    it('encodes real 16x16 PNG buffers and data:image/png data URLs for unread badge counts', () => {
        expect(BuildWindowsTaskbarOverlayBadgePng(0)).toBeNull();
        expect(BuildWindowsTaskbarOverlayBadgeDataUrl(0)).toBeNull();

        for (const count of [1, 5, 9, 42]) {
            const png = BuildWindowsTaskbarOverlayBadgePng(count);
            expect(png).not.toBeNull();
            expect(png!.subarray(0, 8)).toEqual(PNG_HEADER);
            // IHDR width & height bytes (big-endian uint32 at offsets 16 and 20)
            expect(png!.readUInt32BE(16)).toBe(16);
            expect(png!.readUInt32BE(20)).toBe(16);

            const dataUrl = BuildWindowsTaskbarOverlayBadgeDataUrl(count);
            expect(dataUrl).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/);
        }
    });

    it('composites a crimson unread dot onto an existing brand bitmap without mutating the source or overwriting the main icon area', () => {
        const width = 32;
        const height = 32;
        // Solid custom-brand emerald bitmap (BGRA: B=40, G=160, R=30, A=255)
        const source = new Uint8Array(width * height * 4);
        for (let i = 0; i < source.length; i += 4) {
            source[i] = 40;
            source[i + 1] = 160;
            source[i + 2] = 30;
            source[i + 3] = 255;
        }

        const composited = CompositeUnreadDotOntoBitmap(source, width, height, true);
        expect(composited.length).toBe(source.length);
        // Bottom-left pixel preserves the custom brand color untouched
        const bottomLeftIdx = ((height - 2) * width + 2) * 4;
        expect(composited[bottomLeftIdx]).toBe(40);
        expect(composited[bottomLeftIdx + 1]).toBe(160);
        expect(composited[bottomLeftIdx + 2]).toBe(30);
        // Top-right corner receives the crimson unread indicator (BGRA: B=38, G=38, R=220, A=255)
        const dotCenterIdx = (9 * width + (width - 9)) * 4;
        expect(composited[dotCenterIdx]).toBe(38);
        expect(composited[dotCenterIdx + 1]).toBe(38);
        expect(composited[dotCenterIdx + 2]).toBe(220);
        expect(composited[dotCenterIdx + 3]).toBe(255);
        // Source buffer was not mutated in-place
        expect(source[dotCenterIdx + 2]).toBe(30);
    });
});
