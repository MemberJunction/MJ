/**
 * @fileoverview Integration check bundle `'inbox-management-skill'` (`IT252`) — Real-database
 * (SQL Server + PostgreSQL) deterministic (`$0`) end-to-end verification of MemberJunction's
 * governed **Unified Inbox** `Inbox Management` AI Skill and ALL 12 packaged actions:
 *
 *   1. `Search Inbox Messages`
 *   2. `Get Inbox Thread`
 *   3. `Draft Inbox Reply`
 *   4. `Send Inbox Message`
 *   5. `Categorize & Tag Inbox Thread`
 *   6. `Attach Inbox Message to Record`
 *   7. `Snooze or Archive Inbox Thread`
 *   8. `Simulate Inbox Triage Plan`
 *   9. `Apply Inbox Triage Plan`
 *  10. `Rollback Inbox Triage Plan`
 *  11. `Explain Inbox Thread Triage`
 *  12. `Execute Inbox Provider Action`
 *
 * Registered check IDs (`IMS1`–`IMS8`):
 *   - `inbox-management-skill.IMS1` — `Chief of Staff` → `Inbox Management` skill (`Active`, `Auto`),
 *     all 12 governed Inbox actions packaged, Active in `ActionEngineServer`, registered in
 *     `ClassFactory`, and inherited by derived personal Chief of Staff instances via `BaseAgentID`.
 *   - `inbox-management-skill.IMS2` — `Search Inbox Messages` (Query, `UnreadOnly`, `Priority`,
 *     `Status`, Email + Teams enrichment) and `Get Inbox Thread` with ZERO direct OAuth bindings.
 *   - `inbox-management-skill.IMS3` — `Categorize & Tag Inbox Thread` (case-insensitive Priority,
 *     CategoryName, Summary, JSON-string Tags -> native `MJ: Tags` & `MJ: Tagged Items` + `TagName`
 *     re-search) and `Attach Inbox Message to Record` (`Private Link` verified via `Get Inbox Thread`).
 *   - `inbox-management-skill.IMS4` — `Draft Inbox Reply` (`$0` direct `BodyPlainText` governed
 *     draft persistence: `IsDraft=true`, `OutboxState='None'`, `SentAt=null`, `AuthoredBy='Agent Draft Unedited'`)
 *     plus `AllowAgentDrafting=false` governance policy block (`DRAFT_BLOCKED`).
 *   - `inbox-management-skill.IMS5` — `Send Inbox Message` 3-tier governance enforcement:
 *     unambiguous Email account auto-resolution (omitting `AccountID`) + external send blocked from
 *     dispatch -> `PENDING_APPROVAL`, `OutboxState='Pending Approval'`, `SentAt=null`,
 *     `MJ: AI Agent Requests` approval row with `[approval-binding:...]`, `InitiatedByAgentRunID` FK,
 *     and `GovernanceDecisionJSON`; plus `MessageKind='Reply'` inferring account & recipients from `ThreadID`.
 *   - `inbox-management-skill.IMS6` — `Snooze or Archive Inbox Thread` (`MarkRead`, `MarkUnread`,
 *     `Snooze`, `Archive`, `Reopen`), `Explain Inbox Thread Triage` (`$0` provenance + `LockedByTier`
 *     + `AvailableProviderActions`), and `Execute Inbox Provider Action` (`SemanticAlias: 'FlagForFollowUp'`
 *     propagated cleanly on local multi-source channel with `UndoToken`).
 *   - `inbox-management-skill.IMS7` — `Simulate Inbox Triage Plan` (read-only diff preview) ->
 *     `Apply Inbox Triage Plan` (personal rule + steering + `PlanRevisionID`) ->
 *     `Rollback Inbox Triage Plan` (deactivates created rule & restores prior steering).
 *   - `inbox-management-skill.IMS8` — Cross-user RLS isolation (`UserB` cannot read/modify `UserA`'s
 *     Email/Teams threads across Inbox actions) + real-DB OAuth `AGENT_NOT_BOUND` fail-closed gate
 *     across ALL 12 actions when an OAuth-linked account is unbound, flipping to authorized once
 *     an `MJ: User Connected Account Bindings` row is granted for `Chief of Staff`.
 */
