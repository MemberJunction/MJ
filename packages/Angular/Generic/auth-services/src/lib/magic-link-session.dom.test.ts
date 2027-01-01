import { describe, it, expect, beforeEach } from 'vitest';
import { GetMagicLinkSessionScope, MAGIC_LINK_TOKEN_STORAGE_KEY } from './magic-link-session';

describe('GetMagicLinkSessionScope', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('is null when the tab holds no magic-link token', () => {
    expect(GetMagicLinkSessionScope()).toBeNull();
  });

  it('is stable for one token and changes with a new token', () => {
    window.sessionStorage.setItem(MAGIC_LINK_TOKEN_STORAGE_KEY, 'header.first-visitor.signature');
    const first = GetMagicLinkSessionScope();
    expect(first).toMatch(/^[0-9a-f]{8}$/);
    expect(GetMagicLinkSessionScope()).toBe(first);

    window.sessionStorage.setItem(MAGIC_LINK_TOKEN_STORAGE_KEY, 'header.second-visitor.signature');
    expect(GetMagicLinkSessionScope()).not.toBe(first);
  });

  it('does not contain the token', () => {
    window.sessionStorage.setItem(MAGIC_LINK_TOKEN_STORAGE_KEY, 'header.first-visitor.signature');
    expect(GetMagicLinkSessionScope()).not.toContain('visitor');
  });
});
