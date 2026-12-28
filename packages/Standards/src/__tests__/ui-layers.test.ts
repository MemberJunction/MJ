import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    IsAllowed,
    IsValidUILayer,
    ParseCanonicalUILayer,
    ParseImports,
    ProbeUndeclaredPackages,
    StripComments,
    UILayersCheck,
    type CanonicalUILayer,
} from '../checks/ui-layers.js';

describe('StripComments', () => {
    it('blanks line comments while preserving line numbers', () => {
        const source = ['const a = 1;', '// this calls new RunView() on the global provider', 'const b = 2;'].join('\n');
        const stripped = StripComments(source);
        expect(stripped.split('\n')).toHaveLength(3);
        expect(stripped).not.toContain('RunView');
    });

    it('blanks block comments while preserving line numbers', () => {
        const source = ['/**', ' * Loads via new Metadata() today.', ' */', 'export class X {}'].join('\n');
        const stripped = StripComments(source);
        expect(stripped.split('\n')[3]).toBe('export class X {}');
        expect(stripped).not.toContain('Metadata');
    });

    it('leaves real code alone', () => {
        expect(StripComments('const rv = new RunView();')).toBe('const rv = new RunView();');
    });
});

describe('ParseImports', () => {
    it('captures named bindings and the specifier', () => {
        const [r] = ParseImports(`import { Router, ActivatedRoute } from '@angular/router';`);
        expect(r.Specifier).toBe('@angular/router');
        expect(r.Names).toEqual(['Router', 'ActivatedRoute']);
    });

    it('unwraps type-only and aliased bindings to the source name', () => {
        const [r] = ParseImports(`import { type NavigationService as Nav } from '@memberjunction/ng-shared';`);
        expect(r.Names).toEqual(['NavigationService']);
    });

    it('handles multi-line clauses', () => {
        const [r] = ParseImports(`import {\n  BaseResourceComponent,\n  SharedService,\n} from '@memberjunction/ng-shared';`);
        expect(r.Names).toEqual(['BaseResourceComponent', 'SharedService']);
    });

    it('captures re-exports, which bind symbols just as imports do', () => {
        const [r] = ParseImports(`export { Router } from '@angular/router';`);
        expect(r.Names).toEqual(['Router']);
    });

    it('does not treat a namespace import as a named binding', () => {
        const [r] = ParseImports(`import * as path from 'node:path';`);
        expect(r.Names).toEqual([]);
    });

    it('parses imports cleanly after large non-re-export declarations without backtracking', () => {
        const exportsBlock = Array.from({ length: 400 }, (_, i) => `export interface Item${i} { Value${i}: string; }`).join('\n');
        const source = `${exportsBlock}\nimport { Router } from '@angular/router';`;
        const start = performance.now();
        const records = ParseImports(source);
        const elapsedMs = performance.now() - start;
        expect(records).toEqual([{ Specifier: '@angular/router', Names: ['Router'], Line: 401 }]);
        expect(elapsedMs).toBeLessThan(100);
    });
});

describe('IsAllowed — the reviewed-exception marker', () => {
    it('honours a marker on the offending line', () => {
        expect(IsAllowed([`import { Router } from '@angular/router'; // mj-ui-layers-allow: why`], 1)).toBe(true);
    });

    it('honours a marker on the line directly above', () => {
        expect(IsAllowed(['// mj-ui-layers-allow: why', `import { Router } from '@angular/router';`], 2)).toBe(true);
    });

    it('does NOT reach further than one line above', () => {
        // A wider window would let a marker drift away from the thing it excuses.
        expect(IsAllowed(['// mj-ui-layers-allow: why', '', `import { Router } from '@angular/router';`], 3)).toBe(false);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Filesystem-backed behaviour
// ─────────────────────────────────────────────────────────────────────────────

let repo: string;

function writePackage(name: string, manifest: Record<string, unknown>, files: Record<string, string>): string {
    const dir = join(repo, 'packages', name);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `@demo/${name}`, ...manifest }, null, 2));
    for (const [file, content] of Object.entries(files)) writeFileSync(join(dir, 'src', file), content);
    return dir;
}

beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'mj-standards-'));
});
afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
});

const run = (options: Record<string, unknown> = {}) =>
    UILayersCheck.Run({ RepoRoot: repo, Roots: ['packages'], Options: { ...UILayersCheck.DefaultOptions, ...options } });

