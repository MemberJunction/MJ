/**
 * @fileoverview Node.js filesystem IO helpers for WorldManifest documents.
 * Kept separate from the pure, browser-safe `./index.ts` barrel so browser consumers
 * never pull in `node:fs` or `node:path`.
 * @module @memberjunction/testing-engine/world-manifest/io
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { ValidateWorldManifest } from './schema';
import type { WorldManifest } from './types';

/**
 * Loads and validates a {@link WorldManifest} JSON file from disk.
 * Throws if the file cannot be read, contains invalid JSON, or fails schema validation.
 */
export async function LoadWorldManifestFile(filePath: string): Promise<WorldManifest> {
    const raw = await readFile(filePath, 'utf8');
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to parse WorldManifest JSON at '${filePath}': ${msg}`);
    }
    const result = ValidateWorldManifest(parsed);
    if (!result.Valid || !result.Manifest) {
        throw new Error(`Invalid WorldManifest at '${filePath}': ${result.Errors.join('; ')}`);
    }
    return result.Manifest;
}

/**
 * Validates and writes a {@link WorldManifest} JSON file to disk, creating parent
 * directories when needed.
 */
export async function WriteWorldManifestFile(filePath: string, manifest: WorldManifest): Promise<void> {
    const result = ValidateWorldManifest(manifest);
    if (!result.Valid) {
        throw new Error(`Refusing to write invalid WorldManifest to '${filePath}': ${result.Errors.join('; ')}`);
    }
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}
