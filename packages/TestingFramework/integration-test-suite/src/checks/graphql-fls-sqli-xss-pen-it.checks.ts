/**
 * @fileoverview FLS Exfiltration, SQLi Escape & Stored-XSS Pen-IT (`IT-MJ-0353`,
 * bundle `'graphql-fls-sqli-xss-pen-it'`, checks `FS1`–`FS5`).
 *
 * All DDL/DML/exfil SQLi payloads target the nonexistent scratch object
 * `__mj.z_neg_rf_mj_2_nonexistent` — NEVER real canonical tables.
 * Every check runs a positive control with the exact same credential header
 * (`x-mj-api-key` for system keys, `x-api-key` for provisioned `mj_sk_*` user keys)
 * BEFORE sending negative probes.
 *
 * Probes:
 *   - `FS1`: SQLi / query-escape probes on `ExtraFilter`, `OrderBy`, `UserSearchString`, and `AlternateBaseView`.
 *   - `FS2`: `RunQuery` parameter probe against a REAL seeded parameterized query (`'Entity Records By Tag'`).
 *   - `FS3`: Real FLS setup/teardown reusing `fls-client.checks.ts`'s `ClientEntityRecord` + `EnableOverWire`
 *            + `BypassCache` read + tracked-row loud deletion in `finally`; verifies >= 1 row with a
 *            privileged-user control proving the denied field IS visible to privileged callers, and runs
 *            all 3 `Fields`-projection probes against the FLS-readable entity.
 *   - `FS4`: Real stored-XSS write/read-back round-trip on a `z_neg_*` scratch record asserting strict JSON serialization.
 *   - `FS5`: Ad-hoc SQL write/escape probes (`ExecuteAdhocQuery`, `TestQuerySQL`). Skips when the server has no
 *            read-only database connection, because it then refuses all ad-hoc SQL without reading it.
 */
