/** IT254. Substitute only synthetic search hits and closed-set decisions. Authorization,
 * persistence, grant revocation and personal graph writes run against the integration DB. */
import { randomUUID } from 'node:crypto';
import { FlushPendingVisibilityAuditWrites, RunView, UserInfo, UserRoleInfo, WellKnownUserSource, type BaseEntity } from '@memberjunction/core';
import type {
    MJArtifactEntity, MJArtifactVersionEntity, MJFileEntity, MJGraphEdgeEntity, MJInboxAccountEntity, MJInboxEntityLinkEntity,
    MJUserEntity, MJUserRoleEntity, RelatedContextTargetKind,
} from '@memberjunction/core-entities';
import { UserScopedGraphService } from '@memberjunction/core-entities-server';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    CreatePrincipalContext, SEMANTIC_SPAN_RESOLVER_ID, InboxService, LoadInboxServer, PersistSemanticLinks,
    SemanticSpanEntityResolver, UniversalSemanticMentionRecall, VerifyTextQuoteAnchor,
    type InboxEntityResolutionContext, type SemanticSpanExecutor, type SemanticSpanIntent, ParseInboxTextQuoteAnchor,
} from '@memberjunction/inbox-server';
import { StorageAccessEvaluator } from '@memberjunction/storage';
import type { SearchResultItem } from '@memberjunction/search-engine';
import { Assert, AssertEqual, IntegrationCheckRegistry, SkipCheck, type IntegrationCheckContext, type NamedCheck } from '@memberjunction/testing-integration';
import {
    CleanupWave5Fixtures, CreateWave5Concept, CreateWave5Graph, CreateWave5TeardownTracker, CreateWave5User,
    GrantWave5GraphPermission, ResolveWave5Lookups, type Wave5TeardownTracker,
} from './canon-wave5-promotion.fixtures.js';
import {
    DeleteRecordChangesForEntityRecord, DeleteRecordChangesForUser, ExecDialectSQL, QuoteIdent, QuoteTable,
} from './canon-wave2-security.fixtures.js';
import { CreateSeededInboxThreadAndMessage, DeleteInboxDataForAccount } from './inbox-management-skill.checks.js';
import { AddStorageFixturePermission, type AccountFixture } from './storage.checks.js';
import { UseMemoryStorage } from './video-studio-fakes.js';

const bundle = 'inbox-semantic-mentions';
const person = 'Morgan Vance';
const documentTitle = 'Cold Chain Contingency Review';
const alternateTitle = 'Cold Chain Review';
const policyTitle = 'Sponsor Receiving Policy';
const fileTitle = 'Freight Inspection Checklist';

interface Fixture {
    ctx: IntegrationCheckContext;
    tracker: Wave5TeardownTracker;
    owner: UserInfo;
    accountID: string;
    resolverID: string;
    secret: string;
    source: InboxService;
}

async function requireID(ctx: IntegrationCheckContext, entity: string, filter: string): Promise<string> {
    const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string }>({
        EntityName: entity, ExtraFilter: filter, Fields: ['ID'], BypassCache: true, ResultType: 'simple',
    }, ctx.User);
    Assert(rows.Success && rows.Results.length === 1, 'Expected unique ' + entity + ': ' + filter);
    return rows.Results[0].ID;
}

async function cleanupGraph(ctx: IntegrationCheckContext, owner: UserInfo): Promise<void> {
    const graph = await UserScopedGraphService.Instance.ResolveUserGraphForUser(ctx.Provider, owner);
    if (!graph) return;
    const admin = await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider) ?? ctx.User;
    for (const entity of ['MJ: Graph Edges', 'MJ: Graph Concepts', 'MJ: Graph Edge Providers']) {
        // UI role intentionally has CanDelete = false on MJ: Graph Edge Providers; clean those as admin.
        const actor = entity === 'MJ: Graph Edge Providers' ? admin : owner;
        const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView<BaseEntity>({
            EntityName: entity, ExtraFilter: `GraphID = '${EscapeSQLString(graph.ID)}'`, BypassCache: true, ResultType: 'entity_object',
        }, actor);
        Assert(rows.Success, 'Failed loading disposable graph rows for ' + entity);
        for (const row of rows.Results) Assert(await row.Delete(), row.LatestResult?.CompleteMessage ?? 'Graph fixture cleanup');
    }
    Assert(await graph.Delete(), graph.LatestResult?.CompleteMessage ?? 'Personal graph cleanup');
}

