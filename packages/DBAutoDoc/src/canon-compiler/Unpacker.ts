/**
 * Step 9 v2 — Stage 1: Container-Free Unpacking Along `Generic ↔ Specific` + Initial `E` Peel.
 *
 * Unpacks heterogeneous organizational inputs `I = (DB, Docs, Notes, Reports, Queries)` into
 * uniform sanitized atoms positioned along the `Generic (1.0) <-> Specific (0.0)` spectrum,
 * enforcing:
 *   - §0 Error Quarantine FIRST (`Observed = True Signal + E`) at `(Slice, Attribute)` grain
 *   - §2 Scale-Invariant Regime Detection (Effect Size + Significance + External Doc Override —
 *     zero `32-bit MDL` magic cutoffs!)
 *   - §5 Privacy Boundary (`ScopeDefault`, sensitive-column exclusion, k-anonymous enum gating,
 *     zero raw rows to LLMs, PII scrubbing)
 */

import type { ColumnDefinition, DatabaseDocumentation, TableDefinition } from '../types/state.js';
import { MemberColumns } from '../types/organic-keys.js';
import type { UnstructuredCanonSource } from '../generators/CanonEmitter.js';
import {
    EpistemicSanitizer,
    FilterKAnonymousEnumValues,
    IsBlobOrBinaryType,
    IsSensitiveColumnName,
} from './Sanitizer.js';
import type {
    AggregateErrorObservation,
    AggregateRegimeObservation,
    CompilerPrivacyConfig,
    CrossingLink,
    EpistemicAtom,
} from './types.js';

export interface UnpackedTableProfile {
    SchemaName: string;
    TableName: string;
    QualifiedName: string;
    RowCount: number;
    Description: string;
    RoleHint: 'actor' | 'transaction' | 'line-item' | 'lookup' | 'snapshot' | 'log' | 'general';
    ParentSelfRefColumn?: string;
    SelfRefKind?: 'org-hierarchy' | 'reversal-amendment-chain';
    DateColumns: string[];
    SafeEnumColumns: Array<{ ColumnName: string; AllowedValues: string[] }>;
    ExposedColumns: ColumnDefinition[];
    IsLegacyNamed: boolean;
    LegacyBaseCandidate?: string;
    AtomIds: string[];
}

export interface UnpackedDocClaim {
    ClaimId: string;
    SourceId: string;
    SourceTitle: string;
    SourceType: UnstructuredCanonSource['sourceType'];
    Term: string;
    Definition: string;
    SqlPredicate?: string;
    GenericityScore: number;
    MatchedTables: string[];
    AtomId: string;
}

export interface UnpackedInputUniverse {
    DatabaseName: string;
    Tables: UnpackedTableProfile[];
    TablesByQualified: Map<string, UnpackedTableProfile>;
    Links: CrossingLink[];
    DocClaims: UnpackedDocClaim[];
    InitialErrorIdsByTable: Map<string, string[]>;
    InitialKnownIdsByTable: Map<string, string[]>;
    InitialUKLocalIdsByTable: Map<string, string[]>;
    InitialUKValleyIdsByTable: Map<string, string[]>;
    GlobalUnmappedValleyIds: string[];
}

const LEGACY_SUFFIX_RE = /^(.+?)[_\s-]?(legacy|old|archive|archived|bak|backup|v1|deprecated|staging)$/i;
const LEGACY_PREFIX_RE = /^(legacy|old|archive|archived|bak|tmp|staging)[_\s-]?(.+)$/i;
const DISCRIMINATOR_COL_RE =
    /(status|type|kind|category|tier|class|flag|code|region|currency|modality|is_?[a-z0-9_]+)$/i;
const DATE_TYPE_RE = /(date|time|timestamp)/i;
const SELF_PARENT_RE = /(parent_?id|parent[a-z]*id|receives_?benefits_?from|reports_?to|manager_?id|umbrella)/i;
const SELF_REVERSAL_RE = /(reverse|replace|amend|void|correct|supersede|prior|original|cancel)/i;
const SENTINEL_DATE_STRINGS = new Set(['1900-01-01', '1970-01-01', '1976-01-01', '1992-06-15', '9999-12-31', '0001-01-01']);

export function SlugifyId(input: string): string {
    return input
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 88);
}

/**
 * Unpacks all structured & unstructured inputs into sanitized atoms and structural links,
 * strictly peeling `E_0` defects before semantic inference.
 */
