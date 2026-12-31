import { describe, it, expect } from 'vitest';
import {
  EvaluateServerExternalEmailVerification,
  EvaluateTokenEmailPolicy,
  IsOptionalVerifiedProvider,
  ReadTokenEmailVerifiedStatus,
} from '../auth/tokenEmailScreen.js';

const EMAIL = 'owner@corp.example';

describe('ReadTokenEmailVerifiedStatus', () => {
  it.each([null, '', '   '])('treats a present email_verified claim of %j as omitted', (value) => {
    expect(ReadTokenEmailVerifiedStatus({ email: EMAIL, email_verified: value })).toBeUndefined();
  });

  it.each([null, '', '   '])('treats a present xms_edov claim of %j as omitted', (value) => {
    expect(ReadTokenEmailVerifiedStatus({ email: EMAIL, xms_edov: value })).toBeUndefined();
  });

  it.each([null, '', '   '])('returns true when email_verified is true and xms_edov is %j', (value) => {
    expect(ReadTokenEmailVerifiedStatus({ email: EMAIL, email_verified: true, xms_edov: value })).toBe(true);
  });

  it.each([0, '0', false, 'false', 'nope'])('still treats invalid or falsy email_verified value %j as not verified', (value) => {
    expect(ReadTokenEmailVerifiedStatus({ email: EMAIL, email_verified: value })).toBe(false);
  });

  it('returns undefined when both claims are absent', () => {
    expect(ReadTokenEmailVerifiedStatus({ email: EMAIL })).toBeUndefined();
  });

  it('returns true for a verified claim', () => {
    expect(ReadTokenEmailVerifiedStatus({ email: EMAIL, email_verified: 'true' })).toBe(true);
  });

  it.each([null, '', '   '])('allows email_verified=%j when requireVerifiedEmail is off', (value) => {
    const result = EvaluateTokenEmailPolicy({ email: EMAIL, email_verified: value }, { email: EMAIL },
      { Required: false, AllowMissingClaim: false, VerifiedInternalIdentity: false });
    expect(result.Claims).toEqual({ email: EMAIL });
  });

  it.each([null, '', '   '])('refuses email_verified=%j when requireVerifiedEmail is on and missing claims are not allowed', (value) => {
    const result = EvaluateTokenEmailPolicy({ email: EMAIL, email_verified: value }, { email: EMAIL },
      { Required: true, AllowMissingClaim: false, VerifiedInternalIdentity: false });
    expect(result.Claims).toBeNull();
  });

  it.each([0, 'nope'])('still refuses invalid non-empty email_verified=%j even when requireVerifiedEmail is off', (value) => {
    const result = EvaluateTokenEmailPolicy({ email: EMAIL, email_verified: value }, { email: EMAIL },
      { Required: false, AllowMissingClaim: false, VerifiedInternalIdentity: false });
    expect(result.Claims).toBeNull();
  });
});

describe('IsOptionalVerifiedProvider', () => {
  const userHandling = { verifiedEmailOptionalProviders: [' Okta-Main ', 'https://idp.example.test/', ''] };

  it('matches the provider name, trimmed and case-insensitive', () => {
    expect(IsOptionalVerifiedProvider(userHandling, 'okta-main', undefined)).toBe(true);
  });

  it('matches the issuer', () => {
    expect(IsOptionalVerifiedProvider(userHandling, 'other', 'https://idp.example.test/')).toBe(true);
  });

  it('does not match an unlisted provider, a blank entry or missing identifiers', () => {
    expect(IsOptionalVerifiedProvider(userHandling, 'other', 'https://other.example.test/')).toBe(false);
    expect(IsOptionalVerifiedProvider(userHandling, '', '')).toBe(false);
    expect(IsOptionalVerifiedProvider(undefined, 'okta-main', undefined)).toBe(false);
  });
});

