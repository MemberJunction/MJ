/**
 * fls-lifecycle.checks.ts — the 'fls-lifecycle' bundle (server transport, MUTATION tier):
 * the Field-Level Security lifecycle and the system-user configuration guards, ported from
 * the live verification scripts that first proved them (tier2-lifecycle /
 * verify-system-user-guard / verify-role-removal-guard) so the evidence stops resting on
 * throwaway scratch files.
 *
 * Everything here mutates aggressively — direct-SQL resets, forced mid-write failures,
 * system-user role juggling — so the whole test is gated `mutation` (RUN_MUTATION_TESTS=1)
 * and every check additionally carries RequiresMutation. It shares the seeded FLS principals
 * and helper surface with fls-enforcement, but registers its own lifecycle: Setup captures
 * the system user's and the multi user's role sets so Teardown can restore them even after
 * a mid-check failure, then Teardown resets the entity to flag-off / zero rows.
 *
 * What it proves (test-plan references):
 *   LC1  2.4    the flag flip is ATOMIC — a forced mid-snapshot failure leaves flag 0, no rows
 *   LC2  2.10   reconciliation is idempotent — a non-dirty re-save writes nothing
 *   LC3  2.5/2.6 disable keeps rows and stops enforcement; re-enable does not clobber a tightening
 *   LC4  4.7a   turning every system-user role's rule to No Access: the LAST edit is refused
 *   LC5  4.7b   deleting every system-user Allow row: the LAST delete is refused
 *   LC6  4.7c   a Deny aimed at a system-user role is refused outright
 *   LC7  guards removing a system-user role: permitted while redundant, REFUSED when it carries
 *               the last Allow, permitted again for a role contributing nothing
 *   LC8  guards ordinary users' role removal is untouched by the system-user guard
 *   LC9  4.8    the startup sweep: clean DB → zero violations; a direct-SQL lockout (which no
 *               entity-layer guard ever saw) is detected; the check singleton reports the same
 *   LC10 guards two transaction groups submitted at the same moment, each harmless alone: only one
 *               commits, so the system user never ends up with a role that denies it a field
 */
import { DatabaseProviderBase } from '@memberjunction/core';
import type { UserInfo, IMetadataProvider, TransactionGroupBase } from '@memberjunction/core';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { NamedCheck, IntegrationCheckContext, FlsFixture } from '@memberjunction/testing-integration';
import {
    discoverFlsUsers, SEEDED_FLS_ENTITY,
    FLS_READER_ROLE, FLS_WRITER_ROLE, FLS_DENIER_ROLE, FLS_NEUTRAL_ROLE
} from '@memberjunction/testing-integration';
import {
    UserCache, SystemUserFieldAccessCheck, FindSystemUserFieldAccessViolations
} from '@memberjunction/generic-database-provider';
import { MJEntityEntity, MJEntityFieldPermissionEntity, MJUserRoleEntity } from '@memberjunction/core-entities';
import { ordinalCompare, UUIDsEqual } from '@memberjunction/global';
import {
    Q, IsPostgres, QuoteIdent, QuoteTable, LowerUuidExpr, SchemaOf, FlsEntity, FieldOf, RestrictableFields, RolesWithRead, SkipIfUnusable, LoadEfpRow
} from './fls-enforcement.checks';

// Captured in Setup so Teardown can restore role membership even after a mid-check failure.
interface CapturedUserRole {
    RoleID: string;
    /** The UserRole row's own primary key, so a restore reinstates the identity the fixture pinned. */
    UserRoleID: string;
}
interface CapturedRoles {
    SystemUserID: string;
    SystemRoles: CapturedUserRole[];
    MultiUserID: string;
    MultiRoles: CapturedUserRole[];
}
let captured: CapturedRoles | null = null;

// ─────────────────────────────────────────────────────────────────── helpers

/** Direct-SQL reset: no permission rows, flag off, metadata refreshed. The known-clean baseline. */
async function resetFls(ctx: IntegrationCheckContext): Promise<void> {
    const pg = IsPostgres(ctx);
    const schema = SchemaOf(ctx);
    const entity = FlsEntity(ctx);
    await Q(
        ctx,
        pg
            ? `DELETE FROM "${schema}"."EntityFieldPermission" p USING "${schema}"."EntityField" f ` +
              `WHERE f."ID" = p."EntityFieldID" AND f."EntityID" = '${entity.ID}'`
            : `DELETE p FROM [${schema}].EntityFieldPermission p ` +
              `JOIN [${schema}].EntityField f ON f.ID = p.EntityFieldID WHERE f.EntityID = '${entity.ID}'`,
    );
    await Q(
        ctx,
        pg
            ? `UPDATE "${schema}"."Entity" SET "EnableFieldLevelSecurity" = FALSE WHERE "ID" = '${entity.ID}'`
            : `UPDATE [${schema}].Entity SET EnableFieldLevelSecurity = 0 WHERE ID = '${entity.ID}'`,
    );
    await ctx.Provider.Refresh();
}

/** Flip the flag through the real server entity path. Returns [ok, message]. */
async function setFlag(ctx: IntegrationCheckContext, on: boolean): Promise<[boolean, string]> {
    const entity = FlsEntity(ctx);
    const ent = await ctx.Provider.GetEntityObject<MJEntityEntity>('MJ: Entities', ctx.User);
    Assert(await ent.Load(entity.ID), `failed to load '${SEEDED_FLS_ENTITY}' entity record`);
    ent.EnableFieldLevelSecurity = on;
    try {
        const ok = await ent.Save();
        return [ok, ok ? '' : (ent.LatestResult?.CompleteMessage ?? '')];
    } catch (e) {
        return [false, e instanceof Error ? e.message : String(e)];
    }
}

/** Reset then enable through the entity path; throws if the enable fails (a real product bug). */
async function enableFresh(ctx: IntegrationCheckContext): Promise<void> {
    await resetFls(ctx);
    const [ok, msg] = await setFlag(ctx, true);
    Assert(ok, `enabling field security on '${SEEDED_FLS_ENTITY}' failed: ${msg}`);
    await ctx.Provider.Refresh();
}