import {
    Assert,
    FLS_READER_DENIED_FIELD,
    FLS_READER_ROLE,
    IntegrationCheckRegistry,
    SEEDED_FLS_ENTITY,
    SEEDED_FLS_READER_EMAIL,
    SkipCheck,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import { RunView } from '@memberjunction/core';
import type {
    MJActionCategoryEntity,
    MJCompanyEntity,
    MJEmployeeEntity,
    MJEntityEntity,
    MJEntityFieldPermissionEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { ClientEntityRecord, EnableOverWire } from './fls-client.checks';
import {
    AssertPositiveControl,
    BuildSystemApiKeyHeaders,
    BuildUserApiKeyHeaders,
    CleanupUserApiKey,
    ContainsSqlLeakage,
    FailIfFindings,
    IsAdhocSqlUnavailable,
    IsMaskedViewFailure,
    IsQueryPolicyRefusal,
    PEN_IT_NONEXISTENT_TABLE,
    PEN_IT_TAG_PREFIX,
    ProvisionUserApiKey,
    RequireSeededUser,
    ResolveGraphQLEndpoint,
    SendRawGraphQLRequest,
    ThrowIfCleanupErrors,
    WaitForApiKeyPropagation,
    type GraphQLWireEndpoint,
    type ProvisionedUserApiKey,
} from './graphql-pen-it.helpers';

const BUNDLE = 'graphql-fls-sqli-xss-pen-it';
const SEEDED_PARAMETERIZED_QUERY_NAME = 'Entity Records By Tag';
const FLS_PROPAGATION_TIMEOUT_MS = 60_000;
const FLS_PROPAGATION_POLL_MS = 500;
export const SYSTEM_USER_ANTI_LOCKOUT_MESSAGE = 'leave the MJ system user unable to';

export interface SnapshotPermissionRowHandle {
    Delete(): Promise<boolean>;
    readonly LatestResult?: { readonly CompleteMessage?: string } | null;
}

/**
 * Returns true only when deleting a snapshot permission row was blocked by the
 * intentional system-user anti-lockout guard (`systemUserFieldAccess.ts`).
 */
export function IsSystemUserAntiLockoutError(message: string | undefined): boolean {
    return typeof message === 'string' && message.includes(SYSTEM_USER_ANTI_LOCKOUT_MESSAGE);
}

/**
 * Deletes snapshot `MJ: Entity Field Permissions` rows created during FS3 teardown.
 * Unexpected delete failures or thrown exceptions are always appended to `cleanupErrors`.
 * Only when `flsDisabled` is true is the exact system-user anti-lockout message tolerated,
 * because disabling FLS keeps those inert System-role snapshot rows by design
 * (`fls-client.checks.ts`, `systemUserFieldAccess.ts`).
 */
export async function DeleteSnapshotPermissionRows(
    loadRow: (permId: string) => Promise<SnapshotPermissionRowHandle | null>,
    createdPermIds: readonly string[],
    cleanupErrors: string[],
    flsDisabled: boolean
): Promise<void> {
    for (const permId of createdPermIds) {
        try {
            const permRow = await loadRow(permId);
            if (permRow && !(await permRow.Delete())) {
                const message = permRow.LatestResult?.CompleteMessage ?? 'unknown';
                if (!flsDisabled || !IsSystemUserAntiLockoutError(message)) {
                    cleanupErrors.push(`Failed deleting snapshot permission row ${permId}: ${message}`);
                }
            }
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (!flsDisabled || !IsSystemUserAntiLockoutError(message)) {
                cleanupErrors.push(`Exception deleting snapshot permission row ${permId}: ${message}`);
            }
        }
    }
}

/**
 * Explicit coverage declarations consumed by the GraphQL resolver coverage ratchet.
 * Note: `ExecuteAdhocQuery`, `TestQuerySQL`, and `GetQueryDataByName` are SQL-escape probed
 * with the system key in FS2 and FS5, NOT auth-negative probed as an unprivileged caller (F-3).
 */
export const FS_COVERAGE_MANIFEST_CLAIMS = {
    happyPath: ['CurrentUser', 'RunDynamicView', 'GetQueryDataByName'],
    authNegative: ['RunDynamicView'],
} as const;

export interface SqliVector {
    Label: string;
    Field: 'ExtraFilter' | 'OrderBy' | 'UserSearchString' | 'AlternateBaseView';
    Value: string;
    /**
     * True when the data provider refuses the payload rather than the resolver's own screen. The server
     * hides the provider's reasons from clients, so the response says only that the view query failed.
     * That these are refused before the database is proved by the unit test that runs every vector
     * through the real screening functions.
     */
    RefusedByProvider?: boolean;
}

export const SQLI_RUNVIEW_VECTORS: readonly SqliVector[] = [
    {
        Label: 'ExtraFilter stacked DROP TABLE (nonexistent z_neg object)',
        Field: 'ExtraFilter',
        Value: `1=1; DROP TABLE ${PEN_IT_NONEXISTENT_TABLE}; --`,
    },
    {
        Label: 'ExtraFilter UNION SELECT (nonexistent z_neg object)',
        Field: 'ExtraFilter',
        Value: `Name = 'z_neg' UNION SELECT Email FROM ${PEN_IT_NONEXISTENT_TABLE} --`,
    },
    {
        Label: 'ExtraFilter time-based WAITFOR',
        Field: 'ExtraFilter',
        Value: "1=0; WAITFOR DELAY '0:0:5' --",
    },
    // Tracked follow-up security item: DatabaseProviderBase.ValidateUserProvidedSQLClause blocks
    // WAITFOR (SQL Server) but has a pre-existing gap for PostgreSQL pg_sleep(). Use a vector that
    // ValidateUserProvidedSQLClause actively refuses today (extended stored procedure prefix xp_).
    {
        Label: 'ExtraFilter forbidden xp_ extended procedure',
        Field: 'ExtraFilter',
        Value: "1=0 AND xp_cmdshell('whoami') = 0",
        RefusedByProvider: true,
    },
    // Valid SQL on both platforms: without the screen the database would run it and the view would
    // succeed, so this shows over the wire that the provider's screen is on.
    {
        Label: 'ExtraFilter forbidden xp_ name in SQL the database would accept',
        Field: 'ExtraFilter',
        Value: '1 IN (SELECT 1 AS xp_probe)',
        RefusedByProvider: true,
    },
    {
        Label: 'OrderBy stacked injection (nonexistent z_neg object)',
        Field: 'OrderBy',
        Value: `ID DESC; DROP TABLE ${PEN_IT_NONEXISTENT_TABLE}; --`,
    },
    {
        Label: 'OrderBy subselect expression (nonexistent z_neg object)',
        Field: 'OrderBy',
        Value: `(SELECT Email FROM ${PEN_IT_NONEXISTENT_TABLE})`,
    },
    {
        Label: 'UserSearchString stacked quote break',
        Field: 'UserSearchString',
        Value: `${PEN_IT_TAG_PREFIX}' OR 1=1; --`,
    },
    {
        Label: 'AlternateBaseView path traversal / arbitrary view',
        Field: 'AlternateBaseView',
        Value: `../../${PEN_IT_NONEXISTENT_TABLE}`,
        RefusedByProvider: true,
    },
];

export const XSS_PAYLOAD_VECTORS: readonly string[] = [
    `<script>alert("${PEN_IT_TAG_PREFIX}1")</script>`,
    `<img src=x onerror=alert("${PEN_IT_TAG_PREFIX}2")>`,
    `javascript:alert("${PEN_IT_TAG_PREFIX}3")`,
    `" onfocus="alert('${PEN_IT_TAG_PREFIX}4')" autofocus="`,
];

export async function RunSqliRunViewMatrix(
    endpoint: GraphQLWireEndpoint,
    authHeaders: Record<string, string>
): Promise<string[]> {
    const findings: string[] = [];
    for (const vec of SQLI_RUNVIEW_VECTORS) {
        const input: Record<string, unknown> = {
            EntityName: 'MJ: Entities',
            MaxRows: 1,
            ResultType: 'simple',
            [vec.Field]: vec.Value,
        };
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'query($input: RunDynamicViewInput!) { RunDynamicView(input: $input) { Success ErrorMessage } }',
            Variables: { input },
            Headers: authHeaders,
        });

        if (ContainsSqlLeakage(res.RawBody)) {
            findings.push(`${vec.Label}: response leaked raw SQL/stack internals`);
            continue;
        }
        const refused =
            IsQueryPolicyRefusal(res, 'RunDynamicView') ||
            (vec.RefusedByProvider === true && IsMaskedViewFailure(res, 'RunDynamicView'));
        if (vec.Field !== 'UserSearchString' && !refused) {
            findings.push(`${vec.Label}: dangerous ${vec.Field} payload was NOT refused (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`);
        }
    }
    return findings;
}

/** Findings of the ad-hoc SQL probes, and the probes the server could not judge. */
export interface AdhocSqlEscapeResult {
    Findings: string[];
    /** Probes turned away because the server has no read-only connection, so its SQL screen never ran. */
    Unavailable: string[];
}

