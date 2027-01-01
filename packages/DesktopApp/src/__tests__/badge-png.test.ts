import { describe, it, expect } from 'vitest';
import {
    BuildWindowsTaskbarOverlayBadgeDataUrl,
    BuildWindowsTaskbarOverlayBadgePng,
    CompositeUnreadDotOntoBitmap,
} from '../main/badge-png.js';

const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

describe('Windows Taskbar Overlay & Tray Badge PNG generation (Opus P1-2)', () => {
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