describe('UILayersCheck', () => {
    it('skips undeclared packages by default', async () => {
        writePackage('undeclared', {}, { 'a.ts': `import { Router } from '@angular/router';` });
        const result = await run();
        expect(result.Violations).toEqual([]);
    });

    it('flags a widget that imports Router', async () => {
        writePackage('w', { mjUILayer: 'widgets' }, { 'a.ts': `import { Router } from '@angular/router';` });
        const result = await run();
        expect(result.Violations.map((v) => v.Message)).toEqual(
            expect.arrayContaining([expect.stringContaining('@angular/router'), expect.stringContaining('Router')]),
        );
    });

    it('flags a widget that DECLARES router even without importing it', async () => {
        // The manifest half matters: nothing stops the next commit from using a declared dep.
        writePackage('w', { mjUILayer: 'widgets', dependencies: { '@angular/router': '21.1.3' } }, { 'a.ts': 'export const x = 1;' });
        const result = await run();
        expect(result.Violations).toHaveLength(1);
        expect(result.Violations[0].Message).toContain('declares "@angular/router"');
    });

    it('excuses a declaration that backs a marker-excused import', async () => {
        // Knip's dependency-check gate requires every real import to be declared, so a
        // marker-excused import FORCES a declaration — flagging it would deadlock the two gates.
        writePackage('w', { mjUILayer: 'widgets', dependencies: { '@memberjunction/ng-shared': '6.0.0' } }, {
            'a.ts': `// mj-ui-layers-allow: tracked in #3404\nimport { BaseResourceComponent } from '@memberjunction/ng-shared';`,
        });
        expect((await run()).Violations).toEqual([]);
    });

    it('still flags the declaration when the import has NO marker', async () => {
        writePackage('w', { mjUILayer: 'widgets', dependencies: { '@memberjunction/ng-shared': '6.0.0' } }, {
            'a.ts': `import { BaseResourceComponent } from '@memberjunction/ng-shared';`,
        });
        const result = await run();
        // Both halves flag: the import on its line, and the declaration in the manifest.
        expect(result.Violations.map((v) => v.Message)).toEqual(
            expect.arrayContaining([expect.stringContaining('imports'), expect.stringContaining('declares "@memberjunction/ng-shared"')]),
        );
    });

    it('a marker on one import does not excuse a different forbidden declaration', async () => {
        writePackage('w', { mjUILayer: 'widgets', dependencies: { '@angular/router': '21.1.3' } }, {
            'a.ts': `// mj-ui-layers-allow: tracked in #3404\nimport { BaseResourceComponent } from '@memberjunction/ng-shared';`,
        });
        const result = await run();
        expect(result.Violations).toHaveLength(1);
        expect(result.Violations[0].Message).toContain('declares "@angular/router"');
    });

    it('flags a zero-arg RunView but NOT one given a provider', async () => {
        // Regression: an earlier pattern flagged `new RunView(provider)`, which is correct code.
        // A gate that cries wolf is a gate that gets switched off.
        writePackage('w', { mjUILayer: 'widgets' }, {
            'bad.ts': 'const rv = new RunView();',
            'good.ts': 'const rv = new RunView(this.ProviderToUse);',
        });
        const result = await run();
        expect(result.Violations).toHaveLength(1);
        expect(result.Violations[0].File).toContain('bad.ts');
    });

    it('does not flag a banned construct that only appears in a comment', async () => {
        writePackage('w', { mjUILayer: 'widgets' }, { 'a.ts': '// historically this used new RunView()\nexport const x = 1;' });
        expect((await run()).Violations).toEqual([]);
    });

    it('honours the reviewed-exception marker', async () => {
        writePackage('w', { mjUILayer: 'widgets' }, {
            'a.ts': `// mj-ui-layers-allow: tracked in #123\nimport { Router } from '@angular/router';`,
        });
        expect((await run()).Violations).toEqual([]);
    });

    it('lets the shell layer route — it IS the navigation layer', async () => {
        writePackage('s', { mjUILayer: 'shell' }, { 'a.ts': `import { Router } from '@angular/router';` });
        expect((await run()).Violations).toEqual([]);
    });

    it('reports an invalid layer value rather than ignoring it', async () => {
        writePackage('x', { mjUILayer: 'widgetz' }, { 'a.ts': 'export const x = 1;' });
        const result = await run();
        expect(result.Violations).toHaveLength(1);
        expect(result.Violations[0].Message).toContain('not one of');
    });

    describe('locking', () => {
        it('requireDeclared makes an undeclared package a violation', async () => {
            writePackage('undeclared', {}, { 'a.ts': 'export const x = 1;' });
            const result = await run({ requireDeclared: true });
            expect(result.Violations).toHaveLength(1);
            expect(result.Violations[0].Message).toContain('no "mjUILayer" declaration');
        });

        it('requireDeclaredIn locks only the named subtree', async () => {
            // The shape a real migration takes: one tree clean and locked, the rest still adopting.
            mkdirSync(join(repo, 'packages', 'Angular'), { recursive: true });
            const lockedDir = join(repo, 'packages', 'Angular', 'locked');
            mkdirSync(join(lockedDir, 'src'), { recursive: true });
            writeFileSync(join(lockedDir, 'package.json'), JSON.stringify({ name: '@demo/locked' }));
            writeFileSync(join(lockedDir, 'src', 'a.ts'), 'export const x = 1;');
            writePackage('elsewhere', {}, { 'a.ts': 'export const x = 1;' });

            const result = await run({ requireDeclaredIn: ['packages/Angular'] });
            expect(result.Violations).toHaveLength(1);
            expect(result.Violations[0].Package).toBe('@demo/locked');
        });
    });
});

