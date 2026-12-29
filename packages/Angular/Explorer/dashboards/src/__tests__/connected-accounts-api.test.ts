import { LogWarning } from '@memberjunction/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DisconnectConnectedAccount,
  FetchConnectedAccountProviders,
  SetConnectedAccountOrgEnabled,
  StartConnectedAccountOAuth,
  SubmitConnectedAccountSecret,
  type ConnectedAccountApiConnection,
} from '../ConnectedAccounts/connected-accounts-api';

vi.mock('@memberjunction/core', async () => {
  const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
  return {
    ...actual,
    LogWarning: vi.fn<(message: string, category?: string) => void>(),
  };
});

const CONNECTION: ConnectedAccountApiConnection = {
  BaseUrl: 'https://api.example.com',
  Token: 'jwt-owner-token',
};

const M365_TYPE_ID = '48AB30EF-A276-4296-A6CB-2FDE7DADFA85';

function jsonResponse(body: object, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function htmlResponse(status: number): Response {
  const page = `<!DOCTYPE html><html><head><title>Error</title></head><body><h1>Not Found</h1><p>${CONNECTION.Token}</p></body></html>`;
  return new Response(page, {
    status,
    headers: { 'Content-Type': 'text/html' },
  });
}

type FetchMock = ReturnType<typeof vi.fn<(url: string, init: RequestInit) => Promise<Response>>>;

function stubFetch(response: Response | Promise<Response>): FetchMock {
  const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>().mockImplementation(() => Promise.resolve(response));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function requestInits(fetchMock: FetchMock): RequestInit[] {
  return fetchMock.mock.calls.map((call) => call[1]);
}

function warningText(): string {
  return vi.mocked(LogWarning).mock.calls.map((call) => call[0]).join('\n');
}

describe('connected-accounts-api', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(LogWarning).mockClear();
  });

  it('sends credentials include on every authenticated connected-account request', async () => {
    const fetchMock: FetchMock = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse({ providers: [] }, 200))
      .mockResolvedValueOnce(jsonResponse({ authorizeUrl: 'https://login.example.com/auth', launchUrl: null }, 200))
      .mockResolvedValueOnce(jsonResponse({ success: true, connectedAccountId: 'acct-1' }, 200))
      .mockResolvedValueOnce(jsonResponse({}, 200))
      .mockResolvedValueOnce(jsonResponse({ success: true, enabledForOrg: true }, 200));
    vi.stubGlobal('fetch', fetchMock);

    await FetchConnectedAccountProviders(CONNECTION);
    await StartConnectedAccountOAuth(CONNECTION, 'microsoft365', 'Microsoft 365', {
      Origin: 'https://app.example.com',
      AccountId: null,
      Label: null,
    });
    await SubmitConnectedAccountSecret(CONNECTION, 'github', 'GitHub', {
      Fields: { access_token: 'ghp_123' },
      Label: null,
      AccountId: null,
    });
    await DisconnectConnectedAccount(CONNECTION, 'github', 'GitHub', 'acct-1');
    await SetConnectedAccountOrgEnabled(CONNECTION, 'microsoft365', 'Microsoft 365', true);

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      'https://api.example.com/oauth/connected-accounts/providers',
      'https://api.example.com/oauth/connected-accounts/microsoft365/start',
      'https://api.example.com/oauth/connected-accounts/github/connect-secret',
      'https://api.example.com/oauth/connected-accounts/github/disconnect',
      'https://api.example.com/oauth/connected-accounts/microsoft365/org-enabled',
    ]);
    for (const init of requestInits(fetchMock)) {
      expect(init.credentials).toBe('include');
      const headers = init.headers as Record<string, string>;
      expect(headers['Authorization']).toBe(`Bearer ${CONNECTION.Token}`);
    }
    expect(vi.mocked(LogWarning)).not.toHaveBeenCalled();
  });

  it('returns enabledForOrg for both organization toggle directions', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ success: true, enabledForOrg: true }, 200))
      .mockResolvedValueOnce(jsonResponse({ success: true, enabledForOrg: false }, 200));
    vi.stubGlobal('fetch', fetchMock);

    await expect(SetConnectedAccountOrgEnabled(CONNECTION, 'microsoft365', 'Microsoft 365', true)).resolves.toBe(true);
    await expect(SetConnectedAccountOrgEnabled(CONNECTION, 'microsoft365', 'Microsoft 365', false)).resolves.toBe(false);

    const bodies = requestInits(fetchMock).map((init) => JSON.parse(String(init.body)));
    expect(bodies).toEqual([{ enabled: true }, { enabled: false }]);
  });

  it('prefers errorMessage and appends the HTTP status only when the response failed', async () => {
    stubFetch(jsonResponse({ errorMessage: 'Owner admin required', error: 'ignored', message: 'also ignored' }, 403));
    await expect(SetConnectedAccountOrgEnabled(CONNECTION, 'microsoft365', 'Microsoft 365', true)).rejects.toThrow(/^Owner admin required \(HTTP 403\)$/);

    stubFetch(jsonResponse({ success: false, errorMessage: 'Type is not configured' }, 200));
    await expect(SetConnectedAccountOrgEnabled(CONNECTION, 'slack', 'Slack', false)).rejects.toThrow(/^Type is not configured$/);

    stubFetch(jsonResponse({ errorMessage: 'Blocked (HTTP 403)' }, 403));
    await expect(DisconnectConnectedAccount(CONNECTION, 'github', 'GitHub', 'acct-1')).rejects.toThrow(/^Blocked \(HTTP 403\)$/);
  });

  it('reads middleware error text, then message, and ignores blank or non-string fields', async () => {
    stubFetch(jsonResponse({ error: 'Invalid token' }, 401));
    await expect(
      SubmitConnectedAccountSecret(CONNECTION, 'github', 'GitHub', {
        Fields: { access_token: 'ghp_123' },
        Label: null,
        AccountId: null,
      }),
    ).rejects.toThrow(/^Invalid token \(HTTP 401\)$/);

    stubFetch(jsonResponse({ message: 'Session expired' }, 403));
    await expect(
      StartConnectedAccountOAuth(CONNECTION, 'microsoft365', 'Microsoft 365', {
        Origin: 'https://app.example.com',
        AccountId: null,
        Label: null,
      }),
    ).rejects.toThrow(/^Session expired \(HTTP 403\)$/);

    stubFetch(jsonResponse({ errorMessage: '   ', error: { code: 'forbidden' }, message: 'Not allowed' }, 403));
    await expect(SetConnectedAccountOrgEnabled(CONNECTION, 'microsoft365', 'Microsoft 365', false)).rejects.toThrow(/^Not allowed \(HTTP 403\)$/);
  });

  it('uses a clean fallback for a non-JSON HTML error page and omits the document', async () => {
    stubFetch(htmlResponse(404));
    let failure: Error | null = null;
    try {
      await SetConnectedAccountOrgEnabled(CONNECTION, 'microsoft365', 'Microsoft 365', true);
    } catch (error) {
      if (!(error instanceof Error)) {
        throw new Error('Expected SetConnectedAccountOrgEnabled to reject with an Error');
      }
      failure = error;
    }
    if (!failure) {
      throw new Error('Expected SetConnectedAccountOrgEnabled to reject');
    }
    expect(failure.message).toBe("Failed to update 'Microsoft 365'. (HTTP 404)");
    expect(failure.message.includes('<')).toBe(false);
    expect(failure.message.includes(CONNECTION.Token)).toBe(false);
    expect(failure.message.includes('Not Found')).toBe(false);
    expect(failure.message.includes('<!DOCTYPE')).toBe(false);
  });

  it('keeps an ok response with success false free of an HTTP 200 suffix on start', async () => {
    stubFetch(jsonResponse({ success: false, errorMessage: 'Origin not allowed' }, 200));
    await expect(
      StartConnectedAccountOAuth(CONNECTION, 'microsoft365', 'Microsoft 365', {
        Origin: 'https://app.example.com',
        AccountId: null,
        Label: null,
      }),
    ).rejects.toThrow(/^Origin not allowed$/);
  });

  it('returns provider readiness on success and an empty map with a safe warning on failure', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse(
        {
          providers: [{ typeId: M365_TYPE_ID, available: true, enabledForOrg: true }, { available: true }, null],
        },
        200,
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const providers = await FetchConnectedAccountProviders(CONNECTION);
    expect(providers.Get(M365_TYPE_ID)?.available).toBe(true);
    expect([...providers.Values()]).toHaveLength(1);
    expect(requestInits(fetchMock)[0]?.credentials).toBe('include');

    stubFetch(jsonResponse({ error: 'Authentication required' }, 401));
    const rejected = await FetchConnectedAccountProviders(CONNECTION);
    expect([...rejected.Values()]).toEqual([]);
    const rejectedWarning = warningText();
    expect(rejectedWarning).toContain('Authentication required (HTTP 401)');
    expect(rejectedWarning.includes(CONNECTION.Token)).toBe(false);
    expect(rejectedWarning.includes('<')).toBe(false);

    vi.mocked(LogWarning).mockClear();
    stubFetch(htmlResponse(502));
    const htmlFailure = await FetchConnectedAccountProviders(CONNECTION);
    expect([...htmlFailure.Values()]).toEqual([]);
    const htmlWarning = warningText();
    expect(htmlWarning).toContain('Unable to load connected account providers. (HTTP 502)');
    expect(htmlWarning.includes(CONNECTION.Token)).toBe(false);
    expect(htmlWarning.includes('<html')).toBe(false);
    expect(htmlWarning.includes('Not Found')).toBe(false);

    vi.mocked(LogWarning).mockClear();
    const networkMock = vi.fn().mockRejectedValue(new Error(`Failed to fetch ${CONNECTION.Token} <html>boom</html>`));
    vi.stubGlobal('fetch', networkMock);
    const networkFailure = await FetchConnectedAccountProviders(CONNECTION);
    expect([...networkFailure.Values()]).toEqual([]);
    const networkWarning = warningText();
    expect(networkWarning).toContain('Connected account provider catalog request failed');
    expect(networkWarning.includes(CONNECTION.Token)).toBe(false);
    expect(networkWarning.includes('<html')).toBe(false);
    expect(networkWarning.includes('boom')).toBe(false);
  });

  it('converts TypeError Failed to fetch into an actionable origin + config error message and redacts bearer tokens', async () => {
    vi.stubGlobal('window', { location: { origin: 'http://localhost:4285' } });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    const expectedPattern = /could not reach MJAPI \(https:\/\/api\.example\.com\) from http:\/\/localhost:4285.*MJ_EXPLORER_URL.*cors\.allowedOrigins/;

    await expect(
      StartConnectedAccountOAuth(CONNECTION, 'microsoft365', 'Microsoft 365', {
        Origin: 'http://localhost:4285',
        AccountId: null,
        Label: null,
      })
    ).rejects.toThrow(expectedPattern);

    await expect(
      SubmitConnectedAccountSecret(CONNECTION, 'github', 'GitHub', {
        Fields: { access_token: 'ghp_123' },
        Label: null,
        AccountId: null,
      })
    ).rejects.toThrow(expectedPattern);

    await expect(DisconnectConnectedAccount(CONNECTION, 'github', 'GitHub', 'acct-1')).rejects.toThrow(
      expectedPattern
    );

    await expect(SetConnectedAccountOrgEnabled(CONNECTION, 'microsoft365', 'Microsoft 365', true)).rejects.toThrow(
      expectedPattern
    );

    // Token redaction even if BaseUrl or error text contains the bearer token
    const leakyConn: ConnectedAccountApiConnection = {
      BaseUrl: `http://localhost:4001/${CONNECTION.Token}`,
      Token: CONNECTION.Token,
    };
    let caughtMessage = '';
    try {
      await SetConnectedAccountOrgEnabled(leakyConn, 'microsoft365', 'Microsoft 365', true);
    } catch (error) {
      caughtMessage = error instanceof Error ? error.message : String(error);
    }
    expect(caughtMessage).toContain('[redacted]');
    expect(caughtMessage).not.toContain(CONNECTION.Token);
    expect(caughtMessage).toContain('http://localhost:4285');
    expect(caughtMessage).toContain('MJ_EXPLORER_URL');
    expect(caughtMessage).toContain('cors.allowedOrigins');

    // FetchConnectedAccountProviders reports the actionable message via OnError while still failing soft
    const onError = vi.fn<(message: string) => void>();
    const providers = await FetchConnectedAccountProviders(CONNECTION, { OnError: onError });
    expect([...providers.Values()]).toEqual([]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toMatch(expectedPattern);
    expect(onError.mock.calls[0][0]).not.toContain(CONNECTION.Token);
  });
});
