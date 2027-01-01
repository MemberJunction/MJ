/**
 * @fileoverview Imperative shell for magic links: invite creation, redemption,
 * user provisioning, and session-token minting. The pure logic lives in
 * `magicLinkCore.ts`; this module wires it to the DB, key manager, and
 * communication engine.
 *
 * @module @memberjunction/server/auth/magicLink
 */

import {
  IsAnonymousUserIdentity,
  IsSystemUserIdentity,
  IsUniqueViolation,
  Metadata,
  RunView,
  UserInfo,
  LogError,
  LogStatus,
  type BaseEntityResult,
  type DatabaseProviderBase,
  type IMetadataProvider,
  type IRunViewProvider,
  type RoleInfo,
} from '@memberjunction/core';
import { EscapeSQLString, GetGlobalObjectStore, UUIDsEqual } from '@memberjunction/global';
import {
  MarkServerMintedCredential,
  type MJMagicLinkInviteEntity,
  type MJMagicLinkRedemptionEntity,
  type MJMagicLinkInviteApplicationEntity,
  type MJMagicLinkInviteRoleEntity,
  type MJMagicLinkInviteAllowedDomainEntity,
  type MJUserEntity,
  type MJUserRoleEntity,
  type MJUserApplicationEntity,
  type MJUserEntityType,
  type MJApplicationRoleEntity,
} from '@memberjunction/core-entities';
import { MarkServiceManagedInviteUpdate } from '@memberjunction/core-entities-server';
import { UserCache } from '@memberjunction/generic-database-provider';
import { ResolveConfiguredPrincipal } from '../principals.js';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import { Message } from '@memberjunction/communication-types';
import { configInfo, type MagicLinkConfig } from '../../config.js';
import { IsLostInsertRaceError } from '../../generic/uniqueConstraint.js';
import { CreateIsolatedProvider } from '../../isolatedProvider.js';
import { MagicLinkKeyManager } from './MagicLinkKeys.js';
import {
  GenerateRawToken,
  GenerateSessionId,
  HashToken,
  EvaluateInvite,
  BuildSessionClaims,
  BuildConsumeInvitePostgresSQL,
  CanIssueInvites,
  IsRoleGrantable,
  ValidateAllowedEmbedDomains,
  DoesEmbedOriginMatchAllowedDomains,
  BuildEmbedFrameAncestorsCsp,
  ValidateRedirectPathTemplate,
  ResolveRedirectPathTemplate,
  MAGIC_LINK_TOKEN_PREFIX,
} from './magicLinkCore.js';
import type {
  IServerExtensionMagicLinkService,
  ServerExtensionMintAnonymousResourceInviteParams,
} from '@memberjunction/server-extensions-core';
import type {
  CreateMagicLinkInviteParams,
  MintableMagicLinkInviteKind,
  MintAnonymousResourceInviteParams,
  CreateMagicLinkInviteResult,
  ManageMagicLinkInviteResult,
  MagicLinkJWTClaims,
  RedeemMagicLinkResult,
  RedeemAuditContext,
} from './types.js';

const INVITE_ENTITY = 'MJ: Magic Link Invites';
const INVITE_ALLOWED_DOMAIN_ENTITY = 'MJ: Magic Link Invite Allowed Domains';
const REDEMPTION_ENTITY = 'MJ: Magic Link Redemptions';
/** Shared Anonymous principal — seeded by the Phase-4 migration; must match that UUID. */
export const ANONYMOUS_USER_ID = '273910DF-28F1-45C1-A8F8-6E9AD8E5F008';

/**
 * Resolves the shared Anonymous principal's email from `UserCache` so anonymous guest session JWTs
 * are always signed for the shared Anonymous principal — never a caller-supplied email.
 */
export function ResolveAnonymousPrincipalEmail(): string | null {
  const anon = UserCache.Instance?.Users?.find((u) => UUIDsEqual(u.ID, ANONYMOUS_USER_ID));
  const email = anon?.Email?.trim();
  return email ? email : null;
}

/** Outcome of the atomic single-use consume — see {@link MagicLinkService.consumeInvite}. */
type ConsumeOutcome = 'won' | 'lost' | 'failed';

/**
 * The SQL Server guarded single-use procedure (migration V202609291627__v6.2.x__MagicLink_Consume_Invite_Sproc).
 * A procedure, not raw DML, because on SQL Server MJ grants its runtime roles EXECUTE on procedures
 * and SELECT on views — never DML on base tables — so on any host whose MJAPI login is not db_owner
 * a raw UPDATE is refused (#4753). Ownership chaining lets the procedure update the table on the
 * caller's behalf. PostgreSQL has no counterpart function; see {@link BuildConsumeInvitePostgresSQL}.
 */
const CONSUME_INVITE_PROC = 'spConsumeMagicLinkInvite';

/** MagicLinkInvite base table (core schema) — the PostgreSQL consume updates it directly. */
const INVITE_TABLE = 'MagicLinkInvite';

/** Result of looking up the invitee before opening a redemption transaction. */
type InviteeLookup =
  | { Kind: 'anonymous' }
  | { Kind: 'existing'; User: UserInfo }
  | { Kind: 'new' };

/** Outcome of provisioning a redeeming user. */
interface ProvisionResult {
  success: boolean;
  /** The provisioned/linked user's ID — used for the redemption audit row. */
  userId?: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  error?: string;
  /**
   * True when provisioning lost a race with a concurrent redemption inserting the same row (the new
   * user, or an existing user's role or application assignment): a unique-key violation, or the
   * database choosing this insert as a deadlock victim.
   */
  lostInsertRace?: boolean;
  /**
   * Set when provisioning created a new user. The cache push waits for the commit: a user the
   * transaction later rolled back must never be seeded into the cache.
   */
  createdUser?: { Entity: MJUserEntity; Role: RoleInfo };
}

/**
 * How the transactional part of a redemption went. From {@link MagicLinkService.provisionThenConsume},
 * `'ok'` means ready to commit; from `provisionAndConsume` it means committed, and `'failed'` means
 * the transaction was rolled back (or its commit failed) before the caller sees it.
 */
/** What {@link MagicLinkService.ensureRoleAndApp} did. `LostInsertRace`: a concurrent redemption inserted the same assignment first. */
interface AssignmentOutcome {
  Ok: boolean;
  LostInsertRace: boolean;
}

type RedeemTransactionOutcome =
  | { Kind: 'ok'; Provision: ProvisionResult }
  | { Kind: 'failed'; Result: RedeemMagicLinkResult; LostInsertRace?: boolean };

/**
 * Validates that a candidate `redirectUrl` is a well-formed `http:` or `https:` URL whose
 * origin matches at least one concrete normalized entry in `allowedOrigins`.
 * Wildcard `'*'` entries are explicitly ignored/rejected so session tokens can never be
 * redirected to unvalidated origins.
 */
export function IsMagicLinkRedirectUrlAllowed(redirectUrl: string, allowedOrigins: readonly string[]): boolean {
  const trimmed = redirectUrl.trim();
  if (!trimmed) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const normalizedTargetOrigin = parsed.origin.toLowerCase();
  for (const rawAllowed of allowedOrigins) {
    const candidate = (rawAllowed ?? '').trim();
    if (!candidate || candidate === '*') {
      continue;
    }
    try {
      const allowedUrl = new URL(candidate);
      if (allowedUrl.origin.toLowerCase() === normalizedTargetOrigin) {
        return true;
      }
    } catch {
      if (candidate.replace(/\/$/, '').toLowerCase() === normalizedTargetOrigin) {
        return true;
      }
    }
  }
  return false;
}

/** The invite columns {@link ValidateInviteShape} resolves from create parameters. */
export interface InviteShape {
  Ok: true;
  Email: string | null;
  IdentityMode: MJMagicLinkInviteEntity['IdentityMode'];
  Kind: MJMagicLinkInviteEntity['Kind'];
  ResourceTypeID: string | null;
  ResourceID: string | null;
  AllowedDomains?: string[];
  RedirectPathTemplate?: string | null;
}

/** Why {@link ValidateInviteShape} refused a request. */
export interface InviteShapeError {
  Ok: false;
  Error: string;
  ErrorCode?: 'invalid_allowed_domain' | 'invalid_redirect_path_template';
}

/** Kinds `CreateInvite` and `MintAnonymousResourceInvite` mint, including `anonymous-embed`. */
export const MINTABLE_KINDS: readonly MintableMagicLinkInviteKind[] = ['app-session', 'resource-share', 'anonymous-embed'];

/**
 * Checks the identity-mode, kind, resource, allowed-domain, and redirect-template fields of an
 * invite request and resolves the column values to write. Pure: reads only `params`.
 *
 * - `email` mode (the default) requires an email, which becomes the redeeming user's identity.
 * - `anonymous` mode takes an optional email as a delivery address only: it is stored on the
 *   invite and used to send the link, but redemption never reads it, so it binds no identity.
 * - `resource-share` requires both `ResourceTypeID` and `ResourceID`; `app-session` refuses them.
 * - `anonymous-embed` requires `IdentityMode='anonymous'`, both `ResourceTypeID` and `ResourceID`,
 *   and at least one valid origin in `AllowedDomains`.
 */
export function ValidateInviteShape(params: CreateMagicLinkInviteParams): InviteShape | InviteShapeError {
  const identityMode = params.IdentityMode ?? 'email';
  if (identityMode !== 'email' && identityMode !== 'anonymous') {
    return { Ok: false, Error: `IdentityMode '${String(identityMode)}' is not supported.` };
  }
  const email = params.email?.trim() ? params.email.trim() : null;
  if (identityMode === 'email' && !email) {
    return { Ok: false, Error: 'An email-mode invite requires an email address.' };
  }
  const kind = params.Kind ?? 'app-session';
  if (!MINTABLE_KINDS.includes(kind)) {
    return { Ok: false, Error: `Invite kind '${String(kind)}' cannot be minted through MagicLinkService.` };
  }
  if (kind === 'anonymous-embed' && identityMode !== 'anonymous') {
    return { Ok: false, Error: "An 'anonymous-embed' invite requires IdentityMode='anonymous'." };
  }

  const resourceTypeId = params.ResourceTypeID?.trim() ? params.ResourceTypeID.trim() : null;
  const resourceId = params.ResourceID?.trim() ? params.ResourceID.trim() : null;
  const requiresResource = kind === 'resource-share' || kind === 'anonymous-embed';
  if (requiresResource && (!resourceTypeId || !resourceId)) {
    return { Ok: false, Error: `A '${kind}' invite requires both ResourceTypeID and ResourceID.` };
  }
  if (!requiresResource && (resourceTypeId || resourceId)) {
    return { Ok: false, Error: "ResourceTypeID and ResourceID are only valid on 'resource-share' or 'anonymous-embed' invites." };
  }

  const templateCheck = ValidateRedirectPathTemplate(params.RedirectPathTemplate);
  if ('Error' in templateCheck) {
    return { Ok: false, Error: templateCheck.Error, ErrorCode: 'invalid_redirect_path_template' };
  }

  let validatedDomains: string[] | undefined;
  if (kind === 'anonymous-embed' || (params.AllowedDomains && params.AllowedDomains.length > 0)) {
    const domainCheck = ValidateAllowedEmbedDomains(params.AllowedDomains);
    if ('Error' in domainCheck) {
      return { Ok: false, Error: domainCheck.Error, ErrorCode: 'invalid_allowed_domain' };
    }
    validatedDomains = domainCheck.Domains;
  }

  const shape: InviteShape = {
    Ok: true,
    Email: email,
    IdentityMode: identityMode,
    Kind: kind,
    ResourceTypeID: resourceTypeId,
    ResourceID: resourceId,
  };
  if (validatedDomains !== undefined) {
    shape.AllowedDomains = validatedDomains;
  }
  if (params.RedirectPathTemplate !== undefined) {
    shape.RedirectPathTemplate = templateCheck.Template;
  }
  return shape;
}