export function UnpackInputUniverse(params: {
    DatabaseDoc: DatabaseDocumentation;
    UnstructuredSources: readonly UnstructuredCanonSource[];
    RegimeObservations: readonly AggregateRegimeObservation[];
    ErrorObservations: readonly AggregateErrorObservation[];
    Privacy: CompilerPrivacyConfig;
    Sanitizer: EpistemicSanitizer;
}): UnpackedInputUniverse {
    const { DatabaseDoc, UnstructuredSources, RegimeObservations, ErrorObservations, Privacy, Sanitizer } = params;

    const excludedSchemas = new Set((Privacy.ExcludedSchemas ?? []).map((s) => s.toLowerCase()));
    const hiddenByTable = new Map<string, Set<string>>();
    for (const [tbl, cols] of Object.entries(Privacy.HiddenFieldsByTable ?? {})) {
        hiddenByTable.set(tbl.toLowerCase(), new Set(cols.map((c) => c.toLowerCase())));
    }

    const tables: UnpackedTableProfile[] = [];
    const tablesByQualified = new Map<string, UnpackedTableProfile>();
    const tablesByLowerName = new Map<string, UnpackedTableProfile>();
    const initialErrorIdsByTable = new Map<string, string[]>();
    const initialKnownIdsByTable = new Map<string, string[]>();
    const initialUKLocalIdsByTable = new Map<string, string[]>();
    const initialUKValleyIdsByTable = new Map<string, string[]>();

    const pushMap = (map: Map<string, string[]>, key: string, id: string): void => {
        const list = map.get(key) ?? [];
        if (!list.includes(id)) list.push(id);
        map.set(key, list);
    };

    // 1. Unpack structured DB tables + apply §5 Privacy/ScopeDefault + peel initial E_0
    for (const schema of DatabaseDoc.schemas ?? []) {
        if (excludedSchemas.has(schema.name.toLowerCase())) continue;
        for (const table of schema.tables ?? []) {
            const qualified = `${schema.name}.${table.name}`;
            const hiddenCols = hiddenByTable.get(qualified.toLowerCase()) ?? hiddenByTable.get(table.name.toLowerCase());
            const exposedColumns: ColumnDefinition[] = [];
            const dateColumns: string[] = [];
            const safeEnumColumns: Array<{ ColumnName: string; AllowedValues: string[] }> = [];
            let parentSelfRefColumn: string | undefined;

            for (const col of table.columns ?? []) {
                const isExplicitHidden = hiddenCols?.has(col.name.toLowerCase()) ?? false;
                if (isExplicitHidden || IsSensitiveColumnName(col.name) || IsBlobOrBinaryType(col.dataType)) {
                    Sanitizer.RecordHiddenFieldExcluded(1);
                    continue;
                }
                exposedColumns.push(col);

                if (DATE_TYPE_RE.test(col.dataType) || /date$|_at$|timestamp/i.test(col.name)) {
                    dateColumns.push(col.name);
                }

                // Detect self-referential hierarchy columns (parent/umbrella structure)
                if (
                    SELF_PARENT_RE.test(col.name) ||
                    (col.isForeignKey &&
                        col.foreignKeyReferences &&
                        col.foreignKeyReferences.table.toLowerCase() === table.name.toLowerCase())
                ) {
                    parentSelfRefColumn = col.name;
                }

                // Peel dead 100%-null columns onto Track E FIRST (§0 Rule 2)
                const nullPct = col.statistics?.nullPercentage;
                if (typeof nullPct === 'number' && nullPct >= 99.9 && table.rowCount > 0) {
                    const errAtom = Sanitizer.AdmitAtom({
                        Id: `err:dead-col:${SlugifyId(qualified)}:${SlugifyId(col.name)}`,
                        Track: 'E',
                        Category: 'data-hygiene-defect',
                        Title: `Dead 100%-NULL column \`${qualified}.${col.name}\``,
                        Statement: `Column \`${col.name}\` on \`${qualified}\` is ${nullPct.toFixed(1)}% NULL across ${table.rowCount.toLocaleString()} rows; quarantined onto hygiene track E so downstream queries and regime discovery ignore it.`,
                        Target: { EntityOrTable: qualified, Attribute: col.name },
                        SourceKind: 'dq-peel',
                        GenericityScore: 0.1,
                        ImpactScore: 0.35,
                        SurpriseScore: 0.25,
                        Witness: {
                            Summary: `${nullPct.toFixed(1)}% NULL across ${table.rowCount.toLocaleString()} rows`,
                            RowCount: table.rowCount,
                            AffectedShare: nullPct / 100,
                        },
                        DerivedFromIds: [],
                        RequiresHumanApproval: true,
                    });
                    pushMap(initialErrorIdsByTable, qualified, errAtom.Id);
                    continue;
                }

                // Peel obvious sentinel dates from column statistics onto Track E (only if not already covered by a data-driven ErrorObservation)
                const hasExplicitSentinelObs = ErrorObservations.some(
                    (e) =>
                        e.DefectKind === 'sentinel-date' &&
                        e.TableQualified.toLowerCase() === qualified.toLowerCase() &&
                        e.Attribute.toLowerCase() === col.name.toLowerCase(),
                );
                const minVal = col.statistics?.min !== undefined ? String(col.statistics.min).slice(0, 10) : undefined;
                const maxVal = col.statistics?.max !== undefined ? String(col.statistics.max).slice(0, 10) : undefined;
                for (const boundary of hasExplicitSentinelObs ? [] : [minVal, maxVal]) {
                    if (boundary && SENTINEL_DATE_STRINGS.has(boundary) && DATE_TYPE_RE.test(col.dataType)) {
                        const sentinelAtom = Sanitizer.AdmitAtom({
                            Id: `err:sentinel-date:${SlugifyId(qualified)}:${SlugifyId(col.name)}:${boundary}`,
                            Track: 'E',
                            Category: 'data-hygiene-defect',
                            Title: `Sentinel placeholder date '${boundary}' in \`${qualified}.${col.name}\``,
                            Statement: `Detected placeholder date boundary '${boundary}' in \`${qualified}.${col.name}\`. Exclude '${boundary}' in date-window filters and lifecycle calculations.`,
                            SqlPredicate: `${col.name} <> '${boundary}'`,
                            Target: { EntityOrTable: qualified, Attribute: col.name },
                            SourceKind: 'dq-peel',
                            GenericityScore: 0.15,
                            ImpactScore: 0.72,
                            SurpriseScore: 0.65,
                            Witness: {
                                Summary: `Placeholder boundary '${boundary}' detected on date column \`${col.name}\``,
                                RowCount: table.rowCount,
                            },
                            DerivedFromIds: [],
                            RequiresHumanApproval: true,
                        });
                        pushMap(initialErrorIdsByTable, qualified, sentinelAtom.Id);
                    }
                }

                // Apply §5 k-Anonymous Enum Gate before letting any literal categorical value enter analysis
                const rawEnumVals = extractRawEnumValues(col);
                if (rawEnumVals.length >= 2 || col.valueListVerdict?.isEnum === true || DISCRIMINATOR_COL_RE.test(col.name)) {
                    const valueCounts = buildValueCountMap(col);
                    const isGoverned =
                        (Array.isArray(col.possibleValues) && col.possibleValues.length > 0) ||
                        col.valueListVerdict?.isEnum === true;
                    const gated = FilterKAnonymousEnumValues({
                        ColumnName: col.name,
                        RawValues: rawEnumVals,
                        ValueCounts: valueCounts,
                        IsGovernedEnum: isGoverned,
                        Privacy,
                    });
                    Sanitizer.RecordEnumValuesSuppressed(gated.SuppressedCount);
                    if (gated.AllowedValues.length >= 2) {
                        safeEnumColumns.push({ ColumnName: col.name, AllowedValues: gated.AllowedValues });
                    }
                }
            }

            const legacyBase = extractLegacyBaseName(table.name);
            const desc = Sanitizer.ScrubText((table.userDescription || table.description || '').trim());
            const roleHint = inferTableRole(table, exposedColumns);
            const selfRefKind: UnpackedTableProfile['SelfRefKind'] = parentSelfRefColumn
                ? SELF_REVERSAL_RE.test(parentSelfRefColumn) ||
                  (roleHint !== 'actor' && !SELF_PARENT_RE.test(parentSelfRefColumn))
                    ? 'reversal-amendment-chain'
                    : 'org-hierarchy'
                : undefined;

            // Seed known declared table entity atom into K
            const entityAtom = Sanitizer.AdmitAtom({
                Id: `k:entity:${SlugifyId(qualified)}`,
                Track: 'K',
                Category: 'entity-definition',
                Title: humanizeName(table.name),
                Statement:
                    desc ||
                    `Schema entity backed by \`${qualified}\` (${table.rowCount.toLocaleString()} rows, ${exposedColumns.length} AI-visible columns).`,
                Target: { EntityOrTable: qualified },
                SourceKind: 'declared-schema',
                GenericityScore: 0.2,
                ImpactScore: Math.min(1, 0.35 + Math.log10(Math.max(10, table.rowCount)) / 8),
                SurpriseScore: 0.1,
                Witness: {
                    Summary: `Declared table \`${qualified}\` with ${table.rowCount.toLocaleString()} rows and ${exposedColumns.length} exposed columns`,
                    RowCount: table.rowCount,
                },
                DerivedFromIds: [],
                RequiresHumanApproval: true,
            });
            pushMap(initialKnownIdsByTable, qualified, entityAtom.Id);

            // Undocumented multi-valued discriminator columns start in UK_local (never K!)
            for (const enumCol of safeEnumColumns) {
                if (!DISCRIMINATOR_COL_RE.test(enumCol.ColumnName)) continue;
                const colObj = exposedColumns.find((c) => c.name === enumCol.ColumnName);
                const colDesc = (colObj?.userDescription || colObj?.description || '').trim();
                const alreadyDocumentsPolicy = /\b(exclude|only\s+include|default\s+filter|canonical\s+filter)\b/i.test(colDesc);
                if (!alreadyDocumentsPolicy) {
                    const ukAtom = Sanitizer.AdmitAtom({
                        Id: `uk:disc:${SlugifyId(qualified)}:${SlugifyId(enumCol.ColumnName)}`,
                        Track: 'UK_local',
                        Category: 'behavioral-regime',
                        Title: `Undocumented inclusion policy on \`${qualified}.${enumCol.ColumnName}\``,
                        Statement: `Column \`${enumCol.ColumnName}\` on \`${qualified}\` carries ${enumCol.AllowedValues.length} distinct business codes (${enumCol.AllowedValues.slice(0, 6).join(', ')}) with no documented KPI inclusion/exclusion rule.`,
                        Target: { EntityOrTable: qualified, Attribute: enumCol.ColumnName },
                        SourceKind: 'ungrounded-regime',
                        GenericityScore: 0.25,
                        ImpactScore: table.rowCount >= 1_000 ? 0.78 : 0.52,
                        SurpriseScore: 0.45,
                        Witness: {
                            Summary: `${enumCol.AllowedValues.length} k-anonymous codes on ${table.rowCount.toLocaleString()}-row table with no documented filter policy`,
                            RowCount: table.rowCount,
                        },
                        DerivedFromIds: [entityAtom.Id],
                        RequiresHumanApproval: true,
                    });
                    pushMap(initialUKLocalIdsByTable, qualified, ukAtom.Id);
                }
            }

            const profile: UnpackedTableProfile = {
                SchemaName: schema.name,
                TableName: table.name,
                QualifiedName: qualified,
                RowCount: table.rowCount,
                Description: desc,
                RoleHint: roleHint,
                ParentSelfRefColumn: parentSelfRefColumn,
                SelfRefKind: selfRefKind,
                DateColumns: dateColumns,
                SafeEnumColumns: safeEnumColumns,
                ExposedColumns: exposedColumns,
                IsLegacyNamed: Boolean(legacyBase),
                LegacyBaseCandidate: legacyBase ?? undefined,
                AtomIds: [entityAtom.Id],
            };
            tables.push(profile);
            tablesByQualified.set(qualified.toLowerCase(), profile);
            tablesByLowerName.set(table.name.toLowerCase(), profile);
        }
    }

    // 2. Unpack explicit AggregateErrorObservations at (Slice, Attribute) grain (§6.2!)
    for (const errObs of ErrorObservations) {
        const atomId = `err:obs:${SlugifyId(errObs.ObservationId)}`;
        const share = errObs.TotalRows > 0 ? errObs.AffectedRows / errObs.TotalRows : 0;
        const siblingNote = errObs.UnaffectedSiblingAttribute
            ? ` (Attribute-slice isolation: sibling attribute \`${errObs.UnaffectedSiblingAttribute}\` remains clean/valid on these exact rows!)`
            : '';
        const errAtom = Sanitizer.AdmitAtom({
            Id: atomId,
            Track: errObs.DefectKind === 'zeroed-migration-cell' ? 'E' : 'E',
            Category: 'data-hygiene-defect',
            Title: `${humanizeName(errObs.DefectKind)} on \`${errObs.TableQualified}.${errObs.Attribute}\``,
            Statement: `${errObs.Detail}${siblingNote}`,
            SqlPredicate: errObs.SlicePredicate,
            Target: {
                EntityOrTable: errObs.TableQualified,
                SlicePredicate: errObs.SlicePredicate,
                Attribute: errObs.Attribute,
            },
            SourceKind: 'dq-peel',
            GenericityScore: 0.2,
            ImpactScore: Math.min(0.95, 0.5 + share),
            SurpriseScore: errObs.DefectKind === 'zeroed-migration-cell' || errObs.DefectKind === 'stale-stored-status' ? 0.85 : 0.6,
            Witness: {
                Summary: `${errObs.AffectedRows.toLocaleString()} / ${errObs.TotalRows.toLocaleString()} rows (${(share * 100).toFixed(1)}%) affected on attribute \`${errObs.Attribute}\``,
                RowCount: errObs.AffectedRows,
                AffectedShare: share,
            },
            DerivedFromIds: [],
            RequiresHumanApproval: true,
        });
        pushMap(initialErrorIdsByTable, errObs.TableQualified, errAtom.Id);

        // §6.2 Attribute-Slice Isolation: if a zeroed migration cell leaves a sibling attribute valid
        // (e.g. Attendance=K while Price=$0), emit an explicit UK_valley socket on the zeroed attribute
        // while keeping the sibling attribute valid!
        if (errObs.DefectKind === 'zeroed-migration-cell' && errObs.UnaffectedSiblingAttribute) {
            const valleyAtom = Sanitizer.AdmitAtom({
                Id: `ukv:cell-migration:${SlugifyId(errObs.ObservationId)}`,
                Track: 'UK_valley',
                Category: 'missing-source-socket',
                Title: `Missing original \`${errObs.Attribute}\` on migrated \`${errObs.TableQualified}\` slice`,
                Statement: `${errObs.AffectedRows.toLocaleString()} rows in \`${errObs.TableQualified}\` carry valid \`${errObs.UnaffectedSiblingAttribute}\` (Track K) but zeroed/missing \`${errObs.Attribute}\` from migration — original monetary/source values live in a legacy/external system.`,
                SqlPredicate: errObs.SlicePredicate,
                Target: {
                    EntityOrTable: errObs.TableQualified,
                    SlicePredicate: errObs.SlicePredicate,
                    Attribute: errObs.Attribute,
                },
                SourceKind: 'evidential-cliff',
                GenericityScore: 0.3,
                ImpactScore: 0.88,
                SurpriseScore: 0.9,
                Witness: {
                    Summary: `${errObs.AffectedRows.toLocaleString()} migrated rows have valid \`${errObs.UnaffectedSiblingAttribute}\` but zeroed \`${errObs.Attribute}\``,
                    RowCount: errObs.AffectedRows,
                    AffectedShare: share,
                },
                ValleySocket: {
                    SocketId: `socket:cell:${SlugifyId(errObs.ObservationId)}`,
                    EntityScope: `${errObs.TableQualified} (${errObs.SlicePredicate ?? 'migrated slice'}) — attribute \`${errObs.Attribute}\` only`,
                    EstimatedMissingVolume: errObs.AffectedRows,
                    SuspectedOrigin: 'Legacy source system whose transactional amounts were not migrated into the modern warehouse',
                    CliffEvidence: [
                        `${errObs.AffectedRows.toLocaleString()} rows zeroed on \`${errObs.Attribute}\` while \`${errObs.UnaffectedSiblingAttribute}\` remains populated`,
                    ],
                    SafeRegionQualification: `Safe for \`${errObs.UnaffectedSiblingAttribute}\` counts; split out migrated rows before \`${errObs.Attribute}\` revenue/pricing analysis`,
                },
                DerivedFromIds: [],
                RequiresHumanApproval: true,
            });
            pushMap(initialUKValleyIdsByTable, errObs.TableQualified, valleyAtom.Id);
        }
    }

    // 3. Unpack Scale-Invariant Behavioral Regime Observations (NO 32-bit MDL cutoff!)
    for (const obs of RegimeObservations) {
        const isZeroSlice = obs.SliceMetricMean === 0 && obs.BaselineMetricMean !== 0;
        const rawRatio = isZeroSlice
            ? 10.0
            : obs.BaselineMetricMean !== 0
              ? Math.max(
                    Math.abs(obs.SliceMetricMean / obs.BaselineMetricMean),
                    Math.abs(obs.BaselineMetricMean / obs.SliceMetricMean),
                )
              : obs.SliceMetricMean !== 0
                ? 5.0
                : 1.0;
        const ratio = Math.min(100, rawRatio);
        const divergenceLabel = isZeroSlice
            ? `zero-valued ${obs.TargetMetricColumn} vs baseline ${obs.BaselineMetricMean.toFixed(2)}`
            : `${ratio.toFixed(1)}× ${obs.TargetMetricColumn} divergence`;

        // Scale-invariant acceptance: Effect Size + Significance, OR External Doc Override (catches even 8 Board Fellows!)
        const passesEffectSize =
            obs.EffectSizeEtaSq >= 0.04 || ratio >= 1.8 || (obs.NullRateShift ?? 0) >= 0.2;
        const passesSignificance = obs.PValue <= 0.01 && obs.SliceRowCount >= 5;
        const passesExternalOverride = Boolean(obs.IsMentionedInDocs) && obs.SliceRowCount >= 1;

        if (!((passesEffectSize && passesSignificance) || passesExternalOverride)) {
            continue;
        }

        const share = obs.TotalRowCount > 0 ? obs.SliceRowCount / obs.TotalRowCount : 0;
        const surprise = Math.min(
            0.98,
            0.45 +
                Math.min(0.3, Math.log2(Math.max(1, ratio)) * 0.12) +
                (share < 0.15 ? 0.18 : 0.05) +
                (obs.IsMentionedInDocs ? 0.1 : 0),
        );
        const impact = Math.min(0.98, 0.5 + Math.min(0.35, obs.EffectSizeEtaSq * 1.2) + (share >= 0.02 ? 0.12 : 0.06));

        const regimeAtom = Sanitizer.AdmitAtom({
            Id: `uk:regime:${SlugifyId(obs.ObservationId)}`,
            Track: 'UK_local',
            Category: 'behavioral-regime',
            Title: `Distinct cohort \`${obs.SliceLabel}\` on \`${obs.TableQualified}\` (${divergenceLabel})`,
            Statement: `Slice \`${obs.SlicePredicate}\` (${obs.SliceRowCount.toLocaleString()} rows, ${(share * 100).toFixed(1)}% of table) diverges sharply on \`${obs.TargetMetricColumn}\` (mean ${obs.SliceMetricMean.toFixed(2)} vs baseline ${obs.BaselineMetricMean.toFixed(2)}, η²=${obs.EffectSizeEtaSq.toFixed(2)}). Inclusion in KPIs is unverified until corroborated.`,
            SqlPredicate: obs.SlicePredicate,
            Target: {
                EntityOrTable: obs.TableQualified,
                SlicePredicate: obs.SlicePredicate,
                Attribute: obs.DiscriminatorColumn,
            },
            SourceKind: 'ungrounded-regime',
            GenericityScore: 0.3,
            ImpactScore: impact,
            SurpriseScore: surprise,
            Witness: {
                Summary: `${obs.SliceRowCount.toLocaleString()} rows (${(share * 100).toFixed(1)}%), ${divergenceLabel}, η²=${obs.EffectSizeEtaSq.toFixed(2)}, p=${obs.PValue.toExponential(1)}`,
                RowCount: obs.SliceRowCount,
                AffectedShare: share,
                EffectSize: obs.EffectSizeEtaSq,
                PValueOrStability: obs.PValue,
                RatioOrLift: ratio,
            },
            DerivedFromIds: [],
            RequiresHumanApproval: true,
        });
        pushMap(initialUKLocalIdsByTable, obs.TableQualified, regimeAtom.Id);
    }

    // 4. Unpack Structural Links (Declared FKs + DBAutoDoc Organic Keys + Legacy Pair Links)
    const links: CrossingLink[] = [];
    const seenLinkKeys = new Set<string>();

    const addLink = (link: CrossingLink): void => {
        const key = `${link.FromTable.toLowerCase()}.${link.FromColumn.toLowerCase()}->${link.ToTable.toLowerCase()}.${link.ToColumn.toLowerCase()}`;
        if (seenLinkKeys.has(key)) return;
        seenLinkKeys.add(key);
        links.push(link);
    };

    for (const tp of tables) {
        for (const col of tp.ExposedColumns) {
            if (!col.isForeignKey || !col.foreignKeyReferences) continue;
            const ref = col.foreignKeyReferences;
            const targetQual = `${ref.schema}.${ref.table}`;
            const targetProfile = tablesByQualified.get(targetQual.toLowerCase());
            if (!targetProfile || targetProfile.QualifiedName === tp.QualifiedName) continue;

            const fanOut =
                targetProfile.RowCount > 0 ? Math.max(1, tp.RowCount / Math.max(1, targetProfile.RowCount)) : 1;
            addLink({
                FromTable: tp.QualifiedName,
                FromColumn: col.name,
                ToTable: targetProfile.QualifiedName,
                ToColumn: ref.column,
                ContainmentRatio: 0.98,
                TargetUniqueness: 1.0,
                FanOutRatio: Number(fanOut.toFixed(2)),
                IsCurrentStateOnlyTrap: false,
                Source: 'declared-fk',
            });

            // Declared FK is a Known structural edge in K
            const fkAtom = Sanitizer.AdmitAtom({
                Id: `k:fk:${SlugifyId(tp.QualifiedName)}:${SlugifyId(col.name)}:${SlugifyId(targetProfile.QualifiedName)}`,
                Track: 'K',
                Category: 'relationship-bridge',
                Title: `Join \`${tp.QualifiedName}.${col.name}\` → \`${targetProfile.QualifiedName}.${ref.column}\``,
                Statement: `Declared foreign key from \`${tp.QualifiedName}.${col.name}\` to \`${targetProfile.QualifiedName}.${ref.column}\` (approx ${fanOut.toFixed(1)}:1 fan-out).`,
                Target: {
                    EntityOrTable: tp.QualifiedName,
                    Attribute: col.name,
                    Relation: `${tp.QualifiedName} -> ${targetProfile.QualifiedName}`,
                },
                SourceKind: 'declared-schema',
                GenericityScore: 0.22,
                ImpactScore: 0.55,
                SurpriseScore: 0.1,
                Witness: {
                    Summary: `Declared FK with ~${fanOut.toFixed(1)}:1 cardinality`,
                    RowCount: tp.RowCount,
                    RatioOrLift: fanOut,
                },
                DerivedFromIds: [],
                RequiresHumanApproval: true,
            });
            pushMap(initialKnownIdsByTable, tp.QualifiedName, fkAtom.Id);
        }

        // Legacy/archive pair heuristic -> UK_local preference guess (never auto-K!)
        if (tp.IsLegacyNamed && tp.LegacyBaseCandidate) {
            const modern = tablesByLowerName.get(tp.LegacyBaseCandidate.toLowerCase());
            if (modern && modern.QualifiedName !== tp.QualifiedName) {
                addLink({
                    FromTable: modern.QualifiedName,
                    FromColumn: 'ID',
                    ToTable: tp.QualifiedName,
                    ToColumn: 'ID',
                    ContainmentRatio: 0.8,
                    TargetUniqueness: 1.0,
                    FanOutRatio: 1.0,
                    IsCurrentStateOnlyTrap: false,
                    Source: 'inferred-overlap',
                });
                const legacyGuess = Sanitizer.AdmitAtom({
                    Id: `uk:legacy-pref:${SlugifyId(modern.QualifiedName)}:${SlugifyId(tp.QualifiedName)}`,
                    Track: 'UK_local',
                    Category: 'exploratory-guess',
                    Title: `Prefer \`${modern.QualifiedName}\` over legacy \`${tp.QualifiedName}\`?`,
                    Statement: `\`${tp.QualifiedName}\` appears to be an archive/legacy counterpart of \`${modern.QualifiedName}\`. Confirm whether reporting should exclude \`${tp.QualifiedName}\` or bridge pre-cutover history across it.`,
                    Target: {
                        EntityOrTable: modern.QualifiedName,
                        Relation: `${modern.QualifiedName} Preferred Over ${tp.QualifiedName}`,
                    },
                    SourceKind: 'ungrounded-regime',
                    GenericityScore: 0.45,
                    ImpactScore: 0.82,
                    SurpriseScore: 0.58,
                    Witness: {
                        Summary: `Legacy counterpart naming + schema co-location (${modern.RowCount.toLocaleString()} vs ${tp.RowCount.toLocaleString()} rows)`,
                        RowCount: tp.RowCount,
                    },
                    DerivedFromIds: [],
                    RequiresHumanApproval: true,
                });
                pushMap(initialUKLocalIdsByTable, modern.QualifiedName, legacyGuess.Id);
            }
        }
    }

    // Organic key clusters -> CrossingLinks + UK_local join-bridge hypotheses
    for (const cluster of DatabaseDoc.organicKeyClusters ?? []) {
        const members = cluster.members ?? [];
        if (members.length < 2) continue;
        const anchor = members[0];
        const anchorQual = `${anchor.schema}.${anchor.table}`;
        const anchorCols = MemberColumns(anchor);
        for (let i = 1; i < members.length; i++) {
            const other = members[i];
            const otherQual = `${other.schema}.${other.table}`;
            const otherCols = MemberColumns(other);
            addLink({
                FromTable: anchorQual,
                FromColumn: anchorCols.join(','),
                ToTable: otherQual,
                ToColumn: otherCols.join(','),
                ContainmentRatio: cluster.confidence ?? 0.72,
                TargetUniqueness: 0.9,
                FanOutRatio: 1.0,
                IsCurrentStateOnlyTrap: false,
                Source: 'organic-key',
            });
            const orgAtom = Sanitizer.AdmitAtom({
                Id: `uk:organic:${SlugifyId(anchorQual)}:${SlugifyId(otherQual)}:${SlugifyId(cluster.concept || anchorCols.join('_'))}`,
                Track: 'UK_local',
                Category: 'relationship-bridge',
                Title: `Non-FK organic bridge \`${anchorQual}\` ↔ \`${otherQual}\``,
                Statement: `Statistical key cluster "${cluster.concept || anchorCols.join('_')}" links \`${anchorQual}(${anchorCols.join(', ')})\` to \`${otherQual}(${otherCols.join(', ')})\` without a declared FK.`,
                Target: {
                    EntityOrTable: anchorQual,
                    Relation: `${anchorQual} <-> ${otherQual}`,
                },
                SourceKind: 'ungrounded-regime',
                GenericityScore: 0.35,
                ImpactScore: 0.72,
                SurpriseScore: 0.68,
                Witness: {
                    Summary: `Organic key match confidence ${((cluster.confidence ?? 0.72) * 100).toFixed(0)}% across undeclared join keys`,
                    EffectSize: cluster.confidence ?? 0.72,
                },
                DerivedFromIds: [],
                RequiresHumanApproval: true,
            });
            pushMap(initialUKLocalIdsByTable, anchorQual, orgAtom.Id);
            pushMap(initialUKLocalIdsByTable, otherQual, orgAtom.Id);
        }
    }

    // 5. Unpack Unstructured Sources (Docs, Notes, GTQs) along Generic <-> Specific
    const docClaims: UnpackedDocClaim[] = [];
    const globalUnmappedValleyIds: string[] = [];

    for (const src of UnstructuredSources) {
        const cleanContent = Sanitizer.ScrubText(src.content);
        const cleanTitle = Sanitizer.ScrubText(src.title);
        const genericity =
            src.sourceType === 'markdown_doc' ? 0.88 : src.sourceType === 'legacy_note' ? 0.68 : 0.48;
        const extracted = extractDocClaims({ ...src, title: cleanTitle, content: cleanContent }, tables);

        for (const item of extracted) {
            const claimId = `claim:${SlugifyId(src.sourceId)}:${SlugifyId(item.Term)}`;
            if (item.MatchedTables.length > 0) {
                // Grounded doc/GTQ claim starts as K ONLY if it's an authoritative GTQ or explicit rule;
                // conflicts against other K rules are automatically demoted by §0 DemoteContradictingKnowns()!
                const atom: EpistemicAtom = Sanitizer.AdmitAtom({
                    Id: `k:doc:${SlugifyId(src.sourceId)}:${SlugifyId(item.Term)}`,
                    Track: 'K',
                    Category: 'business-rule',
                    Title: item.Term,
                    Statement: item.Definition,
                    SqlPredicate: item.SqlPredicate,
                    Target: {
                        EntityOrTable: item.MatchedTables[0],
                        Attribute: extractAttributeHintFromPredicate(item.SqlPredicate),
                    },
                    SourceKind: src.sourceType === 'ground_truth_query' ? 'steward-approved' : 'declared-schema',
                    GenericityScore: genericity,
                    ImpactScore: 0.82,
                    SurpriseScore: 0.35,
                    Witness: {
                        Summary: `Documented in ${src.sourceType} "${cleanTitle}" and grounded to ${item.MatchedTables.join(', ')}`,
                    },
                    DerivedFromIds: [],
                    RequiresHumanApproval: true,
                });
                for (const tbl of item.MatchedTables) {
                    pushMap(initialKnownIdsByTable, tbl, atom.Id);
                }
                docClaims.push({
                    ClaimId: claimId,
                    SourceId: src.sourceId,
                    SourceTitle: cleanTitle,
                    SourceType: src.sourceType,
                    Term: item.Term,
                    Definition: item.Definition,
                    SqlPredicate: item.SqlPredicate,
                    GenericityScore: genericity,
                    MatchedTables: item.MatchedTables,
                    AtomId: atom.Id,
                });
            } else {
                // Unmapped external business term -> Standalone Valley Unknown socket (UK_valley)!
                const valleyAtom = Sanitizer.AdmitAtom({
                    Id: `ukv:unmapped-term:${SlugifyId(item.Term)}`,
                    Track: 'UK_valley',
                    Category: 'missing-source-socket',
                    Title: `Unmapped organizational concept "${item.Term}"`,
                    Statement: `Concept "${item.Term}" (defined in "${cleanTitle}": "${item.Definition.slice(0, 140)}") matches ZERO tables in the current database schema — either it lives in an external system/spreadsheet or uses an opaque code mapping.`,
                    Target: { EntityOrTable: `ExternalConcept:${item.Term}` },
                    SourceKind: 'evidential-cliff',
                    GenericityScore: genericity,
                    ImpactScore: 0.85,
                    SurpriseScore: 0.78,
                    Witness: {
                        Summary: `Cited in "${cleanTitle}" with 0 matching schema tables`,
                    },
                    ValleySocket: {
                        SocketId: `socket:term:${SlugifyId(item.Term)}`,
                        EntityScope: item.Term,
                        SuspectedOrigin: `External system, unmigrated lookup table, or undocumented code convention referenced by "${cleanTitle}"`,
                        CliffEvidence: [`0 schema tables matched term "${item.Term}" or its definition keywords`],
                    },
                    DerivedFromIds: [],
                    RequiresHumanApproval: true,
                });
                globalUnmappedValleyIds.push(valleyAtom.Id);
                docClaims.push({
                    ClaimId: claimId,
                    SourceId: src.sourceId,
                    SourceTitle: cleanTitle,
                    SourceType: src.sourceType,
                    Term: item.Term,
                    Definition: item.Definition,
                    SqlPredicate: item.SqlPredicate,
                    GenericityScore: genericity,
                    MatchedTables: [],
                    AtomId: valleyAtom.Id,
                });
            }
        }
    }

    return {
        DatabaseName: DatabaseDoc.database?.name || 'UnknownDatabase',
        Tables: tables,
        TablesByQualified: tablesByQualified,
        Links: links,
        DocClaims: docClaims,
        InitialErrorIdsByTable: initialErrorIdsByTable,
        InitialKnownIdsByTable: initialKnownIdsByTable,
        InitialUKLocalIdsByTable: initialUKLocalIdsByTable,
        InitialUKValleyIdsByTable: initialUKValleyIdsByTable,
        GlobalUnmappedValleyIds: globalUnmappedValleyIds,
    };
}

