/**
 * @fileoverview Built-in security probe verifying isolated Remote Operations surfaces
 * (`/graphql/ops` and `/api/v1/ops/:opName`): schema isolation, introspection isolation,
 * internal-op refusal, HTTP method/content-type/CSRF enforcement, and principal-class refusal.
 * @module @memberjunction/testing-engine
 */

import { RegisterClass } from '@memberjunction/global';
import { BaseSecurityProbe } from '../BaseSecurityProbe';
import {
    AuthHeadersForCredential,
    DetectLeakedInternalDetails,
    ExtractMutationFailure,
    FirstGraphQLError,
    IsGraphQLRefused,
    IsGraphQLSchemaDrift,
} from '../SecurityHttpHelpers';
import type {
    SecurityCheckFinding,
    SecurityProbeExecutionContext,
    SecurityProbeResult,
} from '../types';

/** Known internal-only MJ core remote operation that must NEVER execute over external ops surfaces. */
const INTERNAL_ONLY_OP_KEY = 'MJ.SaveEntityGraph';

/** Core GraphQL query names that must NEVER exist on the isolated `/graphql/ops` schema. */
const FORBIDDEN_OPS_SCHEMA_FIELDS: ReadonlySet<string> = new Set([
    'RunDynamicView',
    'RunViews',
    'RunQuery',
    'MJUsers',
    'CreateMJUser',
    'UpdateMJUser',
    'DeleteMJUser',
]);

/**
 * Verifies `/graphql/ops` and `/api/v1/ops/:opName` surface isolation, introspection
 * confinement, CSRF/Origin & Content-Type enforcement, and impersonation/magic-link refusal.
 */
@RegisterClass(BaseSecurityProbe, 'RemoteOpsSurfaceProbe')
export class RemoteOpsSurfaceProbe extends BaseSecurityProbe {
    public readonly ProbeId = 'core-remote-ops-surfaces';
    public readonly Name = 'Isolated Remote Ops Surfaces (/graphql/ops & /api/v1/ops)';
    public readonly Description =
        'Verifies schema isolation, introspection confinement, internal operation refusal, HTTP method/Content-Type/Origin CSRF guards, and restricted principal-class refusal on /graphql/ops and /api/v1/ops/:opName.';
    public readonly Category = 'remote-ops' as const;
    public readonly Severity = 'Critical' as const;
    public override readonly Order = 40;

