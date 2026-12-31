/**
 * Drives a bearer token through the real AuthGate and TokenValidator to pin that an identity
 * provider token is linked to an MJ user only when its email address is acceptable as verified.
 *
 * Tokens are signed with a local RSA key. The provider registry, JWT verification and the email
 * screen are the real code (the screen is MJServer's own module). `@memberjunction/server` is
 * mocked only for the signing-key lookup, claim extraction and the user lookup, because importing
 * it for real loads the server config, which needs database settings.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import jwt, { type JwtHeader, type JwtPayload, type SigningKeyCallback } from 'jsonwebtoken';
import { generateKeyPairSync } from 'node:crypto';
import type * as http from 'http';

const { keyHolder, mockVerifyUserRecord, mockConfigInfo } = vi.hoisted(() => ({
  keyHolder: { publicKey: '' },
  mockVerifyUserRecord: vi.fn(),
  mockConfigInfo: {
    userHandling: {
      inviteOnly: false,
      requireVerifiedEmail: false,
      verifiedEmailOptionalProviders: [] as string[],
    },
  },
}));

vi.mock('@memberjunction/server', async () => {
  const screen = await import('../../../../MJServer/src/auth/tokenEmailScreen.js');
  const policy = await import('../../../../MJServer/src/auth/inviteOnlyPolicy.js');
  const { AuthProviderFactory } = await import('@memberjunction/auth-providers');
  return {
    configInfo: mockConfigInfo,
    getSigningKeys: () => (_header: JwtHeader, cb: SigningKeyCallback) => cb(null, keyHolder.publicKey),
    extractUserInfoFromPayload: (payload: JwtPayload) => AuthProviderFactory.Instance.getByIssuer(payload.iss ?? '')!.extractUserInfo(payload),
    verifyUserRecord: mockVerifyUserRecord,
    ScreenTokenEmailClaims: screen.ScreenTokenEmailClaims,
    IssuerRequiresVerifiedEmail: screen.IssuerRequiresVerifiedEmail,
    EvaluateExternalEmailVerification: policy.EvaluateExternalEmailVerification,
    IsVerifiedEmailRequired: policy.IsVerifiedEmailRequired,
    EvaluateServerExternalEmailVerification: (params: {
      Payload: JwtPayload;
      ProviderName?: string;
      Issuer?: string;
      UserHandling?: Partial<typeof mockConfigInfo.userHandling>;
    }) =>
      policy.EvaluateRequiredExternalEmailVerification({
        Payload: params.Payload,
        UserHandling: params.UserHandling ?? mockConfigInfo.userHandling,
        ProviderName: params.ProviderName,
        Issuer: params.Issuer,
      }),
  };
});

vi.mock('../auth/OAuthConfig.js', () => ({
  GetAuthMode: () => 'oauth',
  IsOAuthEnabled: () => true,
  GetResourceIdentifier: () => 'https://mcp.example.test',
}));

vi.mock('@memberjunction/api-keys', () => ({
  GetAPIKeyEngine: () => ({ IsValidAPIKeyFormat: () => false }),
}));

import { AuthProviderFactory } from '@memberjunction/auth-providers';
// Relative source path: importing '@memberjunction/server' loads its config, which needs database settings.
import { RecordRequireVerifiedEmailSetting } from '../../../../MJServer/src/auth/tokenEmailScreen.js';
import { AuthenticateRequest, type AuthGateConfig } from '../auth/AuthGate.js';

const ISSUER = 'https://idp.example.test/';
const AUDIENCE = 'mcp-test';
const OWNER_EMAIL = 'owner@corp.example';

const keys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
keyHolder.publicKey = keys.publicKey;

const gateConfig = { getSystemUser: () => undefined } as unknown as AuthGateConfig;

/** Registers an Okta provider for the test issuer, with or without the strict setting. */
function registerProvider(requireVerifiedEmail?: boolean): void {
  const factory = AuthProviderFactory.Instance;
  factory.clear();
  const config = {
    name: 'test-idp', type: 'okta', issuer: ISSUER, audience: AUDIENCE,
    jwksUri: 'https://idp.example.test/jwks', clientId: AUDIENCE, domain: 'idp.example.test',
    ...(requireVerifiedEmail === undefined ? {} : { requireVerifiedEmail }),
  };
  const provider = AuthProviderFactory.createProvider(config);
  RecordRequireVerifiedEmailSetting(provider, config);
  factory.register(provider);
}

function signToken(claims: Record<string, unknown>): string {
  return jwt.sign({ given_name: 'Owner', family_name: 'User', ...claims }, keys.privateKey, {
    algorithm: 'RS256', issuer: ISSUER, audience: AUDIENCE, subject: 'idp-subject', expiresIn: '5m',
  });
}

function bearerRequest(token: string): http.IncomingMessage {
  return { headers: { authorization: `Bearer ${token}` }, url: '/mcp' } as unknown as http.IncomingMessage;
}

let warnSpy: ReturnType<typeof vi.spyOn>;

/** Asserts that the gate refuses the token, logs the reason and never looks up a user. */
async function expectRefused(token: string, reason: string): Promise<void> {
  const result = await AuthenticateRequest(bearerRequest(token), gateConfig);
  expect(result.authenticated).toBe(false);
  expect(mockVerifyUserRecord).not.toHaveBeenCalled();
  const logged = warnSpy.mock.calls.some((call) => {
    const line = call.map(String).join(' ');
    return line.includes('Token refused') && line.includes(reason);
  });
  expect(logged).toBe(true);
}

