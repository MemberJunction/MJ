/**
 * @fileoverview Types for the MemberJunction magic-link feature.
 * @module @memberjunction/server/auth/magicLink
 */
import type { MJMagicLinkInviteEntity } from '@memberjunction/core-entities';

/**
 * One unit of scope a magic-link session holds. The union of these across all links
 * a session has redeemed is the anonymous-session authorization boundary (enforced
 * server-side against the claims, never via roles on the shared Anonymous principal).
 */
export interface MagicLinkScopeEntry {
  /** The invite that granted this scope entry. */
  inviteId: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  /** The Application this entry grants access to. */
  appId: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  /** The role name this entry carries (email/app-session links). */
  role?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
  /** For resource-share/embed links: the shared resource's type + id. */
  resourceType?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
  resourceId?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
}

/**
 * Claims carried by a MJ-issued magic-link session JWT.
 * Identity claims (email/given_name/family_name) follow standard OIDC so the
 * existing provider extraction works; the `mj_*` claims describe the scope.
 */
export interface MagicLinkJWTClaims {
  /** Issuer — MJ's public URL; resolves to the registered `magic-link` auth provider. */
  iss: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** Audience — the configured magic-link audience (default `mj-magic-link`). */
  aud: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** Subject — `magic-link|<inviteId>`. */
  sub: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** Issued-at (epoch seconds). */
  iat: number;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** Expiry (epoch seconds). */
  exp: number;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  email: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  given_name?: string;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  family_name?: string;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  name?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** The single Application this session is scoped to. */
  mj_app_id: string;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  /** The restricted role name assigned to this user (informational; enforcement is server-side via the role's entity permissions). */
  mj_role: string;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  /** UserID of the internal user who issued the invite (attribution/audit). Absent on links whose inviter could not be resolved. */
  mj_invited_by?: string;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  /**
   * Per-session scope UNION (Phase 4+). Each entry is one redeemed link's grant.
   * The server enforces anonymous sessions against THIS set (not the user's role
   * set), which is why two anon visitors sharing the Anonymous principal can hold
   * different scopes without accretion. For email sessions the singular mj_app_id/
   * mj_role remain authoritative; this carries the union when links are stacked.
   */
  mj_scopes?: MagicLinkScopeEntry[];  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  /** True when this session resolves to the shared Anonymous principal (claims-based enforcement). */
  mj_anon?: boolean;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  /** Opaque per-session id — correlates one anonymous session's activity across audit rows without a real user. */
  mj_sid?: string;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  /**
   * When `mj_sid` was first minted (epoch seconds). Set on widget guest tokens and copied unchanged by every
   * refresh, so the server can refuse to renew a session past its hard end (`MAX_GUEST_SESSION_SECONDS`).
   */
  mj_sid_iat?: number;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  /**
   * Confirmation (RFC 7800 / RFC 9449): the RFC 7638 thumbprint of the key the widget registered at mint.
   * Refreshing a widget guest token requires a proof signed by that key, so a copied token cannot be renewed.
   */
  cnf?: { jkt: string };  // case-violation-ok-legacy-back-compat: the claim name is fixed by RFC 7800, part of the wire shape
  /**
   * Public web widget instance id (additive — set only for widget guest sessions
   * minted by WidgetSessionService). Binds the synthesized guest principal to one
   * widget instance so its pinned agent / guest role can be locked down. Absent on
   * ordinary magic-link sessions.
   */
  mj_widget_id?: string;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  /**
   * Host-asserted visitor email for a widget `host-identity` session (additive). The
   * authoritative `email`/`sub` still resolve the constrained shared Anonymous principal;
   * this carries WHO the host says the visitor is, for the agent to look up their account —
   * without granting that account's permissions. Absent on anonymous/ordinary sessions.
   */
  mj_host_email?: string;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  /**
   * Returning-visitor anchor for a widget guest session (additive, RV1). Carried so the VOICE path —
   * whose conversation is created server-side — can stamp the same Conversation.VisitorKey the text
   * path stamps client-side. Present only when the widget remembers returning visitors.
   */
  mj_visitor_key?: string;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  /** The prior conversation this visit chains from (RV2), for the voice path to stamp Conversation.LastConversationID. */
  mj_last_conversation_id?: string;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  /** Resolved polymorphic identity entity id (RV4), for the voice path to stamp the existing Conversation.LinkedEntityID / AIAgentSession.LinkedEntityID. */
  mj_linked_entity_id?: string;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  /** Resolved polymorphic identity record id (RV4), for the voice path to stamp the existing Conversation.LinkedRecordID / AIAgentSession.LinkedRecordID. */
  mj_linked_record_id?: string;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
  /** Marks the session as magic-link so the Explorer can confine the UI. */
  mj_magic_link: true;  // case-violation-ok-legacy-back-compat: snake_case mirrors an external payload — the remote spelling is the contract, not MJ convention
}

