/**
 * @fileoverview Shared real-data loader for `@memberjunction/ng-rubrics` widgets embedded inside
 * the revised `MJ: Tests` and `MJ: Test Suites` custom forms.
 *
 * Uses `RunView.FromMetadataProvider(provider)` strictly with `EscapeSQLString` and `UUIDsEqual`
 * — never returns placeholder/mock arrays.
 */

import { RunView, type IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString, GroupByUUID, UUIDsEqual } from '@memberjunction/global';
import {
  BandFromRow,
  ComparisonCohortFilter,
  MatrixColumnsFromRows,
  NodeFromRow,
  PublishPreview,
  ScaleFromRow,
  type MatrixColumn,
  type RubricVersionCard,
} from '@memberjunction/ng-rubrics';
import type {
  RubricBandSnapshot,
  RubricNodeSnapshot,
  RubricScaleSnapshot,
  RubricVersionSnapshot,
} from '@memberjunction/rubrics-base';

/** Single-subject scope required before comparing rubric evaluations in a matrix. */
export interface RubricComparisonScope {
  RubricID: string;
  RubricMajorVersion: number;
  SubjectEntityID: string;
  SubjectRecordID: string;
}

/** Selectable single-subject option derived from submitted rubric evaluation headers. */
export interface RubricComparisonSubjectOption extends RubricComparisonScope {
  Key: string;
  Label: string;
}

/** Loaded rubric workspace snapshot consumed by both `MJ: Tests` and `MJ: Test Suites` forms. */
export interface LoadedRubricWorkspace {
  RubricID: string;
  RubricName: string | null;
  DraftVersionId: string | null;
  Nodes: RubricNodeSnapshot[];
  Scales: RubricScaleSnapshot[];
  Bands: RubricBandSnapshot[];
  BaseBands: RubricBandSnapshot[];
  PublishedVersion: RubricVersionSnapshot | null;
  DraftVersion: RubricVersionSnapshot | null;
  VersionCards: RubricVersionCard[];
  ComparisonSubjectOptions: RubricComparisonSubjectOption[];
  ComparisonKeys: string[];
  ComparisonColumns: MatrixColumn[];
  ErrorMessage: string | null;
}

/** Factory returning an honest empty workspace state (never fake placeholder rows). */
export function CreateEmptyRubricWorkspace(rubricId = ''): LoadedRubricWorkspace {
  return {
    RubricID: rubricId,
    RubricName: null,
    DraftVersionId: null,
    Nodes: [],
    Scales: [],
    Bands: [],
    BaseBands: [],
    PublishedVersion: null,
    DraftVersion: null,
    VersionCards: [],
    ComparisonSubjectOptions: [],
    ComparisonKeys: [],
    ComparisonColumns: [],
    ErrorMessage: null,
  };
}

const DEFAULT_EVAL_HEADER_MAX_ROWS = 200; // Subject picker header scan matching comparison-matrix.component.ts

async function runSimpleRows(
  provider: IMetadataProvider,
  entityName: string,
  extraFilter: string,
  options?: {
    fields?: string[];
    orderBy?: string;
    maxRows?: number;
    ignoreMaxRows?: boolean;
  },
): Promise<Record<string, unknown>[]> {
  const rv = RunView.FromMetadataProvider(provider);
  const result = await rv.RunView<Record<string, unknown>>({
    EntityName: entityName,
    ExtraFilter: extraFilter,
    Fields: options?.fields,
    OrderBy: options?.orderBy,
    ResultType: 'simple',
    ...(options?.ignoreMaxRows ? { IgnoreMaxRows: true } : { MaxRows: options?.maxRows }),
  }, provider.CurrentUser);
  if (!result.Success) {
    throw new Error(result.ErrorMessage || `Could not read ${entityName}.`);
  }
  return result.Results ?? [];
}

