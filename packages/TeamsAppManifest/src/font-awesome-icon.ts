/**
 * @module @memberjunction/teams-app-manifest
 * @description Reads the SVG of the Font Awesome Free 6 icon that an agent's `IconClass` names.
 */

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { ParseFontAwesomeClass, type FontAwesomeStyle } from '@memberjunction/core-entities';

interface FontAwesomeFamilyEntry {
    aliases?: { names?: string[] };
}

let aliasMap: Promise<Map<string, string>> | null = null;

/** The SVG text of the first name in the class that exists, in its style or else in solid. Null when none exists. */
export async function ReadFontAwesomeSvg(iconClass: string | null | undefined): Promise<string | null> {
    const parts = ParseFontAwesomeClass(iconClass);
    if (!parts) {
        return null;
    }
    const aliases = await loadAliasMap();
    for (const name of parts.Names) {
        const canonical = aliases.get(name) ?? name;
        const svg = (await readSvg(parts.Style, canonical)) ?? (parts.Style === 'solid' ? null : await readSvg('solid', canonical));
        if (svg) {
            return svg;
        }
    }
    return null;
}

function fontAwesomeRoot(): string {
    return dirname(createRequire(import.meta.url).resolve('@fortawesome/fontawesome-free/package.json'));
}

async function readSvg(style: FontAwesomeStyle, name: string): Promise<string | null> {
    try {
        return await readFile(join(fontAwesomeRoot(), 'svgs', style, `${name}.svg`), 'utf8');
    } catch {
        return null;
    }
}

/** Old name → current name, read once from the package metadata. */
function loadAliasMap(): Promise<Map<string, string>> {
    aliasMap ??= readFile(join(fontAwesomeRoot(), 'metadata', 'icon-families.json'), 'utf8').then((text) => {
        const families: Record<string, FontAwesomeFamilyEntry> = JSON.parse(text);
        const map = new Map<string, string>();
        for (const [name, entry] of Object.entries(families)) {
            for (const alias of entry.aliases?.names ?? []) {
                map.set(alias, name);
            }
        }
        return map;
    });
    return aliasMap;
}