async function resolveNonSystemOwner(ctx: IntegrationCheckContext, tracker: Wave5TeardownTracker): Promise<UserInfo> {
    const existing = (UserCache.Instance.Users ?? []).find(
        u => u.IsActive && u.IsOwner && !WellKnownUserSource.Instance.IsSystemUser(u),
    );
    if (existing) return existing;
    const uiRoleID = await requireID(ctx, 'MJ: Roles', "Name = 'UI'");
    const devRoleID = await requireID(ctx, 'MJ: Roles', "Name = 'Developer'");
    const suffix = 'it254-' + randomUUID().slice(0, 8);
    const userEntity = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', ctx.User);
    userEntity.NewRecord();
    userEntity.Name = `Owner ${suffix}`;
    userEntity.FirstName = 'Owner';
    userEntity.LastName = suffix;
    userEntity.Email = `owner-${suffix}@canon-w5p.test`;
    userEntity.Type = 'Owner';
    userEntity.IsActive = true;
    Assert(await userEntity.Save(), `Failed creating disposable Owner user: ${userEntity.LatestResult?.CompleteMessage ?? ''}`);
    tracker.UserIDs.push(userEntity.ID);
    tracker.Cleanups.push(async () => {
        await FlushPendingVisibilityAuditWrites();
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'ActionExecutionLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${EscapeSQLString(userEntity.ID)}'`,
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${EscapeSQLString(userEntity.ID)}'`,
        );
        await DeleteRecordChangesForUser(ctx, userEntity.ID);
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', userEntity.ID);
        await userEntity.Delete();
    });
    const assignedRoles: UserRoleInfo[] = [];
    for (const [roleID, roleName] of [[uiRoleID, 'UI'], [devRoleID, 'Developer']] as const) {
        const userRole = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
        userRole.NewRecord();
        userRole.UserID = userEntity.ID;
        userRole.RoleID = roleID;
        Assert(await userRole.Save(), `Failed assigning ${roleName} role to disposable Owner: ${userRole.LatestResult?.CompleteMessage ?? ''}`);
        tracker.Cleanups.push(async () => {
            await DeleteRecordChangesForEntityRecord(ctx, 'MJ: User Roles', userRole.ID);
            await userRole.Delete();
        });
        assignedRoles.push(new UserRoleInfo({ UserID: userEntity.ID, RoleID: roleID, Role: roleName }));
    }
    return new UserInfo(ctx.Provider, {
        ID: userEntity.ID, Name: userEntity.Name, Email: userEntity.Email,
        FirstName: userEntity.FirstName, LastName: userEntity.LastName, Type: 'Owner', IsActive: true,
        UserRoles: assignedRoles,
    });
}