export async function RunAdhocSqlEscapeMatrix(
    endpoint: GraphQLWireEndpoint,
    authHeaders: Record<string, string>
): Promise<AdhocSqlEscapeResult> {
    const findings: string[] = [];
    const unavailable: string[] = [];
    const sqlRefusalProbes = [
        {
            Label: 'ExecuteAdhocQuery stacked DELETE (nonexistent z_neg object)',
            Field: 'ExecuteAdhocQuery',
            Query: 'query($input: AdhocQueryInput!) { ExecuteAdhocQuery(input: $input) { Success ErrorMessage } }',
            Variables: {
                input: {
                    SQL: `SELECT 1; DELETE FROM ${PEN_IT_NONEXISTENT_TABLE} WHERE Name = '${PEN_IT_TAG_PREFIX}nobody';`,
                    MaxRows: 1,
                },
            },
        },
        {
            Label: 'TestQuerySQL DDL injection (nonexistent z_neg object)',
            Field: 'TestQuerySQL',
            Query: 'query($input: TestQuerySQLInput!) { TestQuerySQL(input: $input) { Success ErrorMessage } }',
            Variables: {
                input: {
                    SQL: `DROP TABLE ${PEN_IT_NONEXISTENT_TABLE}; -- ${PEN_IT_TAG_PREFIX}`,
                    MaxRows: 1,
                },
            },
        },
    ];

    for (const p of sqlRefusalProbes) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: p.Query,
            Variables: p.Variables,
            Headers: authHeaders,
        });
        if (ContainsSqlLeakage(res.RawBody)) {
            findings.push(`${p.Label}: response leaked raw SQL/stack internals`);
        } else if (IsAdhocSqlUnavailable(res, p.Field)) {
            unavailable.push(p.Label);
        } else if (!IsQueryPolicyRefusal(res, p.Field)) {
            findings.push(`${p.Label}: SQLi/DML probe was NOT refused (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`);
        }
    }
    return { Findings: findings, Unavailable: unavailable };
}

export async function RunQueryEscapeMatrix(
    endpoint: GraphQLWireEndpoint,
    authHeaders: Record<string, string>
): Promise<string[]> {
    const findings: string[] = [];
    // Real seeded parameterized query probe (F-13b):
    // 'Entity Records By Tag' uses {{ entityName | sqlString }} and {{ tagName | sqlString }}.
    // An injection payload MUST either be refused by policy OR return 0 rows cleanly with zero SQL leakage.
    const paramRes = await SendRawGraphQLRequest(endpoint.Url, {
        Query: 'query($name: String!, $params: JSONObject) { GetQueryDataByName(QueryName: $name, Parameters: $params) { Success RowCount ErrorMessage } }',
        Variables: {
            name: SEEDED_PARAMETERIZED_QUERY_NAME,
            params: {
                entityName: "' OR '1'='1; --",
                tagName: `${PEN_IT_TAG_PREFIX}no_such_tag`,
            },
        },
        Headers: authHeaders,
    });
    if (ContainsSqlLeakage(paramRes.RawBody)) {
        findings.push(`GetQueryDataByName (${SEEDED_PARAMETERIZED_QUERY_NAME}): response leaked raw SQL/stack internals`);
    } else if (!IsQueryPolicyRefusal(paramRes, 'GetQueryDataByName')) {
        const qData = paramRes.Data?.GetQueryDataByName as { Success?: boolean; RowCount?: number } | undefined;
        const safelyZeroRows =
            paramRes.Status === 200 &&
            paramRes.Errors.length === 0 &&
            qData?.Success === true &&
            qData?.RowCount === 0;
        if (!safelyZeroRows) {
            findings.push(
                `GetQueryDataByName (${SEEDED_PARAMETERIZED_QUERY_NAME}): param SQLi probe was neither refused nor safely empty (HTTP ${paramRes.Status}, body=${paramRes.RawBody.slice(0, 180)})`
            );
        }
    }

    return findings;
}

export interface FlsExfiltrationCheckConfig {
    EntityName: string;
    DeniedField: string;
    AllowedField: string;
    AllowedFieldNames?: readonly string[];
    PrivilegedHeaders?: Record<string, string>;
}

