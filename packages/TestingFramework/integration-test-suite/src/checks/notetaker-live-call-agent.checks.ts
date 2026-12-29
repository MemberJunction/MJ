/**
 * @fileoverview Cross-database (SQL Server + PostgreSQL) deterministic (`$0`) integration checks
 * for Live Call Agent in the Notetaker (`notetaker-live-call-agent`, IT235):
 *
 * - `LCA1`: Host narrowing non-widening (`ResolveRealtimeChannelScope`, `NarrowRealtimeHostNarrowing`,
 *   `MinRealtimeToolPolicy`, `MinRealtimeOutputMode`), read-only `ToolPolicy` side-effect checks
 *   (`IsReadOnlyAction`, `ResolveActionSideEffectLevel`), and `MJAIAgentSessionEntityServer`
 *   protection of `toolPolicy`/`outputMode`/`hostNarrowing` against owner tampering.
 * - `LCA2`: `CardsChannelServer` live RLS + `RealtimeSessionProvenanceRegistry` verification on a
 *   real DB: provenanced readable `EntityLink` is preserved (`Verified: true`), while forged UUIDs
 *   and another user's private `MJ: Notetaker Sessions` record are stripped before persistence.
 * - `LCA3`: Org-level governance (`Notetaker.Enabled` & fail-closed `Notetaker.LiveCallAgent.Enabled`)
 *   and durable `NotetakerSession.LiveAgentSessionID` persistence + `SERVER_MANAGED` client guard.
 * - `LCA4`: Seeded metadata presence for the `Cards` realtime channel and
 *   `Realtime Call - Rolling Summary Compactor` prompt.
 */
import { randomUUID } from 'node:crypto';
import {
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    InstanceConfigEngine,
    type MJAIAgentChannelEntity,
    type MJAIAgentEntity,
    type MJAIAgentSessionEntity,
    type MJAIPromptEntity,
    type MJInstanceConfigurationEntity,
    type MJNotetakerSessionEntity,
    type MJUserEntity,
    type MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { RunWithTrustedSessionConfigWrites } from '@memberjunction/core-entities-server';
import { IsReadOnlyAction, ResolveActionSideEffectLevel } from '@memberjunction/actions-base';
import { MinRealtimeOutputMode } from '@memberjunction/ai';
import {
    CARDS_CHANNEL_CLIENT_PLUGIN_CLASS,
    CARDS_CHANNEL_KEY,
    CARDS_CHANNEL_SERVER_PLUGIN_CLASS,
    CARDS_STATE_SCHEMA_VERSION,
    MinRealtimeToolPolicy,
    NarrowRealtimeHostNarrowing,
    ResolveRealtimeChannelScope,
} from '@memberjunction/ai-core-plus';
import {
    CardsChannelServer,
    LoadCardsChannelServer,
    LoadNotetakerRemoteOperations,
    NOTETAKER_APPLICATION_ID,
    NOTETAKER_ENABLED_CONFIG_KEY,
    NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY,
    NotetakerAttachLiveAgentSessionOperation,
    NotetakerStartSessionOperation,
    ReadAttachedLiveAgentSessionId,
    RealtimeClientSessionService,
    RealtimeSessionProvenanceRegistry,
    StandardNotetaker,
} from '@memberjunction/ai-agents';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    DeleteRecordChangesForEntityRecord,
    DeleteRecordChangesForUser,
    ExecDialectSQL,
    QuoteIdent,
    QuoteTable,
    type SecurityCleanupFn,
} from './canon-wave2-security.fixtures';

LoadNotetakerRemoteOperations();
LoadCardsChannelServer();
void StandardNotetaker;

const BUNDLE = 'notetaker-live-call-agent';