/**
 * Invite kinds `MagicLinkService.CreateInvite` and `MintAnonymousResourceInvite` can mint.
 */
export type MintableMagicLinkInviteKind = MJMagicLinkInviteEntity['Kind'];

/** Fields shared by every invite, whatever its identity mode. */
export interface CreateMagicLinkInviteBaseParams {
  /** The Application the invite grants access to. */
  ApplicationId: string;
  /** Restricted role to assign. Defaults to the configured `restrictedRoleName`. */
  RoleId?: string;
  /** Hours until the link expires. Defaults to config `defaultExpiresInHours`. */
  ExpiresInHours?: number;
  /** Maximum redemptions. Defaults to 1 (single-use). */
  MaxUses?: number;
  /** Optional given/family name to seed the provisioned user. */
  firstName?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
  lastName?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
  /**
   * Optional per-invite post-redemption redirect URL. Must match an explicit allowed frontend
   * origin (`magicLink.explorerUrl`, `magicLink.allowedRedirectOrigins`, or non-wildcard
   * `cors.allowedOrigins`; wildcard `'*'` is always rejected). Cryptographically bound to the
   * invite's token hash via RS256 so it cannot be tampered with or swapped across invites.
   */
  RedirectUrl?: string;
  /**
   * Optional relative redirect path template applied after redemption (for example
   * `/embed/{resourceType}/{resourceId}`). Validated as a relative path with no traversal.
   */
  RedirectPathTemplate?: string;
  /**
   * Allowed external framing origins (e.g. `['https://partner.example.com']`) persisted to
   * `MJ: Magic Link Invite Allowed Domains` and enforced via `Content-Security-Policy: frame-ancestors`
   * plus Origin/Referer checks. Required when `Kind` is `'anonymous-embed'`.
   */
  AllowedDomains?: string[];
  /**
   * When `false`, skips MJServer's default invite email delivery and returns `rawToken` +
   * `redemptionUrl` so the caller (e.g. a `BaseServerExtension`) can send its own branded message.
   * Defaults to `true` when a communication provider is configured. An anonymous invite is emailed
   * only when it carries a delivery `email`.
   */
  SendEmail?: boolean;
  /**
   * Invite kind. Defaults to `'app-session'`. `'resource-share'` and `'anonymous-embed'` scope the
   * session to the single resource named by `ResourceTypeID` + `ResourceID`.
   */
  Kind?: MintableMagicLinkInviteKind;
  /** For `'resource-share'` / `'anonymous-embed'`: the Resource Type of the shared resource. */
  ResourceTypeID?: string;
  /** For `'resource-share'` / `'anonymous-embed'`: the ID of the shared resource. */
  ResourceID?: string;
}

/** Parameters for minting an anonymous resource-share or anonymous-embed invite. */
export interface MintAnonymousResourceInviteParams {
  ApplicationId: string;
  ResourceTypeID: string;
  ResourceID: string;
  /** Invite kind — defaults to `'anonymous-embed'` when `AllowedDomains` is provided, else `'resource-share'`. */
  Kind?: Extract<MJMagicLinkInviteEntity['Kind'], 'resource-share' | 'anonymous-embed'>;
  /** Allowed external framing origins (required when `Kind` is `'anonymous-embed'`). */
  AllowedDomains?: string[];
  /** Optional relative redirect path template applied after redemption. */
  RedirectPathTemplate?: string;
  /** Optional explicit post-redemption redirect URL. */
  RedirectUrl?: string;
  RoleId?: string;
  ExpiresInHours?: number;
  MaxUses?: number;
  SendEmail?: boolean;
  /** Optional delivery address only; never binds identity. */
  email?: string;  // case-violation-ok-legacy-back-compat: same member as CreateAnonymousMagicLinkInviteParams
}

/** An invite that provisions (or links) a per-email user. The default identity mode. */
export interface CreateEmailMagicLinkInviteParams extends CreateMagicLinkInviteBaseParams {
  IdentityMode?: Extract<MJMagicLinkInviteEntity['IdentityMode'], 'email'>;
  /** Recipient email — becomes the provisioned user's email. */
  email: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
}

/**
 * An invite every redemption of which resolves to the shared Anonymous principal. The link itself
 * is the credential.
 */
export interface CreateAnonymousMagicLinkInviteParams extends CreateMagicLinkInviteBaseParams {
  IdentityMode: Extract<MJMagicLinkInviteEntity['IdentityMode'], 'anonymous'>;
  /**
   * Optional delivery address: stored on the invite and used to send the link (unless
   * `SendEmail` is `false`). It never binds identity — redemption still resolves the shared
   * Anonymous principal and never looks up or provisions a user by this address.
   */
  email?: string;  // case-violation-ok-legacy-back-compat: same member as the email-mode variant, which keeps its legacy name
}