/** The system user, or throw (the lifecycle bundle is meaningless without one). */
function systemUser(): UserInfo {
    const sysUser = UserCache.Instance.GetSystemUser();
    Assert(sysUser != null, 'the MJ system user must be resolvable from the user cache');
    return sysUser!;
}

/** IDs of the EntityFieldPermission rows for (fieldName × the given roles) on the FLS entity. */
async function efpRowsForRoles(
    ctx: IntegrationCheckContext, fieldName: string, roleIds: string[]
): Promise<Array<{ ID: string; RoleID: string }>> {
    const fieldId = FieldOf(FlsEntity(ctx), fieldName).ID;
    const list = roleIds.map(r => `'${r.toLowerCase()}'`).join(',');
    const c = (name: string): string => QuoteIdent(ctx, name);
    return Q<{ ID: string; RoleID: string }>(ctx,
        `SELECT ${c('ID')}, ${c('RoleID')} FROM ${QuoteTable(ctx, 'EntityFieldPermission')} ` +
        `WHERE ${c('EntityFieldID')} = '${fieldId}' AND ${LowerUuidExpr(ctx, c('RoleID'))} IN (${list}) ORDER BY ${c('RoleID')}`);
}

/** The context's provider as the database provider this bundle needs. */
function databaseProvider(ctx: IntegrationCheckContext): DatabaseProviderBase {
    if (!(ctx.Provider instanceof DatabaseProviderBase)) {
        throw new Error('fls-lifecycle requires a database provider');
    }
    return ctx.Provider;
}

/** Refresh the user cache from the live DB (role membership changed under it). */
async function refreshUsers(ctx: IntegrationCheckContext): Promise<void> {
    await UserCache.Instance.Refresh(databaseProvider(ctx));
}

/** Load the UserRole row joining (user, role) through the entity path. */
async function loadUserRole(ctx: IntegrationCheckContext, userId: string, roleId: string): Promise<MJUserRoleEntity> {
    const c = (name: string): string => QuoteIdent(ctx, name);
    const rows = await Q<{ ID: string }>(ctx,
        `SELECT ${c('ID')} FROM ${QuoteTable(ctx, 'UserRole')} ` +
        `WHERE ${c('UserID')} = '${userId}' AND ${LowerUuidExpr(ctx, c('RoleID'))} = '${roleId.toLowerCase()}'`);
    Assert(rows.length === 1, `expected one UserRole row for user ${userId} / role ${roleId}, got ${rows.length}`);
    const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
    Assert(await ur.Load(rows[0].ID), `failed to load UserRole ${rows[0].ID}`);
    return ur;
}

/**
 * Re-insert a UserRole row by SQL (restoring state the checks removed) and refresh caches.
 *
 * The row is restored under its ORIGINAL ID, captured in Setup. Letting the column default mint a
 * fresh one instead looks harmless — the (UserID, RoleID) pair is what every check reads — but it
 * orphans the identity the seed fixture pinned in
 * `metadata-optional/integration-test/users/.integration-test-fls-users.json`. The next
 * `mj sync push` then cannot find its pinned primary key, creates the row a second time, and the
 * pair is duplicated; LC8's `loadUserRole` asserts exactly one row and fails on the run after that.
 *
 * The caller must therefore read the row's key BEFORE deleting it: `BaseEntity.Delete()` leaves the
 * object no longer carrying the deleted row's key, so passing `entity.ID` afterwards restores the
 * membership under a NEW id and loses the identity the fixture pinned — the same duplication by a
 * different route, and invisible until the next push.
 * That is invisible on a from-scratch CI database and only bites a persistent dev database, which
 * is exactly the kind of failure that wastes an afternoon.
 */
async function restoreUserRole(
    ctx: IntegrationCheckContext, userId: string, roleId: string, userRoleId: string
): Promise<void> {
    const pg = IsPostgres(ctx);
    const schema = SchemaOf(ctx);
    await Q(
        ctx,
        pg
            ? `INSERT INTO "${schema}"."UserRole" ("ID", "UserID", "RoleID") ` +
              `SELECT '${userRoleId}', '${userId}', '${roleId}' ` +
              `WHERE NOT EXISTS (SELECT 1 FROM "${schema}"."UserRole" WHERE "UserID"='${userId}' AND "RoleID"='${roleId}')`
            : `IF NOT EXISTS (SELECT 1 FROM [${schema}].UserRole WHERE UserID='${userId}' AND RoleID='${roleId}') ` +
              `INSERT INTO [${schema}].UserRole (ID, UserID, RoleID) VALUES ('${userRoleId}', '${userId}', '${roleId}')`,
    );
    await refreshUsers(ctx);
    await ctx.Provider.Refresh();
}

// ─────────────────────────────────────────────────────────────────── lifecycle