/**
 * What redemption does about an application's role rows: `open` (no rows — grant nothing, the app
 * stays open to everyone), `already-granted` (the role has a row), or `grant` (an allowlist that
 * lacks the role — add it). Pure.
 */
export function DecideAppAccessGrant(
  applicationRoles: ReadonlyArray<{ RoleID: string }>,
  roleId: string,
): 'open' | 'already-granted' | 'grant' {
  if (applicationRoles.length === 0) {
    return 'open';
  }
  return applicationRoles.some((r) => UUIDsEqual(r.RoleID, roleId)) ? 'already-granted' : 'grant';
}

/**
 * Magic-link service. One instance per server, constructed with the resolved
 * public URL and the validated config. Implements {@link IServerExtensionMagicLinkService}
 * so `BaseServerExtension` implementations can mint, revoke, extend, and verify invites
 * via `context.services.GetMagicLinkService?.()`.
 */
export class MagicLinkService implements IServerExtensionMagicLinkService {
  private static readonly _activeInstanceStoreKey = '___MJ_ACTIVE_MAGIC_LINK_SERVICE___';

  /** Returns the active process-wide MagicLinkService registered at server boot, or null if not initialized. */
  public static GetActiveInstance(): MagicLinkService | null {
    const store = GetGlobalObjectStore();
    return (store[MagicLinkService._activeInstanceStoreKey] as MagicLinkService | undefined) ?? null;
  }

  /** Registers (or clears) the active process-wide MagicLinkService instance. */
  public static SetActiveInstance(instance: MagicLinkService | null): void {
    const store = GetGlobalObjectStore();
    if (instance) {
      store[MagicLinkService._activeInstanceStoreKey] = instance;
    } else {
      delete store[MagicLinkService._activeInstanceStoreKey];
    }
  }

  constructor(
    private readonly publicUrl: string,
    private readonly config: MagicLinkConfig,
  ) {
    if (!MagicLinkService.GetActiveInstance()) {
      MagicLinkService.SetActiveInstance(this);
    }
  }

  /** Configured canonical public URL / issuer for Magic Link session JWTs. */
  public get PublicUrl(): string {
    return this.publicUrl;
  }

