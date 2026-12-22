import express, { type Application } from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CLIENT_VERSION_POLICY_RESPONSE, EvaluateClientVersionPolicy, type ClientVersionPolicyResponse } from '../ClientVersionPolicyEngine.js';
import { CLIENT_VERSION_POLICY_MOUNT_PATH, CreateClientVersionPolicyRouter, type ClientVersionPolicyRouterOptions } from '../ClientVersionPolicyRouter.js';

async function withPolicyServer<T>(options: ClientVersionPolicyRouterOptions, run: (baseUrl: string) => Promise<T>): Promise<T> {
  const app: Application = express();
  app.use(CLIENT_VERSION_POLICY_MOUNT_PATH, CreateClientVersionPolicyRouter(options));
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}

describe('ClientVersionPolicyEngine explorerUrl exposure', () => {
  const originalExplorerUrl = process.env['MJ_EXPLORER_URL'];

  afterEach(() => {
    if (originalExplorerUrl === undefined) {
      delete process.env['MJ_EXPLORER_URL'];
    } else {
      process.env['MJ_EXPLORER_URL'] = originalExplorerUrl;
    }
  });

  it('includes explorerUrl: null in DEFAULT_CLIENT_VERSION_POLICY_RESPONSE', () => {
    expect(DEFAULT_CLIENT_VERSION_POLICY_RESPONSE.explorerUrl).toBeNull();
  });

  it('populates normalized explorerUrl from options.Env MJ_EXPLORER_URL', () => {
    const httpsRes = EvaluateClientVersionPolicy(
      { Platform: 'macos', CurrentVersion: '6.3.0' },
      {
        Config: {},
        Env: { MJ_EXPLORER_URL: 'https://app.acme.com/explorer/?ref=desktop#init' },
      },
    );
    expect(httpsRes).toEqual({
      ...DEFAULT_CLIENT_VERSION_POLICY_RESPONSE,
      explorerUrl: 'https://app.acme.com/explorer',
    });

    const loopbackRes = EvaluateClientVersionPolicy(
      { Platform: 'windows', CurrentVersion: '6.3.0' },
      {
        Config: {},
        Env: { MJ_EXPLORER_URL: 'http://localhost:4201/' },
      },
    );
    expect(loopbackRes.explorerUrl).toBe('http://localhost:4201');
  });

  it('returns explorerUrl: null when MJ_EXPLORER_URL is unset, empty, or unsafe', () => {
    const unset = EvaluateClientVersionPolicy({ Platform: 'linux', CurrentVersion: '6.3.0' }, { Config: {}, Env: {} });
    expect(unset.explorerUrl).toBeNull();

    const empty = EvaluateClientVersionPolicy({ Platform: 'linux', CurrentVersion: '6.3.0' }, { Config: {}, Env: { MJ_EXPLORER_URL: '   ' } });
    expect(empty.explorerUrl).toBeNull();

    const unsafe = EvaluateClientVersionPolicy({ Platform: 'linux', CurrentVersion: '6.3.0' }, { Config: {}, Env: { MJ_EXPLORER_URL: 'javascript:alert(1)' } });
    expect(unsafe.explorerUrl).toBeNull();

    const insecureHttp = EvaluateClientVersionPolicy(
      { Platform: 'linux', CurrentVersion: '6.3.0' },
      { Config: {}, Env: { MJ_EXPLORER_URL: 'http://app.acme.com' } },
    );
    expect(insecureHttp.explorerUrl).toBeNull();
  });

  it('falls back to process.env MJ_EXPLORER_URL when options.Env is omitted', () => {
    process.env['MJ_EXPLORER_URL'] = 'https://explorer.northstar.example/';
    const res = EvaluateClientVersionPolicy({ Platform: 'macos', CurrentVersion: '6.3.0' });
    expect(res.explorerUrl).toBe('https://explorer.northstar.example');
  });

  it('keeps fail-safe default (explorerUrl: null) for unknown platforms even when MJ_EXPLORER_URL is set', () => {
    const res = EvaluateClientVersionPolicy({ Platform: 'webos', CurrentVersion: '6.3.0' }, { Config: {}, Env: { MJ_EXPLORER_URL: 'https://app.acme.com' } });
    expect(res).toEqual(DEFAULT_CLIENT_VERSION_POLICY_RESPONSE);
  });

  it('flows explorerUrl through GET /client-version-policy HTTP router', async () => {
    await withPolicyServer(
      {
        Config: {
          platforms: {
            macos: {
              minSupportedVersion: '6.3.0',
              recommendedVersion: '6.4.0',
            },
          },
        },
        Env: { MJ_EXPLORER_URL: 'https://app.acme.com/' },
      },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}${CLIENT_VERSION_POLICY_MOUNT_PATH}?platform=macos&currentVersion=6.4.0`);
        expect(res.status).toBe(200);
        const body = (await res.json()) as ClientVersionPolicyResponse;
        expect(body).toEqual({
          minSupportedVersion: '6.3.0',
          recommendedVersion: '6.4.0',
          updateUrl: null,
          releaseNotesUrl: null,
          forceUpdate: false,
          message: null,
          explorerUrl: 'https://app.acme.com',
        });
      },
    );
  });
});
