/**
 * @fileoverview Shared real-data loader for `@memberjunction/ng-rubrics` widgets embedded inside
 * the revised `MJ: Tests` and `MJ: Test Suites` custom forms.
 *
 * Uses `RunView.FromMetadataProvider(provider)` strictly with `EscapeSQLString` and `UUIDsEqual`
 * — never returns placeholder/mock arrays.
 */

import { RunView, type IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
  BandFromRow,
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
    ComparisonKeys: [],
    ComparisonColumns: [],
    ErrorMessage: null,
  };
}

const DEFAULT_RUBRIC_LIST_MAX_ROWS = 500; // Safety ceiling matching rubric-form.component.ts row fetches
const DEFAULT_EVAL_SCORE_MAX_ROWS = 2000; // Safety ceiling matching comparison-matrix.component.ts score fetch

async function runSimpleRows(
  provider: IMetadataProvider,
  entityName: string,
  extraFilter: string,
  maxRows = DEFAULT_RUBRIC_LIST_MAX_ROWS,
): Promise<Record<string, unknown>[]> {
  const rv = RunView.FromMetadataProvider(provider);
  const result = await rv.RunView<Record<string, unknown>>({
    EntityName: entityName,
    ExtraFilter: extraFilter,
    ResultType: 'simple',
    MaxRows: maxRows,
  }, provider.CurrentUser);
  if (!result.Success) {
    throw new Error(result.ErrorMessage || `Could not read ${entityName}.`);
  }
  return result.Results ?? [];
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
  return criteria.map((row) => {
    const criterionId = String(row['ID'] ?? '');
    const matchingAnchors = anchors
      .filter((anchor) => UUIDsEqual(String(anchor['CriterionID'] ?? ''), criterionId))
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
  return versions
    .map((row) => {
      const id = String(row['ID'] ?? '');
      const versionNodes = criteria.filter((item) => UUIDsEqual(String(item['RubricVersionID'] ?? ''), id));
      const versionBands = bands.filter((item) => UUIDsEqual(String(item['RubricVersionID'] ?? ''), id));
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
  const scales = await runSimpleRows(provider, 'MJ: Rubric Scales', '1=1');
  if (scales.length === 0) {
    return [];
  }
  const scaleIn = buildInClause(scales.map((s) => String(s['ID'] ?? '')));
  const levels = scaleIn
    ? await runSimpleRows(provider, 'MJ: Rubric Scale Levels', `ScaleID IN (${scaleIn})`)
    : [];
  return scales.map((scale) => {
    const scaleId = String(scale['ID'] ?? '');
    const matchingLevels = levels.filter((lvl) => UUIDsEqual(String(lvl['ScaleID'] ?? ''), scaleId));
    return ScaleFromRow(scale, matchingLevels);
  });
}

async function loadComparisonMatrix(
  provider: IMetadataProvider,
  rubricId: string,
): Promise<{ Keys: string[]; Columns: MatrixColumn[] }> {
  const escapedId = EscapeSQLString(rubricId);
  const evaluations = await runSimpleRows(
    provider,
    'MJ: Rubric Evaluations',
    `RubricID='${escapedId}' AND Status='Submitted'`,
    200, // Match comparison-matrix.component.ts row limit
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
      DEFAULT_EVAL_SCORE_MAX_ROWS,
    )
    : [];
  const columns = MatrixColumnsFromRows(evaluations, scores);
  const keys = [...new Set(columns.flatMap((col) => col.scores.map((score) => score.key)).filter(Boolean))];
  return { Keys: keys, Columns: columns };
}

/**
 * Loads the complete rubric workspace (versions, snapshots, cards, scales, and submitted
 * comparison matrix) for a given `MJ: Rubrics` ID using the caller's `IMetadataProvider`.
 */
export async function LoadRubricWorkspace(
  provider: IMetadataProvider,
  rubricId: string,
): Promise<LoadedRubricWorkspace> {
  if (!rubricId) {
    return CreateEmptyRubricWorkspace();
  }
  const workspace = CreateEmptyRubricWorkspace(rubricId);
  try {
    const escapedRubricId = EscapeSQLString(rubricId);
    const [rubricRows, versions, scales] = await Promise.all([
      runSimpleRows(provider, 'MJ: Rubrics', `ID='${escapedRubricId}'`, 1),
      runSimpleRows(provider, 'MJ: Rubric Versions', `RubricID='${escapedRubricId}'`),
      loadScalesWithLevels(provider),
    ]);
    workspace.RubricName = rubricRows[0]?.['Name'] ? String(rubricRows[0]['Name']) : null;
    workspace.Scales = scales;

    if (versions.length === 0) {
      return workspace;
    }

    const versionIn = buildInClause(versions.map((v) => String(v['ID'] ?? '')));
    const [allCriteria, allBands] = versionIn
      ? await Promise.all([
        runSimpleRows(provider, 'MJ: Rubric Criteria', `RubricVersionID IN (${versionIn})`),
        runSimpleRows(provider, 'MJ: Rubric Bands', `RubricVersionID IN (${versionIn})`),
      ])
      : [[], []];

    const criteriaIn = buildInClause(allCriteria.map((c) => String(c['ID'] ?? '')));
    const allAnchors = criteriaIn
      ? await runSimpleRows(provider, 'MJ: Rubric Criterion Levels', `CriterionID IN (${criteriaIn})`)
      : [];

    const draftRow = versions.find((row) => row['Status'] === 'Draft') ?? null;
    const baseRow = draftRow?.['BasedOnVersionID']
      ? (versions.find((row) => UUIDsEqual(String(row['ID'] ?? ''), String(draftRow['BasedOnVersionID']))) ?? pickLatestPublished(versions))
      : pickLatestPublished(versions);

    if (baseRow) {
      const baseId = String(baseRow['ID'] ?? '');
      const baseCriteria = allCriteria.filter((c) => UUIDsEqual(String(c['RubricVersionID'] ?? ''), baseId));
      const baseBands = allBands.filter((b) => UUIDsEqual(String(b['RubricVersionID'] ?? ''), baseId)).map(BandFromRow);
      workspace.PublishedVersion = buildSnapshot(baseRow, mapNodesWithAnchors(baseCriteria, allAnchors), scales, baseBands);
      workspace.BaseBands = baseBands;
    }

    if (draftRow) {
      const draftId = String(draftRow['ID'] ?? '');
      const draftCriteria = allCriteria.filter((c) => UUIDsEqual(String(c['RubricVersionID'] ?? ''), draftId));
      const draftBands = allBands.filter((b) => UUIDsEqual(String(b['RubricVersionID'] ?? ''), draftId)).map(BandFromRow);
      workspace.DraftVersionId = draftId;
      workspace.DraftVersion = buildSnapshot(draftRow, mapNodesWithAnchors(draftCriteria, allAnchors), scales, draftBands);
    }

    const activeSnapshot = workspace.PublishedVersion ?? workspace.DraftVersion;
    if (activeSnapshot) {
      workspace.Nodes = activeSnapshot.nodes;
      workspace.Bands = activeSnapshot.bands;
    }

    const nextDraftVersion = workspace.DraftVersion
      ? (PublishPreview(workspace.PublishedVersion, workspace.DraftVersion).nextVersion ?? '')
      : '';
    workspace.VersionCards = buildVersionCards(versions, allCriteria, allBands, nextDraftVersion);

    const matrix = await loadComparisonMatrix(provider, rubricId);
    workspace.ComparisonKeys = matrix.Keys;
    workspace.ComparisonColumns = matrix.Columns;
  } catch (error) {
    workspace.ErrorMessage = error instanceof Error ? error.message : 'Failed to load rubric data.';
  }
  return workspace;
}
