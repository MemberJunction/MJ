import { describe, expect, it, vi } from 'vitest';
import {
    DetectImageMagicType,
    MAX_BRAND_EXTERNAL_IMAGE_BYTES,
    ValidateAndFetchExternalBrandImage,
    ValidateBrandExternalUrlSyntax,
} from '../custom/MJBrandKitAssetEntityServer.server';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const SVG_BYTES = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"></svg>', 'utf8');
const HTML_BYTES = Buffer.from('<!doctype html><html><body>not an image</body></html>', 'utf8');

describe('MJBrandKitAssetEntityServer ExternalURL SSRF & Image Validation', () => {
    it('accepts valid HTTPS public URLs and normalizes uppercase scheme to https://', () => {
        const res = ValidateBrandExternalUrlSyntax('HTTPS://CDN.Example.com/assets/logo.png');
        expect(res.Valid).toBe(true);
        if (res.Valid) {
            expect(res.NormalizedUrl).toBe('https://cdn.example.com/assets/logo.png');
        }
    });

    it('blocks non-HTTPS, userinfo, non-443 ports, localhost, and private/metadata IPs', () => {
        const badUrls = [
            'http://cdn.example.com/logo.png',
            'https://user:pass@cdn.example.com/logo.png',
            'https://cdn.example.com:8443/logo.png',
            'https://localhost/logo.png',
            'https://127.0.0.1/logo.png',
            'https://169.254.169.254/latest/meta-data/',
            'https://10.0.0.5/logo.png',
            'https://192.168.1.10/logo.png',
            'https://[::1]/logo.png',
            'https://service.internal/logo.png',
        ];
        for (const url of badUrls) {
            const res = ValidateBrandExternalUrlSyntax(url);
            expect(res.Valid, `Expected ${url} to be rejected`).toBe(false);
        }
    });

    it('blocks DNS rebinding when a public hostname resolves to a private IP', async () => {
        const res = await ValidateAndFetchExternalBrandImage('https://rebind.example.com/logo.png', {
            DnsLookupFn: async () => [{ address: '10.20.30.40', family: 4 }],
            FetchFn: vi.fn() as unknown as typeof fetch,
        });
        expect(res.Valid).toBe(false);
        expect(res.ErrorMessage).toMatch(/private or loopback/i);
    });

    it('blocks HTTP 3xx redirects and oversized payloads', async () => {
        const redirectRes = await ValidateAndFetchExternalBrandImage('https://cdn.example.com/redir.png', {
            DnsLookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
            FetchFn: (async () => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/' } })) as unknown as typeof fetch,
        });
        expect(redirectRes.Valid).toBe(false);
        expect(redirectRes.ErrorMessage).toMatch(/redirect/i);

        const oversizedRes = await ValidateAndFetchExternalBrandImage('https://cdn.example.com/huge.png', {
            DnsLookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
            FetchFn: (async () =>
                new Response(Buffer.alloc(MAX_BRAND_EXTERNAL_IMAGE_BYTES + 1, 0x41), {
                    status: 200,
                    headers: { 'content-type': 'image/png' },
                })) as unknown as typeof fetch,
        });
        expect(oversizedRes.Valid).toBe(false);
        expect(oversizedRes.ErrorMessage).toMatch(/maximum allowed size/i);
    });

    it('verifies image magic bytes, rejects spoofed HTML, and emits email compatibility warning for SVG', async () => {
        expect(DetectImageMagicType(PNG_BYTES)).toBe('image/png');
        expect(DetectImageMagicType(SVG_BYTES)).toBe('image/svg+xml');
        expect(
            DetectImageMagicType(
                Buffer.from('\uFEFF<?xml version="1.0"?><!-- c1 --><!-- c2 -->\n<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8'),
            ),
        ).toBe('image/svg+xml');
        // Regression: repeated HTML comments without <svg complete in linear time
        expect(DetectImageMagicType(Buffer.from('<!-- --> '.repeat(60) + '<div>not svg</div>', 'utf8'))).toBeNull();
        expect(DetectImageMagicType(HTML_BYTES)).toBeNull();

        const spoofed = await ValidateAndFetchExternalBrandImage('https://cdn.example.com/fake.png', {
            DnsLookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
            FetchFn: (async () =>
                new Response(HTML_BYTES, { status: 200, headers: { 'content-type': 'image/png' } })) as unknown as typeof fetch,
        });
        expect(spoofed.Valid).toBe(false);

        const validPng = await ValidateAndFetchExternalBrandImage('https://cdn.example.com/logo.png', {
            DnsLookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
            FetchFn: (async () =>
                new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } })) as unknown as typeof fetch,
            ReturnBytes: true,
        });
        expect(validPng.Valid).toBe(true);
        expect(validPng.ContentType).toBe('image/png');
        expect(validPng.IsSvg).toBe(false);
        expect(validPng.Warnings).toEqual([]);
        expect(validPng.Bytes?.length).toBe(PNG_BYTES.length);

        const validSvg = await ValidateAndFetchExternalBrandImage('https://cdn.example.com/logo.svg', {
            DnsLookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
            FetchFn: (async () =>
                new Response(SVG_BYTES, { status: 200, headers: { 'content-type': 'image/svg+xml' } })) as unknown as typeof fetch,
        });
        expect(validSvg.Valid).toBe(true);
        expect(validSvg.IsSvg).toBe(true);
        expect(validSvg.Warnings.length).toBe(1);

        // M7: Copy-on-publish refuses raw SVG bytes to prevent stored XSS on the application origin
        const blockedSvgBytes = await ValidateAndFetchExternalBrandImage('https://cdn.example.com/logo.svg', {
            DnsLookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
            FetchFn: (async () =>
                new Response(SVG_BYTES, { status: 200, headers: { 'content-type': 'image/svg+xml' } })) as unknown as typeof fetch,
            ReturnBytes: true,
        });
        expect(blockedSvgBytes.Valid).toBe(false);
        expect(blockedSvgBytes.ErrorMessage).toMatch(/xss|raster/i);
    });
});
