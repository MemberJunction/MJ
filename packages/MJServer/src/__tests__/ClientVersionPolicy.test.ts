import { describe, it, expect } from 'vitest';
import express, { type Application } from 'express';
import type { AddressInfo } from 'node:net';
import {
  CLIENT_VERSION_POLICY_MOUNT_PATH,
  CompareClientSemVer,
  CreateClientVersionPolicyRouter,
  DEFAULT_CLIENT_VERSION_POLICY_RESPONSE,
  EvaluateClientVersionPolicy,
  NormalizeClientPlatform,
  ParseClientSemVer,
  type ClientVersionPolicyResponse,
  type ClientVersionPolicyRouterOptions,
} from '../clientVersionPolicy/index.js';
import type { ClientVersionPolicyConfig } from '../clientVersionPolicyConfigUnits.js';

async function withPolicyServer<T>(
  options: ClientVersionPolicyRouterOptions,
  mountPath: string,
  run: (baseUrl: string) => Promise<T>,
): Promise<T> {
  const app: Application = express();
  app.use(mountPath, CreateClientVersionPolicyRouter(options));
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}

describe('ClientVersionPolicy SemVer helpers', () => {
  it('parses standard, v-prefixed, prerelease, and build-metadata SemVer strings', () => {
    expect(ParseClientSemVer('6.3.0')).toEqual({ Major: 6, Minor: 3, Patch: 0, Prerelease: [] });
    expect(ParseClientSemVer('v6.3.1-edge.5+build.42')).toEqual({
      Major: 6,
      Minor: 3,
      Patch: 1,
      Prerelease: ['edge', 5],
    });
    expect(ParseClientSemVer('not-a-version')).toBeNull();
    expect(ParseClientSemVer('1.2')).toBeNull();
    expect(ParseClientSemVer('')).toBeNull();
    expect(ParseClientSemVer(null)).toBeNull();
  });

  it('compares SemVer versions accurately including prerelease precedence', () => {
    expect(CompareClientSemVer('6.2.9', '6.3.0')).toBe(-1);
    expect(CompareClientSemVer('6.3.0', '6.3.0')).toBe(0);
    expect(CompareClientSemVer('6.3.1', '6.3.0')).toBe(1);
    expect(CompareClientSemVer('6.3.0-edge.1', '6.3.0-edge.2')).toBe(-1);
    expect(CompareClientSemVer('6.3.0-edge.9', '6.3.0-edge.10')).toBe(-1);
    expect(CompareClientSemVer('6.3.0-edge.10', '6.3.0')).toBe(-1);
    expect(CompareClientSemVer('6.3.0', '6.3.0-edge.10')).toBe(1);
    expect(CompareClientSemVer('invalid', '6.3.0')).toBeNull();
  });

  it('validates only the 5 supported client platforms', () => {
    expect(NormalizeClientPlatform('ios')).toBe('ios');
    expect(NormalizeClientPlatform('ANDROID')).toBe('android');
    expect(NormalizeClientPlatform(' macos ')).toBe('macos');
    expect(NormalizeClientPlatform('windows')).toBe('windows');
    expect(NormalizeClientPlatform('linux')).toBe('linux');
    expect(NormalizeClientPlatform('darwin')).toBeNull();
    expect(NormalizeClientPlatform('webos')).toBeNull();
    expect(NormalizeClientPlatform(['ios', 'android'])).toBeNull();
    expect(NormalizeClientPlatform(undefined)).toBeNull();
  });
});

