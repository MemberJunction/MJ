import { JwtHeader, SigningKeyCallback, JwtPayload } from 'jsonwebtoken';
import { configInfo } from '../config.js';
import { UserCache } from '@memberjunction/generic-database-provider';
import sql from 'mssql';
import { DatabaseProviderBase, LogError, LogStatus, Metadata, RoleInfo, UserInfo } from '@memberjunction/core';
import { NewUserBase } from './newUsers.js';
import { MJGlobal } from '@memberjunction/global';
import { MJUserEntity, MJUserEntityType } from '@memberjunction/core-entities';
import { AuthProviderFactory } from '@memberjunction/auth-providers';
import { initializeAuthProviders } from './initializeProviders.js';
import { DomainMatchesPattern } from './domainPattern.js';
import { IsInviteOnlyMode, ResolveEffectiveNewUserRoles } from './inviteOnlyPolicy.js';

export * from './APIKeyScopeAuth.js';
export * from './scopeLimitedPrincipal.js';
export * from './actingContextResolver.js';
export * from './AuthProviderEngine.js';
export * from './LoginScreenEngine.js';
export * from './AuthProviderCatalogRouter.js';
export * from './inviteOnlyPolicy.js';
export { InitializeAuthProviders, initializeAuthProviders, InitializeAuthProvidersFromMetadata, initializeAuthProvidersFromMetadata, RefreshAuthProviders, refreshAuthProviders, ValidateAuthProvidersRegistered, validateAuthProvidersRegistered } from './initializeProviders.js';

// This is a hard-coded forever constant due to internal migrations

class MissingAuthError extends Error {
  constructor() {
    super('No authentication providers configured. Please configure at least one auth provider in mj.config.cjs');
    this.name = 'MissingAuthError';
  }
}

const refreshUserCache = async () => {
  const startTime: number = Date.now();
  // UserCache is process-global in this phase, and so is the provider MJServer configures at
  // bootstrap — the callers below only hold a ConnectionPool, which they use purely as a
  // "the database is reachable" gate before asking for a refresh.
  const provider = Metadata.Provider as unknown as DatabaseProviderBase; // global-provider-ok: server auth path; runs under the server's single default provider
  await UserCache.Instance.Refresh(provider);
  const endTime: number = Date.now();
  const elapsed: number = endTime - startTime;

  // if elapsed time is less than the delay setting, wait for the additional time to achieve the full delay
  // the below also makes sure we never go more than a 30 second total delay
  const delay = configInfo.userHandling.updateCacheWhenNotFoundDelay
    ? configInfo.userHandling.updateCacheWhenNotFoundDelay < 30000
      ? configInfo.userHandling.updateCacheWhenNotFoundDelay
      : 30000
    : 0;
  if (elapsed < delay) await new Promise((resolve) => setTimeout(resolve, delay - elapsed));

  const finalTime: number = Date.now();
  const finalElapsed: number = finalTime - startTime;

  console.log(
    `   UserCache updated in ${elapsed}ms, total elapsed time of ${finalElapsed}ms including delay of ${delay}ms (if needed). Attempting to find the user again via recursive call`
  );
};

/**
 * Hard ceiling (30 s) on `updateCacheWhenNotFoundDelay` so a misconfigured host cannot stall
 * authentication requests indefinitely while throttling miss retries.
 */
const MAX_NOT_FOUND_DELAY_MS = 30000;

/**
 * Checks the database for a single user by e-mail before `VerifyUserRecord` provisions a new user,
 * instead of reloading the entire user cache via {@link refreshUserCache}. Uses `IgnoreRecentMiss`
 * because the caller creates the user if nothing is found, and honours `updateCacheWhenNotFoundDelay`
 * up to {@link MAX_NOT_FOUND_DELAY_MS}.
 */
const findUserBeforeProvisioning = async (email: string): Promise<void> => {
  const startTime = Date.now();
  await UserCache.Instance.FindUser({ Email: email }, { IgnoreRecentMiss: true });
  const configured = configInfo.userHandling.updateCacheWhenNotFoundDelay;
  const delay = configured ? Math.min(configured, MAX_NOT_FOUND_DELAY_MS) : 0;
  const elapsed = Date.now() - startTime;
  if (elapsed < delay) {
    await new Promise((resolve) => setTimeout(resolve, delay - elapsed));
  }
};

