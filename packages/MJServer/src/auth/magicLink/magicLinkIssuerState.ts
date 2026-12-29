/**
 * @fileoverview Config-free runtime state for MJ's built-in `magic-link` auth provider issuer.
 *
 * Kept separate from `MagicLinkRouter.ts` and `MagicLinkService.ts` so lightweight auth modules
 * (`tokenEmailScreen.ts`, `inviteOnlyPolicy.ts`, `context.ts`) and cross-package unit tests
 * (such as `@memberjunction/ai-mcp-server`) can query the registered magic-link issuer without
 * importing `config.ts` and triggering full database configuration validation at module load time.
 *
 * Backed by MJ's process-wide GlobalObjectStore so state remains consistent across ESM/CJS
 * boundaries and relative-path imports in tests.
 *
 * @module @memberjunction/server/auth/magicLink
 */

import { GetGlobalObjectStore } from '@memberjunction/global';
import { AuthProviderFactory } from '@memberjunction/auth-providers';

/** Canonical auth provider name & type for MJ-issued magic-link and widget guest JWTs. */
export const MAGIC_LINK_PROVIDER_NAME = 'magic-link';

/** GlobalObjectStore key where `MagicLinkService` records its active process-wide instance. */
export const ACTIVE_MAGIC_LINK_SERVICE_STORE_KEY = '___MJ_ACTIVE_MAGIC_LINK_SERVICE___';

const REGISTERED_MAGIC_LINK_ISSUER_STORE_KEY = '___MJ_REGISTERED_MAGIC_LINK_ISSUER___';

interface ActiveMagicLinkServiceShape {
  readonly PublicUrl?: string;
}

/**
 * Records (or clears) the canonical issuer URL registered for MJ's `magic-link` auth provider.
 * Called by `RegisterMagicLinkAuthProvider` during server startup.
 */
export function RegisterMagicLinkIssuer(issuer: string | undefined): void {
  const store = GetGlobalObjectStore();
  if (!store) {
    return;
  }
  if (typeof issuer === 'string' && issuer.trim().length > 0) {
    store[REGISTERED_MAGIC_LINK_ISSUER_STORE_KEY] = issuer;
  } else {
    delete store[REGISTERED_MAGIC_LINK_ISSUER_STORE_KEY];
  }
}

/**
 * Returns the canonical issuer URL registered for MJ's `magic-link` auth provider, or `undefined`
 * if the magic-link provider has not been registered.
 */
export function GetMagicLinkIssuer(): string | undefined {
  const store = GetGlobalObjectStore();
  const registered = store?.[REGISTERED_MAGIC_LINK_ISSUER_STORE_KEY];
  if (typeof registered === 'string' && registered.trim().length > 0) {
    return registered;
  }
  const active = store?.[ACTIVE_MAGIC_LINK_SERVICE_STORE_KEY] as ActiveMagicLinkServiceShape | undefined;
  if (typeof active?.PublicUrl === 'string' && active.PublicUrl.trim().length > 0) {
    return active.PublicUrl;
  }
  const provider = AuthProviderFactory.Instance.getAllProviders().find(
    (p) => p.name === MAGIC_LINK_PROVIDER_NAME
  );
  return provider?.issuer;
}

/** Test/reset helper to set or clear the recorded magic-link issuer. */
export function SetRegisteredMagicLinkIssuerForTesting(issuer: string | undefined): void {
  RegisterMagicLinkIssuer(issuer);
}