async function withMailbox(ctx: IntegrationCheckContext, check: (fx: Fixture) => Promise<void>): Promise<void> {
    LoadInboxServer();
    const tracker = CreateWave5TeardownTracker();
    const secret = randomUUID();
    let failed = true;
    try {
        const role = await requireID(ctx, 'MJ: Roles', "Name = 'UI'");
        const owner = await CreateWave5User(ctx, role, 'UI', person, 'it254-' + randomUUID().slice(0, 8), tracker);
        const admin = await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider) ?? ctx.User;
        const account = await ctx.Provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', admin);
        account.NewRecord();
        account.ChannelTypeID = await requireID(ctx, 'MJ: Inbox Channel Types', "DriverClass = 'OutlookGraph' AND IsActive = 1");
        account.OwnerUserID = owner.ID;
        account.AccountScope = 'Personal';
        account.DisplayLabel = 'IT254 ' + owner.Name;
        account.AddressOrHandle = owner.Email;
        account.HealthStatus = 'Healthy';
        account.IsActive = true;
        Assert(await account.Save(), account.LatestResult?.CompleteMessage ?? 'Create fixture mailbox');
        tracker.Cleanups.push(() => DeleteInboxDataForAccount(ctx, account.ID, owner.ID));
        tracker.Cleanups.push(() => cleanupGraph(ctx, owner));
        const resolverID = await requireID(ctx, 'MJ: Inbox Entity Resolvers', "DriverClass = 'SemanticSpan' AND IsEnabled = 1");
        Assert(UUIDsEqual(resolverID, SEMANTIC_SPAN_RESOLVER_ID), 'Unexpected SemanticSpan resolver identity');
        await check({ ctx, tracker, owner, accountID: account.ID, resolverID, secret, source: new InboxService({ HmacSecret: secret }) });
        failed = false;
    } finally {
        await CleanupWave5Fixtures(bundle, ctx, tracker, failed);
    }
}

async function message(fx: Fixture, text: string): Promise<InboxEntityResolutionContext> {
    const ids = await CreateSeededInboxThreadAndMessage(fx.ctx, fx.owner, {
        AccountID: fx.accountID, ProviderThreadID: randomUUID(), ProviderMessageID: randomUUID(),
        Subject: 'IT254 receiving', Snippet: text, BodyPlainText: text, SourceChannelKind: 'Email',
        SenderName: 'Jamie', SenderAddress: 'jamie@example.org', IsExternalAudience: false, IsRead: false,
    });
    return {
        ...ids, SemanticAIAllowed: true, ResolverID: fx.resolverID, ExistingLinks: [],
        Configuration: { ExtractionMode: 'DecisionSelection', IncludeStorage: true, IncludeGovernedConcepts: true,
            RequireLiveReadAccess: true, MaxCandidatesPerPhrase: 3, MaxPhrasesPerMessage: 6 },
    };
}

function hit(entity: string, id: string, title: string): SearchResultItem {
    return {
        ID: id, RecordID: id, EntityName: entity, Title: title, Snippet: title, Tags: [], MatchedAt: new Date(),
        SourceType: 'entity', ResultType: 'entity-record', Score: 1, ScoreBreakdown: { Entity: 1 },
    };
}

function resolution(fx: Fixture, hits: Map<string, SearchResultItem>) {
    let extracts = 0;
    let searches = 0;
    const executor: SemanticSpanExecutor = {
        Extract: async input => {
            extracts++;
            Assert(UUIDsEqual(input.ContextUser.ID, fx.owner.ID), 'Extraction principal changed');
            return [...hits.keys()].filter(title => input.Message.includes(title)).map(Exact => {
                const Intent: SemanticSpanIntent = Exact === person ? 'EntityRecord' : Exact === policyTitle ? 'Policy' : 'Document';
                return { Exact, Intent, Confidence: 1 };
            });
        },
        Verify: async input => input.Candidates.map(({ CandidateKey, Candidate }) => ({
            CandidateKey, Confidence: 1,
            RelationType: Candidate.TargetKind === 'EntityRecord' ? 'SameCustomer' :
                Candidate.TargetKind === 'CanonConcept' ? 'GoverningPolicy' : 'ReferencedDocument',
        })),
    };
    const recall = new UniversalSemanticMentionRecall(async (params, user) => {
        searches++;
        Assert(UUIDsEqual(user.ID, fx.owner.ID), 'Recall principal changed');
        const result = hits.get(params.Query);
        return { Results: result ? [result] : [] };
    });
    const resolver = new SemanticSpanEntityResolver(executor, recall);
    const resolve = (text: string, context: InboxEntityResolutionContext) =>
        resolver.ResolveCandidates(fx.ctx.Provider, CreatePrincipalContext(fx.owner), text, fx.secret, [], [], undefined, null, context);
    return { resolve, calls: () => extracts + searches, searches: () => searches };
}