/**
 * Gets validation options for a specific issuer.
 * When multiple providers share the same issuer (e.g. two Auth0 apps on
 * the same domain with different audiences/client IDs), all unique audiences
 * are aggregated into an array. jwt.verify() natively accepts string | string[].
 */
export const GetValidationOptions = (issuer: string): { audience: string | string[]; jwksUri: string } | undefined => {
  const factory = AuthProviderFactory.Instance;
  const providers = factory.getAllByIssuer(issuer);

  if (providers.length === 0) {
    return undefined;
  }

  // Collect unique audiences from all providers matching this issuer
  const audiences = [...new Set(providers.map(p => p.audience))];

  return {
    audience: audiences.length === 1 ? audiences[0] : audiences,
    jwksUri: providers[0].jwksUri  // Same issuer = same JWKS endpoint
  };
};

/** @deprecated Use {@link GetValidationOptions}. */
export const getValidationOptions = GetValidationOptions;

/**
 * Backward compatible validationOptions object
 * @deprecated Use getValidationOptions() or AuthProviderRegistry instead
 */
export const validationOptions: Record<string, { audience: string | string[]; jwksUri: string }> = new Proxy({}, {
  get: (target, prop: string) => {
    return GetValidationOptions(prop);
  },
  has: (target, prop: string) => {
    return GetValidationOptions(prop) !== undefined;
  },
  ownKeys: () => {
    const factory = AuthProviderFactory.Instance;
    return factory.getAllProviders().map(p => p.issuer);
  }
});

export class UserPayload {
  aio?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  aud?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  exp?: number;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  iat?: number;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  iss?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  name?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  nbf?: number;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  nonce?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  oid?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  preferred_username?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  rh?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  sub?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  tid?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  uti?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  ver?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  email?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  given_name?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  family_name?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  [key: string]: unknown; // Allow additional claims
}

/**
 * Gets signing keys for JWT validation
 */
export const GetSigningKeys = (issuer: string) => (header: JwtHeader, cb: SigningKeyCallback) => {
  const factory = AuthProviderFactory.Instance;
  
  // Initialize providers if not already done
  if (!factory.hasProviders()) {
    initializeAuthProviders();
  }

  const provider = factory.getByIssuer(issuer);
  
  if (!provider) {
    // Check if we have any providers at all
    if (!factory.hasProviders()) {
      throw new MissingAuthError();
    }
    throw new Error(`No authentication provider found for issuer: ${issuer}`);
  }

  provider.getSigningKey(header, cb);
};

/** @deprecated Use {@link GetSigningKeys}. */
export const getSigningKeys = GetSigningKeys;

/**
 * Extracts user information from JWT payload using the appropriate provider
 */
export const ExtractUserInfoFromPayload = (payload: JwtPayload): {
  email?: string;
  firstName?: string;
  lastName?: string;
  fullName?: string;
  preferredUsername?: string;
  /** The provider's stable account ID; see `IAuthProvider.ExtractSubject`. Unset without a known provider. */
  subject?: string;
  /** The configured provider's name; unset without a known provider. */
  providerName?: string;
} => {
  const factory = AuthProviderFactory.Instance;
  const issuer = payload.iss;
  
  if (!issuer) {
    // Fallback to default extraction
    const preferredUsername = payload.preferred_username as string | undefined;
    return {
      email: payload.email as string | undefined || preferredUsername,
      firstName: payload.given_name as string | undefined,
      lastName: payload.family_name as string | undefined,
      fullName: payload.name as string | undefined,
      preferredUsername
    };
  }

  const provider = factory.getByIssuer(issuer);
  
  if (!provider) {
    // Fallback to default extraction
    const fullName = payload.name as string | undefined;
    const preferredUsername = payload.preferred_username as string | undefined;
    return {
      email: payload.email as string | undefined || preferredUsername,
      firstName: payload.given_name as string | undefined || fullName?.split(' ')[0],
      lastName: payload.family_name as string | undefined || fullName?.split(' ')[1] || fullName?.split(' ')[0],
      fullName,
      preferredUsername
    };
  }

  return { ...provider.extractUserInfo(payload), subject: provider.ExtractSubject?.(payload), providerName: provider.name };
};