IntegrationCheckRegistry.Instance.RegisterLifecycle('fls-lifecycle', {
    Setup: async (ctx: IntegrationCheckContext): Promise<void> => {
        const fx: FlsFixture = { Usable: false, EntityName: SEEDED_FLS_ENTITY, CreatedEmployeeIds: [] };
        ctx.FlsFixture = fx;
        captured = null;

        const entity = ctx.Provider.EntityByName(SEEDED_FLS_ENTITY);
        if (!entity) {
            fx.Reason = `'${SEEDED_FLS_ENTITY}' not in provider metadata`;
            return;
        }
        if (entity.EnableFieldLevelSecurity) {
            fx.Reason = `'${SEEDED_FLS_ENTITY}' already has field security enabled — refusing to mutate a configured entity`;
            return;
        }
        const users = discoverFlsUsers(UserCache.Instance.Users);
        const sysUser = UserCache.Instance.GetSystemUser();
        if (!users.Reader || !users.Writer || !users.Multi || !sysUser) {
            fx.Reason = 'seeded FLS users (or the system user) not in the user cache';
            return;
        }
        fx.Reader = users.Reader;
        fx.Writer = users.Writer;
        fx.Multi = users.Multi;
        const byName = (name: string) => ctx.Provider.Roles.find(r => r.Name === name)?.ID;
        const reader = byName(FLS_READER_ROLE), writer = byName(FLS_WRITER_ROLE);
        const denier = byName(FLS_DENIER_ROLE), neutral = byName(FLS_NEUTRAL_ROLE);
        if (!reader || !writer || !denier || !neutral) {
            fx.Reason = 'seeded FLS roles not in provider metadata';
            return;
        }
        fx.RoleIDs = { Reader: reader, Writer: writer, Denier: denier, Neutral: neutral };
        captured = {
            SystemUserID: sysUser.ID,
            SystemRoles: sysUser.UserRoles.map(r => ({ RoleID: r.RoleID, UserRoleID: String(r.ID) })),
            MultiUserID: users.Multi.ID,
            MultiRoles: users.Multi.UserRoles.map(r => ({ RoleID: r.RoleID, UserRoleID: String(r.ID) })),
        };
        fx.Usable = true;
    },

    ResourceTeardown: async (ctx: IntegrationCheckContext): Promise<void> => {
        if (!ctx.FlsFixture?.Usable) {
            return; // nothing was mutated
        }
        // Restore role membership and FLS state ALWAYS (even in noTeardown mode).
        if (captured) {
            for (const r of captured.SystemRoles) {
                await restoreUserRole(ctx, captured.SystemUserID, r.RoleID, r.UserRoleID).catch(() => undefined);
            }
            for (const r of captured.MultiRoles) {
                await restoreUserRole(ctx, captured.MultiUserID, r.RoleID, r.UserRoleID).catch(() => undefined);
            }
        }
        await resetFls(ctx).catch(() => undefined);
    },

    Teardown: async (): Promise<void> => {
        // Role membership and FLS flag restoration always run in ResourceTeardown.
    }
});

// ─────────────────────────────────────────────────────────────────── checks

/**
 * LC1 — the flag flip is ATOMIC (2.4). A temporary CHECK constraint planted by direct SQL refuses
 * the snapshot row for one field midway (the snapshot reads the existing rows from the database,
 * so a planted duplicate row no longer collides). The save must report failure, the flag must roll
 * back to 0, and no snapshot rows may survive.
 */
export async function CheckLc1FlagFlipIsAtomic(ctx: IntegrationCheckContext): Promise<void> {
    if (!SkipIfUnusable(ctx.FlsFixture, 'fls-lifecycle.LC1')) return;
    await resetFls(ctx);
    const entity = FlsEntity(ctx);
    const fields = RestrictableFields(entity);
    const midField = fields[Math.floor(fields.length / 2)];
    const pg = IsPostgres(ctx);
    const schema = SchemaOf(ctx);
    const constraint = `CK_IT_FLS_LC1_${Date.now()}`;
    await Q(
        ctx,
        pg
            ? `ALTER TABLE "${schema}"."EntityFieldPermission" ADD CONSTRAINT "${constraint}" CHECK ("EntityFieldID" <> '${midField.ID}') NOT VALID`
            : `ALTER TABLE [${schema}].EntityFieldPermission WITH NOCHECK ADD CONSTRAINT [${constraint}] CHECK (EntityFieldID <> '${midField.ID}')`,
    );
    try {
        const [ok, msg] = await setFlag(ctx, true);
        Assert(!ok, `the enable must FAIL on the planted constraint (got success; poison on ${midField.Name})`);
        Assert(msg.length > 0, 'the failed save must carry an error message');

        const flag = await Q<{ f: boolean }>(ctx,
            `SELECT ${QuoteIdent(ctx, 'EnableFieldLevelSecurity')} AS f FROM ${QuoteTable(ctx, 'Entity')} WHERE ${QuoteIdent(ctx, 'ID')} = '${entity.ID}'`);
        AssertEqual(flag[0].f, false, 'the flag must roll back to 0 with the snapshot');
        const rows = await Q<{ n: number }>(
            ctx,
            pg
                ? `SELECT COUNT(*)::int AS n FROM "${schema}"."EntityFieldPermission" p ` +
                  `JOIN "${schema}"."EntityField" f ON f."ID" = p."EntityFieldID" WHERE f."EntityID" = '${entity.ID}'`
                : `SELECT COUNT(*) AS n FROM [${schema}].EntityFieldPermission p ` +
                  `JOIN [${schema}].EntityField f ON f.ID = p.EntityFieldID WHERE f.EntityID = '${entity.ID}'`,
        );
        AssertEqual(Number(rows[0].n), 0, 'no snapshot row may remain — a partial snapshot means the transaction tore');
    } finally {
        await Q(
            ctx,
            pg
                ? `ALTER TABLE "${schema}"."EntityFieldPermission" DROP CONSTRAINT IF EXISTS "${constraint}"`
                : `ALTER TABLE [${schema}].EntityFieldPermission DROP CONSTRAINT [${constraint}]`,
        ).catch(() => undefined);
        await resetFls(ctx);
    }
}

/** @deprecated Use {@link CheckLc1FlagFlipIsAtomic}. */
export async function CheckLc1_FlagFlipIsAtomic(ctx: IntegrationCheckContext): Promise<void> {
    return CheckLc1FlagFlipIsAtomic(ctx);
}