describe('EvaluateClientVersionPolicy', () => {
  const sampleConfig: ClientVersionPolicyConfig = {
    default: {
      minSupportedVersion: '6.2.0',
      recommendedVersion: '6.3.0',
      releaseNotesUrl: 'https://releases.acme-assoc.org/notes',
    },
    platforms: {
      ios: {
        minSupportedVersion: '6.3.0',
        recommendedVersion: '6.4.0',
        updateUrl: 'https://apps.apple.com/app/id1234567890',
        message: 'Upgrade to Acme Member Hub 6.3.0+ for security updates.',
      },
      macos: {
        minSupportedVersion: '6.3.0',
        recommendedVersion: '6.3.5',
        updateUrl: 'https://downloads.acme-assoc.org/desktop/macos',
      },
    },
    apps: {
      'acme-member-hub': {
        platforms: {
          ios: {
            minSupportedVersion: '6.5.0',
            recommendedVersion: '6.6.0',
            updateUrl: 'itms-apps://itunes.apple.com/app/id1234567890',
            message: 'Acme Member Hub requires v6.5.0 or newer.',
          },
        },
      },
    },
  };

  it('returns forceUpdate: true when currentVersion < minSupportedVersion', () => {
    const res = EvaluateClientVersionPolicy(
      { Platform: 'ios', CurrentVersion: '6.2.9' },
      { Config: sampleConfig, Env: {} },
    );
    expect(res).toEqual({
      minSupportedVersion: '6.3.0',
      recommendedVersion: '6.4.0',
      updateUrl: 'https://apps.apple.com/app/id1234567890',
      releaseNotesUrl: 'https://releases.acme-assoc.org/notes',
      forceUpdate: true,
      message: 'Upgrade to Acme Member Hub 6.3.0+ for security updates.',
      explorerUrl: null,
    });
  });

  it('returns forceUpdate: false when currentVersion >= minSupportedVersion and < recommendedVersion', () => {
    const res = EvaluateClientVersionPolicy(
      { Platform: 'macos', CurrentVersion: '6.3.0' },
      { Config: sampleConfig, Env: {} },
    );
    expect(res).toEqual({
      minSupportedVersion: '6.3.0',
      recommendedVersion: '6.3.5',
      updateUrl: 'https://downloads.acme-assoc.org/desktop/macos',
      releaseNotesUrl: 'https://releases.acme-assoc.org/notes',
      forceUpdate: false,
      message: 'Version 6.3.5 is available.',
      explorerUrl: null,
    });
  });

  it('returns forceUpdate: false and message: null when currentVersion >= recommendedVersion', () => {
    const res = EvaluateClientVersionPolicy(
      { Platform: 'macos', CurrentVersion: '6.3.5' },
      { Config: sampleConfig, Env: {} },
    );
    expect(res.forceUpdate).toBe(false);
    expect(res.message).toBeNull();
    expect(res.minSupportedVersion).toBe('6.3.0');
    expect(res.recommendedVersion).toBe('6.3.5');
  });

  it('applies per-appSlug platform overrides when appSlug matches', () => {
    const res = EvaluateClientVersionPolicy(
      { Platform: 'ios', AppSlug: 'acme-member-hub', CurrentVersion: '6.4.0' },
      { Config: sampleConfig, Env: {} },
    );
    expect(res.forceUpdate).toBe(true);
    expect(res.minSupportedVersion).toBe('6.5.0');
    expect(res.recommendedVersion).toBe('6.6.0');
    expect(res.updateUrl).toBe('itms-apps://itunes.apple.com/app/id1234567890');
    expect(res.message).toBe('Acme Member Hub requires v6.5.0 or newer.');
  });

  it('returns safe non-forcing default for unknown platform', () => {
    const res = EvaluateClientVersionPolicy(
      { Platform: 'webos', AppSlug: 'acme-member-hub', CurrentVersion: '1.0.0' },
      { Config: sampleConfig, Env: {} },
    );
    expect(res).toEqual(DEFAULT_CLIENT_VERSION_POLICY_RESPONSE);
  });

  it('returns forceUpdate: false for invalid semver without throwing', () => {
    const res = EvaluateClientVersionPolicy(
      { Platform: 'ios', CurrentVersion: 'not-a-semver' },
      { Config: sampleConfig, Env: {} },
    );
    expect(res.forceUpdate).toBe(false);
    expect(res.minSupportedVersion).toBe('6.3.0');
    expect(res.recommendedVersion).toBe('6.4.0');
    expect(res.message).toBeNull();
  });

  it('returns safe non-forcing default when unconfigured', () => {
    const res = EvaluateClientVersionPolicy(
      { Platform: 'android', AppSlug: 'northstar-ops', CurrentVersion: '1.0.0' },
      { Config: {}, Env: {} },
    );
    expect(res).toEqual(DEFAULT_CLIENT_VERSION_POLICY_RESPONSE);
  });

  it('supports MJ_CLIENT_* environment overrides and strips unsafe URL schemes', () => {
    const res = EvaluateClientVersionPolicy(
      { Platform: 'windows', CurrentVersion: '6.1.0' },
      {
        Config: {},
        Env: {
          MJ_CLIENT_MIN_VERSION_WINDOWS: '6.3.0',
          MJ_CLIENT_UPDATE_URL_WINDOWS: 'javascript:alert(1)',
          MJ_CLIENT_RELEASE_NOTES_URL_WINDOWS: 'https://releases.northstar-demo.example/v6.3',
        },
      },
    );
    expect(res.forceUpdate).toBe(true);
    expect(res.minSupportedVersion).toBe('6.3.0');
    expect(res.updateUrl).toBeNull();
    expect(res.releaseNotesUrl).toBe('https://releases.northstar-demo.example/v6.3');
  });
});

describe('GET /client-version-policy HTTP router', () => {
  it('serves strictly public JSON with cache and nosniff headers', async () => {
    const config: ClientVersionPolicyConfig = {
      platforms: {
        android: {
          minSupportedVersion: '6.3.0',
          recommendedVersion: '6.4.0',
          updateUrl: 'market://details?id=org.acmeassoc.members',
          releaseNotesUrl: 'https://releases.acme-assoc.org/android',
          message: 'Please update from Google Play.',
        },
      },
    };

    await withPolicyServer({ Config: config, Env: {} }, CLIENT_VERSION_POLICY_MOUNT_PATH, async (baseUrl) => {
      const res = await fetch(
        `${baseUrl}${CLIENT_VERSION_POLICY_MOUNT_PATH}?platform=android&appSlug=acme-member-hub&currentVersion=6.2.0`,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('public, max-age=60');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');

      const body = (await res.json()) as ClientVersionPolicyResponse;
      expect(body).toEqual({
        minSupportedVersion: '6.3.0',
        recommendedVersion: '6.4.0',
        updateUrl: 'market://details?id=org.acmeassoc.members',
        releaseNotesUrl: 'https://releases.acme-assoc.org/android',
        forceUpdate: true,
        message: 'Please update from Google Play.',
        explorerUrl: null,
      });
    });
  });

  it('fails safe with non-forcing 200 JSON when ResolveMetadataRule throws', async () => {
    await withPolicyServer(
      {
        Config: {},
        Env: {},
        ResolveMetadataRule: async () => {
          throw new Error('simulated metadata outage');
        },
      },
      '/api/client-version-policy',
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/client-version-policy?platform=linux&currentVersion=6.0.0`);
        expect(res.status).toBe(200);
        const body = (await res.json()) as ClientVersionPolicyResponse;
        expect(body).toEqual(DEFAULT_CLIENT_VERSION_POLICY_RESPONSE);
      },
    );
  });
});