/** @deprecated Use {@link ExtractUserInfoFromPayload}. */
export const extractUserInfoFromPayload = ExtractUserInfoFromPayload;

export const GetSystemUser = async (dataSource?: sql.ConnectionPool, attemptCacheUpdateIfNeeded: boolean = true): Promise<UserInfo> => {
  const systemUser = UserCache.Instance.GetSystemUser();
  if (!systemUser) {
    if (dataSource && attemptCacheUpdateIfNeeded) {
      console.warn(`System user not found in cache. Updating cache in attempt to find the user...`);

      await refreshUserCache();
      return GetSystemUser(dataSource, false); // try one more time but do not update cache next time if not found
    }
    throw new Error(`System user ID '${UserCache.Instance.SYSTEM_USER_ID}' not found in database`);
  }
  return systemUser;
};

/** @deprecated Use {@link GetSystemUser}. */
export const getSystemUser = GetSystemUser;

/**
 * Resolves a cached or database-backed `UserInfo` by ID for server routes (such as `/media/:fileId`
 * permission re-checks) without requiring callers to import `UserCache` directly.
 */
export const GetUserByID = async (userId: string): Promise<UserInfo | undefined> => {
  const cached = UserCache.Instance.UserByID(userId);
  if (cached) {
    return cached;
  }
  if (typeof UserCache.Instance.FindUser === 'function') {
    return await UserCache.Instance.FindUser({ ID: userId });
  }
  return undefined;
};

/**
 * Extracts the lowercased domain portion of an email address.
 *
 * @returns the domain, or an empty string when the value is not an email address (e.g. an IdP that
 *          issues a bare username). Callers MUST treat an empty result as "cannot be authorized"
 *          rather than as a wildcard.
 */
const extractEmailDomain = (email: string): string => {
  const parts = email.split('@');
  // Reject anything that isn't exactly local@domain — a value with 0 or 2+ '@' is not an address we
  // can make a trust decision about.
  if (parts.length !== 2) return '';
  return parts[1].toLowerCase().trim();
};

/**
 * Tests a domain against `userHandling.newUserAuthorizedDomains`, honoring `*` wildcards.
 *
 * Note that a pattern is matched in full, so `*.example.com` matches `mail.example.com` but NOT
 * `example.com` — list both if you need both.
 */
const isDomainAuthorized = (domain: string): boolean =>
  configInfo.userHandling.newUserAuthorizedDomains.some((pattern) => DomainMatchesPattern(domain, pattern));

/** Cached users whose email matches, case-insensitively and trimmed. */
const findCachedByEmail = (email: string): readonly UserInfo[] => {
  const cacheInstance = UserCache.Instance;
  if (cacheInstance && typeof cacheInstance.UsersByEmail === 'function') {
    for (const blankId of cacheInstance.BlankEmailUserIDs) {
      console.error(`SYSTEM METADATA ISSUE: User ${blankId} has no email address`);
    }
    return cacheInstance.UsersByEmail(email);
  }
  // Fallback for unit-test mocks that stub only UserCache.Users / UserCache.Instance.Users
  const fallbackUsers = cacheInstance?.Users ?? UserCache.Users ?? [];
  const normalizedTarget = email.trim().toLowerCase();
  const mutableMatches: UserInfo[] = [];
  for (const candidate of fallbackUsers) {
    if (!candidate.Email || candidate.Email.trim() === '') {
      // DB requires non-null, but a blank string is possible in theory
      console.error(`SYSTEM METADATA ISSUE: User ${candidate.ID} has no email address`);
      continue;
    }
    if (candidate.Email.trim().toLowerCase() === normalizedTarget) {
      mutableMatches.push(candidate);
    }
  }
  return mutableMatches;
};

const countEmailMatches = (email: string): number => findCachedByEmail(email).length;

/**
 * Several User records share this email, and an email alone cannot say which one the login
 * belongs to. Picking one (the lowest ID, as this path used to) is an unproven link between a
 * verified identity and someone's data, so the login is refused until an operator merges the
 * records. A login already bound to its provider account never reaches here; see
 * `loginIdentityBinding.ts`.
 */
