/**
 * @fileoverview Core Graph, Semantic, Web, and Plugin source providers for Record Digests.
 * Enforces identity disambiguation thresholds (holding < threshold candidates out of prose),
 * untrusted evidence sanitization, and parent limit ceilings.
 * @module @memberjunction/record-digests-engine
 */

import { RunView } from '@memberjunction/core';
import type { MJRecordDigestTypeSourceEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { RecordDigestSecurityService } from '../RecordDigestSecurityService.js';
import {
    ComputeEvidenceFingerprint,
    RecordDigestSourceProviderRegistry,
    SanitizeUntrustedEvidenceText,
    type IRecordDigestSourceProvider,
    type RecordDigestCollectionContext,
    type RecordDigestCollectionResult,
    type RecordDigestDisambiguationCandidate,
    type RecordDigestEvidenceItem,
    type RecordDigestSourceValidationResult,
} from '@memberjunction/record-digests-base';

/** Candidate item supplied by a semantic or web lookup before identity thresholding. */
export interface ExternalCandidateInput {
    CandidateID: string;
    DisplayName: string;
    SourceURI?: string | null;
    Title: string;
    RawExcerpt: string;
    SourceDateISO?: string | null;
    MatchScore: number;
    MatchReason: string;
    CostUSD?: number;
}

/** Injectable lookup runner for deterministic tests or live web/semantic integrations. */
export type ExternalCandidateRunner = (
    context: RecordDigestCollectionContext,
) => Promise<ExternalCandidateInput[]>;

/**
 * Splits raw external/semantic candidates by `effectiveThreshold = max(source, type)`:
 * - `MatchScore >= effectiveThreshold` → confirmed approved `Evidence`
 * - `MatchScore < effectiveThreshold` → held in `HeldCandidates` (NEVER merged into dossier prose!)
 */
export function PartitionCandidatesByIdentityThreshold(
    candidates: readonly ExternalCandidateInput[],
    context: RecordDigestCollectionContext,
    sourceKind: 'Semantic' | 'Web',
): { Evidence: RecordDigestEvidenceItem[]; HeldCandidates: RecordDigestDisambiguationCandidate[]; CostUSD: number } {
    const threshold = Math.max(
        context.Source.IdentityThreshold ?? context.Limits.IdentityMatchThreshold,
        context.Limits.IdentityMatchThreshold,
    );
    const maxRecords = Math.min(context.Source.MaxRecords ?? context.RemainingRecords, context.RemainingRecords);
    const observedAtISO = new Date().toISOString();
    const evidence: RecordDigestEvidenceItem[] = [];
    const held: RecordDigestDisambiguationCandidate[] = [];
    // H9: Sum ALL runner candidate expenditure BEFORE evidence truncation so ceilings cannot be hidden by MaxRecords!
    let totalCost = 0;
    for (const c of candidates) {
        totalCost += Math.max(0, c.CostUSD ?? 0);
    }

    for (const c of candidates) {
        if (evidence.length >= maxRecords) {
            break;
        }
        const sanitizedExcerpt = SanitizeUntrustedEvidenceText(c.RawExcerpt);
        if (c.MatchScore < threshold) {
            held.push({
                CandidateID: c.CandidateID,
                DisplayName: SanitizeUntrustedEvidenceText(c.DisplayName, 200),
                SourceKey: context.Source.SourceKey,
                SourceURI: c.SourceURI ?? null,
                MatchScore: c.MatchScore,
                Threshold: threshold,
                Reason: `${c.MatchReason} (score ${c.MatchScore.toFixed(2)} < ${threshold.toFixed(2)} threshold)`,
                ExcerptPreview: sanitizedExcerpt.slice(0, 280),
                Status: 'Pending',
            });
            continue;
        }

        // H8: Keep SourceURI intact on its dedicated column and store an injective, bounded candidate
        // locator (`kind:encodedCandidateId`) so distinct candidates never collide or exceed nvarchar(500).
        const encodedCand = encodeURIComponent(c.CandidateID);
        const locator =
            encodedCand.length <= 460
                ? `${sourceKind}:${encodedCand}`
                : `${sourceKind}:sha256:${ComputeEvidenceFingerprint(c.CandidateID, c.SourceURI ?? '', c.SourceDateISO ?? null)}`;
        evidence.push({
            EvidenceID: `${context.Source.SourceKey}:${c.CandidateID}`,
            SourceKey: context.Source.SourceKey,
            SourceKind: sourceKind,
            OwnerApp: context.Source.OwnerApp,
            SourceURI: c.SourceURI ?? null,
            EvidenceLocator: locator,
            Title: SanitizeUntrustedEvidenceText(c.Title, 240),
            ExcerptText: sanitizedExcerpt,
            SourceDateISO: c.SourceDateISO ?? null,
            ObservedAtISO: observedAtISO,
            TrustTier: context.Source.TrustTier,
            IdentityStatus: 'Confirmed',
            ConfidenceScore: c.MatchScore,
            AccessRuleLabel: sourceKind === 'Web' ? 'Sanitized Confirmed External Web' : 'Confirmed Semantic Match',
            ContentFingerprint: ComputeEvidenceFingerprint(locator, sanitizedExcerpt, c.SourceDateISO),
        });
    }

    return { Evidence: evidence, HeldCandidates: held, CostUSD: totalCost };
}

/** Collects confirmed `MJ: Record Links` graph relationships under the intersection BuildUser. */
export class GraphDigestSourceProvider implements IRecordDigestSourceProvider {
    public readonly ProviderKey = 'core.graph';
    public readonly ProviderVersion = '1.0.0';
    public readonly SupportedKinds = ['Graph'] as const;

    public ValidateConfiguration(_source: MJRecordDigestTypeSourceEntity): RecordDigestSourceValidationResult {
        return { Valid: true, Errors: [] };
    }

    public async Collect(context: RecordDigestCollectionContext): Promise<RecordDigestCollectionResult> {
        const maxRecords = Math.min(context.Source.MaxRecords ?? context.RemainingRecords, context.RemainingRecords);
        if (maxRecords <= 0) {
            return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0, LimitHit: 'Record Limit' };
        }
        const rv = RunView.FromMetadataProvider(context.Provider);
        const res = await rv.RunView<{
            ID: string;
            LinkType: string;
            LinkText: string | null;
            TargetEntityID: string;
            TargetRecordID: string;
            __mj_UpdatedAt?: Date;
        }>(
            {
                EntityName: 'MJ: Record Links',
                Fields: ['ID', 'LinkType', 'LinkText', 'TargetEntityID', 'TargetRecordID', '__mj_UpdatedAt'],
                ExtraFilter: context.Source.FilterExpression?.trim()
                    ? `(SourceEntityID = '${EscapeSQLString(context.TargetEntityID)}' AND SourceRecordID = '${EscapeSQLString(context.TargetRecordID)}') AND (${context.Source.FilterExpression.trim()})`
                    : `SourceEntityID = '${EscapeSQLString(context.TargetEntityID)}' AND SourceRecordID = '${EscapeSQLString(context.TargetRecordID)}'`,
                MaxRows: maxRecords,
                ResultType: 'simple',
            },
            context.BuildUser,
        );
        if (!res.Success || !res.Results) {
            return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0 };
        }

        const observedAtISO = new Date().toISOString();
        const evidence: RecordDigestEvidenceItem[] = [];
        const excludedEntities = new Set((context.Profile.ExcludedEntityNames ?? []).map((e) => e.trim().toLowerCase()));
        const excludedRecords = new Set((context.Profile.ExcludedRecordIDs ?? []).map((r) => r.trim().toLowerCase()));
        const audienceUser = RecordDigestSecurityService.BuildAudiencePrincipal(context.ReaderRoleID, context.Provider);
        if (!audienceUser) {
            return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0 };
        }
        const linksEntity = context.Provider.EntityByName('MJ: Record Links');
        if (!linksEntity || !linksEntity.GetUserPermisions(audienceUser).CanRead) {
            return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0 };
        }
        if (RecordDigestSecurityService.EntityHasReadRLS(linksEntity)) {
            return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0 };
        }
        for (const rawRow of res.Results) {
            const projectedLink = RecordDigestSecurityService.ProjectRowForBuildAndAudience(
                context.Provider,
                linksEntity,
                rawRow as unknown as Record<string, unknown>,
                context.BuildUser,
                audienceUser,
            );
            if (!projectedLink) {
                continue;
            }
            const linkId = typeof projectedLink['ID'] === 'string' ? projectedLink['ID'] : '';
            const targetEntityId = typeof projectedLink['TargetEntityID'] === 'string' ? projectedLink['TargetEntityID'] : '';
            const targetRecordId = typeof projectedLink['TargetRecordID'] === 'string' ? projectedLink['TargetRecordID'] : '';
            const linkType = typeof projectedLink['LinkType'] === 'string' ? projectedLink['LinkType'] : 'Related';
            const linkText = typeof projectedLink['LinkText'] === 'string' ? projectedLink['LinkText'] : null;
            const updatedAtRaw = projectedLink['__mj_UpdatedAt'];
            if (!linkId || !targetEntityId || !targetRecordId) {
                continue;
            }
            const row = {
                ID: linkId,
                LinkType: linkType,
                LinkText: linkText,
                TargetEntityID: targetEntityId,
                TargetRecordID: targetRecordId,
                __mj_UpdatedAt: updatedAtRaw instanceof Date || typeof updatedAtRaw === 'string' ? updatedAtRaw : undefined,
            };
            const targetEntity = context.Provider.EntityByID(row.TargetEntityID);
            if (!targetEntity || !targetEntity.GetUserPermisions(context.BuildUser).CanRead || !targetEntity.GetUserPermisions(audienceUser).CanRead) {
                continue;
            }
            // C1: Exclude RLS-protected target entities from shared role-scoped digests and verify BuildUser target-row readability.
            if (RecordDigestSecurityService.EntityHasReadRLS(targetEntity)) {
                continue;
            }
            const buildCanReadTarget = await RecordDigestSecurityService.CanReadRootRecord(
                targetEntity.ID,
                row.TargetRecordID,
                context.BuildUser,
                context.Provider,
            );
            if (!buildCanReadTarget) {
                continue;
            }
            if (excludedEntities.has(targetEntity.Name.toLowerCase())) {
                continue;
            }
            const compositeRef = `${targetEntity.Name}:${row.TargetRecordID}`.toLowerCase();
            if (excludedRecords.has(row.TargetRecordID.toLowerCase()) || excludedRecords.has(compositeRef)) {
                continue;
            }
            const excerpt = SanitizeUntrustedEvidenceText(
                `Confirmed graph link (${row.LinkType}) to ${targetEntity.Name} (${row.TargetRecordID})${row.LinkText ? `: ${row.LinkText}` : ''}`,
            );
            const locator = `RecordLink:${row.ID}`;
            const sourceDateISO = row.__mj_UpdatedAt ? new Date(row.__mj_UpdatedAt).toISOString() : null;
            evidence.push({
                EvidenceID: `${context.Source.SourceKey}:${row.ID}`,
                SourceKey: context.Source.SourceKey,
                SourceKind: 'Graph',
                OwnerApp: context.Source.OwnerApp,
                SourceEntityID: row.TargetEntityID,
                SourceEntityName: targetEntity.Name,
                SourceRecordID: row.TargetRecordID,
                EvidenceLocator: locator,
                Title: `${row.LinkType} · ${targetEntity.Name}`,
                ExcerptText: excerpt,
                SourceDateISO: sourceDateISO,
                ObservedAtISO: observedAtISO,
                TrustTier: context.Source.TrustTier,
                IdentityStatus: 'Confirmed',
                ConfidenceScore: 0.9,
                AccessRuleLabel: 'Confirmed Graph Edge',
                ContentFingerprint: ComputeEvidenceFingerprint(locator, excerpt, sourceDateISO),
            });
        }

        return {
            Evidence: evidence,
            HeldCandidates: [],
            CostUSD: 0,
            RecordsExamined: res.Results.length,
            RevocationDependencies: [
                { ScopeKind: 'App', ScopeKey: context.Source.OwnerApp },
                { ScopeKind: 'Source', ScopeKey: context.Source.SourceKey },
            ],
        };
    }
}

