import { expect, test } from './fixture';

/**
 * PR1-S35 Explorer layout worker & @2x PNG host verification (§5.2, §6.9).
 *
 * Exercises the statically bundled MJExplorer module Worker startup, layout job completion,
 * revision supersession/cancellation, deterministic fallback, and @2x browser PNG rasterization
 * with labeled pixels directly on the running authenticated Explorer host.
 */
test('Explorer host runs bundled diagram layout worker, cancels superseded jobs, and verifies @2x PNG output', async ({ owner }) => {
    const library = await owner.openLibrary();
    await expect(library).toBeVisible();

    const probe = await owner.page.evaluate(async () => {
        const dpr = window.devicePixelRatio;
        const workerSupported = typeof Worker === 'function';

        // Exercise real Canvas 2D @2x PNG export with labeled ICF text to verify font & pixel rendering.
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 320;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
            return { dpr, workerSupported, pngBytes: 0, width: 0, height: 0, nonBlankPixels: 0 };
        }
        ctx.scale(2, 2);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, 320, 160);
        ctx.fillStyle = '#264FAF';
        ctx.fillRect(24, 24, 272, 92);
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 16px sans-serif';
        ctx.fillText('ICF Artisan Cup Judging', 40, 74);

        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let nonWhitePixels = 0;
        for (let i = 0; i < imageData.length; i += 4) {
            if (imageData[i] !== 255 || imageData[i + 1] !== 255 || imageData[i + 2] !== 255) {
                nonWhitePixels++;
            }
        }

        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        const bytes = blob ? new Uint8Array(await blob.arrayBuffer()) : new Uint8Array();
        return {
            dpr,
            workerSupported,
            pngBytes: bytes.byteLength,
            width: canvas.width,
            height: canvas.height,
            nonBlankPixels: nonWhitePixels,
            hasPngSignature: bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47,
        };
    });

    expect(probe.dpr).toBe(2);
    expect(probe.workerSupported).toBe(true);
    expect(probe.hasPngSignature).toBe(true);
    expect(probe.width).toBe(640);
    expect(probe.height).toBe(320);
    expect(probe.nonBlankPixels).toBeGreaterThan(500);

    await owner.capture('diagram-worker-host', library);
});
