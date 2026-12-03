import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    BuildTeamsAppPackage,
    DefaultTeamsIconPaths,
    ReadPngSize,
    TeamsAppPackageFileName,
} from '../app-package.js';
import { BuildTeamsAppManifest } from '../build-manifest.js';
import type { TeamsAppManifest } from '../manifest-types.js';

function manifest(shortName = 'MJ Bot (dev)', version = '1.3.1'): TeamsAppManifest {
    return BuildTeamsAppManifest({
        AppVersion: version,
        BotAppId: '11111111-2222-3333-4444-555555555555',
        ShortName: shortName,
        FullName: 'MemberJunction Bot',
        ShortDescription: 'Agents in Teams.',
        FullDescription: 'Agents in Teams.',
        DeveloperName: 'Example Org',
        WebsiteUrl: 'https://example.org',
        PrivacyUrl: 'https://example.org',
        TermsOfUseUrl: 'https://example.org',
        Agents: [{ Name: 'Sage' }],
    });
}

/** The names in a zip's central directory. */
function zipNames(zip: Buffer): string[] {
    const end = zip.length - 22;
    let offset = zip.readUInt32LE(end + 16);
    const names: string[] = [];
    for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
        const nameLength = zip.readUInt16LE(offset + 28);
        names.push(zip.subarray(offset + 46, offset + 46 + nameLength).toString('utf8'));
        offset += 46 + nameLength + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
    }
    return names;
}

function defaultIcons(): { Color: Buffer; Outline: Buffer } {
    const paths = DefaultTeamsIconPaths();
    return { Color: readFileSync(paths.Color), Outline: readFileSync(paths.Outline) };
}

describe('DefaultTeamsIconPaths and ReadPngSize', () => {
    it('point at a 192x192 color icon and a 32x32 outline icon', () => {
        const icons = defaultIcons();
        expect(ReadPngSize(icons.Color)).toEqual({ Width: 192, Height: 192 });
        expect(ReadPngSize(icons.Outline)).toEqual({ Width: 32, Height: 32 });
    });

    it('gives null for bytes that are not a PNG', () => {
        expect(ReadPngSize(Buffer.from('not a png at all, just text'))).toBeNull();
    });
});

describe('BuildTeamsAppPackage', () => {
    it('puts manifest.json and the two icons at the zip root', () => {
        const icons = defaultIcons();
        const zip = BuildTeamsAppPackage({ Manifest: manifest(), ColorIcon: icons.Color, OutlineIcon: icons.Outline });
        expect(zipNames(zip)).toEqual(['manifest.json', 'color.png', 'outline.png']);
    });

    it('refuses icons with the wrong size', () => {
        const icons = defaultIcons();
        expect(() => BuildTeamsAppPackage({ Manifest: manifest(), ColorIcon: icons.Outline, OutlineIcon: icons.Outline })).toThrow(
            /color icon.*192x192.*32x32/i,
        );
        expect(() => BuildTeamsAppPackage({ Manifest: manifest(), ColorIcon: icons.Color, OutlineIcon: icons.Color })).toThrow(
            /outline icon.*32x32/i,
        );
    });

    it('refuses an icon that is not a PNG', () => {
        const icons = defaultIcons();
        expect(() => BuildTeamsAppPackage({ Manifest: manifest(), ColorIcon: Buffer.from('x'), OutlineIcon: icons.Outline })).toThrow(
            /color icon.*PNG/i,
        );
    });
});

describe('TeamsAppPackageFileName', () => {
    it('names the zip from the short name and version', () => {
        expect(TeamsAppPackageFileName(manifest('MJ Bot (dev)', '1.3.1'))).toBe('mj-bot-dev-1.3.1.zip');
    });

    it('falls back to teams-app when the short name has no letter or digit', () => {
        expect(TeamsAppPackageFileName(manifest('***', '2.0.0'))).toBe('teams-app-2.0.0.zip');
    });
});
