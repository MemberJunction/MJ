/**
 * @fileoverview P7 host-configured asset base resolution and metadata library
 * loading for the DOM host WebView (`DomComponentHost`).
 *
 * Zero hardcoded public-CDN React 18 or legacy react-runtime URLs:
 * React 19, Babel Standalone, `@memberjunction/react-runtime`, `tokens.css`,
 * `primitives.css`, and Gate G10 SRI metadata all resolve through the P7 host asset
 * resolver in `@memberjunction/react-runtime`.
 */

import { RunView, type UserInfo } from '@memberjunction/core';
import {
    DEFAULT_HOST_ASSET_BASE_URL,
    GetCoreRuntimeLibrariesForHost,
    GetMultiAssetLibrarySpec,
    ResolveLibraryAssetUrl,
    ValidatePinnedLibraryVersion,
    ValidateSriHash,
    type ComponentSpec,
    type CoreLibraryHostOptions,
    type ExternalLibraryConfig,
} from '@memberjunction/react-runtime';
import type { DomHostLibrary } from './bridge-protocol';

/** Pinned `@memberjunction/react-runtime` version matching this workspace release. */
export const MJ_REACT_RUNTIME_VERSION = '6.3.0-edge.2';

/** Pinned `@memberjunction/ui-primitives-core` version for `tokens.css` & `primitives.css`. */
export const MJ_UI_PRIMITIVES_VERSION = '6.3.0-edge.2';

/** Single resolved script or stylesheet asset with optional Gate G10 SRI metadata. */
export interface DomHostAssetEntry {
    Id: string;
    Url: string;
    Integrity?: string;
    CrossOrigin?: 'anonymous' | 'use-credentials';
}

/** Complete P7-resolved core assets for the Mobile DOM host WebView document. */
export interface DomHostCoreAssets {
    AssetBaseUrl: string;
    ReactVersion: '19' | '18';
    CoreScripts: readonly DomHostAssetEntry[];
    RuntimeScript: DomHostAssetEntry;
    TokensCss: DomHostAssetEntry;
    PrimitivesCss: DomHostAssetEntry;
}

/** Options configuring {@link ResolveDomHostCoreAssets}. */
export interface DomHostCoreAssetOptions {
    /** P7 host-configured asset base (`https://...`, `/assets/...`, `app://...`, or `http://localhost:...`). */
    AssetBaseUrl?: string;
    /** Whether to select development React/ReactDOM bundles. */
    Debug?: boolean;
    /** Optional pinned version override for `@memberjunction/react-runtime` (defaults to `MJ_REACT_RUNTIME_VERSION`). */
    RuntimeVersion?: string;
    /** Optional pinned version override for `@memberjunction/ui-primitives-core` (defaults to `MJ_UI_PRIMITIVES_VERSION`). */
    PrimitivesVersion?: string;
    /** Optional Gate G10 pinned version overrides forwarded to `GetCoreRuntimeLibrariesForHost`. */
    PinnedVersions?: CoreLibraryHostOptions['pinnedVersions'];
    /**
     * Optional Gate G10 SRI hashes keyed by asset ID:
     * `'react'`, `'react-dom'`, `'babel-standalone'`, `'react-runtime'`, `'tokens-css'`, `'primitives-css'`.
     */
    IntegrityByAssetId?: Readonly<Record<string, string>>;
}

/** Options controlling {@link LoadDomHostLibraries}. */
export interface LoadDomHostLibrariesOptions {
    /** Optional P7 host asset base URL; when provided, multi-asset specs resolve locally instead of CDN. */
    AssetBaseUrl?: string;
    /** Optional Gate G10 SRI integrity hashes keyed by library ID or global variable. */
    IntegrityByLibraryId?: Readonly<Record<string, string>>;
}

/** The columns this needs from `MJ: Component Libraries`. */
type LibraryRow = {
    Name: string;
    GlobalVariable: string | null;
    CDNUrl: string | null;
    CDNCssUrl: string | null;
};

/**
 * Resolves the P7 host-configured asset base URL for packaged/offline mobile DOM host assets.
 * Uses explicit `overrideBaseUrl`, then `EXPO_PUBLIC_MJ_ASSET_BASE_URL`, falling back to
 * `DEFAULT_HOST_ASSET_BASE_URL` (`/assets/mj-libs`).
 */
export function ResolveMobileDomHostAssetBaseUrl(overrideBaseUrl?: string): string {
    if (typeof overrideBaseUrl === 'string' && overrideBaseUrl.trim().length > 0) {
        return overrideBaseUrl.trim();
    }
    const envBase = typeof process !== 'undefined' ? process.env?.EXPO_PUBLIC_MJ_ASSET_BASE_URL : undefined;
    if (typeof envBase === 'string' && envBase.trim().length > 0) {
        return envBase.trim();
    }
    return DEFAULT_HOST_ASSET_BASE_URL;
}

function validateAndBuildAssetEntry(
    id: string,
    url: string,
    integrityMap: Readonly<Record<string, string>>,
): DomHostAssetEntry {
    const integrity = integrityMap[id];
    if (integrity !== undefined) {
        ValidateSriHash(integrity, id);
    }
    return {
        Id: id,
        Url: url,
        ...(integrity ? { Integrity: integrity, CrossOrigin: 'anonymous' as const } : {}),
    };
}

/**
 * Resolves React 19 (`react`, `react-dom`, `babel-standalone`), `@memberjunction/react-runtime`,
 * `tokens.css`, `primitives.css`, and Gate G10 SRI metadata strictly through the P7 host asset
 * resolver in `@memberjunction/react-runtime`.
 */