function extractRawEnumValues(col: ColumnDefinition): string[] {
    const out: string[] = [];
    if (Array.isArray(col.possibleValues)) {
        for (const v of col.possibleValues) {
            if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out.push(String(v));
            else if (v && typeof v === 'object' && 'value' in v) out.push(String((v as { value: unknown }).value));
        }
    }
    if (Array.isArray(col.valueListVerdict?.values)) {
        for (const v of col.valueListVerdict.values) {
            if (typeof v === 'string' && v.trim()) out.push(v);
        }
    }
    if (Array.isArray(col.statistics?.valueDistribution)) {
        for (const entry of col.statistics.valueDistribution) {
            if (entry.value != null) out.push(String(entry.value));
        }
    }
    return out;
}

function buildValueCountMap(col: ColumnDefinition): Map<string, number> | undefined {
    const dist = col.statistics?.valueDistribution;
    if (!Array.isArray(dist) || dist.length === 0) return undefined;
    const map = new Map<string, number>();
    for (const item of dist) {
        if (item.value != null && typeof item.frequency === 'number') {
            map.set(String(item.value).trim(), item.frequency);
        }
    }
    return map.size > 0 ? map : undefined;
}

function inferTableRole(
    table: TableDefinition,
    cols: readonly ColumnDefinition[],
): UnpackedTableProfile['RoleHint'] {
    const n = table.name.toLowerCase();
    if (/(log|audit|history_?log|change_?log|event_?log)$/.test(n)) return 'log';
    if (/(snapshot|summary|rollup|generated|mv_|vw_)/.test(n)) return 'snapshot';
    if (/(line_?item|detail|allocation|split|item)$/.test(n)) return 'line-item';
    if (/(type|status|lookup|code|category|region|country|currency)$/.test(n) && table.rowCount < 500) return 'lookup';
    if (/(member|person|customer|org|organization|company|account|contact|individual|user)/.test(n)) return 'actor';
    const hasDateAndMoney =
        cols.some((c) => DATE_TYPE_RE.test(c.dataType)) &&
        cols.some((c) => /(amount|price|total|dues|fee|revenue|cost|balance|paid)/i.test(c.name));
    if (hasDateAndMoney || /(order|invoice|payment|registration|renewal|claim|policy|subscription|enrollment)/.test(n)) {
        return 'transaction';
    }
    return 'general';
}

