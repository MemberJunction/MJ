export * from './types.js';
export {
  GenerateRawToken, generateRawToken,
  HashToken, hashToken,
  EvaluateInvite, evaluateInvite,
  BuildSessionClaims, buildSessionClaims,
  NormalizeEmbedAllowedDomain,
  ValidateAllowedEmbedDomains,
  DoesEmbedOriginMatchAllowedDomains,
  BuildEmbedFrameAncestorsCsp,
  ValidateRedirectPathTemplate,
  ResolveRedirectPathTemplate,
  MAGIC_LINK_TOKEN_PREFIX,
  type InviteEvaluationInput,
} from './magicLinkCore.js';
export { MagicLinkKeyManager } from './MagicLinkKeys.js';
export { MagicLinkService, MINTABLE_KINDS, ValidateInviteShape, IsMagicLinkRedirectUrlAllowed } from './MagicLinkService.js';
export {
  MAGIC_LINK_PROVIDER_NAME,
  GetMagicLinkIssuer,
  RegisterMagicLinkIssuer,
  SetRegisteredMagicLinkIssuerForTesting,
} from './magicLinkIssuerState.js';
export {
  CreateMagicLinkHandler, createMagicLinkHandler,
  CreateMagicLinkJwksRouter, createMagicLinkJwksRouter,
  RegisterMagicLinkAuthProvider, registerMagicLinkAuthProvider,
  MAGIC_LINK_MOUNT_PATH,
  MAGIC_LINK_JWKS_PATH,
} from './MagicLinkRouter.js';
