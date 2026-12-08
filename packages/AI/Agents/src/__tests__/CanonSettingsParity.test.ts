/**
 * @fileoverview Slice 1 parity test verifying that:
 * 1. Every key in `CanonContextConfig` / `CANON_CONTEXT_SETTING_KEYS` has a seeded `MJ: Application Settings`
 *    row under `Knowledge Hub` with matching default and complete documentation.
 * 2. Every seeded `canon.*` row in `metadata/application-settings/` is actively read by production code
 *    (catches dead switches like the removed `canon.autonomy.*` catalog).
 * 3. Every `canon.*` setting literal read in production code is seeded in `metadata/application-settings/`.
 * 4. The `Safe-by-Default Configuration Reference` switch table in `guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md`
 *    lists only keys accepted by this parity check.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
    CANON_CONTEXT_SETTING_KEYS,
    DEFAULT_CANON_CONTEXT_CONFIG,
    type CanonContextConfig,
} from '../canon/CanonContextConfig';

interface ApplicationSettingSeedRow {
    readonly fields: {
        readonly ApplicationID: string | null;
        readonly Name: string;
        readonly Value: string;
        readonly Comments?: string;
    };
    readonly primaryKey: {
        readonly ID: string;
    };
    readonly sync?: unknown;
    readonly deleteRecord?: {
        readonly delete?: boolean;
        readonly deletedAt?: string;
    };
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../../..');
const SETTINGS_DIR = path.join(REPO_ROOT, 'metadata/application-settings');
const PACKAGES_DIR = path.join(REPO_ROOT, 'packages');
const GUIDE_PATH = path.join(REPO_ROOT, 'guides/CANON_AND_SEMANTIC_GRAPHS_GUIDE.md');

const CANON_KEY_LITERAL_RE = /^canon\.[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+$/;
const CANON_KEY_INLINE_RE = /\bcanon\.[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+/g;

function collectProductionTsFiles(dir: string, out: string[] = []): string[] {
    if (!existsSync(dir)) return out;
    for (const entry of readdirSync(dir)) {
        if (
            entry === 'node_modules' ||
            entry === 'dist' ||
            entry === '__tests__' ||
            entry === 'generated' ||
            entry === 'TestingFramework'
        ) {
            continue;
        }
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) {
            collectProductionTsFiles(full, out);
        } else if (
            entry.endsWith('.ts') &&
            !entry.endsWith('.test.ts') &&
            !entry.endsWith('.spec.ts') &&
            !entry.endsWith('.d.ts')
        ) {
            out.push(full);
        }
    }
    return out;
}

function loadSeededCanonSettings(): Map<string, { readonly file: string; readonly row: ApplicationSettingSeedRow }> {
    const map = new Map<string, { readonly file: string; readonly row: ApplicationSettingSeedRow }>();
    for (const file of readdirSync(SETTINGS_DIR).sort()) {
        if (!file.endsWith('.json') || file === '.mj-sync.json') continue;
        const rows = JSON.parse(readFileSync(path.join(SETTINGS_DIR, file), 'utf8')) as ApplicationSettingSeedRow[];
        for (const row of rows) {
            if (row.deleteRecord?.delete === true) continue;
            const name = row.fields?.Name?.trim();
            if (!name || !name.startsWith('canon.')) continue;
            expect(map.has(name), `Duplicate seeded canon.* setting '${name}' in ${file}`).toBe(false);
            map.set(name, { file, row });
        }
    }
    return map;
}

/**
 * Heuristic reader detector used alongside AST string-literal walking below (Finding 1265):
 * any `canon.*` literal found in a production file containing one of these markers counts as "read",
 * so a key mentioned only in a log string or unused constant inside such a file would match.
 * Actual runtime behavior is covered by dedicated per-setting unit tests (and clustering/review-queue
 * default constant parity is verified in `CanonClusteringSettingsParity.test.ts`).
 */
function isSettingsReaderSource(text: string): boolean {
    return (
        text.includes('ApplicationSettingEngine') ||
        text.includes('ReadKnowledgeHubSettingsWithSystemAuthority') ||
        text.includes('MJ: Application Settings') ||
        text.includes('CANON_CONTEXT_SETTING_KEYS') ||
        text.includes('CANON_MEDIA_SETTING_KEYS') ||
        text.includes('CANON_NEAR_DUPLICATE_SETTING_KEYS')
    );
}

