/**
 * query-approvals.checks.ts — the 'query-approvals' bundle (IT120, #4789 A17): server-set query
 * parameters, the reserved `Context` object, and fingerprint-bound approvals, through the real
 * save pipeline (MJQueryEntityServer: extraction, parameter sync, approval stamping) and the real
 * RunQuery path (GenericDatabaseProvider + RenderPipeline + QueryParameterProcessor).
 *
 * TRANSPORT: server. A GraphQL client's only channel for a parameter value is
 * `RunQueryParams.Parameters` — the RunQuery* resolvers never read `ServerParameters` from a
 * request (pinned by MJServer's runParamsTimeZone.test.ts) — so a caller value through
 * `Parameters` here is exactly what a GraphQL caller can send.
 *
 * Fixtures: one category and two saved queries over a literal derived table (valid unchanged on
 * SQL Server and PostgreSQL), deleted in teardown. Self-cleaning, so the deterministic tier.
 */
import { EntityPermissionType, Metadata, RunQuery, RunView, UserInfo, UserRoleInfo } from '@memberjunction/core';
import type { EntitySaveOptions, IRunQueryProvider, RunQueryParams, RunQueryResult } from '@memberjunction/core';
import { GetQueryApprovalStateAsync, QUERY_DELETE_IN_USE_REFUSAL, QueryEngine, UserCanApproveQueries } from '@memberjunction/core-entities';
import type { MJDataContextEntity, MJDataContextItemEntity, MJQueryEntity, MJQueryParameterEntity, MJQueryPermissionEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import { FixtureQuerySaveOptions } from './query-fixture-save-options';
import { CreateRenderCategory, DeleteRenderQueries, RefreshRenderQueries } from './runquery-rendering-fixture';
import { ForPlatform, PlatformOf } from './query-extraction-fixture';
import type { RenderFixtures } from './runquery-rendering-fixture';

/** Three rows, 1 to 3, valid unchanged on both platforms. */
const ROWS = '(SELECT 1 AS N UNION ALL SELECT 2 UNION ALL SELECT 3) AS v';
/** D1: one chapter's row. */
const D1 = `SELECT N FROM ${ROWS} WHERE N = {{ ChapterID | sqlNumber }}`;
/** D2: the same parameter, a broader filter — a material edit made without re-approval. */
const D2 = `SELECT N FROM ${ROWS} WHERE N >= {{ ChapterID | sqlNumber }}`;
/** Reads only the reserved Context object. */
const CONTEXT_SQL = `SELECT {{ Context.UserID | sqlString }} AS UserID, N FROM ${ROWS} WHERE N = 1`;

const CHAPTER_QUERY = 'IT120 Chapter Rows';
const CONTEXT_QUERY = 'IT120 Context Rows';

let fixtures: RenderFixtures | undefined;

function requireQuery(name: string): MJQueryEntity {
    const query = fixtures?.Queries.get(name);
    if (!query) {
        throw new Error(`query-approvals fixture '${name}' missing — the bundle lifecycle Setup must run first.`);
    }
    return query;
}

async function saveOrThrow(
    entity: { Save(options?: EntitySaveOptions): Promise<boolean>; LatestResult?: { CompleteMessage?: string } | null },
    what: string,
    options?: EntitySaveOptions
): Promise<void> {
    if (!await entity.Save(options)) {
        throw new Error(`${what} failed: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
}

/** The stored parameter rows of a query, straight from the database. */
async function storedParameters(queryID: string, user: UserInfo): Promise<MJQueryParameterEntity[]> {
    const result = await new RunView().RunView<MJQueryParameterEntity>({
        EntityName: 'MJ: Query Parameters',
        ExtraFilter: `QueryID='${EscapeSQLString(queryID)}'`,
        ResultType: 'entity_object',
        BypassCache: true
    }, user);
    Assert(result.Success, `reading the parameters of ${queryID} failed: ${result.ErrorMessage}`);
    return result.Results;
}

async function createQuery(name: string, sql: string, user: UserInfo): Promise<MJQueryEntity> {
    const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
    const query = await md.GetEntityObject<MJQueryEntity>('MJ: Queries', user);
    query.Name = name;
    query.CategoryID = fixtures!.Category.ID;
    query.SQL = sql;
    query.Status = 'Pending';
    // Skips the description pass: with no AI credentials it fails and records that on the query row
    // with a full-row save, which can land after this file's approval and put Status back to Pending.
    await saveOrThrow(query, `saving '${name}'`, FixtureQuerySaveOptions());
    fixtures!.Queries.set(name, query);
    return query;
}

/**
 * The chapter query: D1, its extracted ChapterID parameter marked server-set, then approved — so
 * the approval stamp covers the server-set contract.
 */
async function setupFixtures(ctx: IntegrationCheckContext): Promise<void> {
    fixtures = { Category: await CreateRenderCategory(ctx.User), Queries: new Map(), Variants: [] };
    const chapter = await createQuery(CHAPTER_QUERY, D1, ctx.User);
    const chapterParam = (await storedParameters(chapter.ID, ctx.User)).find(p => p.Name === 'ChapterID');
    Assert(!!chapterParam, `extraction did not create the ChapterID parameter of '${CHAPTER_QUERY}'`);
    chapterParam!.IsServerSet = true;
    await saveOrThrow(chapterParam!, 'marking ChapterID server-set');
    chapter.Status = 'Approved';
    await saveOrThrow(chapter, `approving '${CHAPTER_QUERY}'`);
    await createQuery(CONTEXT_QUERY, CONTEXT_SQL, ctx.User);
    await RefreshRenderQueries(ctx.User);
}

async function teardownFixtures(ctx: IntegrationCheckContext): Promise<void> {
    await DeleteRenderQueries(fixtures, ctx.User);
    fixtures = undefined;
}

/** Runs the chapter query with the given params; the engine is refreshed first so it runs what is stored. */
async function runChapter(ctx: IntegrationCheckContext, params: Partial<RunQueryParams>): Promise<RunQueryResult> {
    await RefreshRenderQueries(ctx.User);
    return new RunQuery().RunQuery({ QueryID: requireQuery(CHAPTER_QUERY).ID, ...params }, ctx.User);
}

/** Captures what console.error receives while `fn` runs (LogError writes there). */
async function captureErrors<T>(fn: () => Promise<T>): Promise<{ value: T; logged: string[] }> {
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
    try {
        return { value: await fn(), logged };
    } finally {
        console.error = original;
    }
}

function rowNumbers(result: RunQueryResult): number[] {
    return (result.Results as Array<{ N: number | string }>).map(r => Number(r.N)).sort();
}

/**
 * The caller as a plain UI user: the same person, holding only the UI role. The UI role may create
 * queries but does not hold `Queries: Approve`, so it can save drafts and cannot approve.
 */
function uiOnlyUser(ctx: IntegrationCheckContext): UserInfo {
    const ui = ctx.Provider.Roles.find(r => r.Name?.trim().toLowerCase() === 'ui');
    Assert(!!ui, "the 'UI' role is required to act as a plain user and was not found");
    return new UserInfo(ctx.Provider, {
        ID: ctx.User.ID, Name: ctx.User.Name, Email: ctx.User.Email, Type: 'User', IsActive: true,
        UserRoles: [new UserRoleInfo({ UserID: ctx.User.ID, RoleID: ui!.ID })],
    });
}

/** The query's status as stored, bypassing every cache. */
async function storedStatus(queryID: string, user: UserInfo): Promise<string | null> {
    const result = await new RunView().RunView<{ Status: string | null }>({
        EntityName: 'MJ: Queries', ExtraFilter: `ID='${EscapeSQLString(queryID)}'`,
        Fields: ['Status'], ResultType: 'simple', BypassCache: true,
    }, user);
    Assert(result.Success && result.Results.length === 1, `query ${queryID} did not read back: ${result.ErrorMessage}`);
    return result.Results[0].Status;
}

/** The query's owner as stored, bypassing every cache. */
async function storedOwner(queryID: string, user: UserInfo): Promise<string | null> {
    const result = await new RunView().RunView<{ OwnerUserID: string | null }>({
        EntityName: 'MJ: Queries', ExtraFilter: `ID='${EscapeSQLString(queryID)}'`,
        Fields: ['OwnerUserID'], ResultType: 'simple', BypassCache: true,
    }, user);
    Assert(result.Success && result.Results.length === 1, `query ${queryID} did not read back: ${result.ErrorMessage}`);
    return result.Results[0].OwnerUserID;
}

/** An active user other than the harness user, to own a query the UI user does not. */
async function anotherUserID(ctx: IntegrationCheckContext): Promise<string> {
    const result = await new RunView().RunView<{ ID: string }>({
        EntityName: 'MJ: Users', ExtraFilter: `IsActive = 1 AND ID <> '${EscapeSQLString(ctx.User.ID)}'`,
        Fields: ['ID'], ResultType: 'simple', MaxRows: 1,
    }, ctx.User);
    Assert(result.Success && result.Results.length === 1, `another active user is required to own a query and was not found: ${result.ErrorMessage}`);
    return result.Results[0].ID;
}

/** The ID of a role, by name (case-insensitive). */
function roleID(ctx: IntegrationCheckContext, name: string): string {
    const role = ctx.Provider.Roles.find(r => r.Name?.trim().toLowerCase() === name.toLowerCase());
    Assert(!!role, `the '${name}' role is required and was not found`);
    return role!.ID;
}

/** Shares a query with a role, as the holder (an `MJ: Query Permissions` row). */
async function sharePermission(ctx: IntegrationCheckContext, queryID: string, roleIDToShare: string): Promise<void> {
    const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
    const permission = await md.GetEntityObject<MJQueryPermissionEntity>('MJ: Query Permissions', ctx.User);
    permission.QueryID = queryID;
    permission.RoleID = roleIDToShare;
    await saveOrThrow(permission, `sharing query ${queryID} with role ${roleIDToShare}`);
}

/** A query's permission rows as stored, loaded as `user`. */
async function storedPermissions(queryID: string, user: UserInfo): Promise<MJQueryPermissionEntity[]> {
    const result = await new RunView().RunView<MJQueryPermissionEntity>({
        EntityName: 'MJ: Query Permissions', ExtraFilter: `QueryID='${EscapeSQLString(queryID)}'`,
        ResultType: 'entity_object', BypassCache: true,
    }, user);
    Assert(result.Success, `the permissions of ${queryID} did not read back: ${result.ErrorMessage}`);
    return result.Results;
}

/** How many queries compose this one, as stored. */
async function storedDependentCount(queryID: string, user: UserInfo): Promise<number> {
    const result = await new RunView().RunView<{ ID: string }>({
        EntityName: 'MJ: Query Dependencies', ExtraFilter: `DependsOnQueryID='${EscapeSQLString(queryID)}'`,
        Fields: ['ID'], ResultType: 'simple', BypassCache: true,
    }, user);
    Assert(result.Success, `the dependents of ${queryID} did not read back: ${result.ErrorMessage}`);
    return result.Results.length;
}

/**
 * Reloads a fixture query as the holder and keeps that copy for teardown, so teardown deletes every
 * fixture the same way whichever user saved it.
 */
async function adoptAsHolder(ctx: IntegrationCheckContext, name: string, queryID: string): Promise<MJQueryEntity> {
    const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
    const query = await md.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
    Assert(await query.Load(queryID), `the query ${queryID} did not load for the holder`);
    fixtures!.Queries.set(name, query);
    return query;
}

/** Runs a saved query as `user`, after refreshing the engine so it runs what is stored. */
async function runAs(ctx: IntegrationCheckContext, queryID: string, user: UserInfo): Promise<RunQueryResult> {
    await RefreshRenderQueries(ctx.User);
    return new RunQuery().RunQuery({ QueryID: queryID }, user);
}

async function editChapterSQL(ctx: IntegrationCheckContext, sql: string): Promise<void> {
    const chapter = requireQuery(CHAPTER_QUERY);
    chapter.SQL = sql;
    await saveOrThrow(chapter, 'editing the chapter query SQL', FixtureQuerySaveOptions());
    await RefreshRenderQueries(ctx.User);
}

export const QueryApprovalsChecks: NamedCheck[] = [
    {
        Id: 'query-approvals.QA1',
        Name: 'QA1: a caller value for the server-set ChapterID is refused, naming it, and logged',
        Fn: async (ctx) => {
            const { value: refused, logged } = await captureErrors(() => runChapter(ctx, { Parameters: { ChapterID: 2 } }));
            AssertEqual(refused.Success, false, 'a caller-supplied ChapterID must be refused');
            Assert(refused.ErrorMessage.includes("Parameter 'ChapterID' is set by the server"), `refusal must name ChapterID — got: ${refused.ErrorMessage}`);
            Assert(logged.some(line => line.includes('Query parameters refused') && line.includes('ChapterID')), `the refusal must be logged — console.error saw: ${logged.join(' | ') || 'nothing'}`);

            const both = await runChapter(ctx, { Parameters: { ChapterID: 2 }, ServerParameters: { ChapterID: 1 } });
            AssertEqual(both.Success, false, 'a caller value is refused even when the server sets one too');
        }
    },
    {
        Id: 'query-approvals.QA2',
        Name: 'QA2: server code sets ChapterID through ServerParameters; with none the run is refused',
        Fn: async (ctx) => {
            const result = await runChapter(ctx, { ServerParameters: { ChapterID: 2 } });
            Assert(result.Success, `the server-set run must succeed: ${result.ErrorMessage}`);
            AssertEqual(JSON.stringify(rowNumbers(result)), JSON.stringify([2]), 'the server value must filter the rows');
            Assert(!('ChapterID' in (result.AppliedParameters ?? {})), 'a server-set value is not handed back as an applied parameter');

            const none = await runChapter(ctx, {});
            AssertEqual(none.Success, false, 'a required server-set parameter with no server value refuses the run');
        }
    },
    {
        Id: 'query-approvals.QA3',
        Name: 'QA3: approve D1 → runs with RequireApproved; edit to D2 → refused; restore D1 exactly → runs; IsServerSet survives each edit',
        Fn: async (ctx) => {
            const chapter = requireQuery(CHAPTER_QUERY);
            Assert(UUIDsEqual(chapter.ApprovedByUserID, ctx.User.ID), `the approver must be the context user — got ${chapter.ApprovedByUserID}`);
            const approvedFingerprint = chapter.ApprovedFingerprint;
            Assert(!!approvedFingerprint && !!chapter.ApprovedAt, 'approving must stamp a fingerprint and a time');

            const d1 = await runChapter(ctx, { ServerParameters: { ChapterID: 2 }, RequireApproved: true });
            Assert(d1.Success, `approved D1 must run under RequireApproved: ${d1.ErrorMessage}`);

            await editChapterSQL(ctx, D2);
            AssertEqual(chapter.ApprovedFingerprint, approvedFingerprint, 'an edit must not re-stamp the approval');
            const d2 = await runChapter(ctx, { ServerParameters: { ChapterID: 2 }, RequireApproved: true });
            AssertEqual(d2.Success, false, 'D2 must be refused: its approval was given to D1');
            Assert(d2.ErrorMessage.includes('not approved in its current form'), `refusal reason — got: ${d2.ErrorMessage}`);
            const unflagged = await runChapter(ctx, { ServerParameters: { ChapterID: 2 } });
            Assert(unflagged.Success && rowNumbers(unflagged).length === 2, 'without RequireApproved, D2 still runs (warning only, as before)');
            const afterEdit = (await storedParameters(chapter.ID, ctx.User)).find(p => p.Name === 'ChapterID');
            AssertEqual(afterEdit?.IsServerSet, true, 'an SQL edit must not unlock the server-set parameter');

            await editChapterSQL(ctx, D1);
            const engineCopy = QueryEngine.Instance.Queries.find(q => UUIDsEqual(q.ID, chapter.ID));
            AssertEqual(engineCopy ? await GetQueryApprovalStateAsync(engineCopy) : 'missing', 'Current', 'restoring D1 exactly makes the approval current again');
            const restored = await runChapter(ctx, { ServerParameters: { ChapterID: 2 }, RequireApproved: true });
            Assert(restored.Success, `restored D1 must run again: ${restored.ErrorMessage}`);
            AssertEqual(JSON.stringify(rowNumbers(restored)), JSON.stringify([2]), 'restored D1 returns D1 rows');
        }
    },
    {
        Id: 'query-approvals.QA4',
        Name: 'QA4: Context.UserID renders the context user; Context is no parameter and cannot be set by a caller',
        Fn: async (ctx) => {
            const query = requireQuery(CONTEXT_QUERY);
            const params = await storedParameters(query.ID, ctx.User);
            AssertEqual(params.filter(p => p.Name.startsWith('Context')).length, 0, 'extraction keeps no parameter row for Context');

            await RefreshRenderQueries(ctx.User);
            const result = await new RunQuery().RunQuery({ QueryID: query.ID }, ctx.User);
            Assert(result.Success, `the Context query must run: ${result.ErrorMessage}`);
            const row = (result.Results as Array<{ UserID: string }>)[0];
            Assert(UUIDsEqual(row?.UserID, ctx.User.ID), `Context.UserID must be the context user — got ${row?.UserID}`);

            const forged = await new RunQuery().RunQuery({ QueryID: query.ID, Parameters: { Context: { UserID: 'someone-else' } } }, ctx.User);
            AssertEqual(forged.Success, false, 'a caller value for Context must be refused');
        }
    },
    {
        Id: 'query-approvals.QA5',
        Name: 'QA5: Composed query dependency approval (Qparent -> Qchild): mutating Qchild while Qparent is untouched refuses both direct and composed runs under RequireApproved',
        Fn: async (ctx) => {
            const chapter = requireQuery(CHAPTER_QUERY);
            chapter.Reusable = true;
            await saveOrThrow(chapter, 'marking chapter query reusable');
            await RefreshRenderQueries(ctx.User);

            const catPath = QueryEngine.Instance.Queries.find(q => UUIDsEqual(q.ID, chapter.ID))?.CategoryPath?.replace(/^\/|\/$/g, '') ?? fixtures!.Category.Name;
            const parentSQL = `SELECT c.N FROM {{query:"${catPath}/${CHAPTER_QUERY}"}} c`;
            const parent = await createQuery('IT120 Composed Parent', parentSQL, ctx.User);
            parent.Status = 'Approved';
            await saveOrThrow(parent, 'approving composed parent');
            await RefreshRenderQueries(ctx.User);
            const parentApprovedFingerprint = parent.ApprovedFingerprint;
            Assert(!!parentApprovedFingerprint, 'parent must have an approved fingerprint');

            // 1. Both Qchild (D1) and Qparent (P1) approved -> composed Qparent runs under RequireApproved
            const bothApproved = await new RunQuery().RunQuery({ QueryID: parent.ID, ServerParameters: { ChapterID: 2 }, RequireApproved: true }, ctx.User);
            Assert(bothApproved.Success, `composed parent must run when both parent and child are approved: ${bothApproved.ErrorMessage}`);
            AssertEqual(JSON.stringify(rowNumbers(bothApproved)), JSON.stringify([2]), 'composed parent returns D1 rows');

            // 2. Mutate Qchild to D2 without re-approving, leaving Qparent byte-identical at P1
            await editChapterSQL(ctx, D2);
            AssertEqual(parent.ApprovedFingerprint, parentApprovedFingerprint, 'Qparent approval fingerprint is untouched');

            const directChildRefused = await runChapter(ctx, { ServerParameters: { ChapterID: 2 }, RequireApproved: true });
            AssertEqual(directChildRefused.Success, false, 'direct Qchild at D2 must be refused under RequireApproved');

            const composedParentRefused = await new RunQuery().RunQuery({ QueryID: parent.ID, ServerParameters: { ChapterID: 2 }, RequireApproved: true }, ctx.User);
            AssertEqual(composedParentRefused.Success, false, 'composed Qparent must be refused when Qchild is at unapproved D2');
            Assert(
                composedParentRefused.ErrorMessage.includes(CHAPTER_QUERY) && composedParentRefused.ErrorMessage.includes('not approved in its current form'),
                `composed refusal must name the unapproved child query — got: ${composedParentRefused.ErrorMessage}`
            );

            // 3. Restore Qchild to D1 -> both pass again
            await editChapterSQL(ctx, D1);
            const restoredParent = await new RunQuery().RunQuery({ QueryID: parent.ID, ServerParameters: { ChapterID: 2 }, RequireApproved: true }, ctx.User);
            Assert(restoredParent.Success, `composed parent must run again after restoring Qchild to D1: ${restoredParent.ErrorMessage}`);
            AssertEqual(JSON.stringify(rowNumbers(restoredParent)), JSON.stringify([2]), 'restored composed parent returns D1 rows');
        }
    },
    {
        Id: 'query-approvals.QA6',
        Name: 'QA6: a UI user saves a draft but cannot approve (Queries: Approve); a holder approves the draft (#6746)',
        Fn: async (ctx) => {
            const ui = uiOnlyUser(ctx);
            Assert(!UserCanApproveQueries(ui, ctx.Provider), 'fixture invalid: the UI role alone must not hold Queries: Approve');
            Assert(UserCanApproveQueries(ctx.User, ctx.Provider), 'the harness user must hold Queries: Approve (Developer or Integration role, or Owner)');

            // Saving straight to Approved is refused for the UI user, and nothing is written.
            const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
            const approved = await md.GetEntityObject<MJQueryEntity>('MJ: Queries', ui);
            approved.Name = 'IT120 UI Approve Attempt';
            approved.CategoryID = fixtures!.Category.ID;
            approved.SQL = `SELECT N FROM ${ROWS}`;
            approved.Status = 'Approved';
            AssertEqual(await approved.Save(FixtureQuerySaveOptions()), false, 'a UI user must not be able to save a query as Approved');
            const refusal = approved.LatestResult?.CompleteMessage ?? '';
            Assert(refusal.includes("'Queries: Approve'"), `the refusal must name the authorization — got: ${refusal}`);

            // A draft saves; approving it as the UI user is refused; the holder then approves it.
            const draft = await createQuery('IT120 UI Draft', `SELECT N FROM ${ROWS} WHERE N = 2`, ui);
            AssertEqual(await storedStatus(draft.ID, ctx.User), 'Pending', 'the UI user\'s draft must be stored as Pending');
            draft.Status = 'Approved';
            AssertEqual(await draft.Save(FixtureQuerySaveOptions()), false, 'approving the draft as the UI user must be refused');
            AssertEqual(await storedStatus(draft.ID, ctx.User), 'Pending', 'a refused approval must leave the draft Pending');

            const asHolder = await md.GetEntityObject<MJQueryEntity>('MJ: Queries', ctx.User);
            Assert(await asHolder.Load(draft.ID), `the draft ${draft.ID} did not load for the holder`);
            asHolder.Status = 'Approved';
            await saveOrThrow(asHolder, 'approving the draft as a holder', FixtureQuerySaveOptions());
            // Teardown deletes as the holder.
            fixtures!.Queries.set('IT120 UI Draft', asHolder);
            Assert(UUIDsEqual(asHolder.ApprovedByUserID, ctx.User.ID), `the approver must be the holder — got ${asHolder.ApprovedByUserID}`);
            AssertEqual(await storedStatus(draft.ID, ctx.User), 'Approved', 'the holder\'s approval must be stored');
        }
    },
    {
        Id: 'query-approvals.QA7',
        Name: 'QA7: a draft that reads an entity row-filtered for the running user is refused at run, a comma join included; approved, it runs (#6746)',
        Fn: async (ctx) => {
            const ui = uiOnlyUser(ctx);
            const platform = PlatformOf(ctx, 'query-approvals');
            // The UI role reads MJ: AI Agent Runs only for the user's own runs (UI: Own AI Agent Runs).
            const agentRuns = ctx.Provider.EntityByName('MJ: AI Agent Runs');
            Assert(!!agentRuns, "the 'MJ: AI Agent Runs' entity is required and was not found");
            Assert(agentRuns!.GetEffectiveRowFilterWhereClause(ui, EntityPermissionType.Read, '').length > 0,
                'fixture invalid: the UI role must read MJ: AI Agent Runs under a row filter');

            // The author's own draft over a row-filtered entity saves, but does not run for them.
            const filtered = await createQuery('IT120 UI Draft Agent Runs', ForPlatform('SELECT r.[ID] FROM __mj.[vwAIAgentRuns] r WHERE 1 = 0', platform), ui);
            await adoptAsHolder(ctx, 'IT120 UI Draft Agent Runs', filtered.ID);
            const refused = await runAs(ctx, filtered.ID, ui);
            AssertEqual(refused.Success, false, 'a draft reading a row-filtered entity must be refused for the UI user');

            // Review bypass form 1: the filtered view after a comma that follows a JOIN … ON.
            const commaJoin = await createQuery('IT120 UI Draft Comma Join',
                ForPlatform('SELECT r.[ID] FROM __mj.[vwUsers] u JOIN __mj.[vwRoles] ro ON 1 = 1, __mj.[vwAIAgentRuns] r WHERE 1 = 0', platform), ui);
            await adoptAsHolder(ctx, 'IT120 UI Draft Comma Join', commaJoin.ID);
            const commaRefused = await runAs(ctx, commaJoin.ID, ui);
            AssertEqual(commaRefused.Success, false, 'a draft reading the row-filtered view through a comma join after JOIN … ON must be refused for the UI user');

            // A draft that reads no row-filtered entity still runs: drafts are not blocked as such.
            const plain = await createQuery('IT120 UI Draft Rows', `SELECT N FROM ${ROWS}`, ui);
            await adoptAsHolder(ctx, 'IT120 UI Draft Rows', plain.ID);
            const ran = await runAs(ctx, plain.ID, ui);
            Assert(ran.Success, `a draft over no row-filtered entity must run for the UI user: ${ran.ErrorMessage}`);

            // Once a holder approves it, the same SQL runs with the approver's trust.
            const approved = fixtures!.Queries.get('IT120 UI Draft Agent Runs')!;
            approved.Status = 'Approved';
            await saveOrThrow(approved, 'approving the agent-runs draft as a holder', FixtureQuerySaveOptions());
            const afterApproval = await runAs(ctx, approved.ID, ui);
            Assert(afterApproval.Success, `the approved query must run for the UI user: ${afterApproval.ErrorMessage}`);
        }
    },
    {
        Id: 'query-approvals.QA8',
        Name: "QA8: a UI user cannot set a query's CacheValidationSQL, and a draft's is never run by a cache check (#6746)",
        Fn: async (ctx) => {
            const ui = uiOnlyUser(ctx);
            const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
            // Never reached: the save is refused, and a draft's validation SQL is never run. If it
            // were, the zero-row result would still read as a status, so the route is what's checked.
            const validationSQL = `SELECT N AS TotalRows FROM ${ROWS} WHERE N = 0`;

            const refused = await md.GetEntityObject<MJQueryEntity>('MJ: Queries', ui);
            refused.Name = 'IT120 UI Validation SQL Attempt';
            refused.CategoryID = fixtures!.Category.ID;
            refused.SQL = `SELECT N FROM ${ROWS}`;
            refused.Status = 'Pending';
            refused.CacheValidationSQL = validationSQL;
            AssertEqual(await refused.Save(FixtureQuerySaveOptions()), false, 'a UI user must not be able to save CacheValidationSQL');
            const refusal = refused.LatestResult?.CompleteMessage ?? '';
            Assert(refusal.includes('cache validation SQL') && refusal.includes("'Queries: Approve'"),
                `the refusal must name the field and the authorization — got: ${refusal}`);

            // A holder's draft may carry it; a cache check by the UI user ignores it while it's a draft.
            const draft = await createQuery('IT120 Draft Validation SQL', `SELECT N FROM ${ROWS}`, ctx.User);
            draft.CacheValidationSQL = validationSQL;
            await saveOrThrow(draft, 'adding validation SQL to the draft as a holder', FixtureQuerySaveOptions());
            await RefreshRenderQueries(ctx.User);
            const provider = Metadata.Provider as unknown as IRunQueryProvider; // global-provider-ok: integration test script — single-provider process by design
            Assert(typeof provider.RunQueriesWithCacheCheck === 'function', 'provider must implement RunQueriesWithCacheCheck');
            const checked = await provider.RunQueriesWithCacheCheck!([
                { params: { QueryID: draft.ID }, cacheStatus: { maxUpdatedAt: '', rowCount: 3 } },
            ], ui);
            Assert(checked.success, `the cache check must succeed: ${checked.errorMessage}`);
            AssertEqual(checked.results[0]?.status, 'no_validation', "a draft's validation SQL must not be used by a cache check");
            AssertEqual(checked.results[0]?.results?.length, 3, 'the draft must return its rows from the normal run');
        }
    },
    {
        Id: 'query-approvals.QA9',
        Name: "QA9: a UI user owns the queries they create, edits and deletes only those, and an owner's edit to an Approved query goes back to Pending",
        Fn: async (ctx) => {
            const ui = uiOnlyUser(ctx);
            const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
            const otherUserID = await anotherUserID(ctx);

            // A new query is owned by the user saving it, whatever owner a UI user names.
            const draft = await md.GetEntityObject<MJQueryEntity>('MJ: Queries', ui);
            draft.Name = 'IT120 UI Owned Draft';
            draft.CategoryID = fixtures!.Category.ID;
            draft.SQL = `SELECT N FROM ${ROWS}`;
            draft.Status = 'Pending';
            draft.OwnerUserID = otherUserID;
            await saveOrThrow(draft, 'saving a draft as the UI user', FixtureQuerySaveOptions());
            fixtures!.Queries.set('IT120 UI Owned Draft', draft);
            Assert(UUIDsEqual(await storedOwner(draft.ID, ctx.User), ui.ID), 'a UI user\'s new query must be stored as theirs');

            // The owner edits their own draft; giving it away is refused.
            draft.SQL = `SELECT N FROM ${ROWS} WHERE N > 1`;
            await saveOrThrow(draft, 'editing the UI user\'s own draft', FixtureQuerySaveOptions());
            draft.OwnerUserID = otherUserID;
            AssertEqual(await draft.Save(FixtureQuerySaveOptions()), false, 'a UI user must not be able to give their query away');
            Assert(UUIDsEqual(await storedOwner(draft.ID, ctx.User), ui.ID), 'a refused change of owner must leave the owner as stored');

            // Someone else's query: readable, but the UI user can neither edit nor delete it.
            const theirs = await createQuery('IT120 Another User\'s Query', `SELECT N FROM ${ROWS}`, ctx.User);
            theirs.OwnerUserID = otherUserID;
            await saveOrThrow(theirs, 'reassigning a query to another user as a holder', FixtureQuerySaveOptions());
            const theirsAsUI = await md.GetEntityObject<MJQueryEntity>('MJ: Queries', ui);
            Assert(await theirsAsUI.Load(theirs.ID), 'the UI user must be able to read another user\'s query');
            theirsAsUI.Description = 'edited by someone who does not own it';
            AssertEqual(await theirsAsUI.Save(FixtureQuerySaveOptions()), false, 'a UI user must not be able to edit another user\'s query');
            AssertEqual(await theirsAsUI.Delete(), false, 'a UI user must not be able to delete another user\'s query');

            // A holder approves the UI user's query; the owner's edit to its SQL saves it as Pending.
            const approved = await adoptAsHolder(ctx, 'IT120 UI Owned Draft', draft.ID);
            approved.Status = 'Approved';
            await saveOrThrow(approved, 'approving the UI user\'s query as a holder', FixtureQuerySaveOptions());
            const edited = await md.GetEntityObject<MJQueryEntity>('MJ: Queries', ui);
            Assert(await edited.Load(draft.ID), 'the owner must be able to load their approved query');
            edited.SQL = `SELECT N FROM ${ROWS} WHERE N = 3`;
            await saveOrThrow(edited, 'editing the SQL of an approved query as its owner', FixtureQuerySaveOptions());
            AssertEqual(await storedStatus(draft.ID, ctx.User), 'Pending', 'an owner\'s change to an approved query\'s SQL must save it as Pending');

            // The owner deletes their own query.
            Assert(await edited.Delete(), `the owner must be able to delete their own query: ${edited.LatestResult?.CompleteMessage}`);
            fixtures!.Queries.delete('IT120 UI Owned Draft');
            const gone = await new RunView().RunView({ EntityName: 'MJ: Queries', ExtraFilter: `ID='${EscapeSQLString(draft.ID)}'`, Fields: ['ID'], ResultType: 'simple', BypassCache: true }, ctx.User);
            AssertEqual(gone.Results?.length, 0, 'the deleted query must be gone');
        }
    },
    {
        Id: 'query-approvals.QA10',
        Name: "QA10: a UI user can't change which roles may run a query (another user's or their own) or delete a query another query composes, and an owner's rename of an Approved query goes back to Pending",
        // UpdateQueryExtended replaces a query's role list only for a caller with Create and Delete on
        // MJ: Query Permissions, and deletes the stored rows as that caller (MJServer's
        // QuerySystemUserResolver.permissions.test.ts covers the resolver). This pins what that
        // relies on in the real metadata and database: the UI role has neither grant, and a UI
        // user's delete of a stored permission row is refused.
        Fn: async (ctx) => {
            const ui = uiOnlyUser(ctx);
            const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
            const uiRole = roleID(ctx, 'UI');

            // Another user's query, shared with the UI role.
            const theirs = await createQuery('IT120 Shared With UI', `SELECT N FROM ${ROWS}`, ctx.User);
            theirs.OwnerUserID = await anotherUserID(ctx);
            await saveOrThrow(theirs, 'reassigning a query to another user as a holder', FixtureQuerySaveOptions());
            await sharePermission(ctx, theirs.ID, uiRole);

            // The UI user's own query, which a holder approved, made reusable and shared with the UI role.
            const ownDraft = await createQuery('IT120 UI Owned Shared', `SELECT N FROM ${ROWS}`, ui);
            const own = await adoptAsHolder(ctx, 'IT120 UI Owned Shared', ownDraft.ID);
            own.Status = 'Approved';
            own.Reusable = true;
            await saveOrThrow(own, 'approving the UI user\'s query as a reusable query', FixtureQuerySaveOptions());
            await sharePermission(ctx, own.ID, uiRole);

            // The resolver's gate: the UI role may neither create nor delete permission rows.
            const grants = ctx.Provider.EntityByName('MJ: Query Permissions')?.GetUserPermisions(ui);
            AssertEqual(`${grants?.CanCreate}:${grants?.CanDelete}`, 'false:false', 'the UI role must have neither Create nor Delete on MJ: Query Permissions');

            // Deleting the stored rows as the UI user is refused for both queries, and leaves them as stored.
            for (const query of [theirs, own]) {
                const rows = await storedPermissions(query.ID, ui);
                AssertEqual(rows.length, 1, `the UI user must be able to read the role list of '${query.Name}'`);
                AssertEqual(await rows[0].Delete(), false, `a UI user must not be able to delete a role permission of '${query.Name}'`);
                const kept = await storedPermissions(query.ID, ctx.User);
                Assert(kept.length === 1 && UUIDsEqual(kept[0].RoleID, uiRole), `a refused delete must leave the role list of '${query.Name}' as stored`);
            }

            // A holder's query composes the UI user's query; the owner can't delete it.
            await RefreshRenderQueries(ctx.User);
            const catPath = QueryEngine.Instance.Queries.find(q => UUIDsEqual(q.ID, own.ID))?.CategoryPath?.replace(/^\/|\/$/g, '') ?? fixtures!.Category.Name;
            await createQuery('IT120 Composes UI Query', `SELECT c.N FROM {{query:"${catPath}/IT120 UI Owned Shared"}} c`, ctx.User);
            Assert(await storedDependentCount(own.ID, ctx.User) > 0, 'fixture invalid: the composing query must have a dependency row on the UI user\'s query');
            const ownAsUI = await md.GetEntityObject<MJQueryEntity>('MJ: Queries', ui);
            Assert(await ownAsUI.Load(own.ID), 'the owner must be able to load their query');
            AssertEqual(await ownAsUI.Delete(), false, 'the owner must not be able to delete a query another query composes');
            AssertEqual(ownAsUI.LatestResult?.Message, QUERY_DELETE_IN_USE_REFUSAL, 'the refusal must say why');
            Assert(await storedDependentCount(own.ID, ctx.User) > 0, 'a refused delete must leave the composing query\'s dependency row');

            // The owner renames their Approved query; it goes back to Pending.
            ownAsUI.Name = 'IT120 UI Owned Shared Renamed';
            await saveOrThrow(ownAsUI, 'renaming an approved query as its owner', FixtureQuerySaveOptions());
            AssertEqual(await storedStatus(own.ID, ctx.User), 'Pending', 'an owner\'s rename of an approved query must save it as Pending');
        }
    },
    {
        Id: 'query-approvals.QA11',
        Name: "QA11: a UI user can't delete their own query while an item in another user's data context points at it, and can once that item is gone",
        // spDeleteQuery unlinks every data context item that points at the query, so a user who may
        // delete only their own queries must not be able to change another user's data context that way.
        Fn: async (ctx) => {
            const ui = uiOnlyUser(ctx);
            const md = new Metadata(); // global-provider-ok: integration test script — single-provider process by design
            const draft = await createQuery('IT120 UI Owned In Context', `SELECT N FROM ${ROWS}`, ui);

            // Another user's data context has an item that points at the UI user's query. The UI user
            // shares the harness user's ID, so the context is saved for a different user.
            const context = await md.GetEntityObject<MJDataContextEntity>('MJ: Data Contexts', ctx.User);
            context.Name = 'IT120 Other User Context';
            context.UserID = await anotherUserID(ctx);
            await saveOrThrow(context, 'saving another user\'s data context');
            try {
                const item = await md.GetEntityObject<MJDataContextItemEntity>('MJ: Data Context Items', ctx.User);
                item.DataContextID = context.ID;
                item.Type = 'query';
                item.QueryID = draft.ID;
                await saveOrThrow(item, 'adding the UI user\'s query to another user\'s data context');

                const ownAsUI = await md.GetEntityObject<MJQueryEntity>('MJ: Queries', ui);
                Assert(await ownAsUI.Load(draft.ID), 'the owner must be able to load their query');
                AssertEqual(await ownAsUI.Delete(), false, 'the owner must not be able to delete a query an item in another user\'s data context points at');
                AssertEqual(ownAsUI.LatestResult?.Message, QUERY_DELETE_IN_USE_REFUSAL, 'the refusal must say why');
                AssertEqual(await storedContextItemQueryID(item.ID, ctx.User), draft.ID, 'a refused delete must leave the data context item pointing at the query');

                // Once that item is removed, the owner can delete their query.
                Assert(await item.Delete(), `the harness user must be able to remove the data context item: ${item.LatestResult?.CompleteMessage}`);
                Assert(await ownAsUI.Delete(), `the owner must be able to delete their query once nothing else uses it: ${ownAsUI.LatestResult?.CompleteMessage}`);
                fixtures!.Queries.delete('IT120 UI Owned In Context');
            } finally {
                await deleteContextAndItems(context, ctx.User);
            }
        }
    }
];

/** The QueryID of a data context item, as stored. */
async function storedContextItemQueryID(itemID: string, user: UserInfo): Promise<string | null> {
    const result = await new RunView().RunView<{ QueryID: string | null }>({
        EntityName: 'MJ: Data Context Items', ExtraFilter: `ID='${EscapeSQLString(itemID)}'`,
        Fields: ['QueryID'], ResultType: 'simple', BypassCache: true,
    }, user);
    Assert(result.Success && result.Results.length === 1, `the data context item ${itemID} did not read back: ${result.ErrorMessage}`);
    return result.Results[0].QueryID;
}

/** Deletes a fixture data context and any items still in it. */
async function deleteContextAndItems(context: MJDataContextEntity, user: UserInfo): Promise<void> {
    const items = await new RunView().RunView<MJDataContextItemEntity>({
        EntityName: 'MJ: Data Context Items', ExtraFilter: `DataContextID='${EscapeSQLString(context.ID)}'`,
        ResultType: 'entity_object', BypassCache: true,
    }, user);
    for (const item of items.Success ? items.Results : []) {
        Assert(await item.Delete(), `cleanup could not delete a data context item: ${item.LatestResult?.CompleteMessage}`);
    }
    Assert(await context.Delete(), `cleanup could not delete the data context: ${context.LatestResult?.CompleteMessage}`);
}

for (const check of QueryApprovalsChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}

IntegrationCheckRegistry.Instance.RegisterLifecycle('query-approvals', {
    Setup: setupFixtures,
    Teardown: teardownFixtures
});