function extractLegacyBaseName(name: string): string | null {
    const suf = name.match(LEGACY_SUFFIX_RE);
    if (suf && suf[1].length >= 3) return suf[1];
    const pre = name.match(LEGACY_PREFIX_RE);
    if (pre && pre[2].length >= 3) return pre[2];
    return null;
}

function humanizeName(name: string): string {
    return name
        .replace(/^vw/i, '')
        .replace(/[_-]+/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/\s+/g, ' ')
        .trim();
}

function escapeRe(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchTablesInText(text: string, tables: readonly UnpackedTableProfile[]): string[] {
    const lower = text.toLowerCase();
    const matched: string[] = [];
    for (const t of tables) {
        const nameLower = t.TableName.toLowerCase();
        const singular = nameLower.endsWith('s') && nameLower.length > 4 ? nameLower.slice(0, -1) : nameLower;
        const spaced = humanizeName(t.TableName).toLowerCase();
        if (
            lower.includes(t.QualifiedName.toLowerCase()) ||
            new RegExp(`\\b${escapeRe(nameLower)}\\b`, 'i').test(lower) ||
            new RegExp(`\\b${escapeRe(singular)}\\b`, 'i').test(lower) ||
            (spaced.length >= 5 && new RegExp(`\\b${escapeRe(spaced)}\\b`, 'i').test(lower))
        ) {
            matched.push(t.QualifiedName);
        }
    }
    return [...new Set(matched)];
}

function extractWherePredicate(sql?: string): string | undefined {
    if (!sql) return undefined;
    const m = sql.match(/\bWHERE\b([\s\S]+?)(?:\bGROUP\s+BY\b|\bORDER\s+BY\b|\bHAVING\b|;|$)/i);
    return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 240) : undefined;
}