/** Parameters for creating a magic-link invite (POST /magic-link/create, or in-process callers). */
export type CreateMagicLinkInviteParams = CreateEmailMagicLinkInviteParams | CreateAnonymousMagicLinkInviteParams;

/** Result of creating an invite. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface CreateMagicLinkInviteResult {
  success: boolean;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  inviteId?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** Full redemption URL to share. */
  redemptionUrl?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /**
   * The raw token, returned ONLY when no email provider is configured (so the
   * caller can deliver the link out of band). Never returned once email send
   * succeeds, and never persisted.
   */
  rawToken?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** Whether the invite email was dispatched. */
  emailSent?: boolean;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** ISO expiry timestamp. */
  expiresAt?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  error?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /**
   * Set when the request was rejected for authorization or validation reasons:
   * `forbidden` — caller may not issue invites; `invalid_role` — the requested
   * role is not grantable via magic-link; `invalid_redirect_url` — `RedirectUrl`
   * failed HTTP(S) or origin allowlist validation. Drives the HTTP status in the router.
   */
  errorCode?:
    | 'forbidden'
    | 'invalid_role'
    | 'invalid_redirect_url'
    | 'invalid_allowed_domain'
    | 'invalid_redirect_path_template';  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
}

/** Result of revoking or updating expiry on an existing invite. */
export interface ManageMagicLinkInviteResult {
  success: boolean;  // case-violation-ok-legacy-back-compat: matches MagicLink result wire conventions
  inviteId?: string;  // case-violation-ok-legacy-back-compat: matches MagicLink result wire conventions
  status?: MJMagicLinkInviteEntity['Status'];  // case-violation-ok-legacy-back-compat: matches MagicLink result wire conventions
  expiresAt?: string;  // case-violation-ok-legacy-back-compat: matches MagicLink result wire conventions
  error?: string;  // case-violation-ok-legacy-back-compat: matches MagicLink result wire conventions
  errorCode?: 'forbidden' | 'not_found' | 'invalid_state' | 'invalid_expiry' | 'server_error';  // case-violation-ok-legacy-back-compat: matches MagicLink result wire conventions
}

/** Why a redemption failed. */
export type RedeemErrorCode = 'not_found' | 'expired' | 'consumed' | 'revoked' | 'invalid' | 'domain_not_allowed' | 'provisioning_failed' | 'server_error';

/**
 * Per-request forensic context captured for the redemption audit trail
 * (`MJ: Magic Link Redemptions`). Sourced from the HTTP request at the router;
 * all fields optional because the API/JSON flow may omit them.
 */
export interface RedeemAuditContext {
  ipAddress?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
  userAgent?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
  origin?: string;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
  referer?: string;  // case-violation-ok-legacy-back-compat: optional, matches RedeemAuditContext HTTP header naming
  /** Short-lived HMAC-signed framing nonce embedded by GET /magic-link/redeem for same-origin iframe form POSTs. */
  embedFrameNonce?: string;  // case-violation-ok-legacy-back-compat: optional, matches RedeemAuditContext naming
}

/** Result of redeeming an invite. */
export interface RedeemMagicLinkResult {
  success: boolean;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** The minted session JWT (RS256). */
  token?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** ISO expiry of the session token. */
  expiresAt?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** The Application the session is scoped to. */
  applicationId?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** The Application's display name (used to deep-link the browser into that app). */
  applicationName?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** The Application's URL path slug (preferred for deep-linking; falls back to name). */
  applicationPath?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  /** Resolved relative redirect path from `RedirectPathTemplate` when configured on the invite. */
  redirectPath?: string;  // case-violation-ok-legacy-back-compat: matches RedeemMagicLinkResult wire shape
  /** Allowed external framing origins resolved from `MJ: Magic Link Invite Allowed Domains` for embeds. */
  allowedFrameDomains?: string[];  // case-violation-ok-legacy-back-compat: matches RedeemMagicLinkResult wire shape
  /** Invite kind of the redeemed invite. */
  kind?: MJMagicLinkInviteEntity['Kind'];  // case-violation-ok-legacy-back-compat: matches RedeemMagicLinkResult wire shape
  /** Resource type name for resource-share / anonymous-embed invites. */
  resourceType?: string;  // case-violation-ok-legacy-back-compat: matches RedeemMagicLinkResult wire shape
  /** Resource ID for resource-share / anonymous-embed invites. */
  resourceId?: string;  // case-violation-ok-legacy-back-compat: matches RedeemMagicLinkResult wire shape
  email?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  error?: string;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
  errorCode?: RedeemErrorCode;  // case-violation-ok-legacy-back-compat: the type crosses a serialization boundary (JSON / HTTP body), so this member name is part of a wire or on-disk shape
}