import { randomUUID } from 'node:crypto';
import { CompositeKey, RLSSessionContext, RunView, WellKnownUserSource, type UserInfo } from '@memberjunction/core';
import {
    type MJAIAgentEntity,
    type MJAIAgentRequestEntity,
    type MJAIAgentRunEntity,
    type MJAIAgentUserPolicyEntity,
    type MJAIPromptRunEntity,
    type MJInboxAccountEntity,
    type MJInboxChannelTypeEntity,
    type MJInboxEntityLinkEntity,
    type MJInboxGovernancePolicyEntity,
    type MJInboxMessageEntity,
    type MJInboxRuleEntity,
    type MJInboxThreadEntity,
    type MJTaggedItemEntity,
    type MJTagEntity,
    type MJUserConnectedAccountBindingEntity,
    type MJUserConnectedAccountEntity,
    type MJUserConnectedAccountTypeEntity,
    type MJUserSettingEntity,
} from '@memberjunction/core-entities';
import { AgentUserPolicyEngine } from '@memberjunction/ai-core-plus';
import { ActionEngineServer, BaseAction } from '@memberjunction/actions';
import type { ActionParam, ActionResult, RunActionParams } from '@memberjunction/actions-base';
import { AIEngine } from '@memberjunction/aiengine';
import {
    BaseInboxChannelProvider,
    INBOX_HMAC_SECRET_ENV,
    LoadInboxServer,
    LocalJsonMultiSourceInboxProvider,
    RunInInboxServerWriteScope,
} from '@memberjunction/inbox-server';
import { EscapeSQLString, MJGlobal, RegisterClass, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    CleanupWave5Fixtures,
    CreateWave5TeardownTracker,
    CreateWave5User,
    type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures';
import { DeleteRecordChangesForEntityRecord } from './canon-wave2-security.fixtures';

export const INBOX_MANAGEMENT_SKILL_BUNDLE = 'inbox-management-skill';

const CHIEF_OF_STAFF_AGENT_NAME = 'Chief of Staff';
const INBOX_MANAGEMENT_SKILL_NAME = 'Inbox Management';

const ALL_12_INBOX_SKILL_ACTIONS = [
    'Search Inbox Messages',
    'Get Inbox Thread',
    'Draft Inbox Reply',
    'Send Inbox Message',
    'Categorize & Tag Inbox Thread',
    'Attach Inbox Message to Record',
    'Snooze or Archive Inbox Thread',
    'Simulate Inbox Triage Plan',
    'Apply Inbox Triage Plan',
    'Rollback Inbox Triage Plan',
    'Explain Inbox Thread Triage',
    'Execute Inbox Provider Action',
] as const;

const SNOOZE_HOURS_AHEAD = 24; // deterministic future snooze horizon safely past server clock skew
const IT252_LOCAL_DRIVER_CLASS = 'IT252LocalFixtureProvider';

/**
 * Isolated `LocalJsonMultiSourceInboxProvider` subclass registered under a unique
 * `DriverClass` so `IT252` can create and delete a disposable active `MJ: Inbox Channel Types`
 * row without colliding with `UQ_InboxChannelType_DriverClass` or mutating shipped metadata.
 */
@RegisterClass(BaseInboxChannelProvider, IT252_LOCAL_DRIVER_CLASS)
class IT252LocalFixtureProvider extends LocalJsonMultiSourceInboxProvider {}
void IT252LocalFixtureProvider;

interface InboxSkillFixture {
    Marker: string;
    PreviousHmacSecret: string | undefined;
    Tracker: Wave5TeardownTracker;
    CosAgentID: string;
    CosAgentTypeID: string | null;
    UserA: UserInfo;
    UserB: UserInfo;
    OutlookChannelTypeID: string;
    TeamsChannelTypeID: string;
    LocalChannelTypeID: string;
    EmailAccountAId: string;
    TeamsAccountAId: string;
    LocalAccountAId: string;
    EmailThreadAId: string;
    TeamsThreadAId: string;
    LocalThreadAId: string;
    EmailMessageAId: string;
    TeamsMessageAId: string;
    LocalMessageAId: string;
    AgentRunAId: string;
    CreatedTagNames: Set<string>;
}

let fixture: InboxSkillFixture | null = null;

function requireFixture(): InboxSkillFixture {
    if (!fixture) {
        throw new Error('InboxSkillFixture not initialized — inbox-management-skill Setup must run first.');
    }
    return fixture;
}

function getActionOutput<T>(result: ActionResult, name: string): T | undefined {
    const param = (result.Params ?? []).find((p) => p.Name.toLowerCase() === name.toLowerCase());
    return param?.Value as T | undefined;
}

async function runInboxAction(
    ctx: IntegrationCheckContext,
    actionName: string,
    user: UserInfo,
    inputs: Record<string, unknown>,
    agentContext?: { AgentID?: string; AgentRunID?: string },
): Promise<ActionResult> {
    const action = ActionEngineServer.Instance.Actions.find(
        (a) => a.Name.trim().toLowerCase() === actionName.trim().toLowerCase() && a.Status === 'Active',
    );
    Assert(!!action, `Active action '${actionName}' must exist in ActionEngineServer`);
    const params: ActionParam[] = Object.entries(inputs)
        .filter(([, v]) => v !== undefined)
        .map(([Name, Value]) => ({ Name, Value, Type: 'Input' as const }));
    const runParams: RunActionParams = {
        Action: action!,
        ContextUser: user,
        Provider: ctx.Provider,
        Params: params,
        SkipActionLog: true,
        Filters: [],
        ...(agentContext ? { Context: agentContext } : {}),
    };
    return await ActionEngineServer.Instance.RunAction(runParams);
}

async function resolveInboxAdminUser(ctx: IntegrationCheckContext): Promise<UserInfo> {
    return (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ?? ctx.User;
}

export async function CreateSeededInboxThreadAndMessage(
    ctx: IntegrationCheckContext,
    owner: UserInfo,
    opts: {
        AccountID: string;
        ProviderThreadID: string;
        ProviderMessageID: string;
        Subject: string;
        Snippet: string;
        BodyPlainText: string;
        SourceChannelKind: MJInboxMessageEntity['SourceChannelKind'];
        SenderName: string;
        SenderAddress: string;
        IsExternalAudience: boolean;
        IsRead: boolean;
        TriagePriority?: MJInboxThreadEntity['TriagePriority'];
    },
): Promise<{ ThreadID: string; MessageID: string }> {
    const sysUser = await resolveInboxAdminUser(ctx);
    return await RunInInboxServerWriteScope(owner.ID, ['MJ: Inbox Threads', 'MJ: Inbox Messages'], async () => {
        const thread = await ctx.Provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', sysUser);
        thread.NewRecord();
        thread.AccountID = opts.AccountID;
        thread.OwnerUserID = owner.ID;
        thread.ProviderThreadID = opts.ProviderThreadID;
        thread.Subject = opts.Subject;
        thread.Snippet = opts.Snippet;
        thread.Status = 'Open';
        thread.IsRead = opts.IsRead;
        thread.IsArchived = false;
        thread.IsStarred = false;
        thread.UnreadCount = opts.IsRead ? 0 : 1;
        thread.MessageCount = 1;
        thread.IsExternalAudience = opts.IsExternalAudience;
        thread.DeletionState = 'Active';
        thread.LastMessageAt = new Date();
        if (opts.TriagePriority) {
            thread.TriagePriority = opts.TriagePriority;
        }
        Assert(await thread.Save(), `Failed saving seeded thread '${opts.Subject}': ${thread.LatestResult?.CompleteMessage ?? ''}`);

        const msg = await ctx.Provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', sysUser);
        msg.NewRecord();
        msg.ThreadID = thread.ID;
        msg.AccountID = opts.AccountID;
        msg.OwnerUserID = owner.ID;
        msg.ProviderMessageID = opts.ProviderMessageID;
        msg.Direction = 'Inbound';
        msg.MessageKind = 'Original';
        msg.SourceChannelKind = opts.SourceChannelKind;
        msg.SenderName = opts.SenderName;
        msg.SenderAddress = opts.SenderAddress;
        msg.RecipientsJSON = JSON.stringify([
            { Address: owner.Email, Name: owner.Name, Role: 'To', IsExternal: false },
        ]);
        msg.Subject = opts.Subject;
        msg.BodyPlainText = opts.BodyPlainText;
        msg.IsDraft = false;
        msg.IsRead = opts.IsRead;
        msg.OutboxState = 'None';
        msg.ReceivedAt = new Date();
        msg.SentAt = new Date();
        Assert(await msg.Save(), `Failed saving seeded message '${opts.Subject}': ${msg.LatestResult?.CompleteMessage ?? ''}`);

        return { ThreadID: thread.ID, MessageID: msg.ID };
    });
}

async function deleteInboxMessageAndApproval(
    ctx: IntegrationCheckContext,
    m: MJInboxMessageEntity,
): Promise<void> {
    const approvalId = m.ApprovalRequestID;
    if (approvalId) {
        m.ApprovalRequestID = null;
        await m.Save();
        const req = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
        if (await req.InnerLoad(CompositeKey.FromID(approvalId))) {
            await req.Delete();
        }
    }
    await m.Delete();
}

export async function DeleteInboxDataForAccount(
    ctx: IntegrationCheckContext,
    accountId: string,
    ownerId: string,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const sysUser = await resolveInboxAdminUser(ctx);
    await RunInInboxServerWriteScope(
        ownerId,
        ['MJ: Inbox Entity Links', 'MJ: Inbox Messages', 'MJ: Inbox Threads'],
        async () => {
            const threadsRes = await rv.RunView<MJInboxThreadEntity>(
                {
                    EntityName: 'MJ: Inbox Threads',
                    ExtraFilter: `AccountID = '${EscapeSQLString(accountId)}'`,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                sysUser,
            );
            const threadsEntity = ctx.Provider.EntityByName('MJ: Inbox Threads');
            for (const thr of threadsRes.Success ? threadsRes.Results : []) {
                // Delete Tagged Items for this thread
                if (threadsEntity) {
                    const taggedRes = await rv.RunView<MJTaggedItemEntity>(
                        {
                            EntityName: 'MJ: Tagged Items',
                            ExtraFilter: `EntityID = '${EscapeSQLString(threadsEntity.ID)}' AND RecordID = '${EscapeSQLString(thr.ID)}'`,
                            ResultType: 'entity_object',
                            BypassCache: true,
                        },
                        sysUser,
                    );
                    for (const ti of taggedRes.Success ? taggedRes.Results : []) {
                        await ti.Delete();
                    }
                }
                // Delete Entity Links for this thread BEFORE deleting messages (FK_InboxEntityLink_Message)
                const linksRes = await rv.RunView<MJInboxEntityLinkEntity>(
                    {
                        EntityName: 'MJ: Inbox Entity Links',
                        ExtraFilter: `ThreadID = '${EscapeSQLString(thr.ID)}'`,
                        ResultType: 'entity_object',
                        BypassCache: true,
                    },
                    sysUser,
                );
                for (const link of linksRes.Success ? linksRes.Results : []) {
                    await link.Delete();
                }
                // Delete Messages linked by ThreadID
                const msgsRes = await rv.RunView<MJInboxMessageEntity>(
                    {
                        EntityName: 'MJ: Inbox Messages',
                        ExtraFilter: `ThreadID = '${EscapeSQLString(thr.ID)}'`,
                        ResultType: 'entity_object',
                        BypassCache: true,
                    },
                    sysUser,
                );
                for (const m of msgsRes.Success ? msgsRes.Results : []) {
                    await deleteInboxMessageAndApproval(ctx, m);
                }
                await thr.Delete();
            }

            // Sweep any remaining threadless/detached messages attached directly to AccountID
            const directMsgsRes = await rv.RunView<MJInboxMessageEntity>(
                {
                    EntityName: 'MJ: Inbox Messages',
                    ExtraFilter: `AccountID = '${EscapeSQLString(accountId)}'`,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                sysUser,
            );
            for (const m of directMsgsRes.Success ? directMsgsRes.Results : []) {
                await deleteInboxMessageAndApproval(ctx, m);
            }

            const acct = await ctx.Provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', sysUser);
            if (await acct.InnerLoad(CompositeKey.FromID(accountId))) {
                await acct.Delete();
            }
        },
    );
}

export const InboxManagementSkillChecks: NamedCheck[] = [
    {
        Id: 'inbox-management-skill.IMS1',
        Name: 'IMS1: Chief of Staff grants Inbox Management skill (Active/Auto) packaging all 12 registered Inbox actions, inherited by derived instances',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const fx = requireFixture();
            const cosAgent = AIEngine.Instance.Agents.find((a) => UUIDsEqual(a.ID, fx.CosAgentID));
            Assert(!!cosAgent, 'Chief of Staff must be loaded in AIEngine');

            const autoSkills = AIEngine.Instance.GetAutoActivatableSkillsForAgent(cosAgent!, fx.UserA);
            const inboxSkill = autoSkills.find(
                (s) => s.Name.trim().toLowerCase() === INBOX_MANAGEMENT_SKILL_NAME.toLowerCase(),
            );
            Assert(!!inboxSkill, `Chief of Staff must have auto-activatable '${INBOX_MANAGEMENT_SKILL_NAME}' skill`);
            AssertEqual(inboxSkill!.Status, 'Active', 'Inbox Management skill must be Active');
            AssertEqual(inboxSkill!.ActivationMode, 'Auto', 'Inbox Management skill must have ActivationMode=Auto');

            const skillActionIds = AIEngine.Instance.GetSkillActionIDs(inboxSkill!.ID);
            const skillActionIdSet = new UUIDSet(skillActionIds);
            Assert(
                skillActionIds.length >= ALL_12_INBOX_SKILL_ACTIONS.length,
                `Inbox Management skill must package at least ${ALL_12_INBOX_SKILL_ACTIONS.length} actions (got ${skillActionIds.length})`,
            );

            for (const actionName of ALL_12_INBOX_SKILL_ACTIONS) {
                const action = ActionEngineServer.Instance.Actions.find(
                    (a) => a.Name.trim().toLowerCase() === actionName.toLowerCase() && a.Status === 'Active',
                );
                Assert(!!action, `Action '${actionName}' must exist and be Active`);
                Assert(
                    skillActionIdSet.Has(action!.ID),
                    `Inbox Management skill must package '${actionName}'`,
                );
                const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(
                    BaseAction,
                    action!.DriverClass || action!.Name,
                );
                Assert(!!driver, `ClassFactory must resolve BaseAction driver for '${actionName}'`);
            }

            // Prove a derived personal COS instance inherits Inbox Management via BaseAgentID
            const derived = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
            derived.NewRecord();
            derived.Name = `Pepper IT252 Derived ${fx.Marker}`;
            derived.Description = 'Temporary derived Chief of Staff instance for IT252 skill inheritance check.';
            derived.TypeID = fx.CosAgentTypeID;
            derived.BaseAgentID = fx.CosAgentID;
            derived.OwnerUserID = fx.UserA.ID;
            derived.Status = 'Active';
            derived.InstantiationMode = 'None';
            Assert(await derived.Save(), `Failed saving derived COS instance: ${derived.LatestResult?.CompleteMessage ?? ''}`);
            try {
                await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
                const loadedDerived = AIEngine.Instance.Agents.find((a) => UUIDsEqual(a.ID, derived.ID));
                Assert(!!loadedDerived, 'Derived COS instance must load into AIEngine');
                const inheritedSkills = AIEngine.Instance.GetAutoActivatableSkillsForAgent(loadedDerived!, fx.UserA);
                Assert(
                    inheritedSkills.some((s) => UUIDsEqual(s.ID, inboxSkill!.ID)),
                    'Derived personal Chief of Staff instance must inherit Inbox Management skill via BaseAgentID',
                );
            } finally {
                const del = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
                if (await del.InnerLoad(CompositeKey.FromID(derived.ID))) {
                    await del.Delete();
                }
                await DeleteRecordChangesForEntityRecord(ctx, 'MJ: AI Agents', derived.ID);
                await AIEngine.Instance.Config(true, ctx.User, ctx.Provider);
            }
        },
    },
    {
        Id: 'inbox-management-skill.IMS2',
        Name: 'IMS2: Search Inbox Messages & Get Inbox Thread return Email and Teams threads with zero direct OAuth bindings',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const fx = requireFixture();
            const searchAll = await runInboxAction(
                ctx,
                'Search Inbox Messages',
                fx.UserA,
                { UnreadOnly: true, Status: 'Open', Limit: 25 },
                { AgentID: fx.CosAgentID },
            );
            Assert(searchAll.Success, `Search Inbox Messages failed: ${searchAll.Message}`);
            const rows = getActionOutput<Array<Record<string, unknown>>>(searchAll, 'ThreadsJSON') ?? [];
            Assert(rows.length >= 2, `Expected at least Email + Teams unread threads, got ${rows.length}`);

            const emailRow = rows.find((r) => typeof r.ID === 'string' && UUIDsEqual(r.ID, fx.EmailThreadAId));
            const teamsRow = rows.find((r) => typeof r.ID === 'string' && UUIDsEqual(r.ID, fx.TeamsThreadAId));
            Assert(!!emailRow, 'Search Inbox Messages must return seeded Email thread');
            Assert(!!teamsRow, 'Search Inbox Messages must return seeded Teams thread');
            AssertEqual(emailRow!.SourceChannelKind, 'Email', 'Email thread summary must include SourceChannelKind=Email');
            AssertEqual(teamsRow!.SourceChannelKind, 'Teams', 'Teams thread summary must include SourceChannelKind=Teams');
            AssertEqual(emailRow!.SenderName, 'Elena Alvarez', 'Email thread summary must include SenderName');

            const queryRes = await runInboxAction(
                ctx,
                'Search Inbox Messages',
                fx.UserA,
                { Query: 'keynote', Priority: 'high' },
                { AgentID: fx.CosAgentID },
            );
            Assert(queryRes.Success, `Filtered Search failed: ${queryRes.Message}`);
            const filtered = getActionOutput<Array<Record<string, unknown>>>(queryRes, 'ThreadsJSON') ?? [];
            Assert(
                filtered.length === 1 && UUIDsEqual(String(filtered[0].ID), fx.EmailThreadAId),
                `Query='keynote' + Priority='high' must match only EmailThreadA (got ${filtered.length})`,
            );

            // Get Inbox Thread on both Email and Teams threads
            for (const [label, threadId, expectedKind] of [
                ['Email', fx.EmailThreadAId, 'Email'],
                ['Teams', fx.TeamsThreadAId, 'Teams'],
            ] as const) {
                const getRes = await runInboxAction(
                    ctx,
                    'Get Inbox Thread',
                    fx.UserA,
                    { ThreadID: threadId },
                    { AgentID: fx.CosAgentID },
                );
                Assert(getRes.Success, `Get Inbox Thread (${label}) failed: ${getRes.Message}`);
                const payload = getActionOutput<{
                    Thread: Record<string, unknown>;
                    Messages: Array<Record<string, unknown>>;
                    AudienceHash?: string | null;
                }>(getRes, 'ThreadJSON');
                Assert(!!payload?.Thread && UUIDsEqual(String(payload.Thread.ID), threadId), `Get Inbox Thread (${label}) returned matching thread`);
                Assert((payload?.Messages?.length ?? 0) >= 1, `Get Inbox Thread (${label}) returned messages`);
                AssertEqual(payload!.Messages[0].SourceChannelKind, expectedKind, `Message SourceChannelKind (${label})`);
                if (expectedKind === 'Email') {
                    Assert(Boolean(payload?.AudienceHash), 'Get Inbox Thread (Email) computed AudienceHash');
                }
            }
        },
    },
    {
        Id: 'inbox-management-skill.IMS3',
        Name: 'IMS3: Categorize & Tag Inbox Thread persists category/priority/native tags and Attach Inbox Message to Record persists Private Link',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const fx = requireFixture();
            const uniqueTag = `Sponsor-${fx.Marker}`;
            const urgentTag = `Urgent-${fx.Marker}`;
            fx.CreatedTagNames.add(uniqueTag);
            fx.CreatedTagNames.add(urgentTag);

            const catRes = await runInboxAction(
                ctx,
                'Categorize & Tag Inbox Thread',
                fx.UserA,
                {
                    ThreadID: fx.EmailThreadAId,
                    CategoryName: 'Action Required',
                    Priority: 'urgent', // verifies case-insensitive normalization
                    Summary: 'Platinum sponsor keynote slot requires confirmation before 4 PM.',
                    Tags: JSON.stringify([urgentTag, uniqueTag]), // verifies JSON-string tag parsing
                },
                { AgentID: fx.CosAgentID },
            );
            Assert(catRes.Success, `Categorize & Tag Inbox Thread failed: ${catRes.Message}`);

            const reloaded = await ctx.Provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', fx.UserA);
            Assert(await reloaded.InnerLoad(CompositeKey.FromID(fx.EmailThreadAId)), 'Reload categorized thread');
            AssertEqual(reloaded.TriagePriority, 'Urgent', 'Priority normalized to Urgent');
            Assert(Boolean(reloaded.TriageCategoryID), 'TriageCategoryID persisted for Action Required');
            Assert(
                (reloaded.TriageSummary ?? '').includes('Platinum sponsor keynote'),
                'TriageSummary persisted',
            );

            // Re-search by native TagName
            const tagSearch = await runInboxAction(
                ctx,
                'Search Inbox Messages',
                fx.UserA,
                { TagName: uniqueTag },
                { AgentID: fx.CosAgentID },
            );
            Assert(tagSearch.Success, `TagName Search failed: ${tagSearch.Message}`);
            const tagRows = getActionOutput<Array<Record<string, unknown>>>(tagSearch, 'ThreadsJSON') ?? [];
            Assert(
                tagRows.length === 1 && UUIDsEqual(String(tagRows[0].ID), fx.EmailThreadAId),
                `Search by TagName='${uniqueTag}' must find EmailThreadA`,
            );

            // Attach Inbox Message to Record (Private Link on UserA's own MJ: Users record)
            const attachRes = await runInboxAction(
                ctx,
                'Attach Inbox Message to Record',
                fx.UserA,
                {
                    ThreadID: fx.EmailThreadAId,
                    MessageID: fx.EmailMessageAId,
                    TargetEntityName: 'MJ: Users',
                    TargetRecordID: fx.UserA.ID,
                    Mode: 'Private Link',
                },
                { AgentID: fx.CosAgentID },
            );
            Assert(attachRes.Success, `Attach Inbox Message to Record failed: ${attachRes.Message}`);
            const linkId = getActionOutput<string>(attachRes, 'LinkID');
            Assert(Boolean(linkId), 'Attach Inbox Message to Record must return LinkID');

            // Verify Get Inbox Thread surfaces the persisted link & tags
            const getRes = await runInboxAction(
                ctx,
                'Get Inbox Thread',
                fx.UserA,
                { ThreadID: fx.EmailThreadAId },
                { AgentID: fx.CosAgentID },
            );
            Assert(getRes.Success, `Get Inbox Thread after attach failed: ${getRes.Message}`);
            const threadData = getActionOutput<{
                Links: Array<Record<string, unknown>>;
                Tags: string[];
            }>(getRes, 'ThreadJSON');
            Assert(
                (threadData?.Links ?? []).some((l) => UUIDsEqual(String(l.ID), linkId!)),
                'Get Inbox Thread must return persisted Private Link',
            );
            Assert(
                (threadData?.Tags ?? []).some((t) => t.toLowerCase() === uniqueTag.toLowerCase()),
                'Get Inbox Thread must return persisted native tag',
            );
        },
    },
    {
        Id: 'inbox-management-skill.IMS4',
        Name: 'IMS4: Draft Inbox Reply persists editable draft (never sent) and enforces AllowAgentDrafting=false governance block',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const fx = requireFixture();
            const draftBody = 'Hi Elena, thank you for reaching out — we will confirm your Platinum keynote slot by 3:00 PM today.';
            const draftRes = await runInboxAction(
                ctx,
                'Draft Inbox Reply',
                fx.UserA,
                {
                    ThreadID: fx.EmailThreadAId,
                    MessageKind: 'Reply',
                    BodyPlainText: draftBody,
                },
                { AgentID: fx.CosAgentID },
            );
            Assert(draftRes.Success, `Draft Inbox Reply failed: ${draftRes.Message}`);
            const draftId = getActionOutput<string>(draftRes, 'DraftMessageID');
            Assert(Boolean(draftId), 'Draft Inbox Reply must return DraftMessageID');

            const draftRow = await ctx.Provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', fx.UserA);
            Assert(await draftRow.InnerLoad(CompositeKey.FromID(draftId!)), 'Load persisted draft row');
            AssertEqual(draftRow.IsDraft, true, 'Draft row must have IsDraft=true');
            AssertEqual(draftRow.OutboxState, 'None', 'Draft row must have OutboxState=None (never dispatched)');
            AssertEqual(draftRow.SentAt, null, 'Draft row must have SentAt=null');
            AssertEqual(draftRow.AuthoredBy, 'Agent Draft Unedited', 'Draft row AuthoredBy must be Agent Draft Unedited');
            Assert(
                (draftRow.BodyPlainText ?? '').includes('Platinum keynote slot'),
                'Draft body must match supplied BodyPlainText',
            );

            // Prove User-scope AllowAgentDrafting=false blocks Draft Inbox Reply cleanly
            const denyPolicy = await ctx.Provider.GetEntityObject<MJInboxGovernancePolicyEntity>(
                'MJ: Inbox Governance Policies',
                ctx.User,
            );
            denyPolicy.NewRecord();
            denyPolicy.Name = `IT252 NoDraft ${fx.Marker}`;
            denyPolicy.ScopeLevel = 'User';
            denyPolicy.UserID = fx.UserA.ID;
            denyPolicy.Priority = 1;
            denyPolicy.AllowAgentDrafting = false;
            denyPolicy.AllowExternalAutoSend = false;
            denyPolicy.AllowInternalAutoSend = false;
            denyPolicy.RequireApprovalForExternal = true;
            denyPolicy.MaxAutoSendsPerHour = 0;
            denyPolicy.UndoWindowSeconds = 10;
            denyPolicy.IsActive = true;
            Assert(await denyPolicy.Save(), `Failed saving AllowAgentDrafting=false policy: ${denyPolicy.LatestResult?.CompleteMessage ?? ''}`);
            try {
                const blockedRes = await runInboxAction(
                    ctx,
                    'Draft Inbox Reply',
                    fx.UserA,
                    {
                        ThreadID: fx.EmailThreadAId,
                        BodyPlainText: 'Should be blocked by AllowAgentDrafting=false.',
                    },
                    { AgentID: fx.CosAgentID },
                );
                Assert(!blockedRes.Success, 'Draft Inbox Reply must fail when AllowAgentDrafting=false');
                AssertEqual(blockedRes.ResultCode, 'DRAFT_BLOCKED', 'Expected DRAFT_BLOCKED result code');
            } finally {
                await denyPolicy.Delete();
            }
        },
    },
    {
        Id: 'inbox-management-skill.IMS5',
        Name: 'IMS5: Send Inbox Message enforces 3-tier governance AND server-side DraftOnly EmailChannelMode ceiling (never dispatches unapproved sends)',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const fx = requireFixture();

            // Pin a User-tier Inbox Governance Policy so IMS5 never depends on ambient org policy defaults.
            const extPolicy = await ctx.Provider.GetEntityObject<MJInboxGovernancePolicyEntity>(
                'MJ: Inbox Governance Policies',
                ctx.User,
            );
            extPolicy.NewRecord();
            extPolicy.Name = `IT252 ExtApproval ${fx.Marker}`;
            extPolicy.ScopeLevel = 'User';
            extPolicy.UserID = fx.UserA.ID;
            extPolicy.Priority = 1;
            extPolicy.AllowAgentDrafting = true;
            extPolicy.AllowExternalAutoSend = false;
            extPolicy.AllowInternalAutoSend = false;
            extPolicy.RequireApprovalForExternal = true;
            extPolicy.MaxAutoSendsPerHour = 0;
            extPolicy.UndoWindowSeconds = 10;
            extPolicy.IsActive = true;
            Assert(await extPolicy.Save(), `Failed saving IMS5 pinned Inbox policy: ${extPolicy.LatestResult?.CompleteMessage ?? ''}`);

            try {
                // 1. Fresh external compose omitting AccountID -> auto-resolves single Email account, blocks dispatch under governance
                const sendRes = await runInboxAction(
                    ctx,
                    'Send Inbox Message',
                    fx.UserA,
                    {
                        RecipientsJSON: JSON.stringify([
                            { Address: 'procurement@external-vendor.invalid', Name: 'External Vendor', IsExternal: true },
                        ]),
                        Subject: 'External Vendor Quote Confirmation',
                        BodyPlainText: 'Please confirm final exhibit booth quote.',
                        MessageKind: 'Original',
                    },
                    { AgentID: fx.CosAgentID, AgentRunID: fx.AgentRunAId },
                );
                Assert(sendRes.Success, `Send Inbox Message (governance defer) failed: ${sendRes.Message}`);
                AssertEqual(sendRes.ResultCode, 'PENDING_APPROVAL', 'External agent send must return PENDING_APPROVAL');
                AssertEqual(getActionOutput<string>(sendRes, 'Outcome'), 'Pending Approval', 'Outcome must be Pending Approval');
                const messageId = getActionOutput<string>(sendRes, 'MessageID');
                const approvalId = getActionOutput<string>(sendRes, 'ApprovalRequestID');
                Assert(Boolean(messageId), 'Send Inbox Message must return MessageID');
                Assert(Boolean(approvalId), 'Send Inbox Message must return ApprovalRequestID');

                const msgRow = await ctx.Provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', fx.UserA);
                Assert(await msgRow.InnerLoad(CompositeKey.FromID(messageId!)), 'Load pending-approval message');
                AssertEqual(msgRow.OutboxState, 'Pending Approval', 'Message OutboxState must be Pending Approval');
                AssertEqual(msgRow.SentAt, null, 'Pending approval message must NEVER have SentAt set');
                Assert(UUIDsEqual(msgRow.AccountID, fx.EmailAccountAId), 'Auto-resolved unambiguous Email account');
                Assert(
                    Boolean(msgRow.InitiatedByAgentRunID) && UUIDsEqual(msgRow.InitiatedByAgentRunID!, fx.AgentRunAId),
                    'InitiatedByAgentRunID must be stamped from trusted context',
                );
                Assert(Boolean(msgRow.GovernanceDecisionJSON), 'GovernanceDecisionJSON audit trail must be persisted');

                const reqRow = await ctx.Provider.GetEntityObject<MJAIAgentRequestEntity>('MJ: AI Agent Requests', ctx.User);
                Assert(await reqRow.InnerLoad(CompositeKey.FromID(approvalId!)), 'Load persisted MJ: AI Agent Requests row');
                Assert(
                    (reqRow.Request ?? '').includes('[approval-binding:'),
                    'Approval request must embed tamper-evident [approval-binding:...] digest',
                );

                // 2. Reply on external EmailThreadA omitting AccountID and RecipientsJSON -> derives canonical audience & defers
                const replyRes = await runInboxAction(
                    ctx,
                    'Send Inbox Message',
                    fx.UserA,
                    {
                        ThreadID: fx.EmailThreadAId,
                        MessageKind: 'Reply',
                        BodyPlainText: 'Confirming receipt of your keynote request.',
                    },
                    { AgentID: fx.CosAgentID, AgentRunID: fx.AgentRunAId },
                );
                Assert(replyRes.Success, `Send Inbox Message (Reply) failed: ${replyRes.Message}`);
                AssertEqual(replyRes.ResultCode, 'PENDING_APPROVAL', 'External reply must also defer to PENDING_APPROVAL');
                const replyMessageId = getActionOutput<string>(replyRes, 'MessageID');
                Assert(Boolean(replyMessageId), 'Reply must return persisted pending-approval MessageID');
                const replyMsgRow = await ctx.Provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', fx.UserA);
                Assert(await replyMsgRow.InnerLoad(CompositeKey.FromID(replyMessageId!)), 'Load pending-approval reply message');
                Assert(
                    /^Re:\s+/i.test(replyMsgRow.Subject ?? '') && /keynote/i.test(replyMsgRow.Subject ?? ''),
                    `Reply with omitted Subject must inherit defaulted 'Re: <thread subject>' (got '${replyMsgRow.Subject ?? ''}')`,
                );
            } finally {
                await extPolicy.Delete();
            }

            // 3. Server-side EmailChannelMode='DraftOnly' ceiling on MJ: AI Agent User Policies MUST block
            //    even an INTERNAL recipient send from dispatching when Inbox policy permits AllowInternalAutoSend=true!
            const cosDraftOnlyPolicy = await ctx.Provider.GetEntityObject<MJAIAgentUserPolicyEntity>(
                'MJ: AI Agent User Policies',
                ctx.User,
            );
            cosDraftOnlyPolicy.NewRecord();
            cosDraftOnlyPolicy.AgentID = fx.CosAgentID;
            cosDraftOnlyPolicy.UserID = fx.UserA.ID;
            cosDraftOnlyPolicy.Status = 'Active';
            cosDraftOnlyPolicy.OnboardingStatus = 'Completed';
            cosDraftOnlyPolicy.CoordinationMode = 'Coordinator';
            cosDraftOnlyPolicy.EmailChannelMode = 'DraftOnly';
            Assert(
                await cosDraftOnlyPolicy.Save(),
                `Failed saving IMS5 COS DraftOnly policy: ${cosDraftOnlyPolicy.LatestResult?.CompleteMessage ?? ''}`,
            );
            AgentUserPolicyEngine.Instance.ClearCache();
            try {
                const internalDomain = fx.UserA.Email.split('@')[1] ?? 'canon-w5p.test';
                const internalSendRes = await runInboxAction(
                    ctx,
                    'Send Inbox Message',
                    fx.UserA,
                    {
                        AccountID: fx.EmailAccountAId,
                        RecipientsJSON: JSON.stringify([
                            { Address: `colleague@${internalDomain}`, Name: 'Internal Colleague', IsExternal: false },
                        ]),
                        Subject: 'Internal Sync Under DraftOnly Ceiling',
                        BodyPlainText: 'Should be routed to Pending Approval by DraftOnly ceiling.',
                        MessageKind: 'Original',
                    },
                    { AgentID: fx.CosAgentID, AgentRunID: fx.AgentRunAId },
                );
                Assert(internalSendRes.Success, `Internal send under DraftOnly failed: ${internalSendRes.Message}`);
                AssertEqual(
                    internalSendRes.ResultCode,
                    'PENDING_APPROVAL',
                    'Internal agent send under DraftOnly EmailChannelMode MUST defer to PENDING_APPROVAL',
                );
                const intMsgId = getActionOutput<string>(internalSendRes, 'MessageID');
                Assert(Boolean(intMsgId), 'Internal send deferred under DraftOnly must return MessageID');
                const intMsg = await ctx.Provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', fx.UserA);
                Assert(await intMsg.InnerLoad(CompositeKey.FromID(intMsgId!)), 'Load internal deferred message');
                AssertEqual(intMsg.OutboxState, 'Pending Approval', 'Internal message must stay Pending Approval');
                AssertEqual(intMsg.SentAt, null, 'Internal message under DraftOnly must NEVER be sent');
                Assert(
                    (intMsg.GovernanceDecisionJSON ?? '').includes('DraftOnly'),
                    'GovernanceDecisionJSON must record DraftOnly agent policy enforcement',
                );
            } finally {
                await cosDraftOnlyPolicy.Delete();
                AgentUserPolicyEngine.Instance.ClearCache();
            }
        },
    },
    {
        Id: 'inbox-management-skill.IMS6',
        Name: 'IMS6: Snooze or Archive Inbox Thread, Explain Inbox Thread Triage ($0), and Execute Inbox Provider Action work end-to-end',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const fx = requireFixture();
            const snoozeUntil = new Date(Date.now() + SNOOZE_HOURS_AHEAD * 60 * 60 * 1000).toISOString();

            // Snooze or Archive Inbox Thread — all 5 operations on an archive-capable Email thread
            for (const [op, extra, check] of [
                [
                    'MarkRead',
                    {},
                    (t: MJInboxThreadEntity) => {
                        AssertEqual(t.IsRead, true, 'MarkRead sets IsRead=true');
                        AssertEqual(t.UnreadCount, 0, 'MarkRead sets UnreadCount=0');
                    },
                ],
                [
                    'MarkUnread',
                    {},
                    (t: MJInboxThreadEntity) => {
                        AssertEqual(t.IsRead, false, 'MarkUnread sets IsRead=false');
                    },
                ],
                [
                    'Snooze',
                    { SnoozedUntil: snoozeUntil },
                    (t: MJInboxThreadEntity) => {
                        AssertEqual(t.Status, 'Snoozed', 'Snooze sets Status=Snoozed');
                        Assert(t.SnoozedUntil != null, 'Snooze sets SnoozedUntil');
                    },
                ],
                [
                    'Archive',
                    {},
                    (t: MJInboxThreadEntity) => {
                        AssertEqual(t.Status, 'Archived', 'Archive sets Status=Archived');
                        AssertEqual(t.IsArchived, true, 'Archive sets IsArchived=true');
                    },
                ],
                [
                    'Reopen',
                    {},
                    (t: MJInboxThreadEntity) => {
                        AssertEqual(t.Status, 'Open', 'Reopen restores Status=Open');
                        AssertEqual(t.IsArchived, false, 'Reopen sets IsArchived=false');
                    },
                ],
            ] as const) {
                const res = await runInboxAction(
                    ctx,
                    'Snooze or Archive Inbox Thread',
                    fx.UserA,
                    { ThreadID: fx.EmailThreadAId, Operation: op, ...extra },
                    { AgentID: fx.CosAgentID },
                );
                Assert(res.Success, `Snooze or Archive (${op}) failed: ${res.Message}`);
                const t = await ctx.Provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', fx.UserA);
                Assert(await t.InnerLoad(CompositeKey.FromID(fx.EmailThreadAId)), `Reload Email thread after ${op}`);
                check(t);
            }

            // Conversation-shaped Teams threads support MarkRead/MarkUnread/Snooze/Reopen
            // and fail closed on Archive (SupportsArchive=false).
            for (const [op, extra, check] of [
                [
                    'MarkRead',
                    {},
                    (t: MJInboxThreadEntity) => {
                        AssertEqual(t.IsRead, true, 'Teams MarkRead sets IsRead=true');
                        AssertEqual(t.UnreadCount, 0, 'Teams MarkRead sets UnreadCount=0');
                    },
                ],
                [
                    'MarkUnread',
                    {},
                    (t: MJInboxThreadEntity) => {
                        AssertEqual(t.IsRead, false, 'Teams MarkUnread sets IsRead=false');
                    },
                ],
                [
                    'Snooze',
                    { SnoozedUntil: snoozeUntil },
                    (t: MJInboxThreadEntity) => {
                        AssertEqual(t.Status, 'Snoozed', 'Teams Snooze sets Status=Snoozed');
                        Assert(t.SnoozedUntil != null, 'Teams Snooze sets SnoozedUntil');
                    },
                ],
                [
                    'Reopen',
                    {},
                    (t: MJInboxThreadEntity) => {
                        AssertEqual(t.Status, 'Open', 'Teams Reopen restores Status=Open');
                        AssertEqual(t.IsArchived, false, 'Teams Reopen keeps IsArchived=false');
                    },
                ],
            ] as const) {
                const res = await runInboxAction(
                    ctx,
                    'Snooze or Archive Inbox Thread',
                    fx.UserA,
                    { ThreadID: fx.TeamsThreadAId, Operation: op, ...extra },
                    { AgentID: fx.CosAgentID },
                );
                Assert(res.Success, `Teams Snooze or Archive (${op}) failed: ${res.Message}`);
                const t = await ctx.Provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', fx.UserA);
                Assert(await t.InnerLoad(CompositeKey.FromID(fx.TeamsThreadAId)), `Reload Teams thread after ${op}`);
                check(t);
            }

            const teamsArchiveRes = await runInboxAction(
                ctx,
                'Snooze or Archive Inbox Thread',
                fx.UserA,
                { ThreadID: fx.TeamsThreadAId, Operation: 'Archive' },
                { AgentID: fx.CosAgentID },
            );
            Assert(!teamsArchiveRes.Success, 'Teams Archive must fail closed because TeamsDelegatedChat declares SupportsArchive=false');
            Assert(
                (teamsArchiveRes.Message ?? '').includes('Archiving is not supported by this channel provider.'),
                `Expected fail-closed unsupported archive refusal message, got: ${teamsArchiveRes.Message ?? ''}`,
            );
            const teamsAfterArchive = await ctx.Provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', fx.UserA);
            Assert(await teamsAfterArchive.InnerLoad(CompositeKey.FromID(fx.TeamsThreadAId)), 'Reload Teams thread after refused Archive');
            AssertEqual(teamsAfterArchive.Status, 'Open', 'Refused Teams Archive must leave Status=Open');
            AssertEqual(teamsAfterArchive.IsArchived, false, 'Refused Teams Archive must leave IsArchived=false');

            // Explain Inbox Thread Triage ($0 provenance)
            const explainRes = await runInboxAction(
                ctx,
                'Explain Inbox Thread Triage',
                fx.UserA,
                { ThreadID: fx.LocalThreadAId },
                { AgentID: fx.CosAgentID },
            );
            Assert(explainRes.Success, `Explain Inbox Thread Triage failed: ${explainRes.Message}`);
            const provenance = getActionOutput<{
                Found: boolean;
                LockedByTier: Record<string, unknown>;
                AvailableProviderActions: Array<{ Descriptor: { ActionKey: string; SemanticAlias?: string } }>;
            }>(explainRes, 'ProvenanceJSON');
            AssertEqual(provenance?.Found, true, 'Explain Inbox Thread Triage must find LocalThreadA');
            Assert(typeof provenance?.LockedByTier === 'object' && provenance.LockedByTier !== null, 'LockedByTier map returned');
            Assert(
                (provenance?.AvailableProviderActions ?? []).some((a) => a.Descriptor.SemanticAlias === 'FlagForFollowUp'),
                'LocalJsonMultiSource must expose FlagForFollowUp provider action',
            );

            // Execute Inbox Provider Action (local FlagForFollowUp)
            const execRes = await runInboxAction(
                ctx,
                'Execute Inbox Provider Action',
                fx.UserA,
                {
                    ThreadID: fx.LocalThreadAId,
                    SemanticAlias: 'FlagForFollowUp',
                    ParamsJSON: JSON.stringify({ flagStatus: 'flagged' }),
                },
                { AgentID: fx.CosAgentID },
            );
            Assert(execRes.Success, `Execute Inbox Provider Action failed: ${execRes.Message}`);
            const execOut = getActionOutput<{
                Success: boolean;
                ActionKey?: string;
                PropagatedToSource: boolean;
                UndoToken?: Record<string, unknown>;
            }>(execRes, 'ResultJSON');
            AssertEqual(execOut?.PropagatedToSource, true, 'Local provider action must report PropagatedToSource=true');
            Assert(Boolean(execOut?.UndoToken), 'Local provider action must return UndoToken');
        },
    },
    {
        Id: 'inbox-management-skill.IMS7',
        Name: 'IMS7: Simulate -> Apply -> Rollback Inbox Triage Plan previews, persists personal rule + steering, and cleanly rolls back',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const fx = requireFixture();
            const ruleName = `IT252 VIP Sponsor Rule ${fx.Marker}`;
            const proposedRules = [
                {
                    Name: ruleName,
                    Description: 'Elevate sponsor threads to Urgent.',
                    Priority: 10,
                    ConditionsJSON: JSON.stringify({ SubjectContains: 'Sponsor' }),
                    ActionsJSON: JSON.stringify({ SetPriority: 'Urgent' }),
                    IsActive: true,
                },
            ];
            const proposedSteering = `Prioritize World Expo sponsor threads (${fx.Marker}).`;

            // 1. Simulate (100% read-only)
            const simRes = await runInboxAction(
                ctx,
                'Simulate Inbox Triage Plan',
                fx.UserA,
                {
                    ProposedRulesJSON: JSON.stringify(proposedRules),
                    ProposedSteeringText: proposedSteering,
                    SampleSize: 10,
                    IncludeAITriage: false,
                },
                { AgentID: fx.CosAgentID },
            );
            Assert(simRes.Success, `Simulate Inbox Triage Plan failed: ${simRes.Message}`);
            const simOut = getActionOutput<{ EvaluatedThreadCount: number }>(simRes, 'SimulationResultJSON');
            Assert((simOut?.EvaluatedThreadCount ?? 0) >= 1, 'Simulation must evaluate UserA threads');

            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const preApplyRules = await rv.RunView<MJInboxRuleEntity>(
                {
                    EntityName: 'MJ: Inbox Rules',
                    ExtraFilter: `OwnerUserID = '${EscapeSQLString(fx.UserA.ID)}' AND Name = '${EscapeSQLString(ruleName)}'`,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                ctx.User,
            );
            AssertEqual(preApplyRules.Results.length, 0, 'Simulate must perform ZERO DB writes');

            // 2. Apply
            const applyRes = await runInboxAction(
                ctx,
                'Apply Inbox Triage Plan',
                fx.UserA,
                {
                    ProposedRulesJSON: JSON.stringify(proposedRules),
                    ProposedSteeringText: proposedSteering,
                    Summary: 'IT252 sponsor triage plan',
                },
                { AgentID: fx.CosAgentID },
            );
            Assert(applyRes.Success, `Apply Inbox Triage Plan failed: ${applyRes.Message}`);
            const revisionId = getActionOutput<string>(applyRes, 'PlanRevisionID');
            const applyOut = getActionOutput<{ CreatedRuleIDs: string[]; UpdatedSteering: boolean }>(applyRes, 'ApplyResultJSON');
            Assert(Boolean(revisionId), 'Apply Inbox Triage Plan must return PlanRevisionID');
            AssertEqual(applyOut?.CreatedRuleIDs.length, 1, 'Apply must create 1 personal Inbox rule');
            AssertEqual(applyOut?.UpdatedSteering, true, 'Apply must update personal AI triage steering');

            const createdRuleId = applyOut!.CreatedRuleIDs[0]!;
            const ruleRow = await ctx.Provider.GetEntityObject<MJInboxRuleEntity>('MJ: Inbox Rules', ctx.User);
            Assert(await ruleRow.InnerLoad(CompositeKey.FromID(createdRuleId)), 'Load created rule row');
            AssertEqual(ruleRow.IsActive, true, 'Created rule must be Active after Apply');

            // 3. Rollback
            const rbRes = await runInboxAction(
                ctx,
                'Rollback Inbox Triage Plan',
                fx.UserA,
                { RevisionID: revisionId },
                { AgentID: fx.CosAgentID },
            );
            Assert(rbRes.Success, `Rollback Inbox Triage Plan failed: ${rbRes.Message}`);
            const rbOut = getActionOutput<{ DeactivatedRuleIDs: string[]; RestoredSteering: boolean }>(rbRes, 'RollbackResultJSON');
            Assert(
                (rbOut?.DeactivatedRuleIDs ?? []).some((id) => UUIDsEqual(id, createdRuleId)),
                'Rollback must deactivate created rule',
            );
            AssertEqual(rbOut?.RestoredSteering, true, 'Rollback must restore prior steering');

            const afterRbRule = await ctx.Provider.GetEntityObject<MJInboxRuleEntity>('MJ: Inbox Rules', ctx.User);
            Assert(await afterRbRule.InnerLoad(CompositeKey.FromID(createdRuleId)), 'Reload rule after rollback');
            AssertEqual(afterRbRule.IsActive, false, 'Rule must be deactivated after Rollback');
        },
    },
    {
        Id: 'inbox-management-skill.IMS8',
        Name: 'IMS8: Strict cross-user RLS isolation across Inbox actions + fail-closed OAuth AGENT_NOT_BOUND gate across all 12 actions',
        Fn: async (ctx: IntegrationCheckContext): Promise<void> => {
            const fx = requireFixture();

            // Part A: Cross-user RLS isolation — UserB MUST NOT read or mutate UserA's threads!
            const aThreadBefore = await ctx.Provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', fx.UserA);
            Assert(await aThreadBefore.InnerLoad(CompositeKey.FromID(fx.EmailThreadAId)), 'Load UserA thread before UserB attempts');
            const beforeStatus = aThreadBefore.Status;
            const beforePriority = aThreadBefore.TriagePriority;

            const bSearch = await runInboxAction(
                ctx,
                'Search Inbox Messages',
                fx.UserB,
                { Query: 'keynote' },
                { AgentID: fx.CosAgentID },
            );
            Assert(bSearch.Success, `UserB Search should succeed with 0 rows: ${bSearch.Message}`);
            const bRows = getActionOutput<Array<Record<string, unknown>>>(bSearch, 'ThreadsJSON') ?? [];
            AssertEqual(bRows.length, 0, 'UserB Search MUST return 0 of UserA threads');

            Assert(!(await runInboxAction(ctx, 'Get Inbox Thread', fx.UserB, { ThreadID: fx.EmailThreadAId }, { AgentID: fx.CosAgentID })).Success, 'UserB Get Inbox Thread on UserA thread must fail');
            Assert(!(await runInboxAction(ctx, 'Categorize & Tag Inbox Thread', fx.UserB, { ThreadID: fx.EmailThreadAId, Priority: 'Low' }, { AgentID: fx.CosAgentID })).Success, 'UserB Categorize on UserA thread must fail');
            Assert(!(await runInboxAction(ctx, 'Draft Inbox Reply', fx.UserB, { ThreadID: fx.EmailThreadAId, BodyPlainText: 'Cross-tenant hijack' }, { AgentID: fx.CosAgentID })).Success, 'UserB Draft on UserA thread must fail');
            Assert(!(await runInboxAction(ctx, 'Send Inbox Message', fx.UserB, { ThreadID: fx.EmailThreadAId, MessageKind: 'Reply', BodyPlainText: 'Cross-tenant send' }, { AgentID: fx.CosAgentID })).Success, 'UserB Send on UserA thread must fail');
            Assert(!(await runInboxAction(ctx, 'Attach Inbox Message to Record', fx.UserB, { ThreadID: fx.EmailThreadAId, TargetEntityName: 'MJ: Users', TargetRecordID: fx.UserB.ID }, { AgentID: fx.CosAgentID })).Success, 'UserB Attach on UserA thread must fail');
            Assert(!(await runInboxAction(ctx, 'Snooze or Archive Inbox Thread', fx.UserB, { ThreadID: fx.EmailThreadAId, Operation: 'Archive' }, { AgentID: fx.CosAgentID })).Success, 'UserB Archive on UserA thread must fail');
            Assert(!(await runInboxAction(ctx, 'Explain Inbox Thread Triage', fx.UserB, { ThreadID: fx.EmailThreadAId }, { AgentID: fx.CosAgentID })).Success, 'UserB Explain on UserA thread must fail');
            Assert(!(await runInboxAction(ctx, 'Execute Inbox Provider Action', fx.UserB, { ThreadID: fx.LocalThreadAId, SemanticAlias: 'FlagForFollowUp' }, { AgentID: fx.CosAgentID })).Success, 'UserB Execute Provider Action on UserA thread must fail');

            // Verify UserA's thread was NOT mutated by any UserB attempt (zero run-order dependence)
            const aThread = await ctx.Provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', fx.UserA);
            Assert(await aThread.InnerLoad(CompositeKey.FromID(fx.EmailThreadAId)), 'Reload UserA thread after UserB attempts');
            AssertEqual(aThread.Status, beforeStatus, 'UserA thread Status unchanged');
            AssertEqual(aThread.TriagePriority, beforePriority, 'UserA thread Priority unchanged');

            // Part B: Real-DB OAuth-backed account AGENT_NOT_BOUND gate across ALL 12 actions for UserB!
            // Create a disposable org-enabled Connected Account Type (zero mutation to shipped metadata rows).
            const ucaType = await ctx.Provider.GetEntityObject<MJUserConnectedAccountTypeEntity>(
                'MJ: User Connected Account Types',
                ctx.User,
            );
            ucaType.NewRecord();
            ucaType.Name = `IT252 OAuth Type ${fx.Marker}`;
            ucaType.Code = `it252-oauth-${fx.Marker}`;
            ucaType.Category = 'Communication';
            ucaType.AuthFlow = 'OAuth2 PKCE';
            ucaType.OAuthConfigJSON = JSON.stringify({
                authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
                tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
                defaultScopes: ['Mail.Read', 'Mail.Send'],
            });
            ucaType.IsEnabledForOrg = true;
            ucaType.AllowMultiplePerUser = false;
            ucaType.Status = 'Active';
            Assert(await ucaType.Save(), `Failed saving disposable UserConnectedAccountType: ${ucaType.LatestResult?.CompleteMessage ?? ''}`);

            let ucaId: string | null = null;
            let oauthAccountId: string | null = null;
            let bindingId: string | null = null;
            try {
                const uca = await ctx.Provider.GetEntityObject<MJUserConnectedAccountEntity>('MJ: User Connected Accounts', ctx.User);
                uca.NewRecord();
                uca.UserID = fx.UserB.ID;
                uca.TypeID = ucaType.ID;
                uca.Status = 'Connected';
                uca.ExternalAccountID = `it252-ext-${fx.Marker}`;
                uca.ExternalEmail = fx.UserB.Email;
                uca.DisplayName = `IT252 Connected OAuth ${fx.Marker}`;
                Assert(await uca.Save(), `Failed saving disposable UserConnectedAccount: ${uca.LatestResult?.CompleteMessage ?? ''}`);
                ucaId = uca.ID;
                const sysUser = await resolveInboxAdminUser(ctx);
                const oauthAcct = await ctx.Provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', sysUser);
                oauthAcct.NewRecord();
                oauthAcct.ChannelTypeID = fx.OutlookChannelTypeID;
                oauthAcct.OwnerUserID = fx.UserB.ID;
                oauthAcct.AccountScope = 'Personal';
                oauthAcct.DisplayLabel = `IT252 OAuth Mailbox ${fx.Marker}`;
                oauthAcct.AddressOrHandle = fx.UserB.Email;
                oauthAcct.UserConnectedAccountID = uca.ID;
                oauthAcct.HealthStatus = 'Healthy';
                oauthAcct.IsActive = true;
                Assert(await oauthAcct.Save(), `Failed saving OAuth Inbox Account: ${oauthAcct.LatestResult?.CompleteMessage ?? ''}`);
                oauthAccountId = oauthAcct.ID;

                const seededB = await CreateSeededInboxThreadAndMessage(ctx, fx.UserB, {
                    AccountID: oauthAccountId,
                    ProviderThreadID: `it252-oauth-thr-${fx.Marker}`,
                    ProviderMessageID: `it252-oauth-msg-${fx.Marker}`,
                    Subject: 'Bound OAuth Executive Memo',
                    Snippet: 'Quarterly governance check',
                    BodyPlainText: 'Confirming OAuth binding enforcement.',
                    SourceChannelKind: 'Email',
                    SenderName: 'Jordan Quinn',
                    SenderAddress: 'jordan@meridian-assoc.example',
                    IsExternalAudience: false,
                    IsRead: false,
                });

                // ALL 12 actions must return AGENT_NOT_BOUND with BindingRequestJSON while unbound!
                const unboundChecks: Array<[string, Record<string, unknown>]> = [
                    ['Search Inbox Messages', { Query: 'governance' }],
                    ['Get Inbox Thread', { ThreadID: seededB.ThreadID }],
                    ['Draft Inbox Reply', { ThreadID: seededB.ThreadID, BodyPlainText: 'Unbound draft' }],
                    ['Send Inbox Message', { AccountID: oauthAccountId, RecipientsJSON: JSON.stringify([{ Address: 'peer@meridian-assoc.example', IsExternal: false }]), Subject: 'Unbound', BodyPlainText: 'Blocked' }],
                    ['Categorize & Tag Inbox Thread', { ThreadID: seededB.ThreadID, Priority: 'High' }],
                    ['Attach Inbox Message to Record', { ThreadID: seededB.ThreadID, TargetEntityName: 'MJ: Users', TargetRecordID: fx.UserB.ID }],
                    ['Snooze or Archive Inbox Thread', { ThreadID: seededB.ThreadID, Operation: 'MarkRead' }],
                    ['Simulate Inbox Triage Plan', { SampleSize: 5 }],
                    ['Apply Inbox Triage Plan', { ProposedSteeringText: 'Unbound steering' }],
                    ['Rollback Inbox Triage Plan', {}],
                    ['Explain Inbox Thread Triage', { ThreadID: seededB.ThreadID }],
                    ['Execute Inbox Provider Action', { ThreadID: seededB.ThreadID, SemanticAlias: 'FlagForFollowUp' }],
                ];

                for (const [actionName, inputs] of unboundChecks) {
                    const denied = await runInboxAction(ctx, actionName, fx.UserB, inputs, { AgentID: fx.CosAgentID });
                    Assert(!denied.Success, `Unbound COS calling '${actionName}' must fail closed`);
                    AssertEqual(
                        denied.ResultCode,
                        'AGENT_NOT_BOUND',
                        `Unbound COS calling '${actionName}' must return AGENT_NOT_BOUND (got ${denied.ResultCode}: ${denied.Message})`,
                    );
                    Assert(
                        Boolean(getActionOutput<Record<string, unknown>>(denied, 'BindingRequestJSON')),
                        `'${actionName}' AGENT_NOT_BOUND must populate BindingRequestJSON`,
                    );
                }

                // Grant active MJ: User Connected Account Bindings for Chief of Staff -> Search & Get immediately succeed!
                const agentsEntity = ctx.Provider.EntityByName('MJ: AI Agents');
                Assert(!!agentsEntity, 'MJ: AI Agents entity metadata must exist');
                const binding = await ctx.Provider.GetEntityObject<MJUserConnectedAccountBindingEntity>(
                    'MJ: User Connected Account Bindings',
                    ctx.User,
                );
                binding.NewRecord();
                binding.UserConnectedAccountID = uca.ID;
                binding.UserID = fx.UserB.ID;
                binding.TargetEntityID = agentsEntity!.ID;
                binding.TargetRecordID = fx.CosAgentID;
                binding.IsEnabled = true;
                binding.AllowedScopesJSON = null; // null inherits full connected account scopes
                Assert(await binding.Save(), `Failed saving agent binding: ${binding.LatestResult?.CompleteMessage ?? ''}`);
                bindingId = binding.ID;

                const boundSearch = await runInboxAction(
                    ctx,
                    'Search Inbox Messages',
                    fx.UserB,
                    { Query: 'governance' },
                    { AgentID: fx.CosAgentID },
                );
                Assert(boundSearch.Success, `Bound COS Search Inbox Messages must succeed: ${boundSearch.Message}`);
                const boundRows = getActionOutput<Array<Record<string, unknown>>>(boundSearch, 'ThreadsJSON') ?? [];
                Assert(
                    boundRows.some((r) => UUIDsEqual(String(r.ID), seededB.ThreadID)),
                    'Bound COS must see OAuth-backed thread immediately after binding grant',
                );

                const boundGet = await runInboxAction(
                    ctx,
                    'Get Inbox Thread',
                    fx.UserB,
                    { ThreadID: seededB.ThreadID },
                    { AgentID: fx.CosAgentID },
                );
                Assert(boundGet.Success, `Bound COS Get Inbox Thread must succeed: ${boundGet.Message}`);
            } finally {
                if (bindingId) {
                    const b = await ctx.Provider.GetEntityObject<MJUserConnectedAccountBindingEntity>(
                        'MJ: User Connected Account Bindings',
                        ctx.User,
                    );
                    if (await b.InnerLoad(CompositeKey.FromID(bindingId))) {
                        await b.Delete();
                    }
                }
                if (oauthAccountId) {
                    await DeleteInboxDataForAccount(ctx, oauthAccountId, fx.UserB.ID);
                }
                if (ucaId) {
                    const delUca = await ctx.Provider.GetEntityObject<MJUserConnectedAccountEntity>(
                        'MJ: User Connected Accounts',
                        ctx.User,
                    );
                    if (await delUca.InnerLoad(CompositeKey.FromID(ucaId))) {
                        await delUca.Delete();
                    }
                }
                const delType = await ctx.Provider.GetEntityObject<MJUserConnectedAccountTypeEntity>(
                    'MJ: User Connected Account Types',
                    ctx.User,
                );
                if (await delType.InnerLoad(CompositeKey.FromID(ucaType.ID))) {
                    await delType.Delete();
                }
            }
        },
    },
];

