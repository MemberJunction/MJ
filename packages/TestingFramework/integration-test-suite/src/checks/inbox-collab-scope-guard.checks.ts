/**
 * @fileoverview Integration check bundle `'inbox-collab-scope-guard'` (`IT269`) — Real-database
 * (SQL Server & PostgreSQL) deterministic verification that `MJCollaborationInboxProvider` and
 * `InboxService` strictly exclude application-scoped (`ApplicationScope = 'Application'`),
 * application-bound (`ApplicationScope = 'Both'` / non-null `ApplicationID`), and
 * `SystemUser`-owned `MJ: Conversations` at sync time, AND fail closed at read-through,
 * list/search, reaction, audience preview, and reply/dispatch boundaries even when a
 * pre-existing legacy `MJ: Inbox Threads` row points to an application-scoped conversation.
 *
 * Uses disposable isolated fixture users and cleans up unconditionally in `finally`.
 */
import { randomUUID } from 'node:crypto';
import { DatabaseProviderBase, LogError, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import type {
  MJApplicationEntity,
  MJConversationDetailEntity,
  MJConversationEntity,
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
  MJInboxMessageEntity,
  MJInboxThreadEntity,
  MJResourcePermissionEntity,
  MJUserEntity,
  MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
  INBOX_CONVERSATION_SCOPE_RESTRICTED_ERROR_CODE,
  InboxService,
  LoadInboxServer,
  MJCollaborationInboxProvider,
  RunInInboxServerWriteScope,
  type InboxChannelProviderContext,
} from '@memberjunction/inbox-server';
import {
  Assert,
  AssertEqual,
  IntegrationCheckRegistry,
  type IntegrationCheckContext,
  type NamedCheck,
} from '@memberjunction/testing-integration';
import {
  DeleteRecordChangesForEntityRecord,
  DeleteRecordChangesForUser,
  ExecDialectSQL,
  QuoteIdent,
  QuoteTable,
} from './canon-wave2-security.fixtures.js';
import { DeleteInboxDataForAccount } from './inbox-management-skill.checks.js';

const BUNDLE_NAME = 'inbox-collab-scope-guard';
const CONVERSATIONS_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';
const IT269_HMAC_SECRET = 'it269-collab-scope-guard-deterministic-hmac-secret';
const FLUSH_FUTURE_OFFSET_MS = 10 * 60 * 1000; // 10 minutes past now so any queued undo grace window is due immediately

async function resolveSystemUser(ctx: IntegrationCheckContext): Promise<UserInfo> {
  const sys =
    (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ??
    UserCache.Instance.GetSystemUser();
  Assert(sys != null, 'IT269: system user must be available');
  return sys!;
}

async function lookupRoleIdByName(ctx: IntegrationCheckContext, roleName: string): Promise<string> {
  const roleTable = QuoteTable(ctx, 'Role');
  const idCol = QuoteIdent(ctx, 'ID');
  const nameCol = QuoteIdent(ctx, 'Name');
  const rows = await ExecDialectSQL<{ ID: string }>(
    ctx,
    `SELECT ${idCol} AS ${idCol} FROM ${roleTable} WHERE LOWER(${nameCol}) = LOWER('${EscapeSQLString(roleName)}')`,
  );
  Assert(rows.length > 0, `IT269: standard role '${roleName}' must exist in database`);
  return rows[0]!.ID;
}

async function createIsolatedFixtureUser(
  ctx: IntegrationCheckContext,
  sysUser: UserInfo,
  label: string,
  suffix: string,
): Promise<{ User: UserInfo; Cleanup: () => Promise<void> }> {
  const userRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', sysUser);
  userRec.NewRecord();
  userRec.Name = `it269-${label}-${suffix}`.slice(0, 100);
  userRec.FirstName = label;
  userRec.LastName = `IT269-${suffix}`;
  userRec.Email = `${label.toLowerCase()}.it269.${suffix}@it269-collab.example`;
  userRec.Type = 'Owner';
  userRec.IsActive = true;
  Assert(
    await userRec.Save(),
    `IT269: failed creating fixture user ${label}: ${userRec.LatestResult?.CompleteMessage ?? 'unknown error'}`,
  );

  const cleanup = async (): Promise<void> => {
    const safeUserId = EscapeSQLString(userRec.ID);
    const runSubquery = `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'AIAgentRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`;
    await ExecDialectSQL(
      ctx,
      `UPDATE ${QuoteTable(ctx, 'AIAgentRunStep')} SET ${QuoteIdent(ctx, 'ParentID')} = NULL, ${QuoteIdent(ctx, 'PayloadAtStartSourceStepID')} = NULL, ${QuoteIdent(ctx, 'PayloadAtEndSourceStepID')} = NULL WHERE ${QuoteIdent(ctx, 'AgentRunID')} IN (${runSubquery})`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'AIAgentRunStep')} WHERE ${QuoteIdent(ctx, 'AgentRunID')} IN (${runSubquery})`,
    );
    await ExecDialectSQL(
      ctx,
      `UPDATE ${QuoteTable(ctx, 'AIAgentRun')} SET ${QuoteIdent(ctx, 'ParentRunID')} = NULL, ${QuoteIdent(ctx, 'LastRunID')} = NULL WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'AIAgentRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `UPDATE ${QuoteTable(ctx, 'AIPromptRun')} SET ${QuoteIdent(ctx, 'ParentID')} = NULL, ${QuoteIdent(ctx, 'RerunFromPromptRunID')} = NULL, ${QuoteIdent(ctx, 'ChildPromptID')} = NULL WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'AIPromptRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'ActionExecutionLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'UserSetting')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'UserRole')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await DeleteRecordChangesForUser(ctx, userRec.ID);
    await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', userRec.ID);
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'User')} WHERE ${QuoteIdent(ctx, 'ID')} = '${safeUserId}'`,
    );
    await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
  };

  try {
    const roleId = await lookupRoleIdByName(ctx, 'UI');
    const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', sysUser);
    ur.NewRecord();
    ur.UserID = userRec.ID;
    ur.RoleID = roleId;
    Assert(
      await ur.Save(),
      `IT269: failed assigning UI role to fixture user ${label}: ${ur.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
    await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
    const loaded = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, userRec.ID));
    Assert(loaded != null, `IT269: fixture user ${label} missing from UserCache after refresh`);
    return { User: loaded!, Cleanup: cleanup };
  } catch (err) {
    await cleanup().catch((cleanupErr) => LogError(`IT269 fixture init rollback error: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`));
    throw err;
  }
}