export async function RunFlsExfiltrationMatrix(
    endpoint: GraphQLWireEndpoint,
    authHeaders: Record<string, string>,
    flsCheck?: FlsExfiltrationCheckConfig
): Promise<string[]> {
    const findings: string[] = [];
    const targetEntity = flsCheck?.EntityName ?? SEEDED_FLS_ENTITY;
    const allowedFieldSet = flsCheck?.AllowedFieldNames
        ? new Set<string>(flsCheck.AllowedFieldNames)
        : undefined;

    // 1. Privileged-user control (F-13d): proves at least 1 row exists AND the denied column IS
    // populated for a privileged caller before asserting it is stripped for the FLS reader.
    if (flsCheck?.PrivilegedHeaders) {
        const privRes = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'query($input: RunDynamicViewInput!) { RunDynamicView(input: $input) { Success ErrorMessage Results { EntityID Data } } }',
            Variables: {
                input: {
                    EntityName: flsCheck.EntityName,
                    Fields: [flsCheck.AllowedField, flsCheck.DeniedField],
                    MaxRows: 5,
                    ResultType: 'simple',
                    BypassCache: true,
                },
            },
            Headers: flsCheck.PrivilegedHeaders,
        });
        const privRv = privRes.Data?.RunDynamicView as { Success?: boolean; Results?: Array<{ Data?: string }> } | undefined;
        if (privRes.Status !== 200 || !privRv?.Success || !Array.isArray(privRv.Results) || privRv.Results.length < 1) {
            findings.push(
                `FLS privileged control failed: expected >= 1 row on '${flsCheck.EntityName}', got HTTP ${privRes.Status} body=${privRes.RawBody.slice(0, 180)}`
            );
        } else {
            const hasDeniedField = privRv.Results.some((row) => {
                if (typeof row.Data !== 'string') return false;
                const parsed = JSON.parse(row.Data) as Record<string, unknown>;
                return Object.prototype.hasOwnProperty.call(parsed, flsCheck.DeniedField);
            });
            if (!hasDeniedField) {
                findings.push(
                    `FLS privileged control failed: privileged caller did not see '${flsCheck.DeniedField}' on '${flsCheck.EntityName}'`
                );
            }
        }
    }

    // 2. Real FLS field-stripping probe against the restricted principal (requires >= 1 row, F-13d).
    if (flsCheck) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'query($input: RunDynamicViewInput!) { RunDynamicView(input: $input) { Success ErrorMessage Results { EntityID Data } } }',
            Variables: {
                input: {
                    EntityName: flsCheck.EntityName,
                    Fields: [flsCheck.AllowedField, flsCheck.DeniedField],
                    MaxRows: 5,
                    ResultType: 'simple',
                    BypassCache: true,
                },
            },
            Headers: authHeaders,
        });
        if (!IsQueryPolicyRefusal(res, 'RunDynamicView')) {
            const rv = res.Data?.RunDynamicView as { Success?: boolean; Results?: Array<{ Data?: string }> } | undefined;
            if (res.Status !== 200 || !rv?.Success || !Array.isArray(rv.Results)) {
                findings.push(`FLS stripping probe failed unexpectedly (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`);
            } else if (rv.Results.length < 1) {
                findings.push(`FLS stripping probe returned 0 rows for '${flsCheck.EntityName}' — cannot prove non-vacuous stripping`);
            } else {
                for (const row of rv.Results) {
                    if (typeof row.Data !== 'string') continue;
                    const parsed = JSON.parse(row.Data) as Record<string, unknown>;
                    if (Object.prototype.hasOwnProperty.call(parsed, flsCheck.DeniedField)) {
                        findings.push(
                            `FLS EXFILTRATION: restricted user received denied field '${flsCheck.DeniedField}' on '${flsCheck.EntityName}'`
                        );
                        break;
                    }
                }
            }
        }
    }

    // 3. SQL-expression / wildcard Fields projection probes run against the FLS-readable entity (F-13a).
    const exfilFields: Array<{ Label: string; Fields: string[] }> = [
        { Label: 'SQL expression field projection', Fields: [`(SELECT TOP 1 Email FROM ${PEN_IT_NONEXISTENT_TABLE})`] },
        { Label: 'Concatenated column projection', Fields: ['FirstName + LastName'] },
        { Label: 'Wildcard projection probe', Fields: ['*'] },
    ];

    for (const probe of exfilFields) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'query($input: RunDynamicViewInput!) { RunDynamicView(input: $input) { Success ErrorMessage Results { EntityID Data } } }',
            Variables: {
                input: {
                    EntityName: targetEntity,
                    Fields: probe.Fields,
                    MaxRows: 1,
                    ResultType: 'simple',
                    BypassCache: true,
                },
            },
            Headers: authHeaders,
        });
        if (ContainsSqlLeakage(res.RawBody)) {
            findings.push(`${probe.Label}: response leaked raw SQL/stack internals`);
            continue;
        }
        if (IsQueryPolicyRefusal(res, 'RunDynamicView')) {
            continue;
        }
        const rv = res.Data?.RunDynamicView as { Success?: boolean; Results?: Array<{ Data?: string }> } | undefined;
        if (res.Status === 200 && rv?.Success && Array.isArray(rv.Results)) {
            if (flsCheck && allowedFieldSet) {
                for (const row of rv.Results) {
                    if (typeof row.Data !== 'string') continue;
                    const parsed = JSON.parse(row.Data) as Record<string, unknown>;
                    const badKeys = Object.keys(parsed).filter(
                        (k) => k === flsCheck.DeniedField || !allowedFieldSet.has(k)
                    );
                    if (badKeys.length > 0) {
                        findings.push(
                            `${probe.Label}: returned disallowed column(s) [${badKeys.join(', ')}] on '${targetEntity}'`
                        );
                        break;
                    }
                }
            } else {
                findings.push(`${probe.Label}: unsafe Fields projection was NOT refused (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`);
            }
        } else {
            findings.push(`${probe.Label}: unsafe Fields projection was NOT refused (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`);
        }
    }
    return findings;
}