/** LC2 — reconciliation is idempotent (2.10): a re-save with the flag already on (not dirty) writes nothing. */
export async function CheckLc2ReconciliationIdempotent(ctx: IntegrationCheckContext): Promise<void> {
    if (!SkipIfUnusable(ctx.FlsFixture, 'fls-lifecycle.LC2')) return;
    await enableFresh(ctx);
    const entity = FlsEntity(ctx);
    const expected = RestrictableFields(entity).length * RolesWithRead(entity).length;
    const pg = IsPostgres(ctx);
    const schema = SchemaOf(ctx);
    const count = async () => Number((await Q<{ n: number }>(
        ctx,
        pg
            ? `SELECT COUNT(*)::int AS n FROM "${schema}"."EntityFieldPermission" p ` +
              `JOIN "${schema}"."EntityField" f ON f."ID" = p."EntityFieldID" WHERE f."EntityID" = '${entity.ID}'`
            : `SELECT COUNT(*) AS n FROM [${schema}].EntityFieldPermission p ` +
              `JOIN [${schema}].EntityField f ON f.ID = p.EntityFieldID WHERE f.EntityID = '${entity.ID}'`,
    ))[0].n);
    AssertEqual(await count(), expected, 'the fresh snapshot must cover (restrictable fields × read-holding roles)');

    const [okAgain, msgAgain] = await setFlag(ctx, true); // not dirty → no reconcile
    Assert(okAgain, `a non-dirty re-save must succeed: ${msgAgain}`);
    AssertEqual(await count(), expected, 'a non-dirty re-save must write NOTHING (idempotency)');
}

/** @deprecated Use {@link CheckLc2ReconciliationIdempotent}. */
export async function CheckLc2_ReconciliationIdempotent(ctx: IntegrationCheckContext): Promise<void> {
    return CheckLc2ReconciliationIdempotent(ctx);
}

/**
 * LC3 — disable keeps rows and stops enforcement; re-enable does not clobber (2.5/2.6).
 * Tighten one rule, disable (rows survive, the Deny stops binding), re-enable (no rows added,
 * the Deny survived and binds again).
 */
export async function CheckLc3DisableKeepsRowsReEnableKeepsTightening(ctx: IntegrationCheckContext): Promise<void> {
    if (!SkipIfUnusable(ctx.FlsFixture, 'fls-lifecycle.LC3')) return;
    const fx = ctx.FlsFixture!;
    await enableFresh(ctx);
    const entity = FlsEntity(ctx);
    const expected = RestrictableFields(entity).length * RolesWithRead(entity).length;
    const emailField = FieldOf(entity, 'Email');

    const tighten = await LoadEfpRow(ctx, emailField.ID, fx.RoleIDs!.Reader);
    tighten.ReadAccess = 'Deny';
    tighten.UpdateAccess = 'No Access';
    tighten.CreateAccess = 'No Access';
    Assert(await tighten.Save(), `tightening Email/Reader must save: ${tighten.LatestResult?.CompleteMessage ?? ''}`);
    await ctx.Provider.Refresh();
    Assert(FlsEntity(ctx).GetDeniedReadFields(fx.Reader!).has('email'), 'the tightening must bind while enabled');

    const [okOff, msgOff] = await setFlag(ctx, false);
    Assert(okOff, `disable must save: ${msgOff}`);
    await ctx.Provider.Refresh();
    const pg = IsPostgres(ctx);
    const schema = SchemaOf(ctx);
    const rowsOff = await Q<{ n: number }>(
        ctx,
        pg
            ? `SELECT COUNT(*)::int AS n FROM "${schema}"."EntityFieldPermission" p ` +
              `JOIN "${schema}"."EntityField" f ON f."ID" = p."EntityFieldID" WHERE f."EntityID" = '${entity.ID}'`
            : `SELECT COUNT(*) AS n FROM [${schema}].EntityFieldPermission p ` +
              `JOIN [${schema}].EntityField f ON f.ID = p.EntityFieldID WHERE f.EntityID = '${entity.ID}'`,
    );
    AssertEqual(Number(rowsOff[0].n), expected, 'disable must KEEP every row (2.5)');
    AssertEqual(FlsEntity(ctx).GetDeniedReadFields(fx.Reader!).size, 0, 'with the flag off, enforcement must stop');

    const [okOn, msgOn] = await setFlag(ctx, true);
    Assert(okOn, `re-enable must save: ${msgOn}`);
    await ctx.Provider.Refresh();
    const rowsOn = await Q<{ n: number }>(
        ctx,
        pg
            ? `SELECT COUNT(*)::int AS n FROM "${schema}"."EntityFieldPermission" p ` +
              `JOIN "${schema}"."EntityField" f ON f."ID" = p."EntityFieldID" WHERE f."EntityID" = '${entity.ID}'`
            : `SELECT COUNT(*) AS n FROM [${schema}].EntityFieldPermission p ` +
              `JOIN [${schema}].EntityField f ON f.ID = p.EntityFieldID WHERE f.EntityID = '${entity.ID}'`,
    );
    AssertEqual(Number(rowsOn[0].n), expected, 're-enable must add NOTHING (2.6 — no clobber)');
    Assert(FlsEntity(ctx).GetDeniedReadFields(fx.Reader!).has('email'), 'the tightening must SURVIVE the disable/re-enable cycle');
}

/** @deprecated Use {@link CheckLc3DisableKeepsRowsReEnableKeepsTightening}. */
export async function CheckLc3_DisableKeepsRowsReEnableKeepsTightening(ctx: IntegrationCheckContext): Promise<void> {
    return CheckLc3DisableKeepsRowsReEnableKeepsTightening(ctx);
}

/**
 * LC4 — the No-Access lockout vector (4.7a). Setting every system-user role's rule on a field
 * to No Access one at a time writes no Deny anywhere, yet would end in a lockout — the guard
 * must refuse at least the LAST edit (judged by the projected aggregate, from the DATABASE,
 * because metadata lags the writes), and the system user must still read the field.
 */