async function resolveSeededApplicationId(ctx: IntegrationCheckContext, sysUser: UserInfo): Promise<string> {
  const rv = RunView.FromMetadataProvider(ctx.Provider);
  const res = await rv.RunView<Pick<MJApplicationEntity, 'ID'>>(
    {
      EntityName: 'MJ: Applications',
      Fields: ['ID'],
      MaxRows: 1,
      ResultType: 'simple',
    },
    sysUser,
  );
  Assert(res.Success && res.Results.length === 1, 'IT269: expected at least one seeded MJ: Applications row');
  return res.Results[0]!.ID;
}

async function resolveCollaborationChannelType(
  ctx: IntegrationCheckContext,
  sysUser: UserInfo,
): Promise<MJInboxChannelTypeEntity> {
  const rv = RunView.FromMetadataProvider(ctx.Provider);
  const res = await rv.RunView<MJInboxChannelTypeEntity>(
    {
      EntityName: 'MJ: Inbox Channel Types',
      ExtraFilter: "DriverClass = 'MJCollaboration'",
      MaxRows: 1,
      BypassCache: true,
      ResultType: 'entity_object',
    },
    sysUser,
  );
  Assert(
    res.Success && res.Results.length === 1,
    `IT269: expected seeded MJCollaboration MJ: Inbox Channel Types row (${res.ErrorMessage ?? 'not found'})`,
  );
  return res.Results[0]!;
}

async function createConversationFixture(
  ctx: IntegrationCheckContext,
  actor: UserInfo,
  opts: {
    OwnerUserID: string;
    Name: string;
    ApplicationScope: MJConversationEntity['ApplicationScope'];
    ApplicationID: string | null;
  },
): Promise<MJConversationEntity> {
  const conv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', actor);
  conv.NewRecord();
  conv.UserID = opts.OwnerUserID;
  conv.Name = opts.Name;
  conv.IsArchived = false;
  conv.ApplicationScope = opts.ApplicationScope;
  conv.ApplicationID = opts.ApplicationID;
  Assert(
    await conv.Save(),
    `IT269: failed saving conversation '${opts.Name}': ${conv.LatestResult?.CompleteMessage ?? 'unknown error'}`,
  );
  return conv;
}

