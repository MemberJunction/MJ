import { describe, expect, it, beforeEach } from 'vitest';
import {
  ClearPostLoginReturnUrl,
  ConsumePostLoginReturnUrl,
  POST_LOGIN_RETURN_URL_STORAGE_KEY,
  StashPostLoginReturnUrl,
  ValidateSafePostLoginReturnUrl,
} from './post-login-return-url';

describe('post-login-return-url', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('accepts valid same-origin notification deep links', () => {
    expect(ValidateSafePostLoginReturnUrl('/app/inbox?notification=abc-123')).toBe(
      '/app/inbox?notification=abc-123',
    );
    expect(ValidateSafePostLoginReturnUrl('/app/inbox?view=notifications')).toBe(
      '/app/inbox?view=notifications',
    );
  });

  it('rejects open-redirect and unsafe URLs', () => {
    expect(ValidateSafePostLoginReturnUrl('https://evil.example/app/inbox')).toBeNull();
    expect(ValidateSafePostLoginReturnUrl('//evil.example/app/inbox')).toBeNull();
    expect(ValidateSafePostLoginReturnUrl('/\\evil.example')).toBeNull();
    expect(ValidateSafePostLoginReturnUrl('/app/inbox\r\nLocation: https://evil.example')).toBeNull();
    expect(ValidateSafePostLoginReturnUrl('javascript:alert(1)')).toBeNull();
    expect(ValidateSafePostLoginReturnUrl('/oauth/callback?code=123')).toBeNull();
    expect(ValidateSafePostLoginReturnUrl('/')).toBeNull();
  });

  it('stashes and consumes once within TTL and drops expired entries', () => {
    const now = 1_700_000_000_000;
    const stashed = StashPostLoginReturnUrl('/app/inbox?notification=notif-42', undefined, now);
    expect(stashed).toBe('/app/inbox?notification=notif-42');
    expect(window.sessionStorage.getItem(POST_LOGIN_RETURN_URL_STORAGE_KEY)).toBeTruthy();

    // First consume returns URL and clears key
    expect(ConsumePostLoginReturnUrl(undefined, now + 60_000)).toBe('/app/inbox?notification=notif-42');
    expect(ConsumePostLoginReturnUrl(undefined, now + 60_000)).toBeNull();

    // Expired entry returns null
    StashPostLoginReturnUrl('/app/inbox?notification=notif-99', undefined, now);
    expect(ConsumePostLoginReturnUrl(undefined, now + 20 * 60_000)).toBeNull();

    // Explicit clear removes stashed URL
    StashPostLoginReturnUrl('/app/inbox?view=notifications', undefined, now);
    ClearPostLoginReturnUrl();
    expect(ConsumePostLoginReturnUrl(undefined, now + 1000)).toBeNull();
  });
});