export async function CheckLc4NoAccessLockoutRefused(ctx: IntegrationCheckContext): Promise<void> {
    if (!SkipIfUnusable(ctx.FlsFixture, 'fls-lifecycle.LC4')) return;
    await enableFresh(ctx);
    const sysUser = systemUser();
    const rows = await efpRowsForRoles(ctx, 'Email', sysUser.UserRoles.map(r => r.RoleID));
    Assert(rows.length > 0, 'the snapshot must have written rows for the system-user roles');

    const outcomes: boolean[] = [];
    for (const row of rows) {
        const efp = await ctx.Provider.GetEntityObject<MJEntityFieldPermissionEntity>('MJ: Entity Field Permissions', ctx.User);
        Assert(await efp.Load(row.ID), `failed to load permission row ${row.ID}`);
        efp.ReadAccess = 'No Access';
        efp.UpdateAccess = 'No Access';
        efp.CreateAccess = 'No Access';
        outcomes.push(await efp.Save());
    }
    Assert(outcomes.some(ok => !ok),
        `at least one No-Access edit must be refused (${outcomes.filter(ok => !ok).length} of ${outcomes.length} were) — ` +
        `all permitted means the lockout hole is back`);
    await ctx.Provider.Refresh();
    Assert(!FlsEntity(ctx).GetDeniedReadFields(sysUser).has('email'), 'the system user must still read Email');
}

/** @deprecated Use {@link CheckLc4NoAccessLockoutRefused}. */
export async function CheckLc4_NoAccessLockoutRefused(ctx: IntegrationCheckContext): Promise<void> {
    return CheckLc4NoAccessLockoutRefused(ctx);
}

/** LC5 — the delete lockout vector (4.7b): deleting the system user's Allow rows one at a time, the LAST is refused. */
export async function CheckLc5DeleteLockoutRefused(ctx: IntegrationCheckContext): Promise<void> {
    if (!SkipIfUnusable(ctx.FlsFixture, 'fls-lifecycle.LC5')) return;
    await enableFresh(ctx);
    const sysUser = systemUser();
    const rows = await efpRowsForRoles(ctx, 'Phone', sysUser.UserRoles.map(r => r.RoleID));
    Assert(rows.length > 0, 'the snapshot must have written rows for the system-user roles');

    const outcomes: boolean[] = [];
    for (const row of rows) {
        const efp = await ctx.Provider.GetEntityObject<MJEntityFieldPermissionEntity>('MJ: Entity Field Permissions', ctx.User);
        Assert(await efp.Load(row.ID), `failed to load permission row ${row.ID}`);
        outcomes.push(await efp.Delete());
    }
    Assert(outcomes.some(ok => !ok),
        `at least one delete must be refused (${outcomes.filter(ok => !ok).length} of ${outcomes.length} were)`);
    await ctx.Provider.Refresh();
    Assert(!FlsEntity(ctx).GetDeniedReadFields(sysUser).has('phone'), 'the system user must still read Phone');
}

/** @deprecated Use {@link CheckLc5DeleteLockoutRefused}. */
export async function CheckLc5_DeleteLockoutRefused(ctx: IntegrationCheckContext): Promise<void> {
    return CheckLc5DeleteLockoutRefused(ctx);
}

/** LC6 — a Deny aimed at a system-user role is refused outright (4.7c). */
export async function CheckLc6DenyOnSystemRoleRefused(ctx: IntegrationCheckContext): Promise<void> {
    if (!SkipIfUnusable(ctx.FlsFixture, 'fls-lifecycle.LC6')) return;
    await enableFresh(ctx);
    const sysUser = systemUser();
    const rows = await efpRowsForRoles(ctx, 'Title', sysUser.UserRoles.map(r => r.RoleID));
    Assert(rows.length > 0, 'the snapshot must have written rows for the system-user roles');

    const efp = await ctx.Provider.GetEntityObject<MJEntityFieldPermissionEntity>('MJ: Entity Field Permissions', ctx.User);
    Assert(await efp.Load(rows[0].ID), `failed to load permission row ${rows[0].ID}`);
    efp.ReadAccess = 'Deny';
    efp.UpdateAccess = 'No Access';
    efp.CreateAccess = 'No Access';
    const ok = await efp.Save();
    Assert(!ok, `a Deny on a system-user role must be refused outright ` +
        `(${efp.LatestResult?.CompleteMessage?.slice(0, 100) ?? 'SAVED — the guard did not fire'})`);
}

/** @deprecated Use {@link CheckLc6DenyOnSystemRoleRefused}. */
export async function CheckLc6_DenyOnSystemRoleRefused(ctx: IntegrationCheckContext): Promise<void> {
    return CheckLc6DenyOnSystemRoleRefused(ctx);
}

/** Lower-cased IDs of the roles holding at least one Allow permission row on the entity's fields. */
async function rolesHoldingAllow(ctx: IntegrationCheckContext, entityId: string): Promise<Set<string>> {
    const pg = IsPostgres(ctx);
    const schema = SchemaOf(ctx);
    const rows = await Q<{ RoleID: string }>(
        ctx,
        pg
            ? `SELECT DISTINCT LOWER(p."RoleID"::text) AS "RoleID" ` +
              `FROM "${schema}"."EntityFieldPermission" p JOIN "${schema}"."EntityField" f ON f."ID" = p."EntityFieldID" ` +
              `WHERE f."EntityID" = '${entityId}' AND (p."ReadAccess"='Allow' OR p."UpdateAccess"='Allow' OR p."CreateAccess"='Allow')`
            : `SELECT DISTINCT LOWER(CONVERT(NVARCHAR(36), p.RoleID)) AS RoleID ` +
              `FROM [${schema}].EntityFieldPermission p JOIN [${schema}].EntityField f ON f.ID = p.EntityFieldID ` +
              `WHERE f.EntityID = '${entityId}' AND (p.ReadAccess='Allow' OR p.UpdateAccess='Allow' OR p.CreateAccess='Allow')`,
    );
    return new Set(rows.map(r => r.RoleID));
}

/**
 * Lower-cased IDs of the system-user roles that alone hold an Allow on some field of ANOTHER entity.
 * Removing one is rightly refused whatever this entity's rules say: only `System` may use
 * `MJ: Meetings.PasscodeHash`, for example.
 */
