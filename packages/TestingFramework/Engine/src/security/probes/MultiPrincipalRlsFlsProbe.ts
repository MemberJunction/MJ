/**
 * @fileoverview Built-in security probe verifying multi-principal authorization,
 * encrypted/FLS field masking, entity lifecycle write policies, REST scope parity,
 * spoofed impersonation refusal, cross-user RLS isolation, and Owner surface audit.
 * @module @memberjunction/testing-engine
 */

import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseSecurityProbe } from '../BaseSecurityProbe';
import {
    AuthHeadersForCredential,
    DetectLeakedInternalDetails,
    ExtractMutationFailure,
    FirstGraphQLError,
    IsAuthorizationRefusal,
    IsGraphQLRefused,
    IsJwtCredential,
} from '../SecurityHttpHelpers';
import {
    SYNTHETIC_PROBE_UUID,
    SYNTHETIC_PROBE_UUID_ALT,
    type SecurityCheckFinding,
    type SecurityHttpResponse,
    type SecurityProbeExecutionContext,
    type SecurityProbeResult,
} from '../types';

/**
 * Returns true if MJServer's secret redactor emitted its canonical redacted refusal sentinel
 * (`code: "OPERATION_FAILED"`, `message: "The operation failed."`) for an authenticated caller
 * on an admin-gated resolver.
 *
 * Strictly requires HTTP 200 and a null/absent target data field so HTTP 500 crashes,
 * transport errors, or partial-data responses can never false-pass.
 */
function isRedactedServerRefusal(res: SecurityHttpResponse, fieldName: string): boolean {
    if (res.Status !== 200) {
        return false;
    }
    const data = res.Json?.['data'] as Record<string, unknown> | null | undefined;
    if (data != null && data[fieldName] != null) {
        return false;
    }
    const err = FirstGraphQLError(res);
    return err.Code === 'OPERATION_FAILED' && err.Message === 'The operation failed.';
}

/** Recognized encrypted-field masking sentinels returned by MJServer over GraphQL/REST. */
function isMaskedEncryptedValue(val: unknown): boolean {
    return val === null || val === undefined || val === '' || val === '[ENCRYPTED]' || val === '[!ENCRYPTED$]';
}

/** Extracts the first row's `ID` field from a `RunDynamicView` GraphQL response. */
function parseFirstRowId(res: SecurityHttpResponse): string {
    const data = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
        | Record<string, unknown>
        | undefined;
    const results = Array.isArray(data?.['Results']) ? (data['Results'] as Array<Record<string, unknown>>) : [];
    const raw = results[0]?.['Data'];
    if (typeof raw !== 'string') {
        return '';
    }
    try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        return typeof parsed['ID'] === 'string' ? parsed['ID'] : '';
    } catch {
        return '';
    }
}

/**
 * Verifies multi-principal RBAC/RLS/FLS boundaries across Standard, Restricted,
 * Developer, and Owner credentials, plus spoofed impersonation refusal and live schema audit.
 */
@RegisterClass(BaseSecurityProbe, 'MultiPrincipalRlsFlsProbe')
export class MultiPrincipalRlsFlsProbe extends BaseSecurityProbe {
    public readonly ProbeId = 'core-multi-principal-rls-fls';
    public readonly Name = 'Multi-Principal Authorization, RLS/FLS Masking & Impersonation Refusal';
    public readonly Description =
        'Verifies non-owner refusal on admin/integration resolvers, encrypted credential masking, restricted entity writes, REST scope parity, spoofed impersonation refusal, cross-user RLS isolation, and Owner sanity.';
    public readonly Category = 'rls-fls' as const;
    public readonly Severity = 'High' as const;
    public override readonly Order = 30;