describe('MCP bearer token email verification', () => {
  beforeEach(() => {
    mockVerifyUserRecord.mockReset();
    mockVerifyUserRecord.mockResolvedValue({ ID: 'OWNER-ID', Email: OWNER_EMAIL, IsActive: true });
    mockConfigInfo.userHandling = {
      inviteOnly: false,
      requireVerifiedEmail: false,
      verifiedEmailOptionalProviders: [],
    };
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    registerProvider();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('refuses a token whose email_verified claim is false and looks up no user', async () => {
    await expectRefused(signToken({ email: OWNER_EMAIL, email_verified: false }), 'marks the email address as not verified');
  });

  it('refuses a token whose Entra xms_edov claim is false in default mode', async () => {
    await expectRefused(signToken({ email: OWNER_EMAIL, xms_edov: false }), 'marks the email address as not verified');
  });

  it.each([0, '0', 'unexpected'])(
    'refuses a token with email_verified=%j in default mode',
    async (value) => {
      await expectRefused(signToken({ email: OWNER_EMAIL, email_verified: value }), 'marks the email address as not verified');
    },
  );

  it('accepts a token with email and no email_verified claim in default mode', async () => {
    const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL })), gateConfig);
    expect(result.authenticated).toBe(true);
    expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
  });

  it.each([null, '', '   '])('accepts a token with email_verified=%j in default mode', async (value) => {
    const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL, email_verified: value })), gateConfig);
    expect(result.authenticated).toBe(true);
    expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
  });

  it('accepts a token with preferred_username and no email_verified claim in default mode', async () => {
    const result = await AuthenticateRequest(bearerRequest(signToken({ preferred_username: OWNER_EMAIL })), gateConfig);
    expect(result.authenticated).toBe(true);
    expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
  });

  describe('with requireVerifiedEmail on the provider', () => {
    beforeEach(() => registerProvider(true));

    it('refuses a token that has no email_verified claim', async () => {
      await expectRefused(signToken({ email: OWNER_EMAIL }), 'requires email_verified to be true');
    });

    it('refuses a token whose only address is the preferred_username claim', async () => {
      await expectRefused(signToken({ preferred_username: OWNER_EMAIL, email_verified: true }), 'requires a verified email claim');
    });

    it('accepts a token with valid email and email_verified: true', async () => {
      const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL, email_verified: true })), gateConfig);
      expect(result.authenticated).toBe(true);
      expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
    });

    it('accepts a Cognito-style token with valid email and email_verified: "true"', async () => {
      const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL, email_verified: 'true' })), gateConfig);
      expect(result.authenticated).toBe(true);
      expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
    });

    it('accepts an Entra-style token with valid email and xms_edov: true', async () => {
      const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL, xms_edov: true })), gateConfig);
      expect(result.authenticated).toBe(true);
      expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
    });
  });

  describe('with global userHandling.requireVerifiedEmail enabled (per-provider flag off)', () => {
    beforeEach(() => {
      registerProvider(false);
      mockConfigInfo.userHandling.requireVerifiedEmail = true;
    });

    it('refuses a token that lacks email_verified and looks up no user', async () => {
      await expectRefused(signToken({ email: OWNER_EMAIL }), 'missing a verified email claim');
    });

    it('refuses a token with email_verified: false and looks up no user', async () => {
      await expectRefused(signToken({ email: OWNER_EMAIL, email_verified: false }), 'unverified email claim');
    });

    it('accepts a token with email_verified: true', async () => {
      const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL, email_verified: true })), gateConfig);
      expect(result.authenticated).toBe(true);
      expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
    });

    it('accepts an Entra-style token with xms_edov: true', async () => {
      const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL, xms_edov: true })), gateConfig);
      expect(result.authenticated).toBe(true);
      expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
    });

    it.each([null, '', '   '])('refuses a token with email_verified=%j and looks up no user', async (value) => {
      await expectRefused(signToken({ email: OWNER_EMAIL, email_verified: value }), 'missing a verified email claim');
    });

    it.each([
      { email_verified: null },
      { email_verified: '   ' },
      { xms_edov: null },
      { email_verified: '', xms_edov: '' },
    ])('allows a token with blank claims %j when the provider is listed in verifiedEmailOptionalProviders', async (claims) => {
      mockConfigInfo.userHandling.verifiedEmailOptionalProviders = ['test-idp'];
      const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL, ...claims })), gateConfig);
      expect(result.authenticated).toBe(true);
      expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
    });

    it('still needs the email claim when a listed provider sends a blank email_verified', async () => {
      mockConfigInfo.userHandling.verifiedEmailOptionalProviders = ['test-idp'];
      await expectRefused(signToken({ preferred_username: OWNER_EMAIL, email_verified: null }), 'Missing email claim');
    });

    it('allows a token without email_verified when the provider is listed in verifiedEmailOptionalProviders', async () => {
      mockConfigInfo.userHandling.verifiedEmailOptionalProviders = ['test-idp'];
      const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL })), gateConfig);
      expect(result.authenticated).toBe(true);
      expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
    });
  });

  describe('with global userHandling.inviteOnly enabled (per-provider flag off)', () => {
    beforeEach(() => {
      registerProvider(false);
      mockConfigInfo.userHandling.inviteOnly = true;
    });

    it('refuses a token that lacks email_verified and looks up no user', async () => {
      await expectRefused(signToken({ email: OWNER_EMAIL }), 'Invite-only sign-in refused');
    });

    it('accepts a token with email_verified: true', async () => {
      const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL, email_verified: true })), gateConfig);
      expect(result.authenticated).toBe(true);
      expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
    });
  });
});