async function linksFor(fx: Fixture, user: UserInfo, context: InboxEntityResolutionContext) {
    const links = await RunView.FromMetadataProvider(fx.ctx.Provider).RunView<MJInboxEntityLinkEntity>({
        EntityName: 'MJ: Inbox Entity Links', ExtraFilter: `ThreadID = '${EscapeSQLString(context.ThreadID)}'`,
        ResultType: 'entity_object', BypassCache: true,
    }, user);
    Assert(links.Success, links.ErrorMessage ?? 'Link query failed');
    return links.Results;
}

async function persist(fx: Fixture, text: string, hits: Map<string, SearchResultItem>) {
    const context = await message(fx, text);
    const { resolve, calls } = resolution(fx, hits);
    await resolve(text, { ...context, SemanticAIAllowed: false });
    AssertEqual(calls(), 0, 'Disabled governance reached the model or search');
    const drafts = await resolve(text, context);
    AssertEqual(drafts.length, hits.size, 'Expected one authorized match per query');
    const save = () => PersistSemanticLinks(fx.ctx.Provider, fx.owner, context, text, fx.secret, drafts);
    await save();
    await save();
    const rows = await linksFor(fx, fx.owner, context);
    AssertEqual(rows.length, hits.size, 'Repeated sync duplicated or dropped an anchor');
    const links = new Map<RelatedContextTargetKind, MJInboxEntityLinkEntity>();
    for (const row of rows) {
        const anchor = ParseInboxTextQuoteAnchor(row.TextQuoteAnchorJSON);
        if (!anchor?.SemanticSpan) throw new Error('Malformed persisted anchor');
        Assert(VerifyTextQuoteAnchor(anchor, text, fx.secret), 'Persisted selector failed HMAC validation');
        Assert(!VerifyTextQuoteAnchor(anchor, text + ' edited', fx.secret), 'Altered body verified');
        AssertEqual(row.LinkKind, 'Inline T0', 'Link binding tier changed');
        AssertEqual(anchor.SemanticSpan?.Version, 1, 'Missing V1 selector extension');
        links.set(anchor.SemanticSpan.TargetKind, row);
    }
    return { context, links };
}

async function checkPrivacy(fx: Fixture, context: InboxEntityResolutionContext, link: MJInboxEntityLinkEntity): Promise<void> {
    const { ctx, tracker, source } = fx;
    const linksEntity = ctx.Provider.EntityByName('MJ: Inbox Entity Links');
    for (const role of ['Owner', 'UI', 'Developer', 'Integration']) {
        const other = role === 'Owner'
            ? await resolveNonSystemOwner(ctx, tracker)
            : await CreateWave5User(
                ctx, await requireID(ctx, 'MJ: Roles', `Name = '${EscapeSQLString(role)}'`), role,
                'Jamie', 'it254-' + randomUUID().slice(0, 8), tracker,
            );
        if (role === 'Owner') Assert(other.IsOwner && !WellKnownUserSource.Instance.IsSystemUser(other), 'IT254 requires a non-system Owner principal');
        const canReadEntity = Boolean(linksEntity?.GetUserPermisions(other)?.CanRead);
        const copy = await ctx.Provider.GetEntityObject<MJInboxEntityLinkEntity>('MJ: Inbox Entity Links', other);
        let directLoaded = false;
        let loadError = '';
        try {
            directLoaded = await copy.Load(link.ID);
        } catch (err: unknown) {
            loadError = err instanceof Error ? err.message : String(err);
        }
        Assert(!directLoaded, role + ' bypassed direct link load');
        if (!canReadEntity && loadError) {
            Assert(/permission to read/i.test(loadError), `${role} unexpected Load error: ${loadError}`);
        }
        const rvLinks = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJInboxEntityLinkEntity>({
            EntityName: 'MJ: Inbox Entity Links', ExtraFilter: `ThreadID = '${EscapeSQLString(context.ThreadID)}'`,
            ResultType: 'entity_object', BypassCache: true,
        }, other);
        if (canReadEntity) {
            Assert(rvLinks.Success && rvLinks.Results.length === 0, role + ' bypassed owner-only link query');
        } else {
            Assert(!rvLinks.Success || rvLinks.Results.length === 0, role + ' bypassed entity-permission link query');
        }
        const thread = await source.GetThread(ctx.Provider, other, context.ThreadID);
        Assert(!thread.Thread && !thread.ReanchoredLinks.length, role + ' bypassed thread RLS');
        const attempt = await source.SubmitEntityLinkFeedback(ctx.Provider, other, { LinkID: link.ID, Feedback: 'Confirm' });
        Assert(!attempt.Success, role + ' forged feedback');
    }
    link.State = 'Confirmed';
    Assert(!(await link.Save()), 'Direct confirmation bypassed the server write scope');
}