function collectCodeReadCanonKeys(): Map<string, Set<string>> {
    const readersByKey = new Map<string, Set<string>>();
    for (const file of collectProductionTsFiles(PACKAGES_DIR)) {
        const text = readFileSync(file, 'utf8');
        if (!text.includes('canon.') || !isSettingsReaderSource(text)) {
            continue;
        }
        const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
        const relFile = path.relative(REPO_ROOT, file);
        const visit = (node: ts.Node): void => {
            if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
                const value = node.text.trim();
                if (CANON_KEY_LITERAL_RE.test(value)) {
                    const set = readersByKey.get(value) ?? new Set<string>();
                    set.add(relFile);
                    readersByKey.set(value, set);
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(sf);
    }
    return readersByKey;
}

function extractSwitchTableCanonKeys(guideMarkdown: string): string[] {
    const startIdx = guideMarkdown.indexOf('### Safe-by-Default Configuration Reference');
    expect(startIdx, 'Missing Safe-by-Default Configuration Reference section in guide').toBeGreaterThanOrEqual(0);
    const afterStart = guideMarkdown.slice(startIdx);
    const nextHeadingMatch = /\n###\s+/.exec(afterStart.slice(1));
    const section = nextHeadingMatch ? afterStart.slice(0, nextHeadingMatch.index + 1) : afterStart;

    const keys: string[] = [];
    for (const line of section.split('\n')) {
        if (!line.trim().startsWith('|')) continue;
        for (const match of line.matchAll(CANON_KEY_INLINE_RE)) {
            keys.push(match[0]);
        }
    }
    return keys;
}

describe('Canon Settings Seed & Reader Parity (Slice 1)', () => {
    const seeded = loadSeededCanonSettings();
    const codeReadKeys = collectCodeReadCanonKeys();

    it('keeps CanonContextConfig, CANON_CONTEXT_SETTING_KEYS, and DEFAULT_CANON_CONTEXT_CONFIG in 1-to-1 lockstep', () => {
        const keyMapKeys = Object.keys(CANON_CONTEXT_SETTING_KEYS).sort() as Array<keyof CanonContextConfig>;
        const defaultKeys = Object.keys(DEFAULT_CANON_CONTEXT_CONFIG).sort() as Array<keyof CanonContextConfig>;
        expect(keyMapKeys).toEqual(defaultKeys);
    });

    it('seeds every key in CanonContextConfig with matching default and complete description', () => {
        for (const [prop, settingKey] of Object.entries(CANON_CONTEXT_SETTING_KEYS)) {
            const entry = seeded.get(settingKey);
            expect(entry, `Missing seeded metadata row for CanonContextConfig.${prop} ('${settingKey}')`).toBeDefined();

            const row = entry!.row;
            expect(row.fields.ApplicationID).toBe('@lookup:MJ: Applications.Name=Knowledge Hub');
            expect(row.primaryKey.ID).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);

            const defaultVal = DEFAULT_CANON_CONTEXT_CONFIG[prop as keyof CanonContextConfig];
            if (typeof defaultVal === 'number') {
                expect(Number(row.fields.Value), `Default mismatch for '${settingKey}'`).toBe(defaultVal);
            } else {
                expect(row.fields.Value, `Default mismatch for '${settingKey}'`).toBe(String(defaultVal));
            }

            const comments = row.fields.Comments ?? '';
            expect(comments.length, `Missing Comments on '${settingKey}'`).toBeGreaterThan(20);
            expect(comments, `Comments on '${settingKey}' must state who may change it`).toContain('Who may change:');
            expect(comments, `Comments on '${settingKey}' must state limit/disabled behavior`).toContain('At limit');
        }
    });

    it('fails if any seeded canon.* row is read by no production code', () => {
        const unread: string[] = [];
        for (const key of seeded.keys()) {
            const readers = codeReadKeys.get(key);
            if (!readers || readers.size === 0) {
                unread.push(key);
            }
        }
        expect(unread, `Seeded canon.* settings with no code reader: ${unread.join(', ')}`).toEqual([]);
        expect([...seeded.keys()].some((k) => k.startsWith('canon.autonomy.'))).toBe(false);
    });

    it('fails if any canon.* setting read by production code lacks a seeded row', () => {
        const unseeded: string[] = [];
        for (const [key, readers] of codeReadKeys.entries()) {
            if (!seeded.has(key)) {
                unseeded.push(`${key} (read in ${[...readers].join(', ')})`);
            }
        }
        expect(unseeded, `Code-read canon.* settings missing from metadata/application-settings: ${unseeded.join('; ')}`).toEqual([]);
    });

    it('ensures the Canon guide switch table lists only keys accepted by this parity check', () => {
        const guideText = readFileSync(GUIDE_PATH, 'utf8');
        const tableKeys = extractSwitchTableCanonKeys(guideText);
        expect(tableKeys.length).toBeGreaterThan(0);

        const rejected = tableKeys.filter((k) => !seeded.has(k) || !codeReadKeys.has(k));
        expect(rejected, `Guide switch table lists unaccepted keys: ${rejected.join(', ')}`).toEqual([]);
        expect(tableKeys.some((k) => k.startsWith('canon.autonomy.'))).toBe(false);
        expect(guideText).toContain('### Retired `canon.autonomy.*` Key Migration');
        expect(guideText).toContain('restricted to Administrators');
        expect(guideText).not.toContain('in the baseline entity permissions, `Developer` and `Integration` roles');
    });

    it('Slice 10: restricts canon.* Application Settings writes to Administrators via MJ RLS metadata and updates docs', () => {
        const rlsFilterPath = path.join(
            REPO_ROOT,
            'metadata/row-level-security-filters/.canon-application-settings-rls-filters.json',
        );
        const entityPermPath = path.join(
            REPO_ROOT,
            'metadata/entity-permissions/.canon-application-settings-permissions.json',
        );
        expect(existsSync(rlsFilterPath), 'Missing Slice 10 RLS filter metadata').toBe(true);
        expect(existsSync(entityPermPath), 'Missing Slice 10 entity permissions metadata').toBe(true);

        const rlsRows = JSON.parse(readFileSync(rlsFilterPath, 'utf8')) as Array<{
            fields: { Name: string; FilterText: string; PlatformVariants: string };
            primaryKey: { ID: string };
        }>;
        expect(rlsRows).toHaveLength(1);
        const filterName = rlsRows[0].fields.Name;
        expect(rlsRows[0].fields.FilterText).toContain("NOT LIKE 'canon.%'");
        const variants = JSON.parse(rlsRows[0].fields.PlatformVariants) as { FilterText?: { postgresql?: string } };
        expect(variants.FilterText?.postgresql).toContain("NOT LIKE 'canon.%'");

        const permRows = JSON.parse(readFileSync(entityPermPath, 'utf8')) as Array<{
            fields: {
                EntityID: string;
                RoleID: string;
                CanRead: boolean;
                CanCreate: boolean;
                CanUpdate: boolean;
                CanDelete: boolean;
                ReadRLSFilterID?: string | null;
                CreateRLSFilterID?: string | null;
                UpdateRLSFilterID?: string | null;
                DeleteRLSFilterID?: string | null;
            };
        }>;
        const expectedFilterLookup = `@lookup:MJ: Row Level Security Filters.Name=${filterName}`;
        for (const roleName of ['Developer', 'Integration']) {
            const row = permRows.find((p) => p.fields.RoleID === `@lookup:MJ: Roles.Name=${roleName}`);
            expect(row, `Missing MJ: Application Settings permission row for ${roleName}`).toBeDefined();
            expect(row!.fields.EntityID).toBe('@lookup:MJ: Entities.Name=MJ: Application Settings');
            expect(row!.fields.CanRead).toBe(true);
            expect(row!.fields.ReadRLSFilterID ?? null).toBeNull();
            expect(row!.fields.CreateRLSFilterID).toBe(expectedFilterLookup);
            expect(row!.fields.UpdateRLSFilterID).toBe(expectedFilterLookup);
            if (roleName === 'Developer') {
                expect(row!.fields.CanDelete).toBe(false);
                expect(row!.fields.DeleteRLSFilterID ?? null).toBeNull();
            } else {
                expect(row!.fields.CanDelete).toBe(true);
                expect(row!.fields.DeleteRLSFilterID).toBe(expectedFilterLookup);
            }
        }
        const sysRow = permRows.find((p) => p.fields.RoleID === '@lookup:MJ: Roles.Name=System');
        expect(sysRow, 'Missing unrestricted System role grant on MJ: Application Settings').toBeDefined();
        expect(sysRow!.fields.CanCreate && sysRow!.fields.CanUpdate && sysRow!.fields.CanDelete).toBe(true);
        expect(sysRow!.fields.CreateRLSFilterID ?? null).toBeNull();

        for (const [key, entry] of seeded.entries()) {
            const comments = entry.row.fields.Comments ?? '';
            expect(
                comments,
                `Stale pre-Slice-10 write-permission prose on '${key}'`,
            ).not.toContain('in the baseline MJ: Application Settings grant, Developer and Integration roles');
            if (comments.includes('Who may change:')) {
                expect(
                    comments,
                    `Updated Who may change text on '${key}' must specify application-layer Administrator restriction`,
                ).toContain('restricted to Administrators at the application layer');
                expect(
                    comments,
                    `Updated Who may change text on '${key}' must not claim unconditional Administrators only`,
                ).not.toContain('Administrators only');
            }
        }
    });
});