describe('EvaluateServerExternalEmailVerification', () => {
  const required = { requireVerifiedEmail: true, verifiedEmailOptionalProviders: ['listed'] };

  it('refuses a token without a verified claim from an unlisted provider', () => {
    const result = EvaluateServerExternalEmailVerification({ Payload: { email: EMAIL }, UserHandling: required, ProviderName: 'other' });
    expect(result.Allowed).toBe(false);
  });

  it('leaves the rule off when the settings are missing', () => {
    const result = EvaluateServerExternalEmailVerification({ Payload: { email: EMAIL }, UserHandling: undefined, ProviderName: 'other' });
    expect(result.Allowed).toBe(true);
  });

  it('leaves the rule off when requireVerifiedEmail is omitted', () => {
    const result = EvaluateServerExternalEmailVerification({ Payload: { email: EMAIL }, UserHandling: { verifiedEmailOptionalProviders: [] }, ProviderName: 'other' });
    expect(result.Allowed).toBe(true);
  });

  it('still refuses a token marked not verified when the settings are missing', () => {
    const result = EvaluateServerExternalEmailVerification({ Payload: { email: EMAIL, email_verified: false }, UserHandling: undefined, ProviderName: 'other' });
    expect(result.Allowed).toBe(false);
  });

  it('admits a token without a verified claim from a listed provider', () => {
    const result = EvaluateServerExternalEmailVerification({ Payload: { email: EMAIL }, UserHandling: required, ProviderName: 'listed' });
    expect(result.Allowed).toBe(true);
  });

  it('admits a verified token', () => {
    const result = EvaluateServerExternalEmailVerification({ Payload: { email: EMAIL, xms_edov: true }, UserHandling: required, ProviderName: 'other' });
    expect(result.Allowed).toBe(true);
  });

  it('admits a token without a verified claim when the rule is off', () => {
    const result = EvaluateServerExternalEmailVerification({
      Payload: { email: EMAIL }, UserHandling: { requireVerifiedEmail: false }, ProviderName: 'other',
    });
    expect(result.Allowed).toBe(true);
  });

  it('refuses a token marked as not verified even from a listed provider with the rule off', () => {
    const result = EvaluateServerExternalEmailVerification({
      Payload: { email: EMAIL, email_verified: false }, UserHandling: { requireVerifiedEmail: false, verifiedEmailOptionalProviders: ['listed'] },
      ProviderName: 'listed',
    });
    expect(result.Allowed).toBe(false);
  });

  it.each([null, '', '   '])('admits email_verified=%j when requireVerifiedEmail is off or omitted', (value) => {
    expect(EvaluateServerExternalEmailVerification({
      Payload: { email: EMAIL, email_verified: value }, UserHandling: undefined, ProviderName: 'other',
    }).Allowed).toBe(true);
    expect(EvaluateServerExternalEmailVerification({
      Payload: { email: EMAIL, email_verified: value }, UserHandling: { requireVerifiedEmail: false }, ProviderName: 'other',
    }).Allowed).toBe(true);
  });

  it.each([null, '', '   '])('refuses email_verified=%j when requireVerifiedEmail is true for an unlisted provider, and admits it for a listed provider', (value) => {
    expect(EvaluateServerExternalEmailVerification({
      Payload: { email: EMAIL, email_verified: value }, UserHandling: required, ProviderName: 'other',
    }).Allowed).toBe(false);
    expect(EvaluateServerExternalEmailVerification({
      Payload: { email: EMAIL, email_verified: value }, UserHandling: required, ProviderName: 'listed',
    }).Allowed).toBe(true);
  });

  it.each([null, ''])('admits email_verified: true with xms_edov=%j when requireVerifiedEmail is true', (value) => {
    const result = EvaluateServerExternalEmailVerification({
      Payload: { email: EMAIL, email_verified: true, xms_edov: value }, UserHandling: required, ProviderName: 'other',
    });
    expect(result.Allowed).toBe(true);
  });

  it.each([0, 'nope'])('still refuses invalid non-empty email_verified=%j even when requireVerifiedEmail is off and provider is listed', (value) => {
    const result = EvaluateServerExternalEmailVerification({
      Payload: { email: EMAIL, email_verified: value },
      UserHandling: { requireVerifiedEmail: false, verifiedEmailOptionalProviders: ['listed'] },
      ProviderName: 'listed',
    });
    expect(result.Allowed).toBe(false);
  });
});
