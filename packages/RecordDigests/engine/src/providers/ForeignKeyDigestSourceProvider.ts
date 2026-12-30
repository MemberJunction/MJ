/**
 * @fileoverview ForeignKey source provider for Record Digests. Enforces an explicit
 * edge allowlist on `DependencyGraphWalker` — every unlisted relationship returns `'Skip'`.
 * @module @memberjunction/record-digests-engine
 */

import { CompositeKey } from '@memberjunction/core';
import { RecordDigestSecurityService } from '../RecordDigestSecurityService.js';
import type { MJRecordDigestTypeSourceEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { DependencyGraphWalker, type DependencyNode, type EdgePolicyDecision, type GraphEdgeCandidate } from '@memberjunction/record-graph';
import {
    ComputeEvidenceFingerprint,
    SanitizeUntrustedEvidenceText,
    type IRecordDigestSourceProvider,
    type RecordDigestCollectionContext,
    type RecordDigestCollectionResult,
    type RecordDigestEvidenceItem,
    type RecordDigestSourceValidationResult,
} from '@memberjunction/record-digests-base';

/** Parses a comma-separated `PathExpression` into normalized allowlisted entity/field rules. */
export function ParseExplicitForeignKeyAllowlist(
    pathExpression: string | null | undefined,
    sourceEntityName?: string | null,
): { Entities: ReadonlySet<string>; QualifiedEdges: ReadonlySet<string> } {
    const entities = new Set<string>();
    const qualified = new Set<string>();
    if (sourceEntityName?.trim()) {
        entities.add(sourceEntityName.trim().toLowerCase());
    }
    if (pathExpression?.trim()) {
        for (const raw of pathExpression.split(',')) {
            const token = raw.trim().toLowerCase();
            if (!token) continue;
            if (token.includes('.')) {
                qualified.add(token);
            } else {
                entities.add(token);
            }
        }
    }
    return { Entities: entities, QualifiedEdges: qualified };
}

/**
 * Evaluates a `DependencyGraphWalker` candidate edge strictly against an explicit allowlist.
 * Unlisted edges are ALWAYS denied (`'Skip'`) — never relies on walker's default-deep traversal.
 */
export function EvaluateExplicitForeignKeyEdgePolicy(
    candidate: GraphEdgeCandidate,
    allowlist: { Entities: ReadonlySet<string>; QualifiedEdges: ReadonlySet<string> },
): EdgePolicyDecision {
    const targetName = candidate.TargetEntityName.trim().toLowerCase();
    const qualified = `${targetName}.${candidate.JoinField.trim().toLowerCase()}`;
    if (allowlist.QualifiedEdges.has(qualified) || allowlist.Entities.has(targetName)) {
        return 'Deep';
    }
    return 'Skip';
}

/**
 * Collects approved foreign-key related records via `DependencyGraphWalker` under a strict
 * explicit allowlist, depth/record bounds, and field-level security projection.
 */
export class ForeignKeyDigestSourceProvider implements IRecordDigestSourceProvider {
    public readonly ProviderKey = 'core.foreign-key';
    public readonly ProviderVersion = '1.0.0';
    public readonly SupportedKinds = ['ForeignKey'] as const;

    public ValidateConfiguration(source: MJRecordDigestTypeSourceEntity): RecordDigestSourceValidationResult {
        const errors: string[] = [];
        if (!source.PathExpression?.trim() && !source.SourceEntityID) {
            errors.push(`ForeignKey source '${source.SourceKey}' MUST declare an explicit PathExpression or SourceEntityID allowlist.`);
        }
        return { Valid: errors.length === 0, Errors: errors };
    }

    public async Collect(context: RecordDigestCollectionContext): Promise<RecordDigestCollectionResult> {
        const sourceEntity = context.Source.SourceEntityID
            ? context.Provider.EntityByID(context.Source.SourceEntityID)
            : undefined;
        const allowlist = ParseExplicitForeignKeyAllowlist(context.Source.PathExpression, sourceEntity?.Name);

        // Fail closed: no explicit allowlist -> return zero evidence rather than crawling all FKs.
        if (allowlist.Entities.size === 0 && allowlist.QualifiedEdges.size === 0) {
            return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0 };
        }

        const rootEntity = context.Provider.EntityByName(context.TargetEntityName);
        if (!rootEntity) {
            return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0 };
        }

        const effectiveMaxDepth = Math.min(
            context.Source.MaxDepth ?? context.Limits.MaxDepth,
            context.Limits.MaxDepth,
        );
        const effectiveMaxRecords = Math.min(
            context.Source.MaxRecords ?? context.RemainingRecords,
            context.RemainingRecords,
        );
        if (effectiveMaxRecords <= 0) {
            return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0, LimitHit: 'Record Limit' };
        }

        const walker = new DependencyGraphWalker(context.Provider);
        const rootKey = CompositeKey.FromURLSegment(rootEntity, context.TargetRecordID);
        const rootNode = await walker.WalkDependents(
            context.TargetEntityName,
            rootKey,
            {
                MaxDepth: effectiveMaxDepth,
                RequireTrackRecordChanges: false,
                IncludeSubtypes: false,
                FollowHierarchies: false,
                IncludeSoftLinks: false,
                EdgePolicy: (candidate) => EvaluateExplicitForeignKeyEdgePolicy(candidate, allowlist),
            },
            context.BuildUser,
        );

        const audienceUser = RecordDigestSecurityService.BuildAudiencePrincipal(context.ReaderRoleID, context.Provider);
        if (!audienceUser) {
            return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0 };
        }
        const evidence: RecordDigestEvidenceItem[] = [];
        let examined = 0;
        const observedAtISO = new Date().toISOString();
        const queue: DependencyNode[] = [...(rootNode.Children ?? [])];

        while (queue.length > 0 && evidence.length < effectiveMaxRecords) {
            if (Date.now() > context.DeadlineEpochMs) {
                return { Evidence: evidence, HeldCandidates: [], CostUSD: 0, RecordsExamined: examined, LimitHit: 'Time Limit' };
            }
            const node = queue.shift()!;
            examined += 1;

            const nodeEntity = context.Provider.EntityByName(node.EntityName);
            if (!nodeEntity) continue;
            if (this.isExcluded(nodeEntity.Name, node.RecordKey.ToCompactURLSegment(), context)) continue;

            const recordKeyStrPre = node.RecordKey.ToCompactURLSegment();
            const rlsFilters = (nodeEntity as unknown as { RowLevelSecurityFilters?: unknown[] }).RowLevelSecurityFilters;
            if (Array.isArray(rlsFilters) && rlsFilters.length > 0) {
                const canAudienceReadRow = await RecordDigestSecurityService.CanReadRootRecord(
                    nodeEntity.ID,
                    recordKeyStrPre,
                    audienceUser,
                    context.Provider,
                );
                if (!canAudienceReadRow) continue;
            }
            const rawData = (node.RecordData ?? {}) as Record<string, unknown>;
            const flsProjected = RecordDigestSecurityService.ProjectRowForBuildAndAudience(
                context.Provider,
                nodeEntity,
                rawData,
                context.BuildUser,
                audienceUser,
            );
            if (!flsProjected) continue;
            const allowedSubset = this.pickAllowedFields(flsProjected, context.AllowedFields);
            const excerpt = SanitizeUntrustedEvidenceText(this.formatRecordSummary(nodeEntity.Name, allowedSubset));
            if (!excerpt) continue;

            const recordKeyStr = node.RecordKey.ToCompactURLSegment();
            const locator = `${nodeEntity.Name}:${recordKeyStr}`;
            const sourceDateISO = this.extractDateISO(flsProjected);
            evidence.push({
                EvidenceID: `${context.Source.SourceKey}:${recordKeyStr}`,
                SourceKey: context.Source.SourceKey,
                SourceKind: 'ForeignKey',
                OwnerApp: context.Source.OwnerApp,
                SourceEntityID: nodeEntity.ID,
                SourceEntityName: nodeEntity.Name,
                SourceRecordID: recordKeyStr,
                EvidenceLocator: locator,
                Title: `${nodeEntity.Name} (${recordKeyStr})`,
                ExcerptText: excerpt,
                SourceDateISO: sourceDateISO,
                ObservedAtISO: observedAtISO,
                TrustTier: context.Source.TrustTier,
                IdentityStatus: 'Internal',
                ConfidenceScore: 1.0,
                AccessRuleLabel: 'Explicit FK Allowlist + FLS',
                ContentFingerprint: ComputeEvidenceFingerprint(locator, excerpt, sourceDateISO),
            });

            if (node.Children && node.Children.length > 0) {
                queue.push(...node.Children);
            }
        }

        const limitHit = queue.length > 0 ? 'Record Limit' : null;
        return {
            Evidence: evidence,
            HeldCandidates: [],
            CostUSD: 0,
            RecordsExamined: examined,
            LimitHit: limitHit,
            RevocationDependencies: [
                { ScopeKind: 'App', ScopeKey: context.Source.OwnerApp },
                { ScopeKind: 'Source', ScopeKey: context.Source.SourceKey },
                ...(sourceEntity ? [{ ScopeKind: 'Entity' as const, ScopeKey: sourceEntity.ID }] : []),
            ],
        };
    }

    private isExcluded(entityName: string, recordId: string, context: RecordDigestCollectionContext): boolean {
        const lowerEnt = entityName.trim().toLowerCase();
        if (context.Profile.ExcludedEntityNames?.some((e) => e.trim().toLowerCase() === lowerEnt)) {
            return true;
        }
        if (context.Profile.ExcludedRecordIDs?.some((id) => UUIDsEqual(id, recordId) || id === recordId)) {
            return true;
        }
        return false;
    }

    private pickAllowedFields(
        projected: Record<string, unknown>,
        allowedFields: readonly string[],
    ): Record<string, unknown> {
        if (!allowedFields || allowedFields.length === 0) {
            return projected;
        }
        const allowSet = new Set(allowedFields.map((f) => f.trim().toLowerCase()));
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(projected)) {
            if (allowSet.has(k.toLowerCase())) {
                out[k] = v;
            }
        }
        return out;
    }

    private formatRecordSummary(entityName: string, fields: Record<string, unknown>): string {
        const pairs = Object.entries(fields)
            .filter(([, v]) => v !== null && v !== undefined && String(v).trim().length > 0)
            .slice(0, 12)
            .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
        return pairs.length > 0 ? `${entityName} — ${pairs.join('; ')}` : '';
    }

    private extractDateISO(fields: Record<string, unknown>): string | null {
        const candidate = fields['__mj_UpdatedAt'] ?? fields['UpdatedAt'] ?? fields['__mj_CreatedAt'] ?? fields['CreatedAt'];
        if (!candidate) return null;
        const d = candidate instanceof Date ? candidate : new Date(String(candidate));
        return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
}