/** Semantic candidate provider holding matches below `IdentityMatchThreshold` (default 0.85). */
export class SemanticDigestSourceProvider implements IRecordDigestSourceProvider {
    public readonly ProviderKey = 'core.semantic';
    public readonly ProviderVersion = '1.0.0';
    public readonly SupportedKinds = ['Semantic'] as const;
    private runner?: ExternalCandidateRunner;

    public SetRunner(runner: ExternalCandidateRunner | undefined): void {
        this.runner = runner;
    }

    public ValidateConfiguration(_source: MJRecordDigestTypeSourceEntity): RecordDigestSourceValidationResult {
        return { Valid: true, Errors: [] };
    }

    public async Collect(context: RecordDigestCollectionContext): Promise<RecordDigestCollectionResult> {
        if (!this.runner) {
            return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0 };
        }
        const candidates = await this.runner(context);
        const partitioned = PartitionCandidatesByIdentityThreshold(candidates, context, 'Semantic');
        return {
            ...partitioned,
            RecordsExamined: candidates.length,
            RevocationDependencies: [
                { ScopeKind: 'App', ScopeKey: context.Source.OwnerApp },
                { ScopeKind: 'Source', ScopeKey: context.Source.SourceKey },
            ],
        };
    }
}

/** External Web source provider with untrusted HTML/prompt sanitization & identity disambiguation holds. */
export class WebDigestSourceProvider implements IRecordDigestSourceProvider {
    public readonly ProviderKey = 'core.web';
    public readonly ProviderVersion = '1.0.0';
    public readonly SupportedKinds = ['Web'] as const;
    private runner?: ExternalCandidateRunner;