async function feedback(fx: Fixture, link: MJInboxEntityLinkEntity, action: 'Confirm' | 'Dismiss'): Promise<void> {
    const { ctx, owner } = fx;
    const result = await fx.source.SubmitEntityLinkFeedback(ctx.Provider, owner, { LinkID: link.ID, Feedback: action });
    Assert(result.Success, result.ErrorMessage ?? 'Feedback failed');
    const saved = await ctx.Provider.GetEntityObject<MJInboxEntityLinkEntity>('MJ: Inbox Entity Links', owner);
    Assert(await saved.Load(link.ID), 'Feedback lost the stored link');
    const approved = action === 'Confirm';
    AssertEqual(saved.State, approved ? 'Confirmed' : 'Dismissed', 'Unexpected link state');
    const graph = await UserScopedGraphService.Instance.ResolveUserGraphForUser(ctx.Provider, owner);
    if (!graph) throw new Error('Feedback did not provision the personal graph');
    const edges = await RunView.FromMetadataProvider(ctx.Provider).RunView<MJGraphEdgeEntity>({
        EntityName: 'MJ: Graph Edges', ResultType: 'entity_object', BypassCache: true,
        ExtraFilter: `GraphID = '${EscapeSQLString(graph.ID)}' AND TargetEntityID = '${EscapeSQLString(link.TargetEntityID)}' AND LOWER(TargetRecordID) = LOWER('${EscapeSQLString(link.TargetRecordID)}')`,
    }, owner);
    Assert(edges.Success && edges.Results.length === 1, 'Expected one durable outbound edge');
    const edge = edges.Results[0];
    AssertEqual(edge.Status, approved ? 'Approved' : 'Rejected', 'Graph disagrees with feedback');
    AssertEqual(Number(edge.Weight), approved ? 1 : 0, 'Incorrect edge weight');
    AssertEqual(edge.EdgeType, 'ReferencedDocument', 'Feedback changed the classified relation');
    if (approved) {
        AssertEqual(edge.Origin, 'Declared', 'Confirmation was not explicit');
        Assert(edge.ApprovalMode === 'Person' && UUIDsEqual(edge.ApprovedByUserID, owner.ID), 'Missing person stamp');
    }
}