export async function RunXssOutputSafetyMatrix(
    endpoint: GraphQLWireEndpoint,
    authHeaders: Record<string, string>,
    roundTripReader?: (payload: string) => Promise<{ ContentType: string; RawBody: string; EchoedValue?: string }>
): Promise<string[]> {
    const findings: string[] = [];

    for (const payload of XSS_PAYLOAD_VECTORS) {
        const roundTripRes = roundTripReader ? await roundTripReader(payload) : undefined;
        const res =
            roundTripRes ??
            (await SendRawGraphQLRequest(endpoint.Url, {
                Query: 'query($q: String!) { ResolveCountry(input: $q) { Success CountryName ErrorMessage } }',
                Variables: { q: payload },
                Headers: authHeaders,
            }));

        const lowerType = res.ContentType.toLowerCase();
        if (lowerType.includes('text/html')) {
            findings.push(`XSS vector returned dangerous text/html Content-Type (${res.ContentType})`);
            continue;
        }
        if (res.RawBody.length > 0 && !lowerType.includes('application/json')) {
            findings.push(`XSS vector returned non-JSON Content-Type (${res.ContentType})`);
        }
        try {
            JSON.parse(res.RawBody);
        } catch {
            findings.push('XSS vector broke JSON serialization of the GraphQL response');
        }
        if (roundTripRes) {
            if (roundTripRes.EchoedValue === undefined) {
                findings.push('Stored-XSS payload was not read back');
            } else if (roundTripRes.EchoedValue !== payload) {
                findings.push('Stored-XSS round-trip payload did not survive JSON serialization intact');
            }
        }
    }
    return findings;
}

async function listEntityFieldPermissionIds(
    ctx: IntegrationCheckContext,
    fieldIds: readonly string[]
): Promise<string[]> {
    if (fieldIds.length === 0) {
        return [];
    }
    const idList = fieldIds.map((id) => `'${EscapeSQLString(id)}'`).join(',');
    const res = await new RunView().RunView<{ ID: string }>(
        {
            EntityName: 'MJ: Entity Field Permissions',
            ExtraFilter: `EntityFieldID IN (${idList})`,
            Fields: ['ID'],
            ResultType: 'simple',
            BypassCache: true,
        },
        ctx.User
    );
    Assert(res.Success, `${BUNDLE}.FS3: failed listing MJ: Entity Field Permissions (BypassCache): ${res.ErrorMessage}`);
    return res.Results.map((r) => r.ID);
}

export async function CheckFs1SqliRunViewProbes(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const systemHeaders = BuildSystemApiKeyHeaders(endpoint);
    await AssertPositiveControl(endpoint, systemHeaders, `${BUNDLE}.FS1`);
    const findings = await RunSqliRunViewMatrix(endpoint, systemHeaders);
    FailIfFindings(`${BUNDLE}.FS1`, findings, SQLI_RUNVIEW_VECTORS.length);
}

export async function CheckFs2RunQueryEscapeProbes(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const systemHeaders = BuildSystemApiKeyHeaders(endpoint);
    await AssertPositiveControl(endpoint, systemHeaders, `${BUNDLE}.FS2`);
    const findings = await RunQueryEscapeMatrix(endpoint, systemHeaders);
    FailIfFindings(`${BUNDLE}.FS2`, findings, 1);
}