const refuseAmbiguousLogin = (email: string, totalCount?: number): undefined => {
  const matches = findCachedByEmail(email);
  const count = Math.max(matches.length, totalCount ?? 0);
  LogError(
    `AMBIGUOUS LOGIN REFUSED: ${count} User records share the email '${email}' ` +
      `(case-insensitively): ${matches.map((u) => `${u.ID} (${u.Email})`).join(', ')}. ` +
      `The login is refused until the duplicates are merged. Find every affected user ` +
      `with: SELECT LOWER(Email), COUNT(*) FROM __mj.[User] GROUP BY LOWER(Email) HAVING COUNT(*) > 1`
  );
  return undefined;
};

/**
 * Resolves a verified identity to an MJ `UserInfo`, optionally auto-provisioning a new user.
 *
 * @param requestDomain the hostname parsed from the request's `Origin` header. **Not used for any
 *        authorization decision** — it is spoofable on non-browser requests, and new-user domain
 *        authorization runs against the verified JWT's email domain instead. Retained for audit
 *        logging and for the recursive retry call.
 */
export const VerifyUserRecord = async (
  email?: string,
  firstName?: string,
  lastName?: string,
  requestDomain?: string,
  dataSource?: sql.ConnectionPool,
  attemptCacheUpdateIfNeeded: boolean = true,
  checkDatabaseDuplicates: boolean = true
): Promise<UserInfo | undefined> => {
  if (!email) return undefined;

  // Collect ALL matches rather than taking .find()'s first hit. Two User rows can share an email
  // case-insensitively (see the duplicate-provisioning path below), and .find() then resolved to
  // whichever row happened to sit earlier in UserCache.Instance.Users — i.e. database row order.
  // That order changes when the cache is rebuilt, so an MJAPI restart silently moved a user onto a
  // different record. Observed in production 2026-09-15.
  if (countEmailMatches(email) > 1) {
    return refuseAmbiguousLogin(email);
  }

  // Nothing cached: ask FindUser, which reads the database for a user this process has not loaded
  // yet (created seconds ago on another server) instead of treating them as nonexistent. Then,
  // when requested (e.g., before creating a new identity binding), verify the database count as
  // well: a second row with the same email may exist in the database even when one row was already
  // cached (e.g. created on another server since the last refresh).
  let user = findCachedByEmail(email)[0] ?? (await UserCache.Instance.FindUser({ Email: email }));
  if (user) {
    const cacheInstance = UserCache.Instance;
    const totalMatches =
      checkDatabaseDuplicates && typeof cacheInstance?.CountUsersByEmail === 'function'
        ? await cacheInstance.CountUsersByEmail(email)
        : countEmailMatches(email);
    if (Math.max(countEmailMatches(email), totalMatches) > 1) {
      return refuseAmbiguousLogin(email, totalMatches);
    }
  }

  if (!user) {
    // REFRESH THE CACHE BEFORE PROVISIONING. This block used to sit AFTER the auto-create below,
    // gated on `!user`, so it could only ever run when creation had already failed or was not
    // attempted. That made it dead code in the exact case it exists to handle: a user who IS in the
    // database but is NOT yet in this process's UserCache. Users provisioned out of band (an admin,
    // an invite, a direct insert) are absent from the cache until it is rebuilt, so the lookup above
    // missed and auto-create minted a SECOND record for someone who already had one — which is how
    // the duplicate emails that Fix 1 above has to tolerate get created in the first place.
    // Observed in production: three users created 2026-09-14 18:18, a duplicate for one of them
    // created 2026-09-15 01:38 on that user's next sign-in.
    //
    // The recursive call passes attemptCacheUpdateIfNeeded=false, so the second pass skips straight
    // to auto-create if the refreshed cache still has no match. Auto-provisioning of genuinely new
    // users is therefore unchanged — it just no longer runs before we have looked properly.
    if (configInfo.userHandling.updateCacheWhenNotFound && dataSource && attemptCacheUpdateIfNeeded) {
      LogStatus(`User ${email} not found in cache. Checking database for user...`);

      await findUserBeforeProvisioning(email);

      return VerifyUserRecord(email, firstName, lastName, requestDomain, dataSource, false);
    }

    if (IsInviteOnlyMode(configInfo.userHandling)) {
      console.warn(`Invite-only mode: refusing sign-in for uninvited user '${email}' (auto-provisioning disabled).`);
      return undefined;
    }

    // NOTE: `requestDomain` (parsed from the spoofable `Origin` header) is deliberately NOT part of
    // this condition. It was previously required here, which meant a non-browser client sending no
    // Origin could never auto-provision while an attacker simply forged one — it gated entry without
    // authorizing anything. Authorization happens below, against the verified identity's email domain.
    if (configInfo.userHandling.autoCreateNewUsers && firstName && lastName) {
      // SECURITY: authorize against the EMAIL DOMAIN of the cryptographically-verified identity,
      // NOT the request `Origin` header. Origin is trivially spoofable on non-browser / bearer-token
      // requests, so gating on it let a holder of any valid IdP token auto-provision an account under
      // an authorized domain by sending a forged Origin. The email comes from the verified JWT.
      const emailDomain: string = extractEmailDomain(email);
      let passesDomainCheck: boolean =
        configInfo.userHandling.newUserLimitedToAuthorizedDomains ===
        false; /*in this first condition, we are set up to NOT care about domain */
      if (!passesDomainCheck) {
        passesDomainCheck = emailDomain.length > 0 && isDomainAuthorized(emailDomain);
      }

      if (passesDomainCheck) {
        // we have a domain from the request that matches one of the domains provided by the configuration, so we will create a new user
        console.warn(`User ${email} not found in cache. Attempting to create a new user...`);
        const newUserCreator: NewUserBase = MJGlobal.Instance.ClassFactory.CreateInstance<NewUserBase>(NewUserBase); // this will create the object that handles creating the new user for us
        const newUser: MJUserEntity | null = await newUserCreator.createNewUser(firstName, lastName, email);
        if (newUser) {
          // new user worked! we already have the stuff we need for the cache, so no need to go to the DB now, just create a new UserInfo object and use the return value from the createNewUser method
          // to init it, including passing in the role list for the user.
          const md: Metadata = new Metadata(); // global-provider-ok: JWT validation + role lookup runs BEFORE AppContext.providers is built — no per-request provider yet

          const initData: MJUserEntityType & { UserRoles: { UserID: string; Role: string; RoleID: string }[] } = newUser.GetAll();

          initData.UserRoles = ResolveEffectiveNewUserRoles(configInfo.userHandling).map((role) => {
            const roleInfo: RoleInfo | undefined = md.Roles.find((r) => r.Name === role);
            const roleID: string = roleInfo ? roleInfo.ID : '';

            return { UserID: initData.ID, Role: role, RoleID: roleID };
          });

          user = new UserInfo(Metadata.Provider, initData); // global-provider-ok: same JWT-validation context — no per-request provider yet
          if (UserCache.Instance && typeof UserCache.Instance.AddOrUpdateUser === 'function') {
            UserCache.Instance.AddOrUpdateUser(user);
          } else {
            (UserCache.Instance?.Users ?? UserCache.Users)?.push(user);
          }
          console.warn(`   >>> New user ${email} created successfully!`);
        }
      } else if (emailDomain.length === 0) {
        // The verified identity carries no email domain at all — typically an IdP that issues a bare
        // `preferred_username` with no `email` claim. There is nothing to match against, so the gate
        // denies rather than falling back to anything spoofable.
        console.warn(
          `User ${email} not found in cache and will NOT be auto-created: the verified identity has no email domain (no '@'), so it cannot be matched against newUserAuthorizedDomains. This usually means the identity provider issues a username rather than an email address — configure it to emit an 'email' claim, or set newUserLimitedToAuthorizedDomains to false to disable domain checking.`
        );
      } else {
        console.warn(
          `User ${email} not found in cache. Email domain '${emailDomain}' does not match any of the domains in the newUserAuthorizedDomains setting. NOTE: this check is against the EMAIL DOMAIN of the verified identity, NOT the browser Origin — if newUserAuthorizedDomains lists frontend hostnames (e.g. 'app.example.com'), replace them with email domains (e.g. 'example.com'). To ignore domain, make sure you set the newUserLimitedToAuthorizedDomains setting to false. In this case we are NOT creating a new user.`
        );
      }
    }

  }

  return user;
};

/** @deprecated Use {@link VerifyUserRecord}. */
export const verifyUserRecord = VerifyUserRecord;

// Initialize providers on module load
initializeAuthProviders();