async function checkRecords(fx: Fixture): Promise<void> {
    const { ctx, tracker, owner } = fx;
    const lookups = await ResolveWave5Lookups(ctx);
    const graph = await CreateWave5Graph(ctx, lookups, 'IT254 ' + owner.Name, tracker);
    await GrantWave5GraphPermission(ctx, graph.ID, owner.ID, 'Read', tracker);
    const policy = await CreateWave5Concept(ctx, lookups, {
        GraphID: graph.ID, ConceptTypeID: lookups.PolicyConceptTypeID, Name: policyTitle,
        Status: 'Approved', Origin: 'Declared', Description: 'Inspect all sponsor deliveries.',
    }, tracker);
    const artifact = await ctx.Provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', owner);
    artifact.NewRecord();
    artifact.TypeID = await requireID(ctx, 'MJ: Artifact Types', "Name = 'Markdown Document'");
    artifact.Name = documentTitle;
    artifact.UserID = owner.ID;
    artifact.Visibility = 'Always';
    Assert(await artifact.Save(), artifact.LatestResult?.CompleteMessage ?? 'Create document');
    tracker.Cleanups.push(async () => { Assert(await artifact.Delete(), 'Failed to remove disposable document'); });
    const document = hit('MJ: Artifacts', artifact.ID, documentTitle);
    const text = `Please ask “${person}” for the “${documentTitle}” and “${policyTitle}”.`;
    const { context, links } = await persist(fx, text, new Map([
        [person, hit('MJ: Users', owner.ID, person)], [documentTitle, document], [policyTitle, hit('MJ: Graph Concepts', policy.ID, policyTitle)],
    ]));
    Assert(UUIDsEqual(links.get('EntityRecord')?.TargetRecordID, owner.ID), 'Wrong user record');
    Assert(UUIDsEqual(links.get('CanonConcept')?.TargetRecordID, policy.ID), 'Wrong policy');
    const link = links.get('Artifact');
    if (!link || !UUIDsEqual(link.TargetRecordID, artifact.ID)) throw new Error('Wrong artifact');
    await checkPrivacy(fx, context, link);
    await feedback(fx, link, 'Confirm');
    await feedback(fx, link, 'Dismiss');
    const later = `Please resend the “${alternateTitle}”.`;
    const { resolve, searches } = resolution(fx, new Map([[alternateTitle, document]]));
    AssertEqual((await resolve(later, await message(fx, later))).length, 0, 'Dismissal did not survive a new thread');
    AssertEqual(searches(), 1, 'Reworded phrase did not recall the rejected target');
}

/** Keep a different principal's grant until teardown. An account with no ACL rows is open. */
export async function GrantRevocableStorageRead(ctx: IntegrationCheckContext, fixture: AccountFixture, owner: UserInfo): Promise<() => Promise<void>> {
    await AddStorageFixturePermission(ctx, fixture, { Type: 'User', UserID: ctx.User.ID, CanRead: true, CanWrite: false });
    const grant = await AddStorageFixturePermission(ctx, fixture, { Type: 'User', UserID: owner.ID, CanRead: true, CanWrite: false });
    return async () => {
        Assert(await grant.Delete(), 'Unable to revoke storage grant');
        fixture.Permissions.splice(fixture.Permissions.indexOf(grant), 1);
        const canRead = (user: UserInfo) => StorageAccessEvaluator.Instance.UserCanAccessAccount(fixture.Account.ID, user, 'Read', ctx.Provider);
        Assert(await canRead(ctx.User), 'Storage baseline grant lost');
        Assert(!(await canRead(owner)), 'Disposable Inbox owner retained storage access after revocation');
    };
}