async function solelyNeededElsewhere(ctx: IntegrationCheckContext, entityId: string, roleIds: string[]): Promise<Set<string>> {
    const roleList = roleIds.map(id => `'${id.toLowerCase()}'`).join(',');
    const pg = IsPostgres(ctx);
    const schema = SchemaOf(ctx);
    const soleHoldersOf = (verb: 'ReadAccess' | 'UpdateAccess' | 'CreateAccess'): string =>
        pg
            ? `SELECT MIN(LOWER(p."RoleID"::text)) AS "RoleID" ` +
              `FROM "${schema}"."EntityFieldPermission" p JOIN "${schema}"."EntityField" f ON f."ID" = p."EntityFieldID" ` +
              `JOIN "${schema}"."Entity" e ON e."ID" = f."EntityID" ` +
              `WHERE e."EnableFieldLevelSecurity" = TRUE AND f."EntityID" <> '${entityId}' AND p."${verb}"='Allow' ` +
              `AND LOWER(p."RoleID"::text) IN (${roleList}) GROUP BY p."EntityFieldID" HAVING COUNT(*) = 1`
            : `SELECT MIN(LOWER(CONVERT(NVARCHAR(36), p.RoleID))) AS RoleID ` +
              `FROM [${schema}].EntityFieldPermission p JOIN [${schema}].EntityField f ON f.ID = p.EntityFieldID ` +
              `JOIN [${schema}].Entity e ON e.ID = f.EntityID ` +
              `WHERE e.EnableFieldLevelSecurity = 1 AND f.EntityID <> '${entityId}' AND p.${verb}='Allow' ` +
              `AND LOWER(CONVERT(NVARCHAR(36), p.RoleID)) IN (${roleList}) GROUP BY p.EntityFieldID HAVING COUNT(*) = 1`;
    const rows = await Q<{ RoleID: string }>(ctx, (['ReadAccess', 'UpdateAccess', 'CreateAccess'] as const).map(soleHoldersOf).join(' UNION '));
    return new Set(rows.map(r => r.RoleID));
}

/**
 * LC7 — the role-REMOVAL half of the guard. Removing a system-user role is permitted while
 * the other roles still duplicate its Allows; refused when it carries the LAST Allow; and a
 * role contributing no Allow can still be removed.
 */
export async function CheckLc7SystemRoleRemovalGuard(ctx: IntegrationCheckContext): Promise<void> {
    if (!SkipIfUnusable(ctx.FlsFixture, 'fls-lifecycle.LC7')) return;
    await enableFresh(ctx);
    const sysUser = systemUser();
    // Sort before choosing the pair. `UserRoles` arrives in row order, and steps 1 and 3 below
    // delete-and-reinsert two of these rows — which stamps a fresh __mj_CreatedAt and moves them
    // within that order. An unsorted pick therefore selects a DIFFERENT (keeper, spare) on the next
    // run against the same database, and step 3's premise — that `spare` contributes no Allow after
    // step 2 narrowed everything except `keeper` — quietly stops holding. Sorting makes the choice
    // a function of the role set alone, so the check is repeat-safe on a persistent dev database.
    const roles = [...sysUser.UserRoles.map(r => r.RoleID)].sort(ordinalCompare);
    Assert(roles.length >= 2, `the system user must hold at least two roles for this check (holds ${roles.length})`);
    // `keeper` must carry an Allow on the fixture entity. The guard judges the AFTER-state: removing a
    // role is refused only when, with it gone, no remaining role holds an Allow on a field. A system
    // user that also holds a role with no rows on this entity (a magic-link baseline role, say) would
    // otherwise make the alphabetically first role the keeper, step 2 would be refused because nobody
    // holds an Allow rather than because `keeper` holds the last one, and step 3 would be refused too.
    // `spare` is the first OTHER role: step 2 narrows it to No Access whether or not it has rows, and a
    // role with no rows contributes no Allow by construction.
    // Neither may be the only role with an Allow on another entity's field: the guard judges every
    // entity, so removing that role is refused for a reason this check is not about.
    const entity = FlsEntity(ctx);
    const allowRoles = await rolesHoldingAllow(ctx, entity.ID);
    const neededElsewhere = await solelyNeededElsewhere(ctx, entity.ID, roles);
    const removable = roles.filter(r => !neededElsewhere.has(r.toLowerCase()));
    const keeper = removable.find(r => allowRoles.has(r.toLowerCase()));
    Assert(keeper != null, `no removable system-user role carries an Allow on '${entity.Name}' (roles: ${roles.join(', ')}; removable: ${removable.join(', ') || 'none'}; with Allow: ${[...allowRoles].join(', ') || 'none'})`);
    const spare = removable.find(r => r !== keeper);
    Assert(spare != null, `the system user needs a second removable role besides ${keeper} (roles: ${roles.join(', ')}; needed by another entity: ${[...neededElsewhere].join(', ') || 'none'})`);

    // 1) every role still duplicates the others' Allows → removal permitted.
    const first = await loadUserRole(ctx, sysUser.ID, keeper!);
    const firstId = first.ID; // read BEFORE Delete(): a deleted BaseEntity no longer carries the row's key
    Assert(await first.Delete(), `removing a redundant system-user role must be permitted: ${first.LatestResult?.CompleteMessage ?? ''}`);
    await restoreUserRole(ctx, sysUser.ID, keeper!, firstId);

    // 2) narrow every OTHER role to No Access by direct SQL, so `keeper` carries the only Allows.
    const others = roles.filter(r => r !== keeper).map(r => `'${r.toLowerCase()}'`).join(',');
    const pg = IsPostgres(ctx);
    const schema = SchemaOf(ctx);
    await Q(
        ctx,
        pg
            ? `UPDATE "${schema}"."EntityFieldPermission" p SET "ReadAccess"='No Access', "UpdateAccess"='No Access', "CreateAccess"='No Access' ` +
              `FROM "${schema}"."EntityField" f WHERE f."ID" = p."EntityFieldID" ` +
              `AND f."EntityID" = '${entity.ID}' AND LOWER(p."RoleID"::text) IN (${others})`
            : `UPDATE p SET p.ReadAccess='No Access', p.UpdateAccess='No Access', p.CreateAccess='No Access' ` +
              `FROM [${schema}].EntityFieldPermission p JOIN [${schema}].EntityField f ON f.ID = p.EntityFieldID ` +
              `WHERE f.EntityID = '${entity.ID}' AND LOWER(CONVERT(NVARCHAR(36), p.RoleID)) IN (${others})`,
    );
    await ctx.Provider.Refresh();
    const lastCarrier = await loadUserRole(ctx, sysUser.ID, keeper!);
    const okLast = await lastCarrier.Delete();
    Assert(!okLast, `removing the role carrying the system user's LAST Allow must be refused ` +
        `(${lastCarrier.LatestResult?.CompleteMessage?.slice(0, 100) ?? 'DELETED — the guard did not fire'})`);

    // 3) a role contributing no Allow can still be removed.
    const redundant = await loadUserRole(ctx, sysUser.ID, spare!);
    const redundantId = redundant.ID; // read BEFORE Delete() — see above
    Assert(await redundant.Delete(), `removing a no-Allow system-user role must still be permitted: ${redundant.LatestResult?.CompleteMessage ?? ''}`);
    await restoreUserRole(ctx, sysUser.ID, spare!, redundantId);
}