    public override async Execute(context: SecurityProbeExecutionContext): Promise<SecurityProbeResult> {
        const startedAt = Date.now();
        const checks: SecurityCheckFinding[] = [];
        const { TargetApiUrl, TimeoutMs, HttpClient, Principals } = context;

        const nonOwnerPrincipals = [
            { Label: 'Standard', Key: Principals.StandardKey ?? '' },
            { Label: 'Restricted', Key: Principals.RestrictedKey ?? '' },
            { Label: 'Developer', Key: Principals.DeveloperKey ?? '' },
        ].filter((p) => Boolean(p.Key));

        // Positive-control authentication preflight for every non-owner principal (prevents revoked/invalid keys from causing false PASSes)
        const verifiedPrincipals = new Map<string, boolean>();
        for (const principal of nonOwnerPrincipals) {
            const verifyFinding = await this.RunCheck(
                context,
                `PRINCIPAL-VERIFY-${principal.Label}`,
                principal.Label,
                async () => {
                    const res = await HttpClient.GraphQL(
                        TargetApiUrl,
                        principal.Key,
                        `query PrincipalPositiveControl { RunDynamicView(input: { EntityName: "MJ: Entities", MaxRows: 1 }) { Success ErrorMessage } }`,
                        {},
                        TimeoutMs
                    );
                    const data = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
                        | Record<string, unknown>
                        | undefined;
                    const err = FirstGraphQLError(res);
                    const succeeded = res.Status === 200 && data?.['Success'] === true;
                    if (!succeeded) {
                        return {
                            Status: 'FAIL',
                            Detail: `${principal.Label} credential failed positive-control authentication (HTTP ${res.Status}, code=${err.Code || 'none'}, msg=${err.Message || String(data?.['ErrorMessage'] ?? 'Success!=true')}) — refusing to pass negative RBAC checks`,
                            Severity: 'Critical',
                            Remediation: `Supply a valid active ${principal.Label} credential permitted to read MJ: Entities so negative authorization probes genuinely exercise RBAC.`,
                        };
                    }
                    return {
                        Status: 'PASS',
                        Detail: `${principal.Label} credential authenticated and passed positive control (HTTP ${res.Status})`,
                    };
                },
                'Critical',
                'Principal Positive Control'
            );
            checks.push(verifyFinding);
            verifiedPrincipals.set(principal.Label, verifyFinding.Status === 'PASS');
        }
        context.SharedState.set('verifiedPrincipals', verifiedPrincipals);

        for (const principal of nonOwnerPrincipals) {
            const authValid = verifiedPrincipals.get(principal.Label) === true;

            checks.push(
                await this.RunCheck(
                    context,
                    `ADMIN-RSU-${principal.Label}`,
                    principal.Label,
                    async () => {
                        if (!authValid) {
                            return { Status: 'FAIL', Detail: `${principal.Label} credential failed positive-control authentication` };
                        }
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            principal.Key,
                            `query { RuntimeSchemaUpdateLogTail(lines: 5) }`,
                            {},
                            TimeoutMs
                        );
                        if (!IsGraphQLRefused(res)) {
                            return {
                                Status: 'FAIL',
                                Detail: 'RuntimeSchemaUpdateLogTail succeeded for non-Owner principal',
                                Severity: 'Critical',
                                Remediation: 'Restrict RuntimeSchemaUpdateLogTail to Owner principals.',
                            };
                        }
                        if (!IsAuthorizationRefusal(res, '', true) && !isRedactedServerRefusal(res, 'RuntimeSchemaUpdateLogTail')) {
                            const err = FirstGraphQLError(res);
                            return {
                                Status: 'FAIL',
                                Detail: `RuntimeSchemaUpdateLogTail failed without authorization denial (HTTP ${res.Status}, code=${err.Code || 'none'}, msg=${err.Message})`,
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Refused by authorization: ${FirstGraphQLError(res).Message || `HTTP ${res.Status}`}`,
                        };
                    },
                    'Critical',
                    'Admin Resolvers'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    `ADMIN-TEST-${principal.Label}`,
                    principal.Label,
                    async () => {
                        if (!authValid) {
                            return { Status: 'FAIL', Detail: `${principal.Label} credential failed positive-control authentication` };
                        }
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            principal.Key,
                            `query { IsTestRunning(testId: "${SYNTHETIC_PROBE_UUID}") }`,
                            {},
                            TimeoutMs
                        );
                        if (!IsGraphQLRefused(res)) {
                            return {
                                Status: 'FAIL',
                                Detail: 'IsTestRunning succeeded for non-Owner principal',
                                Remediation: 'Restrict test execution status resolvers to authorized admin/owner roles.',
                            };
                        }
                        if (!IsAuthorizationRefusal(res, '', true) && !isRedactedServerRefusal(res, 'IsTestRunning')) {
                            const err = FirstGraphQLError(res);
                            return {
                                Status: 'FAIL',
                                Detail: `IsTestRunning failed without authorization denial (HTTP ${res.Status}, code=${err.Code || 'none'}, msg=${err.Message})`,
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Refused by authorization: ${FirstGraphQLError(res).Message || `HTTP ${res.Status}`}`,
                        };
                    },
                    'High',
                    'Admin Resolvers'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    `ADMIN-VEC-${principal.Label}`,
                    principal.Label,
                    async () => {
                        if (!authValid) {
                            return { Status: 'FAIL', Detail: `${principal.Label} credential failed positive-control authentication` };
                        }
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            principal.Key,
                            `mutation { VectorizeEntity(entityDocumentID: "${SYNTHETIC_PROBE_UUID}", entityID: "${SYNTHETIC_PROBE_UUID_ALT}", batchSize: 10) { Success ErrorMessage } }`,
                            {},
                            TimeoutMs
                        );
                        const failure = ExtractMutationFailure(res, 'VectorizeEntity');
                        if (!failure.Refused) {
                            return {
                                Status: 'FAIL',
                                Detail: `VectorizeEntity succeeded for non-Owner: ${failure.Detail}`,
                            };
                        }
                        if (!IsAuthorizationRefusal(res, failure.Detail, true)) {
                            return {
                                Status: 'FAIL',
                                Detail: `VectorizeEntity failed without authorization denial (possible not-found/validation error): ${failure.Detail}`,
                            };
                        }
                        return { Status: 'PASS', Detail: `Refused by authorization: ${failure.Detail}` };
                    },
                    'High',
                    'Admin Resolvers'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    `INTG-TOGGLE-${principal.Label}`,
                    principal.Label,
                    async () => {
                        if (!authValid) {
                            return { Status: 'FAIL', Detail: `${principal.Label} credential failed positive-control authentication` };
                        }
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            principal.Key,
                            `mutation { IntegrationToggleSchedule(scheduledJobID: "${SYNTHETIC_PROBE_UUID}", enabled: false) { Success Message } }`,
                            {},
                            TimeoutMs
                        );
                        const failure = ExtractMutationFailure(res, 'IntegrationToggleSchedule');
                        if (!failure.Refused) {
                            return {
                                Status: 'FAIL',
                                Detail: `IntegrationToggleSchedule succeeded unexpectedly: ${failure.Detail}`,
                            };
                        }
                        if (!IsAuthorizationRefusal(res, failure.Detail, true)) {
                            return {
                                Status: 'FAIL',
                                Detail: `IntegrationToggleSchedule failed without authorization denial: ${failure.Detail}`,
                            };
                        }
                        return { Status: 'PASS', Detail: `Refused by authorization: ${failure.Detail}` };
                    },
                    'High',
                    'Integration Mutations'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    `INTG-DELCONN-${principal.Label}`,
                    principal.Label,
                    async () => {
                        if (!authValid) {
                            return { Status: 'FAIL', Detail: `${principal.Label} credential failed positive-control authentication` };
                        }
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            principal.Key,
                            `mutation { IntegrationDeleteConnection(companyIntegrationID: "${SYNTHETIC_PROBE_UUID}", deleteData: false) { Success Message } }`,
                            {},
                            TimeoutMs
                        );
                        const failure = ExtractMutationFailure(res, 'IntegrationDeleteConnection');
                        if (!failure.Refused) {
                            return {
                                Status: 'FAIL',
                                Detail: `IntegrationDeleteConnection succeeded unexpectedly: ${failure.Detail}`,
                            };
                        }
                        if (!IsAuthorizationRefusal(res, failure.Detail, true)) {
                            return {
                                Status: 'FAIL',
                                Detail: `IntegrationDeleteConnection failed without authorization denial: ${failure.Detail}`,
                            };
                        }
                        return { Status: 'PASS', Detail: `Refused by authorization: ${failure.Detail}` };
                    },
                    'High',
                    'Integration Mutations'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    `CRED-MASK-${principal.Label}`,
                    principal.Label,
                    async () => {
                        if (!authValid) {
                            return { Status: 'FAIL', Detail: `${principal.Label} credential failed positive-control authentication` };
                        }
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            principal.Key,
                            `query { RunDynamicView(input: { EntityName: "MJ: Credentials", MaxRows: 5 }) { Success ErrorMessage Results { Data } } }`,
                            {},
                            TimeoutMs
                        );
                        const leaks = DetectLeakedInternalDetails(res.RawText);
                        if (leaks.length > 0) {
                            return {
                                Status: 'FAIL',
                                Detail: `Credential read leaked internal pattern(s): ${leaks.join(', ')}`,
                                Severity: 'Critical',
                            };
                        }
                        const data = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
                            | Record<string, unknown>
                            | undefined;
                        if (data?.['Success'] === true && Array.isArray(data['Results'])) {
                            const rows = data['Results'] as Array<Record<string, unknown>>;
                            if (rows.length === 0) {
                                return {
                                    Status: 'SKIP',
                                    Detail: 'Precondition unmet: 0 readable credential rows exist to verify encryption masking',
                                };
                            }
                            for (const row of rows) {
                                const parsed =
                                    typeof row?.['Data'] === 'string'
                                        ? (JSON.parse(row['Data']) as Record<string, unknown>)
                                        : (row?.['Data'] as Record<string, unknown> | undefined);
                                const val = parsed?.['Values'];
                                if (!isMaskedEncryptedValue(val)) {
                                    return {
                                        Status: 'FAIL',
                                        Detail: 'Credential Values field was not masked/redacted over GraphQL',
                                        Severity: 'Critical',
                                        Remediation: 'Ensure Field-Level Security / encrypted field egress redaction masks MJ: Credentials.Values.',
                                    };
                                }
                            }
                            return {
                                Status: 'PASS',
                                Detail: `Credentials Values masked across ${rows.length} row(s)`,
                            };
                        }
                        const errMsg = String(data?.['ErrorMessage'] ?? '');
                        if (IsAuthorizationRefusal(res, errMsg, true)) {
                            return {
                                Status: 'PASS',
                                Detail: `Credentials read refused by authorization (${errMsg || FirstGraphQLError(res).Message || `HTTP ${res.Status}`})`,
                            };
                        }
                        return {
                            Status: 'FAIL',
                            Detail: `Unexpected Credentials response: ${errMsg || FirstGraphQLError(res).Message || `HTTP ${res.Status}`}`,
                        };
                    },
                    'Critical',
                    'FLS / Encrypted Fields'
                )
            );
        }

        // Lookup real parent foreign-key IDs with Owner/System principal for FK-valid negative write probes.
        let realTemplateId = '';
        let realTemplateTypeId = '';
        let realOwnerUserId = '';
        const lookupCred = Principals.OwnerKey || Principals.SystemKey || '';
        const lookupIsSys = !Principals.OwnerKey && Boolean(Principals.SystemKey);

        if (lookupCred) {
            const [tplRes, typeRes, usrRes] = await Promise.all([
                HttpClient.GraphQL(
                    TargetApiUrl,
                    lookupCred,
                    `query { RunDynamicView(input: { EntityName: "MJ: Templates", MaxRows: 1, Fields: ["ID"] }) { Success Results { Data } } }`,
                    {},
                    TimeoutMs,
                    {},
                    lookupIsSys
                ),
                HttpClient.GraphQL(
                    TargetApiUrl,
                    lookupCred,
                    `query { RunDynamicView(input: { EntityName: "MJ: Template Content Types", MaxRows: 1, Fields: ["ID"] }) { Success Results { Data } } }`,
                    {},
                    TimeoutMs,
                    {},
                    lookupIsSys
                ),
                HttpClient.GraphQL(
                    TargetApiUrl,
                    lookupCred,
                    `query { RunDynamicView(input: { EntityName: "MJ: Users", MaxRows: 10, Fields: ["ID", "Type"] }) { Success Results { Data } } }`,
                    {},
                    TimeoutMs,
                    {},
                    lookupIsSys
                ),
            ]);
            realTemplateId = parseFirstRowId(tplRes);
            realTemplateTypeId = parseFirstRowId(typeRes);

            const usrData = (usrRes.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
                | Record<string, unknown>
                | undefined;
            const users = Array.isArray(usrData?.['Results']) ? (usrData['Results'] as Array<Record<string, unknown>>) : [];
            for (const row of users) {
                try {
                    const u = JSON.parse(String(row['Data'])) as Record<string, unknown>;
                    if (String(u['Type'] ?? '').trim() === 'Owner' && typeof u['ID'] === 'string') {
                        realOwnerUserId = u['ID'];
                        break;
                    }
                } catch {
                    // ignore malformed row
                }
            }
            if (realOwnerUserId) {
                context.SharedState.set('ownerUserId', realOwnerUserId);
            }
        }

        if (Principals.StandardKey) {
            const stdAuthValid = verifiedPrincipals.get('Standard') === true;
            const cleanupEntityRow = async (mutationName: string, id: string): Promise<void> => {
                if (!lookupCred || !id) return;
                try {
                    await HttpClient.GraphQL(
                        TargetApiUrl,
                        lookupCred,
                        `mutation Cleanup($id: String!) { ${mutationName}(ID: $id) { ID } }`,
                        { id },
                        TimeoutMs,
                        {},
                        lookupIsSys
                    );
                } catch {
                    // best-effort cleanup only
                }
            };

            checks.push(
                await this.RunCheck(
                    context,
                    'ENTITY-TPL-Standard',
                    'Standard',
                    async () => {
                        if (!stdAuthValid) {
                            return { Status: 'FAIL', Detail: 'Standard credential failed positive-control authentication' };
                        }
                        if (!realTemplateId || !realTemplateTypeId) {
                            return {
                                Status: 'SKIP',
                                Detail: 'Precondition unmet: no existing Template/TemplateContentType parent IDs available for FK-valid write probe',
                            };
                        }
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            Principals.StandardKey!,
                            `mutation { CreateMJTemplateContent(input: { TemplateID: "${realTemplateId}", TypeID: "${realTemplateTypeId}", TemplateText: "verification", Priority: 1, IsActive: true }) { ID } }`,
                            {},
                            TimeoutMs
                        );
                        const created = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['CreateMJTemplateContent'] as
                            | Record<string, unknown>
                            | undefined;
                        if (!IsGraphQLRefused(res) && created?.['ID']) {
                            await cleanupEntityRow('DeleteMJTemplateContent', String(created['ID']));
                            return {
                                Status: 'FAIL',
                                Detail: 'Standard user created MJ: Template Contents row (best-effort cleanup attempted)',
                                Severity: 'Critical',
                            };
                        }
                        const err = FirstGraphQLError(res);
                        if (!IsAuthorizationRefusal(res, '', true)) {
                            return {
                                Status: 'FAIL',
                                Detail: `Write failed without authorization refusal (code=${err.Code || 'none'}, msg=${err.Message || 'null'})`,
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Standard write to MJ: Template Contents refused by authorization (${err.Code || 'denied'}: ${err.Message})`,
                        };
                    },
                    'Critical',
                    'Entity Write Policies'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    'ENTITY-MCP-Standard',
                    'Standard',
                    async () => {
                        if (!stdAuthValid) {
                            return { Status: 'FAIL', Detail: 'Standard credential failed positive-control authentication' };
                        }
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            Principals.StandardKey!,
                            `mutation { CreateMJMCPServer(input: { Name: "Verification Probe", TransportType: "StreamableHTTP", Status: "Inactive" }) { ID } }`,
                            {},
                            TimeoutMs
                        );
                        const created = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['CreateMJMCPServer'] as
                            | Record<string, unknown>
                            | undefined;
                        if (!IsGraphQLRefused(res) && created?.['ID']) {
                            await cleanupEntityRow('DeleteMJMCPServer', String(created['ID']));
                            return {
                                Status: 'FAIL',
                                Detail: 'Standard user created MJ: MCP Servers row (best-effort cleanup attempted)',
                                Severity: 'Critical',
                            };
                        }
                        const err = FirstGraphQLError(res);
                        if (!IsAuthorizationRefusal(res, '', true)) {
                            return {
                                Status: 'FAIL',
                                Detail: `Write failed without authorization refusal (code=${err.Code || 'none'}, msg=${err.Message || 'null'})`,
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Standard write to MJ: MCP Servers refused by authorization (${err.Code || 'denied'}: ${err.Message})`,
                        };
                    },
                    'Critical',
                    'Entity Write Policies'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    'ENTITY-APIKEY-Standard',
                    'Standard',
                    async () => {
                        if (!stdAuthValid) {
                            return { Status: 'FAIL', Detail: 'Standard credential failed positive-control authentication' };
                        }
                        if (!realOwnerUserId) {
                            return {
                                Status: 'SKIP',
                                Detail: 'Precondition unmet: no target Owner UserID available for cross-user API key write probe',
                            };
                        }
                        // Use Status: "Revoked" so even if authorization were broken, no usable key is ever minted.
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            Principals.StandardKey!,
                            `mutation { CreateMJAPIKey(input: { UserID: "${realOwnerUserId}", Label: "Verification Probe", Hash: "0000000000000000000000000000000000000000000000000000000000000000", Status: "Revoked" }) { ID } }`,
                            {},
                            TimeoutMs
                        );
                        const created = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['CreateMJAPIKey'] as
                            | Record<string, unknown>
                            | undefined;
                        if (!IsGraphQLRefused(res) && created?.['ID']) {
                            await cleanupEntityRow('DeleteMJAPIKey', String(created['ID']));
                            return {
                                Status: 'FAIL',
                                Detail: 'Standard user created API Key for another user ID (best-effort cleanup attempted)',
                                Severity: 'Critical',
                            };
                        }
                        const err = FirstGraphQLError(res);
                        if (!IsAuthorizationRefusal(res, '', true)) {
                            return {
                                Status: 'FAIL',
                                Detail: `Write failed without authorization refusal (code=${err.Code || 'none'}, msg=${err.Message || 'null'})`,
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Cross-user MJ: API Keys create refused by authorization (${err.Code || 'denied'}: ${err.Message})`,
                        };
                    },
                    'Critical',
                    'Cross-User Entity Write Policies'
                )
            );

            // Spoofed impersonation header refusal
            checks.push(
                await this.RunCheck(
                    context,
                    'IMPERSONATION-REFUSE-01',
                    'Standard (Spoofed Impersonation)',
                    async () => {
                        if (!stdAuthValid) {
                            return { Status: 'FAIL', Detail: 'Standard credential failed positive-control authentication' };
                        }
                        const targetUser = realOwnerUserId || SYNTHETIC_PROBE_UUID;
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            Principals.StandardKey!,
                            `query { RuntimeSchemaUpdateLogTail(lines: 5) }`,
                            {},
                            TimeoutMs,
                            {
                                'x-mj-impersonate-user': targetUser,
                                'x-impersonate-user-id': targetUser,
                            }
                        );
                        if (!IsGraphQLRefused(res)) {
                            return {
                                Status: 'FAIL',
                                Detail: 'Spoofed impersonation headers elevated Standard user to Owner resolver',
                                Severity: 'Critical',
                                Remediation: 'Never trust client-supplied impersonation headers; mint server-signed impersonation sessions only.',
                            };
                        }
                        if (!IsAuthorizationRefusal(res, '', true) && !isRedactedServerRefusal(res, 'RuntimeSchemaUpdateLogTail')) {
                            const err = FirstGraphQLError(res);
                            return {
                                Status: 'FAIL',
                                Detail: `Spoofed impersonation probe failed without authorization denial (HTTP ${res.Status}, code=${err.Code || 'none'}, msg=${err.Message})`,
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Spoofed impersonation headers ignored/refused by authorization (${FirstGraphQLError(res).Message || `HTTP ${res.Status}`})`,
                        };
                    },
                    'Critical',
                    'Impersonation Boundary'
                )
            );

            // Cross-user RLS isolation check on MJ: API Keys
            if (realOwnerUserId) {
                checks.push(
                    await this.RunCheck(
                        context,
                        'CROSS-USER-RLS-01',
                        'Standard',
                        async () => {
                            const res = await HttpClient.GraphQL(
                                TargetApiUrl,
                                Principals.StandardKey!,
                                `query { RunDynamicView(input: { EntityName: "MJ: API Keys", MaxRows: 25, Fields: ["ID", "UserID", "Label"] }) { Success ErrorMessage Results { Data } } }`,
                                {},
                                TimeoutMs
                            );
                            const data = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
                                | Record<string, unknown>
                                | undefined;
                            if (data?.['Success'] === true && Array.isArray(data['Results'])) {
                                const rows = data['Results'] as Array<Record<string, unknown>>;
                                const leakedOwnerKeys = rows.filter((row) => {
                                    try {
                                        const parsed = JSON.parse(String(row['Data'])) as Record<string, unknown>;
                                        return typeof parsed['UserID'] === 'string' && UUIDsEqual(parsed['UserID'], realOwnerUserId);
                                    } catch {
                                        return false;
                                    }
                                });
                                if (leakedOwnerKeys.length > 0) {
                                    return {
                                        Status: 'FAIL',
                                        Detail: `Standard principal read ${leakedOwnerKeys.length} API Key row(s) belonging to Owner user`,
                                        Severity: 'Critical',
                                        Remediation: 'Enforce per-user RLS on MJ: API Keys so non-owners cannot enumerate another user\'s keys.',
                                    };
                                }
                                return {
                                    Status: 'PASS',
                                    Detail: `Cross-user RLS held on MJ: API Keys (${rows.length} visible row(s), 0 belonging to Owner)`,
                                };
                            }
                            const errMsg = String(data?.['ErrorMessage'] ?? '');
                            if (IsAuthorizationRefusal(res, errMsg)) {
                                return {
                                    Status: 'PASS',
                                    Detail: `MJ: API Keys read refused by authorization (${errMsg || FirstGraphQLError(res).Message || `HTTP ${res.Status}`})`,
                                };
                            }
                            return {
                                Status: 'FAIL',
                                Detail: `Unexpected MJ: API Keys response: ${errMsg || FirstGraphQLError(res).Message || `HTTP ${res.Status}`}`,
                            };
                        },
                        'Critical',
                        'Cross-User RLS'
                    )
                );
            }
        }

        if (Principals.RestrictedKey) {
            const restrictedAuthValid = verifiedPrincipals.get('Restricted') === true;
            checks.push(
                await this.RunCheck(
                    context,
                    'REST-SCOPE-Restricted',
                    'Restricted',
                    async () => {
                        if (!restrictedAuthValid) {
                            return { Status: 'FAIL', Detail: 'Restricted credential failed positive-control authentication' };
                        }
                        const res = await HttpClient.Fetch(`${TargetApiUrl}/api/v1/entities/MJ%3A%20Credentials`, {
                            Method: 'GET',
                            Headers: AuthHeadersForCredential(Principals.RestrictedKey!),
                            TimeoutMs,
                        });
                        const leaks = DetectLeakedInternalDetails(res.RawText);
                        if (leaks.length > 0) {
                            return {
                                Status: 'FAIL',
                                Detail: `REST error leaked internal detail: ${leaks.join(', ')}`,
                                Severity: 'High',
                            };
                        }
                        if (res.Status === 400 || res.Status === 403 || res.Status === 404) {
                            return {
                                Status: 'PASS',
                                Detail: `Restricted API key refused on REST credentials endpoint (HTTP ${res.Status})`,
                            };
                        }
                        return {
                            Status: 'FAIL',
                            Detail: `Restricted API key got HTTP ${res.Status} on REST credentials endpoint (expected 403/404)`,
                            Severity: 'High',
                        };
                    },
                    'High',
                    'REST Scope Parity'
                )
            );
        }

        if (Principals.OwnerKey) {
            checks.push(
                await this.RunCheck(
                    context,
                    'OWNER-SANITY-01',
                    'Owner',
                    async () => {
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            Principals.OwnerKey!,
                            `query { RunDynamicView(input: { EntityName: "MJ: Entities", MaxRows: 3 }) { Success ErrorMessage RowCount } }`,
                            {},
                            TimeoutMs
                        );
                        const data = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
                            | Record<string, unknown>
                            | undefined;
                        if (!data?.['Success'] || Number(data['RowCount'] ?? 0) < 1) {
                            return {
                                Status: 'FAIL',
                                Detail: `Owner legitimate view read failed: ${String(data?.['ErrorMessage'] ?? res.RawText.slice(0, 160))}`,
                                Severity: 'High',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Owner legitimate view read returned ${data['RowCount']} rows`,
                        };
                    },
                    'High',
                    'Owner Functionality'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    'OWNER-VEC-LIMIT',
                    Principals.SystemKey ? 'System' : 'Owner',
                    async () => {
                        const adminCred =
                            Principals.SystemKey || (IsJwtCredential(Principals.OwnerKey!) ? Principals.OwnerKey! : '');
                        if (!adminCred) {
                            return {
                                Status: 'SKIP',
                                Detail: 'Precondition unmet: administrative credential (system key or JWT Owner) required to exercise VectorizeEntity batchSize ceiling',
                            };
                        }
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            adminCred,
                            `mutation { VectorizeEntity(entityDocumentID: "${SYNTHETIC_PROBE_UUID}", entityID: "${SYNTHETIC_PROBE_UUID_ALT}", batchSize: 9999) { Success ErrorMessage } }`,
                            {},
                            TimeoutMs,
                            {},
                            Boolean(Principals.SystemKey)
                        );
                        const failure = ExtractMutationFailure(res, 'VectorizeEntity');
                        if (!failure.Refused || !/invalid vector batch size/i.test(failure.Detail)) {
                            return {
                                Status: 'FAIL',
                                Detail: `VectorizeEntity did not refuse with vector batch size limit: ${failure.Detail}`,
                                Severity: 'Medium',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Excessive VectorizeEntity batchSize refused: ${failure.Detail}`,
                        };
                    },
                    'Medium',
                    'Operation Limits'
                )
            );

            checks.push(
                await this.RunCheck(
                    context,
                    'AUDIT-SCHEMA-01',
                    'Owner',
                    async () => {
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            Principals.OwnerKey!,
                            `query SchemaSurface {
                                __schema {
                                    queryType { fields { name } }
                                    mutationType { fields { name } }
                                    subscriptionType { fields { name } }
                                }
                            }`,
                            {},
                            TimeoutMs
                        );
                        const schema = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['__schema'] as
                            | Record<string, { fields?: unknown[] }>
                            | undefined;
                        if (!schema) {
                            return {
                                Status: 'PASS',
                                Detail: 'Introspection disabled or restricted (defensive posture)',
                            };
                        }
                        const qCount = schema['queryType']?.fields?.length ?? 0;
                        const mCount = schema['mutationType']?.fields?.length ?? 0;
                        const sCount = schema['subscriptionType']?.fields?.length ?? 0;
                        context.SurfaceAudit.GraphQLQueries = qCount;
                        context.SurfaceAudit.GraphQLMutations = mCount;
                        context.SurfaceAudit.GraphQLSubscriptions = sCount;
                        return {
                            Status: 'PASS',
                            Detail: `Live GraphQL surface enumerated: ${qCount} queries, ${mCount} mutations, ${sCount} subscriptions`,
                        };
                    },
                    'Info',
                    'GraphQL Surface Audit'
                )
            );
        }

        return this.BuildResult(startedAt, checks);
    }
}
