/**
 * @module @memberjunction/teams-app-manifest
 * @description Makes the Teams app package: a zip with manifest.json and the two icons at its root.
 */

import { fileURLToPath } from 'node:url';
import { AgentCommandName } from './agent-command-name.js';
import { COLOR_ICON_FILE_NAME, OUTLINE_ICON_FILE_NAME } from './build-manifest.js';
import type { TeamsAppManifest } from './manifest-types.js';
import { CreateZipArchive } from './zip.js';

/** Teams needs a 192x192 pixel color icon. */
export const COLOR_ICON_SIZE = 192;

/** Teams needs a 32x32 pixel outline icon (white on transparent). */
export const OUTLINE_ICON_SIZE = 32;

/** The manifest file name in the app package. */
export const MANIFEST_FILE_NAME = 'manifest.json';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IHDR_END = 24; // 8-byte signature + 4-byte length + 4-byte "IHDR" + 4-byte width + 4-byte height
const MANIFEST_JSON_INDENT = 2; // two-space indent, like the Teams Developer Portal export

/** Input for {@link BuildTeamsAppPackage}. */
export interface TeamsAppPackageInput {
    Manifest: TeamsAppManifest;
    /** A 192x192 PNG. */
    ColorIcon: Uint8Array;
    /** A 32x32 PNG, white on transparent. */
    OutlineIcon: Uint8Array;
}

/** Width and height of an image, in pixels. */
export interface ImageSize {
    Width: number;
    Height: number;
}

/** Paths of the two icon files. */
export interface TeamsIconPaths {
    Color: string;
    Outline: string;
}

/** Paths of the MemberJunction icons that this package ships. */
export function DefaultTeamsIconPaths(): TeamsIconPaths {
    return {
        Color: fileURLToPath(new URL(`../assets/${COLOR_ICON_FILE_NAME}`, import.meta.url)),
        Outline: fileURLToPath(new URL(`../assets/${OUTLINE_ICON_FILE_NAME}`, import.meta.url)),
    };
}

/** The width and height of a PNG image, read from its header. Null when the bytes are not a PNG. */
export function ReadPngSize(data: Uint8Array): ImageSize | null {
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (bytes.length < PNG_IHDR_END || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
        return null;
    }
    if (bytes.toString('ascii', 12, 16) !== 'IHDR') {
        return null;
    }
    return { Width: bytes.readUInt32BE(16), Height: bytes.readUInt32BE(20) };
}

/**
 * Makes the Teams app package zip: manifest.json, the color icon and the outline icon at the root.
 * @throws Error when an icon is not a PNG or does not have the size Teams needs.
 */
export function BuildTeamsAppPackage(input: TeamsAppPackageInput): Buffer {
    assertIconSize('color icon', input.ColorIcon, COLOR_ICON_SIZE);
    assertIconSize('outline icon', input.OutlineIcon, OUTLINE_ICON_SIZE);
    const manifestJson = JSON.stringify(input.Manifest, null, MANIFEST_JSON_INDENT) + '\n';
    return CreateZipArchive([
        { Name: MANIFEST_FILE_NAME, Data: Buffer.from(manifestJson, 'utf8') },
        { Name: input.Manifest.icons.color, Data: input.ColorIcon },
        { Name: input.Manifest.icons.outline, Data: input.OutlineIcon },
    ]);
}

/** The app package file name: the short name as a command-style name, then the version. `mj-bot-dev-1.3.1.zip`. */
export function TeamsAppPackageFileName(manifest: TeamsAppManifest): string {
    const baseName = AgentCommandName(manifest.name.short) || 'teams-app';
    return `${baseName}-${manifest.version}.zip`;
}

function assertIconSize(label: string, data: Uint8Array, size: number): void {
    const actual = ReadPngSize(data);
    if (!actual) {
        throw new Error(`The ${label} must be a PNG file.`);
    }
    if (actual.Width !== size || actual.Height !== size) {
        throw new Error(`The ${label} must be ${size}x${size} pixels; it is ${actual.Width}x${actual.Height}.`);
    }
}