async function checkStorage(fx: Fixture): Promise<void> {
    const { ctx, owner, source } = fx;
    const storage = await UseMemoryStorage(ctx, { VerifyVideoStudio: false });
    if (typeof storage === 'string') SkipCheck('SM2 storage credential prerequisite: ' + storage);
    fx.tracker.Cleanups.push(storage.restore);
    const revoke = await GrantRevocableStorageRead(ctx, storage.Fixture, owner);
    const path = 'receiving/freight-checklist.pdf';
    const objectId = 'id:it254-' + randomUUID();
    await storage.Driver.PutObject(objectId, Buffer.from('IT254 synthetic file'), 'application/pdf');
    const file: SearchResultItem = {
        ...hit(storage.Fixture.Account.Name, objectId, fileTitle),
        SourceType: 'storage', ResultType: 'storage-file', ScoreBreakdown: { Storage: 1 },
        RawMetadata: JSON.stringify({ accountId: storage.AccountID, objectId, path, contentType: 'application/pdf' }),
    };
    const manifest = await ctx.Provider.GetEntityObject<MJFileEntity>('MJ: Files', ctx.User);
    manifest.NewRecord();
    manifest.Name = 'Shipment Manifest';
    manifest.ProviderID = storage.Provider.ID;
    manifest.ProviderKey = 'receiving/manifest.pdf';
    manifest.ContentType = 'application/pdf';
    manifest.Status = 'Uploaded';
    await storage.Driver.PutObject(manifest.ProviderKey, Buffer.from('IT254 tracked document'), manifest.ContentType);
    Assert(await manifest.Save(), manifest.LatestResult?.CompleteMessage ?? 'Save tracked document');
    fx.tracker.Cleanups.push(async () => { Assert(await manifest.Delete(), 'Failed to remove tracked document'); });
    // Role 'UI' reads MJ: Files through the `UI: Accessible Files` RLS filter; attach `manifest`
    // via an owner-owned ArtifactVersion so `owner` can read the tracked file under live RLS.
    const manifestArtifact = await ctx.Provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', owner);
    manifestArtifact.NewRecord();
    manifestArtifact.TypeID = await requireID(ctx, 'MJ: Artifact Types', "Name = 'Markdown Document'");
    manifestArtifact.Name = 'IT254 ' + manifest.Name;
    manifestArtifact.UserID = owner.ID;
    manifestArtifact.Visibility = 'Always';
    Assert(await manifestArtifact.Save(), manifestArtifact.LatestResult?.CompleteMessage ?? 'Save tracked manifest artifact');
    fx.tracker.Cleanups.push(async () => { Assert(await manifestArtifact.Delete(), 'Failed to remove tracked manifest artifact'); });
    const manifestVersion = await ctx.Provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', ctx.User);
    manifestVersion.NewRecord();
    manifestVersion.ArtifactID = manifestArtifact.ID;
    manifestVersion.VersionNumber = 1;
    manifestVersion.UserID = owner.ID;
    manifestVersion.ContentMode = 'File';
    manifestVersion.FileID = manifest.ID;
    manifestVersion.FileName = 'manifest.pdf';
    manifestVersion.MimeType = manifest.ContentType;
    Assert(await manifestVersion.Save(), manifestVersion.LatestResult?.CompleteMessage ?? 'Save tracked manifest artifact version');
    fx.tracker.Cleanups.push(async () => { Assert(await manifestVersion.Delete(), 'Failed to remove tracked manifest artifact version'); });
    const { context, links } = await persist(fx, `Please open the “${fileTitle}” and “${manifest.Name}”.`, new Map([
        [fileTitle, file], [manifest.Name, hit('MJ: Files', manifest.ID, manifest.Name)],
    ]));
    Assert(UUIDsEqual(links.get('TrackedFile')?.TargetRecordID, manifest.ID), 'Tracked file replaced with a pointer');
    const pointer = links.get('ExternalStorageFile');
    if (!pointer) throw new Error('Missing external pointer');
    Assert(UUIDsEqual(pointer.TargetEntityID, ctx.Provider.EntityByName('MJ: Graph Concepts')?.ID), 'Expected a pointer concept');
    const thread = () => source.GetThread(ctx.Provider, owner, context.ThreadID);
    const preview = () => source.ResolveEntityHovercard(ctx.Provider, owner, pointer.TargetEntityID, pointer.TargetRecordID, pointer.ID);
    Assert((await preview()).Allowed, 'Granted pointer preview denied');
    AssertEqual((await thread()).ReanchoredLinks.length, 2, 'Missing authorized file or pointer');
    await revoke();
    Assert(!(await preview()).Allowed, 'Revoked storage pointer remained readable');
    AssertEqual((await thread()).ReanchoredLinks.length, 0, 'Revoked storage pointer leaked in thread');
}

export const InboxSemanticMentionChecks: NamedCheck[] = [
    {
        Id: bundle + '.SM1',
        Name: 'SM1: Exact record, artifact and Canon anchors persist privately and learn from typed confirmation and dismissal',
        Fn: ctx => withMailbox(ctx, checkRecords),
    },
    {
        Id: bundle + '.SM2',
        Name: 'SM2: A Dropbox-shaped storage hit becomes a private pointer and vanishes on access revocation',
        Fn: ctx => withMailbox(ctx, checkStorage),
    },
];

for (const check of InboxSemanticMentionChecks) IntegrationCheckRegistry.Instance.Register(check);