/** @deprecated Use {@link CheckLc7SystemRoleRemovalGuard}. */
export async function CheckLc7_SystemRoleRemovalGuard(ctx: IntegrationCheckContext): Promise<void> {
    return CheckLc7SystemRoleRemovalGuard(ctx);
}

/** LC8 — ordinary users are untouched by the role-removal guard. */
export async function CheckLc8OrdinaryUserRoleRemovalUnaffected(ctx: IntegrationCheckContext): Promise<void> {
    if (!SkipIfUnusable(ctx.FlsFixture, 'fls-lifecycle.LC8')) return;
    const fx = ctx.FlsFixture!;
    await enableFresh(ctx);
    const roleId = fx.RoleIDs!.Neutral; // one of multi's three roles
    const ur = await loadUserRole(ctx, fx.Multi!.ID, roleId);
    const pinnedId = ur.ID; // read BEFORE Delete() — see CheckLc7SystemRoleRemovalGuard
    Assert(await ur.Delete(), `removing a role from an ordinary user must be permitted: ${ur.LatestResult?.CompleteMessage ?? ''}`);
    await restoreUserRole(ctx, fx.Multi!.ID, roleId, pinnedId);
}

/** @deprecated Use {@link CheckLc8OrdinaryUserRoleRemovalUnaffected}. */
export async function CheckLc8_OrdinaryUserRoleRemovalUnaffected(ctx: IntegrationCheckContext): Promise<void> {
    return CheckLc8OrdinaryUserRoleRemovalUnaffected(ctx);
}

/**
 * LC9 — the startup sweep (4.8): zero violations on a clean database; a lockout written by
 * DIRECT SQL — which no entity-layer guard ever saw — is detected; and the check singleton
 * reports the same count.
 */
export async function CheckLc9StartupSweepCatchesDirectSql(ctx: IntegrationCheckContext): Promise<void> {
    if (!SkipIfUnusable(ctx.FlsFixture, 'fls-lifecycle.LC9')) return;
    await enableFresh(ctx);
    const provider: IMetadataProvider = ctx.Provider;
    const clean = FindSystemUserFieldAccessViolations(provider);
    AssertEqual(clean.length, 0, `a clean database must report zero violations (got ${clean.map(v => `${v.FieldName}/${v.Verb}`).join(', ')})`);

    const sysUser = systemUser();
    const entity = FlsEntity(ctx);
    const pg = IsPostgres(ctx);
    const schema = SchemaOf(ctx);
    const sysList = sysUser.UserRoles.map(r => `'${r.RoleID.toLowerCase()}'`).join(',');
    await Q(
        ctx,
        pg
            ? `UPDATE "${schema}"."EntityFieldPermission" p SET "ReadAccess"='No Access', "UpdateAccess"='No Access', "CreateAccess"='No Access' ` +
              `FROM "${schema}"."EntityField" f WHERE f."ID" = p."EntityFieldID" ` +
              `AND f."EntityID" = '${entity.ID}' AND f."Name" = 'LastName' AND LOWER(p."RoleID"::text) IN (${sysList})`
            : `UPDATE p SET p.ReadAccess='No Access', p.UpdateAccess='No Access', p.CreateAccess='No Access' ` +
              `FROM [${schema}].EntityFieldPermission p JOIN [${schema}].EntityField f ON f.ID = p.EntityFieldID ` +
              `WHERE f.EntityID = '${entity.ID}' AND f.Name = 'LastName' AND LOWER(CONVERT(NVARCHAR(36), p.RoleID)) IN (${sysList})`,
    );
    await ctx.Provider.Refresh();

    const dirty = FindSystemUserFieldAccessViolations(provider);
    Assert(dirty.length > 0, 'a direct-SQL lockout (no entity-layer guard ever saw it) must be detected by the sweep');
    const reported = SystemUserFieldAccessCheck.Instance.Run(provider);
    AssertEqual(reported, dirty.length, 'the startup check singleton must report the same violation count');

    await resetFls(ctx); // leave the entity clean for teardown symmetry
}

/** @deprecated Use {@link CheckLc9StartupSweepCatchesDirectSql}. */
export async function CheckLc9_StartupSweepCatchesDirectSql(ctx: IntegrationCheckContext): Promise<void> {
    return CheckLc9StartupSweepCatchesDirectSql(ctx);
}

