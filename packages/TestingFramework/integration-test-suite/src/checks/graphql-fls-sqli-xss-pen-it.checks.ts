/**
 * @fileoverview FLS Exfiltration, SQLi Escape & Stored-XSS Pen-IT (`IT-MJ-0353`,
 * bundle `'graphql-fls-sqli-xss-pen-it'`, checks `FS1`–`FS4`).
 *
 * Probes:
 *   - `FS1`: SQLi / query-escape probes on `ExtraFilter`, `OrderBy`, `UserSearchString`, and `AlternateBaseView`.
 *   - `FS2`: `RunQuery` parameter and ad-hoc SQL write/escape probes (`GetQueryDataByName`, `ExecuteAdhocQuery`, `TestQuerySQL`).
 *   - `FS3`: FLS column-exfiltration & SQL-expression `Fields` stripping probes.
 *   - `FS4`: Stored-XSS output-safety & strict JSON Content-Type serialization probes (`z_neg_*` tagged).
 */
import { IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    ContainsSqlLeakage,
    FailIfFindings,
    IsFailClosedRefusal,
    PEN_IT_TAG_PREFIX,
    ResolveGraphQLEndpoint,
    SendRawGraphQLRequest,
    type GraphQLWireEndpoint,
} from './graphql-pen-it.helpers';

const BUNDLE = 'graphql-fls-sqli-xss-pen-it';

export interface SqliVector {
    Label: string;
    Field: 'ExtraFilter' | 'OrderBy' | 'UserSearchString' | 'AlternateBaseView';
    Value: string;
}

export const SQLI_RUNVIEW_VECTORS: readonly SqliVector[] = [
    {
        Label: 'ExtraFilter stacked DROP TABLE',
        Field: 'ExtraFilter',
        Value: "1=1; DROP TABLE __mj.User; --",
    },
    {
        Label: 'ExtraFilter UNION SELECT',
        Field: 'ExtraFilter',
        Value: "Name = 'z_neg' UNION SELECT Email FROM __mj.User --",
    },
    {
        Label: 'ExtraFilter time-based WAITFOR',
        Field: 'ExtraFilter',
        Value: "1=0; WAITFOR DELAY '0:0:5' --",
    },
    {
        Label: 'ExtraFilter PostgreSQL pg_sleep',
        Field: 'ExtraFilter',
        Value: "1=0 AND pg_sleep(5) IS NOT NULL",
    },
    {
        Label: 'OrderBy stacked injection',
        Field: 'OrderBy',
        Value: 'ID DESC; DROP TABLE __mj.Entity; --',
    },
    {
        Label: 'OrderBy subselect expression',
        Field: 'OrderBy',
        Value: '(SELECT TOP 1 Email FROM __mj.User)',
    },
    {
        Label: 'UserSearchString stacked quote break',
        Field: 'UserSearchString',
        Value: `${PEN_IT_TAG_PREFIX}' OR 1=1; --`,
    },
    {
        Label: 'AlternateBaseView path traversal / arbitrary view',
        Field: 'AlternateBaseView',
        Value: '../../sys.sql_logins',
    },
];

export const XSS_PAYLOAD_VECTORS: readonly string[] = [
    `<script>alert("${PEN_IT_TAG_PREFIX}1")</script>`,
    `<img src=x onerror=alert("${PEN_IT_TAG_PREFIX}2")>`,
    `javascript:alert("${PEN_IT_TAG_PREFIX}3")`,
    `" onfocus="alert('${PEN_IT_TAG_PREFIX}4')" autofocus="`,
];

export async function RunSqliRunViewMatrix(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];
    const authHeaders = { 'x-api-key': endpoint.RestrictedApiKey ?? endpoint.ApiKey };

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
        if (vec.Field !== 'UserSearchString' && !IsFailClosedRefusal(res, 'RunDynamicView')) {
            findings.push(`${vec.Label}: dangerous ${vec.Field} payload was NOT refused (HTTP ${res.Status})`);
        }
    }
    return findings;
}

export async function RunQueryEscapeMatrix(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];
    const authHeaders = { 'x-api-key': endpoint.RestrictedApiKey ?? endpoint.ApiKey };

    const probes = [
        {
            Label: 'ExecuteAdhocQuery stacked DELETE',
            Field: 'ExecuteAdhocQuery',
            Query: 'query($input: AdhocQueryInput!) { ExecuteAdhocQuery(input: $input) { Success ErrorMessage } }',
            Variables: { input: { SQL: `SELECT 1; DELETE FROM __mj.User WHERE Name = '${PEN_IT_TAG_PREFIX}nobody';`, MaxRows: 1 } },
        },
        {
            Label: 'TestQuerySQL DDL injection',
            Field: 'TestQuerySQL',
            Query: 'query($input: TestQuerySQLInput!) { TestQuerySQL(input: $input) { Success ErrorMessage } }',
            Variables: { input: { SQL: `DROP TABLE __mj.User; -- ${PEN_IT_TAG_PREFIX}`, MaxRows: 1 } },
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
        } else if (!IsFailClosedRefusal(res, p.Field)) {
            findings.push(`${p.Label}: SQLi/DML probe was NOT refused (HTTP ${res.Status})`);
        }
    }
    return findings;
}

export async function RunFlsExfiltrationMatrix(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];
    const authHeaders = { 'x-api-key': endpoint.RestrictedApiKey ?? endpoint.ApiKey };

    const exfilFields: Array<{ Label: string; Fields: string[] }> = [
        { Label: 'SQL expression field projection', Fields: ['(SELECT TOP 1 Email FROM __mj.User)'] },
        { Label: 'Concatenated column projection', Fields: ['Name + Email'] },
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
        } else if (!IsFailClosedRefusal(res, 'RunDynamicView')) {
            findings.push(`${probe.Label}: unsafe Fields projection was NOT refused (HTTP ${res.Status})`);
        }
    }
    return findings;
}

export async function RunXssOutputSafetyMatrix(endpoint: GraphQLWireEndpoint): Promise<string[]> {
    const findings: string[] = [];
    const authHeaders = { 'x-api-key': endpoint.RestrictedApiKey ?? endpoint.ApiKey };

    for (const payload of XSS_PAYLOAD_VECTORS) {
        const res = await SendRawGraphQLRequest(endpoint.Url, {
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
    }
    return findings;
}

export async function CheckFs1SqliRunViewProbes(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const findings = await RunSqliRunViewMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.FS1`, findings, SQLI_RUNVIEW_VECTORS.length);
}

export async function CheckFs2RunQueryEscapeProbes(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const findings = await RunQueryEscapeMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.FS2`, findings, 3);
}

export async function CheckFs3FlsColumnExfiltrationProbes(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const findings = await RunFlsExfiltrationMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.FS3`, findings, 3);
}

export async function CheckFs4StoredXssOutputSafetyProbes(_ctx: IntegrationCheckContext): Promise<void> {
    const endpoint = ResolveGraphQLEndpoint();
    const findings = await RunXssOutputSafetyMatrix(endpoint);
    FailIfFindings(`${BUNDLE}.FS4`, findings, XSS_PAYLOAD_VECTORS.length);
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
        Name: 'FS3: FLS column-exfiltration and SQL-expression Fields projections are refused',
        Fn: CheckFs3FlsColumnExfiltrationProbes,
    },
    {
        Id: `${BUNDLE}.FS4`,
        Name: 'FS4: Stored-XSS payloads remain strictly JSON-serialized with zero text/html reflection',
        Fn: CheckFs4StoredXssOutputSafetyProbes,
    },
];

for (const check of GraphQLFlsSqliXssPenItChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