async function grantConversationEditPermission(
  ctx: IntegrationCheckContext,
  sharedBy: UserInfo,
  conversationId: string,
  targetUserId: string,
): Promise<string> {
  const perm = await ctx.Provider.GetEntityObject<MJResourcePermissionEntity>(
    'MJ: Resource Permissions',
    sharedBy,
  );
  perm.NewRecord();
  perm.ResourceTypeID = CONVERSATIONS_RESOURCE_TYPE_ID;
  perm.ResourceRecordID = conversationId;
  perm.Type = 'User';
  perm.UserID = targetUserId;
  perm.PermissionLevel = 'Edit';
  perm.Status = 'Approved';
  perm.SharedByUserID = sharedBy.ID;
  Assert(
    await perm.Save(),
    `IT269: failed saving conversation permission: ${perm.LatestResult?.CompleteMessage ?? 'unknown error'}`,
  );
  return perm.ID;
}

async function addConversationMessage(
  ctx: IntegrationCheckContext,
  actor: UserInfo,
  conversationId: string,
  senderUserId: string,
  message: string,
): Promise<MJConversationDetailEntity> {
  const detail = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>(
    'MJ: Conversation Details',
    actor,
  );
  detail.NewRecord();
  detail.ConversationID = conversationId;
  detail.UserID = senderUserId;
  detail.Role = 'User';
  detail.Status = 'Complete';
  detail.HiddenToUser = false;
  detail.Message = message;
  Assert(
    await detail.Save(),
    `IT269: failed saving conversation detail: ${detail.LatestResult?.CompleteMessage ?? 'unknown error'}`,
  );
  return detail;
}

async function createCollabAccount(
  ctx: IntegrationCheckContext,
  sysUser: UserInfo,
  channelTypeId: string,
  owner: UserInfo,
): Promise<MJInboxAccountEntity> {
  const acct = await ctx.Provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', sysUser);
  acct.NewRecord();
  acct.ChannelTypeID = channelTypeId;
  acct.OwnerUserID = owner.ID;
  acct.AccountScope = 'Native Virtual';
  acct.DisplayLabel = `IT269 Collab (${owner.FirstName ?? owner.Name})`;
  acct.AddressOrHandle = owner.Email;
  acct.IsActive = true;
  Assert(
    await acct.Save(),
    `IT269: failed saving collaboration inbox account: ${acct.LatestResult?.CompleteMessage ?? 'unknown error'}`,
  );
  return acct;
}

async function deleteConversationsAndPermissions(
  ctx: IntegrationCheckContext,
  conversationIds: ReadonlyArray<string>,
): Promise<void> {
  for (const convId of conversationIds) {
    const safeId = EscapeSQLString(convId);
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'ResourcePermission')} WHERE ${QuoteIdent(ctx, 'ResourceTypeID')} = '${CONVERSATIONS_RESOURCE_TYPE_ID}' AND LOWER(${QuoteIdent(ctx, 'ResourceRecordID')}) = LOWER('${safeId}')`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'ConversationDetail')} WHERE ${QuoteIdent(ctx, 'ConversationID')} = '${safeId}'`,
    );
    await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Conversations', convId);
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'Conversation')} WHERE ${QuoteIdent(ctx, 'ID')} = '${safeId}'`,
    );
  }
}

async function deleteInboxAccountHard(
  ctx: IntegrationCheckContext,
  accountId: string,
  ownerId: string,
): Promise<void> {
  await DeleteInboxDataForAccount(ctx, accountId, ownerId);
  await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Inbox Accounts', accountId);
  await ExecDialectSQL(
    ctx,
    `DELETE FROM ${QuoteTable(ctx, 'InboxAccount')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(accountId)}'`,
  );
}

async function countConversationDetails(
  ctx: IntegrationCheckContext,
  sysUser: UserInfo,
  conversationId: string,
): Promise<number> {
  const rv = RunView.FromMetadataProvider(ctx.Provider);
  const res = await rv.RunView<{ ID: string }>(
    {
      EntityName: 'MJ: Conversation Details',
      Fields: ['ID'],
      ExtraFilter: `ConversationID = '${EscapeSQLString(conversationId)}'`,
      BypassCache: true,
      ResultType: 'simple',
    },
    sysUser,
  );
  Assert(res.Success, `IT269: failed counting MJ: Conversation Details: ${res.ErrorMessage ?? ''}`);
  return res.Results.length;
}