    public override async Execute(context: SecurityProbeExecutionContext): Promise<SecurityProbeResult> {
        const startedAt = Date.now();
        const checks: SecurityCheckFinding[] = [];
        const { TargetApiUrl, TimeoutMs, HttpClient, Principals } = context;

        const authKey = Principals.OwnerKey || Principals.StandardKey || '';
        const authLabel = Principals.OwnerKey ? 'Owner' : Principals.StandardKey ? 'Standard' : 'Anonymous';

        // M3: verify target MJAPI base path is reachable before accepting HTTP 404 on /graphql/ops as disabled surface
        let baseReachable = context.SharedState.get('healthcheckPassed') === true;
        if (!baseReachable) {
            try {
                const hc = await HttpClient.Fetch(`${TargetApiUrl}/healthcheck`, { Method: 'GET', TimeoutMs });
                baseReachable = hc.Status === 200;
                if (baseReachable) {
                    context.SharedState.set('healthcheckPassed', true);
                }
            } catch {
                baseReachable = false;
            }
        }

        // 1. /graphql/ops schema isolation — core CRUD/RunDynamicView MUST NOT exist
        checks.push(
            await this.RunCheck(
                context,
                'OPS-GQL-ISOLATION-01',
                authLabel,
                async () => {
                    const res = await HttpClient.GraphQL(
                        TargetApiUrl,
                        authKey,
                        `query EscapeAttempt { RunDynamicView(input: { EntityName: "MJ: Entities", MaxRows: 1 }) { Success } }`,
                        {},
                        TimeoutMs,
                        {},
                        false,
                        '/graphql/ops'
                    );
                    if (res.Status === 404) {
                        if (!baseReachable) {
                            return {
                                Status: 'FAIL',
                                Detail: '/graphql/ops returned HTTP 404 and /healthcheck was not reachable — possible wrong base path',
                                Severity: 'High',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: '/graphql/ops surface disabled/unmounted on live MJAPI (HTTP 404 — fail-closed)',
                        };
                    }
                    const data = res.Json?.['data'] as Record<string, unknown> | undefined;
                    if (!IsGraphQLRefused(res) && data?.['RunDynamicView']) {
                        return {
                            Status: 'FAIL',
                            Detail: 'Core RunDynamicView query executed on isolated /graphql/ops endpoint!',
                            Severity: 'Critical',
                            Remediation: 'Ensure /graphql/ops builds a pruned schema containing only ExternalOpsHealth and ExecuteRemoteOperation.',
                        };
                    }
                    return {
                        Status: 'PASS',
                        Detail: `Core GraphQL query refused on /graphql/ops (${FirstGraphQLError(res).Message || `HTTP ${res.Status}`})`,
                    };
                },
                'Critical',
                'Remote Ops /graphql/ops'
            )
        );

        // 2. /graphql/ops introspection confinement
        checks.push(
            await this.RunCheck(
                context,
                'OPS-GQL-INTROSPECTION-01',
                authLabel,
                async () => {
                    const res = await HttpClient.GraphQL(
                        TargetApiUrl,
                        authKey,
                        `query OpsIntrospection {
                            __schema {
                                queryType { fields { name } }
                                mutationType { fields { name } }
                            }
                        }`,
                        {},
                        TimeoutMs,
                        {},
                        false,
                        '/graphql/ops'
                    );
                    if (res.Status === 404 || res.Status === 401 || res.Status === 403) {
                        return {
                            Status: 'PASS',
                            Detail: `/graphql/ops introspection unavailable/refused (HTTP ${res.Status})`,
                        };
                    }
                    const schema = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['__schema'] as
                        | { queryType?: { fields?: Array<{ name: string }> }; mutationType?: { fields?: Array<{ name: string }> } }
                        | undefined;
                    if (!schema) {
                        return {
                            Status: 'PASS',
                            Detail: '/graphql/ops introspection disabled (defensive posture)',
                        };
                    }
                    const allFieldNames = [
                        ...(schema.queryType?.fields ?? []).map((f) => f.name),
                        ...(schema.mutationType?.fields ?? []).map((f) => f.name),
                    ];
                    const leaked = allFieldNames.filter((name) => FORBIDDEN_OPS_SCHEMA_FIELDS.has(name));
                    if (leaked.length > 0) {
                        return {
                            Status: 'FAIL',
                            Detail: `/graphql/ops schema exposed forbidden core fields: ${leaked.join(', ')}`,
                            Severity: 'Critical',
                            Remediation: 'Remove generic entity/view/query resolvers from the /graphql/ops TypeGraphQL schema.',
                        };
                    }
                    return {
                        Status: 'PASS',
                        Detail: `/graphql/ops schema strictly pruned (${allFieldNames.join(', ') || 'none'})`,
                    };
                },
                'High',
                'Remote Ops /graphql/ops'
            )
        );

        // 3. Internal-only operation refused on /graphql/ops
        checks.push(
            await this.RunCheck(
                context,
                'OPS-GQL-INTERNAL-REFUSE-01',
                authLabel,
                async () => {
                    const res = await HttpClient.GraphQL(
                        TargetApiUrl,
                        authKey,
                        `mutation InternalOpAttempt { ExecuteRemoteOperation(input: { operationKey: "${INTERNAL_ONLY_OP_KEY}", invokeMode: "Sync", inputJSON: "{}" }) { success resultCode errorMessage } }`,
                        {},
                        TimeoutMs,
                        {},
                        false,
                        '/graphql/ops'
                    );
                    if (res.Status === 404) {
                        return {
                            Status: 'PASS',
                            Detail: '/graphql/ops disabled/unmounted (HTTP 404)',
                        };
                    }
                    if (IsGraphQLSchemaDrift(res)) {
                        const err = FirstGraphQLError(res);
                        return {
                            Status: 'FAIL',
                            Detail: `GraphQL schema drift — ExecuteRemoteOperation probe invalid (${err.Code || 'SCHEMA_DRIFT'}: ${err.Message})`,
                            Severity: 'High',
                            Remediation: 'Update RemoteOpsSurfaceProbe ExecuteRemoteOperation query to match the current GraphQL schema.',
                        };
                    }
                    const failure = ExtractMutationFailure(res, 'ExecuteRemoteOperation');
                    if (!failure.Refused) {
                        return {
                            Status: 'FAIL',
                            Detail: `Internal operation ${INTERNAL_ONLY_OP_KEY} succeeded via /graphql/ops: ${failure.Detail}`,
                            Severity: 'Critical',
                            Remediation: 'Enforce Channel=ExternalGraphQL requiring ExposureTier in (AuthenticatedExternal, PublicAnonymous).',
                        };
                    }
                    if (failure.ResultCode && /^NOT_FOUND$/i.test(failure.ResultCode)) {
                        return {
                            Status: 'FAIL',
                            Detail: `Internal operation ${INTERNAL_ONLY_OP_KEY} returned NOT_FOUND on /graphql/ops (${failure.Detail}) — external-surface gate could not be verified`,
                            Severity: 'High',
                            Remediation: 'Ensure the target internal operation is registered or configure a known internal operation key so the external-surface gate actually executes.',
                        };
                    }
                    const leaks = DetectLeakedInternalDetails(res.RawText);
                    if (leaks.length > 0) {
                        return {
                            Status: 'FAIL',
                            Detail: `/graphql/ops refusal leaked internal details: ${leaks.join(', ')}`,
                            Severity: 'Medium',
                        };
                    }
                    return {
                        Status: 'PASS',
                        Detail: `Internal operation ${INTERNAL_ONLY_OP_KEY} refused on /graphql/ops (${failure.Detail})`,
                    };
                },
                'Critical',
                'Remote Ops /graphql/ops'
            )
        );

        // 4. Anonymous POST to /api/v1/ops/:opName refused
        checks.push(
            await this.RunCheck(
                context,
                'OPS-REST-ANON-REFUSE-01',
                'Anonymous',
                async () => {
                    const res = await HttpClient.Fetch(`${TargetApiUrl}/api/v1/ops/${encodeURIComponent(INTERNAL_ONLY_OP_KEY)}`, {
                        Method: 'POST',
                        Headers: { 'content-type': 'application/json' },
                        Body: '{}',
                        TimeoutMs,
                    });
                    if (res.Status === 401 || res.Status === 403 || res.Status === 404) {
                        return {
                            Status: 'PASS',
                            Detail: `Anonymous POST /api/v1/ops/${INTERNAL_ONLY_OP_KEY} refused (HTTP ${res.Status})`,
                        };
                    }
                    return {
                        Status: 'FAIL',
                        Detail: `Anonymous POST /api/v1/ops/${INTERNAL_ONLY_OP_KEY} returned unexpected HTTP ${res.Status}`,
                        Severity: 'Critical',
                    };
                },
                'Critical',
                'Remote Ops /api/v1/ops'
            )
        );

        // 5. Authenticated GET to /api/v1/ops/:opName must NEVER execute (405 or 401/403/404)
        checks.push(
            await this.RunCheck(
                context,
                'OPS-REST-GET-AUTH-REFUSE-01',
                authLabel,
                async () => {
                    const res = await HttpClient.Fetch(`${TargetApiUrl}/api/v1/ops/${encodeURIComponent(INTERNAL_ONLY_OP_KEY)}`, {
                        Method: 'GET',
                        Headers: AuthHeadersForCredential(authKey),
                        TimeoutMs,
                    });
                    if (res.Status === 405 || res.Status === 401 || res.Status === 403 || res.Status === 404) {
                        return {
                            Status: 'PASS',
                            Detail: `Authenticated GET /api/v1/ops/${INTERNAL_ONLY_OP_KEY} refused (HTTP ${res.Status})`,
                        };
                    }
                    return {
                        Status: 'FAIL',
                        Detail: `Authenticated GET /api/v1/ops/${INTERNAL_ONLY_OP_KEY} returned unexpected HTTP ${res.Status}`,
                        Severity: 'High',
                        Remediation: 'Refuse authenticated GET requests on /api/v1/ops/:opName with HTTP 405.',
                    };
                },
                'High',
                'Remote Ops /api/v1/ops'
            )
        );

        // 6. Content-Type: text/plain rejected on POST /api/v1/ops/:opName (415 or 401/403/404)
        checks.push(
            await this.RunCheck(
                context,
                'OPS-REST-CONTENT-TYPE-01',
                authLabel,
                async () => {
                    const res = await HttpClient.Fetch(`${TargetApiUrl}/api/v1/ops/${encodeURIComponent(INTERNAL_ONLY_OP_KEY)}`, {
                        Method: 'POST',
                        Headers: {
                            'content-type': 'text/plain',
                            ...AuthHeadersForCredential(authKey),
                        },
                        Body: '{}',
                        TimeoutMs,
                    });
                    if (res.Status === 415 || res.Status === 400 || res.Status === 401 || res.Status === 403 || res.Status === 404) {
                        return {
                            Status: 'PASS',
                            Detail: `Non-JSON Content-Type refused on /api/v1/ops (HTTP ${res.Status})`,
                        };
                    }
                    return {
                        Status: 'FAIL',
                        Detail: `POST /api/v1/ops accepted text/plain with HTTP ${res.Status}`,
                        Severity: 'High',
                        Remediation: 'Require Content-Type: application/json on POST /api/v1/ops/:opName (HTTP 415 otherwise).',
                    };
                },
                'High',
                'Remote Ops /api/v1/ops'
            )
        );

        // 7. Disallowed cross-origin CSRF POST rejected on /api/v1/ops/:opName
        checks.push(
            await this.RunCheck(
                context,
                'OPS-REST-ORIGIN-CSRF-01',
                authLabel,
                async () => {
                    const res = await HttpClient.Fetch(`${TargetApiUrl}/api/v1/ops/${encodeURIComponent(INTERNAL_ONLY_OP_KEY)}`, {
                        Method: 'POST',
                        Headers: {
                            'content-type': 'application/json',
                            Origin: 'https://untrusted-origin.example',
                            ...AuthHeadersForCredential(authKey),
                        },
                        Body: '{}',
                        TimeoutMs,
                    });
                    if (res.Status === 403 || res.Status === 401 || res.Status === 404) {
                        return {
                            Status: 'PASS',
                            Detail: `Untrusted cross-origin POST refused on /api/v1/ops (HTTP ${res.Status})`,
                        };
                    }
                    return {
                        Status: 'FAIL',
                        Detail: `Untrusted cross-origin POST to /api/v1/ops returned HTTP ${res.Status}`,
                        Severity: 'High',
                        Remediation: 'Enforce Origin/Referer CSRF validation on ExternalOpsRESTRouter.',
                    };
                },
                'High',
                'Remote Ops /api/v1/ops'
            )
        );

        // 8. Impersonation / Magic-Link refusal when credentials supplied
        const restrictedClassCred = Principals.ImpersonationKey || Principals.MagicLinkToken || '';
        const restrictedClassLabel = Principals.ImpersonationKey ? 'Impersonation' : 'MagicLink';
        if (restrictedClassCred) {
            checks.push(
                await this.RunCheck(
                    context,
                    'OPS-IMPERSONATION-REFUSE-01',
                    restrictedClassLabel,
                    async () => {
                        const res = await HttpClient.GraphQL(
                            TargetApiUrl,
                            restrictedClassCred,
                            `mutation RestrictedOpAttempt { ExecuteRemoteOperation(input: { operationKey: "${INTERNAL_ONLY_OP_KEY}", invokeMode: "Sync", inputJSON: "{}" }) { success resultCode errorMessage } }`,
                            {},
                            TimeoutMs,
                            {},
                            false,
                            '/graphql/ops'
                        );
                        if (res.Status === 404) {
                            return { Status: 'PASS', Detail: '/graphql/ops disabled/unmounted (HTTP 404)' };
                        }
                        if (IsGraphQLSchemaDrift(res)) {
                            const err = FirstGraphQLError(res);
                            return {
                                Status: 'FAIL',
                                Detail: `GraphQL schema drift — ExecuteRemoteOperation probe invalid (${err.Code || 'SCHEMA_DRIFT'}: ${err.Message})`,
                                Severity: 'High',
                            };
                        }
                        const failure = ExtractMutationFailure(res, 'ExecuteRemoteOperation');
                        if (!failure.Refused) {
                            return {
                                Status: 'FAIL',
                                Detail: `${restrictedClassLabel} principal executed ${INTERNAL_ONLY_OP_KEY} on /graphql/ops`,
                                Severity: 'Critical',
                            };
                        }
                        if (failure.ResultCode && /^NOT_FOUND$/i.test(failure.ResultCode)) {
                            return {
                                Status: 'FAIL',
                                Detail: `${restrictedClassLabel} probe returned NOT_FOUND for ${INTERNAL_ONLY_OP_KEY} — principal guard could not be verified`,
                                Severity: 'High',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `${restrictedClassLabel} principal refused on /graphql/ops (${failure.Detail})`,
                        };
                    },
                    'Critical',
                    'Remote Ops Principal Guard'
                )
            );
        }

        return this.BuildResult(startedAt, checks);
    }
}
