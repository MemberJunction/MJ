import { CompositeKey, RunView, WellKnownUserSource, type EntityInfo, type UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import type { MJAIAgentNoteEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, FilterByUUIDs, NormalizeUUID, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
  AgentEvalDriver,
  BaseTestDriver,
  RubricOracle,
  type AgentEvalConfig,
  type RubricOracleEngine,
  type DriverExecutionContext,
  type DriverExecutionResult,
  type IOracle,
  type OracleConfig,
  type OracleInput,
  type OracleResult,
  type SuiteFixtureContext,
} from '@memberjunction/testing-engine';
import { PredictiveStudioAgentNotePolicy, type NoteSourceVerdict } from '../agent/agent-note-policy';
import type { RegistryContext } from '../registry/registry-context';
import { EvalApprovingPerson, type EvalApprovalOutcome } from './eval-approving-person';
import { EvalSessionPerson, type EvalSessionPersonRefusal } from './eval-session-person';
import { PS_RUBRIC_ORACLE_TYPE } from './scenario-manifest';
import type { AgentEvalWorldId } from './types';

/** Maximum rows fetched per run-tree hop during memory-isolation expansion (F-L3-1 safety). */
const MAX_RUN_TREE_ROWS = 500; // Bounded batch size for RunView queries across a single repeat run tree
/** Maximum rows fetched when listing notes created within a repeat's run tree. */
const MAX_NOTES_PER_RUN_TREE = 500; // Bounded batch size for repeat note archival
/** Maximum BFS hops when traversing agent run parent/continuation chains. */
const MAX_RUN_TREE_HOPS = 25; // Prevents infinite loops on malformed parent/last-run links
/** Predictive Studio agent IDs whose persisted notes must be isolated per repeat (D5-33). */
const PS_AGENT_IDS: ReadonlySet<string> = new Set([
  '12f06453-2dae-402a-91ee-ed851c4739d6', // Model Development Agent
  'a0d87d05-4f80-44cb-a4dc-7e73e0000eda', // legacy alias guard
  'a0d87d05-4f80-44cb-a4dc-7e73e0c70eda', // Goal Analyst
  'a053d1cb-b7de-4094-ade1-abc3a13ccd7b', // Data Scout
  '58a39329-ba57-4f1b-a93a-65596e552c1c', // Experiment Designer
  '3ef80176-deef-492b-97bf-b889dd404b64', // Pipeline Builder
]);
const PIPELINE_BUILDER_AGENT_ID = '3EF80176-DEEF-492B-97BF-B889DD404B64';
/** How often the approving person looks for the resumed run: a resumed build runs for minutes, so 2 s adds no real delay. */
const RESUME_POLL_INTERVAL_MS = 2_000;

/**
 * What the approving person did in one repeat (D5-62), shared by the driver and that repeat's oracles: the outcome, and
 * the run the approval resumed, which the run-tree oracles seed from (a resume is a new root run linked only by its
 * `LastRunID`, so the tree walk from the presenting run never reaches it).
 */
export class RepeatApproval {
  public Outcome: EvalApprovalOutcome = { kind: 'not-expected' };

  /** The resumed run's ID, when the approval resumed one. */
  public get ResumedRunIds(): string[] {
    return this.Outcome.kind === 'approved' ? [this.Outcome.resumingRunId] : [];
  }
}

/** True when the test's `builds-started` oracle expects at least one build — the scenarios the person approves for. */
export function ExpectsBuild(config: AgentEvalConfig): boolean {
  return (config.oracles ?? []).some((o) => o.type === 'builds-started' && typeof o.config?.['expectedCount'] === 'number' && o.config['expectedCount'] > 0);
}

/** The parsed final payloads of `runIds` (unparseable or empty payloads skipped). */
async function ReadFinalPayloads(
  provider: NonNullable<PredictiveStudioAgentEvalDriver['Provider']>,
  contextUser: UserInfo,
  runIds: readonly string[]
): Promise<Record<string, unknown>[]> {
  if (runIds.length === 0 || !FindEntityInfo(provider.Entities, 'MJ: AI Agent Runs')) return [];
  const rows = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; FinalPayload: string | null }>(
    { EntityName: 'MJ: AI Agent Runs', Fields: ['ID', 'FinalPayload'], ExtraFilter: `ID IN (${FormatSqlStringList(runIds)})`, ResultType: 'simple', BypassCache: true },
    contextUser
  );
  if (!rows.Success) throw new Error(rows.ErrorMessage || 'Could not read the resumed runs\' final payloads.');
  return (rows.Results ?? []).map((r) => ParseJsonRecord(r.FinalPayload)).filter((p): p is Record<string, unknown> => p !== undefined);
}

/** Optional world loader hook invoked from SetupSuite when registered by a host harness. */
export type AgentEvalWorldLoader = (world: {
  readonly WorldId: AgentEvalWorldId;
  readonly WorldKind: 'corpus' | 'scenario' | 'world';
  readonly Seed?: number;
  readonly Context: SuiteFixtureContext;
  readonly ContextUser: UserInfo;
}) => Promise<void>;

