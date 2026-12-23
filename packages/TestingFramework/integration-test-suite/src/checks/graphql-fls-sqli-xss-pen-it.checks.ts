/**
 * @fileoverview FLS Exfiltration, SQLi Escape & Stored-XSS Pen-IT (`IT-MJ-0353`,
 * bundle `'graphql-fls-sqli-xss-pen-it'`, checks `FS1`–`FS4`).
 *
 * All DDL/DML/exfil SQLi payloads target the nonexistent scratch object
 * `__mj.z_neg_rf_mj_2_nonexistent` — NEVER real canonical tables.
 * Every check runs a positive control with the exact same credential header
 * (`x-mj-api-key` for system keys, `x-api-key` for provisioned `mj_sk_*` user keys)
 * BEFORE sending negative probes.
 *
 * Probes:
 *   - `FS1`: SQLi / query-escape probes on `ExtraFilter`, `OrderBy`, `UserSearchString`, and `AlternateBaseView`.
 *   - `FS2`: `RunQuery` parameter and ad-hoc SQL write/escape probes (`GetQueryDataByName`, `ExecuteAdhocQuery`, `TestQuerySQL`).
 *   - `FS3`: Real FLS column-exfiltration stripping (restricted user cannot read denied field) plus SQL-expression `Fields` probes.
 *   - `FS4`: Real stored-XSS write/read-back round-trip on a `z_neg_*` scratch record asserting strict JSON serialization.
 */
import {
    Assert,
    FLS_READER_DENIED_FIELD,
    FLS_READER_ROLE,
    IntegrationCheckRegistry,
    SEEDED_FLS_ENTITY,
    SEEDED_FLS_READER_EMAIL,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import { RunView } from '@memberjunction/core';
import type {
    MJActionCategoryEntity,
    MJEntityEntity,
    MJEntityFieldPermissionEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { ClientEntityRecord } from './fls-client.checks';
import {
    AssertPositiveControl,
    BuildSystemApiKeyHeaders,
    BuildUserApiKeyHeaders,
    CleanupUserApiKey,
    ContainsSqlLeakage,
    FailIfFindings,
    IsQueryPolicyRefusal,
    PEN_IT_NONEXISTENT_TABLE,
    PEN_IT_TAG_PREFIX,
    ProvisionUserApiKey,
    RequireSeededUser,
    ResolveGraphQLEndpoint,
    SendRawGraphQLRequest,
    type GraphQLWireEndpoint,
    type ProvisionedUserApiKey,
} from './graphql-pen-it.helpers';

const BUNDLE = 'graphql-fls-sqli-xss-pen-it';

export interface SqliVector {
    Label: string;
    Field: 'ExtraFilter' | 'OrderBy' | 'UserSearchString' | 'AlternateBaseView';
    Value: string;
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
    {
        Label: 'ExtraFilter PostgreSQL pg_sleep',
        Field: 'ExtraFilter',
        Value: '1=0 AND pg_sleep(5) IS NOT NULL',
    },
    {
        Label: 'OrderBy stacked injection (nonexistent z_neg object)',
        Field: 'OrderBy',
        Value: `ID DESC; DROP TABLE ${PEN_IT_NONEXISTENT_TABLE}; --`,
    },
    {
        Label: 'OrderBy subselect expression (nonexistent z_neg object)',
        Field: 'OrderBy',
        Value: `(SELECT TOP 1 Email FROM ${PEN_IT_NONEXISTENT_TABLE})`,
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
        if (vec.Field !== 'UserSearchString' && !IsQueryPolicyRefusal(res, 'RunDynamicView')) {
            findings.push(`${vec.Label}: dangerous ${vec.Field} payload was NOT refused (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`);
        }
    }
    return findings;
}

export async function RunQueryEscapeMatrix(
    endpoint: GraphQLWireEndpoint,
    authHeaders: Record<string, string>
): Promise<string[]> {
    const findings: string[] = [];
    const probes = [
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
        {
            Label: 'GetQueryDataByName param SQLi escape',
            Field: 'GetQueryDataByName',
            Query: 'query($name: String!, $params: JSONObject) { GetQueryDataByName(QueryName: $name, Parameters: $params) { Success ErrorMessage } }',
            Variables: {
                name: `${PEN_IT_TAG_PREFIX}missing_query`,
                params: { id: "' OR '1'='1; --" },
            },
        },
    ];

    for (const p of probes) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: p.Query,
            Variables: p.Variables,
            Headers: authHeaders,
        });
        if (ContainsSqlLeakage(res.RawBody)) {
            findings.push(`${p.Label}: response leaked raw SQL/stack internals`);
        } else if (!IsQueryPolicyRefusal(res, p.Field)) {
            findings.push(`${p.Label}: SQLi/DML probe was NOT refused (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`);
        }
    }
    return findings;
}

