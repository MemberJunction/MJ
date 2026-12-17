import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ComputeSriDigest } from '@memberjunction/react-runtime';
import { BuildHostPage } from '@/interactive/dom-host/host-page';
import {
    MJ_REACT_RUNTIME_VERSION,
    MJ_UI_PRIMITIVES_VERSION,
    ResolveDomHostCoreAssets,
} from '@/interactive/dom-host/library-definitions';

describe('P7 Local React 19 WebView Assets, SRI & props.primitives (AC-MOB-3)', () => {
    it('contains zero hardcoded unpkg.com, React 18, or react-runtime 6.1.0 URLs in host-page.ts and library-definitions.ts', () => {
        const hostPageSource = readFileSync(
            resolve(__dirname, '../interactive/dom-host/host-page.ts'),
            'utf8',
        );
        const libraryDefsSource = readFileSync(
            resolve(__dirname, '../interactive/dom-host/library-definitions.ts'),
            'utf8',
        );

        for (const source of [hostPageSource, libraryDefsSource]) {
            expect(source).not.toMatch(/unpkg\.com/i);
            expect(source).not.toMatch(/18\.2\.0/);
            expect(source).not.toMatch(/6\.1\.0/);
            expect(source).not.toMatch(/cdn\.jsdelivr\.net/i);
        }
    });

    it('resolves React 19, runtime, tokens.css, primitives.css, and SRI metadata through P7 asset base', async () => {
        const reactSha = await ComputeSriDigest('/* react 19 bundle */', 'sha384');
        const tokensSha = await ComputeSriDigest(':root { --mj-brand-primary: #0062a6; }', 'sha384');
        const primitivesSha = await ComputeSriDigest('.mj-surface { display: block; }', 'sha384');

        const assets = ResolveDomHostCoreAssets({
            AssetBaseUrl: 'app://mj-libs',
            IntegrityByAssetId: {
                react: reactSha,
                'tokens-css': tokensSha,
                'primitives-css': primitivesSha,
            },
        });

        expect(assets.AssetBaseUrl).toBe('app://mj-libs');
        expect(assets.ReactVersion).toBe('19');
        expect(assets.CoreScripts.map((s) => s.Url)).toEqual([
            'app://mj-libs/react/19.1.0/umd/react.production.min.js',
            'app://mj-libs/react-dom/19.1.0/umd/react-dom.production.min.js',
            'app://mj-libs/babel-standalone/7.24.4/babel.min.js',
        ]);
        expect(assets.CoreScripts[0].Integrity).toBe(reactSha);
        expect(assets.CoreScripts[0].CrossOrigin).toBe('anonymous');
        expect(assets.RuntimeScript.Url).toBe(
            `app://mj-libs/mj-react-runtime/${MJ_REACT_RUNTIME_VERSION}/runtime.umd.js`,
        );
        expect(assets.TokensCss).toEqual({
            Id: 'tokens-css',
            Url: `app://mj-libs/ui-primitives/${MJ_UI_PRIMITIVES_VERSION}/tokens.css`,
            Integrity: tokensSha,
            CrossOrigin: 'anonymous',
        });
        expect(assets.PrimitivesCss).toEqual({
            Id: 'primitives-css',
            Url: `app://mj-libs/ui-primitives/${MJ_UI_PRIMITIVES_VERSION}/primitives.css`,
            Integrity: primitivesSha,
            CrossOrigin: 'anonymous',
        });
    });

    it('rejects public CDN hosts and invalid SRI digests via P7 / Gate G10 validators', () => {
        expect(() =>
            ResolveDomHostCoreAssets({ AssetBaseUrl: 'https://unpkg.com/mj-libs' }),
        ).toThrow();
        expect(() =>
            ResolveDomHostCoreAssets({
                AssetBaseUrl: '/assets/mj-libs',
                IntegrityByAssetId: { 'tokens-css': 'md5-insecure' },
            }),
        ).toThrow();
    });

    it('BuildHostPage links tokens.css + primitives.css with SRI and injects props.primitives & ops.Execute', async () => {
        const tokensSha = await ComputeSriDigest('tokens', 'sha384');
        const runtimeSha = await ComputeSriDigest('runtime', 'sha384');

        const html = BuildHostPage([], {
            AssetBaseUrl: 'https://assets.example.org/mj-libs',
            IntegrityByAssetId: {
                'tokens-css': tokensSha,
                'react-runtime': runtimeSha,
            },
        });

        expect(html).toContain(
            `<link rel="stylesheet" href="https://assets.example.org/mj-libs/ui-primitives/${MJ_UI_PRIMITIVES_VERSION}/tokens.css" integrity="${tokensSha}" crossorigin="anonymous">`,
        );
        expect(html).toContain(
            `<link rel="stylesheet" href="https://assets.example.org/mj-libs/ui-primitives/${MJ_UI_PRIMITIVES_VERSION}/primitives.css">`,
        );
        expect(html).toContain('props.primitives = buildHostPrimitives(window.React);');
        expect(html).toContain("rpc('ops.Execute'");
        expect(html).toContain('reviveBridgeDates');
        expect(html).toContain(runtimeSha);
        expect(html).not.toContain('unpkg.com');
    });
});
