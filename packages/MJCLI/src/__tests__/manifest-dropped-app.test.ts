/**
 * Tests for FindDroppingDevWorkspace: `mj codegen manifest` skips an app shell that the enclosing
 * `mj dev workspace` parent dropped (`--drop MJ=packages/MJExplorer`), instead of failing the
 * workspace build on a shell that was deliberately never installed.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FindDroppingDevWorkspace } from '../commands/codegen/manifest.js';

const WORKSPACE_YAML = [
    'linkWorkspacePackages: true',
    '',
    'packages:',
    "  - 'Host/apps/MJAPI'",
    "  - 'MJ'",
    "  - 'MJ/packages/*'",
    "  - '!MJ/packages/MJAPI'",
    '  - !MJ/packages/MJExplorer',
    '',
].join('\n');

describe('FindDroppingDevWorkspace', () => {
    let parent: string;

    beforeEach(() => {
        parent = mkdtempSync(join(tmpdir(), 'mj-dropped-app-'));
        for (const dir of ['MJ/packages/MJAPI', 'MJ/packages/MJExplorer', 'MJ/packages/CodeGenAPI', 'Host/apps/MJAPI']) {
            mkdirSync(join(parent, dir), { recursive: true });
        }
        writeFileSync(join(parent, 'pnpm-workspace.yaml'), WORKSPACE_YAML);
    });

    afterEach(() => {
        rmSync(parent, { recursive: true, force: true });
    });

    const withSentinel = (): void => writeFileSync(join(parent, '.mj-dev-workspace.json'), '{}');

    it('names the dev workspace that drops the app, quoted or bare negation', () => {
        withSentinel();
        expect(FindDroppingDevWorkspace(join(parent, 'MJ/packages/MJAPI'))).toBe(parent);
        expect(FindDroppingDevWorkspace(join(parent, 'MJ/packages/MJExplorer/'))).toBe(parent);
    });

    it('returns null for an app the workspace installs', () => {
        withSentinel();
        expect(FindDroppingDevWorkspace(join(parent, 'MJ/packages/CodeGenAPI'))).toBeNull();
        expect(FindDroppingDevWorkspace(join(parent, 'Host/apps/MJAPI'))).toBeNull();
    });

    it('ignores a plain pnpm workspace without the dev-workspace sentinel', () => {
        expect(FindDroppingDevWorkspace(join(parent, 'MJ/packages/MJAPI'))).toBeNull();
    });

    it('returns null when no enclosing workspace exists', () => {
        rmSync(join(parent, 'pnpm-workspace.yaml'));
        withSentinel();
        expect(FindDroppingDevWorkspace(join(parent, 'MJ/packages/MJAPI'))).toBeNull();
    });
});