  /**
   * Mints an anonymous `resource-share` Magic Link invite after an internal server operation
   * has already verified resource-level sharing permission (e.g. `ArtifactPermissionEngine.CanShare`).
   * Refuses any non-`resource-share` or non-`anonymous` invite shape.
   */
  public async CreateResourceShareInvite(
    params: CreateMagicLinkInviteParams,
    actingUser: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<CreateMagicLinkInviteResult> {
    if (params.Kind !== 'resource-share' || params.IdentityMode !== 'anonymous') {
      return {
        success: false,
        error: "CreateResourceShareInvite only permits Kind='resource-share' with IdentityMode='anonymous'.",
      };
    }
    const md = provider ?? Metadata.Provider;
    const rt = params.ResourceTypeID
      ? md.EntityByName('MJ: Resource Types')
      : undefined;
    let isMeetingResourceShare = false;
    if (params.ResourceTypeID && rt) {
      const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
      const rtCheck = await rv.RunView<{ Name?: string }>(
        {
          EntityName: 'MJ: Resource Types',
          ExtraFilter: `ID = '${EscapeSQLString(params.ResourceTypeID)}'`,
          Fields: ['Name'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        actingUser,
      );
      isMeetingResourceShare = rtCheck.Success && rtCheck.Results?.[0]?.Name?.trim() === 'MJ: Meetings';
    }
    if (isMeetingResourceShare) {
      if (this.config.meetingGuestSharing?.enabled === false) {
        return {
          success: false,
          error: 'External meeting guest sharing is disabled on this server (magicLink.meetingGuestSharing.enabled is false).',
        };
      }
    } else if (!this.config.artifactGuestSharing?.enabled) {
      return {
        success: false,
        error: 'External artifact guest sharing is disabled on this server (magicLink.artifactGuestSharing.enabled is false).',
      };
    }
    return this.createInviteInternal(params, actingUser, provider, true);
  }

  /**
   * Revokes an active `resource-share` Magic Link invite after an internal server operation
   * has verified resource-level share/delete permission on the backing resource.
   */
  public async RevokeResourceShareInvite(
    inviteId: string,
    actingUser: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<ManageMagicLinkInviteResult> {
    return this.revokeInviteInternal(inviteId, actingUser, provider, true);
  }

  /**
   * Mints an anonymous resource-scoped invite (`'resource-share'` or `'anonymous-embed'`),
   * enforcing issuer authorization, `AllowedDomains` for embeds, `RedirectPathTemplate`,
   * and role allowlists.
   */
  public async MintAnonymousResourceInvite(
    params: MintAnonymousResourceInviteParams | ServerExtensionMintAnonymousResourceInviteParams,
    actingUser: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<CreateMagicLinkInviteResult> {
    const resolvedKind: Extract<MJMagicLinkInviteEntity['Kind'], 'resource-share' | 'anonymous-embed'> =
      params.Kind ?? (params.AllowedDomains && params.AllowedDomains.length > 0 ? 'anonymous-embed' : 'resource-share');

    return this.createInviteInternal(
      {
        ApplicationId: params.ApplicationId,
        IdentityMode: 'anonymous',
        Kind: resolvedKind,
        ResourceTypeID: params.ResourceTypeID,
        ResourceID: params.ResourceID,
        AllowedDomains: params.AllowedDomains,
        RedirectPathTemplate: params.RedirectPathTemplate,
        RedirectUrl: params.RedirectUrl,
        RoleId: params.RoleId,
        ExpiresInHours: params.ExpiresInHours,
        MaxUses: params.MaxUses,
        SendEmail: params.SendEmail,
        email: params.email,
      },
      actingUser,
      provider,
      false,
    );
  }

  /**
   * Updates the expiration timestamp on an active or expired (non-revoked, non-consumed) invite.
   * Alias matching {@link IServerExtensionMagicLinkService.SetInviteExpiry}.
   */
  public async SetInviteExpiry(
    inviteId: string,
    expiresAt: Date,
    actingUser: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<ManageMagicLinkInviteResult> {
    return this.UpdateInviteExpiry(inviteId, expiresAt, actingUser, provider);
  }

  /**
   * Creates a single-use, app-scoped invite, persists its hashed token, and
   * (when a communication provider is configured and `params.SendEmail !== false`) emails the link.
   *
   * @param params  invite parameters
   * @param creatingUser  the authenticated internal user issuing the invite
   * @param provider  the request's metadata provider; falls back to the global default
   */
  public async CreateInvite(
    params: CreateMagicLinkInviteParams,
    creatingUser: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<CreateMagicLinkInviteResult> {
    return this.createInviteInternal(params, creatingUser, provider, false);
  }

  private async createInviteInternal(
    params: CreateMagicLinkInviteParams,
    creatingUser: UserInfo,
    provider: IMetadataProvider | undefined,
    trustedResourceShareCaller: boolean,
  ): Promise<CreateMagicLinkInviteResult> {
    try {
      const md = provider ?? Metadata.Provider;

      if (!trustedResourceShareCaller) {
        if (this.config.enabled === false) {
          return { success: false, errorCode: 'forbidden', error: 'Magic link invites are disabled on this server.' };
        }
        // Authorization: only Owners (or members of configured issuer roles) may
        // mint invites. Without this, ANY authenticated user — including an
        // external user already holding a restricted magic-link session — could
        // issue invites and escalate.
        const callerRoleNames = (creatingUser.UserRoles ?? []).map((r) => r.Role).filter((n): n is string => !!n);
        if (!CanIssueInvites(creatingUser.Type, callerRoleNames, this.config.inviteIssuerRoleNames)) {
          return { success: false, errorCode: 'forbidden', error: 'Not authorized to issue magic-link invites.' };
        }
      }

      const validatedRedirectUrl = params.RedirectUrl?.trim() ? params.RedirectUrl.trim() : undefined;
      if (validatedRedirectUrl && !IsMagicLinkRedirectUrlAllowed(validatedRedirectUrl, this.allowedRedirectOrigins())) {
        return {
          success: false,
          errorCode: 'invalid_redirect_url',
          error: `RedirectUrl '${validatedRedirectUrl}' is not permitted by the server's allowed frontend origins.`,
        };
      }

      const roleId = params.RoleId ?? this.resolveRestrictedRoleId(md);
      if (!roleId) {
        return { success: false, error: `Restricted role '${this.config.restrictedRoleName}' not found and no roleId supplied.` };
      }

      // Role allow-list: an invite may only grant the restricted role (or roles
      // the deployment explicitly opted into). Blocks the escalation where a
      // caller supplies the roleId of a privileged role (e.g. Owner).
      const roleToGrant = md.Roles.find((r) => UUIDsEqual(r.ID, roleId));
      if (!roleToGrant) {
        return { success: false, errorCode: 'invalid_role', error: `Role '${roleId}' not found.` };
      }
      if (!IsRoleGrantable(roleToGrant.Name, this.config.restrictedRoleName, this.config.grantableRoleNames)) {
        return {
          success: false,
          errorCode: 'invalid_role',
          error: `Role '${roleToGrant.Name}' is not grantable via magic-link. Add it to magicLink.grantableRoleNames to allow it.`,
        };
      }

      const app = md.Applications.find((a) => UUIDsEqual(a.ID, params.ApplicationId));
      if (!app) {
        return { success: false, error: `Application '${params.ApplicationId}' not found.` };
      }

      const checked = ValidateInviteShape(params);
      if ('Error' in checked) {
        return { success: false, errorCode: checked.ErrorCode, error: checked.Error };
      }
      const shape: InviteShape = checked;
      if (shape.Email && (IsSystemUserIdentity(shape.Email) || IsAnonymousUserIdentity(shape.Email))) {
        return {
          success: false,
          errorCode: 'forbidden',
          error: 'Magic-link invites cannot target built-in System or Anonymous accounts.',
        };
      }

      const rawToken = GenerateRawToken();
      const tokenHash = HashToken(rawToken);
      const expiresInHours = params.ExpiresInHours ?? this.config.defaultExpiresInHours;
      const expiresAt = new Date(Date.now() + expiresInHours * 3600 * 1000);

      const persistenceUser = trustedResourceShareCaller
        ? (this.resolveProvisioningContextUser() ?? creatingUser)
        : creatingUser;
      const invite = await md.GetEntityObject<MJMagicLinkInviteEntity>(INVITE_ENTITY, persistenceUser);
      invite.NewRecord();
      invite.TokenHash = tokenHash;
      invite.Email = shape.Email;
      invite.IdentityMode = shape.IdentityMode;
      invite.Kind = shape.Kind;
      invite.ResourceTypeID = shape.ResourceTypeID;
      invite.ResourceID = shape.ResourceID;
      invite.ApplicationID = params.ApplicationId;
      invite.RoleID = roleId;
      invite.ExpiresAt = expiresAt;
      invite.MaxUses = params.MaxUses ?? 1;
      invite.UseCount = 0;
      invite.CreatedByUserID = creatingUser.ID;
      invite.Status = 'Active';
      invite.RedirectPathTemplate = shape.RedirectPathTemplate ?? null;

      MarkServerMintedCredential(invite);
      if (!(await invite.Save())) {
        return { success: false, error: `Failed to create invite: ${invite.LatestResult?.CompleteMessage ?? 'unknown error'}` };
      }

      if (shape.AllowedDomains && shape.AllowedDomains.length > 0) {
        const domainPersistOk = await this.writeInviteAllowedDomainRows(invite.ID, shape.AllowedDomains, persistenceUser, md);
        if (!domainPersistOk && shape.Kind === 'anonymous-embed') {
          invite.Status = 'Revoked';
          const rollbackSaved = await invite.Save();
          if (!rollbackSaved) {
            const detail = invite.LatestResult?.CompleteMessage ?? 'unknown error';
            LogError(
              `[MagicLink] CRITICAL: Failed to revoke anonymous-embed invite ${invite.ID} after allowed-domain persistence failure: ${detail}`,
            );
            return {
              success: false,
              errorCode: 'invalid_allowed_domain',
              error: `Failed to persist allowed framing domains for anonymous-embed invite, and rollback revocation also failed (${detail}).`,
            };
          }
          return {
            success: false,
            errorCode: 'invalid_allowed_domain',
            error: 'Failed to persist allowed framing domains for anonymous-embed invite; invite revoked fail-closed.',
          };
        }
      }

      // Phase 2: pre-stage the multi-scope child rows (one app + one role) mirroring
      // the single ApplicationID/RoleID. Additive — the columns stay authoritative for
      // redemption today; this populates the child tables for the eventual switch to
      // multi-scope reads. Best-effort so a child-row hiccup never fails issuance.
      await this.writeInviteScopeChildRows(invite.ID, params.ApplicationId, roleId, persistenceUser, md);

      let redirectBindingToken: string | undefined;
      if (validatedRedirectUrl) {
        if (!MagicLinkKeyManager.Instance.IsInitialized) {
          MagicLinkKeyManager.Instance.Initialize(this.config.rsaPrivateKey);
        }
        redirectBindingToken = MagicLinkKeyManager.Instance.SignRedirectBinding(
          tokenHash,
          validatedRedirectUrl,
          Math.floor(expiresAt.getTime() / 1000),
        );
      }

      const redemptionUrl = this.buildRedemptionUrl(rawToken, redirectBindingToken);

      let emailSent = false;
      // An email-mode invite goes to its user's address; an anonymous one only to its optional
      // delivery address. With no address the caller delivers the returned link itself.
      if (shape.Email && params.SendEmail !== false && this.config.communicationProvider) {
        emailSent = await this.sendInviteEmail(shape.Email, redemptionUrl, app.Name, creatingUser);
      }

      return {
        success: true,
        inviteId: invite.ID,
        redemptionUrl,
        // Surface the raw token only when we couldn't (or were asked not to) deliver it ourselves.
        rawToken: emailSent ? undefined : rawToken,
        emailSent,
        expiresAt: expiresAt.toISOString(),
      };
    } catch (e) {
      LogError(e);
      return { success: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * Revokes an existing invite so subsequent redemptions fail with `'revoked'`.
   * Requires the acting user to hold invite-issuance authority (`CanIssueInvites`).
   */
  public async RevokeInvite(
    inviteId: string,
    actingUser: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<ManageMagicLinkInviteResult> {
    return this.revokeInviteInternal(inviteId, actingUser, provider, false);
  }

  private async revokeInviteInternal(
    inviteId: string,
    actingUser: UserInfo,
    provider: IMetadataProvider | undefined,
    trustedResourceShareCaller: boolean,
  ): Promise<ManageMagicLinkInviteResult> {
    try {
      if (!trustedResourceShareCaller) {
        const callerRoleNames = (actingUser.UserRoles ?? []).map((r) => r.Role).filter((n): n is string => !!n);
        if (!CanIssueInvites(actingUser.Type, callerRoleNames, this.config.inviteIssuerRoleNames)) {
          return { success: false, errorCode: 'forbidden', error: 'Not authorized to revoke magic-link invites.' };
        }
      }
      if (!inviteId?.trim()) {
        return { success: false, errorCode: 'not_found', error: 'Invite ID is required.' };
      }

      const md = provider ?? Metadata.Provider;
      const persistenceUser = trustedResourceShareCaller
        ? (this.resolveProvisioningContextUser() ?? actingUser)
        : actingUser;
      const invite = await md.GetEntityObject<MJMagicLinkInviteEntity>(INVITE_ENTITY, persistenceUser);
      const loaded = await invite.Load(inviteId.trim());
      if (!loaded) {
        return { success: false, errorCode: 'not_found', error: `Invite '${inviteId}' not found.` };
      }
      if (trustedResourceShareCaller && invite.Kind !== 'resource-share') {
        return { success: false, errorCode: 'forbidden', error: 'Resource-share revocation can only revoke resource-share invites.' };
      }

      if (invite.Status === 'Revoked') {
        return {
          success: true,
          inviteId: invite.ID,
          status: invite.Status,
          expiresAt: invite.ExpiresAt.toISOString(),
        };
      }

      invite.Status = 'Revoked';
      // Issuer authority was checked above (or the caller is the trusted resource-share path), so
      // any issuer may revoke, not only the invite's creator.
      MarkServiceManagedInviteUpdate(invite);
      if (!(await invite.Save())) {
        return {
          success: false,
          errorCode: 'server_error',
          error: `Failed to revoke invite: ${invite.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        };
      }

      return {
        success: true,
        inviteId: invite.ID,
        status: invite.Status,
        expiresAt: invite.ExpiresAt.toISOString(),
      };
    } catch (e) {
      LogError(e);
      return { success: false, errorCode: 'server_error', error: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * Updates the expiration timestamp of an existing non-revoked, non-consumed invite.
   * Requires the acting user to hold invite-issuance authority (`CanIssueInvites`).
   */
  public async UpdateInviteExpiry(
    inviteId: string,
    expiresAt: Date,
    actingUser: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<ManageMagicLinkInviteResult> {
    try {
      const callerRoleNames = (actingUser.UserRoles ?? []).map((r) => r.Role).filter((n): n is string => !!n);
      if (!CanIssueInvites(actingUser.Type, callerRoleNames, this.config.inviteIssuerRoleNames)) {
        return { success: false, errorCode: 'forbidden', error: 'Not authorized to update magic-link invites.' };
      }
      if (!(expiresAt instanceof Date) || Number.isNaN(expiresAt.getTime())) {
        return { success: false, errorCode: 'invalid_expiry', error: 'expiresAt must be a valid Date.' };
      }
      if (!inviteId?.trim()) {
        return { success: false, errorCode: 'not_found', error: 'Invite ID is required.' };
      }

      const md = provider ?? Metadata.Provider;
      const invite = await md.GetEntityObject<MJMagicLinkInviteEntity>(INVITE_ENTITY, actingUser);
      const loaded = await invite.Load(inviteId.trim());
      if (!loaded) {
        return { success: false, errorCode: 'not_found', error: `Invite '${inviteId}' not found.` };
      }

      if (invite.Status === 'Revoked' || invite.Status === 'Consumed') {
        return {
          success: false,
          errorCode: 'invalid_state',
          error: `Cannot update expiry on invite '${invite.ID}' because its status is '${invite.Status}'.`,
        };
      }

      const nowMs = Date.now();
      invite.ExpiresAt = expiresAt;
      if (invite.Status === 'Expired' && expiresAt.getTime() > nowMs && invite.UseCount < invite.MaxUses) {
        invite.Status = 'Active';
      } else if (invite.Status === 'Active' && expiresAt.getTime() <= nowMs) {
        invite.Status = 'Expired';
      }

      // Issuer authority was checked above; extending or reactivating an invite is this method's job.
      MarkServiceManagedInviteUpdate(invite);
      if (!(await invite.Save())) {
        return {
          success: false,
          errorCode: 'server_error',
          error: `Failed to update invite expiry: ${invite.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        };
      }

      return {
        success: true,
        inviteId: invite.ID,
        status: invite.Status,
        expiresAt: invite.ExpiresAt.toISOString(),
      };
    } catch (e) {
      LogError(e);
      return { success: false, errorCode: 'server_error', error: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * Verifies a magic-link session JWT against this service's configured issuer and audience.
   */
  public VerifySessionToken(token: string): MagicLinkJWTClaims | null {
    if (!token || !MagicLinkKeyManager.Instance.IsInitialized) {
      return null;
    }
    return MagicLinkKeyManager.Instance.VerifySessionToken(token, {
      issuer: this.publicUrl,
      audience: this.config.audience,
    });
  }

  /**
   * Verifies a signed redirect binding (`rt`) against the raw invite token's hash AND the host's
   * allowed frontend origins. Returns the verified redirect URL, or `undefined` if absent/invalid.
   */
  public ResolveVerifiedRedirectUrl(rawToken: string, redirectBindingToken: string | undefined): string | undefined {
    if (!rawToken || !redirectBindingToken || !MagicLinkKeyManager.Instance.IsInitialized) {
      return undefined;
    }
    const tokenHash = HashToken(rawToken);
    const boundUrl = MagicLinkKeyManager.Instance.VerifyRedirectBinding(redirectBindingToken, tokenHash);
    if (!boundUrl) {
      return undefined;
    }
    if (!IsMagicLinkRedirectUrlAllowed(boundUrl, this.allowedRedirectOrigins())) {
      return undefined;
    }
    return boundUrl;
  }

  /**
   * Mints a short-lived HMAC-signed framing nonce bound to `rawToken` for the `GET /magic-link/redeem`
   * HTML landing page so framed `POST /magic-link/redeem` form submissions from the MJAPI same-origin
   * landing page can be authenticated after `Content-Security-Policy: frame-ancestors` was enforced.
   */
  public SignEmbedFrameNonce(rawToken: string, ttlSeconds?: number): string | undefined {
    if (!rawToken || !rawToken.startsWith(MAGIC_LINK_TOKEN_PREFIX)) {
      return undefined;
    }
    if (!MagicLinkKeyManager.Instance.IsInitialized) {
      MagicLinkKeyManager.Instance.Initialize(this.config.rsaPrivateKey, process.env, {
        requireExplicitKeyInProduction: Boolean(this.config.enabled || this.config.artifactGuestSharing?.enabled),
      });
    }
    return MagicLinkKeyManager.Instance.SignEmbedFrameNonce(HashToken(rawToken), ttlSeconds);
  }

  /**
   * Verifies a short-lived HMAC-signed framing nonce produced by {@link SignEmbedFrameNonce}.
   */
  public VerifyEmbedFrameNonce(rawToken: string, nonceToken: string | undefined): boolean {
    const hasValidPrefix = typeof rawToken === 'string' && rawToken.startsWith(MAGIC_LINK_TOKEN_PREFIX);
    const tokenHash = hasValidPrefix ? HashToken(rawToken) : '';
    const hmacMatches = MagicLinkKeyManager.Instance.VerifyEmbedFrameNonce(nonceToken, tokenHash);
    return hasValidPrefix && hmacMatches;
  }

  /**
   * Evaluates whether an anonymous-embed redemption request comes from an allowed
   * framing origin or from a same-origin MJAPI landing form backed by a valid
   * HMAC framing nonce. Evaluates the nonce check unconditionally to prevent
   * user-controlled short-circuiting ahead of verification.
   */
  private evaluateEmbedFramePolicy(
    rawToken: string,
    allowedFrameDomains: string[],
    audit?: RedeemAuditContext,
  ): boolean {
    const nonceValid = this.VerifyEmbedFrameNonce(rawToken, audit?.embedFrameNonce);
    const sameOriginLanding = this.isSameOriginAsPublicUrl(audit?.origin, audit?.referer);
    const candidateOrigin = audit?.origin?.trim() ? audit.origin : audit?.referer;
    const originAllowed = DoesEmbedOriginMatchAllowedDomains(candidateOrigin, allowedFrameDomains);
    return originAllowed || (sameOriginLanding && nonceValid);
  }

  /**
   * Resolves the CSP `frame-ancestors` policy and allowed framing domains for a raw invite token
   * without consuming a use (used on `GET /magic-link/redeem` to guard iframe framing before render).
   * Always fails closed (`frame-ancestors 'none'`, `IsAnonymousEmbed: false`) when the token is
   * missing, malformed, not found, revoked, expired, consumed, or inactive.
   */
  public async GetEmbedFramePolicyForToken(
    rawToken: string,
    provider?: IMetadataProvider,
  ): Promise<{ IsAnonymousEmbed: boolean; AllowedDomains: string[]; CspHeader: string }> {
    const failClosed = { IsAnonymousEmbed: false, AllowedDomains: [] as string[], CspHeader: "frame-ancestors 'none'" };
    if (!rawToken || !rawToken.startsWith(MAGIC_LINK_TOKEN_PREFIX)) {
      return failClosed;
    }
    const ctxUser = this.resolveProvisioningContextUser();
    if (!ctxUser) {
      return failClosed;
    }
    const md = provider ?? Metadata.Provider; // global-provider-ok: pre-auth redeem landing policy lookup
    const tokenHash = HashToken(rawToken);
    const rv = createRunViewForProvider(md);
    const found = await rv.RunView<{
      ID: string;
      Kind: MJMagicLinkInviteEntity['Kind'];
      Status: string;
      ExpiresAt: Date | string;
      MaxUses: number;
      UseCount: number;
    }>(
      {
        EntityName: INVITE_ENTITY,
        ExtraFilter: `TokenHash = '${EscapeSQLString(tokenHash)}'`,
        Fields: ['ID', 'Kind', 'Status', 'ExpiresAt', 'MaxUses', 'UseCount'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      ctxUser,
    );
    const row = found.Success ? found.Results?.[0] : undefined;
    if (!row || row.Kind !== 'anonymous-embed') {
      return failClosed;
    }
    // Fail closed for revoked, expired, consumed, or non-Active invites — NEVER emit AllowedDomains
    if (!EvaluateInvite(row, Date.now()).ok) {
      return failClosed;
    }
    const allowedDomains = await this.loadAllowedDomainsForInvite(row.ID, ctxUser, md);
    return {
      IsAnonymousEmbed: true,
      AllowedDomains: allowedDomains,
      CspHeader: BuildEmbedFrameAncestorsCsp(allowedDomains),
    };
  }

  /**
   * Redeems a raw token: validates the invite, provisions/links the user with the restricted role +
   * app, consumes one use, and mints a session JWT. Runs in the public (pre-auth) path, with a
   * configured provisioning context user.
   *
   * **A use is spent only by a redemption that provisioned.** Provisioning and the guarded consume
   * ({@link consumeInvite}, the UPDATE inside `spConsumeMagicLinkInvite`) run in ONE transaction on
   * an isolated provider (never the shared global one, MJ#2140), with the consume LAST, just before
   * the commit. Any failure — provisioning, a lost or failed consume, a throw, a failed commit —
   * rolls the whole unit back, so the invite's `UseCount`/`Status`/`ConsumedAt` are untouched and a
   * multi-use invite can be redeemed again. Single-use is still enforced by the guarded UPDATE: two
   * concurrent redemptions race on the row and exactly one wins. Consuming last keeps the invite's
   * row lock to one round trip plus the commit, so concurrent redemptions of a multi-use invite do
   * not queue behind each other's provisioning. No token is minted unless the commit succeeded.
   */
  public async RedeemInvite(rawToken: string, audit?: RedeemAuditContext): Promise<RedeemMagicLinkResult> {
    // Captured by the `done` closure below so every exit path — success or any
    // failure — records exactly one MagicLinkRedemption row with the outcome and
    // whatever attribution we'd resolved by then. `done` runs only after the redemption
    // transaction has ended: recordRedemption writes on the global provider with foreign keys
    // to the invite and the new user, and on SQL Server that FK check would wait on the
    // transaction's row locks while the transaction waited on `done` — a deadlock nothing detects.
    let inviteId: string | undefined;
    let provisionedUserId: string | undefined;
    let ctxUser: UserInfo | null = null;
    const done = async (result: RedeemMagicLinkResult): Promise<RedeemMagicLinkResult> => {
      await this.recordRedemption(result, inviteId, provisionedUserId, audit, ctxUser);
      return result;
    };

    try {
      if (!rawToken || !rawToken.startsWith(MAGIC_LINK_TOKEN_PREFIX)) {
        return done({ success: false, errorCode: 'invalid', error: 'Malformed token.' });
      }

      ctxUser = this.resolveProvisioningContextUser();
      if (!ctxUser) {
        LogError('[MagicLink] No provisioning context user available for redemption.');
        return done({ success: false, errorCode: 'server_error', error: 'Server not configured for provisioning.' });
      }
      const contextUser = ctxUser;

      // global-provider-ok: redemption runs in the pre-auth flow, no per-request provider yet
      const md = Metadata.Provider; // global-provider-ok: server-side magic-link service; runs under the server's single default provider

      const tokenHash = HashToken(rawToken);
      const rv = new RunView();
      const found = await rv.RunView<MJMagicLinkInviteEntity>(
        {
          EntityName: INVITE_ENTITY,
          ExtraFilter: `TokenHash = '${tokenHash}'`,
          ResultType: 'entity_object',
        },
        contextUser,
      );

      if (!found.Success) {
        LogError(`[MagicLink] Invite lookup failed: ${found.ErrorMessage}`);
        return done({ success: false, errorCode: 'server_error', error: 'Lookup failed.' });
      }
      const invite = found.Results?.[0];
      if (!invite) {
        return done({ success: false, errorCode: 'not_found', error: 'Invite not found.' });
      }
      inviteId = invite.ID;

      const candidateResourceShare = invite.Kind === 'resource-share' && invite.IdentityMode === 'anonymous';
      if (this.config.enabled === false && !candidateResourceShare) {
        return done({ success: false, errorCode: 'invalid', error: 'Magic link invites are disabled on this server.' });
      }

      const eligibility = EvaluateInvite(invite, Date.now());
      if (!eligibility.ok) {
        return done({ success: false, errorCode: eligibility.errorCode, error: `Invite is ${eligibility.errorCode}.` });
      }

      // Fail-closed on the inviter: if the user who issued this link is no longer
      // an active account, the link dies with them. Without this, a deactivated
      // employee's outstanding invites would keep working (and provisioning would
      // silently fall back to an Owner context). The invite is only as trustworthy
      // as the still-active person who minted it.
      if (!this.isInviterActive(invite.CreatedByUserID)) {
        LogError(`[MagicLink] Invite ${invite.ID} rejected: inviter ${invite.CreatedByUserID} is not an active user.`);
        return done({ success: false, errorCode: 'invalid', error: 'The user who issued this invite is no longer active.' });
      }

      let resourceTypeName: string | undefined;
      if (invite.ResourceTypeID) {
        const rtRes = await rv.RunView<{ Name?: string }>(
          {
            EntityName: 'MJ: Resource Types',
            ExtraFilter: `ID = '${EscapeSQLString(invite.ResourceTypeID)}'`,
            Fields: ['Name'],
            MaxRows: 1,
            ResultType: 'simple',
          },
          contextUser,
        );
        const rawRtName = rtRes.Success ? rtRes.Results?.[0]?.Name : undefined;
        if (typeof rawRtName === 'string' && rawRtName.trim().length > 0) {
          resourceTypeName = rawRtName.trim();
        }
      }
      if ((invite.Kind === 'resource-share' || invite.Kind === 'anonymous-embed') && (!resourceTypeName || !invite.ResourceID)) {
        LogError(`[MagicLink] ${invite.Kind} invite ${invite.ID} is missing valid ResourceType (${invite.ResourceTypeID}) or ResourceID (${invite.ResourceID}).`);
        return done({ success: false, errorCode: 'server_error', error: 'Invite resource metadata is incomplete.' });
      }
      if (invite.Kind === 'resource-share' && invite.IdentityMode === 'anonymous') {
        const isMeetingShare = resourceTypeName === 'MJ: Meetings';
        const allowedForType = isMeetingShare
          ? this.config.meetingGuestSharing?.enabled !== false
          : Boolean(this.config.artifactGuestSharing?.enabled);
        if (!allowedForType && (isMeetingShare || this.config.enabled === false)) {
          return done({ success: false, errorCode: 'invalid', error: 'Magic link resource guest sharing is disabled for this resource type.' });
        }
      }

      let allowedFrameDomains: string[] | undefined;
      if (invite.Kind === 'anonymous-embed') {
        allowedFrameDomains = await this.loadAllowedDomainsForInvite(invite.ID, contextUser, md);
        if (allowedFrameDomains.length === 0) {
          LogError(`[MagicLink] Anonymous-embed invite ${invite.ID} has no MagicLinkInviteAllowedDomain rows; failing closed.`);
          return done({
            success: false,
            errorCode: 'domain_not_allowed',
            error: 'No allowed framing domains configured for this anonymous-embed invite.',
            kind: invite.Kind,
            allowedFrameDomains: [],
          });
        }
        if (!this.evaluateEmbedFramePolicy(rawToken, allowedFrameDomains, audit)) {
          LogError(`[MagicLink] Anonymous-embed invite ${invite.ID} rejected: origin/referer '${audit?.origin ?? audit?.referer ?? '(none)'}' is not in MagicLinkInviteAllowedDomain.`);
          return done({
            success: false,
            errorCode: 'domain_not_allowed',
            error: 'Framing origin is not permitted for this anonymous-embed invite.',
            kind: invite.Kind,
            allowedFrameDomains,
          });
        }
      }

      const role = md.Roles.find((r) => UUIDsEqual(r.ID, invite.RoleID));
      if (!role) {
        LogError(`[MagicLink] Invite ${invite.ID} references missing role ${invite.RoleID}.`);
        return done({ success: false, errorCode: 'server_error', error: 'Invite role not found.' });
      }

      // The transaction has ended, one way or the other, by the time this returns.
      const outcome = await this.provisionAndConsume(invite, role, contextUser);
      if (outcome.Kind === 'failed') {
        return done(outcome.Result);
      }
      provisionedUserId = outcome.Provision.userId;
      return done(this.buildRedeemSuccess(invite, role, outcome.Provision, md, resourceTypeName, allowedFrameDomains));
    } catch (e) {
      LogError(e);
      return done({ success: false, errorCode: 'server_error', error: e instanceof Error ? e.message : String(e) });
    }
  }

  /**
   * Looks up the invitee before opening a redemption transaction so the shared `FindUser` read
   * completes before any transaction connection lease is held.
   *
   * Calls {@link UserCache.FindUser} with `ReportReadErrors: true` so a transient read failure
   * rejects rather than presenting an existing user as new.
   */
  private async lookUpInvitee(invite: MJMagicLinkInviteEntity): Promise<InviteeLookup> {
    if (invite.IdentityMode === 'anonymous') {
      return { Kind: 'anonymous' };
    }
    const email = invite.Email;
    if (!email) {
      return { Kind: 'new' };
    }
    const existing = await UserCache.Instance.FindUser(
      { Email: email },
      { IgnoreRecentMiss: true, ReportReadErrors: true },
    );
    return existing ? { Kind: 'existing', User: existing } : { Kind: 'new' };
  }

  /**
   * The transactional part of a redemption: provisioning, then the guarded consume, then the
   * commit, all on one isolated provider. Every path ends the transaction before returning — the
   * caller's audit write must never run while this transaction holds its locks.
   *
   * `ensureAppAccess` and `lookUpInvitee` run first and OUTSIDE the transaction: `ensureAppAccess`
   * writes a role-level grant whose check-then-insert can lose to a concurrent redemption (aborting
   * the transaction on PostgreSQL), and `lookUpInvitee` runs on the shared cache/read pool before
   * acquiring a transaction connection lease.
   *
   * If an insert loses a double-submit race (a unique key violation, or — on SQL Server — the
   * database picking the losing insert as a deadlock victim), the first transaction rolls back and
   * releases its provider, and this method re-checks the invitee once and retries on a fresh
   * isolated provider as `existing`. For a new user the retry's consume reports `consumed`
   * truthfully; for an existing user lacking the role or application, the retry finds the
   * assignment the winner committed and redeems a use when the link has one left.
   */
  private async provisionAndConsume(invite: MJMagicLinkInviteEntity, role: RoleInfo, contextUser: UserInfo): Promise<RedeemTransactionOutcome> {
    // Ensure the invite's role can ACCESS the invite's app (Application Role with
    // CanAccess) — otherwise Explorer's app-access gate bounces the user off the
    // scoped app to a default. Best-effort, idempotent, role/app-level.
    await this.ensureAppAccess(invite.RoleID, invite.ApplicationID, contextUser);

    let invitee: InviteeLookup;
    try {
      invitee = await this.lookUpInvitee(invite);
    } catch (e) {
      LogError(`[MagicLink] Invitee lookup failed for invite ${invite.ID}: ${e instanceof Error ? e.message : String(e)}`);
      return { Kind: 'failed', Result: { success: false, errorCode: 'server_error', error: 'Could not look up invitee due to a server error.' } };
    }

    const firstAttempt = await this.runTransactionWithIsolatedProvider(invite, role, contextUser, invitee);
    if (firstAttempt.Kind === 'ok' || invitee.Kind === 'anonymous' || !firstAttempt.LostInsertRace) {
      return firstAttempt;
    }

    let retriedInvitee: InviteeLookup;
    try {
      retriedInvitee = await this.lookUpInvitee(invite);
    } catch (e) {
      LogError(`[MagicLink] Retry invitee lookup failed for invite ${invite.ID}: ${e instanceof Error ? e.message : String(e)}`);
      return { Kind: 'failed', Result: { success: false, errorCode: 'server_error', error: 'Could not look up invitee due to a server error.' } };
    }
    if (retriedInvitee.Kind !== 'existing') {
      return firstAttempt;
    }
    return this.runTransactionWithIsolatedProvider(invite, role, contextUser, retriedInvitee);
  }

  /**
   * Acquires one isolated provider, runs the redemption transaction on it, and releases it in
   * `finally`. Never reuses a rolled-back provider across attempts.
   */
  private async runTransactionWithIsolatedProvider(
    invite: MJMagicLinkInviteEntity,
    role: RoleInfo,
    contextUser: UserInfo,
    invitee: InviteeLookup,
  ): Promise<RedeemTransactionOutcome> {
    const iso = await CreateIsolatedProvider();
    try {
      return await this.runRedemptionTransaction(invite, role, contextUser, iso, invitee);
    } finally {
      // After endTransaction, on every path: releasing the isolated provider is what always
      // abandons its entity-event batch. ResetTransactionState skips that abandon when its own
      // lock call throws, and a batch left behind keeps its entities "pending" for the life of
      // the process, so every cached read of them would miss.
      await iso.ReleaseIndependentInstance().catch(LogError);
    }
  }

  /**
   * Opens the redemption transaction on `iso`, provisions and consumes inside it, and ends it —
   * commit on success, rollback otherwise. Returns only after the transaction has ended.
   */
  private async runRedemptionTransaction(
    invite: MJMagicLinkInviteEntity,
    role: RoleInfo,
    contextUser: UserInfo,
    iso: DatabaseProviderBase,
    invitee: InviteeLookup,
  ): Promise<RedeemTransactionOutcome> {
    await iso.BeginTransaction();
    let outcome: RedeemTransactionOutcome;
    try {
      outcome = await this.provisionThenConsume(invite, role, contextUser, iso, invitee);
    } catch (e) {
      LogError(e);
      outcome = { Kind: 'failed', Result: { success: false, errorCode: 'server_error', error: e instanceof Error ? e.message : String(e) } };
    }
    if (outcome.Kind === 'failed') {
      await this.endTransaction(iso, false);
      return outcome;
    }
    if (!(await this.endTransaction(iso, true))) {
      // Deadlock victim, dropped connection or an ambiguous commit: the rows may or may not be in.
      LogError(`[MagicLink] Commit failed for invite ${invite.ID} (user ${outcome.Provision.email ?? 'unknown'}); no session was issued. Check the invite's UseCount and the user row.`);
      return { Kind: 'failed', Result: { success: false, errorCode: 'server_error', error: 'Could not redeem the invite due to a server error.' } };
    }
    if (outcome.Provision.createdUser) {
      this.announceCreatedUser(outcome.Provision.createdUser.Entity, outcome.Provision.createdUser.Role);
    }
    return outcome;
  }

  /**
   * Inside the open transaction: provisions, then consumes one use. Returns `Kind: 'ok'` only
   * to mean "ready to commit" — the caller commits. A failure is returned, never left half-done.
   */
  private async provisionThenConsume(
    invite: MJMagicLinkInviteEntity,
    role: RoleInfo,
    contextUser: UserInfo,
    iso: DatabaseProviderBase,
    invitee: InviteeLookup,
  ): Promise<RedeemTransactionOutcome> {
    const provision = await this.provisionUser(invite, role, contextUser, iso, invitee);
    if (!provision.success) {
      // Rolled back by the caller: the invite's use is not spent.
      LogError(`[MagicLink] Provisioning failed for invite ${invite.ID}; the invite's use was not spent: ${provision.error}`);
      return {
        Kind: 'failed',
        Result: { success: false, errorCode: 'provisioning_failed', error: provision.error },
        LostInsertRace: Boolean(provision.lostInsertRace || IsLostInsertRaceError(provision.error ?? '')),
      };
    }

    // A statement that never ran (permissions, missing procedure, connection) is a server fault,
    // not a lost race — report it as such so operators aren't sent hunting a double-redeem (#4753).
    const consume = await this.consumeInvite(invite, iso, contextUser);
    if (consume === 'failed') {
      return { Kind: 'failed', Result: { success: false, errorCode: 'server_error', error: 'Could not redeem the invite due to a server error.' } };
    }
    if (consume === 'lost') {
      // Lost the race or the invite expired between the pre-check and the
      // consume. The in-memory copy still looks eligible if only the DB-side
      // use count changed, so default that case to 'consumed'.
      const recheck = EvaluateInvite(invite, Date.now());
      return { Kind: 'failed', Result: { success: false, errorCode: recheck.ok ? 'consumed' : recheck.errorCode, error: 'Invite already redeemed or expired.' } };
    }
    return { Kind: 'ok', Provision: provision };
  }

  /**
   * Commits or rolls back the redemption transaction. True when that succeeded. On failure the
   * provider's transaction state is discarded, so its depth is 0 on every path out of here.
   */
  private async endTransaction(provider: DatabaseProviderBase, commit: boolean): Promise<boolean> {
    try {
      if (commit) {
        await provider.CommitTransaction();
      } else {
        await provider.RollbackTransaction();
      }
      return true;
    } catch (e) {
      LogError(`[MagicLink] ${commit ? 'Commit' : 'Rollback'} of the redemption transaction failed: ${e instanceof Error ? e.message : String(e)}`);
      if (provider.TransactionDepth > 0) {
        try {
          await provider.ResetTransactionState();
        } catch (resetError) {
          LogError(`[MagicLink] Could not reset the redemption transaction: ${resetError instanceof Error ? resetError.message : String(resetError)}`);
        }
      }
      return false;
    }
  }

  /** Mints the session token for a committed redemption and builds the success result. */
  private buildRedeemSuccess(
    invite: MJMagicLinkInviteEntity,
    role: RoleInfo,
    provision: ProvisionResult,
    md: IMetadataProvider,
    resourceTypeName: string | undefined,
    allowedFrameDomains: string[] | undefined,
  ): RedeemMagicLinkResult {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const isAnon = invite.IdentityMode === 'anonymous';
    const claims = BuildSessionClaims({
      issuer: this.publicUrl,
      audience: this.config.audience,
      inviteId: invite.ID,
      email: provision.email!,
      firstName: provision.firstName,
      lastName: provision.lastName,
      applicationId: invite.ApplicationID,
      roleName: role.Name,
      invitedByUserId: invite.CreatedByUserID,
      anonymous: isAnon,
      // Per-session id for anon forensics (correlates one session's activity since all
      // anon redemptions share the Anonymous principal). Carried into the redemption audit row.
      sessionId: isAnon ? GenerateSessionId() : undefined,
      // Resource-share scope (Phase 5): the single shared resource this link grants.
      resourceType: resourceTypeName,
      resourceId: invite.ResourceID ?? undefined,
      nowSeconds,
      ttlSeconds: this.config.sessionTokenTtlHours * 3600,
    });
    const token = MagicLinkKeyManager.Instance.Sign(claims);

    const app = md.Applications.find((a) => UUIDsEqual(a.ID, invite.ApplicationID));
    const resolvedRedirectPath = ResolveRedirectPathTemplate(invite.RedirectPathTemplate, {
      resourceType: resourceTypeName,
      resourceId: invite.ResourceID ?? undefined,
      inviteId: invite.ID,
      appPath: app?.Path || undefined,
    }) ?? undefined;

    return {
      success: true,
      token,
      expiresAt: new Date(claims.exp * 1000).toISOString(),
      applicationId: invite.ApplicationID,
      applicationName: app?.Name,
      applicationPath: app?.Path || undefined,
      redirectPath: resolvedRedirectPath,
      allowedFrameDomains,
      kind: invite.Kind,
      resourceType: resourceTypeName,
      resourceId: invite.ResourceID ?? undefined,
      email: provision.email,
    };
  }

  /**
   * Writes one MagicLinkRedemption audit row for a redemption attempt. Best-effort:
   * a failure here is logged but never fails the redemption (the user already has,
   * or has been denied, their session — losing an audit row must not change that).
   *
   * InviteID/ProvisionedUserID are null when the attempt didn't get far enough to
   * resolve them (e.g. a malformed or unknown token — exactly the scan/brute-force
   * signal we want recorded). IP/User-Agent/Origin are stored as supplied by the
   * router per the deployment's audit policy.
   */
  private async recordRedemption(
    result: RedeemMagicLinkResult,
    inviteId: string | undefined,
    provisionedUserId: string | undefined,
    audit: RedeemAuditContext | undefined,
    contextUser: UserInfo | null,
  ): Promise<void> {
    try {
      const ctx = contextUser ?? this.resolveProvisioningContextUser();
      if (!ctx) {
        LogError('[MagicLink] Cannot record redemption audit row: no context user available.');
        return;
      }
      // global-provider-ok: redemption runs pre-auth, no per-request provider yet.
      const md = Metadata.Provider; // global-provider-ok: server-side magic-link service; runs under the server's single default provider
      const row = await md.GetEntityObject<MJMagicLinkRedemptionEntity>(REDEMPTION_ENTITY, ctx);
      row.NewRecord();
      if (inviteId) {
        row.InviteID = inviteId;
      }
      row.AttemptedAt = new Date();
      row.Outcome = result.success
        ? 'success'
        : result.errorCode === 'domain_not_allowed'
          ? 'invalid'
          : (result.errorCode ?? 'server_error');
      row.IPAddress = audit?.ipAddress ?? null;
      row.UserAgent = audit?.userAgent ?? null;
      row.Origin = audit?.origin ?? null;
      if (provisionedUserId) {
        row.ProvisionedUserID = provisionedUserId;
      }
      if (!(await row.Save())) {
        LogError(`[MagicLink] Failed to write redemption audit row: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
      }
    } catch (e) {
      LogError(`[MagicLink] Redemption audit write threw: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Writes the Phase-2 multi-scope child rows (one application + one role) that
   * mirror the invite's single ApplicationID/RoleID. The columns remain the
   * source of truth for redemption today; these rows pre-stage the data for the
   * eventual switch to multi-scope reads, avoiding a breaking migration later.
   * Best-effort: a child-write failure is logged but does not fail invite
   * issuance (the columns alone keep the one-of-each flow working).
   */
  private async writeInviteScopeChildRows(
    inviteId: string,
    applicationId: string,
    roleId: string,
    creatingUser: UserInfo,
    md: IMetadataProvider,
  ): Promise<void> {
    try {
      const appRow = await md.GetEntityObject<MJMagicLinkInviteApplicationEntity>('MJ: Magic Link Invite Applications', creatingUser);
      appRow.NewRecord();
      appRow.InviteID = inviteId;
      appRow.ApplicationID = applicationId;
      if (!(await appRow.Save())) {
        LogError(`[MagicLink] Failed to write invite-application child row: ${appRow.LatestResult?.CompleteMessage ?? 'unknown error'}`);
      }

      const roleRow = await md.GetEntityObject<MJMagicLinkInviteRoleEntity>('MJ: Magic Link Invite Roles', creatingUser);
      roleRow.NewRecord();
      roleRow.InviteID = inviteId;
      roleRow.RoleID = roleId;
      if (!(await roleRow.Save())) {
        LogError(`[MagicLink] Failed to write invite-role child row: ${roleRow.LatestResult?.CompleteMessage ?? 'unknown error'}`);
      }
    } catch (e) {
      LogError(`[MagicLink] Writing invite scope child rows threw: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Persists normalized framing origins into `MJ: Magic Link Invite Allowed Domains`.
   * Returns `false` if any row fails to save so `anonymous-embed` issuance fails closed.
   */
  private async writeInviteAllowedDomainRows(
    inviteId: string,
    allowedDomains: readonly string[],
    creatingUser: UserInfo,
    md: IMetadataProvider,
  ): Promise<boolean> {
    try {
      for (const domain of allowedDomains) {
        const domainRow = await md.GetEntityObject<MJMagicLinkInviteAllowedDomainEntity>(INVITE_ALLOWED_DOMAIN_ENTITY, creatingUser);
        domainRow.NewRecord();
        domainRow.InviteID = inviteId;
        domainRow.Domain = domain;
        if (!(await domainRow.Save())) {
          LogError(`[MagicLink] Failed to save allowed domain '${domain}' for invite ${inviteId}: ${domainRow.LatestResult?.CompleteMessage ?? 'unknown error'}`);
          return false;
        }
      }
      return true;
    } catch (e) {
      LogError(`[MagicLink] Saving allowed domains threw: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }

  /**
   * Loads `MJ: Magic Link Invite Allowed Domains` rows for an invite.
   */
  private async loadAllowedDomainsForInvite(
    inviteId: string,
    contextUser: UserInfo,
    md: IMetadataProvider,
  ): Promise<string[]> {
    try {
      const rv = createRunViewForProvider(md);
      const res = await rv.RunView<{ Domain?: string }>(
        {
          EntityName: INVITE_ALLOWED_DOMAIN_ENTITY,
          ExtraFilter: `InviteID = '${EscapeSQLString(inviteId)}'`,
          Fields: ['Domain'],
          ResultType: 'simple',
        },
        contextUser,
      );
      if (!res.Success) {
        LogError(`[MagicLink] Failed to load allowed domains for invite ${inviteId}: ${res.ErrorMessage ?? 'unknown error'}`);
        return [];
      }
      return (res.Results ?? [])
        .map((r) => (typeof r.Domain === 'string' ? r.Domain.trim() : ''))
        .filter((d) => d.length > 0);
    } catch (e) {
      LogError(`[MagicLink] Loading allowed domains threw: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  }

  /** Resolves the configured restricted role's ID, if present. */
  private resolveRestrictedRoleId(md: IMetadataProvider): string | undefined {
    const name = this.config.restrictedRoleName.trim().toLowerCase();
    const role: RoleInfo | undefined = md.Roles.find((r) => r.Name.trim().toLowerCase() === name);
    return role?.ID;
  }

  /**
   * Returns true when the request's `Origin` (or `Referer` if `Origin` is absent) exactly matches
   * this service's `publicUrl` origin (i.e., a same-origin HTML landing-page form submission).
   */
  private isSameOriginAsPublicUrl(origin: string | undefined, referer: string | undefined): boolean {
    let publicOrigin: string;
    try {
      const parsedPublic = new URL(this.publicUrl);
      if (parsedPublic.protocol !== 'http:' && parsedPublic.protocol !== 'https:') {
        return false;
      }
      publicOrigin = parsedPublic.origin.toLowerCase();
    } catch {
      return false;
    }
    const candidate = origin?.trim() ? origin.trim() : referer?.trim();
    if (!candidate) {
      return false;
    }
    try {
      const parsedCandidate = new URL(candidate);
      if (parsedCandidate.protocol !== 'http:' && parsedCandidate.protocol !== 'https:') {
        return false;
      }
      return parsedCandidate.origin.toLowerCase() === publicOrigin;
    } catch {
      return false;
    }
  }

  /** Builds the shareable redemption URL (including `&rt=...` when a per-invite RedirectUrl was signed). */
  private buildRedemptionUrl(rawToken: string, redirectBindingToken?: string): string {
    const base = this.publicUrl.replace(/\/$/, '');
    const rtParam = redirectBindingToken ? `&rt=${encodeURIComponent(redirectBindingToken)}` : '';
    return `${base}/magic-link/redeem?token=${encodeURIComponent(rawToken)}${rtParam}`;
  }

  /**
   * Collects concrete frontend origins a caller-supplied per-invite `RedirectUrl` is permitted
   * to target (`explorerUrl`, `magicLink.allowedRedirectOrigins`, and non-wildcard `cors.allowedOrigins`).
   */
  private allowedRedirectOrigins(): string[] {
    const origins: string[] = [];
    const candidates: readonly (string | undefined)[] = [
      this.config.explorerUrl ?? configInfo.magicLink?.explorerUrl ?? process.env.MJ_MAGIC_LINK_EXPLORER_URL,
      ...(this.config.allowedRedirectOrigins ?? configInfo.magicLink?.allowedRedirectOrigins ?? []),
      ...(configInfo.cors?.allowedOrigins ?? []),
    ];
    for (const raw of candidates) {
      const trimmed = raw?.trim();
      if (trimmed && trimmed !== '*') {
        origins.push(trimmed);
      }
    }
    return origins;
  }

  /**
   * Provisions the redeeming user: finds them by email or creates them, then
   * ensures the restricted role and the single app assignment exist. Every write goes through
   * `provider`, inside the redemption transaction the caller opened on it.
   *
   * The invitee is looked up with {@link UserCache.FindUser}, not a scan of this process's loaded
   * users: a user another process or a SQL statement created is in the database but not in that
   * list, and treating "not loaded here" as "does not exist" sent redemption on to create a
   * duplicate, which the unique e-mail key refused (MJ-132). `IgnoreRecentMiss` because this caller
   * creates the user when nothing is found, so a remembered miss must not answer for the database.
   */
  private async provisionUser(
    invite: MJMagicLinkInviteEntity,
    role: RoleInfo,
    contextUser: UserInfo,
    provider: DatabaseProviderBase,
    invitee?: InviteeLookup,
  ): Promise<ProvisionResult> {
    // Anonymous mode: resolve the shared Anonymous principal. CRITICALLY, we do NOT
    // write any UserRole/UserApplication for it — the anon user must never accrete
    // scope (that would make every anon visitor a superuser). Scope rides on the
    // per-session JWT claims; enforcement is claims-based, not role-based.
    // An anonymous invite's Email is a delivery address only and is deliberately not read here.
    if (invite.IdentityMode === 'anonymous' || invitee?.Kind === 'anonymous') {
      return this.resolveAnonymousPrincipal();
    }

    const email = invite.Email;
    if (!email) {
      return { success: false, error: 'Email-mode invite is missing an email address.' };
    }

    const existing = invitee
      ? (invitee.Kind === 'existing' ? invitee.User : undefined)
      : await UserCache.Instance.FindUser({ Email: email }, { IgnoreRecentMiss: true });

    if (existing) {
      // Provisioning guard: never silently attach an external role/app to a
      // privileged existing account (Owner, or anyone holding a role OUTSIDE the
      // set of roles magic-link may legitimately grant). The invite's own granted
      // role is part of that allowed set, so a prior magic-link guest holding only
      // that role can re-redeem a multi-use link.
      if (this.isProtectedAccount(existing, role.Name)) {
        const detail = `existing account '${existing.Email}' is an Owner or already holds non-restricted roles`;
        if (this.config.provisioningGuard === 'block') {
          LogError(`[MagicLink] Blocked provisioning onto protected account: ${detail} (provisioningGuard=block).`);
          return { success: false, error: 'This email matches an existing privileged account; magic-link provisioning was blocked.' };
        }
        LogError(`[MagicLink] WARNING: provisioning external scope onto protected account — ${detail} (provisioningGuard=warn); proceeding.`);
      }

      const assigned = await this.ensureRoleAndApp(existing.ID, invite.RoleID, invite.ApplicationID, contextUser, provider);
      return assigned.Ok
        ? { success: true, userId: existing.ID, email: existing.Email, firstName: existing.FirstName ?? undefined, lastName: existing.LastName ?? undefined }
        : { success: false, error: 'Failed to assign role/application to existing user.', lostInsertRace: assigned.LostInsertRace };
    }

    return this.createScopedUser(invite, role, contextUser, provider);
  }

  /**
   * Resolves the shared Anonymous principal for an anonymous-mode redemption. This
   * principal is an ATTRIBUTION ANCHOR only — it holds no scenario roles and gets no
   * UserRole/UserApplication rows here, so concurrent anon visitors can never accrete
   * scope onto a shared identity. Their actual scope lives in the per-session JWT
   * claims (mj_scopes) and is enforced claims-side. Fail-closed if the principal was
   * never seeded (the Phase-4 migration is required).
   */
  private resolveAnonymousPrincipal(): ProvisionResult {
    const anon = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, ANONYMOUS_USER_ID));
    if (!anon) {
      LogError(`[MagicLink] Anonymous principal ${ANONYMOUS_USER_ID} not found in cache; run the Phase-4 migration.`);
      return { success: false, error: 'Anonymous access is not configured on this server.' };
    }
    return { success: true, userId: anon.ID, email: anon.Email ?? undefined, firstName: 'Anonymous', lastName: undefined };
  }

  /**
   * True if an existing account is "protected" from magic-link provisioning: an
   * Owner, or a user holding any role OUTSIDE the set of roles magic-link may
   * legitimately grant. That allowed set is: the configured restricted role, the
   * deployment's `grantableRoleNames`, AND the role THIS invite grants. So a prior
   * magic-link guest holding only magic-link-grantable roles (e.g. the invite's own
   * granted role) is NOT protected — re-redeeming a multi-use link is the intended
   * flow. A user holding e.g. Developer/Admin is still protected and blocked.
   *
   * @param user  the existing account being re-provisioned
   * @param invitedRoleName  the role name this invite grants
   */
  private isProtectedAccount(user: UserInfo, invitedRoleName: string): boolean {
    if ((user.Type ?? '').trim().toLowerCase() === 'owner') {
      return true;
    }
    const allowed = new Set<string>(
      [this.config.restrictedRoleName, ...this.config.grantableRoleNames, invitedRoleName]
        .filter((n): n is string => !!n)
        .map((n) => n.trim().toLowerCase()),
    );
    return (user.UserRoles ?? []).some((r) => !!r.Role && !allowed.has(r.Role.trim().toLowerCase()));
  }

  /**
   * Creates a new user with exactly the restricted role + single app, on `provider`, inside the
   * redemption transaction the caller opened there. It opens no transaction of its own: a failure
   * here is returned, and the caller's rollback undoes whatever rows were already written. The new
   * user is returned in `createdUser` and reaches the cache only after the caller's commit.
   */
  private async createScopedUser(invite: MJMagicLinkInviteEntity, role: RoleInfo, contextUser: UserInfo, provider: DatabaseProviderBase): Promise<ProvisionResult> {
    const email = invite.Email;
    // The invite does not persist a name; provision a sensible default. (The
    // create-invite params accept first/last name but there is no column to
    // store them yet — see types.ts CreateMagicLinkInviteParams.)
    const firstName = 'Guest';
    const lastName = email;

    try {
      const user = await provider.GetEntityObject<MJUserEntity>('MJ: Users', contextUser);
      user.NewRecord();
      user.Name = email;
      user.Email = email;
      user.FirstName = firstName;
      user.LastName = lastName;
      user.Type = 'User';
      user.IsActive = true;
      if (!(await user.Save())) {
        const error = `user save failed: ${user.LatestResult?.CompleteMessage ?? 'unknown'}`;
        LogError(error);
        return {
          success: false,
          error,
          lostInsertRace: this.lostInsertRace(user.LatestResult) || IsLostInsertRaceError(error),
        };
      }

      const userRole = await provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', contextUser);
      userRole.NewRecord();
      userRole.UserID = user.ID;
      userRole.RoleID = invite.RoleID;
      if (!(await userRole.Save())) {
        throw new Error(`user role save failed: ${userRole.LatestResult?.CompleteMessage ?? 'unknown'}`);
      }

      const userApp = await provider.GetEntityObject<MJUserApplicationEntity>('MJ: User Applications', contextUser);
      userApp.NewRecord();
      userApp.UserID = user.ID;
      userApp.ApplicationID = invite.ApplicationID;
      userApp.Sequence = 0;
      userApp.IsActive = true;
      if (!(await userApp.Save())) {
        throw new Error(`user application save failed: ${userApp.LatestResult?.CompleteMessage ?? 'unknown'}`);
      }

      return { success: true, userId: user.ID, email, firstName, lastName, createdUser: { Entity: user, Role: role } };
    } catch (saveErr) {
      LogError(saveErr);
      const error = saveErr instanceof Error ? saveErr.message : String(saveErr);
      return {
        success: false,
        error,
        lostInsertRace: IsLostInsertRaceError(error),
      };
    }
  }

  /**
   * Idempotently ensures an existing user has the given role and app assignment, reading and
   * writing through `provider` (inside the redemption transaction). False when either read fails
   * or either write fails: inside a transaction a failed statement must end in a rollback, never in
   * a "successful" redemption whose commit quietly loses the work.
   */
  private async ensureRoleAndApp(userId: string, roleId: string, applicationId: string, contextUser: UserInfo, provider: DatabaseProviderBase): Promise<AssignmentOutcome> {
    try {
      const rv = RunView.FromMetadataProvider(provider);
      const quotedUserId = `'${EscapeSQLString(userId)}'`;
      const [roleRes, appRes] = await rv.RunViews(
        [
          { EntityName: 'MJ: User Roles', ExtraFilter: `UserID = ${quotedUserId} AND RoleID = '${EscapeSQLString(roleId)}'`, ResultType: 'simple' },
          { EntityName: 'MJ: User Applications', ExtraFilter: `UserID = ${quotedUserId} AND ApplicationID = '${EscapeSQLString(applicationId)}'`, ResultType: 'simple' },
        ],
        contextUser,
      );
      if (!roleRes.Success || !appRes.Success) {
        LogError(`[MagicLink] Could not read the role/application assignments of user ${userId}: ${roleRes.ErrorMessage ?? appRes.ErrorMessage ?? 'unknown'}`);
        return { Ok: false, LostInsertRace: false };
      }

      if ((roleRes.Results?.length ?? 0) === 0) {
        const userRole = await provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', contextUser);
        userRole.NewRecord();
        userRole.UserID = userId;
        userRole.RoleID = roleId;
        if (!(await userRole.Save())) {
          LogError(`[MagicLink] Failed to add role to existing user: ${userRole.LatestResult?.CompleteMessage}`);
          return { Ok: false, LostInsertRace: this.lostInsertRace(userRole.LatestResult) };
        }
      }

      if ((appRes.Results?.length ?? 0) === 0) {
        const userApp = await provider.GetEntityObject<MJUserApplicationEntity>('MJ: User Applications', contextUser);
        userApp.NewRecord();
        userApp.UserID = userId;
        userApp.ApplicationID = applicationId;
        userApp.Sequence = 0;
        userApp.IsActive = true;
        if (!(await userApp.Save())) {
          LogError(`[MagicLink] Failed to add application to existing user: ${userApp.LatestResult?.CompleteMessage}`);
          return { Ok: false, LostInsertRace: this.lostInsertRace(userApp.LatestResult) };
        }
      }

      return { Ok: true, LostInsertRace: false };
    } catch (e) {
      LogError(e);
      return { Ok: false, LostInsertRace: IsLostInsertRaceError(e instanceof Error ? e.message : String(e)) };
    }
  }

  /**
   * Whether a failed save lost an insert race: its typed unique violation (the only signal for a
   * PostgreSQL save, whose message reads "A User with this Email already exists."), or a message
   * that reads as a unique key or deadlock victim.
   */
  private lostInsertRace(result: BaseEntityResult | null | undefined): boolean {
    return IsUniqueViolation(result) || IsLostInsertRaceError(result?.CompleteMessage ?? '');
  }

  /**
   * Ensures the invite's role can reach the application, without changing who else can.
   *
   * An application with no `MJ: Application Roles` rows is OPEN: every user reaches it. Writing
   * its first row would turn it into an allowlist of that one role and revoke it from everyone
   * else, so redemption never creates the first row; the invitee reaches an open application
   * through open mode. An application that already has rows (an allowlist) gets the invited role
   * added once, as before.
   */
  private async ensureAppAccess(roleId: string, applicationId: string, contextUser: UserInfo): Promise<void> {
    try {
      const rv = new RunView();
      const res = await rv.RunView<{ ID: string; RoleID: string }>(
        {
          EntityName: 'MJ: Application Roles',
          ExtraFilter: `ApplicationID = '${EscapeSQLString(applicationId)}'`,
          Fields: ['ID', 'RoleID'],
          ResultType: 'simple',
        },
        contextUser,
      );
      if (!res.Success) {
        LogError(`[MagicLink] Could not read Application Roles for application ${applicationId}: ${res.ErrorMessage ?? 'unknown'}`);
        return;
      }
      const decision = DecideAppAccessGrant(res.Results ?? [], roleId);
      if (decision === 'open') {
        LogStatus(`[MagicLink] Application ${applicationId} is open (no Application Roles); role ${roleId} reaches it without a grant.`);
        return;
      }
      if (decision === 'already-granted') {
        return;
      }
      const md = new Metadata(); // global-provider-ok: server-side magic-link provisioning; runs under the server's single default provider
      const appRole = await md.GetEntityObject<MJApplicationRoleEntity>('MJ: Application Roles', contextUser);
      appRole.NewRecord();
      appRole.ApplicationID = applicationId;
      appRole.RoleID = roleId;
      appRole.CanAccess = true;
      appRole.CanAdmin = false;
      if (await appRole.Save()) {
        LogStatus(`[MagicLink] Granted role ${roleId} access to allowlisted application ${applicationId}.`);
      } else {
        LogError(`[MagicLink] Failed to grant app access: ${appRole.LatestResult?.CompleteMessage ?? 'unknown'}`);
      }
    } catch (e) {
      LogError(e);
    }
  }

  /**
   * Atomically consumes one use of the invite with a single guarded UPDATE that re-checks every
   * eligibility condition (Active, not exhausted, not expired) at the DB level, so the increment and
   * the guard are one atomic operation. Concurrent redemptions of a single-use link race on the row
   * and exactly one gets the row back.
   *
   * The statement differs per platform because the grants do:
   * - **SQL Server** calls {@link CONSUME_INVITE_PROC} (`EXEC … @ID=@p0`). Runtime roles have
   *   EXECUTE on procedures but no DML on base tables (#4753).
   * - **PostgreSQL** runs {@link BuildConsumeInvitePostgresSQL}'s `UPDATE … RETURNING` directly.
   *   Runtime roles hold table DML there, and no PG counterpart of the procedure exists.
   * The ID is always a bound parameter.
   *
   * Returns `'won'` (this call consumed a use), `'lost'` (the guard matched nothing: consumed,
   * revoked or expired concurrently) or `'failed'` (the statement never ran — permissions, a missing
   * procedure, a connection error). `'failed'` is kept distinct from `'lost'` on purpose: collapsing
   * them is what made #4753's permission error surface to users as "already redeemed".
   */
  private async consumeInvite(invite: MJMagicLinkInviteEntity, provider: DatabaseProviderBase, contextUser: UserInfo): Promise<ConsumeOutcome> {
    const isPg = provider.PlatformKey === 'postgresql';
    const statement = isPg ? `PostgreSQL guarded UPDATE on ${INVITE_TABLE}` : CONSUME_INVITE_PROC;
    try {
      const sql = isPg
        ? BuildConsumeInvitePostgresSQL(`${provider.MJCoreSchemaName}.${INVITE_TABLE}`)
        : provider.Dialect.ProcedureCallSyntax(provider.MJCoreSchemaName, CONSUME_INVITE_PROC, [`@ID=${provider.BuildParameterPlaceholder(0)}`]);
      const rows = await provider.ExecuteSQL<{ ID: string }>(sql, [invite.ID], { isMutation: true, description: `MagicLink ${statement}` }, contextUser);
      if (!Array.isArray(rows)) {
        LogError(`[MagicLink] ${statement} returned no result set for invite ${invite.ID}; treating the consume as failed.`);
        return 'failed';
      }
      return rows.length === 1 ? 'won' : 'lost';
    } catch (e) {
      LogError(`[MagicLink] ${statement} FAILED for invite ${invite.ID} — the statement never ran, so this is NOT a lost race: ${e instanceof Error ? e.message : String(e)}`);
      return 'failed';
    }
  }

  /**
   * After the commit that created it: seeds the UserCache with the new user so the very next request
   * (carrying the minted JWT) resolves it without a full cache refresh, and logs the provisioning.
   */
  private announceCreatedUser(user: MJUserEntity, role: RoleInfo): void {
    try {
      this.pushUserToCache(user, role);
    } catch (e) {
      // The redemption has committed: its use is spent and the user exists, so the redeemer must
      // still get the session. Without the seed, the first request finds the user through FindUser.
      LogError(`[MagicLink] Could not add provisioned user ${user.Email} to the UserCache: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Deliberately NOT verbose-gated, unlike the MagicLink startup notices (2ddb865e40):
    // provisioning a new external account via magic-link redemption is a security-relevant
    // event that belongs in the default server log. At-scale deployments can revisit
    // tapering this if volume ever makes it noise. Logged only once the user is committed.
    LogStatus(`[MagicLink] Provisioned external user ${user.Email} with role '${role.Name}'.`);
  }

  /**
   * Puts a freshly created user into the UserCache with its single role. Keyed by ID
   * (`AddOrUpdateUser`), not appended: the commit also delivers the `MJ: Users` save to UserCache,
   * whose per-user reload may already have loaded this user, and an append would then leave two
   * entries for one ID.
   */
  private pushUserToCache(user: MJUserEntity, role: RoleInfo): void {
    const initData: MJUserEntityType & { UserRoles: { UserID: string; RoleName: string; RoleID: string }[] } = user.GetAll();
    initData.UserRoles = [{ UserID: user.ID, RoleName: role.Name, RoleID: role.ID }];
    const ui = new UserInfo(Metadata.Provider, initData); // global-provider-ok: redemption runs pre-auth, seeding the shared cache
    UserCache.Instance.AddOrUpdateUser(ui);
  }

  /**
   * True iff the invite's creator resolves to a still-active user. Used to
   * fail-closed at redeem time so a deactivated/removed inviter's outstanding
   * links stop working. A missing/blank CreatedByUserID is treated as inactive.
   */
  private isInviterActive(createdByUserId: string | null | undefined): boolean {
    if (!createdByUserId) {
      return false;
    }
    const inviter = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, createdByUserId));
    return !!inviter && inviter.IsActive === true;
  }

  /** Resolves the user whose context provisions magic-link users. */
  private resolveProvisioningContextUser(): UserInfo | null {
    const candidate = this.config.contextUserForProvisioning || configInfo.userHandling?.contextUserForNewUserCreation;
    return ResolveConfiguredPrincipal(candidate, 'MagicLink');
  }

  /** Sends the invite email via the configured communication provider. Best-effort. */
  private async sendInviteEmail(email: string, redemptionUrl: string, appName: string, contextUser: UserInfo): Promise<boolean> {
    try {
      const engine = CommunicationEngine.Instance;
      await engine.Config(false, contextUser);

      const msg = new Message();
      msg.From = this.config.fromAddress ?? '';
      msg.To = email;
      msg.ContainsSecrets = true;
      const escapedAppName = escapeHtmlValue(appName);
      const escapedRedemptionUrl = escapeHtmlValue(redemptionUrl);
      msg.Subject = `You've been invited to ${appName}`;
      msg.Body = `You've been invited to access ${appName}. Open this link to sign in:\n\n${redemptionUrl}\n\nThis link is single-use and will expire.`;
      msg.HTMLBody =
        `<p>You've been invited to access <strong>${escapedAppName}</strong>.</p>` +
        `<p><a href="${escapedRedemptionUrl}">Click here to sign in</a></p>` +
        `<p>This link is single-use and will expire.</p>`;

      const result = await engine.SendSingleMessage(this.config.communicationProvider!, 'Email', msg);
      if (!result?.Success) {
        LogError(`[MagicLink] Email send failed: ${result?.Error ?? 'unknown error'}`);
        return false;
      }
      return true;
    } catch (e) {
      LogError(`[MagicLink] Email send threw: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  }
}

function isRunViewProvider(provider: IMetadataProvider | undefined): provider is IMetadataProvider & IRunViewProvider {
  return provider != null && 'RunView' in provider && typeof (provider as Partial<IRunViewProvider>).RunView === 'function';
}

function escapeHtmlValue(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createRunViewForProvider(provider: IMetadataProvider | undefined): RunView {
  return isRunViewProvider(provider) ? new RunView(provider) : new RunView();
}