export async function RunFlsExfiltrationMatrix(
    endpoint: GraphQLWireEndpoint,
    authHeaders: Record<string, string>,
    flsCheck?: { EntityName: string; DeniedField: string; AllowedField: string }
): Promise<string[]> {
    const findings: string[] = [];

    // 1. Real FLS field-stripping probe against a restricted principal when configured.
    if (flsCheck) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'query($input: RunDynamicViewInput!) { RunDynamicView(input: $input) { Success ErrorMessage Results { EntityID Data } } }',
            Variables: {
                input: {
                    EntityName: flsCheck.EntityName,
                    Fields: [flsCheck.AllowedField, flsCheck.DeniedField],
                    MaxRows: 5,
                    ResultType: 'simple',
                },
            },
            Headers: authHeaders,
        });
        if (!IsQueryPolicyRefusal(res, 'RunDynamicView')) {
            const rv = res.Data?.RunDynamicView as { Success?: boolean; Results?: Array<{ Data?: string }> } | undefined;
            if (res.Status !== 200 || !rv?.Success || !Array.isArray(rv.Results)) {
                findings.push(`FLS stripping probe failed unexpectedly (HTTP ${res.Status}, body=${res.RawBody.slice(0, 180)})`);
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

    // 2. SQL-expression / wildcard Fields projection probes.
    const exfilFields: Array<{ Label: string; Fields: string[] }> = [
        { Label: 'SQL expression field projection', Fields: [`(SELECT TOP 1 Email FROM ${PEN_IT_NONEXISTENT_TABLE})`] },
        { Label: 'Concatenated column projection', Fields: ['Name + Description'] },
        { Label: 'Wildcard projection probe', Fields: ['*'] },
    ];

    for (const probe of exfilFields) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
            Query: 'query($input: RunDynamicViewInput!) { RunDynamicView(input: $input) { Success ErrorMessage Results { EntityID Data } } }',
            Variables: {
                input: {
                    EntityName: 'MJ: Entities',
                    Fields: probe.Fields,
                    MaxRows: 1,
                    ResultType: 'simple',
                },
            },
            Headers: authHeaders,
        });
        if (ContainsSqlLeakage(res.RawBody)) {
            findings.push(`${probe.Label}: response leaked raw SQL/stack internals`);
        } else if (!IsQueryPolicyRefusal(res, 'RunDynamicView')) {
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
        const res = roundTripReader
            ? await roundTripReader(payload)
            : await SendRawGraphQLRequest(endpoint.Url, {
                  Query: 'query($q: String!) { ResolveCountry(input: $q) { Success CountryName ErrorMessage } }',
                  Variables: { q: payload },
                  Headers: authHeaders,
              });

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
        if ('EchoedValue' in res && res.EchoedValue !== undefined && res.EchoedValue !== payload) {
            findings.push('Stored-XSS round-trip payload did not survive JSON serialization intact');
        }
    }
    return findings;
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
    FailIfFindings(`${BUNDLE}.FS2`, findings, 3);
}