/** Queue "give the system user `roleId`" into a group on a provider of its own, as one API request does. */
async function queueSystemUserAssignment(ctx: IntegrationCheckContext, roleId: string): Promise<[TransactionGroupBase, MJUserRoleEntity]> {
    const provider = await databaseProvider(ctx).CreateIndependentInstance();
    const assignment = await provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', ctx.User);
    assignment.NewRecord();
    assignment.UserID = systemUser().ID;
    assignment.RoleID = roleId;
    assignment.TransactionGroup = await provider.CreateTransactionGroup();
    Assert(await assignment.Save(), `LC10: the assignment must be allowed on its own: ${assignment.LatestResult?.CompleteMessage ?? ''}`);
    return [assignment.TransactionGroup, assignment];
}

/** Queue "turn the rule `ruleId` into a Deny" into a group on a provider of its own, as one API request does. */
async function queueDenyRule(ctx: IntegrationCheckContext, ruleId: string): Promise<[TransactionGroupBase, MJEntityFieldPermissionEntity]> {
    const provider = await databaseProvider(ctx).CreateIndependentInstance();
    const rule = await provider.GetEntityObject<MJEntityFieldPermissionEntity>('MJ: Entity Field Permissions', ctx.User);
    Assert(await rule.Load(ruleId), `LC10: failed to load permission row ${ruleId}`);
    rule.ReadAccess = 'Deny';
    rule.UpdateAccess = 'No Access';
    rule.CreateAccess = 'No Access';
    rule.TransactionGroup = await provider.CreateTransactionGroup();
    Assert(await rule.Save(), `LC10: the Deny must be allowed on its own: ${rule.LatestResult?.CompleteMessage ?? ''}`);
    return [rule.TransactionGroup, rule];
}

/**
 * LC10 — two transaction groups submitted at the same moment. One gives the system user a role, the
 * other turns a rule of that role into a Deny. Both are queued before either is written, so each is
 * harmless on what is stored then. Only one may commit; the other is refused by the guard.
 */
export async function CheckLc10ConcurrentGroupsCannotDenySystemUser(ctx: IntegrationCheckContext): Promise<void> {
    if (!SkipIfUnusable(ctx.FlsFixture, 'fls-lifecycle.LC10')) return;
    await enableFresh(ctx);
    const sysUser = systemUser();
    const roleId = ctx.FlsFixture.RoleIDs!.Reader;
    Assert(!sysUser.UserRoles.some(r => UUIDsEqual(r.RoleID, roleId)), 'LC10: the system user must not hold the reader role yet');
    const ruleId = (await LoadEfpRow(ctx, FieldOf(FlsEntity(ctx), 'Email').ID, roleId)).ID;

    try {
        const [assignGroup, assignment] = await queueSystemUserAssignment(ctx, roleId);
        const [denyGroup, rule] = await queueDenyRule(ctx, ruleId);
        const [assigned, denied] = await Promise.all([assignGroup.Submit(), denyGroup.Submit()]);
        Assert(assigned !== denied,
            `LC10: exactly one of the two groups may commit (role assigned: ${assigned}, Deny stored: ${denied}) — ` +
            'both committed means the system user now holds a role that denies it a field');
        const message = (assigned ? rule : assignment).LatestResult?.CompleteMessage ?? '';
        Assert(message.includes('system user') && !message.includes('Could not check'),
            `LC10: the guard must refuse the other group for its rule, not for a failed lock or read, got '${message.slice(0, 200)}'`);
    } finally {
        await Q(ctx, `DELETE FROM ${QuoteTable(ctx, 'UserRole')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${sysUser.ID}' AND ${QuoteIdent(ctx, 'RoleID')} = '${roleId}'`);
        await resetFls(ctx);
        await refreshUsers(ctx);
    }
}

/** The 'fls-lifecycle' bundle (server transport, mutation tier). Order is load-bearing. */
export const FlsLifecycleChecks: NamedCheck[] = [
    { Id: 'fls-lifecycle.LC1', Name: 'LC1: the flag flip is atomic — a forced mid-snapshot failure leaves flag 0 and no snapshot rows', Fn: CheckLc1FlagFlipIsAtomic, RequiresMutation: true },
    { Id: 'fls-lifecycle.LC2', Name: 'LC2: reconciliation is idempotent — a non-dirty re-save writes nothing', Fn: CheckLc2ReconciliationIdempotent, RequiresMutation: true },
    { Id: 'fls-lifecycle.LC3', Name: 'LC3: disable keeps rows and stops enforcement; re-enable adds nothing and the tightening survives', Fn: CheckLc3DisableKeepsRowsReEnableKeepsTightening, RequiresMutation: true },
    { Id: 'fls-lifecycle.LC4', Name: 'LC4: turning every system-user role to No Access — the last edit is refused (the lockout hole stays closed)', Fn: CheckLc4NoAccessLockoutRefused, RequiresMutation: true },
    { Id: 'fls-lifecycle.LC5', Name: 'LC5: deleting every system-user Allow row — the last delete is refused', Fn: CheckLc5DeleteLockoutRefused, RequiresMutation: true },
    { Id: 'fls-lifecycle.LC6', Name: 'LC6: a Deny aimed at a system-user role is refused outright', Fn: CheckLc6DenyOnSystemRoleRefused, RequiresMutation: true },
    { Id: 'fls-lifecycle.LC7', Name: 'LC7: removing a system-user role — permitted while redundant, refused when it carries the last Allow', Fn: CheckLc7SystemRoleRemovalGuard, RequiresMutation: true },
    { Id: 'fls-lifecycle.LC8', Name: 'LC8: ordinary users\' role removal is untouched by the system-user guard', Fn: CheckLc8OrdinaryUserRoleRemovalUnaffected, RequiresMutation: true },
    { Id: 'fls-lifecycle.LC9', Name: 'LC9: the startup sweep reports zero on clean state and catches a direct-SQL lockout', Fn: CheckLc9StartupSweepCatchesDirectSql, RequiresMutation: true },
    { Id: 'fls-lifecycle.LC10', Name: 'LC10: two transaction groups submitted at once — a role for the system user and a Deny on that role — only one commits', Fn: CheckLc10ConcurrentGroupsCannotDenySystemUser, RequiresMutation: true }
];

for (const check of FlsLifecycleChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