for (const check of InboxManagementSkillChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}

IntegrationCheckRegistry.Instance.RegisterLifecycle(INBOX_MANAGEMENT_SKILL_BUNDLE, {
    Setup: async (ctx: IntegrationCheckContext) => {
        LoadInboxServer();
        const prevSecret = process.env[INBOX_HMAC_SECRET_ENV];
        if (!prevSecret?.trim()) {
            process.env[INBOX_HMAC_SECRET_ENV] = `it252-ephemeral-hmac-${randomUUID()}`;
        }

        await AIEngine.Instance.Config(false, ctx.User, ctx.Provider);
        await ActionEngineServer.Instance.Config(false, ctx.User, ctx.Provider);

        const cosAgent = AIEngine.Instance.Agents.find(
            (a) => (a.Name ?? '').trim().toLowerCase() === CHIEF_OF_STAFF_AGENT_NAME.toLowerCase(),
        );
        Assert(!!cosAgent, `Shipped agent '${CHIEF_OF_STAFF_AGENT_NAME}' must exist`);

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const uiRoleRes = await rv.RunView<{ ID: string; Name: string }>(
            {
                EntityName: 'MJ: Roles',
                Fields: ['ID', 'Name'],
                ExtraFilter: "Name = 'UI'",
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        Assert(uiRoleRes.Success && uiRoleRes.Results.length === 1, 'UI role must exist');
        const uiRoleId = uiRoleRes.Results[0]!.ID;

        const chRes = await rv.RunView<{ ID: string; DriverClass: string }>(
            {
                EntityName: 'MJ: Inbox Channel Types',
                Fields: ['ID', 'DriverClass'],
                ExtraFilter: "DriverClass IN ('OutlookGraph', 'TeamsDelegatedChat') AND IsActive = 1",
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User,
        );
        const outlookCt = chRes.Results.find((c) => c.DriverClass === 'OutlookGraph');
        const teamsCt = chRes.Results.find((c) => c.DriverClass === 'TeamsDelegatedChat');
        Assert(!!outlookCt && !!teamsCt, 'Active OutlookGraph and TeamsDelegatedChat channel types must exist');

        const marker = randomUUID().slice(0, 8);
        const tracker = CreateWave5TeardownTracker();

        // Pre-clean any stale IT252LocalFixtureProvider channel type (and orphaned accounts) left by an aborted earlier run
        const staleCtRes = await rv.RunView<MJInboxChannelTypeEntity>(
            {
                EntityName: 'MJ: Inbox Channel Types',
                ExtraFilter: `DriverClass = '${EscapeSQLString(IT252_LOCAL_DRIVER_CLASS)}'`,
                ResultType: 'entity_object',
                BypassCache: true,
            },
            ctx.User,
        );
        const sysUser = await resolveInboxAdminUser(ctx);
        for (const staleCt of staleCtRes.Success ? staleCtRes.Results : []) {
            const staleAccts = await rv.RunView<MJInboxAccountEntity>(
                {
                    EntityName: 'MJ: Inbox Accounts',
                    ExtraFilter: `ChannelTypeID = '${EscapeSQLString(staleCt.ID)}'`,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                sysUser,
            );
            for (const sa of staleAccts.Success ? staleAccts.Results : []) {
                await DeleteInboxDataForAccount(ctx, sa.ID, sa.OwnerUserID ?? sysUser.ID);
            }
            await staleCt.Delete();
        }

        const createdAccountIds: Array<{ Id: string; OwnerId: string }> = [];
        let localCtId: string | null = null;
        let agentRunId: string | null = null;
        try {
            const userA = await CreateWave5User(ctx, uiRoleId, 'UI', 'Morgan Vance', `it252a-${marker}`, tracker);
            const userB = await CreateWave5User(ctx, uiRoleId, 'UI', 'Taylor Reed', `it252b-${marker}`, tracker);

            // Disposable active LocalJsonMultiSource-backed channel type under a test-local DriverClass
            // (avoids UQ_InboxChannelType_DriverClass collision and never mutates shipped metadata rows).
            const localCt = await ctx.Provider.GetEntityObject<MJInboxChannelTypeEntity>('MJ: Inbox Channel Types', ctx.User);
            localCt.NewRecord();
            localCt.Name = `IT252 Local Fixture ${marker}`;
            localCt.DisplayName = `IT252 Local Fixture ${marker}`;
            localCt.Category = 'Custom';
            localCt.AuthMode = 'Local Fixture';
            localCt.DriverClass = IT252_LOCAL_DRIVER_CLASS;
            localCt.CapabilitiesJSON = JSON.stringify({
                Shape: 'Mail',
                SupportsThreads: true,
                SupportsDraftSync: true,
                ExternalAudienceAware: true,
                SupportsProviderSearch: true,
                SupportsReactions: true,
            });
            localCt.IsActive = true;
            Assert(await localCt.Save(), `Failed saving disposable ${IT252_LOCAL_DRIVER_CLASS} channel type: ${localCt.LatestResult?.CompleteMessage ?? ''}`);
            localCtId = localCt.ID;

            const makeAcct = async (channelTypeId: string, label: string): Promise<MJInboxAccountEntity> => {
                const acc = await ctx.Provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', sysUser);
                acc.NewRecord();
                acc.ChannelTypeID = channelTypeId;
                acc.OwnerUserID = userA.ID;
                acc.AccountScope = 'Personal';
                acc.DisplayLabel = label;
                acc.AddressOrHandle = userA.Email;
                acc.UserConnectedAccountID = null; // fixture-only non-OAuth account; IMS8 exercises real OAuth binding gate
                acc.HealthStatus = 'Healthy';
                acc.IsActive = true;
                Assert(await acc.Save(), `Failed saving Inbox Account '${label}': ${acc.LatestResult?.CompleteMessage ?? ''}`);
                createdAccountIds.push({ Id: acc.ID, OwnerId: userA.ID });
                return acc;
            };
            const emailAcct = await makeAcct(outlookCt!.ID, `IT252 Executive Email ${marker}`);
            const teamsAcct = await makeAcct(teamsCt!.ID, `IT252 Teams Ops Chat ${marker}`);
            const localAcct = await makeAcct(localCt.ID, `IT252 Local Source ${marker}`);

            const emailSeed = await CreateSeededInboxThreadAndMessage(ctx, userA, {
                AccountID: emailAcct.ID,
                ProviderThreadID: `it252-email-thr-${marker}`,
                ProviderMessageID: `it252-email-msg-${marker}`,
                Subject: 'Platinum Sponsor Keynote Confirmation Needed',
                Snippet: 'Please confirm keynote slot and sponsorship tier by 4 PM.',
                BodyPlainText: 'Hi Morgan, our board needs confirmation on the Platinum Sponsor keynote slot by 4:00 PM today.',
                SourceChannelKind: 'Email',
                SenderName: 'Elena Alvarez',
                SenderAddress: 'elena.alvarez@northwind-sponsors.example',
                IsExternalAudience: true,
                IsRead: false,
                TriagePriority: 'High',
            });

            const teamsSeed = await CreateSeededInboxThreadAndMessage(ctx, userA, {
                AccountID: teamsAcct.ID,
                ProviderThreadID: `it252-teams-thr-${marker}`,
                ProviderMessageID: `it252-teams-msg-${marker}`,
                Subject: 'Summit AV Soundcheck Moved to 2:00 PM',
                Snippet: 'Ballroom B mic check moved up by one hour.',
                BodyPlainText: 'Quick Teams update: Ballroom B soundcheck moved to 2:00 PM today.',
                SourceChannelKind: 'Teams',
                SenderName: 'Devon Park',
                SenderAddress: 'devon.park@meridian-assoc.example',
                IsExternalAudience: false,
                IsRead: false,
                TriagePriority: 'Normal',
            });

            const localSeed = await CreateSeededInboxThreadAndMessage(ctx, userA, {
                AccountID: localAcct.ID,
                ProviderThreadID: `it252-local-thr-${marker}`,
                ProviderMessageID: `it252-local-msg-${marker}`,
                Subject: 'Board Packet Final Sign-Off',
                Snippet: 'Final review requested before Friday distribution.',
                BodyPlainText: 'Please flag this board packet thread for executive follow-up.',
                SourceChannelKind: 'Email',
                SenderName: 'Casey Morgan',
                SenderAddress: 'casey@meridian-assoc.example',
                IsExternalAudience: false,
                IsRead: false,
                TriagePriority: 'Normal',
            });

            // Disposable MJ: AI Agent Runs row so IMS5 proves InitiatedByAgentRunID FK persistence
            const agentRun = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
            agentRun.NewRecord();
            agentRun.AgentID = cosAgent!.ID;
            agentRun.UserID = userA.ID;
            agentRun.Status = 'Completed';
            agentRun.StartedAt = new Date();
            agentRun.CompletedAt = new Date();
            Assert(await agentRun.Save(), `Failed saving disposable AgentRun for IMS5: ${agentRun.LatestResult?.CompleteMessage ?? ''}`);
            agentRunId = agentRun.ID;

            fixture = {
                Marker: marker,
                PreviousHmacSecret: prevSecret,
                Tracker: tracker,
                CosAgentID: cosAgent!.ID,
                CosAgentTypeID: cosAgent!.TypeID,
                UserA: userA,
                UserB: userB,
                OutlookChannelTypeID: outlookCt!.ID,
                TeamsChannelTypeID: teamsCt!.ID,
                LocalChannelTypeID: localCt.ID,
                EmailAccountAId: emailAcct.ID,
                TeamsAccountAId: teamsAcct.ID,
                LocalAccountAId: localAcct.ID,
                EmailThreadAId: emailSeed.ThreadID,
                TeamsThreadAId: teamsSeed.ThreadID,
                LocalThreadAId: localSeed.ThreadID,
                EmailMessageAId: emailSeed.MessageID,
                TeamsMessageAId: teamsSeed.MessageID,
                LocalMessageAId: localSeed.MessageID,
                AgentRunAId: agentRun.ID,
                CreatedTagNames: new Set<string>(),
            };
        } catch (err) {
            for (const acct of createdAccountIds) {
                try {
                    await DeleteInboxDataForAccount(ctx, acct.Id, acct.OwnerId);
                } catch { /* best-effort partial setup cleanup */ }
            }
            if (agentRunId) {
                try {
                    const run = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
                    if (await run.InnerLoad(CompositeKey.FromID(agentRunId))) await run.Delete();
                } catch { /* best-effort partial setup cleanup */ }
            }
            if (localCtId) {
                try {
                    const ct = await ctx.Provider.GetEntityObject<MJInboxChannelTypeEntity>('MJ: Inbox Channel Types', ctx.User);
                    if (await ct.InnerLoad(CompositeKey.FromID(localCtId))) await ct.Delete();
                } catch { /* best-effort partial setup cleanup */ }
            }
            try {
                await CleanupWave5Fixtures(INBOX_MANAGEMENT_SKILL_BUNDLE, ctx, tracker, true);
            } catch { /* best-effort partial setup cleanup */ }
            if (prevSecret === undefined) delete process.env[INBOX_HMAC_SECRET_ENV];
            else process.env[INBOX_HMAC_SECRET_ENV] = prevSecret;
            throw err;
        }
    },
    Teardown: async (ctx: IntegrationCheckContext) => {
        const fx = fixture;
        fixture = null;
        if (!fx) return;

        await RLSSessionContext.Instance.RunWithUser(ctx.User, async () => {
        const rv = RunView.FromMetadataProvider(ctx.Provider);

        // 1. Delete Inbox accounts & child threads/messages/links/approval requests
        for (const accountId of [fx.EmailAccountAId, fx.TeamsAccountAId, fx.LocalAccountAId]) {
            try {
                await DeleteInboxDataForAccount(ctx, accountId, fx.UserA.ID);
            } catch { /* best-effort teardown */ }
        }

        // 2. Delete disposable personal rules & user settings for UserA
        try {
            const rules = await rv.RunView<MJInboxRuleEntity>(
                {
                    EntityName: 'MJ: Inbox Rules',
                    ExtraFilter: `OwnerUserID = '${EscapeSQLString(fx.UserA.ID)}'`,
                    ResultType: 'entity_object',
                    BypassCache: true,
                },
                ctx.User,
            );
            for (const r of rules.Success ? rules.Results : []) {
                await r.Delete();
            }
        } catch { /* best-effort teardown */ }

        try {
            for (const uid of [fx.UserA.ID, fx.UserB.ID]) {
                const settings = await rv.RunView<MJUserSettingEntity>(
                    {
                        EntityName: 'MJ: User Settings',
                        ExtraFilter: `UserID = '${EscapeSQLString(uid)}'`,
                        ResultType: 'entity_object',
                        BypassCache: true,
                    },
                    ctx.User,
                );
                for (const s of settings.Success ? settings.Results : []) {
                    await s.Delete();
                }
            }
        } catch { /* best-effort teardown */ }

        // 3. Delete disposable native Tags created during IMS3
        for (const tagName of fx.CreatedTagNames) {
            try {
                const tags = await rv.RunView<MJTagEntity>(
                    {
                        EntityName: 'MJ: Tags',
                        ExtraFilter: `Name = '${EscapeSQLString(tagName)}'`,
                        ResultType: 'entity_object',
                        BypassCache: true,
                    },
                    ctx.User,
                );
                for (const t of tags.Success ? tags.Results : []) {
                    await t.Delete();
                }
            } catch { /* best-effort teardown */ }
        }

        // 4. Delete disposable AgentRun & LocalJsonMultiSource channel type
        try {
            const run = await ctx.Provider.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', ctx.User);
            if (await run.InnerLoad(CompositeKey.FromID(fx.AgentRunAId))) {
                await run.Delete();
            }
        } catch { /* best-effort teardown */ }

        try {
            const ct = await ctx.Provider.GetEntityObject<MJInboxChannelTypeEntity>('MJ: Inbox Channel Types', ctx.User);
            if (await ct.InnerLoad(CompositeKey.FromID(fx.LocalChannelTypeID))) {
                await ct.Delete();
            }
        } catch { /* best-effort teardown */ }

        // 5. Purge any AI Prompt Runs created for UserA/UserB via ORM before deleting users (FK_AIPromptRun_User)
        for (const uid of [fx.UserA.ID, fx.UserB.ID]) {
            try {
                const promptRuns = await rv.RunView<MJAIPromptRunEntity>(
                    {
                        EntityName: 'MJ: AI Prompt Runs',
                        ExtraFilter: `UserID = '${EscapeSQLString(uid)}'`,
                        ResultType: 'entity_object',
                        BypassCache: true,
                    },
                    ctx.User,
                );
                for (const pr of promptRuns.Success ? promptRuns.Results : []) {
                    await pr.Delete();
                }
            } catch { /* best-effort teardown */ }
        }

        // 6. Delete disposable UserA & UserB + audit/record changes
        await CleanupWave5Fixtures(INBOX_MANAGEMENT_SKILL_BUNDLE, ctx, fx.Tracker, false);
        });

        // 7. Restore INBOX_HMAC_SECRET
        if (fx.PreviousHmacSecret === undefined) {
            delete process.env[INBOX_HMAC_SECRET_ENV];
        } else {
            process.env[INBOX_HMAC_SECRET_ENV] = fx.PreviousHmacSecret;
        }
    },
});
