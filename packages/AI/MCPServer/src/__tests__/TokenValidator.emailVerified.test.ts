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
    userHandling: { requireVerifiedEmail: false, verifiedEmailOptionalProviders: [] as string[] } as
      | { requireVerifiedEmail?: boolean; verifiedEmailOptionalProviders?: string[] }
      | undefined,
  },
}));

vi.mock('@memberjunction/server', async () => {
  const screen = await import('../../../../MJServer/src/auth/tokenEmailScreen.js');
  const { AuthProviderFactory } = await import('@memberjunction/auth-providers');
  return {
    getSigningKeys: () => (_header: JwtHeader, cb: SigningKeyCallback) => cb(null, keyHolder.publicKey),
    extractUserInfoFromPayload: (payload: JwtPayload) => AuthProviderFactory.Instance.getByIssuer(payload.iss ?? '')!.extractUserInfo(payload),
    configInfo: mockConfigInfo,
    verifyUserRecord: mockVerifyUserRecord,
    ScreenTokenEmailClaims: screen.ScreenTokenEmailClaims,
    IssuerRequiresVerifiedEmail: screen.IssuerRequiresVerifiedEmail,
    EvaluateServerExternalEmailVerification: screen.EvaluateServerExternalEmailVerification,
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
    mockConfigInfo.userHandling = { requireVerifiedEmail: true, verifiedEmailOptionalProviders: [] };
    mockVerifyUserRecord.mockResolvedValue({ ID: 'OWNER-ID', Email: OWNER_EMAIL, IsActive: true });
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

  it('refuses a token whose Entra xms_edov claim is false', async () => {
    await expectRefused(signToken({ email: OWNER_EMAIL, xms_edov: false }), 'marks the email address as not verified');
  });

  it.each([0, '0', 'nope', 'unexpected'])(
    'refuses a token with invalid non-empty email_verified=%j',
    async (value) => {
      await expectRefused(signToken({ email: OWNER_EMAIL, email_verified: value }), 'marks the email address as not verified');
    },
  );

  describe('with userHandling.requireVerifiedEmail off or missing', () => {
    beforeEach(() => {
      mockConfigInfo.userHandling = { requireVerifiedEmail: false, verifiedEmailOptionalProviders: [] };
    });

    it('accepts a token with email and no email_verified claim', async () => {
      const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL })), gateConfig);
      expect(result.authenticated).toBe(true);
      expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
    });

    it('accepts a token with preferred_username and no email_verified claim', async () => {
      const result = await AuthenticateRequest(bearerRequest(signToken({ preferred_username: OWNER_EMAIL })), gateConfig);
      expect(result.authenticated).toBe(true);
      expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
    });

    it.each([null, '', '   '])(
      'accepts a token with email_verified=%j when the rule is off',
      async (value) => {
        const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL, email_verified: value })), gateConfig);
        expect(result.authenticated).toBe(true);
        expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
      },
    );

    it('leaves the rule off when userHandling is missing, while still refusing explicit false or invalid non-empty values', async () => {
      mockConfigInfo.userHandling = undefined;
      const ok = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL, email_verified: null })), gateConfig);
      expect(ok.authenticated).toBe(true);
      mockVerifyUserRecord.mockReset();
      await expectRefused(signToken({ email: OWNER_EMAIL, email_verified: false }), 'marks the email address as not verified');
      await expectRefused(signToken({ email: OWNER_EMAIL, email_verified: 'nope' }), 'marks the email address as not verified');
    });
  });

  describe('with userHandling.requireVerifiedEmail on and the provider setting off', () => {
    it('refuses a token with no verified claim from a provider not in verifiedEmailOptionalProviders', async () => {
      await expectRefused(signToken({ email: OWNER_EMAIL }), 'requires a verified email address');
    });

    it('refuses a preferred_username-only token with no verified claim from an unlisted provider', async () => {
      await expectRefused(signToken({ preferred_username: OWNER_EMAIL }), 'requires a verified email address');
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

    it.each([null, '', '   '])(
      'refuses a token with email_verified=%j from an unlisted provider',
      async (value) => {
        await expectRefused(signToken({ email: OWNER_EMAIL, email_verified: value }), 'requires a verified email address');
      },
    );

    it.each([null, ''])(
      'accepts a token with email_verified: true and xms_edov=%j',
      async (value) => {
        const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL, email_verified: true, xms_edov: value })), gateConfig);
        expect(result.authenticated).toBe(true);
        expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
      },
    );

    it.each(['test-idp', ' TEST-IDP ', ISSUER])(
      'accepts a token with no verified claim when verifiedEmailOptionalProviders lists %j',
      async (entry) => {
        mockConfigInfo.userHandling = { requireVerifiedEmail: true, verifiedEmailOptionalProviders: [entry] };
        const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL })), gateConfig);
        expect(result.authenticated).toBe(true);
        expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
      },
    );

    it.each([null, '', '   '])(
      'accepts a token with email_verified=%j when provider is in verifiedEmailOptionalProviders',
      async (value) => {
        mockConfigInfo.userHandling = { requireVerifiedEmail: true, verifiedEmailOptionalProviders: ['test-idp'] };
        const result = await AuthenticateRequest(bearerRequest(signToken({ email: OWNER_EMAIL, email_verified: value })), gateConfig);
        expect(result.authenticated).toBe(true);
        expect(mockVerifyUserRecord).toHaveBeenCalledWith(OWNER_EMAIL, 'Owner', 'User', undefined, undefined, true);
      },
    );

    it('refuses a listed provider token whose only address is preferred_username', async () => {
      mockConfigInfo.userHandling = { requireVerifiedEmail: true, verifiedEmailOptionalProviders: ['test-idp'] };
      await expectRefused(signToken({ preferred_username: OWNER_EMAIL }), 'Missing email claim');
    });
  });

  describe('with requireVerifiedEmail on the provider (userHandling setting off)', () => {
    beforeEach(() => {
      mockConfigInfo.userHandling = { requireVerifiedEmail: false, verifiedEmailOptionalProviders: [] };
      registerProvider(true);
    });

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
});