async function resolveSystemUser(ctx: IntegrationCheckContext): Promise<UserInfo> {
    const sys =
        (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ??
        UserCache.Instance.GetSystemUser();
    Assert(sys != null, 'System user must be available for notetaker-live-call-agent check');
    return sys!;
}

async function lookupRoleIdByName(ctx: IntegrationCheckContext, roleName: string): Promise<string> {
    const rows = await ExecDialectSQL<{ ID: string }>(
        ctx,
        `SELECT ${QuoteIdent(ctx, 'ID')} AS ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'Role')} ` +
            `WHERE LOWER(${QuoteIdent(ctx, 'Name')}) = LOWER('${EscapeSQLString(roleName)}')`,
    );
    Assert(rows.length > 0, `Role '${roleName}' must exist in database`);
    return rows[0].ID;
}

async function createTempUser(
    ctx: IntegrationCheckContext,
    systemUser: UserInfo,
    cleanups: SecurityCleanupFn[],
    tag: string,
    label: string,
): Promise<UserInfo> {
    const userRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', systemUser);
    userRec.NewRecord();
    userRec.Name = `lca-${label}-${tag}`.slice(0, 100);
    userRec.FirstName = 'LCA';
    userRec.LastName = label;
    userRec.Email = `lca-${label}-${tag}@integration.test`.toLowerCase();
    userRec.Type = 'User';
    userRec.IsActive = true;
    Assert(await userRec.Save(), `Failed creating temp user '${label}': ${userRec.LatestResult?.CompleteMessage}`);

    const uiRoleId = await lookupRoleIdByName(ctx, 'UI');
    const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', systemUser);
    ur.NewRecord();
    ur.UserID = userRec.ID;
    ur.RoleID = uiRoleId;
    Assert(await ur.Save(), `Failed assigning UI role to '${label}': ${ur.LatestResult?.CompleteMessage}`);

    cleanups.push(async () => {
        const safeUserId = EscapeSQLString(userRec.ID);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'NotetakerSession')} WHERE ${QuoteIdent(ctx, 'OwnerUserID')} = '${safeUserId}'`,
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AIAgentSession')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'UserRole')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
        );
        await DeleteRecordChangesForUser(ctx, userRec.ID);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'User')} WHERE ${QuoteIdent(ctx, 'ID')} = '${safeUserId}'`,
        );
    });

    return new UserInfo(ctx.Provider, {
        ID: userRec.ID,
        Name: userRec.Name,
        FirstName: userRec.FirstName,
        LastName: userRec.LastName,
        Email: userRec.Email,
        Type: 'User',
        IsActive: true,
        UserRoles: [{ UserID: userRec.ID, RoleID: uiRoleId, Role: 'UI' }],
    });
}

async function resolveAnyAgentId(ctx: IntegrationCheckContext, systemUser: UserInfo): Promise<string> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<Pick<MJAIAgentEntity, 'ID'>>(
        { EntityName: 'MJ: AI Agents', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
        systemUser,
    );
    Assert(res.Success && res.Results.length > 0, 'At least one MJ: AI Agents row must exist');
    return res.Results[0].ID;
}