/** Builds a cohort filter scoped to one rubric, major version, subject entity, and subject record. */
export function BuildSubjectComparisonFilter(scope: RubricComparisonScope): string {
  return `${ComparisonCohortFilter(scope.RubricID, scope.RubricMajorVersion, scope.SubjectEntityID)} AND SubjectRecordID='${EscapeSQLString(scope.SubjectRecordID)}'`;
}

/** Deduplicates submitted evaluation headers into deterministic single-subject picker options. */
export function BuildRubricComparisonSubjectOptions(
  evaluations: readonly Record<string, unknown>[],
): RubricComparisonSubjectOption[] {
  const seen = new Set<string>();
  const options: RubricComparisonSubjectOption[] = [];
  for (const row of evaluations) {
    const rubricId = String(row['RubricID'] ?? '').trim();
    const majorRaw = row['RubricMajorVersion'];
    const major = majorRaw == null || majorRaw === '' ? Number.NaN : Number(majorRaw);
    const subjectEntityId = String(row['SubjectEntityID'] ?? '').trim();
    const subjectRecordId = String(row['SubjectRecordID'] ?? '').trim();
    if (!rubricId || !subjectEntityId || !subjectRecordId || !Number.isFinite(major)) {
      continue;
    }
    const key = `${rubricId.toLowerCase()}::${major}::${subjectEntityId.toLowerCase()}::${subjectRecordId.toLowerCase()}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const rubricLabel = String(row['Rubric'] ?? '').trim() || rubricId.slice(0, 8);
    const entityLabel = String(row['SubjectEntity'] ?? '').trim() || subjectEntityId.slice(0, 8);
    options.push({
      Key: key,
      Label: `${entityLabel} · ${subjectRecordId} (${rubricLabel} v${major})`,
      RubricID: rubricId,
      RubricMajorVersion: major,
      SubjectEntityID: subjectEntityId,
      SubjectRecordID: subjectRecordId,
    });
  }
  return options.sort((a, b) => a.Label.localeCompare(b.Label) || a.Key.localeCompare(b.Key));
}

function buildInClause(ids: readonly string[]): string {
  return ids
    .filter((id) => id.length > 0)
    .map((id) => `'${EscapeSQLString(id)}'`)
    .join(', ');
}

function buildSnapshot(
  row: Record<string, unknown>,
  nodes: RubricNodeSnapshot[],
  scales: RubricScaleSnapshot[],
  bands: RubricBandSnapshot[],
): RubricVersionSnapshot {
  return {
    id: String(row['ID'] ?? ''),
    rubricId: String(row['RubricID'] ?? ''),
    majorVersion: row['MajorVersion'] == null || row['MajorVersion'] === '' ? null : Number(row['MajorVersion']),
    minorVersion: row['MinorVersion'] == null || row['MinorVersion'] === '' ? null : Number(row['MinorVersion']),
    patchVersion: row['PatchVersion'] == null || row['PatchVersion'] === '' ? null : Number(row['PatchVersion']),
    instructions: row['Instructions'] == null ? null : String(row['Instructions']),
    passThreshold: row['PassThreshold'] == null || row['PassThreshold'] === '' ? null : Number(row['PassThreshold']),
    notApplicablePolicy: (row['NotApplicablePolicy'] as RubricVersionSnapshot['notApplicablePolicy']) ?? 'ExcludeAndRedistribute',
    scoreDisplayMin: row['ScoreDisplayMin'] == null || row['ScoreDisplayMin'] === '' ? 0 : Number(row['ScoreDisplayMin']),
    scoreDisplayMax: row['ScoreDisplayMax'] == null || row['ScoreDisplayMax'] === '' ? 100 : Number(row['ScoreDisplayMax']),
    nodes,
    scales,
    bands,
  };
}

function mapNodesWithAnchors(
  criteria: Record<string, unknown>[],
  anchors: Record<string, unknown>[],
): RubricNodeSnapshot[] {
  const anchorsByCriterion = GroupByUUID(anchors, (anchor) => String(anchor['CriterionID'] ?? ''));
  return criteria.map((row) => {
    const criterionId = String(row['ID'] ?? '');
    const matchingAnchors = (anchorsByCriterion.Get(criterionId) ?? [])
      .map((anchor) => ({
        scaleLevelId: anchor['ScaleLevelID'] == null || anchor['ScaleLevelID'] === '' ? null : String(anchor['ScaleLevelID']),
        anchorValue: anchor['AnchorValue'] == null || anchor['AnchorValue'] === '' ? null : Number(anchor['AnchorValue']),
        descriptor: String(anchor['Descriptor'] ?? ''),
      }));
    return NodeFromRow(row, matchingAnchors);
  });
}

function pickLatestPublished(versions: Record<string, unknown>[]): Record<string, unknown> | null {
  const published = versions.filter((row) => row['Status'] === 'Published');
  if (published.length === 0) {
    return null;
  }
  return [...published].sort((a, b) => {
    const majorDiff = Number(b['MajorVersion'] ?? 0) - Number(a['MajorVersion'] ?? 0);
    if (majorDiff !== 0) return majorDiff;
    const minorDiff = Number(b['MinorVersion'] ?? 0) - Number(a['MinorVersion'] ?? 0);
    if (minorDiff !== 0) return minorDiff;
    return Number(b['PatchVersion'] ?? 0) - Number(a['PatchVersion'] ?? 0);
  })[0];
}

function buildVersionCards(
  versions: Record<string, unknown>[],
  criteria: Record<string, unknown>[],
  bands: Record<string, unknown>[],
  nextDraftVersion: string,
): RubricVersionCard[] {
  const criteriaByVersion = GroupByUUID(criteria, (item) => String(item['RubricVersionID'] ?? ''));
  const bandsByVersion = GroupByUUID(bands, (item) => String(item['RubricVersionID'] ?? ''));
  return versions
    .map((row) => {
      const id = String(row['ID'] ?? '');
      const versionNodes = criteriaByVersion.Get(id) ?? [];
      const versionBands = bandsByVersion.Get(id) ?? [];
      const status = String(row['Status'] ?? '');
      const numbered = row['MajorVersion'] == null || row['MajorVersion'] === ''
        ? ''
        : `${row['MajorVersion']}.${row['MinorVersion'] ?? 0}.${row['PatchVersion'] ?? 0}`;
      const label = status === 'Draft'
        ? `Draft${nextDraftVersion ? ` · next ${nextDraftVersion}` : ''}`
        : (numbered || status);
      return {
        id,
        status,
        label,
        bump: String(row['AppliedBump'] ?? row['ComputedBump'] ?? ''),
        threshold: row['PassThreshold'] == null || row['PassThreshold'] === '' ? '' : String(row['PassThreshold']),
        criteria: versionNodes.filter((item) => item['NodeType'] === 'Criterion' || item['NodeType'] == null).length,
        gates: versionNodes.filter((item) => item['IsGate'] === true || item['IsGate'] === 1).length,
        bands: versionBands.map((item) => String(item['Label'] ?? '')).filter(Boolean).join(', '),
        summary: row['ChangeSummary'] == null ? '' : String(row['ChangeSummary']),
      };
    })
    .sort((left, right) => Number(left.status === 'Draft') - Number(right.status === 'Draft'));
}

async function loadScalesWithLevels(provider: IMetadataProvider): Promise<RubricScaleSnapshot[]> {
  const scales = await runSimpleRows(provider, 'MJ: Rubric Scales', '1=1', { ignoreMaxRows: true });
  if (scales.length === 0) {
    return [];
  }
  const scaleIn = buildInClause(scales.map((s) => String(s['ID'] ?? '')));
  const levels = scaleIn
    ? await runSimpleRows(provider, 'MJ: Rubric Scale Levels', `ScaleID IN (${scaleIn})`, { ignoreMaxRows: true })
    : [];
  const levelsByScale = GroupByUUID(levels, (lvl) => String(lvl['ScaleID'] ?? ''));
  return scales.map((scale) => {
    const scaleId = String(scale['ID'] ?? '');
    const matchingLevels = levelsByScale.Get(scaleId) ?? [];
    return ScaleFromRow(scale, matchingLevels);
  });
}

function isValidComparisonScope(scope: RubricComparisonScope | null | undefined): scope is RubricComparisonScope {
  return Boolean(
    scope &&
    scope.RubricID.trim().length > 0 &&
    scope.SubjectEntityID.trim().length > 0 &&
    scope.SubjectRecordID.trim().length > 0 &&
    Number.isFinite(scope.RubricMajorVersion),
  );
}

/**
 * Loads submitted rubric evaluations and their scores scoped strictly to one
 * `(RubricID, RubricMajorVersion, SubjectEntityID, SubjectRecordID)` subject.
 */
export async function LoadSubjectComparisonMatrix(
  provider: IMetadataProvider,
  scope: RubricComparisonScope | null | undefined,
): Promise<{ Keys: string[]; Columns: MatrixColumn[] }> {
  if (!isValidComparisonScope(scope)) {
    return { Keys: [], Columns: [] };
  }
  const evaluations = await runSimpleRows(
    provider,
    'MJ: Rubric Evaluations',
    BuildSubjectComparisonFilter(scope),
    { ignoreMaxRows: true },
  );
  if (evaluations.length === 0) {
    return { Keys: [], Columns: [] };
  }
  const evalIn = buildInClause(evaluations.map((e) => String(e['ID'] ?? '')));
  const scores = evalIn
    ? await runSimpleRows(
      provider,
      'MJ: Rubric Evaluation Scores',
      `IsComputed=0 AND EvaluationID IN (${evalIn})`,
      { ignoreMaxRows: true },
    )
    : [];
  const columns = MatrixColumnsFromRows(evaluations, scores);
  const keys = [...new Set(columns.flatMap((col) => col.scores.map((score) => score.key)).filter(Boolean))];
  return { Keys: keys, Columns: columns };
}

/**
 * Loads the rubric workspace (base and draft snapshots, cards, scales, selectable comparison
 * subjects, and — only when `comparisonScope` is supplied — a single-subject comparison matrix)
 * for a given `MJ: Rubrics` ID using the caller's `IMetadataProvider`.
 */
export async function LoadRubricWorkspace(
  provider: IMetadataProvider,
  rubricId: string,
  comparisonScope?: RubricComparisonScope | null,
): Promise<LoadedRubricWorkspace> {
  if (!rubricId) {
    return CreateEmptyRubricWorkspace();
  }
  const workspace = CreateEmptyRubricWorkspace(rubricId);
  try {
    const escapedRubricId = EscapeSQLString(rubricId);
    const [rubricRows, versions, scales, evalHeaders] = await Promise.all([
      runSimpleRows(provider, 'MJ: Rubrics', `ID='${escapedRubricId}'`, { maxRows: 1 }),
      runSimpleRows(provider, 'MJ: Rubric Versions', `RubricID='${escapedRubricId}'`, { ignoreMaxRows: true }),
      loadScalesWithLevels(provider),
      runSimpleRows(
        provider,
        'MJ: Rubric Evaluations',
        `RubricID='${escapedRubricId}' AND Status='Submitted'`,
        {
          fields: ['ID', 'RubricID', 'Rubric', 'RubricMajorVersion', 'SubjectEntityID', 'SubjectEntity', 'SubjectRecordID'],
          orderBy: '__mj_UpdatedAt DESC',
          maxRows: DEFAULT_EVAL_HEADER_MAX_ROWS,
        },
      ),
    ]);
    workspace.RubricName = rubricRows[0]?.['Name'] ? String(rubricRows[0]['Name']) : null;
    workspace.Scales = scales;
    workspace.ComparisonSubjectOptions = BuildRubricComparisonSubjectOptions(evalHeaders);

    if (versions.length === 0) {
      return workspace;
    }

    const draftRow = versions.find((row) => row['Status'] === 'Draft') ?? null;
    const baseRow = draftRow?.['BasedOnVersionID']
      ? (versions.find((row) => UUIDsEqual(String(row['ID'] ?? ''), String(draftRow['BasedOnVersionID']))) ?? pickLatestPublished(versions))
      : pickLatestPublished(versions);

    const displayedVersions: Record<string, unknown>[] = [];
    if (baseRow) displayedVersions.push(baseRow);
    if (draftRow && (!baseRow || !UUIDsEqual(String(draftRow['ID'] ?? ''), String(baseRow['ID'] ?? '')))) {
      displayedVersions.push(draftRow);
    }

    const versionIn = buildInClause(displayedVersions.map((v) => String(v['ID'] ?? '')));
    const [scopedCriteria, scopedBands] = versionIn
      ? await Promise.all([
        runSimpleRows(
          provider,
          'MJ: Rubric Criteria',
          `RubricVersionID IN (${versionIn})`,
          { orderBy: 'Sequence ASC', ignoreMaxRows: true },
        ),
        runSimpleRows(
          provider,
          'MJ: Rubric Bands',
          `RubricVersionID IN (${versionIn})`,
          { orderBy: 'Sequence ASC', ignoreMaxRows: true },
        ),
      ])
      : [[], []];

    const criteriaIn = buildInClause(scopedCriteria.map((c) => String(c['ID'] ?? '')));
    const scopedAnchors = criteriaIn
      ? await runSimpleRows(
        provider,
        'MJ: Rubric Criterion Levels',
        `CriterionID IN (${criteriaIn})`,
        { ignoreMaxRows: true },
      )
      : [];

    if (baseRow) {
      const baseId = String(baseRow['ID'] ?? '');
      const baseCriteria = scopedCriteria.filter((c) => UUIDsEqual(String(c['RubricVersionID'] ?? ''), baseId));
      const baseBands = scopedBands.filter((b) => UUIDsEqual(String(b['RubricVersionID'] ?? ''), baseId)).map(BandFromRow);
      workspace.PublishedVersion = buildSnapshot(baseRow, mapNodesWithAnchors(baseCriteria, scopedAnchors), scales, baseBands);
      workspace.BaseBands = baseBands;
    }

    if (draftRow) {
      const draftId = String(draftRow['ID'] ?? '');
      const draftCriteria = scopedCriteria.filter((c) => UUIDsEqual(String(c['RubricVersionID'] ?? ''), draftId));
      const draftBands = scopedBands.filter((b) => UUIDsEqual(String(b['RubricVersionID'] ?? ''), draftId)).map(BandFromRow);
      workspace.DraftVersionId = draftId;
      workspace.DraftVersion = buildSnapshot(draftRow, mapNodesWithAnchors(draftCriteria, scopedAnchors), scales, draftBands);
    }

    const activeSnapshot = workspace.PublishedVersion ?? workspace.DraftVersion;
    if (activeSnapshot) {
      workspace.Nodes = activeSnapshot.nodes;
      workspace.Bands = activeSnapshot.bands;
    }

    const nextDraftVersion = workspace.DraftVersion
      ? (PublishPreview(workspace.PublishedVersion, workspace.DraftVersion).nextVersion ?? '')
      : '';
    workspace.VersionCards = buildVersionCards(displayedVersions, scopedCriteria, scopedBands, nextDraftVersion);

    if (comparisonScope) {
      const matrix = await LoadSubjectComparisonMatrix(provider, comparisonScope);
      workspace.ComparisonKeys = matrix.Keys;
      workspace.ComparisonColumns = matrix.Columns;
    }
  } catch (error) {
    workspace.ErrorMessage = error instanceof Error ? error.message : 'Failed to load rubric data.';
  }
  return workspace;
}