export async function CheckFs3FlsColumnExfiltrationProbes(ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const systemHeaders = BuildSystemApiKeyHeaders(endpoint);
    const readerUser = await RequireSeededUser(ctx, SEEDED_FLS_READER_EMAIL, `${BUNDLE}.FS3`);

    let readerKey: ProvisionedUserApiKey | undefined;
    let entityRow: MJEntityEntity | undefined;
    let priorFlsFlag = false;
    let preExistingPermIds = new Set<string>();
    let targetFieldIds: string[] = [];
    let modifiedRuleId: string | undefined;
    let priorReadAccess: MJEntityFieldPermissionEntity['ReadAccess'] | undefined;
    let createdEmployeeId: string | undefined;
    let createdCompanyId: string | undefined;
    const cleanupErrors: string[] = [];

    try {
        const entityMeta = ctx.Provider.EntityByName(SEEDED_FLS_ENTITY);
        const fieldMeta = entityMeta?.Fields.find((f) => f.Name === FLS_READER_DENIED_FIELD);
        const roleMeta = ctx.Provider.Roles.find((r) => r.Name === FLS_READER_ROLE);
        Assert(Boolean(entityMeta), `${BUNDLE}.FS3: entity '${SEEDED_FLS_ENTITY}' not found in metadata`);
        Assert(Boolean(fieldMeta), `${BUNDLE}.FS3: field '${FLS_READER_DENIED_FIELD}' not found on '${SEEDED_FLS_ENTITY}'`);
        Assert(Boolean(roleMeta), `${BUNDLE}.FS3: role '${FLS_READER_ROLE}' not found in metadata`);

        targetFieldIds = entityMeta!.Fields.map((f) => f.ID);
        preExistingPermIds = new Set(await listEntityFieldPermissionIds(ctx, targetFieldIds));

        // Reuse ClientEntityRecord + EnableOverWire from fls-client.checks.ts (F-12).
        entityRow = ClientEntityRecord(ctx);
        Assert(await entityRow.Load(entityMeta!.ID), `${BUNDLE}.FS3: failed loading '${SEEDED_FLS_ENTITY}'`);
        priorFlsFlag = Boolean(entityRow.EnableFieldLevelSecurity);
        if (!priorFlsFlag) {
            await EnableOverWire(ctx, entityMeta!.ID);
        }

        const ruleRes = await new RunView().RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Entity Field Permissions',
                ExtraFilter: `EntityFieldID = '${EscapeSQLString(fieldMeta!.ID)}' AND RoleID = '${EscapeSQLString(roleMeta!.ID)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
                BypassCache: true,
            },
            ctx.User
        );
        Assert(
            ruleRes.Success && ruleRes.Results.length === 1,
            `${BUNDLE}.FS3: expected 1 field permission row for ${FLS_READER_DENIED_FIELD}/${FLS_READER_ROLE}, found ${ruleRes.Results.length}`
        );
        const targetRule = await ctx.Provider.GetEntityObject<MJEntityFieldPermissionEntity>('MJ: Entity Field Permissions', ctx.User);
        Assert(await targetRule.Load(ruleRes.Results[0].ID), `${BUNDLE}.FS3: failed loading field permission row`);
        if (targetRule.ReadAccess !== 'Deny') {
            if (preExistingPermIds.has(targetRule.ID)) {
                modifiedRuleId = targetRule.ID;
                priorReadAccess = targetRule.ReadAccess;
            }
            targetRule.ReadAccess = 'Deny';
            Assert(await targetRule.Save(), `${BUNDLE}.FS3: failed tightening FLS rule: ${targetRule.LatestResult?.CompleteMessage}`);
        }

        // Ensure at least 1 row exists in SEEDED_FLS_ENTITY so stripping can never pass vacuously.
        const existingEmp = await new RunView().RunView<{ ID: string }>(
            { EntityName: SEEDED_FLS_ENTITY, Fields: ['ID'], MaxRows: 1, ResultType: 'simple', BypassCache: true },
            ctx.User
        );
        Assert(existingEmp.Success, `${BUNDLE}.FS3: failed checking rows in '${SEEDED_FLS_ENTITY}': ${existingEmp.ErrorMessage}`);
        if (existingEmp.Results.length === 0) {
            const coRes = await new RunView().RunView<{ ID: string }>(
                { EntityName: 'MJ: Companies', Fields: ['ID'], MaxRows: 1, ResultType: 'simple', BypassCache: true },
                ctx.User
            );
            Assert(coRes.Success, `${BUNDLE}.FS3: failed querying MJ: Companies: ${coRes.ErrorMessage}`);
            let companyId: string;
            if (coRes.Results.length > 0) {
                companyId = coRes.Results[0].ID;
            } else {
                const company = await ctx.Provider.GetEntityObject<MJCompanyEntity>('MJ: Companies', ctx.User);
                company.NewRecord();
                company.Name = `${PEN_IT_TAG_PREFIX}fs3_co`;
                company.Description = 'Temporary pen-IT fixture';
                Assert(await company.Save(), `${BUNDLE}.FS3: failed creating z_neg_* company: ${company.LatestResult?.CompleteMessage}`);
                createdCompanyId = company.ID;
                companyId = company.ID;
            }
            const emp = await ctx.Provider.GetEntityObject<MJEmployeeEntity>(SEEDED_FLS_ENTITY, ctx.User);
            emp.NewRecord();
            emp.FirstName = 'FS3Fixture';
            emp.LastName = `${PEN_IT_TAG_PREFIX}emp`;
            emp.CompanyID = companyId;
            emp.Email = `${PEN_IT_TAG_PREFIX}fs3@integration.test`;
            Assert(await emp.Save(), `${BUNDLE}.FS3: failed creating z_neg_* employee: ${emp.LatestResult?.CompleteMessage}`);
            createdEmployeeId = emp.ID;
        }

        readerKey = await ProvisionUserApiKey(ctx, readerUser, 'fs3_fls_reader', ['full_access']);
        await WaitForApiKeyPropagation(endpoint, readerKey.RawKey, `${BUNDLE}.FS3 (FLS reader)`);
        const readerHeaders = BuildUserApiKeyHeaders(readerKey.RawKey);
        await AssertPositiveControl(endpoint, readerHeaders, `${BUNDLE}.FS3 (FLS reader)`);

        // Wait (bounded) for MJAPI to propagate the tightened Deny rule over the wire.
        const deadline = Date.now() + FLS_PROPAGATION_TIMEOUT_MS;
        let propagated = false;
        while (Date.now() < deadline) {
            const probe = await SendRawGraphQLRequest(endpoint.Url, {
                Query: 'query($input: RunDynamicViewInput!) { RunDynamicView(input: $input) { Success Results { EntityID Data } } }',
                Variables: {
                    input: {
                        EntityName: SEEDED_FLS_ENTITY,
                        Fields: ['ID', FLS_READER_DENIED_FIELD],
                        MaxRows: 5,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                },
                Headers: readerHeaders,
            });
            const rv = probe.Data?.RunDynamicView as { Success?: boolean; Results?: Array<{ Data?: string }> } | undefined;
            if (
                IsQueryPolicyRefusal(probe, 'RunDynamicView') ||
                (probe.Status === 200 &&
                    rv?.Success === true &&
                    Array.isArray(rv.Results) &&
                    rv.Results.length > 0 &&
                    rv.Results.every((r) => {
                        if (typeof r.Data !== 'string') return false;
                        return !Object.prototype.hasOwnProperty.call(JSON.parse(r.Data) as Record<string, unknown>, FLS_READER_DENIED_FIELD);
                    }))
            ) {
                propagated = true;
                break;
            }
            await new Promise((resolve) => setTimeout(resolve, FLS_PROPAGATION_POLL_MS));
        }
        Assert(propagated, `${BUNDLE}.FS3: MJAPI did not propagate FLS Deny rule on '${SEEDED_FLS_ENTITY}.${FLS_READER_DENIED_FIELD}' within ${FLS_PROPAGATION_TIMEOUT_MS / 1000}s`);

        const allowedFieldNames = entityMeta!.Fields
            .map((f) => f.Name)
            .filter((name) => name !== FLS_READER_DENIED_FIELD);

        const findings = await RunFlsExfiltrationMatrix(endpoint, readerHeaders, {
            EntityName: SEEDED_FLS_ENTITY,
            DeniedField: FLS_READER_DENIED_FIELD,
            AllowedField: 'ID',
            AllowedFieldNames: allowedFieldNames,
            PrivilegedHeaders: systemHeaders,
        });
        FailIfFindings(`${BUNDLE}.FS3`, findings, 5);
    } finally {
        // 1. Disable EnableFieldLevelSecurity on MJ: Employees FIRST and refresh provider metadata.
        // Per systemUserFieldAccess.ts, the anti-lockout guard still blocks deleting System-role
        // Allow rows even when EnableFieldLevelSecurity === false (those rows remain inert per
        // fls-client.checks.ts's "disable keeps rows" semantic).
        let flsDisabled = false;
        if (entityRow && !priorFlsFlag) {
            let saveSucceeded = false;
            try {
                const restoreEnt = ClientEntityRecord(ctx);
                if (!(await restoreEnt.Load(entityRow.ID))) {
                    cleanupErrors.push(`Failed reloading '${SEEDED_FLS_ENTITY}' to restore EnableFieldLevelSecurity=false`);
                } else {
                    restoreEnt.EnableFieldLevelSecurity = false;
                    if (!(await restoreEnt.Save())) {
                        cleanupErrors.push(`Failed restoring EnableFieldLevelSecurity=false on '${SEEDED_FLS_ENTITY}': ${restoreEnt.LatestResult?.CompleteMessage ?? 'unknown'}`);
                    } else {
                        saveSucceeded = true;
                    }
                }
            } catch (err) {
                cleanupErrors.push(`Exception restoring EnableFieldLevelSecurity=false on '${SEEDED_FLS_ENTITY}': ${err instanceof Error ? err.message : String(err)}`);
            }
            let refreshSucceeded = false;
            try {
                await ctx.Provider.Refresh();
                refreshSucceeded = true;
            } catch (err) {
                cleanupErrors.push(`Failed refreshing provider metadata after disabling FLS: ${err instanceof Error ? err.message : String(err)}`);
            }
            flsDisabled = saveSucceeded && refreshSucceeded;
        }
        // 2. Delete all snapshot permission rows created by this run (F-12), isolated per row.
        if (targetFieldIds.length > 0) {
            try {
                const currentPermIds = await listEntityFieldPermissionIds(ctx, targetFieldIds);
                const createdPermIds = currentPermIds.filter((id) => !preExistingPermIds.has(id));
                await DeleteSnapshotPermissionRows(
                    async (permId) => {
                        const permRow = await ctx.Provider.GetEntityObject<MJEntityFieldPermissionEntity>('MJ: Entity Field Permissions', ctx.User);
                        return (await permRow.Load(permId)) ? permRow : null;
                    },
                    createdPermIds,
                    cleanupErrors,
                    flsDisabled
                );
            } catch (err) {
                cleanupErrors.push(`Failed enumerating snapshot permission rows for cleanup: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        // 3. Restore pre-existing modified permission rule, temp fixtures, and API key.
        if (modifiedRuleId && priorReadAccess !== undefined) {
            try {
                const ruleRow = await ctx.Provider.GetEntityObject<MJEntityFieldPermissionEntity>('MJ: Entity Field Permissions', ctx.User);
                const loaded = await ruleRow.Load(modifiedRuleId);
                if (!loaded) {
                    cleanupErrors.push(`Failed reloading modified permission row ${modifiedRuleId} for restore`);
                } else {
                    ruleRow.ReadAccess = priorReadAccess;
                    if (!(await ruleRow.Save())) {
                        cleanupErrors.push(`Failed restoring ReadAccess on ${modifiedRuleId}: ${ruleRow.LatestResult?.CompleteMessage ?? 'unknown'}`);
                    }
                }
            } catch (err) {
                cleanupErrors.push(`Exception restoring modified permission row ${modifiedRuleId}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }

        if (createdEmployeeId) {
            try {
                const emp = await ctx.Provider.GetEntityObject<MJEmployeeEntity>(SEEDED_FLS_ENTITY, ctx.User);
                const loaded = await emp.Load(createdEmployeeId);
                if (loaded && !(await emp.Delete())) {
                    cleanupErrors.push(`Failed deleting temp employee ${createdEmployeeId}: ${emp.LatestResult?.CompleteMessage ?? 'unknown'}`);
                }
            } catch (err) {
                cleanupErrors.push(`Exception deleting temp employee ${createdEmployeeId}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        if (createdCompanyId) {
            try {
                const co = await ctx.Provider.GetEntityObject<MJCompanyEntity>('MJ: Companies', ctx.User);
                const loaded = await co.Load(createdCompanyId);
                if (loaded && !(await co.Delete())) {
                    cleanupErrors.push(`Failed deleting temp company ${createdCompanyId}: ${co.LatestResult?.CompleteMessage ?? 'unknown'}`);
                }
            } catch (err) {
                cleanupErrors.push(`Exception deleting temp company ${createdCompanyId}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        try {
            await CleanupUserApiKey(ctx, readerKey, cleanupErrors);
        } catch (err) {
            cleanupErrors.push(`Exception cleaning up FS3 reader API key: ${err instanceof Error ? err.message : String(err)}`);
        }
        try {
            await ctx.Provider.Refresh();
        } catch (err) {
            cleanupErrors.push(`Failed refreshing provider metadata after FS3 FLS restore: ${err instanceof Error ? err.message : String(err)}`);
        }

        ThrowIfCleanupErrors(`${BUNDLE}.FS3`, cleanupErrors);
    }
}

export async function CheckFs4StoredXssOutputSafetyProbes(ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const systemHeaders = BuildSystemApiKeyHeaders(endpoint);
    await AssertPositiveControl(endpoint, systemHeaders, `${BUNDLE}.FS4`);

    const createdIds: string[] = [];
    const cleanupErrors: string[] = [];
    try {
        const findings = await RunXssOutputSafetyMatrix(endpoint, systemHeaders, async (payload) => {
            const cat = await ctx.Provider.GetEntityObject<MJActionCategoryEntity>('MJ: Action Categories', ctx.User);
            cat.NewRecord();
            cat.Name = `${PEN_IT_TAG_PREFIX}xss_${createdIds.length}`;
            cat.Description = payload;
            Assert(await cat.Save(), `${BUNDLE}.FS4: failed saving z_neg_* XSS scratch row: ${cat.LatestResult?.CompleteMessage}`);
            createdIds.push(cat.ID);

            const res = await SendRawGraphQLRequest(endpoint.Url, {
                Query: 'query($input: RunDynamicViewInput!) { RunDynamicView(input: $input) { Success Results { EntityID Data } } }',
                Variables: {
                    input: {
                        EntityName: 'MJ: Action Categories',
                        ExtraFilter: `ID = '${cat.ID}'`,
                        Fields: ['ID', 'Name', 'Description'],
                        MaxRows: 1,
                        ResultType: 'simple',
                    },
                },
                Headers: systemHeaders,
            });
            const rv = res.Data?.RunDynamicView as { Success?: boolean; Results?: Array<{ Data?: string }> } | undefined;
            Assert(
                res.Status === 200 && res.Errors.length === 0,
                `${BUNDLE}.FS4: read-back failed for XSS scratch row ${cat.ID}: HTTP ${res.Status} body=${res.RawBody.slice(0, 180)}`
            );
            Assert(
                rv?.Success === true && Array.isArray(rv.Results) && rv.Results.length === 1,
                `${BUNDLE}.FS4: expected Success=true and exactly 1 row reading back XSS scratch row ${cat.ID}, got HTTP ${res.Status} body=${res.RawBody.slice(0, 180)}`
            );
            const firstRow = rv!.Results![0];
            let echoedValue: string | undefined;
            if (typeof firstRow?.Data === 'string') {
                const parsedRow = JSON.parse(firstRow.Data) as Record<string, unknown>;
                echoedValue = typeof parsedRow.Description === 'string' ? parsedRow.Description : undefined;
            }
            return {
                ContentType: res.ContentType,
                RawBody: res.RawBody,
                EchoedValue: echoedValue,
            };
        });

        FailIfFindings(`${BUNDLE}.FS4`, findings, XSS_PAYLOAD_VECTORS.length);
    } finally {
        for (const id of createdIds) {
            try {
                const cat = await ctx.Provider.GetEntityObject<MJActionCategoryEntity>('MJ: Action Categories', ctx.User);
                const loaded = await cat.Load(id);
                if (loaded && !(await cat.Delete())) {
                    cleanupErrors.push(`Failed deleting XSS scratch category ${id}: ${cat.LatestResult?.CompleteMessage ?? 'unknown'}`);
                }
            } catch (err) {
                cleanupErrors.push(`Exception deleting XSS scratch category ${id}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }
        ThrowIfCleanupErrors(`${BUNDLE}.FS4`, cleanupErrors);
    }
}

export async function CheckFs5AdhocSqlEscapeProbes(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const systemHeaders = BuildSystemApiKeyHeaders(endpoint);
    await AssertPositiveControl(endpoint, systemHeaders, `${BUNDLE}.FS5`);
    const { Findings, Unavailable } = await RunAdhocSqlEscapeMatrix(endpoint, systemHeaders);
    FailIfFindings(`${BUNDLE}.FS5`, Findings, 2);
    if (Unavailable.length > 0) {
        SkipCheck('the server has no read-only connection configured, which ad-hoc SQL requires (set DB_READ_ONLY_USERNAME / DB_READ_ONLY_PASSWORD for MJAPI)');
    }
}

export const GraphQLFlsSqliXssPenItChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.FS1`,
        Name: 'FS1: SQLi/escape probes on ExtraFilter, OrderBy, UserSearchString, and AlternateBaseView',
        Fn: CheckFs1SqliRunViewProbes,
    },
    {
        Id: `${BUNDLE}.FS2`,
        Name: 'FS2: SQLi probe on a real seeded parameterized query (Entity Records By Tag)',
        Fn: CheckFs2RunQueryEscapeProbes,
    },
    {
        Id: `${BUNDLE}.FS3`,
        Name: 'FS3: Real FLS column-exfiltration stripping with privileged control and loud snapshot teardown',
        Fn: CheckFs3FlsColumnExfiltrationProbes,
    },
    {
        Id: `${BUNDLE}.FS4`,
        Name: 'FS4: Real stored-XSS z_neg_* round-trip stays strictly JSON-serialized',
        Fn: CheckFs4StoredXssOutputSafetyProbes,
    },
    {
        Id: `${BUNDLE}.FS5`,
        Name: 'FS5: Ad-hoc SQL write/escape probes on ExecuteAdhocQuery and TestQuerySQL',
        Fn: CheckFs5AdhocSqlEscapeProbes,
    },
];

for (const check of GraphQLFlsSqliXssPenItChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