describe('ProbeUndeclaredPackages', () => {
    it('offers the strictest honest layer', async () => {
        writePackage('pure', {}, { 'a.ts': 'export const x = 1;' });
        const [probe] = ProbeUndeclaredPackages(repo, ['packages']);
        expect(probe.WouldPassAs[0]).toBe('runtime');
    });

    it('offers widgets for a clean Angular package', async () => {
        writePackage('w', {}, { 'a.ts': `import { Component } from '@angular/core';` });
        const [probe] = ProbeUndeclaredPackages(repo, ['packages']);
        expect(probe.WouldPassAs[0]).toBe('widgets');
    });

    it('NEVER offers shell, even though every package would pass as shell', async () => {
        // Regression, caught by a two-package test repo: an earlier version declared a
        // deliberately non-compliant package as `shell` — which checks nothing — handing it a
        // permanent exemption and producing a green check that meant nothing.
        writePackage('dirty', { dependencies: { '@angular/router': '21.1.3' } }, {
            'a.ts': `import { Router } from '@angular/router';\nconst rv = new RunView();`,
        });
        const [probe] = ProbeUndeclaredPackages(repo, ['packages']);
        expect(probe.WouldPassAs).not.toContain('shell');
        expect(probe.WouldPassAs).toEqual([]);
    });

    it('ignores packages that already declare a layer', async () => {
        writePackage('declared', { mjUILayer: 'widgets' }, { 'a.ts': 'export const x = 1;' });
        expect(ProbeUndeclaredPackages(repo, ['packages'])).toEqual([]);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// L0–L5 framework-suffix taxonomy & mjUILayerExports subpath enforcement
// ─────────────────────────────────────────────────────────────────────────────

function writeMultiEntryPackage(
    name: string,
    manifest: Record<string, unknown>,
    files: Record<string, string>,
): string {
    const dir = join(repo, 'packages', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `@demo/${name}`, ...manifest }, null, 2));
    for (const [relPath, content] of Object.entries(files)) {
        const full = join(dir, relPath);
        mkdirSync(join(full, '..'), { recursive: true });
        writeFileSync(full, content);
    }
    return dir;
}

describe('L0–L5 framework-suffix taxonomy', () => {
    const allCanonical: CanonicalUILayer[] = [
        'L0',
        'L1',
        'L1A',
        'L1R',
        'L1RN',
        'L2',
        'L2A',
        'L2R',
        'L2RN',
        'L3',
        'L3A',
        'L3R',
        'L3RN',
        'L4A',
        'L4R',
        'L5A',
        'L5R',
        'L5RN',
    ];

    it('accepts every canonical L0–L5 layer and legacy alias', () => {
        for (const layer of allCanonical) {
            expect(IsValidUILayer(layer)).toBe(true);
            const parsed = ParseCanonicalUILayer(layer);
            expect(parsed).not.toBeNull();
            expect(parsed?.Raw).toBe(layer);
        }
        for (const legacy of ['runtime', 'widgets', 'surface', 'shell']) {
            expect(IsValidUILayer(legacy)).toBe(true);
            expect(ParseCanonicalUILayer(legacy)).toBeNull();
        }
    });

    it('rejects malformed or out-of-taxonomy layer strings', () => {
        for (const bad of ['L0A', 'L0R', 'L4', 'L4RN', 'L5', 'L6', 'L1X', 'l1a', 'widgetz']) {
            expect(IsValidUILayer(bad)).toBe(false);
            expect(ParseCanonicalUILayer(bad)).toBeNull();
        }
    });

    it('L0 forbids Angular, React, React Native, @memberjunction/core*, core-entities, and global', async () => {
        writePackage(
            'l0-bad',
            { mjUILayer: 'L0' },
            {
                'a.ts': [
                    `import { Component } from '@angular/core';`,
                    `import React from 'react';`,
                    `import { View } from 'react-native';`,
                    `import { BaseEntity } from '@memberjunction/core';`,
                    `import { MJQueryEntity } from '@memberjunction/core-entities';`,
                    `import { UUIDsEqual } from '@memberjunction/global';`,
                ].join('\n'),
            },
        );
        const result = await run();
        const messages = result.Violations.map((v) => v.Message);
        expect(messages.some((m) => m.includes('@angular/core'))).toBe(true);
        expect(messages.some((m) => m.includes('"react"'))).toBe(true);
        expect(messages.some((m) => m.includes('"react-native"'))).toBe(true);
        expect(messages.some((m) => m.includes('@memberjunction/core"'))).toBe(true);
        expect(messages.some((m) => m.includes('@memberjunction/core-entities'))).toBe(true);
        expect(messages.some((m) => m.includes('@memberjunction/global'))).toBe(true);
    });

    it('L1 allows pure TS (and optional global) but forbids frameworks and MJ core', async () => {
        writePackage('l1-ok', { mjUILayer: 'L1' }, { 'a.ts': `import { MJGlobal } from '@memberjunction/global';\nexport const x = MJGlobal;` });
        writePackage(
            'l1-bad',
            { mjUILayer: 'L1' },
            {
                'a.ts': [
                    `import { Component } from '@angular/core';`,
                    `import { RunView } from '@memberjunction/core';`,
                ].join('\n'),
            },
        );
        const result = await run();
        expect(result.Violations.filter((v) => v.Package === '@demo/l1-ok')).toEqual([]);
        const badMsgs = result.Violations.filter((v) => v.Package === '@demo/l1-bad').map((v) => v.Message);
        expect(badMsgs.some((m) => m.includes('@angular/core'))).toBe(true);
        expect(badMsgs.some((m) => m.includes('@memberjunction/core'))).toBe(true);
    });

    it('L1A allows @angular/core but forbids React, MJ core, ng-base-*, Router, Explorer, and zero-arg RunView', async () => {
        writePackage('l1a-ok', { mjUILayer: 'L1A' }, { 'a.ts': `import { Component } from '@angular/core';\nexport class X {}` });
        writePackage(
            'l1a-bad',
            { mjUILayer: 'L1A' },
            {
                'a.ts': [
                    `import React from 'react';`,
                    `import { Router } from '@angular/router';`,
                    `import { BaseEntity } from '@memberjunction/core';`,
                    `import { BaseFormComponent } from '@memberjunction/ng-base-forms';`,
                    `import { SharedService } from '@memberjunction/ng-shared';`,
                    `const rv = new RunView();`,
                ].join('\n'),
            },
        );
        const result = await run();
        expect(result.Violations.filter((v) => v.Package === '@demo/l1a-ok')).toEqual([]);
        const badMsgs = result.Violations.filter((v) => v.Package === '@demo/l1a-bad').map((v) => v.Message);
        expect(badMsgs.some((m) => m.includes('"react"'))).toBe(true);
        expect(badMsgs.some((m) => m.includes('@angular/router'))).toBe(true);
        expect(badMsgs.some((m) => m.includes('@memberjunction/core'))).toBe(true);
        expect(badMsgs.some((m) => m.includes('@memberjunction/ng-base-forms'))).toBe(true);
        expect(badMsgs.some((m) => m.includes('@memberjunction/ng-shared'))).toBe(true);
        expect(badMsgs.some((m) => m.includes('new RunView()'))).toBe(true);
    });

    it('L1R and L1RN allow React/RN but forbid Angular and MJ core', async () => {
        writePackage('l1r-ok', { mjUILayer: 'L1R' }, { 'a.tsx': `import React from 'react';\nexport const C = () => null;` });
        writePackage(
            'l1r-bad',
            { mjUILayer: 'L1R' },
            { 'a.tsx': `import { Component } from '@angular/core';\nimport { RunView } from '@memberjunction/core';` },
        );
        writePackage(
            'l1rn-bad',
            { mjUILayer: 'L1RN' },
            { 'a.tsx': `import { Component } from '@angular/core';\nimport { MJQueryEntity } from '@memberjunction/core-entities';` },
        );
        const result = await run();
        expect(result.Violations.filter((v) => v.Package === '@demo/l1r-ok')).toEqual([]);
        expect(result.Violations.filter((v) => v.Package === '@demo/l1r-bad').length).toBeGreaterThanOrEqual(2);
        expect(result.Violations.filter((v) => v.Package === '@demo/l1rn-bad').length).toBeGreaterThanOrEqual(2);
    });

    it('L2/L2A/L2R/L2RN allow MJ core while enforcing framework & Explorer bans', async () => {
        writePackage('l2-ok', { mjUILayer: 'L2' }, { 'a.ts': `import { BaseEntity } from '@memberjunction/core';\nexport class X {}` });
        writePackage('l2-bad', { mjUILayer: 'L2' }, { 'a.ts': `import { Component } from '@angular/core';` });
        writePackage('l2a-ok', { mjUILayer: 'L2A' }, { 'a.ts': `import { BaseEntity } from '@memberjunction/core';\nconst rv = new RunView(this.ProviderToUse);` });
        writePackage('l2a-bad', { mjUILayer: 'L2A' }, { 'a.ts': `import { Router } from '@angular/router';\nimport React from 'react';` });
        writePackage('l2r-ok', { mjUILayer: 'L2R' }, { 'a.tsx': `import React from 'react';\nimport { BaseEntity } from '@memberjunction/core';` });
        writePackage('l2r-bad', { mjUILayer: 'L2R' }, { 'a.tsx': `import { Component } from '@angular/core';` });
        writePackage('l2rn-bad', { mjUILayer: 'L2RN' }, { 'a.tsx': `import { Component } from '@angular/core';` });
        const result = await run();
        for (const ok of ['@demo/l2-ok', '@demo/l2a-ok', '@demo/l2r-ok']) {
            expect(result.Violations.filter((v) => v.Package === ok)).toEqual([]);
        }
        for (const bad of ['@demo/l2-bad', '@demo/l2a-bad', '@demo/l2r-bad', '@demo/l2rn-bad']) {
            expect(result.Violations.filter((v) => v.Package === bad).length).toBeGreaterThanOrEqual(1);
        }
    });

    it('L3/L3A/L3R/L3RN allow MJ core & domain code while keeping Router/Explorer banned', async () => {
        writePackage('l3-ok', { mjUILayer: 'L3' }, { 'a.ts': `import { RunView } from '@memberjunction/core';` });
        writePackage('l3-bad', { mjUILayer: 'L3' }, { 'a.ts': `import React from 'react';` });
        writePackage('l3a-bad', { mjUILayer: 'L3A' }, { 'a.ts': `import { NavigationService } from '@memberjunction/ng-shared';\nconst rq = new RunQuery();` });
        writePackage('l3r-bad', { mjUILayer: 'L3R' }, { 'a.tsx': `import { Component } from '@angular/core';` });
        writePackage('l3rn-bad', { mjUILayer: 'L3RN' }, { 'a.tsx': `import { Component } from '@angular/core';` });
        const result = await run();
        expect(result.Violations.filter((v) => v.Package === '@demo/l3-ok')).toEqual([]);
        for (const bad of ['@demo/l3-bad', '@demo/l3a-bad', '@demo/l3r-bad', '@demo/l3rn-bad']) {
            expect(result.Violations.filter((v) => v.Package === bad).length).toBeGreaterThanOrEqual(1);
        }
    });

    it('L4A/L4R allow NavigationService and RouterModule but ban imperative Router/ActivatedRoute/NavigationEnd', async () => {
        writePackage('l4a-ok', { mjUILayer: 'L4A' }, { 'a.ts': `import { NavigationService } from '@memberjunction/ng-shared';\nimport { RouterModule } from '@angular/router';` });
        writePackage('l4a-bad', { mjUILayer: 'L4A' }, { 'a.ts': `import { Router, ActivatedRoute, NavigationEnd } from '@angular/router';` });
        writePackage('l4r-bad', { mjUILayer: 'L4R' }, { 'a.tsx': `import { Router } from 'next/router';` });
        const result = await run();
        expect(result.Violations.filter((v) => v.Package === '@demo/l4a-ok')).toEqual([]);
        expect(result.Violations.filter((v) => v.Package === '@demo/l4a-bad')).toHaveLength(3);
        expect(result.Violations.filter((v) => v.Package === '@demo/l4r-bad')).toHaveLength(1);
    });

    it('L5A/L5R/L5RN allow full shell routing and framework imports', async () => {
        writePackage('l5a', { mjUILayer: 'L5A' }, { 'a.ts': `import { Router } from '@angular/router';` });
        writePackage('l5r', { mjUILayer: 'L5R' }, { 'a.tsx': `import React from 'react';\nimport { Router } from 'next/router';` });
        writePackage('l5rn', { mjUILayer: 'L5RN' }, { 'a.tsx': `import { View } from 'react-native';` });
        const result = await run();
        expect(result.Violations).toEqual([]);
    });
});

describe('mjUILayerExports per-subpath enforcement', () => {
    const multiExports = {
        './core': { types: './dist/core/index.d.ts', default: './dist/core/index.js' },
        './angular': { types: './dist/angular/index.d.ts', default: './dist/angular/index.js' },
        './react': { types: './dist/react/index.d.ts', default: './dist/react/index.js' },
        './react-native': { types: './dist/react-native/index.d.ts', default: './dist/react-native/index.js' },
        './component-spec': { types: './dist/component-spec/index.d.ts', default: './dist/component-spec/index.js' },
    };

    const multiLayerMap = {
        './core': 'L0',
        './angular': 'L1A',
        './react': 'L1R',
        './react-native': 'L1RN',
        './component-spec': 'L1R',
    };

    it('passes a clean multi-entrypoint package with shared framework peerDependencies', async () => {
        writeMultiEntryPackage(
            'primitives',
            {
                mjUILayer: 'L0',
                exports: multiExports,
                mjUILayerExports: multiLayerMap,
                peerDependencies: { '@angular/core': '^21.0.0', react: '^19.0.0', 'react-native': '^0.76.0' },
            },
            {
                'src/core/index.ts': `export const token = '--mj-brand-primary';`,
                'src/angular/index.ts': `import { Component } from '@angular/core';\nexport class Btn {}`,
                'src/react/index.tsx': `import React from 'react';\nexport const Btn = () => null;`,
                'src/react-native/index.tsx': `import { View } from 'react-native';\nexport const Btn = () => View;`,
                'src/component-spec/index.tsx': `import React from 'react';\nexport const Spec = () => null;`,
            },
        );
        const result = await run();
        expect(result.Violations).toEqual([]);
    });

    it('catches @angular/core leaking into ./core (L0) and @memberjunction/core leaking into ./react (L1R)', async () => {
        writeMultiEntryPackage(
            'primitives-leak',
            {
                mjUILayer: 'L0',
                exports: multiExports,
                mjUILayerExports: multiLayerMap,
                peerDependencies: { '@angular/core': '^21.0.0', react: '^19.0.0' },
            },
            {
                'src/core/index.ts': `import { Component } from '@angular/core';\nexport const x = Component;`,
                'src/angular/index.ts': `import { Component } from '@angular/core';\nexport class Btn {}`,
                'src/react/index.tsx': `import { RunView } from '@memberjunction/core';\nexport const rv = RunView;`,
                'src/react-native/index.tsx': `import { View } from 'react-native';\nexport const Btn = () => View;`,
                'src/component-spec/index.tsx': `import React from 'react';\nexport const Spec = () => null;`,
            },
        );
        const result = await run();
        const messages = result.Violations.map((v) => v.Message);
        expect(messages.some((m) => m.includes('export "./core" (L0)') && m.includes('@angular/core'))).toBe(true);
        expect(messages.some((m) => m.includes('export "./react" (L1R)') && m.includes('@memberjunction/core'))).toBe(true);
        // Manifest peerDependencies allowed because ./angular (L1A) and ./react (L1R) permit them
        expect(messages.some((m) => m.includes('declares "@angular/core"'))).toBe(false);
        expect(messages.some((m) => m.includes('declares "react"'))).toBe(false);
    });

    it('still flags a manifest dependency forbidden by EVERY active export layer', async () => {
        writeMultiEntryPackage(
            'primitives-bad-dep',
            {
                mjUILayer: 'L0',
                exports: { './core': './dist/core/index.js', './react': './dist/react/index.js' },
                mjUILayerExports: { './core': 'L0', './react': 'L1R' },
                dependencies: { '@memberjunction/core': '6.0.0' },
            },
            {
                'src/core/index.ts': `export const x = 1;`,
                'src/react/index.tsx': `import React from 'react';\nexport const R = () => null;`,
            },
        );
        const result = await run();
        expect(result.Violations).toHaveLength(1);
        expect(result.Violations[0].Message).toContain('declares "@memberjunction/core"');
    });

    it('fails clearly on invalid layer values or unmapped/missing subpath keys in mjUILayerExports', async () => {
        writeMultiEntryPackage(
            'primitives-invalid',
            {
                exports: { './core': './dist/core/index.js' },
                mjUILayerExports: {
                    './core': 'L9Z',
                    './missing': 'L1R',
                    '../escape': 'L0',
                },
            },
            {
                'src/core/index.ts': `export const x = 1;`,
            },
        );
        const result = await run();
        const messages = result.Violations.map((v) => v.Message);
        expect(messages.some((m) => m.includes('invalid layer "L9Z"'))).toBe(true);
        expect(messages.some((m) => m.includes('not declared in package.json "exports"'))).toBe(true);
        expect(messages.some((m) => m.includes('must be "." or start with "./"'))).toBe(true);
    });
});

describe('Svelte UI layers (L1S-L5S)', () => {
    it('recognizes L1S through L5S as valid canonical UI layers', () => {
        for (const layer of ['L1S', 'L2S', 'L3S', 'L4S', 'L5S'] as const) {
            expect(IsValidUILayer(layer)).toBe(true);
            const parsed = ParseCanonicalUILayer(layer);
            expect(parsed).not.toBeNull();
            expect(parsed?.Suffix).toBe('S');
        }
    });
});

describe('ui-layers downward-only dependency direction', () => {
    it('flags an upward workspace dependency (e.g. L2A depending on L3A)', async () => {
        writeMultiEntryPackage(
            'higher-l3a',
            {
                name: '@memberjunction/test-l3a',
                mjUILayer: 'L3A',
            },
            { 'src/index.ts': 'export const a = 1;' },
        );
        writeMultiEntryPackage(
            'lower-l2a',
            {
                name: '@memberjunction/test-l2a',
                mjUILayer: 'L2A',
                dependencies: { '@memberjunction/test-l3a': 'workspace:*' },
            },
            { 'src/index.ts': 'export const b = 2;' },
        );
        const result = await run();
        expect(result.Violations.some((v) => v.Message.includes('@memberjunction/test-l3a') && v.Message.includes('L3A'))).toBe(true);
    });

    it('allows downward and same-layer workspace dependencies (L3A -> L2A, L2A -> L1A)', async () => {
        writeMultiEntryPackage(
            'base-l1a',
            {
                name: '@memberjunction/test-base-l1a',
                mjUILayer: 'L1A',
            },
            { 'src/index.ts': 'export const a = 1;' },
        );
        writeMultiEntryPackage(
            'mid-l2a',
            {
                name: '@memberjunction/test-mid-l2a',
                mjUILayer: 'L2A',
                dependencies: { '@memberjunction/test-base-l1a': 'workspace:*' },
            },
            { 'src/index.ts': 'export const b = 2;' },
        );
        writeMultiEntryPackage(
            'top-l3a',
            {
                name: '@memberjunction/test-top-l3a',
                mjUILayer: 'L3A',
                dependencies: { '@memberjunction/test-mid-l2a': 'workspace:*' },
            },
            { 'src/index.ts': 'export const c = 3;' },
        );
        const result = await run();
        expect(result.Violations).toHaveLength(0);
    });
});

describe('ui-layers True Lift-and-Shift consumer adoption (requireConsumerIn / requireControllerConsumerIn)', () => {
    it('flags an unconsumed bare L0 package under requireConsumerIn', async () => {
        writeMultiEntryPackage(
            'UI/orphan-core',
            {
                name: '@memberjunction/orphan-core',
                mjUILayer: 'L0',
            },
            { 'src/index.ts': 'export const value = 1;' },
        );
        const result = await run({ requireConsumerIn: ['packages/UI'] });
        expect(result.Violations).toHaveLength(1);
        expect(result.Violations[0].Message).toContain('zero workspace consumers');
    });

    it('passes a consumed bare L0 package under requireConsumerIn', async () => {
        writeMultiEntryPackage(
            'UI/used-core',
            {
                name: '@memberjunction/used-core',
                mjUILayer: 'L0',
            },
            { 'src/index.ts': 'export const value = 1;' },
        );
        writeMultiEntryPackage(
            'Angular/used-ng',
            {
                name: '@memberjunction/ng-used',
                mjUILayer: 'L1A',
                dependencies: { '@memberjunction/used-core': 'workspace:*' },
            },
            { 'src/index.ts': `import { value } from '@memberjunction/used-core';\nexport const x = value;` },
        );
        const result = await run({
            requireConsumerIn: ['packages/UI'],
            requireControllerConsumerIn: ['packages/Angular'],
        });
        expect(result.Violations).toHaveLength(0);
    });

    it('flags an unmounted L1 Controller class even when the package is imported for other utilities', async () => {
        writeMultiEntryPackage(
            'UI/parallel-core',
            {
                name: '@memberjunction/parallel-core',
                mjUILayer: 'L0',
                mjUILayerExports: { '.': 'L0', './dom': 'L1' },
                exports: {
                    '.': './dist/index.js',
                    './dom': './dist/dom/index.js',
                },
            },
            {
                'src/index.ts': 'export const helper = () => 1;',
                'src/dom/index.ts': `export { MJParallelController } from './parallel.controller.js';`,
                'src/dom/parallel.controller.ts': 'export class MJParallelController {}',
            },
        );
        writeMultiEntryPackage(
            'Angular/parallel-ng',
            {
                name: '@memberjunction/ng-parallel',
                mjUILayer: 'L1A',
                dependencies: { '@memberjunction/parallel-core': 'workspace:*' },
            },
            {
                'src/index.ts': `import { helper } from '@memberjunction/parallel-core';\nexport const v = helper();`,
            },
        );
        const result = await run({
            requireConsumerIn: ['packages/UI'],
            requireControllerConsumerIn: ['packages/Angular'],
        });
        expect(result.Violations).toHaveLength(1);
        expect(result.Violations[0].Message).toContain('MJParallelController');
        expect(result.Violations[0].Message).toContain('zero non-test runtime consumers');
    });

    it('detects abstract, deferred-export, and const-assigned L1 controllers and rejects type-only/re-export/facade-alias bypasses', async () => {
        writeMultiEntryPackage(
            'UI/tricky-core',
            {
                name: '@memberjunction/tricky-core',
                mjUILayer: 'L0',
                mjUILayerExports: { '.': 'L0', './dom': 'L1' },
                exports: {
                    '.': './dist/index.js',
                    './dom': './dist/dom/index.js',
                },
            },
            {
                'src/index.ts': 'export const ok = true;',
                'src/dom/index.ts': 'export * from "./controllers.js";',
                'src/dom/controllers.ts': [
                    'export abstract class BaseWidgetController {}',
                    'export class ConcreteWidgetController extends BaseWidgetController {}',
                    'export abstract class OrphanAbstractController {}',
                    'class DeferredExportController {}',
                    'export { DeferredExportController };',
                    'export const AssignedClassController = class {};',
                ].join('\n'),
            },
        );
        writeMultiEntryPackage(
            'Angular/tricky-ng',
            {
                name: '@memberjunction/ng-tricky',
                mjUILayer: 'L1A',
                dependencies: { '@memberjunction/tricky-core': 'workspace:*' },
            },
            {
                'src/index.ts': [
                    `import type { OrphanAbstractController } from '@memberjunction/tricky-core/dom';`,
                    `import { type DeferredExportController } from '@memberjunction/tricky-core/dom';`,
                    `export { AssignedClassController } from '@memberjunction/tricky-core/dom';`,
                    `import { ConcreteWidgetController as CoreConcrete } from '@memberjunction/tricky-core/dom';`,
                    `export const ConcreteWidgetController = CoreConcrete;`,
                    `export type KeepUnused = OrphanAbstractController | DeferredExportController;`,
                ].join('\n'),
            },
        );
        const result = await run({
            requireConsumerIn: ['packages/UI'],
            requireControllerConsumerIn: ['packages/Angular'],
        });
        const flagged = result.Violations.map((v) => v.Message);
        // BaseWidgetController is an abstract base extended by ConcreteWidgetController in the same package -> NOT flagged
        expect(flagged.some((m) => m.includes('BaseWidgetController'))).toBe(false);
        // All 4 bypass attempts MUST be flagged
        expect(flagged.some((m) => m.includes('ConcreteWidgetController'))).toBe(true);
        expect(flagged.some((m) => m.includes('OrphanAbstractController'))).toBe(true);
        expect(flagged.some((m) => m.includes('DeferredExportController'))).toBe(true);
        expect(flagged.some((m) => m.includes('AssignedClassController'))).toBe(true);
    });

    it('flags a manifest-only package dependency with zero source imports and honors requireControllerConsumerIn without requireConsumerIn', async () => {
        writeMultiEntryPackage(
            'UI/manifest-only-core',
            {
                name: '@memberjunction/manifest-only-core',
                mjUILayer: 'L0',
                mjUILayerExports: { '.': 'L0', './dom': 'L1' },
                exports: { '.': './dist/index.js', './dom': './dist/dom/index.js' },
            },
            {
                'src/index.ts': 'export const ok = true;',
                'src/dom/index.ts': 'export class MJGhostController {}',
            },
        );
        writeMultiEntryPackage(
            'Angular/manifest-only-ng',
            {
                name: '@memberjunction/ng-manifest-only',
                mjUILayer: 'L1A',
                dependencies: { '@memberjunction/manifest-only-core': 'workspace:*' },
            },
            { 'src/index.ts': 'export const unused = 1;' },
        );

        const pkgResult = await run({ requireConsumerIn: ['packages/UI'] });
        expect(pkgResult.Violations).toHaveLength(1);
        expect(pkgResult.Violations[0].Message).toContain('zero non-test source files');

        const ctrlOnlyResult = await run({ requireControllerConsumerIn: ['packages/Angular'] });
        expect(ctrlOnlyResult.Violations).toHaveLength(1);
        expect(ctrlOnlyResult.Violations[0].Message).toContain('MJGhostController');
    });

    it('passes when the L1 Controller class is instantiated by an Angular consumer or explicitly excused', async () => {
        writeMultiEntryPackage(
            'UI/mounted-core',
            {
                name: '@memberjunction/mounted-core',
                mjUILayer: 'L0',
                mjUILayerExports: { '.': 'L0', './dom': 'L1' },
                exports: {
                    '.': './dist/index.js',
                    './dom': './dist/dom/index.js',
                },
            },
            {
                'src/index.ts': 'export const ok = true;',
                'src/dom/index.ts': `export { MJMountedController, MJExcusedController } from './mounted.controller.js';`,
                'src/dom/mounted.controller.ts': [
                    'export class MJMountedController {}',
                    '// mj-ui-layers-allow: preview harness only',
                    'export class MJExcusedController {}',
                ].join('\n'),
            },
        );
        writeMultiEntryPackage(
            'Angular/mounted-ng',
            {
                name: '@memberjunction/ng-mounted',
                mjUILayer: 'L1A',
                dependencies: { '@memberjunction/mounted-core': 'workspace:*' },
            },
            {
                'src/index.ts': `import { MJMountedController } from '@memberjunction/mounted-core/dom';\nexport function mount() { return new MJMountedController(); }`,
            },
        );
        const result = await run({
            requireConsumerIn: ['packages/UI'],
            requireControllerConsumerIn: ['packages/Angular'],
        });
        expect(result.Violations).toHaveLength(0);
    });

    it('discovers workspace consumers outside narrowed Roots (e.g. Roots: ["packages/UI"] with consumer in packages/Angular)', async () => {
        writeMultiEntryPackage(
            'UI/scoped-mounted-core',
            {
                name: '@memberjunction/scoped-mounted-core',
                mjUILayer: 'L0',
                mjUILayerExports: { '.': 'L0', './dom': 'L1' },
                exports: {
                    '.': './dist/index.js',
                    './dom': './dist/dom/index.js',
                },
            },
            {
                'src/index.ts': 'export const ok = true;',
                'src/dom/index.ts': 'export class MJScopedMountedController {}',
            },
        );
        writeMultiEntryPackage(
            'UI/scoped-orphan-core',
            {
                name: '@memberjunction/scoped-orphan-core',
                mjUILayer: 'L0',
            },
            {
                'src/index.ts': 'export const orphan = true;',
            },
        );
        writeMultiEntryPackage(
            'Angular/scoped-consumer-ng',
            {
                name: '@memberjunction/ng-scoped-consumer',
                mjUILayer: 'L1A',
                dependencies: { '@memberjunction/scoped-mounted-core': 'workspace:*' },
            },
            {
                'src/index.ts': `import { MJScopedMountedController } from '@memberjunction/scoped-mounted-core/dom';\nexport function mount() { return new MJScopedMountedController(); }`,
            },
        );

        const result = await UILayersCheck.Run({
            RepoRoot: repo,
            Roots: ['packages/UI'],
            Options: {
                requireConsumerIn: ['packages/UI'],
                requireControllerConsumerIn: ['packages/Angular'],
            },
        });
        expect(result.Violations).toHaveLength(1);
        expect(result.Violations[0].Package).toBe('@memberjunction/scoped-orphan-core');
    });

    it('does not flag framework-specific non-L0/L1 packages (e.g. L2S) under requireConsumerIn', async () => {
        writeMultiEntryPackage(
            'UI/forms-svelte',
            {
                name: '@memberjunction/forms-svelte',
                mjUILayer: 'L2S',
            },
            { 'src/index.ts': 'export const s = 1;' },
        );
        const result = await run({ requireConsumerIn: ['packages/UI'] });
        expect(result.Violations).toHaveLength(0);
    });
});