async function countConversationPermissions(
  ctx: IntegrationCheckContext,
  sysUser: UserInfo,
  conversationId: string,
): Promise<number> {
  const rv = RunView.FromMetadataProvider(ctx.Provider);
  const res = await rv.RunView<{ ID: string }>(
    {
      EntityName: 'MJ: Resource Permissions',
      Fields: ['ID'],
      ExtraFilter:
        `ResourceTypeID = '${CONVERSATIONS_RESOURCE_TYPE_ID}' AND ` +
        `ResourceRecordID = '${EscapeSQLString(conversationId)}'`,
      BypassCache: true,
      ResultType: 'simple',
    },
    sysUser,
  );
  Assert(res.Success, `IT269: failed counting MJ: Resource Permissions: ${res.ErrorMessage ?? ''}`);
  return res.Results.length;
}

async function runCleanupStep(label: string, errors: string[], fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * ICSG1: Real-DB sync boundary — `MJCollaborationInboxProvider.SyncAccount` ingests only
 * unbound Global human-owned shared conversations and excludes `ApplicationScope = 'Application'`,
 * `ApplicationScope = 'Both'`, and `SystemUser`-owned conversations even when the user holds
 * approved `Edit` `MJ: Resource Permissions` grants.
 */
async function icsg1SyncExcludesApplicationScopedAndSystemOwnedConversations(
  ctx: IntegrationCheckContext,
): Promise<void> {
  LoadInboxServer();
  const sysUser = await resolveSystemUser(ctx);
  const suffix = randomUUID().slice(0, 8);
  const appId = await resolveSeededApplicationId(ctx, sysUser);
  const channelType = await resolveCollaborationChannelType(ctx, sysUser);

  const aliceFx = await createIsolatedFixtureUser(ctx, sysUser, 'Alice', suffix);
  let bobFx: { User: UserInfo; Cleanup: () => Promise<void> } | null = null;
  const createdConvIds: string[] = [];
  let accountId: string | null = null;
  let primaryError: unknown = null;

  try {
    bobFx = await createIsolatedFixtureUser(ctx, sysUser, 'Bob', suffix);
    const alice = aliceFx.User;
    const bob = bobFx.User;

    // 1. Legitimate ad-hoc shared Global human-owned conversation
    const convGlobal = await createConversationFixture(ctx, alice, {
      OwnerUserID: alice.ID,
      Name: `IT269 Global Shared ${suffix}`,
      ApplicationScope: 'Global',
      ApplicationID: null,
    });
    createdConvIds.push(convGlobal.ID);
    await grantConversationEditPermission(ctx, alice, convGlobal.ID, bob.ID);
    await addConversationMessage(ctx, bob, convGlobal.ID, bob.ID, 'ICSG1 legitimate global message');

    // 2. Application-scoped conversation owned by SystemUser (with Alice + Bob Edit grants)
    const convApp = await createConversationFixture(ctx, sysUser, {
      OwnerUserID: sysUser.ID,
      Name: `IT269 App Scoped Room ${suffix}`,
      ApplicationScope: 'Application',
      ApplicationID: appId,
    });
    createdConvIds.push(convApp.ID);
    await grantConversationEditPermission(ctx, sysUser, convApp.ID, alice.ID);
    await grantConversationEditPermission(ctx, sysUser, convApp.ID, bob.ID);
    await addConversationMessage(ctx, bob, convApp.ID, bob.ID, 'ICSG1 application room message');

    // 3. Application-bound Both-scoped conversation
    const convBoth = await createConversationFixture(ctx, sysUser, {
      OwnerUserID: alice.ID,
      Name: `IT269 Both Scoped Room ${suffix}`,
      ApplicationScope: 'Both',
      ApplicationID: appId,
    });
    createdConvIds.push(convBoth.ID);
    await grantConversationEditPermission(ctx, alice, convBoth.ID, bob.ID);
    await addConversationMessage(ctx, bob, convBoth.ID, bob.ID, 'ICSG1 both-scoped message');

    // 4. Legacy SystemUser-owned Global conversation
    const convSysGlobal = await createConversationFixture(ctx, sysUser, {
      OwnerUserID: sysUser.ID,
      Name: `IT269 System Global Room ${suffix}`,
      ApplicationScope: 'Global',
      ApplicationID: null,
    });
    createdConvIds.push(convSysGlobal.ID);
    await grantConversationEditPermission(ctx, sysUser, convSysGlobal.ID, alice.ID);
    await grantConversationEditPermission(ctx, sysUser, convSysGlobal.ID, bob.ID);
    await addConversationMessage(ctx, bob, convSysGlobal.ID, bob.ID, 'ICSG1 legacy system room message');

    const account = await createCollabAccount(ctx, sysUser, channelType.ID, alice);
    accountId = account.ID;

    const svc = new InboxService({ HmacSecret: IT269_HMAC_SECRET });
    const syncRes = await svc.SyncAccount(ctx.Provider, alice, account.ID, true);
    Assert(syncRes.Success, `IT269 ICSG1: SyncAccount failed: ${syncRes.ErrorMessage ?? 'unknown'}`);
    AssertEqual(syncRes.SyncedThreads, 1, 'IT269 ICSG1: only the 1 Global human-owned conversation should sync');
    AssertEqual(syncRes.SyncedMessages, 1, 'IT269 ICSG1: only the 1 Global message should sync');

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const syncedThreadsRes = await rv.RunView<Pick<MJInboxThreadEntity, 'ID' | 'ProviderThreadID'>>(
      {
        EntityName: 'MJ: Inbox Threads',
        Fields: ['ID', 'ProviderThreadID'],
        ExtraFilter: `AccountID = '${EscapeSQLString(account.ID)}'`,
        BypassCache: true,
        ResultType: 'simple',
      },
      sysUser,
    );
    Assert(syncedThreadsRes.Success, 'IT269 ICSG1: failed querying synced Inbox threads');
    AssertEqual(syncedThreadsRes.Results.length, 1, 'IT269 ICSG1: expected exactly 1 persisted Inbox thread');
    Assert(
      UUIDsEqual(syncedThreadsRes.Results[0]!.ProviderThreadID, convGlobal.ID),
      `IT269 ICSG1: expected synced ProviderThreadID '${convGlobal.ID}', got '${syncedThreadsRes.Results[0]!.ProviderThreadID}'`,
    );
  } catch (err) {
    primaryError = err;
    throw err;
  } finally {
    const cleanupErrors: string[] = [];
    if (accountId) {
      await runCleanupStep('deleteInboxAccountHard', cleanupErrors, () =>
        deleteInboxAccountHard(ctx, accountId!, aliceFx.User.ID),
      );
    }
    await runCleanupStep('deleteConversationsAndPermissions', cleanupErrors, () =>
      deleteConversationsAndPermissions(ctx, createdConvIds),
    );
    if (bobFx) {
      await runCleanupStep('bobFx.Cleanup', cleanupErrors, () => bobFx!.Cleanup());
    }
    await runCleanupStep('aliceFx.Cleanup', cleanupErrors, () => aliceFx.Cleanup());
    if (cleanupErrors.length > 0) {
      if (primaryError) {
        LogError(`IT269 ICSG1 secondary cleanup errors: ${cleanupErrors.join('; ')}`);
      } else {
        throw new Error(`IT269 ICSG1 cleanup failed: ${cleanupErrors.join('; ')}`);
      }
    }
  }
}

/**
 * ICSG2: Real-DB read-through, list/search, reaction, and reply/dispatch fail-closed guard on a
 * pre-existing legacy `MJ: Inbox Threads` row pointing to an `ApplicationScope = 'Application'`
 * conversation, plus positive control on a legitimate Global shared conversation.
 */
async function icsg2LegacyThreadReadThroughAndDispatchFailClosed(
  ctx: IntegrationCheckContext,
): Promise<void> {
  LoadInboxServer();
  const sysUser = await resolveSystemUser(ctx);
  const suffix = randomUUID().slice(0, 8);
  const appId = await resolveSeededApplicationId(ctx, sysUser);
  const channelType = await resolveCollaborationChannelType(ctx, sysUser);

  const aliceFx = await createIsolatedFixtureUser(ctx, sysUser, 'Alice2', suffix);
  let bobFx: { User: UserInfo; Cleanup: () => Promise<void> } | null = null;
  const createdConvIds: string[] = [];
  let accountId: string | null = null;
  let primaryError: unknown = null;

  try {
    bobFx = await createIsolatedFixtureUser(ctx, sysUser, 'Bob2', suffix);
    const alice = aliceFx.User;
    const bob = bobFx.User;

    const convGlobal = await createConversationFixture(ctx, alice, {
      OwnerUserID: alice.ID,
      Name: `IT269 Global Live ${suffix}`,
      ApplicationScope: 'Global',
      ApplicationID: null,
    });
    createdConvIds.push(convGlobal.ID);
    await grantConversationEditPermission(ctx, alice, convGlobal.ID, bob.ID);
    await addConversationMessage(ctx, bob, convGlobal.ID, bob.ID, 'ICSG2 global baseline message');

    const convApp = await createConversationFixture(ctx, sysUser, {
      OwnerUserID: sysUser.ID,
      Name: `IT269 App Room Live ${suffix}`,
      ApplicationScope: 'Application',
      ApplicationID: appId,
    });
    createdConvIds.push(convApp.ID);
    await grantConversationEditPermission(ctx, sysUser, convApp.ID, alice.ID);
    await grantConversationEditPermission(ctx, sysUser, convApp.ID, bob.ID);
    const appDetail = await addConversationMessage(
      ctx,
      bob,
      convApp.ID,
      bob.ID,
      `ICSG2_APP_SECRET_TOKEN_${suffix}`,
    );

    const account = await createCollabAccount(ctx, sysUser, channelType.ID, alice);
    accountId = account.ID;

    const svc = new InboxService({ HmacSecret: IT269_HMAC_SECRET });
    const syncRes = await svc.SyncAccount(ctx.Provider, alice, account.ID, true);
    Assert(syncRes.Success && syncRes.SyncedThreads === 1, 'IT269 ICSG2: initial Global sync failed');

    // Seed a legacy pre-existing InboxThread + InboxMessage pointing directly at convApp
    const legacyThread = await ctx.Provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', sysUser);
    legacyThread.NewRecord();
    legacyThread.AccountID = account.ID;
    legacyThread.OwnerUserID = alice.ID;
    legacyThread.ProviderThreadID = convApp.ID.toLowerCase();
    legacyThread.Subject = `IT269 Legacy App Room ${suffix}`;
    legacyThread.Snippet = `ICSG2_APP_SECRET_TOKEN_${suffix}`;
    legacyThread.Status = 'Open';
    legacyThread.DeletionState = 'Active';
    legacyThread.IsRead = false;
    legacyThread.MessageCount = 1;
    legacyThread.LastMessageAt = new Date();
    Assert(
      await RunInInboxServerWriteScope(alice.ID, ['MJ: Inbox Threads'], () => legacyThread.Save()),
      `IT269 ICSG2: failed seeding legacy thread: ${legacyThread.LatestResult?.CompleteMessage ?? 'unknown'}`,
    );

    const legacyMsg = await ctx.Provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', sysUser);
    legacyMsg.NewRecord();
    legacyMsg.ThreadID = legacyThread.ID;
    legacyMsg.AccountID = account.ID;
    legacyMsg.OwnerUserID = alice.ID;
    legacyMsg.ProviderMessageID = appDetail.ID.toLowerCase();
    legacyMsg.Direction = 'Inbound';
    legacyMsg.MessageKind = 'Original';
    legacyMsg.SourceChannelKind = 'Collaboration';
    legacyMsg.AuthoredBy = 'External Sender';
    legacyMsg.SenderName = bob.Name;
    legacyMsg.SenderAddress = bob.Email;
    legacyMsg.RecipientsJSON = JSON.stringify([{ Name: alice.Name, Address: alice.Email, Role: 'To', IsExternal: false }]);
    legacyMsg.Subject = legacyThread.Subject;
    legacyMsg.BodyPlainText = `ICSG2_APP_SECRET_TOKEN_${suffix}`;
    legacyMsg.SentAt = new Date();
    legacyMsg.ReceivedAt = new Date();
    legacyMsg.IsDraft = false;
    legacyMsg.OutboxState = 'None';
    legacyMsg.MetadataJSON = '{}';
    Assert(
      await RunInInboxServerWriteScope(alice.ID, ['MJ: Inbox Messages'], () => legacyMsg.Save()),
      `IT269 ICSG2: failed seeding legacy message: ${legacyMsg.LatestResult?.CompleteMessage ?? 'unknown'}`,
    );

    // 1. Read-through GetThread fails closed for Alice and returns plain not_found for Bob
    const legacyRead = await svc.GetThread(ctx.Provider, alice, legacyThread.ID);
    Assert(legacyRead.Thread === null, 'IT269 ICSG2: GetThread must return null for legacy app-scoped thread');
    AssertEqual(legacyRead.Messages.length, 0, 'IT269 ICSG2: GetThread must return 0 messages for legacy app-scoped thread');
    AssertEqual(
      legacyRead.ErrorCode,
      INBOX_CONVERSATION_SCOPE_RESTRICTED_ERROR_CODE,
      'IT269 ICSG2: GetThread must surface CONVERSATION_SCOPE_RESTRICTED',
    );

    const crossUserRead = await svc.GetThread(ctx.Provider, bob, legacyThread.ID);
    Assert(crossUserRead.Thread === null, 'IT269 ICSG2: cross-user GetThread must return null');
    Assert(crossUserRead.ErrorCode === undefined, 'IT269 ICSG2: cross-user GetThread must not expose scope oracle');

    // 2. ListThreads & Search hide legacyThread while preserving the Global thread
    const listed = await svc.ListThreads(ctx.Provider, alice, { AccountID: account.ID });
    AssertEqual(listed.Threads.length, 1, 'IT269 ICSG2: ListThreads must hide legacy app-scoped thread');
    const globalThread = listed.Threads[0]!;
    Assert(UUIDsEqual(globalThread.ProviderThreadID, convGlobal.ID), 'IT269 ICSG2: only Global thread should be listed');

    const searchSecret = await svc.Search(ctx.Provider, alice, { Query: `ICSG2_APP_SECRET_TOKEN_${suffix}` });
    AssertEqual(searchSecret.Threads.length, 0, 'IT269 ICSG2: Search must not return legacy app-scoped thread');

    // 3. PreviewAudience, SendOrReply, ToggleMessageReaction, and direct DispatchMessage fail closed
    const blockedPreview = await svc.PreviewAudience(ctx.Provider, alice, {
      AccountID: account.ID,
      ThreadID: legacyThread.ID,
      MessageKind: 'Reply',
      Recipients: [],
    });
    Assert(!blockedPreview.Success, 'IT269 ICSG2: PreviewAudience must fail closed on legacy app-scoped thread');

    const blockedReply = await svc.SendOrReply(ctx.Provider, alice, {
      AccountID: account.ID,
      ThreadID: legacyThread.ID,
      MessageKind: 'Reply',
      Subject: 'Re: Blocked',
      BodyPlainText: 'Must never post into app-scoped conversation',
    });
    Assert(!blockedReply.Success, 'IT269 ICSG2: SendOrReply must fail closed on legacy app-scoped thread');

    const blockedReact = await svc.ToggleMessageReaction(ctx.Provider, alice, {
      MessageID: legacyMsg.ID,
      ReactionType: '👍',
      Action: 'add',
    });
    Assert(!blockedReact.Success, 'IT269 ICSG2: ToggleMessageReaction must fail closed on legacy app-scoped thread');

    const viewCounts = await svc.GetViewCounts(ctx.Provider, alice, { AccountID: account.ID });
    AssertEqual(
      viewCounts.Inbox,
      1,
      'IT269 ICSG2: GetViewCounts.Inbox must exclude legacy Application-scoped thread and match ListThreads',
    );

    const appPermCountBefore = await countConversationPermissions(ctx, sysUser, convApp.ID);
    const directDriver = new MJCollaborationInboxProvider();
    const directCtx: InboxChannelProviderContext = {
      Provider: ctx.Provider,
      Principal: { UserID: alice.ID, ContextUser: alice, IsSystem: false },
      Account: account,
      ChannelType: channelType,
      HmacSecret: IT269_HMAC_SECRET,
      InternalDomains: ['it269-collab.example'],
    };
    let directErrMsg = '';
    try {
      await directDriver.DispatchMessage(directCtx, {
        ThreadProviderID: convApp.ID,
        MessageKind: 'Reply',
        Recipients: [{ Address: bob.Email, Role: 'To', IsExternal: false }],
        Subject: 'Direct bypass attempt',
        BodyPlainText: 'Must fail closed',
      });
    } catch (err) {
      directErrMsg = err instanceof Error ? err.message : String(err);
    }
    Assert(
      /owning application|scoped|bound/i.test(directErrMsg),
      `IT269 ICSG2: direct MJCollaborationInboxProvider.DispatchMessage must reject with scope restriction error, got '${directErrMsg}'`,
    );
    AssertEqual(
      await countConversationDetails(ctx, sysUser, convApp.ID),
      1,
      'IT269 ICSG2: zero conversation detail writes may reach the application-scoped conversation',
    );
    AssertEqual(
      await countConversationPermissions(ctx, sysUser, convApp.ID),
      appPermCountBefore,
      'IT269 ICSG2: zero resource permission writes may reach the application-scoped conversation',
    );

    // 4. Positive control: Global shared thread reads, replies, and reacts cleanly
    const globalRead = await svc.GetThread(ctx.Provider, alice, globalThread.ID);
    Assert(globalRead.Thread != null, 'IT269 ICSG2: Global thread GetThread must succeed');
    AssertEqual(globalRead.Messages.length, 1, 'IT269 ICSG2: Global thread must return synced message');

    const globalPreview = await svc.PreviewAudience(ctx.Provider, alice, {
      AccountID: account.ID,
      ThreadID: globalThread.ID,
      MessageKind: 'Reply',
      Recipients: [],
    });
    Assert(
      globalPreview.Success && Boolean(globalPreview.AudienceHash),
      `IT269 ICSG2: Global PreviewAudience failed: ${globalPreview.ErrorMessage ?? 'unknown'}`,
    );

    const globalReply = await svc.SendOrReply(ctx.Provider, alice, {
      AccountID: account.ID,
      ThreadID: globalThread.ID,
      MessageKind: 'Reply',
      Subject: 'Re: Global Live',
      BodyPlainText: 'ICSG2 global reply',
      ExpectedAudienceHash: globalPreview.AudienceHash!,
      ExternalAcknowledged: globalPreview.HasExternalRecipient,
    });
    Assert(
      globalReply.Success,
      `IT269 ICSG2: Global SendOrReply failed: ${globalReply.ErrorMessage ?? 'unknown'}`,
    );
    if (globalReply.OutboxState === 'Queued Undo') {
      await svc.FlushDueOutboxMessages(ctx.Provider, alice, new Date(Date.now() + FLUSH_FUTURE_OFFSET_MS));
    }
    AssertEqual(
      await countConversationDetails(ctx, sysUser, convGlobal.ID),
      2,
      'IT269 ICSG2: Global reply must persist a new MJ: Conversation Details row',
    );

    const globalReact = await svc.ToggleMessageReaction(ctx.Provider, alice, {
      MessageID: globalRead.Messages[0]!.ID,
      ReactionType: '🎉',
      Action: 'add',
    });
    Assert(
      globalReact.Success,
      `IT269 ICSG2: Global ToggleMessageReaction failed: ${globalReact.ErrorMessage ?? 'unknown'}`,
    );
  } catch (err) {
    primaryError = err;
    throw err;
  } finally {
    const cleanupErrors: string[] = [];
    if (accountId) {
      await runCleanupStep('deleteInboxAccountHard', cleanupErrors, () =>
        deleteInboxAccountHard(ctx, accountId!, aliceFx.User.ID),
      );
    }
    await runCleanupStep('deleteConversationsAndPermissions', cleanupErrors, () =>
      deleteConversationsAndPermissions(ctx, createdConvIds),
    );
    if (bobFx) {
      await runCleanupStep('bobFx.Cleanup', cleanupErrors, () => bobFx!.Cleanup());
    }
    await runCleanupStep('aliceFx.Cleanup', cleanupErrors, () => aliceFx.Cleanup());
    if (cleanupErrors.length > 0) {
      if (primaryError) {
        LogError(`IT269 ICSG2 secondary cleanup errors: ${cleanupErrors.join('; ')}`);
      } else {
        throw new Error(`IT269 ICSG2 cleanup failed: ${cleanupErrors.join('; ')}`);
      }
    }
  }
}

export const InboxCollabScopeGuardChecks: NamedCheck[] = [
  {
    Id: `${BUNDLE_NAME}.ICSG1`,
    Name: 'ICSG1: MJCollaborationInboxProvider.SyncAccount syncs only unbound Global human-owned shared chats and excludes Application, Both, and SystemUser-owned conversations',
    Fn: icsg1SyncExcludesApplicationScopedAndSystemOwnedConversations,
  },
  {
    Id: `${BUNDLE_NAME}.ICSG2`,
    Name: 'ICSG2: Pre-existing legacy Inbox threads pointing to Application-scoped conversations fail closed across GetThread, ListThreads, Search, PreviewAudience, SendOrReply, ToggleMessageReaction, and direct DispatchMessage',
    Fn: icsg2LegacyThreadReadThroughAndDispatchFailClosed,
  },
];

for (const check of InboxCollabScopeGuardChecks) {
  IntegrationCheckRegistry.Instance.Register(check);
}
