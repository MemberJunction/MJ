import {
  IMetadataProvider,
  LogError,
  Metadata,
  RunView,
  UserInfo,
  UserRoleInfo,
  WellKnownUserSource,
} from '@memberjunction/core';
import {
  ConsumeEntityShareNotificationDispatched,
  CreateShareNotification,
  MJListEntity,
  MJListInvitationEntity,
  MJResourcePermissionEntity,
  MJUserEntity,
  ResourceTypeEngine,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { EmitListAuditLog, type ListAuditLogEntry } from './listAuditLog';
import type {
  AcceptInvitationResult,
  InviteResult,
  ListShareSummary,
  SharePermissionLevel,
  SharedListSummary,
  ShareResult,
  ShareResultCode,
  ShareTarget,
} from '@memberjunction/lists-base';

/**
 * @memberjunction/lists — sharing surface.
 *
 * Sharing has two parallel paths:
 *
 *   1. **Direct share** — the recipient already has an MJ user account.
 *      We write a row to `MJResourcePermission` immediately, scoped to
 *      the List resource type. Either a user (`Type='User'`) or a role
 *      (`Type='Role'`) target.
 *
 *   2. **Email invitation** — the recipient may or may not have an
 *      account yet. We write a row to `MJ: List Invitations` with a
 *      signed token + expiry; `AcceptInvitation` later promotes that
 *      pending invite into a real `MJResourcePermission`.
 *
 * Every mutation also emits an `MJ: Audit Logs` entry — type names are
 * resolved through `AuditLogTypeEngine.ByName(...)` at runtime so the
 * seed data is the source of truth, not hardcoded UUIDs. Same pattern
 * (`ResourceTypeEngine.ByName(...)`) for the `MJ: Resource Types` row
 * that scopes `MJResourcePermission` records to the List resource type.
 */

/** Default invitation TTL: 7 days. The plan calls for tunable expiry but
 * keeps the spec simple — overridable at call time. */
export const DEFAULT_INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Name of the row in `MJ: Resource Types` that scopes List shares.
 * Centralized so a rename in the seed data is a one-line fix here, not
 * a grep across the codebase.
 */
const LIST_RESOURCE_TYPE_NAME = 'Lists';

/** Names of the rows in `MJ: Audit Log Types` for the seven list-sharing events. */
const LIST_AUDIT_LOG_TYPE_NAMES = {
  Shared: 'List Shared',
  Unshared: 'List Unshared',
  InvitationSent: 'List Invitation Sent',
  InvitationAccepted: 'List Invitation Accepted',
  InvitationRevoked: 'List Invitation Revoked',
} as const;

// ---------------------------------------------------------------------------
// ListSharing service
// ---------------------------------------------------------------------------

/**
 * Sharing engine. Public methods follow MJ PascalCase convention; private
 * helpers are camelCase. Mirrors the structure of `ListOperations`.
 */
export class ListSharing {
  private readonly contextUser: UserInfo;
  private readonly provider: IMetadataProvider | undefined;

  constructor(contextUser: UserInfo, provider?: IMetadataProvider) {
    this.contextUser = contextUser;
    this.provider = provider;
  }

  /**
   * Grant a direct share on a list to a user or role. Idempotent at the
   * (list, target) level — re-sharing the same target updates the
   * existing permission row's level rather than creating duplicates.
   */
  public async Share(args: {
    ListID: string;
    Target: ShareTarget;
    PermissionLevel: SharePermissionLevel;
  }): Promise<ShareResult> {
    return this.shareAs(args, this.contextUser, { emitShareNotification: true });
  }

  /**
   * Grants or updates a list share using the specified acting user context for
   * loading and saving the underlying `MJ: Resource Permissions` record.
   */
  private static readonly PERMISSION_LEVEL_RANK: Record<string, number> = {
    View: 1,
    Edit: 2,
    Owner: 3,
  };

  private async shareAs(
    args: {
      ListID: string;
      Target: ShareTarget;
      PermissionLevel: SharePermissionLevel;
    },
    actingUser: UserInfo,
    options: { emitShareNotification: boolean; neverDowngrade?: boolean },
  ): Promise<ShareResult> {
    try {
      const md = this.metadata();
      const existing = await this.findExistingPermission(args.ListID, args.Target, actingUser);

      const perm =
        existing ??
        (await md.GetEntityObject<MJResourcePermissionEntity>('MJ: Resource Permissions', actingUser));
      if (!existing) {
        perm.NewRecord();
        perm.ResourceTypeID = await this.getListResourceTypeId();
        perm.ResourceRecordID = args.ListID;
        perm.Type = args.Target.kind === 'user' ? 'User' : 'Role';
        if (args.Target.kind === 'user') perm.UserID = args.Target.userId;
        else perm.RoleID = args.Target.roleId;
        perm.SharedByUserID = actingUser.ID;
      }
      const existingRank = existing?.Status === 'Approved' && existing.PermissionLevel
        ? (ListSharing.PERMISSION_LEVEL_RANK[existing.PermissionLevel] ?? 0)
        : 0;
      const requestedRank = ListSharing.PERMISSION_LEVEL_RANK[args.PermissionLevel] ?? 0;
      const effectiveLevel: SharePermissionLevel =
        options.neverDowngrade && existingRank > requestedRank
          ? (existing!.PermissionLevel as SharePermissionLevel)
          : args.PermissionLevel;
      perm.PermissionLevel = effectiveLevel;
      perm.Status = 'Approved';

      const ok = await perm.Save();
      if (!ok) {
        return this.shareFailure('UNEXPECTED_ERROR', `Failed to grant permission: ${perm.LatestResult?.CompleteMessage ?? 'unknown'}`);
      }

      await this.emitAuditLog({
        Type: LIST_AUDIT_LOG_TYPE_NAMES.Shared,
        ListID: args.ListID,
        Description: `${actingUser.Name ?? actingUser.Email ?? actingUser.ID} shared list with ${args.Target.kind} ${this.targetId(args.Target)} as ${args.PermissionLevel}`,
        Details: { TargetKind: args.Target.kind, TargetID: this.targetId(args.Target), Level: args.PermissionLevel },
      });

      // Direct user shares route through the platform-wide share-notification
      // dispatcher — `@memberjunction/notifications` auto-registers a handler
      // that fans this out across the user's notification preferences (in-app
      // + email + SMS). Role-target shares are fan-out at the role level by
      // a separate worker; we don't try to enumerate every role member here.
      // Guard against duplicate dispatch when `MJResourcePermissionEntityExtended.Save()`
      // already fired the notification during `perm.Save()`.
      if (
        options.emitShareNotification &&
        args.Target.kind === 'user' &&
        !UUIDsEqual(args.Target.userId, actingUser.ID) &&
        !ConsumeEntityShareNotificationDispatched(perm)
      ) {
        await this.dispatchShareNotification(args.ListID, args.Target.userId, args.PermissionLevel, perm.ID);
      }

      return { Success: true, ResultCode: 'SUCCESS', Message: 'Permission granted', PermissionID: perm.ID };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      LogError(`ListSharing.Share failed: ${message}`);
      return this.shareFailure('UNEXPECTED_ERROR', message);
    }
  }

  /**
   * Revoke a previously-granted permission. We soft-revoke (Status =
   * 'Revoked') rather than hard-delete so the audit trail stays
   * meaningful — `GetSharesForList` filters out revoked rows by default.
   */
  public async Unshare(permissionId: string): Promise<ShareResult> {
    try {
      const md = this.metadata();
      const perm = await md.GetEntityObject<MJResourcePermissionEntity>('MJ: Resource Permissions', this.contextUser);
      const loaded = await perm.Load(permissionId);
      if (!loaded) return this.shareFailure('PERMISSION_NOT_FOUND', `Permission ${permissionId} not found`);

      const listId = perm.ResourceRecordID;
      const targetSnapshot = this.snapshotTarget(perm);
      perm.Status = 'Revoked';
      const ok = await perm.Save();
      if (!ok) {
        return this.shareFailure('UNEXPECTED_ERROR', `Failed to revoke: ${perm.LatestResult?.CompleteMessage ?? 'unknown'}`);
      }

      await this.emitAuditLog({
        Type: LIST_AUDIT_LOG_TYPE_NAMES.Unshared,
        ListID: listId,
        Description: `${this.contextUser.Name ?? this.contextUser.Email} revoked permission ${permissionId}`,
        Details: targetSnapshot,
      });
      return { Success: true, ResultCode: 'SUCCESS', Message: 'Permission revoked', PermissionID: perm.ID };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      LogError(`ListSharing.Unshare failed: ${message}`);
      return this.shareFailure('UNEXPECTED_ERROR', message);
    }
  }

  /**
   * Send an email invitation to share a list with someone — who may or
   * may not already have an MJ user account. We persist the invitation
   * with a random token + expiry; the recipient later calls
   * `AcceptInvitation(token)` to promote it into a real
   * `MJResourcePermission`.
   */
  public async Invite(args: {
    ListID: string;
    Email: string;
    Role: 'Editor' | 'Viewer';
    TtlMs?: number;
  }): Promise<InviteResult> {
    if (!args.Email || !args.Email.includes('@')) {
      return { Success: false, ResultCode: 'INVALID_PARAMETER', Message: 'Email is required' };
    }
    try {
      const md = this.metadata();
      const inv = await md.GetEntityObject<MJListInvitationEntity>('MJ: List Invitations', this.contextUser);
      inv.NewRecord();
      inv.ListID = args.ListID;
      inv.Email = args.Email;
      inv.Role = args.Role;
      inv.Token = this.generateInvitationToken();
      inv.ExpiresAt = new Date(Date.now() + (args.TtlMs ?? DEFAULT_INVITATION_TTL_MS));
      inv.CreatedByUserID = this.contextUser.ID;
      inv.Status = 'Pending';

      const ok = await inv.Save();
      if (!ok) {
        return {
          Success: false,
          ResultCode: 'UNEXPECTED_ERROR',
          Message: `Failed to create invitation: ${inv.LatestResult?.CompleteMessage ?? 'unknown'}`,
        };
      }

      await this.emitAuditLog({
        Type: LIST_AUDIT_LOG_TYPE_NAMES.InvitationSent,
        ListID: args.ListID,
        Description: `${this.contextUser.Name ?? this.contextUser.Email} invited ${args.Email} (${args.Role})`,
        Details: { Email: args.Email, Role: args.Role, InvitationID: inv.ID },
      });

      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Message: `Invitation sent to ${args.Email}`,
        InvitationID: inv.ID,
        Token: inv.Token,
        ExpiresAt: inv.ExpiresAt,
      };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      LogError(`ListSharing.Invite failed: ${message}`);
      return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: message };
    }
  }

  /**
   * Accept an invitation by its token. The caller becomes the recipient
   * (we read `contextUser`); the invitation's email must match the
   * caller's email — protects against token interception by a different
   * MJ account.
   *
   * On success: creates the `MJResourcePermission` and marks the
   * invitation `Accepted`.
   */
  public async AcceptInvitation(token: string): Promise<AcceptInvitationResult> {
    try {
      const md = this.metadata();
      const rv = this.runView();
      const lookup = await rv.RunView<MJListInvitationEntity>({
        EntityName: 'MJ: List Invitations',
        ExtraFilter: `Token='${this.escape(token)}'`,
        ResultType: 'entity_object',
      }, this.contextUser);

      if (!lookup.Success || !lookup.Results || lookup.Results.length === 0) {
        return { Success: false, ResultCode: 'INVITATION_NOT_FOUND', Message: 'Invitation not found' };
      }
      const inv = lookup.Results[0];

      if (inv.Status === 'Revoked') {
        return { Success: false, ResultCode: 'INVITATION_REVOKED', Message: 'Invitation has been revoked' };
      }
      if (inv.Status === 'Accepted') {
        return { Success: false, ResultCode: 'INVITATION_ALREADY_USED', Message: 'Invitation has already been accepted' };
      }
      if (inv.ExpiresAt.getTime() < Date.now()) {
        // Mark expired so subsequent reads see consistent state.
        inv.Status = 'Expired';
        await inv.Save();
        return { Success: false, ResultCode: 'INVITATION_EXPIRED', Message: 'Invitation has expired' };
      }

      // Email-match check — best-effort: if context user has no email we
      // skip and rely on the token itself as the auth gate.
      const callerEmail = this.contextUser.Email?.toLowerCase();
      if (callerEmail && inv.Email.toLowerCase() !== callerEmail) {
        return {
          Success: false,
          ResultCode: 'EMAIL_RECIPIENT_NOT_FOUND',
          Message: `Invitation was for ${inv.Email} but caller is ${this.contextUser.Email}`,
        };
      }

      const grantorUser = await this.resolveInvitationGrantor(inv.CreatedByUserID);
      const share = await this.shareAs(
        {
          ListID: inv.ListID,
          Target: { kind: 'user', userId: this.contextUser.ID },
          PermissionLevel: inv.Role === 'Editor' ? 'Edit' : 'View',
        },
        grantorUser,
        { emitShareNotification: false, neverDowngrade: true },
      );
      if (!share.Success) {
        return { Success: false, ResultCode: share.ResultCode, Message: share.Message };
      }

      inv.Status = 'Accepted';
      await inv.Save();

      await this.emitAuditLog({
        Type: LIST_AUDIT_LOG_TYPE_NAMES.InvitationAccepted,
        ListID: inv.ListID,
        Description: `${this.contextUser.Name ?? this.contextUser.Email} accepted invitation ${inv.ID}`,
        Details: { InvitationID: inv.ID, GrantedPermissionID: share.PermissionID },
      });

      return {
        Success: true,
        ResultCode: 'SUCCESS',
        Message: 'Invitation accepted',
        PermissionID: share.PermissionID,
        ListID: inv.ListID,
      };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      LogError(`ListSharing.AcceptInvitation failed: ${message}`);
      return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: message };
    }
  }

  /**
   * Revoke a pending invitation. No-op if already accepted (the resulting
   * permission can still be `Unshare`d separately).
   */
  public async RevokeInvitation(invitationId: string): Promise<ShareResult> {
    try {
      const md = this.metadata();
      const inv = await md.GetEntityObject<MJListInvitationEntity>('MJ: List Invitations', this.contextUser);
      const loaded = await inv.Load(invitationId);
      if (!loaded) return this.shareFailure('INVITATION_NOT_FOUND', `Invitation ${invitationId} not found`);
      if (inv.Status === 'Accepted') {
        return this.shareFailure(
          'INVITATION_ALREADY_USED',
          'Invitation already accepted — Unshare the resulting permission instead',
        );
      }
      inv.Status = 'Revoked';
      const ok = await inv.Save();
      if (!ok) {
        return this.shareFailure('UNEXPECTED_ERROR', `Failed to revoke: ${inv.LatestResult?.CompleteMessage ?? 'unknown'}`);
      }
      await this.emitAuditLog({
        Type: LIST_AUDIT_LOG_TYPE_NAMES.InvitationRevoked,
        ListID: inv.ListID,
        Description: `${this.contextUser.Name ?? this.contextUser.Email} revoked invitation ${inv.ID}`,
        Details: { InvitationID: inv.ID, Email: inv.Email },
      });
      return { Success: true, ResultCode: 'SUCCESS', Message: 'Invitation revoked' };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      LogError(`ListSharing.RevokeInvitation failed: ${message}`);
      return this.shareFailure('UNEXPECTED_ERROR', message);
    }
  }

  /**
   * Return the current (non-revoked) shares for a list — both user and
   * role grants, mapped into the canonical `ListShareSummary` shape.
   */
  public async GetSharesForList(listId: string): Promise<ListShareSummary[]> {
    const resourceTypeId = await this.getListResourceTypeId();
    const rv = this.runView();
    const result = await rv.RunView<MJResourcePermissionEntity>({
      EntityName: 'MJ: Resource Permissions',
      ExtraFilter: `ResourceTypeID='${resourceTypeId}' AND ResourceRecordID='${this.escape(listId)}' AND Status<>'Revoked'`,
      OrderBy: '__mj_CreatedAt DESC',
      ResultType: 'entity_object',
    }, this.contextUser);
    if (!result.Success || !result.Results) return [];
    return result.Results.map((p) => this.toShareSummary(p));
  }

  /**
   * Resolve the effective permission level the context user has on a
   * list. Returns `'Owner'` if they created the list (UserID match);
   * otherwise checks for a direct user share. Role-based shares are
   * resolved by `ResourcePermissionEngine` server-side — we return null
   * here to indicate "no direct share" and let the caller fall back if
   * needed. Phase 2 ships with direct user-shares only.
   */
  public async ResolveEffectivePermission(listId: string): Promise<SharePermissionLevel | null> {
    try {
      const md = this.metadata();
      const list = await md.GetEntityObject<MJListEntity>('MJ: Lists', this.contextUser);
      const loaded = await list.Load(listId);
      if (!loaded) return null;
      if (UUIDsEqual(list.UserID, this.contextUser.ID)) return 'Owner';

      const resourceTypeId = await this.getListResourceTypeId();
      const rv = this.runView();
      const result = await rv.RunView<MJResourcePermissionEntity>({
        EntityName: 'MJ: Resource Permissions',
        ExtraFilter: `ResourceTypeID='${resourceTypeId}' AND ResourceRecordID='${this.escape(listId)}' AND Type='User' AND UserID='${this.contextUser.ID}' AND Status='Approved'`,
        ResultType: 'entity_object',
      }, this.contextUser);
      if (!result.Success || !result.Results || result.Results.length === 0) return null;
      return (result.Results[0].PermissionLevel ?? null) as SharePermissionLevel | null;
    } catch (e) {
      LogError(`ResolveEffectivePermission failed for list ${listId}: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  /**
   * Return all lists currently shared with the context user. Role-based
   * shares are deferred to a future iteration — Phase 2 ships with
   * direct user-level shares only.
   */
  public async GetListsSharedWithUser(): Promise<SharedListSummary[]> {
    const resourceTypeId = await this.getListResourceTypeId();
    const rv = this.runView();
    const result = await rv.RunView<MJResourcePermissionEntity>({
      EntityName: 'MJ: Resource Permissions',
      ExtraFilter: `ResourceTypeID='${resourceTypeId}' AND Type='User' AND UserID='${this.contextUser.ID}' AND Status='Approved'`,
      OrderBy: '__mj_CreatedAt DESC',
      ResultType: 'entity_object',
    }, this.contextUser);
    if (!result.Success || !result.Results) return [];
    // Resolve list names in one pass via a single RunView. Avoids an N+1.
    const listIds = result.Results.map((p) => p.ResourceRecordID);
    if (listIds.length === 0) return [];
    const filter = listIds.map((id) => `'${this.escape(id)}'`).join(',');
    const listLookup = await rv.RunView<{ ID: string; Name: string }>({
      EntityName: 'MJ: Lists',
      ExtraFilter: `ID IN (${filter})`,
      Fields: ['ID', 'Name'],
      ResultType: 'simple',
    }, this.contextUser);
    const nameById = new UUIDMap<string>();
    if (listLookup.Success && listLookup.Results) {
      for (const row of listLookup.Results) {
        nameById.Set(String(row.ID), String(row.Name));
      }
    }
    return result.Results.map((p) => ({
      ListID: p.ResourceRecordID,
      ListName: nameById.Get(p.ResourceRecordID) ?? '(unknown list)',
      PermissionLevel: (p.PermissionLevel ?? 'View') as SharePermissionLevel,
      SharedByUserID: p.SharedByUserID,
      SharedAt: p.__mj_CreatedAt,
    }));
  }

  // ---------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------

  private async findExistingPermission(
    listId: string,
    target: ShareTarget,
    contextUser: UserInfo = this.contextUser,
  ): Promise<MJResourcePermissionEntity | null> {
    const rv = this.runView();
    const targetClause =
      target.kind === 'user'
        ? `Type='User' AND UserID='${this.escape(target.userId)}'`
        : `Type='Role' AND RoleID='${this.escape(target.roleId)}'`;
    const resourceTypeId = await this.getListResourceTypeId();
    const result = await rv.RunView<MJResourcePermissionEntity>({
      EntityName: 'MJ: Resource Permissions',
      ExtraFilter: `ResourceTypeID='${resourceTypeId}' AND ResourceRecordID='${this.escape(listId)}' AND ${targetClause}`,
      ResultType: 'entity_object',
    }, contextUser);
    if (!result.Success || !result.Results || result.Results.length === 0) return null;
    return result.Results[0];
  }

  /**
   * Resolves the acting user context used to grant or upgrade a list permission
   * after an invitation is validated. Loads the inviter with their roles when
   * available, falling back to the system user or caller context.
   */
  private async resolveInvitationGrantor(inviterUserId: string | null | undefined): Promise<UserInfo> {
    const systemUser = await this.getSystemUser();
    if (!inviterUserId) {
      return systemUser ?? this.contextUser;
    }
    if (UUIDsEqual(inviterUserId, this.contextUser.ID)) {
      return this.contextUser;
    }

    const lookupUser = systemUser ?? this.contextUser;
    try {
      const rv = this.runView();
      const escapedId = this.escape(inviterUserId);
      const [userResult, rolesResult] = await Promise.all([
        rv.RunView<Record<string, unknown>>(
          {
            EntityName: 'MJ: Users',
            ExtraFilter: `ID='${escapedId}'`,
            MaxRows: 1,
            ResultType: 'simple',
          },
          lookupUser,
        ),
        rv.RunView<Record<string, unknown>>(
          {
            EntityName: 'MJ: User Roles',
            ExtraFilter: `UserID='${escapedId}'`,
            ResultType: 'simple',
          },
          lookupUser,
        ),
      ]);

      const userRow =
        userResult.Success && userResult.Results && userResult.Results.length > 0
          ? userResult.Results[0]
          : null;
      if (userRow) {
        const roleRows = rolesResult.Success && rolesResult.Results ? rolesResult.Results : [];
        const userRoles = roleRows.map((row) => new UserRoleInfo(row));
        const provider = this.provider ?? Metadata.Provider;
        return new UserInfo(provider, { ...userRow, UserRoles: userRoles });
      }
    } catch (e) {
      LogError(
        `ListSharing.resolveInvitationGrantor failed for user ${inviterUserId}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    return systemUser ?? this.contextUser;
  }

  private async getSystemUser(): Promise<UserInfo | null> {
    try {
      const provider = this.provider ?? Metadata.Provider;
      if (!provider || !WellKnownUserSource?.Instance) {
        return null;
      }
      return await WellKnownUserSource.Instance.GetSystemUser(provider);
    } catch {
      return null;
    }
  }

  private toShareSummary(p: MJResourcePermissionEntity): ListShareSummary {
    const target: ShareTarget =
      p.Type === 'User'
        ? { kind: 'user', userId: p.UserID! }
        : { kind: 'role', roleId: p.RoleID! };
    return {
      PermissionID: p.ID,
      ListID: p.ResourceRecordID,
      Target: target,
      PermissionLevel: (p.PermissionLevel ?? 'View') as SharePermissionLevel,
      Status: p.Status,
      SharedByUserID: p.SharedByUserID,
      CreatedAt: p.__mj_CreatedAt,
    };
  }

  private snapshotTarget(p: MJResourcePermissionEntity): Record<string, string | null> {
    return {
      TargetKind: p.Type === 'User' ? 'user' : 'role',
      TargetID: p.Type === 'User' ? p.UserID : p.RoleID,
      Level: p.PermissionLevel,
    };
  }

  private targetId(target: ShareTarget): string {
    return target.kind === 'user' ? target.userId : target.roleId;
  }

  /**
   * Generate a 32-byte URL-safe random token for invitations. 256 bits of
   * entropy is overkill for a 7-day TTL but cheap, and keeps the token
   * unguessable even if the database leaks Statuses/Emails separately.
   *
   * Uses the Web Crypto API (`globalThis.crypto.getRandomValues`) so the
   * function works identically in Node 19+ and browser bundles — without
   * the `node:crypto` import that breaks browser-side bundling.
   */
  private generateInvitationToken(): string {
    const bytes = new Uint8Array(32);
    globalThis.crypto.getRandomValues(bytes);
    // Base64-URL: standard base64 then swap `+` `/` and strip `=` padding.
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    const b64 = (typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64'));
    return b64.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  }

  /**
   * Resolve the `MJ: Resource Types.ID` for the row named "Lists" via the
   * shared `ResourceTypeEngine`. Throws if missing — that indicates a
   * misconfigured environment (seed data never pushed) and we'd rather
   * fail loud than write `MJResourcePermission` rows with an undefined
   * `ResourceTypeID`. Engine `Config()` is idempotent.
   */
  private async getListResourceTypeId(): Promise<string> {
    await ResourceTypeEngine.Instance.Config(false, this.contextUser, this.provider);
    const rt = ResourceTypeEngine.Instance.ByName(LIST_RESOURCE_TYPE_NAME);
    if (!rt) {
      throw new Error(
        `MJ: Resource Types row "${LIST_RESOURCE_TYPE_NAME}" not found. ` +
          `Seed metadata/resource-types/ via 'mj sync push' before using ListSharing.`,
      );
    }
    return rt.ID;
  }

  /**
   * Best-effort audit-log emit through the shared List audit writer. It never fails the parent
   * operation; a failure is logged so the discrepancy is observable.
   */
  private async emitAuditLog(args: ListAuditLogEntry): Promise<void> {
    await EmitListAuditLog(args, this.metadata(), this.contextUser, this.provider);
  }

  /**
   * Fire-and-forget share notification via the platform-wide dispatcher.
   * If the recipient has notification preferences for email, MJServer's
   * registered handler will send an email; if they prefer in-app only,
   * a `MJ: User Notifications` row is written instead. Either way the
   * share itself has already succeeded — a notification failure is logged
   * (inside `CreateShareNotification`) but does not propagate.
   *
   * Pre-condition: this is only called for `Target.kind === 'user'` and
   * never for self-shares (the caller guards both).
   */
  private async dispatchShareNotification(
    listId: string,
    granteeUserId: string,
    level: SharePermissionLevel,
    permissionId?: string,
  ): Promise<void> {
    try {
      const md = this.metadata();
      // Resolve the list name for the notification copy. Best-effort — if
      // it fails, the dispatcher falls back to a generic "shared a list".
      let listName: string | undefined;
      try {
        const list = await md.GetEntityObject<MJListEntity>('MJ: Lists', this.contextUser);
        const loaded = await list.Load(listId);
        if (loaded) listName = list.Name;
      } catch {
        // ignore — listName stays undefined
      }
      await CreateShareNotification({
        Provider: this.provider ?? Metadata.Provider,
        ContextUser: this.contextUser,
        GrantorUserID: this.contextUser.ID,
        GranteeUserID: granteeUserId,
        ResourceTypeLabel: 'List',
        ResourceTypeName: 'Lists',
        ResourceName: listName,
        ResourceRecordID: listId,
        PermissionLevel: level,
        ActionsSummary: `${level} access`,
        ExtraConfiguration: {
          type: 'list',
          listId,
          ResourceRecordID: listId,
          ...(permissionId ? { ResourcePermissionID: permissionId } : {}),
          PermissionLevel: level,
        },
      });
    } catch (e) {
      LogError(`dispatchShareNotification failed for list ${listId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private shareFailure(code: ShareResultCode, message: string): ShareResult {
    return { Success: false, ResultCode: code, Message: message };
  }

  /** Escape a value for inline-literal use in `ExtraFilter`. */
  private escape(value: string): string {
    return EscapeSQLString(value);
  }

  private metadata(): IMetadataProvider | Metadata {
    return this.provider ?? new Metadata();
  }

  private runView(): RunView {
    return this.provider ? RunView.FromMetadataProvider(this.provider) : new RunView();
  }
}

// Re-export the user entity so consumers don't have to dual-import; some
// callers (e.g. the resolver's recipient-resolve path) need it. Kept thin
// to avoid pulling unnecessary surface into the public API.
export type { MJUserEntity };