    public SetRunner(runner: ExternalCandidateRunner | undefined): void {
        this.runner = runner;
    }

    public ValidateConfiguration(_source: MJRecordDigestTypeSourceEntity): RecordDigestSourceValidationResult {
        return { Valid: true, Errors: [] };
    }

    public async Collect(context: RecordDigestCollectionContext): Promise<RecordDigestCollectionResult> {
        if (!this.runner) {
            return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0 };
        }
        const candidates = await this.runner(context);
        const partitioned = PartitionCandidatesByIdentityThreshold(candidates, context, 'Web');
        return {
            ...partitioned,
            RecordsExamined: candidates.length,
            RevocationDependencies: [
                { ScopeKind: 'App', ScopeKey: context.Source.OwnerApp },
                { ScopeKind: 'Source', ScopeKey: context.Source.SourceKey },
            ],
        };
    }
}

/** Dispatches `Plugin` sources to registered OpenApp providers while enforcing parent limit ceilings. */
export class PluginDigestSourceProvider implements IRecordDigestSourceProvider {
    public readonly ProviderKey = 'core.plugin-dispatcher';
    public readonly ProviderVersion = '1.0.0';
    public readonly SupportedKinds = ['Plugin'] as const;

    public ValidateConfiguration(source: MJRecordDigestTypeSourceEntity): RecordDigestSourceValidationResult {
        if (!source.ProviderKey?.trim()) {
            return { Valid: false, Errors: [`Plugin source '${source.SourceKey}' requires a ProviderKey.`] };
        }
        return { Valid: true, Errors: [] };
    }

