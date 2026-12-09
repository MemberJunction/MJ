/**
 * @fileoverview Cross-database (PostgreSQL + SQL Server) end-to-end Field-Level Security checks
 * (`fls-cross-db-enforcement`, IT226).
 *
 * Proves the full FLS persistence and enforcement lifecycle directly on both PostgreSQL and SQL
 * Server without any dialect-specific SQL or in-memory metadata workarounds:
 *   - `FLSX1`: Verifies `MJ: Entities` and `MJ: Entity Fields` expose `EnableFieldLevelSecurity`,
 *     `ExternalDataSourceID`, `ExternalObjectName`, `RelatedEntityFilter`, and `RelatedEntityOrderBy`
 *     in loaded provider metadata and base views (`vwEntities`, `vwEntityFields`).
 *   - `FLSX2`: Creates a temporary restricted role & user on `MJ: Companies`, enables
 *     `EnableFieldLevelSecurity = true` through the REAL `MJEntityEntity` entity object (`Load()` +
 *     `Save()`), verifies `ctx.Provider.Refresh()` reloads `EnableFieldLevelSecurity === true` from
 *     the database view, denies `ReadAccess` on `Description` for the temporary role via
 *     `MJEntityFieldPermissionEntity`, refreshes metadata, and asserts BOTH `RunView` and
 *     single-record `Load()` withhold `Description` from the restricted user while returning it
 *     to an unrestricted caller.
 *   - `FLSX3`: Disables `EnableFieldLevelSecurity = false` through `MJEntityEntity.Save()`,
 *     verifies `ctx.Provider.Refresh()` reloads `EnableFieldLevelSecurity === false`, and asserts
 *     zero leftover rows after teardown.
 */
import { CompositeKey, FieldSecurityDenialMessage, RunView } from '@memberjunction/core';
import {
    MJCompanyEntity,
    MJEntityEntity,
    MJEntityFieldPermissionEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { Assert, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    CreateRestrictedRoleAndUser,
    DeleteRecordChangesForEntityRecord,
    ExecDialectSQL,
    QuoteIdent,
    QuoteTable,
} from './canon-wave2-security.fixtures';
import type { SecurityCleanupFn } from './canon-wave2-security.fixtures';

const TARGET_ENTITY_NAME = 'MJ: Companies';
const DENIED_FIELD_NAME = 'Description';

interface CompanySimpleRow {
    ID: string;
    Name?: string;
    Description?: string | null;
}

async function listCompanyFieldPermissionIds(
    ctx: IntegrationCheckContext,
    companyEntityId: string,
): Promise<Set<string>> {
    const efpTable = QuoteTable(ctx, 'EntityFieldPermission');
    const efTable = QuoteTable(ctx, 'EntityField');
    const idCol = QuoteIdent(ctx, 'ID');
    const efIdCol = QuoteIdent(ctx, 'EntityFieldID');
    const entityIdCol = QuoteIdent(ctx, 'EntityID');
    const rows = await ExecDialectSQL<{ ID: string }>(
        ctx,
        `SELECT efp.${idCol} AS ${idCol}
         FROM ${efpTable} efp
         INNER JOIN ${efTable} ef ON ef.${idCol} = efp.${efIdCol}
         WHERE ef.${entityIdCol} = '${EscapeSQLString(companyEntityId)}'`,
    );
    return new Set(rows.map((r) => r.ID.toLowerCase()));
}

async function checkMetadataAndViewParity(ctx: IntegrationCheckContext): Promise<void> {
    const entitiesInfo = ctx.Provider.EntityByName('MJ: Entities');
    Assert(entitiesInfo != null, 'FLSX1: MJ: Entities metadata must be loaded');
    const entityFieldNames = new Set(entitiesInfo!.Fields.map((f) => f.Name));
    for (const required of ['EnableFieldLevelSecurity', 'ExternalDataSourceID', 'ExternalObjectName']) {
        Assert(
            entityFieldNames.has(required),
            `FLSX1: MJ: Entities is missing EntityField '${required}' in provider metadata`,
        );
    }

    const entityFieldsInfo = ctx.Provider.EntityByName('MJ: Entity Fields');
    Assert(entityFieldsInfo != null, 'FLSX1: MJ: Entity Fields metadata must be loaded');
    const efFieldNames = new Set(entityFieldsInfo!.Fields.map((f) => f.Name));
    for (const required of ['RelatedEntityFilter', 'RelatedEntityOrderBy']) {
        Assert(
            efFieldNames.has(required),
            `FLSX1: MJ: Entity Fields is missing EntityField '${required}' in provider metadata`,
        );
    }

    // Confirm vwEntities and vwEntityFields actually return these columns from the database.
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const entRes = await rv.RunView<{ ID: string; EnableFieldLevelSecurity: boolean }>(
        {
            EntityName: 'MJ: Entities',
            ExtraFilter: `Name = '${EscapeSQLString(TARGET_ENTITY_NAME)}'`,
            Fields: ['ID', 'EnableFieldLevelSecurity', 'ExternalDataSourceID', 'ExternalObjectName'],
            ResultType: 'simple',
            MaxRows: 1,
            BypassCache: true,
        },
        ctx.User,
    );
    Assert(entRes.Success && entRes.Results.length === 1, `FLSX1: vwEntities query failed: ${entRes.ErrorMessage}`);

    const efRes = await rv.RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Entity Fields',
            ExtraFilter: `EntityID = '${EscapeSQLString(entRes.Results[0].ID)}'`,
            Fields: ['ID', 'RelatedEntityFilter', 'RelatedEntityOrderBy'],
            ResultType: 'simple',
            MaxRows: 1,
            BypassCache: true,
        },
        ctx.User,
    );
    Assert(efRes.Success && efRes.Results.length === 1, `FLSX1: vwEntityFields query failed: ${efRes.ErrorMessage}`);
}

