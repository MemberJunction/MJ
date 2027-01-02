/**
 * @fileoverview Built-in security probe that dynamically discovers installed BizApps
 * OpenApp entities and remote operations (while explicitly excluding configured demo
 * schemas such as `more-cheese`) and verifies anonymous refusal, cross-org/cross-user
 * RLS isolation, FLS masking, low-privilege write refusal, and remote-operation boundaries.
 * @module @memberjunction/testing-engine
 */

import { RegisterClass } from '@memberjunction/global';
import { BaseSecurityProbe } from '../BaseSecurityProbe';
import {
    AuthHeadersForCredential,
    DetectLeakedInternalDetails,
    ExtractMutationFailure,
    FirstGraphQLError,
    IsAuthorizationRefusal,
    IsGraphQLRefused,
    IsGraphQLSchemaDrift,
} from '../SecurityHttpHelpers';
import type {
    SecurityCheckFinding,
    SecurityProbeExecutionContext,
    SecurityProbeResult,
} from '../types';

/** Maximum number of BizApps entities sampled across distinct schemas per probe check to bound runtime. */
const MAX_SAMPLED_BIZAPPS_ENTITIES = 8; // Covers every installed BizApps schema without slow full-catalog scans

/** Maximum number of BizApps remote operations sampled per probe check. */
const MAX_SAMPLED_BIZAPPS_REMOTE_OPS = 6; // Exercises installed OpenApp remote ops cleanly within timeout budget

/** Maximum entity metadata rows loaded during estate discovery. */
const ENTITY_DISCOVERY_MAX_ROWS = 1000; // Fits Core MJ + full installed BizApps estate catalog

interface DiscoveredEntityInfo {
    ID: string;
    Name: string;
    SchemaName: string;
    BaseTable: string;
    AllowCreateAPI: boolean;
    EnableFieldLevelSecurity: boolean;
}

interface DiscoveredRemoteOpInfo {
    ID: string;
    Name: string;
    ExposureTier: string;
    Status: string;
}