    public async Collect(context: RecordDigestCollectionContext): Promise<RecordDigestCollectionResult> {
        const key = context.Source.ProviderKey?.trim();
        if (!key) {
            return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0 };
        }
        const plugin = RecordDigestSourceProviderRegistry.Instance.Get(key);
        if (!plugin || plugin === this) {
            return { Evidence: [], HeldCandidates: [], CostUSD: 0, RecordsExamined: 0 };
        }
        const rawResult = await plugin.Collect(context);
        const maxRecords = Math.min(context.Source.MaxRecords ?? context.RemainingRecords, context.RemainingRecords);
        const threshold = Math.max(
            context.Source.IdentityThreshold ?? context.Limits.IdentityMatchThreshold,
            context.Limits.IdentityMatchThreshold,
        );

        const safeEvidence: RecordDigestEvidenceItem[] = [];
        const safeHeld: RecordDigestDisambiguationCandidate[] = [...rawResult.HeldCandidates];

        for (const item of rawResult.Evidence) {
            if (safeEvidence.length >= maxRecords) break;
            const sanitized = SanitizeUntrustedEvidenceText(item.ExcerptText);
            if (item.IdentityStatus !== 'Internal' && item.ConfidenceScore < threshold) {
                safeHeld.push({
                    CandidateID: item.EvidenceID,
                    DisplayName: item.Title,
                    SourceKey: context.Source.SourceKey,
                    SourceURI: item.SourceURI ?? null,
                    MatchScore: item.ConfidenceScore,
                    Threshold: threshold,
                    Reason: `Plugin candidate below threshold (${item.ConfidenceScore.toFixed(2)} < ${threshold.toFixed(2)})`,
                    ExcerptPreview: sanitized.slice(0, 280),
                    Status: 'Pending',
                });
                continue;
            }
            safeEvidence.push({
                ...item,
                SourceKey: context.Source.SourceKey,
                OwnerApp: context.Source.OwnerApp,
                ExcerptText: sanitized,
                ContentFingerprint: item.ContentFingerprint || ComputeEvidenceFingerprint(item.EvidenceLocator, sanitized, item.SourceDateISO),
            });
        }

        return {
            ...rawResult,
            Evidence: safeEvidence,
            HeldCandidates: safeHeld,
            RevocationDependencies: [
                ...(rawResult.RevocationDependencies ?? []),
                { ScopeKind: 'App', ScopeKey: context.Source.OwnerApp },
                { ScopeKind: 'Source', ScopeKey: context.Source.SourceKey },
            ],
        };
    }
}