async function setInstanceConfigValue(
    ctx: IntegrationCheckContext,
    systemUser: UserInfo,
    featureKey: string,
    nextValue: string,
): Promise<{ PreviousValue: string; RowId: string }> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<MJInstanceConfigurationEntity>(
        {
            EntityName: 'MJ: Instance Configurations',
            ExtraFilter: `FeatureKey = '${EscapeSQLString(featureKey)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        systemUser,
    );
    Assert(res.Success && res.Results.length === 1, `Instance Configuration '${featureKey}' must be seeded`);
    const row = res.Results[0];
    const previousValue = row.Value;
    row.Value = nextValue;
    Assert(await row.Save(), `Failed updating Instance Configuration '${featureKey}': ${row.LatestResult?.CompleteMessage}`);
    const engine = InstanceConfigEngine.GetProviderInstance<InstanceConfigEngine>(ctx.Provider, InstanceConfigEngine);
    await engine.Config(true, systemUser, ctx.Provider);
    await InstanceConfigEngine.Instance.Config(true, systemUser, ctx.Provider);
    return { PreviousValue: previousValue, RowId: row.ID };
}

async function runCleanups(cleanups: SecurityCleanupFn[]): Promise<void> {
    for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
            await cleanups[i]();
        } catch {
            // Best-effort cleanup
        }
    }
}

async function checkNarrowingAndReadOnlyPolicy(ctx: IntegrationCheckContext): Promise<void> {
    // 1. Monotonic narrowing cannot widen listen-only / read-only / channel allowlist
    Assert(MinRealtimeOutputMode('listen-only', 'audio-and-text') === 'listen-only', 'OutputMode must never widen from listen-only');
    Assert(MinRealtimeToolPolicy('read-only', 'full') === 'read-only', 'ToolPolicy must never widen from read-only');

    const narrowed = NarrowRealtimeHostNarrowing(
        {
            OutputMode: 'listen-only',
            ToolPolicy: 'read-only',
            Channels: { Only: [CARDS_CHANNEL_KEY, 'ClientContextChannel'] },
        },
        {
            OutputMode: 'audio-and-text',
            ToolPolicy: 'full',
            Channels: { Only: [CARDS_CHANNEL_KEY, 'Whiteboard'] },
        },
    );
    Assert(narrowed?.OutputMode === 'listen-only', 'NarrowRealtimeHostNarrowing must preserve listen-only');
    Assert(narrowed?.ToolPolicy === 'read-only', 'NarrowRealtimeHostNarrowing must preserve read-only');
    Assert(
        Array.isArray(narrowed?.Channels?.Only) &&
            narrowed.Channels.Only.includes(CARDS_CHANNEL_KEY) &&
            !narrowed.Channels.Only.includes('Whiteboard'),
        'NarrowRealtimeHostNarrowing must intersect Channels.Only and exclude Whiteboard',
    );

    const scope = ResolveRealtimeChannelScope({
        Candidates: [
            { Key: CARDS_CHANNEL_KEY, DefaultAvailability: 'all-sessions', DisplayPolicy: 'on-demand', MaxExposure: 'state', Registry: 'active', HostDeclared: true },
            { Key: 'Whiteboard', DefaultAvailability: 'all-sessions', DisplayPolicy: 'on-demand', MaxExposure: 'state', Registry: 'active' },
        ],
        HostNarrowing: { Only: [CARDS_CHANNEL_KEY], Exclude: ['Whiteboard'] },
    });
    const scopedKeys = scope.Channels.map((c) => c.Key);
    Assert(scopedKeys.includes(CARDS_CHANNEL_KEY), 'Cards channel must remain in narrowed scope');
    Assert(!scopedKeys.includes('Whiteboard'), 'Excluded Whiteboard channel must be dropped by HostNarrowing');

    // 2. Read-only ToolPolicy side-effect level enforcement
    Assert(ResolveActionSideEffectLevel({ ConfigObject: { sideEffectLevel: 'read' } }) === 'read', 'Explicit read sideEffectLevel resolves to read');
    Assert(IsReadOnlyAction({ ConfigObject: { sideEffectLevel: 'read' } }) === true, 'Explicit read action allowed under read-only');
    Assert(IsReadOnlyAction({ ConfigObject: { sideEffectLevel: 'write-recoverable' } }) === false, 'write-recoverable blocked under read-only');
    Assert(IsReadOnlyAction({ ConfigObject: { sideEffectLevel: 'irreversible' } }) === false, 'irreversible blocked under read-only');
    Assert(IsReadOnlyAction({ ConfigObject: { Verb: 'Create' } }) === false, 'Mutating integration verb fails closed under read-only');

    // 3. Protected session config keys cannot be tampered by session owner
    const systemUser = await resolveSystemUser(ctx);
    const cleanups: SecurityCleanupFn[] = [];
    try {
        const tag = randomUUID().slice(0, 8);
        const alice = await createTempUser(ctx, systemUser, cleanups, tag, 'lca1');
        const agentId = await resolveAnyAgentId(ctx, systemUser);

        const session = await ctx.Provider.GetEntityObject<MJAIAgentSessionEntity>('MJ: AI Agent Sessions', systemUser);
        session.NewRecord();
        session.AgentID = agentId;
        session.UserID = alice.ID;
        session.Status = 'Active';
        session.Config_ = JSON.stringify({ outputMode: 'listen-only', toolPolicy: 'read-only' });
        const savedTrusted = await RunWithTrustedSessionConfigWrites(() => session.Save());
        Assert(savedTrusted, `Failed creating AIAgentSession fixture: ${session.LatestResult?.CompleteMessage}`);

        const ownerCopy = await ctx.Provider.GetEntityObject<MJAIAgentSessionEntity>('MJ: AI Agent Sessions', alice);
        Assert(await ownerCopy.Load(session.ID), 'Owner should load own AIAgentSession');
        ownerCopy.Config_ = JSON.stringify({ outputMode: 'audio-and-text', toolPolicy: 'full' });
        const tamperedSaved = await ownerCopy.Save();
        Assert(!tamperedSaved, 'Owner tampering with protected outputMode/toolPolicy keys must be refused');
    } finally {
        await runCleanups(cleanups);
    }
}

async function checkCardsProvenanceAndRls(ctx: IntegrationCheckContext): Promise<void> {
    const systemUser = await resolveSystemUser(ctx);
    const cleanups: SecurityCleanupFn[] = [];
    try {
        const tag = randomUUID().slice(0, 8);
        const alice = await createTempUser(ctx, systemUser, cleanups, tag, 'alice');
        const mallory = await createTempUser(ctx, systemUser, cleanups, tag, 'mallory');
        const agentId = await resolveAnyAgentId(ctx, systemUser);

        const agentSession = await ctx.Provider.GetEntityObject<MJAIAgentSessionEntity>('MJ: AI Agent Sessions', systemUser);
        agentSession.NewRecord();
        agentSession.AgentID = agentId;
        agentSession.UserID = alice.ID;
        agentSession.Status = 'Active';
        Assert(await agentSession.Save(), `Failed creating AIAgentSession: ${agentSession.LatestResult?.CompleteMessage}`);

        // Start one private NotetakerSession for Alice and one for Mallory
        const startOp = new NotetakerStartSessionOperation();
        const nowIso = new Date().toISOString();
        const aliceNtRes = await startOp.Execute(
            {
                Title: `Alice Private Call ${tag}`,
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: 'Recording enabled',
                DisclosurePostedAt: nowIso,
                VisibilityScope: 'Private',
            },
            { provider: ctx.Provider, user: alice },
        );
        Assert(aliceNtRes.Success && aliceNtRes.Output != null, `Alice StartSession failed: ${aliceNtRes.ErrorMessage}`);

        const malloryNtRes = await startOp.Execute(
            {
                Title: `Mallory Private Call ${tag}`,
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: 'Recording enabled',
                DisclosurePostedAt: nowIso,
                VisibilityScope: 'Private',
            },
            { provider: ctx.Provider, user: mallory },
        );
        Assert(malloryNtRes.Success && malloryNtRes.Output != null, `Mallory StartSession failed: ${malloryNtRes.ErrorMessage}`);

        // Only Alice's own NotetakerSession has verified provenance in this live agent session
        RealtimeSessionProvenanceRegistry.Instance.ClearSession(agentSession.ID);
        RealtimeSessionProvenanceRegistry.Instance.RecordProvenance(
            agentSession.ID,
            'MJ: Notetaker Sessions',
            aliceNtRes.Output!.SessionID,
            'tool',
        );

        const server = new CardsChannelServer();
        server.Initialize({
            AgentSessionID: agentSession.ID,
            AgentID: agentId,
            UserID: alice.ID,
            ConversationID: null,
        });
        server.SetSessionDataContext(alice, ctx.Provider);

        const rawState = JSON.stringify({
            SchemaVersion: CARDS_STATE_SCHEMA_VERSION,
            DismissedCount: 0,
            Cards: [
                {
                    ID: 'card-valid',
                    Kind: 'info',
                    Format: 'structured',
                    Title: 'Alice Own Session',
                    TimestampMs: Date.now(),
                    Pinned: true,
                    Dismissed: false,
                    EntityLink: {
                        EntityName: 'MJ: Notetaker Sessions',
                        RecordID: aliceNtRes.Output!.SessionID,
                        DisplayText: 'Alice Call',
                    },
                },
                {
                    ID: 'card-forged-uuid',
                    Kind: 'warning',
                    Format: 'structured',
                    Title: 'Hallucinated Record',
                    TimestampMs: Date.now(),
                    Pinned: false,
                    Dismissed: false,
                    EntityLink: {
                        EntityName: 'MJ: Notetaker Sessions',
                        RecordID: randomUUID(),
                        DisplayText: 'Fake Record',
                    },
                },
                {
                    ID: 'card-cross-tenant',
                    Kind: 'warning',
                    Format: 'structured',
                    Title: 'Mallory Private Session',
                    TimestampMs: Date.now(),
                    Pinned: false,
                    Dismissed: false,
                    EntityLink: {
                        EntityName: 'MJ: Notetaker Sessions',
                        RecordID: malloryNtRes.Output!.SessionID,
                        DisplayText: 'Mallory Secret',
                    },
                },
            ],
        });

        const validated = await server.ValidateState(rawState);
        Assert(validated.Valid && validated.State != null, 'CardsChannelServer.ValidateState must succeed');
        const byId = new Map(validated.State!.Cards.map((c) => [c.ID, c]));

        Assert(
            byId.get('card-valid')?.EntityLink?.Verified === true,
            'Provenanced RLS-readable EntityLink must be marked Verified=true',
        );
        Assert(
            byId.get('card-forged-uuid')?.EntityLink === undefined,
            'Fabricated non-existent EntityLink must be stripped before persistence',
        );
        Assert(
            byId.get('card-cross-tenant')?.EntityLink === undefined,
            'Cross-tenant Mallory EntityLink must be stripped before persistence',
        );
        RealtimeSessionProvenanceRegistry.Instance.ClearSession(agentSession.ID);
    } finally {
        await runCleanups(cleanups);
    }
}

async function checkOrgGovernanceAndSessionPersistence(ctx: IntegrationCheckContext): Promise<void> {
    const systemUser = await resolveSystemUser(ctx);
    const cleanups: SecurityCleanupFn[] = [];
    try {
        const tag = randomUUID().slice(0, 8);
        const alice = await createTempUser(ctx, systemUser, cleanups, tag, 'gov');
        const agentId = await resolveAnyAgentId(ctx, systemUser);

        // Refresh InstanceConfigEngine from live DB
        const engine = InstanceConfigEngine.GetProviderInstance<InstanceConfigEngine>(
            ctx.Provider,
            InstanceConfigEngine,
        ) as InstanceConfigEngine;
        await engine.Config(true, systemUser, ctx.Provider);

        Assert(
            engine.GetBoolean(NOTETAKER_ENABLED_CONFIG_KEY, true) === true,
            'Notetaker.Enabled must default to true in seeded Instance Configurations',
        );
        Assert(
            engine.GetBoolean(NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY, false) === false,
            'Notetaker.LiveCallAgent.Enabled must default to false (fail-closed) in seeded Instance Configurations',
        );

        // Start a NotetakerSession and AIAgentSession
        const startOp = new NotetakerStartSessionOperation();
        const ntStartRes = await startOp.Execute(
            {
                Title: `Governance Test Call ${tag}`,
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: 'Recording enabled',
                DisclosurePostedAt: new Date().toISOString(),
            },
            { provider: ctx.Provider, user: alice },
        );
        Assert(ntStartRes.Success && ntStartRes.Output != null, `StartSession failed: ${ntStartRes.ErrorMessage}`);
        const ntSessionId = ntStartRes.Output!.SessionID;

        const agentSession = await ctx.Provider.GetEntityObject<MJAIAgentSessionEntity>('MJ: AI Agent Sessions', systemUser);
        agentSession.NewRecord();
        agentSession.AgentID = agentId;
        agentSession.UserID = alice.ID;
        agentSession.Status = 'Active';
        Assert(await agentSession.Save(), `Failed creating AIAgentSession: ${agentSession.LatestResult?.CompleteMessage}`);

        // 1. Default Notetaker.LiveCallAgent.Enabled=false -> AttachLiveAgentSession & Realtime mint MUST fail closed
        const attachOp = new NotetakerAttachLiveAgentSessionOperation();
        const attachBlocked = await attachOp.Execute(
            { SessionID: ntSessionId, LiveAgentSessionID: agentSession.ID },
            { provider: ctx.Provider, user: alice },
        );
        Assert(
            !attachBlocked.Success && attachBlocked.ResultCode === 'DISABLED_BY_ORG',
            `Notetaker.AttachLiveAgentSession must fail closed with DISABLED_BY_ORG when LiveCallAgent toggle is false (got Success=${attachBlocked.Success}, code=${attachBlocked.ResultCode})`,
        );

        const realtimeSvc = new RealtimeClientSessionService();
        const blockedMint = await realtimeSvc.PrepareClientSession(
            {
                TargetAgentID: agentId,
                AgentSessionID: agentSession.ID,
                ApplicationID: NOTETAKER_APPLICATION_ID,
            },
            alice,
            ctx.Provider,
        );
        Assert(
            !blockedMint.Success && (blockedMint.ErrorMessage ?? '').includes('Live Call Agent is disabled'),
            'PrepareClientSession must fail closed for Notetaker when LiveCallAgent toggle is false',
        );

        // 2. Direct non-System CRUD trying to spoof LiveAgentSessionID MUST be refused
        const directSpoofBlocked = await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
            const ntEntity = await ctx.Provider.GetEntityObject<MJNotetakerSessionEntity>('MJ: Notetaker Sessions', alice);
            Assert(await ntEntity.Load(ntSessionId), 'Owner should load own NotetakerSession');
            ntEntity.LiveAgentSessionID = agentSession.ID;
            return !(await ntEntity.Save());
        });
        Assert(directSpoofBlocked, 'Direct client CRUD mutation of LiveAgentSessionID must be refused by MJNotetakerSessionEntityServer');

        // 3. Temporarily enable Notetaker.LiveCallAgent.Enabled='true' -> AttachLiveAgentSession persists LiveAgentSessionID durably
        const prevLca = await setInstanceConfigValue(ctx, systemUser, NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY, 'true');
        cleanups.push(async () => {
            await setInstanceConfigValue(ctx, systemUser, NOTETAKER_LIVE_CALL_AGENT_ENABLED_CONFIG_KEY, prevLca.PreviousValue);
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Instance Configurations', prevLca.RowId);
        });

        const attachRes = await attachOp.Execute(
            { SessionID: ntSessionId, LiveAgentSessionID: agentSession.ID },
            { provider: ctx.Provider, user: alice },
        );
        Assert(
            attachRes.Success && attachRes.Output?.Attached === true && UUIDsEqual(attachRes.Output.LiveAgentSessionID, agentSession.ID),
            `AttachLiveAgentSession must succeed when enabled: ${attachRes.ErrorMessage ?? attachRes.ResultCode}`,
        );

        const reloaded = await ctx.Provider.GetEntityObject<MJNotetakerSessionEntity>('MJ: Notetaker Sessions', systemUser);
        Assert(await reloaded.Load(ntSessionId), 'Reloaded NotetakerSession must exist');
        Assert(
            UUIDsEqual(reloaded.LiveAgentSessionID, agentSession.ID),
            'NotetakerSession.LiveAgentSessionID column must be persisted in database',
        );
        Assert(
            UUIDsEqual(ReadAttachedLiveAgentSessionId(reloaded), agentSession.ID),
            'ReadAttachedLiveAgentSessionId must return persisted LiveAgentSessionID',
        );

        // 4. Temporarily disable Notetaker.Enabled='false' -> StartSession fails closed with DISABLED_BY_ORG
        const prevNt = await setInstanceConfigValue(ctx, systemUser, NOTETAKER_ENABLED_CONFIG_KEY, 'false');
        cleanups.push(async () => {
            await setInstanceConfigValue(ctx, systemUser, NOTETAKER_ENABLED_CONFIG_KEY, prevNt.PreviousValue);
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Instance Configurations', prevNt.RowId);
        });

        const disabledStart = await startOp.Execute(
            {
                Title: `Disabled Org Call ${tag}`,
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: 'Recording enabled',
                DisclosurePostedAt: new Date().toISOString(),
            },
            { provider: ctx.Provider, user: alice },
        );
        Assert(
            !disabledStart.Success && disabledStart.ResultCode === 'DISABLED_BY_ORG',
            `Notetaker.StartSession must fail closed with DISABLED_BY_ORG when Notetaker.Enabled is false (got code=${disabledStart.ResultCode})`,
        );
    } finally {
        await runCleanups(cleanups);
    }
}

async function checkSeededMetadata(ctx: IntegrationCheckContext): Promise<void> {
    const systemUser = await resolveSystemUser(ctx);
    const rv = RunView.FromMetadataProvider(ctx.Provider);

    const chRes = await rv.RunView<MJAIAgentChannelEntity>(
        {
            EntityName: 'MJ: AI Agent Channels',
            ExtraFilter: `Name = '${EscapeSQLString(CARDS_CHANNEL_KEY)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        systemUser,
    );
    Assert(chRes.Success && chRes.Results.length === 1, 'Cards channel row must be seeded in MJ: AI Agent Channels');
    const cardsChannel = chRes.Results[0];
    Assert(cardsChannel.IsActive === true, 'Cards channel must be IsActive=true');
    Assert(cardsChannel.ClientPluginClass === CARDS_CHANNEL_CLIENT_PLUGIN_CLASS, `Cards ClientPluginClass must be '${CARDS_CHANNEL_CLIENT_PLUGIN_CLASS}'`);
    Assert(cardsChannel.ServerPluginClass === CARDS_CHANNEL_SERVER_PLUGIN_CLASS, `Cards ServerPluginClass must be '${CARDS_CHANNEL_SERVER_PLUGIN_CLASS}'`);

    const promptRes = await rv.RunView<MJAIPromptEntity>(
        {
            EntityName: 'MJ: AI Prompts',
            ExtraFilter: "Name = 'Realtime Call - Rolling Summary Compactor'",
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        systemUser,
    );
    Assert(
        promptRes.Success && promptRes.Results.length === 1 && promptRes.Results[0].Status === 'Active',
        'Realtime Call - Rolling Summary Compactor prompt must be seeded and Active',
    );
}

export const NotetakerLiveCallAgentChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.LCA1`,
        Name: 'Host narrowing non-widening, read-only ToolPolicy, and session config tamper protection',
        Fn: checkNarrowingAndReadOnlyPolicy,
    },
    {
        Id: `${BUNDLE}.LCA2`,
        Name: 'CardsChannelServer live RLS and session provenance strip forged and cross-tenant EntityLinks',
        Fn: checkCardsProvenanceAndRls,
    },
    {
        Id: `${BUNDLE}.LCA3`,
        Name: 'Org toggles fail closed, LiveAgentSessionID persists durably, and CRUD spoofing is blocked',
        Fn: checkOrgGovernanceAndSessionPersistence,
    },
    {
        Id: `${BUNDLE}.LCA4`,
        Name: 'Cards realtime channel and Rolling Summary Compactor prompt are seeded in metadata',
        Fn: checkSeededMetadata,
    },
];

for (const check of NotetakerLiveCallAgentChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