export function ResolveDomHostCoreAssets(options: DomHostCoreAssetOptions = {}): DomHostCoreAssets {
    const assetBaseUrl = ResolveMobileDomHostAssetBaseUrl(options.AssetBaseUrl);
    const integrityMap = options.IntegrityByAssetId ?? {};
    const runtimeVersion = options.RuntimeVersion ?? MJ_REACT_RUNTIME_VERSION;
    const primitivesVersion = options.PrimitivesVersion ?? MJ_UI_PRIMITIVES_VERSION;

    ValidatePinnedLibraryVersion(runtimeVersion, '@memberjunction/react-runtime');
    ValidatePinnedLibraryVersion(primitivesVersion, '@memberjunction/ui-primitives-core');

    const coreLibs: ExternalLibraryConfig[] = GetCoreRuntimeLibrariesForHost({
        reactVersion: '19',
        assetBaseUrl,
        debug: options.Debug ?? false,
        pinnedVersions: options.PinnedVersions,
        integrityByLibraryId: integrityMap,
    });

    const coreScripts: DomHostAssetEntry[] = coreLibs.map((lib) => ({
        Id: lib.id,
        Url: lib.cdnUrl,
        ...(lib.integrity ? { Integrity: lib.integrity, CrossOrigin: lib.crossOrigin ?? 'anonymous' } : {}),
    }));

    const runtimeScript = validateAndBuildAssetEntry(
        'react-runtime',
        ResolveLibraryAssetUrl(`mj-react-runtime/${runtimeVersion}/runtime.umd.js`, { assetBaseUrl }),
        integrityMap,
    );
    const tokensCss = validateAndBuildAssetEntry(
        'tokens-css',
        ResolveLibraryAssetUrl(`ui-primitives/${primitivesVersion}/tokens.css`, { assetBaseUrl }),
        integrityMap,
    );
    const primitivesCss = validateAndBuildAssetEntry(
        'primitives-css',
        ResolveLibraryAssetUrl(`ui-primitives/${primitivesVersion}/primitives.css`, { assetBaseUrl }),
        integrityMap,
    );

    return {
        AssetBaseUrl: assetBaseUrl,
        ReactVersion: '19',
        CoreScripts: coreScripts,
        RuntimeScript: runtimeScript,
        TokensCss: tokensCss,
        PrimitivesCss: primitivesCss,
    };
}

/**
 * Loads the definitions for a set of global variable names from `MJ: Component Libraries`,
 * optionally routing known multi-asset libraries through the P7 host asset base and attaching
 * Gate G10 SRI metadata.
 */
export async function LoadDomHostLibraries(
    globalVariables: readonly string[],
    contextUser?: UserInfo,
    options: LoadDomHostLibrariesOptions = {},
): Promise<DomHostLibrary[]> {
    const wanted = [...new Set(globalVariables.filter((g) => !!g))];
    if (wanted.length === 0) return [];

    const list = wanted.map((g) => `'${g.replace(/'/g, "''")}'`).join(',');
    const result = await new RunView().RunView<LibraryRow>(
        {
            EntityName: 'MJ: Component Libraries',
            ExtraFilter: `Status='Active' AND GlobalVariable IN (${list})`,
            Fields: ['Name', 'GlobalVariable', 'CDNUrl', 'CDNCssUrl'],
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!result.Success) return [];

    const byGlobal = new Map(
        result.Results.filter((r) => r.GlobalVariable).map((r) => [r.GlobalVariable as string, r]),
    );
    const integrityMap = options.IntegrityByLibraryId ?? {};
    const out: DomHostLibrary[] = [];

    for (const g of wanted) {
        const row = byGlobal.get(g);
        if (!row) continue;

        const multiAssetSpec = options.AssetBaseUrl ? GetMultiAssetLibrarySpec(row.Name) : undefined;
        let scriptUrl = row.CDNUrl;
        let cssUrl = row.CDNCssUrl;

        if (options.AssetBaseUrl && multiAssetSpec && multiAssetSpec.scripts.length > 0) {
            scriptUrl = ResolveLibraryAssetUrl(multiAssetSpec.scripts[0].relativePath, {
                assetBaseUrl: options.AssetBaseUrl,
            });
            if (multiAssetSpec.styles.length > 0) {
                cssUrl = ResolveLibraryAssetUrl(multiAssetSpec.styles[0].relativePath, {
                    assetBaseUrl: options.AssetBaseUrl,
                });
            }
        }

        if (!scriptUrl) continue;

        const integrity = integrityMap[row.Name] ?? integrityMap[g];
        if (integrity !== undefined) {
            ValidateSriHash(integrity, row.Name);
        }

        out.push({
            Name: row.Name,
            GlobalVariable: g,
            CdnUrl: scriptUrl,
            CdnCssUrl: cssUrl,
            ...(integrity ? { Integrity: integrity, CrossOrigin: 'anonymous' } : {}),
        });
    }
    return out;
}

/**
 * The global variable names declared anywhere in an already-resolved hierarchy.
 */
export function DeclaredGlobals(
    spec: ComponentSpec | null | undefined,
    extra: NonNullable<ComponentSpec['libraries']> = [],
): string[] {
    const globals = new Set<string>();
    const visited = new Set<ComponentSpec>();
    const visit = (node: ComponentSpec | null | undefined): void => {
        if (!node || visited.has(node)) return;
        visited.add(node);
        for (const l of node.libraries ?? []) {
            if (l.globalVariable) globals.add(l.globalVariable);
        }
        for (const d of node.dependencies ?? []) visit(d as ComponentSpec);
    };
    visit(spec);
    for (const l of extra) {
        if (l.globalVariable) globals.add(l.globalVariable);
    }
    return [...globals];
}