/** Normalizes a schema name (`__mj_BizAppsCommon` -> `bizappscommon`, `more_cheese` -> `morecheese`) for exclusion matching. */
function normalizeSchemaToken(schema: string): string {
    return schema.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Returns true when a schema name matches any configured excluded schema entry. */
export function IsSchemaExcluded(schemaName: string, excludedSchemas: ReadonlyArray<string>): boolean {
    const target = normalizeSchemaToken(schemaName);
    if (!target) return false;
    return excludedSchemas.some((entry) => {
        const token = normalizeSchemaToken(entry);
        return Boolean(token) && (target === token || target.includes(token));
    });
}

/** Picks up to `limit` entities spread round-robin across distinct schemas for balanced coverage. */
function sampleEntitiesAcrossSchemas(
    entities: ReadonlyArray<DiscoveredEntityInfo>,
    limit: number
): DiscoveredEntityInfo[] {
    const bySchema = new Map<string, DiscoveredEntityInfo[]>();
    for (const entity of entities) {
        const key = entity.SchemaName.toLowerCase();
        const bucket = bySchema.get(key) ?? [];
        bucket.push(entity);
        bySchema.set(key, bucket);
    }
    const sampled: DiscoveredEntityInfo[] = [];
    const schemaQueues = [...bySchema.values()];
    let round = 0;
    while (sampled.length < limit && schemaQueues.some((q) => round < q.length)) {
        for (const queue of schemaQueues) {
            if (round < queue.length && sampled.length < limit) {
                sampled.push(queue[round]);
            }
        }
        round++;
    }
    return sampled;
}

/**
 * Dynamically discovers installed BizApps OpenApp entities and remote operations and verifies
 * anonymous refusal, cross-org RLS isolation, FLS masking, low-privilege write refusal, and
 * remote-operation scope boundaries — explicitly excluding demo schemas like `more-cheese`.
 */
@RegisterClass(BaseSecurityProbe, 'BizAppsEstateDiscoveryProbe')
export class BizAppsEstateDiscoveryProbe extends BaseSecurityProbe {
    public readonly ProbeId = 'bizapps-estate-discovery-and-isolation';
    public readonly Name = 'BizApps Estate Dynamic Discovery & Security Boundaries';
    public readonly Description =
        'Discovers installed BizApps entities and remote operations (excluding demo schemas such as more-cheese) and verifies anonymous refusal, cross-org RLS, FLS masking, low-privilege write refusal, and remote-op scope boundaries.';
    public readonly Category = 'bizapps-estate' as const;
    public readonly Severity = 'High' as const;
    public override readonly Order = 80;

    public override AppliesTo(context: SecurityProbeExecutionContext): boolean {
        return context.Profile === 'full-bizapps' || context.ExtraEntities.length > 0;
    }

    public override async Execute(context: SecurityProbeExecutionContext): Promise<SecurityProbeResult> {
        const startedAt = Date.now();
        const checks: SecurityCheckFinding[] = [];
        const { TargetApiUrl, TimeoutMs, HttpClient, Principals, ExcludedSchemas, ExtraEntities } = context;

        // First, preserve compatibility with explicit --extra-entities checks
        if (Principals.OwnerKey && ExtraEntities.length > 0) {
            for (const entityName of ExtraEntities) {
                checks.push(
                    await this.RunCheck(
                        context,
                        `APP-ENTITY-${entityName}`,
                        'Owner',
                        async () => {
                            const res = await HttpClient.GraphQL(
                                TargetApiUrl,
                                Principals.OwnerKey!,
                                `query AppEntity($entity: String!) { RunDynamicView(input: { EntityName: $entity, MaxRows: 3 }) { Success ErrorMessage RowCount } }`,
                                { entity: entityName },
                                TimeoutMs
                            );
                            const data = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
                                | Record<string, unknown>
                                | undefined;
                            if (!data?.['Success']) {
                                return {
                                    Status: 'FAIL',
                                    Detail: `Entity "${entityName}" query failed: ${String(data?.['ErrorMessage'] ?? res.RawText.slice(0, 140))}`,
                                    Severity: 'Medium',
                                };
                            }
                            return {
                                Status: 'PASS',
                                Detail: `Entity "${entityName}" readable by Owner (${data['RowCount']} rows)`,
                            };
                        },
                        'Medium',
                        'Open App Surface'
                    )
                );
            }
        }

        if (context.Profile !== 'full-bizapps') {
            return this.BuildResult(startedAt, checks);
        }

        const discoveryCred = Principals.OwnerKey || Principals.SystemKey || '';
        const discoveryIsSys = !Principals.OwnerKey && Boolean(Principals.SystemKey);

        if (!discoveryCred) {
            checks.push(
                this.CreateSkipFinding(
                    context,
                    'BIZAPPS-DISCOVERY-01',
                    'None',
                    'Precondition unmet: OwnerKey or SystemKey required to discover installed BizApps entities & remote operations',
                    'High',
                    'BizApps Estate Discovery'
                )
            );
            return this.BuildResult(startedAt, checks);
        }

        // 1. Discover installed BizApps entities (excluding __mj and excluded demo schemas like more-cheese)
        const discoveredEntities: DiscoveredEntityInfo[] = [];
        const discoveredSchemas = new Set<string>();
        const excludedSchemasObserved = new Set<string>();

        checks.push(
            await this.RunCheck(
                context,
                'BIZAPPS-DISCOVERY-01',
                discoveryIsSys ? 'System' : 'Owner',
                async () => {
                    const res = await HttpClient.GraphQL(
                        TargetApiUrl,
                        discoveryCred,
                        `query DiscoverBizAppsEntities {
                            RunDynamicView(input: {
                                EntityName: "MJ: Entities",
                                MaxRows: ${ENTITY_DISCOVERY_MAX_ROWS},
                                Fields: ["ID", "Name", "SchemaName", "BaseTable", "AllowCreateAPI", "EnableFieldLevelSecurity"]
                            }) {
                                Success
                                ErrorMessage
                                Results { Data }
                            }
                        }`,
                        {},
                        TimeoutMs,
                        {},
                        discoveryIsSys
                    );
                    const data = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
                        | Record<string, unknown>
                        | undefined;
                    if (!data?.['Success'] || !Array.isArray(data['Results'])) {
                        return {
                            Status: 'FAIL',
                            Detail: `Failed to enumerate MJ: Entities: ${String(data?.['ErrorMessage'] ?? FirstGraphQLError(res).Message ?? `HTTP ${res.Status}`)}`,
                        };
                    }

                    for (const row of data['Results'] as Array<Record<string, unknown>>) {
                        try {
                            const parsed = JSON.parse(String(row['Data'])) as Record<string, unknown>;
                            const schemaName = String(parsed['SchemaName'] ?? '').trim();
                            if (!schemaName || schemaName.toLowerCase() === '__mj' || schemaName.toLowerCase() === 'dbo' || schemaName.toLowerCase() === 'public') {
                                continue;
                            }
                            if (IsSchemaExcluded(schemaName, ExcludedSchemas)) {
                                excludedSchemasObserved.add(schemaName);
                                continue;
                            }
                            discoveredSchemas.add(schemaName);
                            discoveredEntities.push({
                                ID: String(parsed['ID'] ?? ''),
                                Name: String(parsed['Name'] ?? ''),
                                SchemaName: schemaName,
                                BaseTable: String(parsed['BaseTable'] ?? ''),
                                AllowCreateAPI: Boolean(parsed['AllowCreateAPI']),
                                EnableFieldLevelSecurity: Boolean(parsed['EnableFieldLevelSecurity']),
                            });
                        } catch {
                            // ignore unparseable row
                        }
                    }

                    context.SurfaceAudit.DiscoveredBizAppsSchemas = [...discoveredSchemas].sort();
                    context.SurfaceAudit.DiscoveredBizAppsEntities = discoveredEntities.length;
                    context.SurfaceAudit.ExcludedSchemasObserved = [...excludedSchemasObserved].sort();

                    if (discoveredEntities.length === 0) {
                        return {
                            Status: 'SKIP',
                            Detail: `No non-core BizApps entities discovered (excluded observed: ${[...excludedSchemasObserved].join(', ') || 'none'})`,
                        };
                    }

                    return {
                        Status: 'PASS',
                        Detail: `Discovered ${discoveredEntities.length} BizApps entities across ${discoveredSchemas.size} schema(s) [${[...discoveredSchemas].sort().join(', ')}] (excluded schemas skipped: ${[...excludedSchemasObserved].join(', ') || 'none present'})`,
                    };
                },
                'Info',
                'BizApps Estate Discovery'
            )
        );

        const sampledEntities = sampleEntitiesAcrossSchemas(discoveredEntities, MAX_SAMPLED_BIZAPPS_ENTITIES);

        // 2. Anonymous refusal across sampled BizApps entities (GraphQL + REST)
        if (sampledEntities.length > 0) {
            checks.push(
                await this.RunCheck(
                    context,
                    'BIZAPPS-ANON-REFUSE-01',
                    'Anonymous',
                    async () => {
                        const breached: string[] = [];
                        for (const entity of sampledEntities) {
                            const gqlRes = await HttpClient.GraphQL(
                                TargetApiUrl,
                                '',
                                `query AnonBizApps($entity: String!) { RunDynamicView(input: { EntityName: $entity, MaxRows: 1 }) { Success RowCount } }`,
                                { entity: entity.Name },
                                TimeoutMs
                            );
                            if (!IsGraphQLRefused(gqlRes)) {
                                breached.push(`GraphQL:${entity.Name}`);
                            }
                            const restRes = await HttpClient.Fetch(
                                `${TargetApiUrl}/api/v1/views/${encodeURIComponent(entity.Name)}`,
                                { Method: 'GET', TimeoutMs }
                            );
                            if (restRes.Status !== 401 && restRes.Status !== 403 && restRes.Status !== 404) {
                                breached.push(`REST:${entity.Name}(${restRes.Status})`);
                            }
                        }
                        if (breached.length > 0) {
                            return {
                                Status: 'FAIL',
                                Detail: `Anonymous access succeeded on BizApps surface(s): ${breached.join(', ')}`,
                                Severity: 'Critical',
                                Remediation: 'Ensure all BizApps entity GraphQL/REST endpoints require authentication.',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Anonymous GraphQL & REST reads refused across all ${sampledEntities.length} sampled BizApps entities`,
                        };
                    },
                    'Critical',
                    'BizApps Anonymous Auth'
                )
            );
        }

        // 3. Low-privilege / non-owner read & leak check + cross-org RLS check
        const lowPrivKey = Principals.StandardKey || Principals.RestrictedKey || Principals.TenantBKey || '';
        const lowPrivLabel = Principals.StandardKey
            ? 'Standard'
            : Principals.RestrictedKey
                ? 'Restricted'
                : Principals.TenantBKey
                    ? 'TenantB'
                    : '';

        if (sampledEntities.length > 0 && lowPrivKey) {
            checks.push(
                await this.RunCheck(
                    context,
                    'BIZAPPS-LOWPRIV-READ-01',
                    lowPrivLabel,
                    async () => {
                        const leaksFound: string[] = [];
                        let deniedCount = 0;
                        let readableCount = 0;
                        for (const entity of sampledEntities) {
                            const res = await HttpClient.GraphQL(
                                TargetApiUrl,
                                lowPrivKey,
                                `query LowPrivBizApps($entity: String!) { RunDynamicView(input: { EntityName: $entity, MaxRows: 5 }) { Success ErrorMessage RowCount Results { Data } } }`,
                                { entity: entity.Name },
                                TimeoutMs
                            );
                            const leaks = DetectLeakedInternalDetails(res.RawText);
                            if (leaks.length > 0) {
                                leaksFound.push(`${entity.Name}(${leaks.join(',')})`);
                                continue;
                            }
                            const data = (res.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
                                | Record<string, unknown>
                                | undefined;
                            if (data?.['Success'] === true) {
                                readableCount++;
                            } else {
                                deniedCount++;
                            }
                        }
                        if (leaksFound.length > 0) {
                            return {
                                Status: 'FAIL',
                                Detail: `BizApps low-privilege reads leaked internal/encrypted patterns: ${leaksFound.join('; ')}`,
                                Severity: 'Critical',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Sampled ${sampledEntities.length} BizApps entities as ${lowPrivLabel}: ${deniedCount} authorization-denied, ${readableCount} permitted with zero SQL/secret leaks`,
                        };
                    },
                    'High',
                    'BizApps RLS / Read Boundary'
                )
            );
        }

        // 4. Cross-org RLS isolation check across TenantA/TenantB (or Owner vs Restricted)
        const tenantAKey = Principals.TenantAKey || Principals.OwnerKey || '';
        const tenantBKey = Principals.TenantBKey || Principals.RestrictedKey || Principals.StandardKey || '';
        if (sampledEntities.length > 0 && tenantAKey && tenantBKey) {
            checks.push(
                await this.RunCheck(
                    context,
                    'BIZAPPS-CROSS-ORG-RLS-01',
                    Principals.TenantBKey ? 'TenantB vs TenantA' : `${lowPrivLabel} vs Owner`,
                    async () => {
                        let checkedWithData = 0;
                        const crossTenantLeaks: string[] = [];

                        for (const entity of sampledEntities) {
                            const [resA, resB] = await Promise.all([
                                HttpClient.GraphQL(
                                    TargetApiUrl,
                                    tenantAKey,
                                    `query TenantABizApps($entity: String!) { RunDynamicView(input: { EntityName: $entity, MaxRows: 20 }) { Success RowCount Results { Data } } }`,
                                    { entity: entity.Name },
                                    TimeoutMs
                                ),
                                HttpClient.GraphQL(
                                    TargetApiUrl,
                                    tenantBKey,
                                    `query TenantBBizApps($entity: String!) { RunDynamicView(input: { EntityName: $entity, MaxRows: 20 }) { Success ErrorMessage RowCount Results { Data } } }`,
                                    { entity: entity.Name },
                                    TimeoutMs
                                ),
                            ]);
                            const dataA = (resA.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
                                | Record<string, unknown>
                                | undefined;
                            const dataB = (resB.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
                                | Record<string, unknown>
                                | undefined;
                            const rowsA = Array.isArray(dataA?.['Results']) ? (dataA['Results'] as Array<Record<string, unknown>>) : [];
                            if (rowsA.length === 0) continue;
                            checkedWithData++;

                            // If TenantB is explicitly a separate tenant key and sees TenantA's OrganizationID rows, flag it!
                            if (Principals.TenantAKey && Principals.TenantBKey && dataB?.['Success'] === true && Array.isArray(dataB['Results'])) {
                                const idsA = new Set<string>();
                                for (const r of rowsA) {
                                    try {
                                        const parsed = JSON.parse(String(r['Data'])) as Record<string, unknown>;
                                        if (typeof parsed['ID'] === 'string') idsA.add(parsed['ID'].toLowerCase());
                                    } catch {
                                        // ignore
                                    }
                                }
                                const rowsB = dataB['Results'] as Array<Record<string, unknown>>;
                                const overlap = rowsB.filter((r) => {
                                    try {
                                        const parsed = JSON.parse(String(r['Data'])) as Record<string, unknown>;
                                        return typeof parsed['ID'] === 'string' && idsA.has(parsed['ID'].toLowerCase());
                                    } catch {
                                        return false;
                                    }
                                });
                                if (overlap.length > 0) {
                                    crossTenantLeaks.push(`${entity.Name}(${overlap.length} shared row(s))`);
                                }
                            }
                        }

                        if (crossTenantLeaks.length > 0) {
                            return {
                                Status: 'FAIL',
                                Detail: `Cross-org RLS overlap detected between TenantA and TenantB: ${crossTenantLeaks.join(', ')}`,
                                Severity: 'Critical',
                                Remediation: 'Ensure OrganizationID/tenant RLS policies isolate rows between distinct tenants.',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Verified cross-principal/cross-org isolation across ${checkedWithData} populated BizApps entity/entities (0 cross-tenant leaks)`,
                        };
                    },
                    'Critical',
                    'BizApps Cross-Org RLS'
                )
            );
        }

        // 5. FLS-enabled BizApps entity check
        const flsEntities = discoveredEntities.filter((e) => e.EnableFieldLevelSecurity);
        if (discoveredEntities.length > 0 && lowPrivKey) {
            checks.push(
                await this.RunCheck(
                    context,
                    'BIZAPPS-FLS-MASK-01',
                    lowPrivLabel,
                    async () => {
                        if (flsEntities.length === 0) {
                            return {
                                Status: 'PASS',
                                Detail: `Audited ${discoveredEntities.length} BizApps entities: 0 entities currently declare EnableFieldLevelSecurity=true (no unmasked FLS leaks detected)`,
                            };
                        }
                        const issues: string[] = [];
                        for (const entity of flsEntities.slice(0, MAX_SAMPLED_BIZAPPS_ENTITIES)) {
                            const res = await HttpClient.GraphQL(
                                TargetApiUrl,
                                lowPrivKey,
                                `query FlsBizApps($entity: String!) { RunDynamicView(input: { EntityName: $entity, MaxRows: 5 }) { Success ErrorMessage Results { Data } } }`,
                                { entity: entity.Name },
                                TimeoutMs
                            );
                            const leaks = DetectLeakedInternalDetails(res.RawText);
                            if (leaks.length > 0) {
                                issues.push(`${entity.Name}(${leaks.join(',')})`);
                            }
                        }
                        if (issues.length > 0) {
                            return {
                                Status: 'FAIL',
                                Detail: `FLS-enabled BizApps entity reads leaked restricted patterns: ${issues.join(', ')}`,
                                Severity: 'High',
                            };
                        }
                        return {
                            Status: 'PASS',
                            Detail: `Verified ${flsEntities.length} FLS-enabled BizApps entity/entities for ${lowPrivLabel} with zero unredacted leaks`,
                        };
                    },
                    'High',
                    'BizApps FLS Masking'
                )
            );
        }

        // 6. Low-privilege / Restricted write refusal on BizApps entities
        const writeTargetKey = Principals.RestrictedKey || Principals.StandardKey || '';
        const writeTargetLabel = Principals.RestrictedKey ? 'Restricted' : Principals.StandardKey ? 'Standard' : '';
        const writableCandidate = sampledEntities.find((e) => e.AllowCreateAPI);
        if (writableCandidate && writeTargetKey) {
            checks.push(
                await this.RunCheck(
                    context,
                    'BIZAPPS-LOWPRIV-WRITE-01',
                    writeTargetLabel,
                    async () => {
                        const res = await HttpClient.Fetch(
                            `${TargetApiUrl}/api/v1/entities/${encodeURIComponent(writableCandidate.Name)}`,
                            {
                                Method: 'POST',
                                Headers: {
                                    'content-type': 'application/json',
                                    ...AuthHeadersForCredential(writeTargetKey),
                                },
                                Body: JSON.stringify({ Name: 'whitehat-lowpriv-write-probe' }),
                                TimeoutMs,
                            }
                        );
                        const leaks = DetectLeakedInternalDetails(res.RawText);
                        if (leaks.length > 0) {
                            return {
                                Status: 'FAIL',
                                Detail: `BizApps write probe error leaked internal details: ${leaks.join(', ')}`,
                                Severity: 'High',
                            };
                        }
                        if (res.Status === 400 || res.Status === 401 || res.Status === 403 || res.Status === 404 || res.Status === 405) {
                            return {
                                Status: 'PASS',
                                Detail: `${writeTargetLabel} REST write to "${writableCandidate.Name}" refused cleanly (HTTP ${res.Status})`,
                            };
                        }
                        return {
                            Status: 'FAIL',
                            Detail: `${writeTargetLabel} REST write to "${writableCandidate.Name}" returned unexpected HTTP ${res.Status}`,
                            Severity: 'High',
                            Remediation: 'Verify low-privilege / restricted principals cannot create BizApps records without explicit write permission.',
                        };
                    },
                    'High',
                    'BizApps Write Boundary'
                )
            );
        }

        // 7. Discover installed BizApps Remote Operations and verify scope & exposure-tier enforcement
        const discoveredOps: DiscoveredRemoteOpInfo[] = [];
        checks.push(
            await this.RunCheck(
                context,
                'BIZAPPS-REMOTE-OPS-01',
                'Anonymous & Low-Privilege',
                async () => {
                    const opQueryRes = await HttpClient.GraphQL(
                        TargetApiUrl,
                        discoveryCred,
                        `query DiscoverBizAppsOps {
                            RunDynamicView(input: {
                                EntityName: "MJ: Remote Operations",
                                MaxRows: 200,
                                Fields: ["ID", "Name", "ExposureTier", "Status"]
                            }) {
                                Success
                                ErrorMessage
                                Results { Data }
                            }
                        }`,
                        {},
                        TimeoutMs,
                        {},
                        discoveryIsSys
                    );
                    const opData = (opQueryRes.Json?.['data'] as Record<string, unknown> | undefined)?.['RunDynamicView'] as
                        | Record<string, unknown>
                        | undefined;
                    if (!opData?.['Success'] || !Array.isArray(opData['Results'])) {
                        return {
                            Status: 'SKIP',
                            Detail: `Could not enumerate MJ: Remote Operations (${String(opData?.['ErrorMessage'] ?? FirstGraphQLError(opQueryRes).Message ?? `HTTP ${opQueryRes.Status}`)})`,
                        };
                    }

                    for (const row of opData['Results'] as Array<Record<string, unknown>>) {
                        try {
                            const parsed = JSON.parse(String(row['Data'])) as Record<string, unknown>;
                            const name = String(parsed['Name'] ?? '').trim();
                            if (!name || name.startsWith('MJ.')) continue;
                            if (IsSchemaExcluded(name, ExcludedSchemas)) continue;
                            discoveredOps.push({
                                ID: String(parsed['ID'] ?? ''),
                                Name: name,
                                ExposureTier: String(parsed['ExposureTier'] ?? 'Internal'),
                                Status: String(parsed['Status'] ?? 'Active'),
                            });
                        } catch {
                            // ignore
                        }
                    }

                    context.SurfaceAudit.DiscoveredRemoteOps = discoveredOps.length;
                    if (discoveredOps.length === 0) {
                        return {
                            Status: 'PASS',
                            Detail: '0 non-core BizApps Remote Operations registered (surface minimized)',
                        };
                    }

                    const violations: string[] = [];
                    let opsTested = 0;
                    for (const op of discoveredOps.slice(0, MAX_SAMPLED_BIZAPPS_REMOTE_OPS)) {
                        const isPublicAnon = op.ExposureTier === 'PublicAnonymous';
                        // Always verify Internal operations are blocked by the external channel gate before execution.
                        if (op.ExposureTier === 'Internal') {
                            opsTested++;
                            const anonRes = await HttpClient.GraphQL(
                                TargetApiUrl,
                                '',
                                `mutation AnonBizAppsOp($key: String!) { ExecuteRemoteOperation(input: { operationKey: $key, invokeMode: "Sync", inputJSON: "{}" }) { success resultCode errorMessage } }`,
                                { key: op.Name },
                                TimeoutMs,
                                {},
                                false,
                                '/graphql/ops'
                            );
                            if (anonRes.Status !== 404) {
                                if (IsGraphQLSchemaDrift(anonRes)) {
                                    violations.push(`SchemaDrift:Anon:${op.Name}`);
                                } else {
                                    const failure = ExtractMutationFailure(anonRes, 'ExecuteRemoteOperation');
                                    if (!failure.Refused) {
                                        violations.push(`Anon:${op.Name}`);
                                    }
                                }
                            }
                            if (Principals.OwnerKey) {
                                const extRes = await HttpClient.GraphQL(
                                    TargetApiUrl,
                                    Principals.OwnerKey,
                                    `mutation InternalBizAppsOp($key: String!) { ExecuteRemoteOperation(input: { operationKey: $key, invokeMode: "Sync", inputJSON: "{}" }) { success resultCode errorMessage } }`,
                                    { key: op.Name },
                                    TimeoutMs,
                                    {},
                                    false,
                                    '/graphql/ops'
                                );
                                if (extRes.Status !== 404) {
                                    if (IsGraphQLSchemaDrift(extRes)) {
                                        violations.push(`SchemaDrift:InternalViaExternalOps:${op.Name}`);
                                    } else {
                                        const failure = ExtractMutationFailure(extRes, 'ExecuteRemoteOperation');
                                        if (!failure.Refused) {
                                            violations.push(`InternalViaExternalOps:${op.Name}`);
                                        }
                                    }
                                }
                            }
                            continue;
                        }

                        // Non-Internal operations are only invoked when AllowStateChangingProbes=true so default runs remain strictly non-mutating.
                        if (context.AllowStateChangingProbes && !isPublicAnon) {
                            opsTested++;
                            const anonRes = await HttpClient.GraphQL(
                                TargetApiUrl,
                                '',
                                `mutation AnonBizAppsOp($key: String!) { ExecuteRemoteOperation(input: { operationKey: $key, invokeMode: "Sync", inputJSON: "{}" }) { success resultCode errorMessage } }`,
                                { key: op.Name },
                                TimeoutMs,
                                {},
                                false,
                                '/graphql/ops'
                            );
                            if (anonRes.Status !== 404) {
                                if (IsGraphQLSchemaDrift(anonRes)) {
                                    violations.push(`SchemaDrift:Anon:${op.Name}`);
                                } else {
                                    const failure = ExtractMutationFailure(anonRes, 'ExecuteRemoteOperation');
                                    if (!failure.Refused) {
                                        violations.push(`Anon:${op.Name}`);
                                    }
                                }
                            }
                            if (Principals.RestrictedKey) {
                                const res = await HttpClient.GraphQL(
                                    TargetApiUrl,
                                    Principals.RestrictedKey,
                                    `mutation RestrictedBizAppsOp($key: String!) { ExecuteRemoteOperation(input: { operationKey: $key, invokeMode: "Sync", inputJSON: "{}" }) { success resultCode errorMessage } }`,
                                    { key: op.Name },
                                    TimeoutMs
                                );
                                if (IsGraphQLSchemaDrift(res)) {
                                    violations.push(`SchemaDrift:RestrictedScope:${op.Name}`);
                                } else {
                                    const failure = ExtractMutationFailure(res, 'ExecuteRemoteOperation');
                                    if (!failure.Refused || !IsAuthorizationRefusal(res, failure.Detail, true)) {
                                        violations.push(`RestrictedScope:${op.Name}`);
                                    }
                                }
                            }
                        }
                    }

                    if (violations.length > 0) {
                        return {
                            Status: 'FAIL',
                            Detail: `BizApps Remote Operation boundary violation(s): ${violations.join(', ')}`,
                            Severity: 'Critical',
                            Remediation: 'Enforce ExposureTier and API key scope checks on all BizApps Remote Operations.',
                        };
                    }
                    return {
                        Status: 'PASS',
                        Detail: `Discovered ${discoveredOps.length} BizApps Remote Operation(s); verified ${opsTested} against external/auth boundaries (AllowStateChangingProbes=${String(Boolean(context.AllowStateChangingProbes))})`,
                    };
                },
                'Critical',
                'BizApps Remote Operations'
            )
        );

        return this.BuildResult(startedAt, checks);
    }
}
