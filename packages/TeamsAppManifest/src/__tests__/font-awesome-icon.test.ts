import { describe, expect, it } from 'vitest';
import { ReadFontAwesomeSvg } from '../font-awesome-icon.js';

describe('ReadFontAwesomeSvg', () => {
    it('reads the SVG of a solid icon', async () => {
        const svg = await ReadFontAwesomeSvg('fa-solid fa-hammer');
        expect(svg).toContain('<svg');
        expect(svg).toContain('viewBox=');
    });

    it('reads an older name through its alias', async () => {
        const search = await ReadFontAwesomeSvg('fa-solid fa-search');
        const glass = await ReadFontAwesomeSvg('fa-solid fa-magnifying-glass');
        expect(search).not.toBeNull();
        expect(search).toBe(glass);
    });

    it('uses the solid icon when the regular style has no such icon', async () => {
        expect(await ReadFontAwesomeSvg('fa-regular fa-hammer')).toBe(await ReadFontAwesomeSvg('fa-solid fa-hammer'));
    });

    it('returns null for an unknown name', async () => {
        expect(await ReadFontAwesomeSvg('fa-solid fa-no-such-icon-xyz')).toBeNull();
    });
});
