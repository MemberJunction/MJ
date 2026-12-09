import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AssertLibraryAssetIntegrity,
  BuildLibraryAssetManifest,
  ComputeSriDigest,
  DEPRECATED_AXIOS_LIBRARY_CONFIG,
  GetCoreRuntimeLibraries,
  GetCoreRuntimeLibrariesForHost,
  GetDeprecatedAxiosLibraryConfig,
  GetMultiAssetLibrarySpec,
  IsAllowedAssetBaseUrl,
  IsCoreRuntimeLibrary,
  IsDeprecatedCoreOrLegacyLibrary,
  IsPinnedSemVer,
  IsPublicCdnUrl,
  IsValidSriHash,
  MULTI_ASSET_LIBRARY_SPECS,
  NormalizeAssetBaseUrl,
  ParseSriIntegrity,
  ResolveLibraryAssetUrl,
  ResolveLibraryManifest,
  SanitizeRelativeAssetPath,
  ValidatePinnedLibraryVersion,
  ValidateSriHash,
  VerifyLibraryAssetIntegrity,
  getCoreRuntimeLibraries,
} from '../index';

describe('library-asset-resolver (P7 host asset base + Gate G10 integrity)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('P7 host asset base URL resolution & traversal sanitization', () => {
    it('resolves HTTPS origins deterministically with zero public CDN hosts', () => {
      const url = ResolveLibraryAssetUrl('react/19.1.0/umd/react.production.min.js', {
        assetBaseUrl: 'https://assets.enterprise.internal/mj-libs/',
      });
      expect(url).toBe('https://assets.enterprise.internal/mj-libs/react/19.1.0/umd/react.production.min.js');
      expect(IsPublicCdnUrl(url)).toBe(false);
    });

    it('resolves relative host paths deterministically with zero public CDN hosts', () => {
      const fromFolder = ResolveLibraryAssetUrl('/apexcharts/3.45.1/dist/apexcharts.min.js', {
        assetBaseUrl: '/assets/mj-libs/',
      });
      const fromRoot = ResolveLibraryAssetUrl('leaflet/1.9.4/dist/leaflet.css', {
        assetBaseUrl: '/',
      });

      expect(fromFolder).toBe('/assets/mj-libs/apexcharts/3.45.1/dist/apexcharts.min.js');
      expect(fromRoot).toBe('/leaflet/1.9.4/dist/leaflet.css');
      expect(IsPublicCdnUrl(fromFolder)).toBe(false);
    });

    it('resolves packaged app:// scheme deterministically for air-gapped desktop/mobile hosts', () => {
      const url = ResolveLibraryAssetUrl('mapbox-gl/3.0.1/dist/mapbox-gl-csp-worker.js', {
        assetBaseUrl: 'app://mj-libs/',
      });
      expect(url).toBe('app://mj-libs/mapbox-gl/3.0.1/dist/mapbox-gl-csp-worker.js');
      expect(IsPublicCdnUrl(url)).toBe(false);
    });

    it('allows loopback http://localhost for local dev while rejecting remote http:// and dangerous schemes', () => {
      expect(IsAllowedAssetBaseUrl('http://localhost:4201/assets/mj-libs')).toBe(true);
      expect(IsAllowedAssetBaseUrl('http://127.0.0.1:4201/assets/mj-libs')).toBe(true);

      expect(IsAllowedAssetBaseUrl('http://assets.remote.example/mj-libs')).toBe(false);
      expect(IsAllowedAssetBaseUrl('//cdn.example.com/mj-libs')).toBe(false);
      expect(IsAllowedAssetBaseUrl('javascript:alert(1)')).toBe(false);
      expect(IsAllowedAssetBaseUrl('data:text/javascript,1')).toBe(false);
      expect(IsAllowedAssetBaseUrl('https://user:pass@assets.example.com/mj-libs')).toBe(false);
      expect(IsAllowedAssetBaseUrl('https://assets.example.com/mj-libs?token=1')).toBe(false);
      expect(IsAllowedAssetBaseUrl('https://assets.example.com/mj-libs#frag')).toBe(false);
      expect(IsAllowedAssetBaseUrl('app:///missing-host')).toBe(false);
      expect(IsAllowedAssetBaseUrl('app://.')).toBe(false);
      expect(IsAllowedAssetBaseUrl('app://..')).toBe(false);
    });

    it('rejects public CDN hosts by default per P7', () => {
      expect(IsPublicCdnUrl('https://unpkg.com/react@18.2.0/umd/react.production.min.js')).toBe(true);
      expect(IsPublicCdnUrl('https://unpkg.com./react@18.2.0/umd/react.production.min.js')).toBe(true);
      expect(IsPublicCdnUrl('https://cdn.jsdelivr.net/npm/apexcharts@3.45.1/dist/apexcharts.min.js')).toBe(true);
      expect(IsPublicCdnUrl('https://cdn.jsdelivr.net./npm/apexcharts@3.45.1/dist/apexcharts.min.js')).toBe(true);
      expect(IsPublicCdnUrl('//unpkg.com/react@18.2.0/umd/react.production.min.js')).toBe(true);
      expect(() =>
        NormalizeAssetBaseUrl('https://unpkg.com/mj-libs')
      ).toThrow(/P7 policy violation/);
      expect(() =>
        NormalizeAssetBaseUrl('https://unpkg.com./mj-libs')
      ).toThrow(/P7 policy violation/);
      expect(() =>
        ResolveLibraryAssetUrl('react/18.2.0/react.js', { assetBaseUrl: 'https://cdn.jsdelivr.net/npm' })
      ).toThrow(/P7 policy violation/);
    });

    it('sanitizes relative asset paths and rejects traversal, double-encoding, backslashes, and scheme injection', () => {
      expect(SanitizeRelativeAssetPath('/vendor/lib/1.0.0/./lib.min.js/')).toBe('vendor/lib/1.0.0/lib.min.js');
      // Regression test for linear-time slash trimming (no polynomial regex backtracking)
      const manyTrailingSlashes = `/vendor/lib/1.0.0/./lib.min.js${'/'.repeat(5000)}`;
      expect(SanitizeRelativeAssetPath(manyTrailingSlashes)).toBe('vendor/lib/1.0.0/lib.min.js');
      expect(NormalizeAssetBaseUrl(`https://assets.example.com/mj-libs${'/'.repeat(5000)}`)).toBe(
        'https://assets.example.com/mj-libs'
      );

      expect(() => SanitizeRelativeAssetPath('../secret.js')).toThrow(/path traversal/);
      expect(() => SanitizeRelativeAssetPath('pkg/%2e%2e/secret.js')).toThrow(/path traversal/);
      expect(() => SanitizeRelativeAssetPath('pkg/%252e%252e/secret.js')).toThrow(/path traversal/);
      expect(() => SanitizeRelativeAssetPath('pkg\\secret.js')).toThrow(/backslashes/);
      expect(() => SanitizeRelativeAssetPath('pkg/%5csecret.js')).toThrow(/backslashes/);
      expect(() => SanitizeRelativeAssetPath('pkg/secret.js\0.js')).toThrow(/null bytes/);
      expect(() => SanitizeRelativeAssetPath('pkg/secret.js%00.js')).toThrow(/null bytes/);
      expect(() => SanitizeRelativeAssetPath('https://evil.com/x.js')).toThrow(/absolute or scheme-relative/);
      expect(() => SanitizeRelativeAssetPath('//evil.com/x.js')).toThrow(/absolute or scheme-relative/);
      expect(() => SanitizeRelativeAssetPath('pkg/x.js?v=1')).toThrow(/query strings/);
      expect(() => SanitizeRelativeAssetPath('pkg/x.js%3Fv=1')).toThrow(/query strings/);
      expect(() => SanitizeRelativeAssetPath('')).toThrow(/empty/);
    });
  });

  describe('Gate G10 pinned semver enforcement', () => {
    it('accepts exact pinned semantic versions including prerelease/build tags', () => {
      expect(IsPinnedSemVer('19.1.0')).toBe(true);
      expect(IsPinnedSemVer('6.3.0-edge.2')).toBe(true);
      expect(IsPinnedSemVer('1.2.3+build.42')).toBe(true);

      const parsed = ValidatePinnedLibraryVersion('19.1.0-rc.1', 'react');
      expect(parsed).toEqual({
        raw: '19.1.0-rc.1',
        major: 19,
        minor: 1,
        patch: 0,
        prerelease: 'rc.1',
        build: undefined,
      });
    });

    it('rejects floating semver ranges (^, ~, *, x, >=, ||) and mutable tags (latest)', () => {
      const invalidVersions = [
        '^19.0.0',
        '~18.2.0',
        '*',
        '19.x',
        '19.1.*',
        '>=18.0.0',
        '18.0.0 - 19.0.0',
        '18.2.0 || 19.1.0',
        'latest',
        'next',
        '19',
        '19.1',
        '',
      ];
      for (const badVersion of invalidVersions) {
        expect(IsPinnedSemVer(badVersion)).toBe(false);
        expect(() => ValidatePinnedLibraryVersion(badVersion, 'test-lib')).toThrow(/Gate G10 violation/);
      }
    });
  });

  describe('Gate G10 SRI format validation & cryptographic verification', () => {
    it('validates sha256, sha384, and sha512 SRI hashes and rejects malformed/weak tokens', async () => {
      const payload = 'console.log("mj-react-runtime");';
      const sha256 = await ComputeSriDigest(payload, 'sha256');
      const sha384 = await ComputeSriDigest(payload, 'sha384');
      const sha512 = await ComputeSriDigest(payload, 'sha512');

      expect(sha256.startsWith('sha256-')).toBe(true);
      expect(sha384.startsWith('sha384-')).toBe(true);
      expect(sha512.startsWith('sha512-')).toBe(true);

      expect(IsValidSriHash(sha256)).toBe(true);
      expect(IsValidSriHash(sha384)).toBe(true);
      expect(IsValidSriHash(sha512)).toBe(true);
      expect(IsValidSriHash(`${sha256} ${sha384}`)).toBe(true);

      expect(ParseSriIntegrity(`${sha256} ${sha384}`)?.length).toBe(2);

      // Invalid algorithms, empty values, and wrong base64 lengths
      expect(IsValidSriHash('')).toBe(false);
      expect(IsValidSriHash('md5-deadbeef')).toBe(false);
      expect(IsValidSriHash('sha1-2jmj7l5rSw0yVb/vlWAYkK/YBwk=')).toBe(false);
      expect(IsValidSriHash('sha384-not-valid-length')).toBe(false);
      expect(IsValidSriHash('sha384-!@#$')).toBe(false);
      expect(() => ValidateSriHash('sha1-2jmj7l5rSw0yVb/vlWAYkK/YBwk=', 'bundle.js')).toThrow(/Gate G10 violation/);
    });

    it('passes VerifyLibraryAssetIntegrity for matching SHA-384 string/binary payloads and fails on tampered payloads', async () => {
      const originalCode = 'window.React = { version: "19.1.0" };';
      const expectedSri = await ComputeSriDigest(originalCode, 'sha384');

      const stringResult = await VerifyLibraryAssetIntegrity(originalCode, expectedSri);
      expect(stringResult).toEqual({
        verified: true,
        expectedIntegrity: expectedSri,
        actualIntegrity: expectedSri,
        algorithm: 'sha384',
      });

      const bytes = new TextEncoder().encode(originalCode);
      const uint8Result = await VerifyLibraryAssetIntegrity(bytes, expectedSri);
      expect(uint8Result.verified).toBe(true);

      const arrayBufferResult = await VerifyLibraryAssetIntegrity(bytes.buffer, expectedSri);
      expect(arrayBufferResult.verified).toBe(true);

      // Tamper a single byte in the payload
      const tamperedBytes = new Uint8Array(bytes);
      tamperedBytes[0] = tamperedBytes[0] ^ 0x01;
      const tamperedResult = await VerifyLibraryAssetIntegrity(tamperedBytes, expectedSri);
      expect(tamperedResult.verified).toBe(false);
      expect(tamperedResult.algorithm).toBe('sha384');
      expect(tamperedResult.actualIntegrity).not.toBe(expectedSri);
      expect(tamperedResult.error).toMatch(/SRI integrity mismatch/);

      await expect(AssertLibraryAssetIntegrity(originalCode, expectedSri, 'react.js')).resolves.toMatchObject({
        verified: true,
      });
      await expect(AssertLibraryAssetIntegrity(tamperedBytes, expectedSri, 'react.js')).rejects.toThrow(
        /Gate G10 SRI verification/
      );
    });

    it('fails closed on malformed SRI strings or missing SubtleCrypto', async () => {
      const malformed = await VerifyLibraryAssetIntegrity('payload', 'sha384-invalid');
      expect(malformed.verified).toBe(false);
      expect(malformed.error).toMatch(/Invalid SRI integrity format/);

      vi.stubGlobal('crypto', {});
      const noCryptoResult = await VerifyLibraryAssetIntegrity(
        'payload',
        'sha384-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
      );
      expect(noCryptoResult.verified).toBe(false);
      expect(noCryptoResult.error).toMatch(/SubtleCrypto API is unavailable/);
    });
  });

  describe('Multi-asset manifests (ApexCharts, ag-grid, leaflet, mapbox-gl)', () => {
    it('models and resolves JS, paired CSS, static assets, and Web Workers deterministically under app:// and HTTPS', async () => {
      expect(Object.keys(MULTI_ASSET_LIBRARY_SPECS)).toEqual(
        expect.arrayContaining(['apexcharts', 'ag-grid', 'leaflet', 'mapbox-gl'])
      );

      for (const key of ['apexcharts', 'ag-grid', 'leaflet', 'mapbox-gl']) {
        const descriptor = GetMultiAssetLibrarySpec(key);
        if (!descriptor) {
          throw new Error(`Expected descriptor for ${key}`);
        }
        const integrityMap: Record<string, string> = {};
        for (const asset of [
          ...descriptor.scripts,
          ...descriptor.styles,
          ...descriptor.workers,
          ...descriptor.assets,
        ]) {
          integrityMap[asset.relativePath] = await ComputeSriDigest(`asset:${asset.relativePath}`, 'sha384');
        }

        const manifest = BuildLibraryAssetManifest(descriptor, integrityMap);
        const resolved = ResolveLibraryManifest(manifest, { assetBaseUrl: 'app://mj-libs' });

        expect(resolved.allAssets.length).toBeGreaterThan(0);
        for (const item of resolved.allAssets) {
          expect(item.url.startsWith('app://mj-libs/')).toBe(true);
          expect(IsPublicCdnUrl(item.url)).toBe(false);
          expect(IsValidSriHash(item.integrity)).toBe(true);
        }
      }

      const mapboxSpec = GetMultiAssetLibrarySpec('mapbox-gl');
      if (!mapboxSpec) {
        throw new Error('Expected mapbox-gl spec');
      }
      const mapboxIntegrity: Record<string, string> = {};
      for (const asset of [...mapboxSpec.scripts, ...mapboxSpec.styles, ...mapboxSpec.workers]) {
        mapboxIntegrity[asset.relativePath] = await ComputeSriDigest(asset.relativePath, 'sha384');
      }
      const mapboxResolved = ResolveLibraryManifest(
        BuildLibraryAssetManifest(mapboxSpec, mapboxIntegrity),
        { assetBaseUrl: 'https://assets.corp.internal/mj-libs' }
      );
      expect(mapboxResolved.scripts[0].url).toBe(
        'https://assets.corp.internal/mj-libs/mapbox-gl/3.0.1/dist/mapbox-gl.js'
      );
      expect(mapboxResolved.styles[0].url).toBe(
        'https://assets.corp.internal/mj-libs/mapbox-gl/3.0.1/dist/mapbox-gl.css'
      );
      expect(mapboxResolved.workers[0].url).toBe(
        'https://assets.corp.internal/mj-libs/mapbox-gl/3.0.1/dist/mapbox-gl-csp-worker.js'
      );
    });

    it('rejects multi-asset manifests with floating versions or missing SRI hashes', async () => {
      const validSri = await ComputeSriDigest('chart-bytes', 'sha384');
      expect(() =>
        ResolveLibraryManifest(
          {
            id: 'apexcharts',
            name: 'ApexCharts',
            version: '^3.45.1',
            scripts: [{ kind: 'script', relativePath: 'apexcharts/3.45.1/dist/apexcharts.min.js', integrity: validSri }],
          },
          { assetBaseUrl: '/assets/mj-libs' }
        )
      ).toThrow(/Gate G10 violation/);

      expect(() =>
        ResolveLibraryManifest(
          {
            id: 'apexcharts',
            name: 'ApexCharts',
            version: '3.45.1',
            scripts: [{ kind: 'script', relativePath: 'apexcharts/3.45.1/dist/apexcharts.min.js', integrity: '' }],
          },
          { assetBaseUrl: '/assets/mj-libs' }
        )
      ).toThrow(/Gate G10 violation/);
    });
  });

  describe('GetCoreRuntimeLibrariesForHost & backward-compatible GetCoreRuntimeLibraries', () => {
    it('defaults to React 19 on host relative base with zero public CDN calls and excludes axios', () => {
      const libs = GetCoreRuntimeLibrariesForHost();
      expect(libs.map((l) => l.id)).toEqual(['react', 'react-dom', 'babel-standalone']);
      expect(libs[0].version).toBe('19.1.0');
      expect(libs[1].version).toBe('19.1.0');
      expect(libs[0].cdnUrl).toBe('/assets/mj-libs/react/19.1.0/umd/react.production.min.js');
      expect(libs[1].cdnUrl).toBe('/assets/mj-libs/react-dom/19.1.0/umd/react-dom.production.min.js');
      expect(libs[2].cdnUrl).toBe('/assets/mj-libs/babel-standalone/7.24.4/babel.min.js');
      for (const lib of libs) {
        expect(IsPublicCdnUrl(lib.cdnUrl)).toBe(false);
        expect(lib.fallbackCdnUrls).toEqual([]);
      }
    });

    it('resolves React 19 and React 18 under app:// and HTTPS assetBaseUrl with SRI hashes and zero CDN fallbacks', async () => {
      const reactSri = await ComputeSriDigest('react-19-bundle', 'sha384');
      const reactDomSri = await ComputeSriDigest('react-dom-19-bundle', 'sha384');
      const babelSri = await ComputeSriDigest('babel-bundle', 'sha384');

      const appLibs = GetCoreRuntimeLibrariesForHost({
        assetBaseUrl: 'app://mj-libs',
        integrityByLibraryId: {
          react: reactSri,
          'react-dom': reactDomSri,
          'babel-standalone': babelSri,
        },
      });
      expect(appLibs[0].cdnUrl).toBe('app://mj-libs/react/19.1.0/umd/react.production.min.js');
      expect(appLibs[0].integrity).toBe(reactSri);
      expect(appLibs[0].crossOrigin).toBe('anonymous');
      expect(appLibs[1].cdnUrl).toBe('app://mj-libs/react-dom/19.1.0/umd/react-dom.production.min.js');
      expect(appLibs[2].cdnUrl).toBe('app://mj-libs/babel-standalone/7.24.4/babel.min.js');
      for (const lib of appLibs) {
        expect(IsPublicCdnUrl(lib.cdnUrl)).toBe(false);
        expect(lib.fallbackCdnUrls).toEqual([]);
      }

      // End-to-end verification of the host-resolved asset payload against its SHA-384 SRI
      const resolvedIntegrity = appLibs[0].integrity;
      if (!resolvedIntegrity) {
        throw new Error('Expected react integrity string');
      }
      const check = await VerifyLibraryAssetIntegrity('react-19-bundle', resolvedIntegrity);
      expect(check.verified).toBe(true);

      const react18Https = GetCoreRuntimeLibrariesForHost({
        reactVersion: '18',
        assetBaseUrl: 'https://assets.acme.internal/mj-libs',
        debug: true,
      });
      expect(react18Https[0].version).toBe('18.2.0');
      expect(react18Https[0].cdnUrl).toBe(
        'https://assets.acme.internal/mj-libs/react/18.2.0/umd/react.development.js'
      );
      expect(react18Https[1].cdnUrl).toBe(
        'https://assets.acme.internal/mj-libs/react-dom/18.2.0/umd/react-dom.development.js'
      );
      expect(react18Https[0].fallbackCdnUrls).toEqual([]);
    });

    it('rejects floating pinnedVersions, explicit empty assetBaseUrl, and unsupported reactVersion in GetCoreRuntimeLibrariesForHost', () => {
      expect(() =>
        GetCoreRuntimeLibrariesForHost({
          pinnedVersions: { react: '^19.1.0' },
        })
      ).toThrow(/Gate G10 violation/);

      expect(() =>
        GetCoreRuntimeLibrariesForHost({
          assetBaseUrl: '',
        })
      ).toThrow(/Invalid P7 assetBaseUrl/);

      expect(() =>
        GetCoreRuntimeLibrariesForHost({
          reactVersion: '18',
          assetBaseUrl: '',
        })
      ).toThrow(/Invalid P7 assetBaseUrl/);

      expect(() => GetDeprecatedAxiosLibraryConfig({ assetBaseUrl: '' })).toThrow(/Invalid P7 assetBaseUrl/);
      expect(() => GetDeprecatedAxiosLibraryConfig({ integrity: '' })).toThrow(/Gate G10 violation/);

      expect(() =>
        GetCoreRuntimeLibrariesForHost({
          reactVersion: '17' as '18',
        })
      ).toThrow(/Unsupported reactVersion/);

      expect(() =>
        GetCoreRuntimeLibrariesForHost({
          integrityByLibraryId: { react: '' },
        })
      ).toThrow(/Gate G10 violation/);

      const react18Pinned = GetCoreRuntimeLibrariesForHost({
        reactVersion: '18',
        pinnedVersions: { react: '18.3.1', reactDom: '18.3.1', babelStandalone: '7.25.0' },
      });
      expect(react18Pinned[0].version).toBe('18.3.1');
      expect(react18Pinned[0].cdnUrl).toBe('https://unpkg.com/react@18.3.1/umd/react.production.min.js');
      expect(react18Pinned[1].cdnUrl).toBe('https://unpkg.com/react-dom@18.3.1/umd/react-dom.production.min.js');
      expect(react18Pinned[2].cdnUrl).toBe('https://unpkg.com/@babel/standalone@7.25.0/babel.min.js');
    });

    it('marks axios deprecated without breaking legacy callers and keeps GetCoreRuntimeLibraries(debug) 100% compatible', () => {
      expect(DEPRECATED_AXIOS_LIBRARY_CONFIG.deprecated).toBe(true);
      expect(DEPRECATED_AXIOS_LIBRARY_CONFIG.isEnabled).toBe(false);
      expect(IsDeprecatedCoreOrLegacyLibrary('axios')).toBe(true);
      expect(IsCoreRuntimeLibrary('react')).toBe(true);
      expect(IsCoreRuntimeLibrary('axios')).toBe(false);

      const deprecatedAxios = GetDeprecatedAxiosLibraryConfig({ assetBaseUrl: 'app://mj-libs' });
      expect(deprecatedAxios.deprecated).toBe(true);
      expect(deprecatedAxios.cdnUrl).toBe('app://mj-libs/axios/1.6.5/dist/axios.min.js');

      const withLegacyAxios = GetCoreRuntimeLibrariesForHost({
        assetBaseUrl: 'app://mj-libs',
        includeDeprecatedAxios: true,
      });
      expect(withLegacyAxios.map((l) => l.id)).toEqual(['react', 'react-dom', 'babel-standalone', 'axios']);
      expect(withLegacyAxios[3].deprecated).toBe(true);

      // Legacy GetCoreRuntimeLibraries(debug) remains untouched
      const prodLegacy = GetCoreRuntimeLibraries(false);
      const devLegacy = getCoreRuntimeLibraries(true);
      expect(prodLegacy[0].version).toBe('18.2.0');
      expect(prodLegacy[0].cdnUrl).toBe('https://unpkg.com/react@18.2.0/umd/react.production.min.js');
      expect(prodLegacy[0].fallbackCdnUrls).toEqual([
        'https://cdn.jsdelivr.net/npm/react@18.2.0/umd/react.production.min.js',
      ]);
      expect(devLegacy[0].cdnUrl).toBe('https://unpkg.com/react@18.2.0/umd/react.development.js');
      expect(devLegacy[1].cdnUrl).toBe('https://unpkg.com/react-dom@18.2.0/umd/react-dom.development.js');
    });
  });
});
