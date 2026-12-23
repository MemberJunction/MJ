export { IAuthProvider } from './IAuthProvider.js';
export { BaseAuthProvider } from './BaseAuthProvider.js';
export { AuthProviderFactory } from './AuthProviderFactory.js';
export { TokenExpiredError } from './tokenExpiredError.js';
export { type IEnvironmentConfigurableProvider, IsEnvironmentConfigurable, isEnvironmentConfigurable } from './IEnvironmentConfigurableProvider.js';
export { MagicLinkProvider } from './providers/MagicLinkProvider.js';
export { LocalDevProvider } from './providers/LocalDevProvider.js';
export {
  HostIdentityProvider,
  type HostAssertionVerifyResult,
  type HostAssertionError,
} from './providers/HostIdentityProvider.js';

// Re-export types consumers commonly need alongside the auth providers
export type { AuthProviderConfig, AuthUserInfo } from '@memberjunction/core';

// Concrete auth providers. These are @RegisterClass plugins resolved by key at runtime, so
// they were reachable via the factory but not importable by name — leaving downstream
// consumers unable to subclass or reference them directly. MagicLinkProvider (above) was
// already exported; these are the remaining six, for parity.
export { Auth0Provider } from './providers/Auth0Provider.js';
export { CognitoProvider } from './providers/CognitoProvider.js';
export { GoogleProvider } from './providers/GoogleProvider.js';
export { MSALProvider } from './providers/MSALProvider.js';
export { OktaProvider } from './providers/OktaProvider.js';
export { WorkOSProvider } from './providers/WorkOSProvider.js';

// Identity directory & provisioning abstraction, factory, validation helpers, and built-in drivers.
export {
  PUBLIC_EMAIL_DOMAINS,
  ValidateOrganizationEmailDomain,
  type EmailDomainValidationResult,
} from './directory/EmailDomainValidation.js';
export {
  type IIdentityDirectoryProvider,
  type IEnvironmentConfigurableDirectoryProvider,
  type IdentityDirectoryCapabilities,
  type IdentityDirectoryProviderConfig,
  type IdentityDirectoryDomain,
  type IdentityDirectoryOrganization,
  type IdentityDirectoryMembership,
  type IdentityDirectoryErrorCode,
  type IdentityDomainState,
  type IdentityDirectoryResult,
  type EnsureExternalOrganizationInput,
  type AddIdentityDomainInput,
  type VerifyIdentityDomainInput,
  type RemoveIdentityDomainInput,
  type InviteIdentityUserInput,
  type IdentityInvitationResult,
  type ProvisionIdentityUserInput,
  type DeprovisionIdentityUserInput,
  IsEnvironmentConfigurableDirectoryProvider,
} from './directory/IIdentityDirectoryProvider.js';
export {
  BaseIdentityDirectoryProvider,
  MAX_DIRECTORY_PAGINATION_PAGES,
  TrimTrailingSlashes,
  TrimChar,
  ValidateHttpsBaseUrl,
  ValidateHostname,
  ValidateHttpsRedirectUrl,
  ValidatePathSegment,
  type DirectoryHttpRequestOptions,
  type DirectoryHttpResponse,
} from './directory/BaseIdentityDirectoryProvider.js';
export {
  OAuthTokenCache,
  type AcquiredOAuthToken,
} from './directory/OAuthTokenCache.js';
export { IdentityDirectoryProviderFactory } from './directory/IdentityDirectoryProviderFactory.js';
export { WorkOSDirectoryProvider } from './directory/providers/WorkOSDirectoryProvider.js';
export { Auth0DirectoryProvider } from './directory/providers/Auth0DirectoryProvider.js';
export { EntraDirectoryProvider } from './directory/providers/EntraDirectoryProvider.js';
export { GoogleWorkspaceDirectoryProvider } from './directory/providers/GoogleWorkspaceDirectoryProvider.js';