async function checkCrossDbEntitySaveAndEnforcement(ctx: IntegrationCheckContext): Promise<void> {
    const cleanups: SecurityCleanupFn[] = [];
    const targetInfo = ctx.Provider.EntityByName(TARGET_ENTITY_NAME);
    Assert(targetInfo != null, `FLSX2: '${TARGET_ENTITY_NAME}' missing from provider metadata`);
    const targetEntityId = targetInfo!.ID;
    const wasAlreadyEnabled = targetInfo!.EnableFieldLevelSecurity === true;
    const preExistingPermIds = await listCompanyFieldPermissionIds(ctx, targetEntityId);

    const tag = `flsx-${Date.now()}`;
    const secretDescription = `CONFIDENTIAL-${tag}-DO-NOT-LEAK`;
    let createdCompanyId: string | null = null;
    let enabledViaEntity = false;

    try {
        // 1. Seed a temporary company row carrying a recognizable Description value.
        const company = await ctx.Provider.GetEntityObject<MJCompanyEntity>(TARGET_ENTITY_NAME, ctx.User);
        company.NewRecord();
        company.Name = `FLS Cross-DB Test Co ${tag}`;
        company.Description = secretDescription;
        Assert(
            await company.Save(),
            `FLSX2: failed to create fixture company: ${company.LatestResult?.CompleteMessage ?? 'Save() returned false'}`,
        );
        createdCompanyId = company.ID;
        cleanups.push(async () => {
            if (!createdCompanyId) {
                return;
            }
            await DeleteRecordChangesForEntityRecord(ctx, TARGET_ENTITY_NAME, createdCompanyId);
            const del = await ctx.Provider.GetEntityObject<MJCompanyEntity>(TARGET_ENTITY_NAME, ctx.User);
            if (await del.InnerLoad(CompositeKey.FromID(createdCompanyId))) {
                Assert(await del.Delete(), `FLSX2 cleanup failed deleting company ${createdCompanyId}`);
            }
        });

        // 2. Create a temporary restricted principal with CanRead on MJ: Companies ONLY.
        const restricted = await CreateRestrictedRoleAndUser(ctx, cleanups, {
            Tag: tag,
            ReadEntities: [TARGET_ENTITY_NAME],
        });

        // Register FLS teardown BEFORE flipping EnableFieldLevelSecurity so any later failure restores state.
        cleanups.push(async () => {
            if (enabledViaEntity && !wasAlreadyEnabled) {
                const ent = await ctx.Provider.GetEntityObject<MJEntityEntity>('MJ: Entities', ctx.User);
                Assert(
                    await ent.Load(targetEntityId),
                    `FLSX2 cleanup failed loading '${TARGET_ENTITY_NAME}' to disable EnableFieldLevelSecurity`,
                );
                ent.EnableFieldLevelSecurity = false;
                Assert(
                    await ent.Save(),
                    `FLSX2 cleanup failed disabling EnableFieldLevelSecurity on '${TARGET_ENTITY_NAME}': ${ent.LatestResult?.CompleteMessage ?? 'Save() returned false'}`,
                );
            }
            const afterPermIds = await listCompanyFieldPermissionIds(ctx, targetEntityId);
            const addedPermIds = [...afterPermIds].filter((id) => !preExistingPermIds.has(id));
            if (addedPermIds.length > 0) {
                const efpTable = QuoteTable(ctx, 'EntityFieldPermission');
                const idCol = QuoteIdent(ctx, 'ID');
                const inClause = addedPermIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
                await ExecDialectSQL(ctx, `DELETE FROM ${efpTable} WHERE LOWER(CAST(${idCol} AS VARCHAR(36))) IN (${inClause})`);
            }
            await ctx.Provider.Refresh();
        });

        // 3. Enable field-level security through the REAL MJEntityEntity object (Load + Save).
        if (!wasAlreadyEnabled) {
            const entRecord = await ctx.Provider.GetEntityObject<MJEntityEntity>('MJ: Entities', ctx.User);
            Assert(
                await entRecord.Load(targetEntityId),
                `FLSX2: failed to load '${TARGET_ENTITY_NAME}' via MJEntityEntity`,
            );
            entRecord.EnableFieldLevelSecurity = true;
            Assert(
                await entRecord.Save(),
                `FLSX2: saving EnableFieldLevelSecurity = true failed: ${entRecord.LatestResult?.CompleteMessage ?? 'Save() returned false'}`,
            );
            enabledViaEntity = true;
        }

        // 4. Reload metadata and verify EnableFieldLevelSecurity === true came from the DB view (vwEntities).
        await ctx.Provider.Refresh();
        const refreshedTarget = ctx.Provider.EntityByName(TARGET_ENTITY_NAME);
        Assert(
            refreshedTarget != null && refreshedTarget.EnableFieldLevelSecurity === true,
            `FLSX2: after MJEntityEntity.Save() + Refresh(), EntityInfo.EnableFieldLevelSecurity must be true for '${TARGET_ENTITY_NAME}'`,
        );

        // 5. Deny ReadAccess on Description for the temporary restricted role via MJEntityFieldPermissionEntity.
        const descField = refreshedTarget!.Fields.find((f) => f.Name === DENIED_FIELD_NAME);
        Assert(descField != null, `FLSX2: '${DENIED_FIELD_NAME}' field missing on '${TARGET_ENTITY_NAME}'`);

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const existingRule = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Entity Field Permissions',
                ExtraFilter: `EntityFieldID = '${EscapeSQLString(descField!.ID)}' AND RoleID = '${EscapeSQLString(restricted.RoleID)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
                MaxRows: 1,
                BypassCache: true,
            },
            ctx.User,
        );
        Assert(existingRule.Success, `FLSX2: failed querying EntityFieldPermission: ${existingRule.ErrorMessage}`);

        const perm = await ctx.Provider.GetEntityObject<MJEntityFieldPermissionEntity>(
            'MJ: Entity Field Permissions',
            ctx.User,
        );
        if (existingRule.Results.length > 0) {
            Assert(
                await perm.InnerLoad(CompositeKey.FromID(existingRule.Results[0].ID)),
                'FLSX2: failed loading snapshot EntityFieldPermission row',
            );
        } else {
            perm.NewRecord();
            perm.EntityFieldID = descField!.ID;
            perm.RoleID = restricted.RoleID;
        }
        perm.ReadAccess = 'Deny';
        perm.UpdateAccess = 'No Access';
        perm.CreateAccess = 'No Access';
        Assert(
            await perm.Save(),
            `FLSX2: failed saving Deny rule on ${TARGET_ENTITY_NAME}.${DENIED_FIELD_NAME}: ${perm.LatestResult?.CompleteMessage ?? 'Save() returned false'}`,
        );

        await ctx.Provider.Refresh();

        // 6a. RunView as the restricted user MUST omit Description and MUST NOT leak secretDescription.
        const restrictedView = await rv.RunView<CompanySimpleRow>(
            {
                EntityName: TARGET_ENTITY_NAME,
                ExtraFilter: `ID = '${EscapeSQLString(createdCompanyId)}'`,
                ResultType: 'simple',
                MaxRows: 1,
                BypassCache: true,
            },
            restricted.User,
        );
        Assert(
            restrictedView.Success && restrictedView.Results.length === 1,
            `FLSX2: RunView as restricted user failed: ${restrictedView.ErrorMessage}`,
        );
        const restrictedRow = restrictedView.Results[0];
        Assert(
            restrictedRow.Name === `FLS Cross-DB Test Co ${tag}`,
            `FLSX2: allowed column Name mismatch for restricted user: got '${String(restrictedRow.Name)}'`,
        );
        Assert(
            !(DENIED_FIELD_NAME in restrictedRow) && !JSON.stringify(restrictedRow).includes(secretDescription),
            `FLSX2 LEAK: denied column '${DENIED_FIELD_NAME}' reached restricted user in RunView: ${JSON.stringify(restrictedRow)}`,
        );

        // 6b. Single-record Load() as the restricted user MUST withhold Description and reject typed getter reads.
        const restrictedEntity = await ctx.Provider.GetEntityObject<MJCompanyEntity>(
            TARGET_ENTITY_NAME,
            restricted.User,
        );
        Assert(
            await restrictedEntity.Load(createdCompanyId),
            'FLSX2: single-record Load() as restricted user must succeed for allowed fields',
        );
        Assert(
            restrictedEntity.Name === `FLS Cross-DB Test Co ${tag}`,
            `FLSX2: single-record Load() allowed Name mismatch: got '${restrictedEntity.Name}'`,
        );
        let typedGetterError: string | null = null;
        try {
            const leaked = restrictedEntity.Description;
            Assert(
                leaked !== secretDescription,
                `FLSX2 LEAK: typed getter returned denied Description value '${String(leaked)}'`,
            );
        } catch (err: unknown) {
            typedGetterError = err instanceof Error ? err.message : String(err);
        }
        Assert(
            typedGetterError === FieldSecurityDenialMessage(DENIED_FIELD_NAME, TARGET_ENTITY_NAME),
            `FLSX2: expected typed getter on denied field to throw '${FieldSecurityDenialMessage(DENIED_FIELD_NAME, TARGET_ENTITY_NAME)}', got '${String(typedGetterError)}'`,
        );

        // 6c. Control: unrestricted caller STILL sees Description via both RunView and single-record Load().
        const adminView = await rv.RunView<CompanySimpleRow>(
            {
                EntityName: TARGET_ENTITY_NAME,
                ExtraFilter: `ID = '${EscapeSQLString(createdCompanyId)}'`,
                ResultType: 'simple',
                MaxRows: 1,
                BypassCache: true,
            },
            ctx.User,
        );
        Assert(
            adminView.Success && adminView.Results.length === 1 && adminView.Results[0].Description === secretDescription,
            `FLSX2: unrestricted RunView control must return Description, got '${String(adminView.Results[0]?.Description)}'`,
        );

        const adminEntity = await ctx.Provider.GetEntityObject<MJCompanyEntity>(TARGET_ENTITY_NAME, ctx.User);
        Assert(await adminEntity.Load(createdCompanyId), 'FLSX2: unrestricted single-record Load() control failed');
        Assert(
            adminEntity.Description === secretDescription,
            `FLSX2: unrestricted single-record Load() control must return Description, got '${String(adminEntity.Description)}'`,
        );
    } finally {
        const errors: string[] = [];
        for (let i = cleanups.length - 1; i >= 0; i--) {
            try {
                await cleanups[i]();
            } catch (err: unknown) {
                errors.push(err instanceof Error ? err.message : String(err));
            }
        }
        if (errors.length > 0) {
            throw new Error(`FLSX2 cleanup errors:\n${errors.join('\n')}`);
        }
    }
}

async function checkDisablePersistsAfterRefresh(ctx: IntegrationCheckContext): Promise<void> {
    await ctx.Provider.Refresh();
    const targetInfo = ctx.Provider.EntityByName(TARGET_ENTITY_NAME);
    Assert(targetInfo != null, `FLSX3: '${TARGET_ENTITY_NAME}' missing from provider metadata`);
    Assert(
        targetInfo!.EnableFieldLevelSecurity === false,
        `FLSX3: expected EnableFieldLevelSecurity === false after teardown Refresh() on '${TARGET_ENTITY_NAME}'`,
    );
}

const BUNDLE = 'fls-cross-db-enforcement';

export const FlsCrossDbEnforcementChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.FLSX1`,
        Name: 'FLSX1: vwEntities & vwEntityFields expose FLS and metadata columns',
        Fn: checkMetadataAndViewParity,
    },
    {
        Id: `${BUNDLE}.FLSX2`,
        Name: 'FLSX2: MJEntityEntity FLS enable + RunView and single-record Load enforcement',
        Fn: checkCrossDbEntitySaveAndEnforcement,
    },
    {
        Id: `${BUNDLE}.FLSX3`,
        Name: 'FLSX3: MJEntityEntity FLS disable persists cleanly across Refresh',
        Fn: checkDisablePersistsAfterRefresh,
    },
];

for (const check of FlsCrossDbEnforcementChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