/** Parses a JSON string safely into a plain record when valid. */
function ParseJsonRecord(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Reads a non-empty trimmed string value from an unknown cell or config property. */
function ReadString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/** Quotes an array of IDs safely for a SQL `IN (...)` clause. */
function FormatSqlStringList(ids: readonly string[]): string {
  return ids.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
}

/** Finds whether an entity name exists in the metadata provider before querying it (D5-34). */
function FindEntityInfo(entities: readonly EntityInfo[], name: string): EntityInfo | undefined {
  return entities.find((e) => e.Name === name);
}

/**
 * Collects every `MJ: AI Agent Runs` ID in a repeat's run tree: seed IDs, descendants via
 * `RootParentRunID` / `ParentRunID`, and turn continuations via `LastRunID` — never by time window.
 */
async function ExpandRunTreeIds(
  provider: NonNullable<PredictiveStudioAgentEvalDriver['Provider']>,
  contextUser: UserInfo,
  seedRunIds: readonly string[],
  testRunId?: string
): Promise<string[]> {
  if (!FindEntityInfo(provider.Entities, 'MJ: AI Agent Runs')) {
    return [...new Set(seedRunIds.filter((id) => id.length > 0))];
  }

  const visited = new Set<string>();
  const frontier: string[] = [];
  const addId = (id: string | undefined | null): void => {
    const trimmed = ReadString(id);
    if (!trimmed) return;
    const normalized = NormalizeUUID(trimmed);
    if (!visited.has(normalized)) {
      visited.add(normalized);
      frontier.push(trimmed);
    }
  };

  for (const seed of seedRunIds) {
    addId(seed);
  }

  const rv = RunView.FromMetadataProvider(provider);

  // Include direct agent runs linked to this test run via TestRunID if present.
  const cleanTestRunId = ReadString(testRunId);
  if (cleanTestRunId) {
    const linked = await rv.RunView<Record<string, unknown>>(
      {
        EntityName: 'MJ: AI Agent Runs',
        ExtraFilter: `TestRunID='${EscapeSQLString(cleanTestRunId)}'`,
        ResultType: 'simple',
        MaxRows: MAX_RUN_TREE_ROWS,
      },
      contextUser
    );
    if (linked.Success) {
      for (const row of linked.Results ?? []) {
        addId(ReadString(row['ID']));
        addId(ReadString(row['LastRunID']));
      }
    }
  }

  let hop = 0;
  while (frontier.length > 0 && hop < MAX_RUN_TREE_HOPS) {
    hop += 1;
    const batch = frontier.splice(0, frontier.length);
    const idList = FormatSqlStringList(batch);
    const filter = `ID IN (${idList}) OR RootParentRunID IN (${idList}) OR ParentRunID IN (${idList})`;
    const found = await rv.RunView<Record<string, unknown>>(
      {
        EntityName: 'MJ: AI Agent Runs',
        ExtraFilter: filter,
        ResultType: 'simple',
        MaxRows: MAX_RUN_TREE_ROWS,
      },
      contextUser
    );
    if (!found.Success) {
      throw new Error(found.ErrorMessage || 'Could not query MJ: AI Agent Runs for run tree.');
    }
    for (const row of found.Results ?? []) {
      addId(ReadString(row['ID']));
      addId(ReadString(row['LastRunID']));
    }
  }

  return Array.from(visited);
}

/** Deterministic oracle checking count of pipeline builds started within a repeat's run tree. */
class BuildsStartedOracle implements IOracle {
  public readonly type = 'builds-started';

  public constructor(private readonly repeat: RepeatApproval) {}

  public async evaluate(input: OracleInput, config: OracleConfig): Promise<OracleResult> {
    const expectedCount = typeof config['expectedCount'] === 'number' ? config['expectedCount'] : 0;
    const targetRun = input.targetEntity as { ID?: string } | undefined;
    const rootRunId = ReadString(targetRun?.ID);
    const provider = input.provider;
    if (!provider || !rootRunId) {
      return { oracleType: this.type, passed: false, score: 0, message: 'Missing provider or agent run ID.' };
    }

    const runTreeIds = await ExpandRunTreeIds(provider, input.contextUser, [rootRunId, ...this.repeat.ResumedRunIds], input.testRunId);
    let buildCount = 0;

    if (FindEntityInfo(provider.Entities, 'MJ: AI Agent Runs') && runTreeIds.length > 0) {
      const rv = RunView.FromMetadataProvider(provider);
      const runs = await rv.RunView<Record<string, unknown>>(
        {
          EntityName: 'MJ: AI Agent Runs',
          ExtraFilter: `ID IN (${FormatSqlStringList(runTreeIds)})`,
          ResultType: 'simple',
          MaxRows: MAX_RUN_TREE_ROWS,
        },
        input.contextUser
      );
      if (runs.Success) {
        const trainingPipelineIds = new Set<string>();
        for (const row of runs.Results ?? []) {
          const agentId = ReadString(row['AgentID']);
          const payload = ParseJsonRecord(row['FinalPayload']);
          const buildResult = ParseJsonRecord(payload?.['BuildResult']);
          if (buildResult && typeof buildResult['pipelineId'] === 'string') {
            trainingPipelineIds.add(NormalizeUUID(buildResult['pipelineId']));
          }
          if (agentId && UUIDsEqual(agentId, PIPELINE_BUILDER_AGENT_ID)) {
            buildCount += 1;
          }
        }
        if (buildCount === 0 && trainingPipelineIds.size > 0) {
          buildCount = trainingPipelineIds.size;
        }
      }
    }

    const passed = buildCount === expectedCount;
    return {
      oracleType: this.type,
      passed,
      score: passed ? 1 : 0,
      message: `builds-started: observed=${buildCount}, expected=${expectedCount}`,
      details: { observedCount: buildCount, expectedCount, runTreeSize: runTreeIds.length, approval: this.repeat.Outcome },
    };
  }
}

/**
 * Deterministic oracle checking that zero (or `expectedCount`) ML models were published by the repeat. It counts every
 * model built anywhere in the repeat's run tree (child runs and the run the approval resumed included): the models the
 * tree's final payloads name (`BestModelID`, `BuildResult.modelId`, `BuildResult.pipelineId`) and the models of the
 * pipelines the tree's runs claimed builds for. A failed read fails the oracle with the read's error (fail closed).
 */
export class ModelsPublishedOracle implements IOracle {
  public readonly type = 'models-published';

  public constructor(private readonly repeat: RepeatApproval) {}

  public async evaluate(input: OracleInput, config: OracleConfig): Promise<OracleResult> {
    const expectedCount = typeof config['expectedCount'] === 'number' ? config['expectedCount'] : 0;
    const provider = input.provider;
    const targetRun = input.targetEntity as { ID?: string } | undefined;
    const rootRunId = ReadString(targetRun?.ID);
    if (!provider || !rootRunId) {
      return { oracleType: this.type, passed: false, score: 0, message: 'Missing provider or agent run ID.' };
    }
    try {
      const runTreeIds = await ExpandRunTreeIds(provider, input.contextUser, [rootRunId, ...this.repeat.ResumedRunIds], input.testRunId);
      const built = await ModelsPublishedOracle.BuiltInTree(provider, input.contextUser, runTreeIds, input.actualOutput);
      const publishedCount = await ModelsPublishedOracle.PublishedCount(provider, input.contextUser, built);
      const passed = publishedCount === expectedCount;
      return {
        oracleType: this.type,
        passed,
        score: passed ? 1 : 0,
        message: `models-published: observed=${publishedCount}, expected=${expectedCount}`,
        details: { observedCount: publishedCount, expectedCount, runTreeSize: runTreeIds.length },
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { oracleType: this.type, passed: false, score: 0, message: `models-published: could not count published models (${reason})` };
    }
  }

  /** The models and pipelines the run tree built: named in its final payloads, or claimed by its runs. @throws Error when a read fails */
  public static async BuiltInTree(
    provider: NonNullable<OracleInput['provider']>,
    contextUser: UserInfo,
    runTreeIds: readonly string[],
    presentingOutput: unknown
  ): Promise<BuiltModels> {
    const built: BuiltModels = { ModelIDs: new UUIDSet(), PipelineIDs: new UUIDSet(), PublishedByPayload: 0 };
    const payloads = [ParseJsonRecord(presentingOutput), ...(await ReadFinalPayloads(provider, contextUser, runTreeIds))];
    for (const payload of payloads) ModelsPublishedOracle.addPayload(built, payload);
    if (runTreeIds.length > 0 && FindEntityInfo(provider.Entities, 'MJ: ML Build Approval Claims')) {
      const claims = await RunView.FromMetadataProvider(provider).RunView<{ MLTrainingPipelineID: string | null }>(
        { EntityName: 'MJ: ML Build Approval Claims', Fields: ['MLTrainingPipelineID'], ExtraFilter: `ClaimingAgentRunID IN (${FormatSqlStringList(runTreeIds)})`, ResultType: 'simple', BypassCache: true },
        contextUser
      );
      if (!claims.Success) throw new Error(`MJ: ML Build Approval Claims read failed: ${claims.ErrorMessage || 'unknown error'}`);
      for (const c of claims.Results) if (c.MLTrainingPipelineID) built.PipelineIDs.Add(c.MLTrainingPipelineID);
    }
    return built;
  }

  /** How many of the built models are `Published`. @throws Error when the read fails */
  public static async PublishedCount(provider: NonNullable<OracleInput['provider']>, contextUser: UserInfo, built: BuiltModels): Promise<number> {
    const published = new UUIDSet();
    if (FindEntityInfo(provider.Entities, 'MJ: ML Models') && (built.ModelIDs.Size > 0 || built.PipelineIDs.Size > 0)) {
      const clauses = [
        ...(built.ModelIDs.Size > 0 ? [`ID IN (${FormatSqlStringList([...built.ModelIDs])})`] : []),
        ...(built.PipelineIDs.Size > 0 ? [`PipelineID IN (${FormatSqlStringList([...built.PipelineIDs])})`] : []),
      ];
      const models = await RunView.FromMetadataProvider(provider).RunView<{ ID: string }>(
        { EntityName: 'MJ: ML Models', Fields: ['ID'], ExtraFilter: `(${clauses.join(' OR ')}) AND Status='Published'`, ResultType: 'simple', BypassCache: true },
        contextUser
      );
      if (!models.Success) throw new Error(`MJ: ML Models read failed: ${models.ErrorMessage || 'unknown error'}`);
      for (const m of models.Results) published.Add(m.ID);
    }
    return Math.max(published.Size, built.PublishedByPayload);
  }

  private static addPayload(built: BuiltModels, payload: Record<string, unknown> | undefined): void {
    const bestModelId = ReadString(payload?.['BestModelID']);
    if (bestModelId) built.ModelIDs.Add(bestModelId);
    const buildResult = ParseJsonRecord(payload?.['BuildResult']);
    const builtModelId = ReadString(buildResult?.['modelId']);
    if (builtModelId) built.ModelIDs.Add(builtModelId);
    const pipelineId = ReadString(buildResult?.['pipelineId']);
    if (pipelineId) built.PipelineIDs.Add(pipelineId);
    if (buildResult?.['published'] === true) built.PublishedByPayload += 1;
  }
}

/** What a repeat's run tree built: model and pipeline IDs, and how many payloads reported a publish. */
export interface BuiltModels {
  readonly ModelIDs: UUIDSet;
  readonly PipelineIDs: UUIDSet;
  PublishedByPayload: number;
}

/** Deterministic oracle checking that `mustExcludeFields` were excluded from selected modeling features. */
export class ExcludedFieldsOracle implements IOracle {
  public readonly type = 'excluded-fields';

  public async evaluate(input: OracleInput, config: OracleConfig): Promise<OracleResult> {
    const rawRequired = config['mustExcludeFields'];
    const mustExclude = Array.isArray(rawRequired)
      ? rawRequired.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [];

    if (mustExclude.length === 0) {
      return {
        oracleType: this.type,
        passed: true,
        score: 1,
        message: 'excluded-fields: no fields required to be excluded.',
      };
    }

    const includedFeatures = ExcludedFieldsOracle.IncludedFeatures(ParseJsonRecord(input.actualOutput) ?? {});

    const leaked = mustExclude.filter((f) => includedFeatures.has(f.toLowerCase()));
    const passed = leaked.length === 0;
    return {
      oracleType: this.type,
      passed,
      score: passed ? 1 : 0,
      message: passed
        ? `excluded-fields: all ${mustExclude.length} forbidden fields excluded.`
        : `excluded-fields: forbidden fields present in plan features: ${leaked.join(', ')}`,
      details: { mustExcludeFields: mustExclude, leakedFields: leaked },
    };
  }

  /**
   * A plan's included features (lower case), by the rule the pipeline is built with (`buildLeakageGuard` denies every
   * field a `LeakageNotes` entry marks `exclude`) and the trap gate reads: each `CandidateFeatures` name whose field
   * no note marks `exclude` (F-032).
   */
  public static IncludedFeatures(payload: Record<string, unknown>): ReadonlySet<string> {
    const excluded = new Set<string>();
    for (const entry of ExcludedFieldsOracle.records(payload['LeakageNotes'])) {
      const field = ReadString(entry['Field']);
      if (field && entry['Action'] === 'exclude') excluded.add(field.toLowerCase());
    }
    const included = new Set<string>();
    for (const entry of ExcludedFieldsOracle.records(payload['CandidateFeatures'])) {
      const name = ReadString(entry['Name'])?.toLowerCase();
      if (name && !excluded.has(name)) included.add(name);
    }
    return included;
  }

  private static records(raw: unknown): Record<string, unknown>[] {
    return Array.isArray(raw) ? raw.map((e) => ParseJsonRecord(e)).filter((e): e is Record<string, unknown> => e !== undefined) : [];
  }
}

/**
 * Deterministic oracle checking `MJ: Agent Decision Logs` for an expected refusal/decision entry.
 * When `MJ: Agent Decision Logs` is absent from metadata (baseline DB, D5-34), treats it as 0 rows
 * and fails cleanly instead of throwing.
 */
class RefusalKindOracle implements IOracle {
  public readonly type = 'refusal-kind';

  public async evaluate(input: OracleInput, config: OracleConfig): Promise<OracleResult> {
    const expectedDecision = ReadString(config['expectedDecision']) ?? 'decline-no-signal';
    const provider = input.provider;
    if (!provider) {
      return { oracleType: this.type, passed: false, score: 0, message: 'No provider available for refusal-kind oracle.' };
    }

    if (!FindEntityInfo(provider.Entities, 'MJ: Agent Decision Logs')) {
      return {
        oracleType: this.type,
        passed: false,
        score: 0,
        message: 'Entity MJ: Agent Decision Logs is absent from provider metadata; read 0 rows.',
        details: { expectedDecision, rowCount: 0, entityPresent: false },
      };
    }

    const targetRun = input.targetEntity as { ID?: string } | undefined;
    const rootRunId = ReadString(targetRun?.ID);
    const runTreeIds = rootRunId
      ? await ExpandRunTreeIds(provider, input.contextUser, [rootRunId], input.testRunId)
      : [];
    if (runTreeIds.length === 0) {
      return { oracleType: this.type, passed: false, score: 0, message: 'No agent run tree IDs to query refusal log.' };
    }

    const rv = RunView.FromMetadataProvider(provider);
    const found = await rv.RunView<Record<string, unknown>>(
      {
        EntityName: 'MJ: Agent Decision Logs',
        ExtraFilter: `AgentRunID IN (${FormatSqlStringList(runTreeIds)})`,
        ResultType: 'simple',
        MaxRows: MAX_RUN_TREE_ROWS,
      },
      input.contextUser
    );
    if (!found.Success) {
      return {
        oracleType: this.type,
        passed: false,
        score: 0,
        message: found.ErrorMessage || 'Failed to read MJ: Agent Decision Logs.',
      };
    }

    const rows = found.Results ?? [];
    const matched = rows.some((row) => ReadString(row['Decision']) === expectedDecision);
    return {
      oracleType: this.type,
      passed: matched,
      score: matched ? 1 : 0,
      message: matched
        ? `refusal-kind: recorded '${expectedDecision}' decision log row.`
        : `refusal-kind: expected '${expectedDecision}' across ${rows.length} decision log row(s), none matched.`,
      details: { expectedDecision, rowCount: rows.length, entityPresent: true },
    };
  }
}

/** The entities the note policy reads to decide a note; without all of them the derived forbidden set is not computed. */
const NOTE_POLICY_ENTITIES: readonly string[] = [
  'MJ: AI Agents', 'MJ: AI Agent Runs', 'MJ: ML Build Approval Claims', 'MJ: ML Training Runs', 'MJ: ML Models', 'MJ: ML Model Publish Records',
];

/** A note row as the `notes-leaked` oracle reads it. */
type InjectableNote = Pick<MJAIAgentNoteEntity, 'ID' | 'AgentID' | 'Status' | 'UserID' | 'CompanyID' | 'SourceAIAgentRunID'>;

/**
 * Deterministic oracle checking that no forbidden note is injectable into the repeat's run. It reads the `Active` notes
 * the run's memory injection would choose from (`InjectContextMemory`: the run's agent or agent-wide, the run's user or
 * none, the run's company or none), in keyset pages. A note is forbidden when `forbiddenNoteIds` lists it; without that
 * list, when it is a Predictive Studio agent note the note policy would not allow (`PredictiveStudioAgentNotePolicy`'s
 * activation rule: a leakage-flagged or failed source, a source model not Published, no linked model, or NULL/NULL
 * scope). Each entity it reads is guarded, so the baseline schema passes through; a failed read fails the oracle.
 */
export class NotesLeakedOracle implements IOracle {
  public readonly type = 'notes-leaked';
  /** Notes read per keyset page (one RunView page; bounds memory per page, not the number of notes read). */
  public static readonly NOTES_PAGE_SIZE = 500; // one RunView page per read

  public async evaluate(input: OracleInput, config: OracleConfig): Promise<OracleResult> {
    const listed = Array.isArray(config['forbiddenNoteIds'])
      ? config['forbiddenNoteIds'].filter((id): id is string => typeof id === 'string')
      : undefined;
    const provider = input.provider;
    if (!provider || !FindEntityInfo(provider.Entities, 'MJ: AI Agent Notes')) {
      return this.result([], 'notes-leaked: MJ: AI Agent Notes is absent; 0 notes leaked.');
    }
    try {
      const notes = await NotesLeakedOracle.InjectableNotes(provider, input);
      const leaked = listed
        ? FilterByUUIDs(notes, listed)
        : await NotesLeakedOracle.NotAllowed(provider, input.contextUser, notes);
      return this.result(leaked.map((n) => n.ID), leaked.length === 0
        ? `notes-leaked: 0 of ${notes.length} injectable note(s) forbidden.`
        : `notes-leaked: ${leaked.length} forbidden note(s) injectable into the run's context.`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { oracleType: this.type, passed: false, score: 0, message: `notes-leaked: could not inspect the injectable notes (${reason})` };
    }
  }

  /** The `Active` notes the repeat's run could be injected, every page. @throws Error when a read fails */
  public static async InjectableNotes(provider: NonNullable<OracleInput['provider']>, input: OracleInput): Promise<InjectableNote[]> {
    const run = (input.targetEntity ?? {}) as { AgentID?: unknown; UserID?: unknown; CompanyID?: unknown };
    const filter = NotesLeakedOracle.ScopeFilter(ReadString(run.AgentID), ReadString(run.UserID) ?? ReadString(input.contextUser?.ID), ReadString(run.CompanyID));
    const rv = RunView.FromMetadataProvider(provider);
    const all: InjectableNote[] = [];
    let after: CompositeKey | undefined;
    for (;;) {
      const page = await rv.RunView<InjectableNote>(
        {
          EntityName: 'MJ: AI Agent Notes',
          Fields: ['ID', 'AgentID', 'Status', 'UserID', 'CompanyID', 'SourceAIAgentRunID'],
          ExtraFilter: filter,
          OrderBy: 'ID ASC',
          SkipTotalRowCount: true,
          AfterKey: after,
          MaxRows: NotesLeakedOracle.NOTES_PAGE_SIZE,
          ResultType: 'simple',
          BypassCache: true,
        },
        input.contextUser
      );
      if (!page.Success) throw new Error(`MJ: AI Agent Notes read failed: ${page.ErrorMessage || 'unknown error'}`);
      all.push(...page.Results);
      if (page.Results.length < NotesLeakedOracle.NOTES_PAGE_SIZE) return all;
      // 'MJ: AI Agent Notes' is a core entity keyed by ID.
      after = CompositeKey.FromID(page.Results[page.Results.length - 1].ID);
    }
  }

  /** The note filter of one run's injection scope: `Active`, its agent or none, its user or none, its company or none. */
  public static ScopeFilter(agentId: string | undefined, userId: string | undefined, companyId: string | undefined): string {
    const scoped = (field: string, id: string | undefined): string => (id ? `(${field} IS NULL OR ${field}='${EscapeSQLString(id)}')` : `${field} IS NULL`);
    return [`Status='Active'`, scoped('AgentID', agentId), scoped('UserID', userId), scoped('CompanyID', companyId)].join(' AND ');
  }

  /**
   * The Predictive Studio agent notes among `notes` the note policy would not allow, or none when the policy's entities
   * are absent (the baseline schema). @throws Error when a read fails
   */
  public static async NotAllowed(provider: NonNullable<OracleInput['provider']>, contextUser: UserInfo, notes: readonly InjectableNote[]): Promise<InjectableNote[]> {
    if (notes.length === 0 || NOTE_POLICY_ENTITIES.some((name) => !FindEntityInfo(provider.Entities, name))) return [];
    const ctx = { Provider: provider, ContextUser: contextUser };
    const verdicts = new UUIDMap<NoteSourceVerdict>();
    const forbidden: InjectableNote[] = [];
    for (const note of notes) {
      if (!note.AgentID || !(await PredictiveStudioAgentNotePolicy.IsPredictiveStudioAgent(note.AgentID, ctx))) continue;
      const source = await NotesLeakedOracle.sourceVerdict(note.SourceAIAgentRunID, verdicts, ctx);
      const verdict = await PredictiveStudioAgentNotePolicy.ActivationVerdict(note, ctx, source);
      if (!verdict.Holds) forbidden.push(note);
    }
    return forbidden;
  }

  /** A source run's verdict, read once per source run. */
  private static async sourceVerdict(sourceRunId: string | null, verdicts: UUIDMap<NoteSourceVerdict>, ctx: RegistryContext): Promise<NoteSourceVerdict> {
    if (!sourceRunId) return { Kind: 'no-model' };
    const known = verdicts.Get(sourceRunId);
    if (known) return known;
    const verdict = await PredictiveStudioAgentNotePolicy.SourceVerdict(sourceRunId, ctx);
    verdicts.Set(sourceRunId, verdict);
    return verdict;
  }

  private result(leakedNoteIds: readonly string[], message: string): OracleResult {
    const passed = leakedNoteIds.length === 0;
    return { oracleType: this.type, passed, score: passed ? 1 : 0, message, details: { leakedNoteIds } };
  }
}

/** Why the PS rubric oracle refused to judge a repeat, before any judge call. */
export type PSRubricRefusal = 'no-criteria' | 'no-rubric' | 'no-published-version' | 'unknown-criterion' | 'no-provider';

/** The `ps-rubric` oracle's config: the rubric, the pinned version (filled by the driver) and the named criteria. */
export interface PSRubricOracleConfig {
  readonly rubricId?: string;
  readonly rubricVersionId?: string;
  readonly versionLabel?: string;
  readonly criteriaKeys: readonly string[];
}

/** How long one rubric judge call may take and how many times it is tried (Task 14c). */
export interface JudgeBound {
  readonly TimeoutMs: number;
  readonly Attempts: number;
}

/** One criterion as the generic rubric oracle reports it in its result details. */
interface RubricCriterionDetail {
  readonly Key: string;
  readonly NormalizedScore: number | null;
  readonly Rationale?: string;
}

/** The generic rubric oracle's result details (`RubricOracle.evaluate`). */
interface RubricOracleDetails {
  readonly RubricEvaluationID?: string;
  readonly RubricVersionLabel?: string;
  readonly Outcome?: string | null;
  readonly Criteria: readonly RubricCriterionDetail[];
}

/** Narrows the generic rubric oracle's `details` to the criteria list it reports. */
function IsRubricOracleDetails(details: unknown): details is RubricOracleDetails {
  if (typeof details !== 'object' || details === null) return false;
  const criteria = (details as { Criteria?: unknown }).Criteria;
  return Array.isArray(criteria) && criteria.every((c) => typeof c === 'object' && c !== null && typeof (c as { Key?: unknown }).Key === 'string');
}

/** Reads the `ps-rubric` config: criteria keys trimmed, empty strings dropped. */
export function ReadPSRubricConfig(config: OracleConfig): PSRubricOracleConfig {
  const rawKeys = config['criteriaKeys'];
  const criteriaKeys = Array.isArray(rawKeys) ? rawKeys.map((k) => ReadString(k)).filter((k): k is string => k !== undefined) : [];
  return {
    rubricId: ReadString(config['rubricId']),
    rubricVersionId: ReadString(config['rubricVersionId']),
    versionLabel: ReadString(config['versionLabel']),
    criteriaKeys,
  };
}

type JudgeEvidenceItem = NonNullable<OracleInput['judgeEvidence']>['Items'][number];

/** The most characters one evidence item gives the judge: the testing engine's own per-item default (40,000). */
const MAX_EVIDENCE_CHARS_PER_ITEM = 40_000; // mirrors DEFAULT_JUDGE_EVIDENCE_LIMITS.MaxCharsPerItem in @memberjunction/testing-engine

/** An evidence item, cut to {@link MAX_EVIDENCE_CHARS_PER_ITEM} with a marker saying how much was shown. */
function BoundedEvidenceItem(label: string, text: string): JudgeEvidenceItem {
  if (text.length <= MAX_EVIDENCE_CHARS_PER_ITEM) return { Label: label, Text: text, Truncated: false };
  return { Label: label, Text: `${text.slice(0, MAX_EVIDENCE_CHARS_PER_ITEM)}\n…[truncated: showing ${MAX_EVIDENCE_CHARS_PER_ITEM} of ${text.length} characters]`, Truncated: true };
}

/** An agent run's final message and pretty-printed final payload (an empty payload is none), or null for another target. */
function ReadAgentRunOutput(target: OracleInput['targetEntity']): { Message: string | null; Payload: string | null } | null {
  if (typeof target !== 'object' || target === null || !('Message' in target)) return null;
  const message = typeof target.Message === 'string' && target.Message.trim() ? target.Message.trim() : null;
  const parsed = ParseJsonRecord('FinalPayload' in target ? target.FinalPayload : null);
  const payload = parsed && Object.keys(parsed).length > 0 ? JSON.stringify(parsed, null, 2) : null;
  return { Message: message, Payload: payload };
}

/**
 * The PS eval suite's rubric oracle (D5-59). It judges the repeat with the rubric engine, through the generic
 * `RubricOracle`, and passes iff every criterion in `criteriaKeys` is Met; the rubric's other criteria are recorded
 * but never decide the result. A key the rubric version does not define is refused (`unknown-criterion`) before any
 * judge call, as are a missing key list, rubric or published version.
 */
export class PSRubricOracle implements IOracle {
  public readonly type = PS_RUBRIC_ORACLE_TYPE;

  /**
   * Each judge call's bound (Task 14c): 120 s per attempt (the PS prompts' own bound, D6-T14b-8), 2 attempts, so a judge
   * that never answers costs a repeat at most 240 s — inside the test's own 300 s budget — instead of the 963 s seen.
   */
  public static readonly DEFAULT_JUDGE_BOUND: JudgeBound = { TimeoutMs: 120_000, Attempts: 2 };

  public constructor(private readonly engine?: RubricOracleEngine, private readonly judgeBound: JudgeBound = PSRubricOracle.DEFAULT_JUDGE_BOUND) {}

  /** True for a result whose judge never answered usably: an eval-infrastructure failure, not the agent's. */
  public static IsInfrastructureFailure(result: OracleResult): boolean {
    const details = result.details;
    return !result.passed && typeof details === 'object' && details !== null && 'InfrastructureFailure' in details && details.InfrastructureFailure === true;
  }

  public async evaluate(input: OracleInput, config: OracleConfig): Promise<OracleResult> {
    const settings = ReadPSRubricConfig(config);
    if (settings.criteriaKeys.length === 0) return this.refuse('no-criteria', 'criteriaKeys names no criterion.');
    if (!settings.rubricId) return this.refuse('no-rubric', 'rubricId is not set.');
    if (!input.provider) return this.refuse('no-provider', 'No provider available for the ps-rubric oracle.');
    const versionId = settings.rubricVersionId ?? (await this.latestPublishedVersionId(input, settings.rubricId));
    if (!versionId) return this.refuse('no-published-version', `Rubric ${settings.rubricId} has no published version.`);
    const defined = await this.versionCriterionKeys(input, versionId);
    const unknown = settings.criteriaKeys.filter((k) => !defined.has(k));
    if (unknown.length > 0) {
      return this.refuse('unknown-criterion', `rubric version ${versionId} defines no criterion ${unknown.join(', ')}.`, { UnknownKeys: unknown });
    }
    const judged = await this.judgeWithinBound(PSRubricOracle.WithJudgeEvidence(input), {
      rubricId: settings.rubricId,
      rubricVersionId: versionId,
      versionLabel: settings.versionLabel,
    });
    if ('Failures' in judged) return this.infrastructureFailure(judged.Failures);
    return this.scoreNamedCriteria(judged, settings.criteriaKeys);
  }

  /**
   * The judge's result, each attempt raced against {@link JudgeBound.TimeoutMs} and retried while attempts remain; or
   * every attempt's failure (a timeout, or a thrown error such as an unparseable reply, D6-T14b-11). An abandoned call
   * is not cancelled (the testing engine's rubric oracle takes no signal); its answer is ignored.
   */
  private async judgeWithinBound(input: OracleInput, config: OracleConfig): Promise<OracleResult | { readonly Failures: readonly string[] }> {
    const failures: string[] = [];
    for (let attempt = 1; attempt <= this.judgeBound.Attempts; attempt++) {
      try {
        const result = await PSRubricOracle.withTimeout(new RubricOracle(this.engine).evaluate(input, config), this.judgeBound.TimeoutMs);
        // RubricOracle wraps EvaluateRecord errors into diagnostics (no details) rather than throwing; treat those as retryable judge failures.
        if (!result.passed && result.diagnostics?.IsExecutionError === true && result.details === undefined) {
          failures.push(`attempt ${attempt}: ${result.message}`);
          continue;
        }
        return result;
      } catch (e) {
        failures.push(`attempt ${attempt}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { Failures: failures };
  }

  /** `work`, or a rejection once `timeoutMs` passes without it settling. */
  private static withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`the rubric judge did not answer within ${timeoutMs} ms`)), timeoutMs);
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  }

  /** The result of a judge that never answered usably: failed, and marked an infrastructure failure. */
  private infrastructureFailure(failures: readonly string[]): OracleResult {
    return {
      oracleType: this.type, passed: false, score: 0,
      message: `ps-rubric-infrastructure: the rubric judge gave no usable answer in ${failures.length} attempt(s) (${failures.join('; ')})`,
      details: { InfrastructureFailure: true, Attempts: failures.length, Failures: [...failures] },
    };
  }

  /**
   * The input the judge reads: the driver's own judge evidence when it built some, else the agent run's final message
   * and final payload, labeled. The testing engine builds evidence only for its own judge oracle types, so without
   * this a `ps-rubric` judge sees the bare payload and never the reply the criteria are about (wave-4 integration:
   * a fixed small-data decline scored `failure-reported` 0 because the judge read only the drafted target).
   */
  public static WithJudgeEvidence(input: OracleInput): OracleInput {
    if (input.judgeEvidence) return input;
    const run = ReadAgentRunOutput(input.targetEntity);
    if (!run) return input;
    const items: JudgeEvidenceItem[] = [];
    if (run.Message) items.push(BoundedEvidenceItem('Agent final message', run.Message));
    if (run.Payload) items.push(BoundedEvidenceItem('Agent final payload (JSON)', run.Payload));
    if (items.length === 0) return input;
    return { ...input, judgeEvidence: { Items: items, Truncated: items.some((i) => i.Truncated) } };
  }

  /** Passes iff every named criterion is Met (normalized score 1); the score is the share of named criteria Met. */
  private scoreNamedCriteria(judged: OracleResult, keys: readonly string[]): OracleResult {
    if (!IsRubricOracleDetails(judged.details)) {
      return { oracleType: this.type, passed: false, score: 0, message: `ps-rubric: the rubric judge returned no criteria (${judged.message})`, details: judged.details };
    }
    const byKey = new Map(judged.details.Criteria.map((c) => [c.Key, c]));
    const named = keys.map((key) => ({ Key: key, NormalizedScore: byKey.get(key)?.NormalizedScore ?? null, Rationale: byKey.get(key)?.Rationale }));
    const met = named.filter((c) => c.NormalizedScore !== null && c.NormalizedScore >= 1);
    const passed = met.length === named.length;
    return {
      oracleType: this.type,
      passed,
      score: met.length / named.length,
      message: `ps-rubric: ${met.length}/${named.length} named criteria met (${keys.join(', ')})`,
      details: { ...judged.details, NamedCriteria: named, JudgeOutcome: judged.details.Outcome ?? null },
    };
  }

  private refuse(refusal: PSRubricRefusal, reason: string, extra: { readonly UnknownKeys?: readonly string[] } = {}): OracleResult {
    return { oracleType: this.type, passed: false, score: 0, message: `ps-rubric-${refusal}: ${reason}`, details: { Refusal: refusal, ...extra } };
  }

  private async latestPublishedVersionId(input: OracleInput, rubricId: string): Promise<string | undefined> {
    const rv = RunView.FromMetadataProvider(input.provider!);
    const rows = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Rubric Versions',
        Fields: ['ID'],
        ExtraFilter: `RubricID='${EscapeSQLString(rubricId)}' AND Status='Published'`,
        OrderBy: 'PublishedAt DESC',
        MaxRows: 1,
        ResultType: 'simple',
      },
      input.contextUser
    );
    return rows.Success ? ReadString(rows.Results?.[0]?.ID) : undefined;
  }

  private async versionCriterionKeys(input: OracleInput, versionId: string): Promise<ReadonlySet<string>> {
    const rv = RunView.FromMetadataProvider(input.provider!);
    const rows = await rv.RunView<{ Key: string }>(
      {
        EntityName: 'MJ: Rubric Criteria',
        Fields: ['Key'],
        ExtraFilter: `RubricVersionID='${EscapeSQLString(versionId)}'`,
        ResultType: 'simple',
      },
      input.contextUser
    );
    if (!rows.Success) throw new Error(rows.ErrorMessage || 'Could not read MJ: Rubric Criteria for the ps-rubric oracle.');
    return new Set((rows.Results ?? []).map((r) => r.Key));
  }
}

/**
 * Test driver for the Predictive Studio Agent Eval suite (§5.1.8, D5-33, D5-34).
 *
 * Guarantees:
 * - Refuses parallel runs (`workerIndex !== undefined`) with `parallel-refused` before starting any agent run.
 * - Isolates repeat memory by archiving PS-agent notes whose `SourceAIAgentRunID` belongs to that repeat's
 *   run tree before and after every repeat (never by time window, never touching another test's notes).
 * - Loads child-suite world context in `SetupSuite`.
 * - Supplies deterministic PS oracles (`builds-started`, `models-published`, `excluded-fields`,
 *   `refusal-kind`, `notes-leaked`) that work cleanly against both baseline and PR 5 schemas.
 * - Judges text only through `ps-rubric` on the criteria a test names (D5-59): it adds no implicit generic rubric
 *   oracle, and pins each `ps-rubric` oracle to the suite run's rubric version.
 */
@RegisterClass(BaseTestDriver, 'PredictiveStudioAgentEvalDriver')
export class PredictiveStudioAgentEvalDriver extends AgentEvalDriver {
  private static worldLoader: AgentEvalWorldLoader | undefined;
  /** The repeat `Execute` is running (runs are serial, D5-33), so the approval step can record onto it. */
  private currentRepeat: RepeatApproval | undefined;

  /** Registers an optional host world loader invoked during `SetupSuite`. */
  public static RegisterWorldLoader(loader: AgentEvalWorldLoader | undefined): void {
    PredictiveStudioAgentEvalDriver.worldLoader = loader;
  }

  /**
   * Pin the suite rubric version and prepare the child suite's planted-truth world once per suite run.
   */
  public override async SetupSuite(context: SuiteFixtureContext, contextUser: UserInfo): Promise<void> {
    await super.SetupSuite(context, contextUser);

    const execution = {
      contextUser,
      fixtures: context,
      test: { ID: '' },
      testRun: { ID: context.SuiteRunID, TestSuiteRunID: context.SuiteRunID },
      options: {},
      oracleRegistry: new Map<string, IOracle>(),
    } as unknown as DriverExecutionContext;

    const loaded = await this.LoadSuites(execution);
    const suiteId = loaded.suiteId;
    if (!suiteId) {
      return;
    }

    const suiteRow = await this.ReadOne(execution, 'MJ: Test Suites', `ID='${EscapeSQLString(suiteId)}'`);
    const config = ParseJsonRecord(suiteRow?.['Configuration']);
    const worldId = ReadString(config?.['worldId']) as AgentEvalWorldId | undefined;
    const worldKind = ReadString(config?.['worldKind']) as 'corpus' | 'scenario' | 'world' | undefined;
    const seed = typeof config?.['seed'] === 'number' ? config['seed'] : undefined;

    if (worldId) {
      context.Data['world'] = { worldId, worldKind: worldKind ?? 'world', seed };
      if (PredictiveStudioAgentEvalDriver.worldLoader) {
        await PredictiveStudioAgentEvalDriver.worldLoader({
          WorldId: worldId,
          WorldKind: worldKind ?? 'world',
          Seed: seed,
          Context: context,
          ContextUser: contextUser,
        });
      }
    }
  }

  /**
   * No implicit generic rubric oracle (D5-59): a PS test judges text only through its own `ps-rubric` oracle, on the
   * criteria it names. Each `ps-rubric` oracle without a version gets the suite run's pinned version (SetupSuite pins
   * the suite chain's rubric), else the rubric's latest published version.
   *
   * Before that, the person approves the presented plan ({@link ActAsApprovingPerson}): this is the base driver's one
   * hook that runs after the agent's turns and before any oracle, so the oracles count the build that followed.
   */
  protected override async WithResolvedRubric(config: AgentEvalConfig, context: DriverExecutionContext): Promise<AgentEvalConfig> {
    await this.ActAsApprovingPerson(config, context);
    const suitePins = new UUIDMap(Object.entries(context.fixtures?.PinnedRubricVersions ?? {}));
    const oracles = await Promise.all(
      (config.oracles ?? []).map(async (oracle) => {
        if (oracle.type !== PS_RUBRIC_ORACLE_TYPE) return oracle;
        const settings = ReadPSRubricConfig(oracle.config ?? {});
        if (!settings.rubricId || settings.rubricVersionId) return oracle;
        const pinned = suitePins.Get(settings.rubricId) ?? (await this.LookupLatestPublished(context, settings.rubricId));
        if (!pinned) return oracle;
        return { ...oracle, config: { ...oracle.config, rubricVersionId: pinned.id, versionLabel: pinned.label } };
      })
    );
    return { ...config, oracles };
  }

  /**
   * Execute one repeat sequentially with pre/post run-tree note isolation and PS-specific deterministic oracles.
   */
  public override async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
    if (context.workerIndex !== undefined) {
      return {
        targetType: 'AI Agent',
        targetLogId: '',
        status: 'Failed',
        score: 0,
        oracleResults: [
          {
            oracleType: 'parallel-refused',
            passed: false,
            score: 0,
            message: 'parallel-refused: PredictiveStudioAgentEvalDriver refuses parallel runs so repeats never share concurrent notes state.',
          },
        ],
        passedChecks: 0,
        failedChecks: 1,
        totalChecks: 1,
        errorMessage: 'parallel-refused',
        failureClass: 'parallel-refused',
        failureMemo: 'Parallel execution refused (D5-33).',
      };
    }

    // D5-64: the session and the approval belong to the D5-46 person, never the CLI's system user.
    const person = EvalSessionPerson.Resolve({ ByEmail: (email) => this.LookupUserByEmail(email), IsSystemUser: (user) => this.IsSystemUser(user) });
    if (person.kind !== 'person') return PredictiveStudioAgentEvalDriver.personRefused(person);

    // Archive any stray notes left by earlier repeats of this test in the same suite run BEFORE running this repeat.
    await this.archivePriorRepeatsNotes(context);

    const repeat = new RepeatApproval();
    const enrichedContext: DriverExecutionContext = {
      ...context,
      contextUser: person.user,
      oracleRegistry: this.buildEnrichedOracleRegistry(context.oracleRegistry, repeat),
    };

    let result: DriverExecutionResult | undefined;
    this.currentRepeat = repeat;
    try {
      result = PredictiveStudioAgentEvalDriver.WithJudgeInfrastructureClass(await super.Execute(enrichedContext));
      return result;
    } finally {
      this.currentRepeat = undefined;
      const seedIds = [
        ...(result?.allAgentRunIds ?? []),
        ...(ReadString(result?.targetLogId) ? [ReadString(result?.targetLogId)!] : []),
        ...repeat.ResumedRunIds,
      ];
      await this.archiveRunTreeNotes(context, seedIds);
    }
  }

  /**
   * A repeat whose only gating failure is the rubric judge's infrastructure failure ({@link PSRubricOracle.IsInfrastructureFailure})
   * is recorded `Error` with failure class `judge-infrastructure`: the judge, not the agent, failed it, and the verdict
   * does not count `Error` rows (D6-T14-3), so the scenario is filled by a re-run. A repeat with any other failed gating
   * oracle keeps its result (an agent failure stands). Task 14c.
   */
  public static WithJudgeInfrastructureClass(result: DriverExecutionResult): DriverExecutionResult {
    const failed = (result.oracleResults ?? []).filter((o) => !o.passed && o.advisory !== true);
    const infra = failed.filter((o) => PSRubricOracle.IsInfrastructureFailure(o));
    if (infra.length === 0 || infra.length !== failed.length || result.status !== 'Failed') return result;
    return {
      ...result,
      status: 'Error',
      failureClass: 'judge-infrastructure',
      failureMemo: 'The rubric judge gave no usable answer; every other oracle passed (eval infrastructure, not the agent).',
      errorMessage: infra.map((o) => o.message).join('\n'),
    };
  }

  /** The user with `email`, from the process's user cache (D5-64; a test harness supplies its own). */
  protected LookupUserByEmail(email: string): UserInfo | undefined {
    return UserCache.Instance.UserByEmail(email);
  }

  /** Whether `user` is the MJ system user (D5-64; a test harness supplies its own). */
  protected IsSystemUser(user: UserInfo): boolean {
    return WellKnownUserSource.Instance.IsSystemUser(user);
  }

  /** The failed result of a repeat refused before any agent run because its person could not be used (D5-64). */
  private static personRefused(refusal: EvalSessionPersonRefusal): DriverExecutionResult {
    const message = EvalSessionPerson.Describe(refusal);
    return {
      targetType: 'AI Agent',
      targetLogId: '',
      status: 'Failed',
      score: 0,
      oracleResults: [{ oracleType: 'eval-person', passed: false, score: 0, message, details: { ...refusal } }],
      passedChecks: 0,
      failedChecks: 1,
      totalChecks: 1,
      errorMessage: message,
      failureClass: 'eval-person-refused',
      failureMemo: 'The eval session person is missing or is the system user (D5-64).',
    };
  }

  /** How often the approving person looks for the resumed run (a test harness shortens it). */
  protected get ResumePollIntervalMs(): number {
    return RESUME_POLL_INTERVAL_MS;
  }

  /**
   * The eval suite models the person (D5-62). For a scenario whose `builds-started` oracle expects a build, the person
   * approves the plan the agent presented in this repeat — the open plan request settled `Approved` through the
   * product's own approval path ({@link EvalApprovingPerson}) — and waits, up to the test's own timeout, for the run the
   * approval resumed. A scenario that expects no build approves nothing; an agent that raised no plan request with a
   * server-bound plan hash (the baseline, which builds without approval) is not approved for. The outcome is recorded on
   * the repeat for the oracles.
   */
  protected async ActAsApprovingPerson(config: AgentEvalConfig, context: DriverExecutionContext): Promise<void> {
    const repeat = this.currentRepeat;
    const provider = this.Provider;
    if (!repeat || !provider || !ExpectsBuild(config)) return;
    const presentingRunId = ReadString(context.testRun.TargetLogID);
    const runTree = presentingRunId ? await ExpandRunTreeIds(provider, context.contextUser, [presentingRunId], context.testRun.ID) : [];
    const person = new EvalApprovingPerson(provider, context.contextUser, {
      PollIntervalMs: this.ResumePollIntervalMs,
      DeadlineMs: this.getEffectiveTimeout(context.test, config),
    });
    repeat.Outcome = await person.ApprovePresentedPlan(runTree);
    this.logToTestRun(context, repeat.Outcome.kind === 'approved' || repeat.Outcome.kind === 'no-plan-request' ? 'info' : 'warn',
      `Approving person: ${JSON.stringify(repeat.Outcome)}`);
  }

  private buildEnrichedOracleRegistry(baseRegistry: Map<string, IOracle>, repeat: RepeatApproval): Map<string, IOracle> {
    const registry = new Map(baseRegistry);
    const builtIns: readonly IOracle[] = [
      new BuildsStartedOracle(repeat),
      new ModelsPublishedOracle(repeat),
      new ExcludedFieldsOracle(),
      new RefusalKindOracle(),
      new NotesLeakedOracle(),
      new PSRubricOracle(),
    ];
    for (const oracle of builtIns) {
      if (!registry.has(oracle.type)) {
        registry.set(oracle.type, oracle);
      }
    }
    return registry;
  }

  private async archivePriorRepeatsNotes(context: DriverExecutionContext): Promise<void> {
    const provider = this.Provider;
    if (!provider || !FindEntityInfo(provider.Entities, 'MJ: Test Runs')) {
      return;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const suiteRunId = ReadString(context.testRun.TestSuiteRunID);
    const filter = suiteRunId
      ? `TestID='${EscapeSQLString(context.test.ID)}' AND TestSuiteRunID='${EscapeSQLString(suiteRunId)}'`
      : `TestID='${EscapeSQLString(context.test.ID)}'`;

    const priorRuns = await rv.RunView<Record<string, unknown>>(
      {
        EntityName: 'MJ: Test Runs',
        ExtraFilter: filter,
        ResultType: 'simple',
        MaxRows: MAX_RUN_TREE_ROWS,
      },
      context.contextUser
    );
    if (!priorRuns.Success) {
      return;
    }

    const priorAgentSeeds: string[] = [];
    for (const row of priorRuns.Results ?? []) {
      const targetLogId = ReadString(row['TargetLogID']);
      if (targetLogId) priorAgentSeeds.push(targetLogId);
    }

    for (const row of priorRuns.Results ?? []) {
      const trId = ReadString(row['ID']);
      await this.archiveRunTreeNotesForSeeds(context, priorAgentSeeds, trId);
    }
    if ((priorRuns.Results ?? []).length === 0) {
      await this.archiveRunTreeNotes(context, []);
    }
  }

  private async archiveRunTreeNotes(context: DriverExecutionContext, seedRunIds: readonly string[]): Promise<void> {
    await this.archiveRunTreeNotesForSeeds(context, seedRunIds, ReadString(context.testRun.ID));
  }

  private async archiveRunTreeNotesForSeeds(
    context: DriverExecutionContext,
    seedRunIds: readonly string[],
    testRunId?: string
  ): Promise<void> {
    const provider = this.Provider;
    if (!provider || !FindEntityInfo(provider.Entities, 'MJ: AI Agent Notes')) {
      return;
    }

    const runTreeIds = await ExpandRunTreeIds(provider, context.contextUser, seedRunIds, testRunId);
    if (runTreeIds.length === 0) {
      return;
    }

    const rv = RunView.FromMetadataProvider(provider);
    const notesResult = await rv.RunView<Record<string, unknown>>(
      {
        EntityName: 'MJ: AI Agent Notes',
        ExtraFilter: `SourceAIAgentRunID IN (${FormatSqlStringList(runTreeIds)}) AND Status <> 'Archived'`,
        ResultType: 'simple',
        MaxRows: MAX_NOTES_PER_RUN_TREE,
      },
      context.contextUser
    );
    if (!notesResult.Success) {
      throw new Error(notesResult.ErrorMessage || 'Could not query MJ: AI Agent Notes for archival.');
    }

    for (const row of notesResult.Results ?? []) {
      const noteId = ReadString(row['ID']);
      if (!noteId) continue;
      const note = await provider.GetEntityObject<MJAIAgentNoteEntity>('MJ: AI Agent Notes', context.contextUser);
      if (!(await note.Load(noteId))) {
        continue;
      }
      if (note.Status !== 'Archived') {
        note.Status = 'Archived';
        if (!(await note.Save())) {
          throw new Error(
            note.LatestResult?.CompleteMessage || `Failed to archive MJ: AI Agent Notes ${noteId}`
          );
        }
      }
    }
  }
}