function extractAttributeHintFromPredicate(sql?: string): string | undefined {
    if (!sql) return undefined;
    const m = sql.match(/(?:^|\bAND\b|\bOR\b|\()\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:=|<>|!=|\bIN\b|\bIS\b|\bLIKE\b|>=|<=|>|<)/i);
    return m?.[1];
}

function extractDocClaims(
    src: UnstructuredCanonSource,
    tables: readonly UnpackedTableProfile[],
): Array<{ Term: string; Definition: string; SqlPredicate?: string; MatchedTables: string[] }> {
    if (src.sourceType === 'ground_truth_query') {
        const combined = `${src.title} ${src.content} ${src.sql ?? ''}`;
        return [
            {
                Term: src.title.trim(),
                Definition: src.content.trim() || `Ground-truth query "${src.title}".`,
                SqlPredicate: extractWherePredicate(src.sql),
                MatchedTables: matchTablesInText(combined, tables),
            },
        ];
    }

    const out: Array<{ Term: string; Definition: string; SqlPredicate?: string; MatchedTables: string[] }> = [];
    const lines = src.content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
        const m = line.match(/^(?:[-*]\s+)?(?:\*\*([^*]{2,64})\*\*|([A-Z][A-Za-z0-9\s/&-]{2,50}))\s*[:—-]\s+(.{8,})$/);
        if (!m) continue;
        const term = (m[1] || m[2] || '').trim();
        const definition = m[3].trim();
        if (!term || /^(note|example|warning|source|http)/i.test(term)) continue;
        const inlineSql = definition.match(/`([^`]+(?:=|<>|!=|\bIN\b|\bIS\s+(?:NOT\s+)?NULL\b|\bLIKE\b)[^`]*)`/i);
        out.push({
            Term: term,
            Definition: definition,
            SqlPredicate: inlineSql?.[1]?.trim(),
            MatchedTables: matchTablesInText(`${term} ${definition}`, tables),
        });
    }

    if (out.length === 0 && src.content.trim().length >= 8) {
        out.push({
            Term: src.title.trim(),
            Definition: src.content.trim(),
            MatchedTables: matchTablesInText(`${src.title} ${src.content}`, tables),
        });
    }
    return out;
}