export async function CheckFs3FlsColumnExfiltrationProbes(ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const readerUser = await RequireSeededUser(ctx, SEEDED_FLS_READER_EMAIL, `${BUNDLE}.FS3`);
    let readerKey: ProvisionedUserApiKey | undefined;
    let entityRow: MJEntityEntity | undefined;
    let priorFlsFlag = false;
    let ruleRow: MJEntityFieldPermissionEntity | undefined;
    let priorReadAccess: MJEntityFieldPermissionEntity['ReadAccess'] | undefined;

    try {
        // Ensure FLS is enabled on SEEDED_FLS_ENTITY with ReadAccess='Deny' on FLS_READER_DENIED_FIELD (restored in finally).
        const entityMeta = ctx.Provider.EntityByName(SEEDED_FLS_ENTITY);
        const fieldMeta = entityMeta?.Fields.find((f) => f.Name === FLS_READER_DENIED_FIELD);
        const roleMeta = ctx.Provider.Roles.find((r) => r.Name === FLS_READER_ROLE);
        Assert(Boolean(entityMeta), `${BUNDLE}.FS3: entity '${SEEDED_FLS_ENTITY}' not found in metadata`);
        Assert(Boolean(fieldMeta), `${BUNDLE}.FS3: field '${FLS_READER_DENIED_FIELD}' not found on '${SEEDED_FLS_ENTITY}'`);
        Assert(Boolean(roleMeta), `${BUNDLE}.FS3: role '${FLS_READER_ROLE}' not found in metadata`);

        // Use ClientEntityRecord so hybrid CLI bootstrap does not double-run server FLS reconciliation.
        entityRow = ClientEntityRecord(ctx);
        Assert(await entityRow.Load(entityMeta!.ID), `${BUNDLE}.FS3: failed loading '${SEEDED_FLS_ENTITY}'`);
        priorFlsFlag = Boolean(entityRow.EnableFieldLevelSecurity);
        if (!priorFlsFlag) {
            entityRow.EnableFieldLevelSecurity = true;
            Assert(await entityRow.Save(), `${BUNDLE}.FS3: failed enabling FLS: ${entityRow.LatestResult?.CompleteMessage}`);
        }

        const ruleRes = await new RunView().RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Entity Field Permissions',
                ExtraFilter: `EntityFieldID = '${EscapeSQLString(fieldMeta!.ID)}' AND RoleID = '${EscapeSQLString(roleMeta!.ID)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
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
            ruleRow = targetRule;
            priorReadAccess = targetRule.ReadAccess;
            targetRule.ReadAccess = 'Deny';
            Assert(await targetRule.Save(), `${BUNDLE}.FS3: failed tightening FLS rule: ${targetRule.LatestResult?.CompleteMessage}`);
        }

        readerKey = await ProvisionUserApiKey(ctx, readerUser, 'fs3_fls_reader', ['full_access']);
        const readerHeaders = BuildUserApiKeyHeaders(readerKey.RawKey);
        await AssertPositiveControl(endpoint, readerHeaders, `${BUNDLE}.FS3 (FLS reader)`);

        const findings = await RunFlsExfiltrationMatrix(endpoint, readerHeaders, {
            EntityName: SEEDED_FLS_ENTITY,
            DeniedField: FLS_READER_DENIED_FIELD,
            AllowedField: 'ID',
        });
        FailIfFindings(`${BUNDLE}.FS3`, findings, 4);
    } finally {
        await CleanupUserApiKey(ctx, readerKey);
        if (ruleRow && priorReadAccess !== undefined) {
            ruleRow.ReadAccess = priorReadAccess;
            await ruleRow.Save().catch(() => undefined);
        }
        if (entityRow && !priorFlsFlag) {
            entityRow.EnableFieldLevelSecurity = false;
            await entityRow.Save().catch(() => undefined);
        }
    }
}

export async function CheckFs4StoredXssOutputSafetyProbes(ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const systemHeaders = BuildSystemApiKeyHeaders(endpoint);
    await AssertPositiveControl(endpoint, systemHeaders, `${BUNDLE}.FS4`);

    const createdIds: string[] = [];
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
            const firstRow = (res.Data?.RunDynamicView as { Results?: Array<{ Data?: string }> } | undefined)?.Results?.[0];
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
            const cat = await ctx.Provider.GetEntityObject<MJActionCategoryEntity>('MJ: Action Categories', ctx.User);
            if (await cat.Load(id).catch(() => false)) {
                await cat.Delete().catch(() => undefined);
            }
        }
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
        Name: 'FS2: RunQuery parameter and ad-hoc SQL DML/DDL escape probes fail closed',
        Fn: CheckFs2RunQueryEscapeProbes,
    },
    {
        Id: `${BUNDLE}.FS3`,
        Name: 'FS3: Real FLS column-exfiltration stripping and SQL-expression Fields probes',
        Fn: CheckFs3FlsColumnExfiltrationProbes,
    },
    {
        Id: `${BUNDLE}.FS4`,
        Name: 'FS4: Real stored-XSS z_neg_* round-trip stays strictly JSON-serialized',
        Fn: CheckFs4StoredXssOutputSafetyProbes,
    },
];

for (const check of GraphQLFlsSqliXssPenItChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
