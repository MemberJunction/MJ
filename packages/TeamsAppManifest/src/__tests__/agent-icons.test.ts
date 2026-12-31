import { describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import * as core from '@memberjunction/core';
import { DefaultTeamsIconPaths, ReadPngSize } from '../app-package.js';
import { AgentIconCacheKey, DefaultAgentIcons, GetAgentColorIcon, GetAgentIcons, IsDegradedAgentIcon, MakeAgentIcons, type AgentIconRequest } from '../agent-icons.js';
import { RenderPng } from '../icon-render.js';

const CIRCLE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#C0392B"/></svg>';
const SQUARE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#C0392B"/></svg>';

/** Each RGB channel of a white pixel is at least its alpha less this value. resvg pixels are premultiplied. */
const WHITE_TOLERANCE = 5;

function svgDataURL(svg: string): string {
    return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function request(overrides: Partial<AgentIconRequest> = {}): AgentIconRequest {
    return { AgentID: 'AAAAAAAA-0000-0000-0000-000000000001', AgentName: 'Sage', LogoURL: null, IconClass: null, AccentColor: null, ...overrides };
}

/** The premultiplied RGBA pixels of a PNG, drawn again at its own size. */
async function pixelsOf(png: Uint8Array, size: number): Promise<Uint8Array> {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><image href="data:image/png;base64,${Buffer.from(png).toString('base64')}" width="${size}" height="${size}"/></svg>`;
    const rendered = await RenderPng(svg, size);
    if (!rendered) throw new Error('resvg did not load');
    return rendered.Pixels;
}

function onlyWhiteOrClear(pixels: Uint8Array): boolean {
    for (let i = 0; i < pixels.length; i += 4) {
        const alpha = pixels[i + 3];
        if (alpha > 0 && (pixels[i] < alpha - WHITE_TOLERANCE || pixels[i + 1] < alpha - WHITE_TOLERANCE || pixels[i + 2] < alpha - WHITE_TOLERANCE)) return false;
    }
    return true;
}

async function mjIcons(): Promise<{ Color: Uint8Array; Outline: Uint8Array }> {
    const paths = DefaultTeamsIconPaths();
    return { Color: new Uint8Array(await readFile(paths.Color)), Outline: new Uint8Array(await readFile(paths.Outline)) };
}

describe('MakeAgentIcons', () => {
    it('uses the logo before the Font Awesome icon', async () => {
        const icons = await MakeAgentIcons(request({ LogoURL: svgDataURL(CIRCLE_SVG), IconClass: 'fa-solid fa-hammer' }));
        expect(icons.Source).toBe('Logo');
        expect(ReadPngSize(icons.Color)).toEqual({ Width: 192, Height: 192 });
        expect(ReadPngSize(icons.Outline)).toEqual({ Width: 32, Height: 32 });
        const outline = await pixelsOf(icons.Outline, 32);
        expect(outline.some((value, index) => index % 4 === 3 && value > 0)).toBe(true);
        expect(onlyWhiteOrClear(outline)).toBe(true);
    });

    it('gives a logo with no transparent pixel the MJ outline icon', async () => {
        const icons = await MakeAgentIcons(request({ LogoURL: svgDataURL(SQUARE_SVG) }));
        expect(icons.Source).toBe('Logo');
        expect(Buffer.from(icons.Outline).equals(Buffer.from((await mjIcons()).Outline))).toBe(true);
    });

    it('uses the Font Awesome icon when there is no logo', async () => {
        const icons = await MakeAgentIcons(request({ IconClass: 'fa-solid fa-hammer', AccentColor: '#6D28D9' }));
        expect(icons.Source).toBe('FontAwesome');
        expect(ReadPngSize(icons.Color)).toEqual({ Width: 192, Height: 192 });
        const color = await pixelsOf(icons.Color, 192);
        expect([color[0], color[1], color[2], color[3]]).toEqual([0x6d, 0x28, 0xd9, 255]);
        expect(onlyWhiteOrClear(await pixelsOf(icons.Outline, 32))).toBe(true);
    });

    it('uses the next source when the logo cannot be read', async () => {
        const warn = vi.spyOn(core, 'LogWarning').mockImplementation(() => undefined);
        const icons = await MakeAgentIcons(request({ LogoURL: 'http://example.org/logo.png', IconClass: 'fa-solid fa-hammer' }));
        expect(icons.Source).toBe('FontAwesome');
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });

    it('uses the next source when the logo cannot be drawn', async () => {
        const warn = vi.spyOn(core, 'LogWarning').mockImplementation(() => undefined);
        const badPng = `data:image/png;base64,${Buffer.from([1, 2, 3, 4]).toString('base64')}`;
        const icons = await MakeAgentIcons(request({ LogoURL: badPng, IconClass: 'fa-solid fa-hammer' }));
        expect(icons.Source).toBe('FontAwesome');
        expect(warn).toHaveBeenCalledWith('Agent icon for Sage: the logo could not be drawn. Using the next icon source.');
        warn.mockRestore();
    });

    it('uses the MJ icons for a custom class', async () => {
        const icons = await MakeAgentIcons(request({ IconClass: 'mj-icon-betty' }));
        const mj = await mjIcons();
        expect(icons.Source).toBe('MJ');
        expect(Buffer.from(icons.Color).equals(Buffer.from(mj.Color))).toBe(true);
    });
});

describe('AgentIconCacheKey', () => {
    it('changes when the logo, the class or the accent color changes', () => {
        const base = AgentIconCacheKey({ LogoURL: null, IconClass: 'fa-solid fa-hammer', AccentColor: null });
        expect(base).toMatch(/^[0-9a-f]{16}$/);
        expect(AgentIconCacheKey({ LogoURL: null, IconClass: 'fa-solid fa-hammer', AccentColor: '#0076B6' })).toBe(base);
        expect(AgentIconCacheKey({ LogoURL: null, IconClass: 'fa-solid fa-gear', AccentColor: null })).not.toBe(base);
        expect(AgentIconCacheKey({ LogoURL: null, IconClass: 'fa-solid fa-hammer', AccentColor: '#6D28D9' })).not.toBe(base);
        expect(AgentIconCacheKey({ LogoURL: 'https://x.org/a.png', IconClass: 'fa-solid fa-hammer', AccentColor: null })).not.toBe(base);
    });
});

describe('GetAgentIcons', () => {
    it('downloads an https logo once while the key stays the same', async () => {
        const png = (await mjIcons()).Color;
        const fetchFn = vi.fn(async () => new Response(png, { headers: { 'content-type': 'image/png' } }));
        const agent = request({ AgentID: 'AAAAAAAA-0000-0000-0000-0000000000AA', LogoURL: 'https://cdn.example.org/a.png' });
        await GetAgentIcons(agent, { FetchFn: fetchFn });
        await GetAgentIcons(agent, { FetchFn: fetchFn });
        expect(fetchFn).toHaveBeenCalledTimes(1);
        await GetAgentIcons({ ...agent, LogoURL: 'https://cdn.example.org/b.png' }, { FetchFn: fetchFn });
        expect(fetchFn).toHaveBeenCalledTimes(2);
    });

    it('makes the icons again after 5 minutes when the logo download failed', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const warn = vi.spyOn(core, 'LogWarning').mockImplementation(() => undefined);
        try {
            const png = (await mjIcons()).Color;
            const fetchFn = vi.fn(async () => new Response(png, { headers: { 'content-type': 'image/png' } }));
            fetchFn.mockResolvedValueOnce(new Response('down', { status: 503 }));
            const agent = request({ AgentID: 'AAAAAAAA-0000-0000-0000-0000000000BB', LogoURL: 'https://cdn.example.org/flaky.png', IconClass: 'fa-solid fa-hammer' });
            expect((await GetAgentIcons(agent, { FetchFn: fetchFn })).Source).toBe('FontAwesome');
            expect((await GetAgentIcons(agent, { FetchFn: fetchFn })).Source).toBe('FontAwesome');
            expect(fetchFn).toHaveBeenCalledTimes(1);
            vi.setSystemTime(Date.now() + 5 * 60 * 1000 + 1);
            expect((await GetAgentIcons(agent, { FetchFn: fetchFn })).Source).toBe('Logo');
            expect(fetchFn).toHaveBeenCalledTimes(2);
            expect(warn).toHaveBeenCalled();
        } finally {
            warn.mockRestore();
            vi.useRealTimers();
        }
    });
});

describe('IsDegradedAgentIcon', () => {
    it('is true when the source is below the best source the request can give', () => {
        expect(IsDegradedAgentIcon({ LogoURL: 'https://x.org/a.png', IconClass: null }, 'MJ')).toBe(true);
        expect(IsDegradedAgentIcon({ LogoURL: 'https://x.org/a.png', IconClass: 'fa-solid fa-gear' }, 'FontAwesome')).toBe(true);
        expect(IsDegradedAgentIcon({ LogoURL: null, IconClass: 'fa-solid fa-gear' }, 'MJ')).toBe(true);
    });

    it('is false when the source is the best source the request can give', () => {
        expect(IsDegradedAgentIcon({ LogoURL: 'https://x.org/a.png', IconClass: null }, 'Logo')).toBe(false);
        expect(IsDegradedAgentIcon({ LogoURL: null, IconClass: 'fa-solid fa-gear' }, 'FontAwesome')).toBe(false);
        expect(IsDegradedAgentIcon({ LogoURL: '  ', IconClass: null }, 'MJ')).toBe(false);
    });
});

describe('DefaultAgentIcons', () => {
    it('returns the MJ icons', async () => {
        const icons = await DefaultAgentIcons();
        expect(icons.Source).toBe('MJ');
        expect(Buffer.from(icons.Outline).equals(Buffer.from((await mjIcons()).Outline))).toBe(true);
    });
});

describe('GetAgentColorIcon', () => {
    it('GetAgentColorIcon makes a 512x512 PNG', async () => {
        const fromFontAwesome = await GetAgentColorIcon(request({ AgentID: 'AAAAAAAA-0000-0000-0000-000000000512', IconClass: 'fa-solid fa-hammer' }), 512);
        expect(fromFontAwesome.Source).toBe('FontAwesome');
        expect(ReadPngSize(fromFontAwesome.Png)).toEqual({ Width: 512, Height: 512 });
        const fromLogo = await GetAgentColorIcon(request({ AgentID: 'AAAAAAAA-0000-0000-0000-000000000513', LogoURL: svgDataURL(CIRCLE_SVG) }), 512);
        expect(fromLogo.Source).toBe('Logo');
        expect(ReadPngSize(fromLogo.Png)).toEqual({ Width: 512, Height: 512 });
        const fromMJ = await GetAgentColorIcon(request({ AgentID: 'AAAAAAAA-0000-0000-0000-000000000514' }), 512);
        expect(fromMJ.Source).toBe('MJ');
        expect(ReadPngSize(fromMJ.Png)).toEqual({ Width: 512, Height: 512 });
    });

    it('keeps one cache entry for each size', async () => {
        const agent = request({ AgentID: 'AAAAAAAA-0000-0000-0000-000000000515', IconClass: 'fa-solid fa-hammer' });
        const large = await GetAgentColorIcon(agent, 512);
        expect(await GetAgentColorIcon(agent, 512)).toBe(large);
        expect(ReadPngSize((await GetAgentColorIcon(agent, 256)).Png)).toEqual({ Width: 256, Height: 256 });
    });
});
