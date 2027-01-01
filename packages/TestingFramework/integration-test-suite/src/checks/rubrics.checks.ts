/**
 * rubrics.checks.ts — the 'rubrics' bundle. Deterministic, server transport.
 *
 * Proves the hand-written immutability triggers, not the scoring engine. Raw SQL through
 * ctx.Pool is the point: the triggers are the backstop for any path that bypasses BaseEntity.
 * Every fixture runs inside a transaction that is rolled back. A published version cannot be
 * deleted (51101), and a THROW leaves the transaction doomed, so the fixture must not commit.
 *
 *   R1 — changing PassThreshold on a published version throws 51102. The version table has
 *        no Weight column; PassThreshold is the frozen scoring input 51102 guards.
 *   R2 — moving that version from Published to Retired does not throw.
 *   R3 — inserting a criterion on a published version throws 51103.
 *   R4 — updating a score row after the evaluation is submitted throws 51110.
 *   R5 — deleting a draft version deletes its tree: a parent group, a child criterion,
 *        one criterion-level anchor, and one band. A published version of that same
 *        shape throws 51101 and is not deleted.
 *   R6 — the other raw-SQL backstops: 51104 descriptors, 51105 bands, 51106 scale
 *        direction, 51107 level value, 51108 deleting a submitted evaluation, 51109
 *        changing one. Together with R1–R5 this is 51101–51110.
 *   R7 — publishing a draft classifies it. The first publish is 1.0.0 Initial.
 *        A later draft that changes a weight is 2.0.0 Major.
 *   R8 — submitting an evaluation runs RubricScoring and stores that result.
 *   R9 — a second submit supersedes the first. Withdrawing the new one is allowed.
 *   R10 — vwRubricEvaluations.CohortMeanScore matches the engine Mean, and a Self
 *        score is counted separately rather than inside that mean.
 *   R11 — the rubric prompts ship as metadata: Rubric Evaluator, Rubric Criterion and the
 *        default judge are Active prompts with templates, and every judge an agent's rubric
 *        link names resolves to an Active prompt.
 *   R12 — the prompt service composes the stored prompts with no model call: the criterion
 *        prompt renders each criterion, and the evaluator prompt carries the named judge in its
 *        judgePrompt slot, the criteria, and the reply contract, and never the subject.
 *   R13 — an LLM evaluation runs through the stored prompts end to end. A prompt-service double
 *        answers in place of the model, but renders the real composed prompt first; the
 *        evaluation is Submitted and records the evaluator, judge and criterion prompts.
 *   R14 — a Decision evaluation runs end to end through AIDecisionRunner on Default Decision,
 *        with the scripted decision stand-in in place of Gemini Decision 2, Jev or LLM Decision. Each question
 *        carries the criterion text the Rubric Criterion prompt rendered.
 */
import { randomUUID } from 'node:crypto';
import type { ConnectionPool } from 'mssql';
import { DatabaseProviderBase, RunView, type BaseEntity } from '@memberjunction/core';
import { PostgreSQLDataProvider } from '@memberjunction/postgresql-dataprovider';
import { MJAIAgentEntity, MJAIAgentRubricEntity, MJRubricBandEntity, MJRubricCategoryEntity, MJRubricCriterionEntity, MJRubricCriterionLevelEntity, MJRubricEntity, MJRubricEvaluationEntity, MJRubricEvaluationScoreEntity, MJRubricScaleEntity, MJRubricScaleLevelEntity, MJRubricVersionEntity, MJTestEntity } from '@memberjunction/core-entities';
import { RubricScoring, type RubricVersionSnapshot } from '@memberjunction/rubrics-base';
import {
    BuildSubjectMessage, DEFAULT_RUBRIC_JUDGE_PROMPT, GetConsensus, PromptData, ProviderPromptService, ProviderRubricEngine, RenderCriteriaText,
    RUBRIC_CRITERION_PROMPT, RUBRIC_EVALUATOR_PROMPT, type RubricPromptRequest, type RubricPromptService,
} from '@memberjunction/rubrics';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { DeleteById } from './agent-live-shared';
import { RegisterScriptedDecision, ScriptedDecision, SCRIPTED_DECISION_DRIVER_CLASSES } from './decision-test-double';
import { Assert } from '@memberjunction/testing-integration';
import { IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import { NamedCheck, IntegrationCheckContext } from '@memberjunction/testing-integration';

interface RollbackTx {
    query<T = Record<string, unknown>>(sql: string): Promise<T[]>;
}

const PG_RUBRIC_TRIGGER_MESSAGES: Readonly<Record<number, string>> = {
    51101: 'published or retired rubric version cannot be deleted',
    51102: 'published rubric version is immutable',
    51103: 'Criteria of a published rubric version cannot be added, changed or removed',
    51104: 'Level descriptors of a published rubric version cannot be added, changed or removed',
    51105: 'Bands of a published rubric version cannot be added, changed or removed',
    51106: 'scale is used by a published rubric version; its type, range and direction cannot change',
    51107: 'scale is used by a published rubric version; its levels cannot be added, changed or removed',
    51108: 'submitted rubric evaluation cannot be deleted',
    51109: 'submitted rubric evaluation is immutable',
    51110: 'Scores of a submitted rubric evaluation cannot be added, changed or removed',
};

function isPg(ctx: IntegrationCheckContext): boolean {
    return ctx.Provider instanceof DatabaseProviderBase && ctx.Provider.PlatformKey === 'postgresql';
}

function poolOf(ctx: IntegrationCheckContext): ConnectionPool {
    if (!ctx.Pool) {
        throw new Error('rubrics checks require the server transport (ctx.Pool). They assert THROW from triggers, which a GraphQL provider cannot surface.');
    }
    return ctx.Pool;
}

function schemaOf(ctx: IntegrationCheckContext): string {
    return ctx.Schema && ctx.Schema.length > 0 ? ctx.Schema : '__mj';
}

async function queryDb<T = Record<string, unknown>>(ctx: IntegrationCheckContext, sql: string, isMutation = false): Promise<T[]> {
    if (ctx.Pool) {
        const res = await ctx.Pool.request().query(sql);
        return (res.recordset ?? []) as T[];
    }
    if (ctx.Provider instanceof DatabaseProviderBase) {
        const rows = await ctx.Provider.ExecuteSQL<T>(sql, undefined, { description: 'rubrics check SQL', isMutation }, ctx.User);
        return (rows ?? []) as T[];
    }
    throw new Error('rubrics checks require the server transport (a database provider).');
}

async function withRollback(ctx: IntegrationCheckContext, body: (tx: RollbackTx) => Promise<void>): Promise<void> {
    if (ctx.Provider instanceof PostgreSQLDataProvider) {
        const client = await ctx.Provider.DatabaseConnection.connect();
        try {
            await client.query('BEGIN');
            const tx: RollbackTx = {
                query: async <T = Record<string, unknown>>(sql: string): Promise<T[]> => {
                    const res = await client.query(sql);
                    return (res.rows ?? []) as T[];
                },
            };
            await body(tx);
        } finally {
            try { await client.query('ROLLBACK'); } catch { /* a RAISE EXCEPTION aborts the transaction; rollback is still the cleanup */ }
            client.release();
        }
        return;
    }
    const pool = poolOf(ctx);
    const tx = pool.transaction();
    await tx.begin();
    try {
        await body({
            query: async <T = Record<string, unknown>>(sql: string): Promise<T[]> => {
                const res = await tx.request().query(sql);
                return (res.recordset ?? []) as T[];
            },
        });
    } finally {
        try { await tx.rollback(); } catch { /* a THROW dooms the transaction; rollback is still the cleanup */ }
    }
}

async function expectThrow(tx: RollbackTx, pg: boolean, statement: string, errorNumber: number): Promise<void> {
    try {
        await tx.query(statement);
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (pg) {
            const expectedText = PG_RUBRIC_TRIGGER_MESSAGES[errorNumber];
            Assert(
                !!expectedText && message.includes(expectedText),
                `expected PG trigger error for ${errorNumber} ("${expectedText ?? 'unknown'}"), got: ${message}`,
            );
            return;
        }
        const number = (err as { number?: number }).number;
        Assert(
            number === errorNumber || message.includes(String(errorNumber)),
            `expected SQL error ${errorNumber}, got ${number ?? 'no number'}: ${message}`
        );
        return;
    }
    Assert(false, `expected SQL error ${errorNumber}, but the statement succeeded`);
}

async function insertPublishedVersion(tx: RollbackTx, pg: boolean, s: string, tag: string): Promise<string> {
    if (pg) {
        const rubricId = randomUUID();
        const versionId = randomUUID();
        await tx.query(`INSERT INTO "${s}"."Rubric" ("ID", "Name") VALUES ('${rubricId}', '${tag}')`);
        await tx.query(`
            INSERT INTO "${s}"."RubricVersion" (
                "ID", "RubricID", "MajorVersion", "MinorVersion", "PatchVersion", "Status",
                "ContentHash", "ScoringHash", "PublishedAt", "AppliedBump"
            ) VALUES (
                '${versionId}', '${rubricId}', 1, 0, 0, 'Published',
                '${tag}-content', '${tag}-scoring', NOW(), 'Initial'
            )
        `);
        return versionId;
    }
    const rows = await tx.query<{ VersionID: string }>(`
        DECLARE @rubric uniqueidentifier = NEWID(), @version uniqueidentifier = NEWID();
        INSERT INTO [${s}].[Rubric] ([ID], [Name]) VALUES (@rubric, N'${tag}');
        INSERT INTO [${s}].[RubricVersion] (
            [ID], [RubricID], [MajorVersion], [MinorVersion], [PatchVersion], [Status],
            [ContentHash], [ScoringHash], [PublishedAt], [AppliedBump]
        ) VALUES (
            @version, @rubric, 1, 0, 0, N'Published',
            N'${tag}-content', N'${tag}-scoring', SYSDATETIMEOFFSET(), N'Initial'
        );
        SELECT CONVERT(nvarchar(36), @version) AS VersionID;
    `);
    return rows[0].VersionID;
}

async function rubricRow(ctx: IntegrationCheckContext, entityName: 'MJ: Rubric Categories'): Promise<MJRubricCategoryEntity>;
async function rubricRow(ctx: IntegrationCheckContext, entityName: 'MJ: Rubrics'): Promise<MJRubricEntity>;
async function rubricRow(ctx: IntegrationCheckContext, entityName: 'MJ: AI Agents'): Promise<MJAIAgentEntity>;
async function rubricRow(ctx: IntegrationCheckContext, entityName: 'MJ: AI Agent Rubrics'): Promise<MJAIAgentRubricEntity>;
async function rubricRow(ctx: IntegrationCheckContext, entityName: 'MJ: Tests'): Promise<MJTestEntity>;
async function rubricRow(ctx: IntegrationCheckContext, entityName: 'MJ: Rubric Evaluations'): Promise<MJRubricEvaluationEntity>;
async function rubricRow(ctx: IntegrationCheckContext, entityName: 'MJ: Rubric Evaluation Scores'): Promise<MJRubricEvaluationScoreEntity>;
async function rubricRow(ctx: IntegrationCheckContext, entityName: 'MJ: Rubric Scales'): Promise<MJRubricScaleEntity>;
async function rubricRow(ctx: IntegrationCheckContext, entityName: 'MJ: Rubric Scale Levels'): Promise<MJRubricScaleLevelEntity>;
async function rubricRow(ctx: IntegrationCheckContext, entityName: 'MJ: Rubric Versions'): Promise<MJRubricVersionEntity>;
async function rubricRow(ctx: IntegrationCheckContext, entityName: 'MJ: Rubric Criteria'): Promise<MJRubricCriterionEntity>;
async function rubricRow(ctx: IntegrationCheckContext, entityName: string): Promise<BaseEntity> {
    const created = await ctx.Provider.GetEntityObject(entityName, ctx.User);
    if (!created) throw new Error(`${entityName} could not be created.`);
    created.NewRecord();
    return created;
}

async function saveRow(record: { Save(): Promise<boolean>; LatestResult?: { Message?: string } }): Promise<void> {
    const ok = await record.Save();
    Assert(ok === true, record.LatestResult?.Message || 'Save returned false');
}

const IT_WORLD = {
    category: 'IT World — Agent quality',
    agent: 'IT World — Reviewed agent',
    test: 'IT World — Judged test',
    rubric: 'IT World — Agent evaluation',
};

function sqlText(value: string): string {
    return value.replace(/'/g, "''");
}

async function idByName(ctx: IntegrationCheckContext, table: string, name: string): Promise<string | null> {
    const pg = isPg(ctx);
    const s = schemaOf(ctx);
    const found = await queryDb<{ ID: string }>(
        ctx,
        pg
            ? `SELECT "ID"::text AS "ID" FROM "${s}"."${table}" WHERE "Name" = '${sqlText(name)}' LIMIT 1`
            : `SELECT TOP 1 CONVERT(nvarchar(36), [ID]) AS ID FROM [${s}].[${table}] WHERE [Name] = N'${sqlText(name)}'`
    );
    return found[0]?.ID ?? null;
}

/**
 * The published rubric stays. The Active agent, Active test, and evaluations
 * are asserted inside a provider transaction and then rolled back, so a later
 * run does not depend on them. A previous run's copies are retired first.
 */
async function ensureItWorld(ctx: IntegrationCheckContext): Promise<void> {
    const pg = isPg(ctx);
    const s = schemaOf(ctx);
    const foundRubricId = await idByName(ctx, 'Rubric', IT_WORLD.rubric);
    Assert(foundRubricId !== null, 'the IT world rubric exists before its attachments');
    const rubricId = foundRubricId ?? '';

    let categoryId = await idByName(ctx, 'RubricCategory', IT_WORLD.category);
    if (!categoryId) {
        const category = await rubricRow(ctx, 'MJ: Rubric Categories');
        category.Name = IT_WORLD.category;
        category.Description = 'Criteria for judging an agent run.';
        await saveRow(category);
        categoryId = category.ID;
    }
    const categoryKey = categoryId ?? '';
    const rubric = await rubricRow(ctx, 'MJ: Rubrics');
    await rubric.Load(rubricId);
    if ((rubric.CategoryID ?? '').toLowerCase() !== categoryKey.toLowerCase()) {
        rubric.CategoryID = categoryKey;
        await saveRow(rubric);
    }

    await retireItWorldAttachments(ctx);
    const links = await queryDb<{ ID: string; AgentName: string; Status: string; IsDefault: boolean | number }>(
        ctx,
        pg
            ? `SELECT ar."ID"::text AS "ID", a."Name" AS "AgentName", ar."Status" AS "Status", ar."IsDefault" AS "IsDefault"
               FROM "${s}"."AIAgentRubric" ar
               INNER JOIN "${s}"."AIAgent" a ON a."ID" = ar."AgentID"
               WHERE ar."RubricID" = '${rubricId}' AND ar."Purpose" = 'Evaluation'`
            : `SELECT CONVERT(nvarchar(36), ar.[ID]) AS ID, a.[Name] AS AgentName, ar.[Status] AS Status, ar.[IsDefault] AS IsDefault
               FROM [${s}].[AIAgentRubric] ar
               INNER JOIN [${s}].[AIAgent] a ON a.[ID] = ar.[AgentID]
               WHERE ar.[RubricID] = '${rubricId}' AND ar.[Purpose] = N'Evaluation'`
    );
    for (const link of links) {
        if (link.Status === 'Disabled' && !link.IsDefault) continue;
        const row = await rubricRow(ctx, 'MJ: AI Agent Rubrics');
        await row.Load(link.ID);
        row.Status = 'Disabled';
        row.IsDefault = false;
        await saveRow(row);
    }

    const type = await queryDb<{ ID: string }>(
        ctx,
        pg
            ? `SELECT "ID"::text AS "ID" FROM "${s}"."TestType" WHERE "Name" = 'Agent Eval' LIMIT 1`
            : `SELECT TOP 1 CONVERT(nvarchar(36), [ID]) AS ID FROM [${s}].[TestType] WHERE [Name] = N'Agent Eval'`
    );
    const typeId = type[0]?.ID;
    if (!typeId) throw new Error('the Agent Eval test type exists');
    const published = await queryDb<{ ID: string }>(
        ctx,
        pg
            ? `SELECT "ID"::text AS "ID" FROM "${s}"."RubricVersion" WHERE "RubricID" = '${rubricId}' AND "Status" = 'Published' LIMIT 1`
            : `SELECT TOP 1 CONVERT(nvarchar(36), [ID]) AS ID FROM [${s}].[RubricVersion] WHERE [RubricID] = '${rubricId}' AND [Status] = N'Published'`
    );
    const versionId = published[0].ID;
    const leafRows = await queryDb<{ ID: string; ScaleID: string; Key: string }>(
        ctx,
        pg
            ? `SELECT "ID"::text AS "ID", "ScaleID"::text AS "ScaleID", "Key" AS "Key"
               FROM "${s}"."RubricCriterion"
               WHERE "RubricVersionID" = '${versionId}' AND "NodeType" = 'Criterion'`
            : `SELECT CONVERT(nvarchar(36), [ID]) AS ID, CONVERT(nvarchar(36), [ScaleID]) AS ScaleID, [Key] AS [Key]
               FROM [${s}].[RubricCriterion]
               WHERE [RubricVersionID] = '${versionId}' AND [NodeType] = N'Criterion'`
    );
    const subjectEntity = await queryDb<{ ID: string }>(
        ctx,
        pg
            ? `SELECT "ID"::text AS "ID" FROM "${s}"."Entity" WHERE "Name" = 'MJ: AI Agents' LIMIT 1`
            : `SELECT TOP 1 CONVERT(nvarchar(36), [ID]) AS ID FROM [${s}].[Entity] WHERE [Name] = N'MJ: AI Agents'`
    );
    const subjectEntityId = subjectEntity[0].ID;
    await withProviderRollback(ctx, async () => {
        const agent = await rubricRow(ctx, 'MJ: AI Agents');
        agent.Name = IT_WORLD.agent;
        agent.Description = 'The agent the IT world rubric reviews.';
        agent.Status = 'Active';
        await saveRow(agent);
        const link = await rubricRow(ctx, 'MJ: AI Agent Rubrics');
        link.AgentID = agent.ID;
        link.RubricID = rubricId;
        link.Purpose = 'Evaluation';
        link.Status = 'Active';
        link.IsDefault = true;
        await saveRow(link);
        Assert(link.Status === 'Active' && link.IsDefault === true && link.Purpose === 'Evaluation', 'the IT agent link is the Active default Evaluation link');
        const expected = JSON.stringify({ semanticGoals: ['The answer names the source.'] });
        const configuration = JSON.stringify({ agentId: agent.ID, oracles: [{ type: 'trace-no-errors', weight: 1 }] });
        const test = await rubricRow(ctx, 'MJ: Tests');
        test.Name = IT_WORLD.test;
        test.TypeID = typeId;
        test.Status = 'Active';
        test.Description = "Judges the IT world agent with that agent's Evaluation rubric.";
        test.InputDefinition = JSON.stringify({ userMessage: 'Summarize the source and name it.' });
        test.ExpectedOutcomes = expected;
        test.Configuration = configuration;
        await saveRow(test);
        Assert(test.RubricID == null || test.RubricID === '', 'the judged test does not pin Test.RubricID');
        Assert(!String(test.ExpectedOutcomes ?? '').includes('llm-judge'), 'the judged test has no llm-judge oracle');
        Assert(!String(test.ExpectedOutcomes ?? '').includes('trace-no-errors'), 'the trace oracle is not stored on ExpectedOutcomes');
        const storedAgentId = typeof test.Configuration === 'string'
            ? (JSON.parse(test.Configuration || '{}') as { agentId?: string }).agentId
            : (test.Configuration as { agentId?: string } | null)?.agentId;
        Assert(UUIDsEqual(storedAgentId, agent.ID), 'the judged test aims at the IT agent');
        Assert(String(test.Configuration ?? '').includes('trace-no-errors'), 'the trace oracle is in Configuration.oracles');
        const evaluation = await rubricRow(ctx, 'MJ: Rubric Evaluations');
        evaluation.RubricVersionID = versionId;
        evaluation.SubjectEntityID = subjectEntityId;
        evaluation.SubjectRecordID = agent.ID;
        evaluation.EvaluatorType = 'Human';
        evaluation.EvaluatorUserID = ctx.User.ID;
        evaluation.Status = 'Draft';
        await saveRow(evaluation);
        for (const leaf of leafRows) {
            const met = await queryDb<{ ID: string }>(
                ctx,
                pg
                    ? `SELECT "ID"::text AS "ID" FROM "${s}"."RubricScaleLevel" WHERE "ScaleID" = '${leaf.ScaleID}' AND "Label" = 'Met' LIMIT 1`
                    : `SELECT TOP 1 CONVERT(nvarchar(36), [ID]) AS ID FROM [${s}].[RubricScaleLevel] WHERE [ScaleID] = '${leaf.ScaleID}' AND [Label] = N'Met'`
            );
            Assert(!!met[0], 'each IT world leaf has a Met level');
            const score = await rubricRow(ctx, 'MJ: Rubric Evaluation Scores');
            score.EvaluationID = evaluation.ID;
            score.CriterionID = leaf.ID;
            score.ScaleLevelID = met[0].ID;
            score.Rationale = 'Met.';
            await saveRow(score);
        }
        evaluation.Status = 'Submitted';
        await saveRow(evaluation);
        Assert(evaluation.Outcome === 'Passed', `the human evaluation outcome was ${evaluation.Outcome}`);
        await ensureItWorldDetails(ctx, rubricId, versionId, leafRows, subjectEntityId, agent.ID);
    });
    const category = await queryDb<{ CategoryID: string }>(
        ctx,
        pg
            ? `SELECT "CategoryID"::text AS "CategoryID" FROM "${s}"."Rubric" WHERE "ID" = '${rubricId}'`
            : `SELECT [CategoryID] AS CategoryID FROM [${s}].[Rubric] WHERE [ID] = '${rubricId}'`
    );
    Assert(String(category[0].CategoryID).toLowerCase() === categoryKey.toLowerCase(), 'the IT world rubric is in IT World — Agent quality');
}

/** A previous run's agent, test, and submitted evaluations are not left Active. */
async function retireItWorldAttachments(ctx: IntegrationCheckContext): Promise<void> {
    const pg = isPg(ctx);
    const s = schemaOf(ctx);
    const tag = Date.now().toString(36);
    const agentId = await idByName(ctx, 'AIAgent', IT_WORLD.agent);
    if (agentId) {
        await queryDb(
            ctx,
            pg
                ? `UPDATE "${s}"."RubricEvaluation" SET "Status" = 'Withdrawn' WHERE "SubjectRecordID" = '${agentId}' AND "Status" = 'Submitted'`
                : `UPDATE [${s}].[RubricEvaluation] SET [Status] = N'Withdrawn' WHERE [SubjectRecordID] = N'${agentId}' AND [Status] = N'Submitted'`,
            true
        );
        const agent = await ctx.Provider.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', ctx.User);
        await agent.Load(agentId);
        agent.Status = 'Disabled';
        agent.Name = `${IT_WORLD.agent} (retired ${tag})`;
        await saveRow(agent);
        const links = await queryDb<{ ID: string }>(
            ctx,
            pg
                ? `SELECT "ID"::text AS "ID" FROM "${s}"."AIAgentRubric" WHERE "AgentID" = '${agentId}' AND ("Status" <> 'Disabled' OR "IsDefault" = TRUE)`
                : `SELECT CONVERT(nvarchar(36), [ID]) AS ID FROM [${s}].[AIAgentRubric] WHERE [AgentID] = '${agentId}' AND ([Status] <> N'Disabled' OR [IsDefault] = 1)`
        );
        for (const link of links) {
            const row = await rubricRow(ctx, 'MJ: AI Agent Rubrics');
            await row.Load(link.ID);
            row.Status = 'Disabled';
            row.IsDefault = false;
            await saveRow(row);
        }
    }
    const testId = await idByName(ctx, 'Test', IT_WORLD.test);
    if (testId) {
        const test = await rubricRow(ctx, 'MJ: Tests');
        await test.Load(testId);
        test.Status = 'Disabled';
        test.Name = `${IT_WORLD.test} (retired ${tag})`;
        await saveRow(test);
    }
}

/** Anchors, bands, and a submitted evaluation of each kind, with a score on every leaf. */
async function ensureItWorldDetails(ctx: IntegrationCheckContext, rubricId: string, versionId: string, leaves: { ID: string; ScaleID: string; Key: string }[], subjectEntityId: string, agentId: string): Promise<void> {
    const pg = isPg(ctx);
    const s = schemaOf(ctx);
    const scaleId = leaves[0]?.ScaleID;
    if (!scaleId) return;
    const levels = await queryDb<{ ID: string; Label: string }>(
        ctx,
        pg
            ? `SELECT "ID"::text AS "ID", "Label" AS "Label" FROM "${s}"."RubricScaleLevel" WHERE "ScaleID" = '${scaleId}'`
            : `SELECT CONVERT(nvarchar(36), [ID]) AS ID, [Label] AS Label FROM [${s}].[RubricScaleLevel] WHERE [ScaleID] = '${scaleId}'`
    );
    const levelId = new Map(levels.map(level => [level.Label, level.ID]));
    const met = levelId.get('Met');
    const missed = levelId.get('Not met');
    Assert(!!met && !!missed, 'the IT world scale has Met and Not met');
    const criteria = await queryDb<{ ID: string }>(
        ctx,
        pg
            ? `SELECT c."ID"::text AS "ID"
               FROM "${s}"."RubricCriterion" c
               INNER JOIN "${s}"."RubricVersion" v ON v."ID" = c."RubricVersionID"
               WHERE v."RubricID" = '${rubricId}' AND v."Status" = 'Draft' AND c."NodeType" = 'Criterion'`
            : `SELECT CONVERT(nvarchar(36), c.[ID]) AS ID
               FROM [${s}].[RubricCriterion] c
               INNER JOIN [${s}].[RubricVersion] v ON v.[ID] = c.[RubricVersionID]
               WHERE v.[RubricID] = '${rubricId}' AND v.[Status] = N'Draft' AND c.[NodeType] = N'Criterion'`
    );
    for (const criterion of criteria) {
        await ensureAnchor(ctx, criterion.ID, met!, 'The answer matches the source.');
        await ensureAnchor(ctx, criterion.ID, missed!, 'Does not meet: the answer misses the source.');
    }
    const drafts = await queryDb<{ ID: string }>(
        ctx,
        pg
            ? `SELECT "ID"::text AS "ID" FROM "${s}"."RubricVersion" WHERE "RubricID" = '${rubricId}' AND "Status" = 'Draft'`
            : `SELECT CONVERT(nvarchar(36), [ID]) AS ID FROM [${s}].[RubricVersion] WHERE [RubricID] = '${rubricId}' AND [Status] = N'Draft'`
    );
    for (const version of drafts) {
        await ensureBand(ctx, version.ID, 'Needs work', 0, 0.5, 'Warning', 0);
    }
    await ensureScoredEvaluation(ctx, versionId, subjectEntityId, agentId, 'Deterministic', 'IT World — Deterministic', leaves, met!, missed!, new Set(['sourcing']));
    await ensureScoredEvaluation(ctx, versionId, subjectEntityId, agentId, 'Self', 'IT World — Self check', leaves, met!, missed!, new Set());
}

async function ensureAnchor(ctx: IntegrationCheckContext, criterionId: string, scaleLevelId: string, descriptor: string): Promise<void> {
    const pg = isPg(ctx);
    const s = schemaOf(ctx);
    const found = await queryDb<{ ID: string }>(
        ctx,
        pg
            ? `SELECT "ID"::text AS "ID" FROM "${s}"."RubricCriterionLevel" WHERE "CriterionID" = '${criterionId}' AND "ScaleLevelID" = '${scaleLevelId}' LIMIT 1`
            : `SELECT TOP 1 [ID] AS ID FROM [${s}].[RubricCriterionLevel] WHERE [CriterionID] = '${criterionId}' AND [ScaleLevelID] = '${scaleLevelId}'`
    );
    if (found[0]) return;
    const row = await ctx.Provider.GetEntityObject<MJRubricCriterionLevelEntity>('MJ: Rubric Criterion Levels', ctx.User);
    row.NewRecord();
    row.CriterionID = criterionId;
    row.ScaleLevelID = scaleLevelId;
    row.Descriptor = descriptor;
    await saveEntity(row);
}

async function ensureBand(ctx: IntegrationCheckContext, versionId: string, label: string, min: number, max: number, tone: 'Error' | 'Info' | 'Neutral' | 'Success' | 'Warning', sequence: number): Promise<void> {
    const pg = isPg(ctx);
    const s = schemaOf(ctx);
    const found = await queryDb<{ ID: string }>(
        ctx,
        pg
            ? `SELECT "ID"::text AS "ID" FROM "${s}"."RubricBand" WHERE "RubricVersionID" = '${versionId}' AND "Label" = '${sqlText(label)}' LIMIT 1`
            : `SELECT TOP 1 [ID] AS ID FROM [${s}].[RubricBand] WHERE [RubricVersionID] = '${versionId}' AND [Label] = N'${sqlText(label)}'`
    );
    if (found[0]) return;
    const row = await ctx.Provider.GetEntityObject<MJRubricBandEntity>('MJ: Rubric Bands', ctx.User);
    row.NewRecord();
    row.RubricVersionID = versionId;
    row.Label = label;
    row.MinScore = min;
    row.MaxScore = max;
    row.DisplayTone = tone;
    row.Sequence = sequence;
    await saveEntity(row);
}

async function ensureScoredEvaluation(ctx: IntegrationCheckContext, versionId: string, subjectEntityId: string, agentId: string, evaluatorType: 'Agent' | 'Human' | 'External' | 'Deterministic' | 'Self' | 'AIPrompt', evaluatorName: string, leaves: { ID: string; Key: string }[], met: string, missed: string, missKeys: Set<string>): Promise<void> {
    // This runs inside the provider transaction that just inserted an evaluation. A second
    // connection's SELECT waits on that lock until the request timeout, so the read stays
    // on the provider connection.
    const found = await RunView.FromMetadataProvider(ctx.Provider).RunView({
        EntityName: 'MJ: Rubric Evaluations',
        ExtraFilter: `RubricVersionID='${versionId}' AND EvaluatorType='${evaluatorType}' AND SubjectRecordID='${sqlText(agentId)}'`,
        ResultType: 'simple',
        MaxRows: 1,
    }, ctx.User);
    if (!found.Success) throw new Error(found.ErrorMessage || 'Could not read MJ: Rubric Evaluations.');
    if ((found.Results ?? []).length > 0) return;
    const evaluation = await ctx.Provider.GetEntityObject<MJRubricEvaluationEntity>('MJ: Rubric Evaluations', ctx.User);
    evaluation.NewRecord();
    evaluation.RubricVersionID = versionId;
    evaluation.SubjectEntityID = subjectEntityId;
    evaluation.SubjectRecordID = agentId;
    evaluation.EvaluatorType = evaluatorType;
    evaluation.EvaluatorName = evaluatorName;
    evaluation.Status = 'Draft';
    await saveEntity(evaluation);
    for (const leaf of leaves) {
        const score = await ctx.Provider.GetEntityObject<MJRubricEvaluationScoreEntity>('MJ: Rubric Evaluation Scores', ctx.User);
        score.NewRecord();
        score.EvaluationID = evaluation.ID;
        score.CriterionID = leaf.ID;
        score.ScaleLevelID = missKeys.has(leaf.Key) ? missed : met;
        score.Rationale = missKeys.has(leaf.Key) ? 'Not met.' : 'Met.';
        score.Evidence = JSON.stringify([{ Type: 'Quote', Text: 'The IT world wrote this score.' }]);
        await saveEntity(score);
    }
    evaluation.Status = 'Submitted';
    await saveEntity(evaluation);
}

async function saveEntity(record: { Save(): Promise<boolean>; LatestResult?: { Message?: string } }): Promise<void> {
    const ok = await record.Save();
    Assert(ok === true, record.LatestResult?.Message || 'Save returned false');
}

async function withProviderRollback(ctx: IntegrationCheckContext, body: () => Promise<void>): Promise<void> {
    const provider = ctx.Provider as IntegrationCheckContext['Provider'] & {
        BeginTransaction?: () => Promise<void>;
        RollbackTransaction?: () => Promise<void>;
    };
    if (!provider.BeginTransaction || !provider.RollbackTransaction) {
        throw new Error('The publish and submit checks need a provider transaction so the fixture rolls back.');
    }
    await provider.BeginTransaction();
    try {
        await body();
    } finally {
        try { await provider.RollbackTransaction(); } catch { /* a failed statement can doom the transaction */ }
    }
}

function scoringVersion(ids: { versionId: string; rubricId: string; criterionId: string; scaleId: string; levelId: string }, weight: number): RubricVersionSnapshot {
    return {
        id: ids.versionId,
        rubricId: ids.rubricId,
        notApplicablePolicy: 'ExcludeAndRedistribute',
        scoreDisplayMin: 0,
        scoreDisplayMax: 100,
        nodes: [{
            id: ids.criterionId,
            key: 'clarity',
            name: 'Clarity',
            nodeType: 'Criterion',
            scaleId: ids.scaleId,
            weight,
            isAdvisory: false,
            isGate: false,
            evidenceRequired: false,
            rationaleRequired: false,
            sequence: 0,
        }],
        scales: [{
            id: ids.scaleId,
            scaleType: 'Levels',
            higherIsBetter: true,
            levels: [{ id: ids.levelId, label: 'High', value: 1, normalizedValue: 1, sequence: 0 }],
        }],
        bands: [],
    };
}


/** The judge R12 and R13 compose, one of the per-agent judges the metadata ships. */
const SAGE_JUDGE = 'Rubric Judge - Sage';

/** A two-criterion Met / Not met rubric with anchors, held in memory. Enough for the prompts to render. */
function promptVersion(): RubricVersionSnapshot {
    const leaf = {
        nodeType: 'Criterion' as const, scaleId: 'met', weight: 1, isAdvisory: false, isGate: false,
        evidenceRequired: false, rationaleRequired: false,
    };
    return {
        id: 'it-prompt-version', rubricId: 'it-prompt-rubric', instructions: 'Judge the reply only.', notApplicablePolicy: 'NotAllowed', passThreshold: 0.5,
        scoreDisplayMin: 0, scoreDisplayMax: 100,
        nodes: [
            { ...leaf, id: 'accuracy', key: 'accuracy', name: 'Accuracy', isGate: true, sequence: 0,
                anchors: [{ scaleLevelId: 'met', descriptor: 'The answer matches the source.' }] },
            { ...leaf, id: 'sourcing', key: 'sourcing', name: 'Sourcing', sequence: 1, anchors: [] },
        ],
        scales: [{ id: 'met', scaleType: 'Levels', higherIsBetter: true, levels: [
            { id: 'not-met', label: 'Not met', value: 0, normalizedValue: 0, sequence: 0 },
            { id: 'met', label: 'Met', value: 1, normalizedValue: 1, sequence: 1 },
        ] }],
        bands: [],
    };
}

/** Publishes a Met / Not met rubric with two criteria inside the caller's transaction. Returns the version id. */
async function publishPromptRubric(ctx: IntegrationCheckContext, tag: string): Promise<string> {
    const rubric = await rubricRow(ctx, 'MJ: Rubrics');
    rubric.Name = tag;
    rubric.Status = 'Active';
    await saveRow(rubric);
    const scale = await rubricRow(ctx, 'MJ: Rubric Scales');
    scale.Name = `${tag}-scale`;
    scale.ScaleType = 'Levels';
    await saveRow(scale);
    const levels: Record<string, string> = {};
    for (const [label, value] of [['Not met', 0], ['Met', 1]] as const) {
        const level = await rubricRow(ctx, 'MJ: Rubric Scale Levels');
        level.ScaleID = scale.ID;
        level.Label = label;
        level.Value = value;
        level.NormalizedValue = value;
        level.Sequence = value;
        await saveRow(level);
        levels[label] = level.ID;
    }
    const version = await rubricRow(ctx, 'MJ: Rubric Versions');
    version.RubricID = rubric.ID;
    version.Status = 'Draft';
    version.NotApplicablePolicy = 'NotAllowed';
    version.PassThreshold = 0.5;
    await saveRow(version);
    for (const [index, key] of ['accuracy', 'sourcing'].entries()) {
        const criterion = await rubricRow(ctx, 'MJ: Rubric Criteria');
        criterion.RubricVersionID = version.ID;
        criterion.Key = key;
        criterion.Name = key === 'accuracy' ? 'Accuracy' : 'Sourcing';
        criterion.NodeType = 'Criterion';
        criterion.ScaleID = scale.ID;
        criterion.Weight = 1;
        criterion.Sequence = index;
        await saveRow(criterion);
        // Written through the provider, never ctx.Pool: a pool read would wait on this uncommitted transaction.
        const anchor = await ctx.Provider.GetEntityObject<MJRubricCriterionLevelEntity>('MJ: Rubric Criterion Levels', ctx.User);
        anchor.NewRecord();
        anchor.CriterionID = criterion.ID;
        anchor.ScaleLevelID = levels['Met'];
        anchor.Descriptor = `Meets ${key}.`;
        await saveEntity(anchor);
    }
    version.Status = 'Published';
    await saveRow(version);
    return version.ID;
}

async function anyEntityId(ctx: IntegrationCheckContext): Promise<{ id: string; name: string }> {
    const s = schemaOf(ctx);
    const rows = await queryDb<{ ID: string; Name: string }>(
        ctx,
        isPg(ctx)
            ? `SELECT "ID"::text AS "ID", "Name" AS "Name" FROM "${s}"."Entity" WHERE "Name" = 'MJ: Users' LIMIT 1`
            : `SELECT TOP 1 CONVERT(nvarchar(36), [ID]) AS ID, [Name] FROM [${s}].[Entity] WHERE [Name] = N'MJ: Users'`,
    );
    Assert(rows.length === 1, 'the MJ: Users entity row exists');
    return { id: rows[0].ID, name: rows[0].Name };
}

/** Reads an evaluation's stored evaluator fields after the engine has written it. */
async function storedEvaluation(ctx: IntegrationCheckContext, id: string): Promise<MJRubricEvaluationEntity> {
    const evaluation = await rubricRow(ctx, 'MJ: Rubric Evaluations');
    Assert(await evaluation.Load(id), `evaluation ${id} loads`);
    return evaluation;
}

export const RubricsChecks: NamedCheck[] = [
    {
        Id: 'rubrics.R1',
        Name: 'R1: changing PassThreshold on a published version throws 51102',
        Fn: async (ctx): Promise<void> => {
            const pg = isPg(ctx);
            const s = schemaOf(ctx);
            const tag = `it-rubrics-r1-${Date.now().toString(36)}`;
            await withRollback(ctx, async (tx) => {
                const versionId = await insertPublishedVersion(tx, pg, s, tag);
                await expectThrow(
                    tx,
                    pg,
                    pg
                        ? `UPDATE "${s}"."RubricVersion" SET "PassThreshold" = 0.500000 WHERE "ID" = '${versionId}'`
                        : `UPDATE [${s}].[RubricVersion] SET [PassThreshold] = 0.500000 WHERE [ID] = '${versionId}'`,
                    51102
                );
            });
        },
    },
    {
        Id: 'rubrics.R2',
        Name: 'R2: a published version may move to Retired',
        Fn: async (ctx): Promise<void> => {
            const pg = isPg(ctx);
            const s = schemaOf(ctx);
            const tag = `it-rubrics-r2-${Date.now().toString(36)}`;
            await withRollback(ctx, async (tx) => {
                const versionId = await insertPublishedVersion(tx, pg, s, tag);
                await tx.query(
                    pg
                        ? `UPDATE "${s}"."RubricVersion" SET "Status" = 'Retired', "RetiredAt" = NOW() WHERE "ID" = '${versionId}'`
                        : `UPDATE [${s}].[RubricVersion] SET [Status] = N'Retired', [RetiredAt] = SYSDATETIMEOFFSET() WHERE [ID] = '${versionId}'`
                );
                const status = await tx.query<{ Status: string }>(
                    pg
                        ? `SELECT "Status" AS "Status" FROM "${s}"."RubricVersion" WHERE "ID" = '${versionId}'`
                        : `SELECT [Status] AS Status FROM [${s}].[RubricVersion] WHERE [ID] = '${versionId}'`
                );
                Assert(status[0].Status === 'Retired', `expected Retired, got ${status[0].Status}`);
            });
        },
    },
    {
        Id: 'rubrics.R3',
        Name: 'R3: inserting a criterion on a published version throws 51103',
        Fn: async (ctx): Promise<void> => {
            const pg = isPg(ctx);
            const s = schemaOf(ctx);
            const tag = `it-rubrics-r3-${Date.now().toString(36)}`;
            await withRollback(ctx, async (tx) => {
                const versionId = await insertPublishedVersion(tx, pg, s, tag);
                await expectThrow(
                    tx,
                    pg,
                    pg
                        ? `INSERT INTO "${s}"."RubricCriterion" ("RubricVersionID", "Key", "Name", "NodeType")
                           VALUES ('${versionId}', 'clarity', 'Clarity', 'Group')`
                        : `INSERT INTO [${s}].[RubricCriterion] ([RubricVersionID], [Key], [Name], [NodeType])
                           VALUES ('${versionId}', N'clarity', N'Clarity', N'Group')`,
                    51103
                );
            });
        },
    },
    {
        Id: 'rubrics.R4',
        Name: 'R4: updating a score row after submit throws 51110',
        Fn: async (ctx): Promise<void> => {
            const pg = isPg(ctx);
            const s = schemaOf(ctx);
            const tag = `it-rubrics-r4-${Date.now().toString(36)}`;
            await withRollback(ctx, async (tx) => {
                let scoreId: string;
                if (pg) {
                    const rubricId = randomUUID();
                    const versionId = randomUUID();
                    const criterionId = randomUUID();
                    const evaluationId = randomUUID();
                    scoreId = randomUUID();
                    const ent = await tx.query<{ ID: string }>(`SELECT "ID"::text AS "ID" FROM "${s}"."Entity" ORDER BY "Name" LIMIT 1`);
                    const entityId = ent[0].ID;
                    await tx.query(`INSERT INTO "${s}"."Rubric" ("ID", "Name") VALUES ('${rubricId}', '${tag}')`);
                    await tx.query(`INSERT INTO "${s}"."RubricVersion" ("ID", "RubricID", "Status") VALUES ('${versionId}', '${rubricId}', 'Draft')`);
                    await tx.query(`INSERT INTO "${s}"."RubricCriterion" ("ID", "RubricVersionID", "Key", "Name", "NodeType") VALUES ('${criterionId}', '${versionId}', 'clarity', 'Clarity', 'Group')`);
                    await tx.query(`
                        INSERT INTO "${s}"."RubricEvaluation" ("ID", "RubricVersionID", "SubjectEntityID", "SubjectRecordID", "EvaluatorType", "Status")
                        VALUES ('${evaluationId}', '${versionId}', '${entityId}', '${tag}', 'Self', 'Draft')
                    `);
                    await tx.query(`INSERT INTO "${s}"."RubricEvaluationScore" ("ID", "EvaluationID", "CriterionID", "NormalizedScore") VALUES ('${scoreId}', '${evaluationId}', '${criterionId}', 0.500000)`);
                    await tx.query(`UPDATE "${s}"."RubricEvaluation" SET "Status" = 'Submitted', "SubmittedAt" = NOW(), "Outcome" = 'Scored' WHERE "ID" = '${evaluationId}'`);
                } else {
                    const setup = await tx.query<{ ScoreID: string }>(`
                        DECLARE @rubric uniqueidentifier = NEWID(),
                                @version uniqueidentifier = NEWID(),
                                @criterion uniqueidentifier = NEWID(),
                                @evaluation uniqueidentifier = NEWID(),
                                @score uniqueidentifier = NEWID(),
                                @entity uniqueidentifier = (SELECT TOP 1 [ID] FROM [${s}].[Entity] ORDER BY [Name]);
                        INSERT INTO [${s}].[Rubric] ([ID], [Name]) VALUES (@rubric, N'${tag}');
                        INSERT INTO [${s}].[RubricVersion] ([ID], [RubricID], [Status])
                            VALUES (@version, @rubric, N'Draft');
                        INSERT INTO [${s}].[RubricCriterion] ([ID], [RubricVersionID], [Key], [Name], [NodeType])
                            VALUES (@criterion, @version, N'clarity', N'Clarity', N'Group');
                        INSERT INTO [${s}].[RubricEvaluation] (
                            [ID], [RubricVersionID], [SubjectEntityID], [SubjectRecordID], [EvaluatorType], [Status]
                        ) VALUES (
                            @evaluation, @version, @entity, N'${tag}', N'Self', N'Draft'
                        );
                        INSERT INTO [${s}].[RubricEvaluationScore] ([ID], [EvaluationID], [CriterionID], [NormalizedScore])
                            VALUES (@score, @evaluation, @criterion, 0.500000);
                        UPDATE [${s}].[RubricEvaluation]
                           SET [Status] = N'Submitted', [SubmittedAt] = SYSDATETIMEOFFSET(), [Outcome] = N'Scored'
                         WHERE [ID] = @evaluation;
                        SELECT CONVERT(nvarchar(36), @score) AS ScoreID;
                    `);
                    scoreId = setup[0].ScoreID;
                }
                await expectThrow(
                    tx,
                    pg,
                    pg
                        ? `UPDATE "${s}"."RubricEvaluationScore" SET "NormalizedScore" = 0.250000 WHERE "ID" = '${scoreId}'`
                        : `UPDATE [${s}].[RubricEvaluationScore] SET [NormalizedScore] = 0.250000 WHERE [ID] = '${scoreId}'`,
                    51110
                );
            });
        },
    },
    {
        Id: 'rubrics.R5',
        Name: 'R5: deleting a draft version deletes its tree; a published tree throws 51101',
        Fn: async (ctx): Promise<void> => {
            const pg = isPg(ctx);
            const s = schemaOf(ctx);
            const buildTree = async (tx: RollbackTx, tag: string, publish: boolean): Promise<string> => {
                if (pg) {
                    const rubricId = randomUUID();
                    const versionId = randomUUID();
                    const scaleId = randomUUID();
                    const levelId = randomUUID();
                    const parentId = randomUUID();
                    const childId = randomUUID();
                    await tx.query(`INSERT INTO "${s}"."RubricScale" ("ID", "Name", "ScaleType") VALUES ('${scaleId}', '${tag}-scale', 'Levels')`);
                    await tx.query(`INSERT INTO "${s}"."RubricScaleLevel" ("ID", "ScaleID", "Label", "Value", "NormalizedValue", "Sequence") VALUES ('${levelId}', '${scaleId}', 'Proficient', 3, 0.750000, 1)`);
                    await tx.query(`INSERT INTO "${s}"."Rubric" ("ID", "Name") VALUES ('${rubricId}', '${tag}')`);
                    await tx.query(`INSERT INTO "${s}"."RubricVersion" ("ID", "RubricID", "Status") VALUES ('${versionId}', '${rubricId}', 'Draft')`);
                    await tx.query(`INSERT INTO "${s}"."RubricCriterion" ("ID", "RubricVersionID", "Key", "Name", "NodeType") VALUES ('${parentId}', '${versionId}', 'group', 'Group', 'Group')`);
                    await tx.query(`INSERT INTO "${s}"."RubricCriterion" ("ID", "RubricVersionID", "ParentID", "Key", "Name", "NodeType", "ScaleID") VALUES ('${childId}', '${versionId}', '${parentId}', 'clarity', 'Clarity', 'Criterion', '${scaleId}')`);
                    await tx.query(`INSERT INTO "${s}"."RubricCriterionLevel" ("CriterionID", "ScaleLevelID", "Descriptor") VALUES ('${childId}', '${levelId}', 'Clear enough to act on')`);
                    await tx.query(`INSERT INTO "${s}"."RubricBand" ("RubricVersionID", "Label", "MinScore", "MaxScore") VALUES ('${versionId}', 'Proficient', 0.500000, 1.000000)`);
                    if (publish) {
                        await tx.query(`
                            UPDATE "${s}"."RubricVersion"
                               SET "Status" = 'Published', "MajorVersion" = 1, "MinorVersion" = 0, "PatchVersion" = 0,
                                   "ContentHash" = '${tag}-content', "ScoringHash" = '${tag}-scoring',
                                   "PublishedAt" = NOW(), "AppliedBump" = 'Initial'
                             WHERE "ID" = '${versionId}'
                        `);
                    }
                    return versionId;
                }
                const setup = await tx.query<{ VersionID: string }>(`
                    DECLARE @rubric uniqueidentifier = NEWID(),
                            @version uniqueidentifier = NEWID(),
                            @scale uniqueidentifier = NEWID(),
                            @level uniqueidentifier = NEWID(),
                            @parent uniqueidentifier = NEWID(),
                            @child uniqueidentifier = NEWID();
                    INSERT INTO [${s}].[RubricScale] ([ID], [Name], [ScaleType]) VALUES (@scale, N'${tag}-scale', N'Levels');
                    INSERT INTO [${s}].[RubricScaleLevel] ([ID], [ScaleID], [Label], [Value], [NormalizedValue], [Sequence])
                        VALUES (@level, @scale, N'Proficient', 3, 0.750000, 1);
                    INSERT INTO [${s}].[Rubric] ([ID], [Name]) VALUES (@rubric, N'${tag}');
                    INSERT INTO [${s}].[RubricVersion] ([ID], [RubricID], [Status]) VALUES (@version, @rubric, N'Draft');
                    INSERT INTO [${s}].[RubricCriterion] ([ID], [RubricVersionID], [Key], [Name], [NodeType])
                        VALUES (@parent, @version, N'group', N'Group', N'Group');
                    INSERT INTO [${s}].[RubricCriterion] ([ID], [RubricVersionID], [ParentID], [Key], [Name], [NodeType], [ScaleID])
                        VALUES (@child, @version, @parent, N'clarity', N'Clarity', N'Criterion', @scale);
                    INSERT INTO [${s}].[RubricCriterionLevel] ([CriterionID], [ScaleLevelID], [Descriptor])
                        VALUES (@child, @level, N'Clear enough to act on');
                    INSERT INTO [${s}].[RubricBand] ([RubricVersionID], [Label], [MinScore], [MaxScore])
                        VALUES (@version, N'Proficient', 0.500000, 1.000000);
                    ${publish ? `
                    UPDATE [${s}].[RubricVersion]
                       SET [Status] = N'Published', [MajorVersion] = 1, [MinorVersion] = 0, [PatchVersion] = 0,
                           [ContentHash] = N'${tag}-content', [ScoringHash] = N'${tag}-scoring',
                           [PublishedAt] = SYSDATETIMEOFFSET(), [AppliedBump] = N'Initial'
                     WHERE [ID] = @version;` : ''}
                    SELECT CONVERT(nvarchar(36), @version) AS VersionID;
                `);
                return setup[0].VersionID;
            };
            const tag = `it-rubrics-r5-${Date.now().toString(36)}`;
            await withRollback(ctx, async (tx) => {
                const versionId = await buildTree(tx, `${tag}-draft`, false);
                await tx.query(
                    pg
                        ? `DELETE FROM "${s}"."RubricVersion" WHERE "ID" = '${versionId}'`
                        : `DELETE FROM [${s}].[RubricVersion] WHERE [ID] = '${versionId}'`
                );
                const left = await tx.query<{ N: number | string }>(
                    pg
                        ? `SELECT (
                            (SELECT COUNT(*) FROM "${s}"."RubricVersion" WHERE "ID" = '${versionId}')
                          + (SELECT COUNT(*) FROM "${s}"."RubricCriterion" WHERE "RubricVersionID" = '${versionId}')
                          + (SELECT COUNT(*) FROM "${s}"."RubricCriterionLevel" cl
                                INNER JOIN "${s}"."RubricCriterion" c ON c."ID" = cl."CriterionID"
                              WHERE c."RubricVersionID" = '${versionId}')
                          + (SELECT COUNT(*) FROM "${s}"."RubricBand" WHERE "RubricVersionID" = '${versionId}')
                          )::int AS "N"`
                        : `SELECT
                            (SELECT COUNT(*) FROM [${s}].[RubricVersion] WHERE [ID] = '${versionId}')
                          + (SELECT COUNT(*) FROM [${s}].[RubricCriterion] WHERE [RubricVersionID] = '${versionId}')
                          + (SELECT COUNT(*) FROM [${s}].[RubricCriterionLevel] cl
                                INNER JOIN [${s}].[RubricCriterion] c ON c.[ID] = cl.[CriterionID]
                              WHERE c.[RubricVersionID] = '${versionId}')
                          + (SELECT COUNT(*) FROM [${s}].[RubricBand] WHERE [RubricVersionID] = '${versionId}') AS N`
                );
                Assert(Number(left[0].N) === 0, `draft delete left ${left[0].N} tree rows`);
            });
            await withRollback(ctx, async (tx) => {
                const versionId = await buildTree(tx, `${tag}-published`, true);
                await expectThrow(
                    tx,
                    pg,
                    pg
                        ? `DELETE FROM "${s}"."RubricVersion" WHERE "ID" = '${versionId}'`
                        : `DELETE FROM [${s}].[RubricVersion] WHERE [ID] = '${versionId}'`,
                    51101
                );
            });
        },
    },
    {
        Id: 'rubrics.R6',
        Name: 'R6: raw SQL throws 51104, 51105, 51106, 51107, 51108 and 51109',
        Fn: async (ctx): Promise<void> => {
            const pg = isPg(ctx);
            const s = schemaOf(ctx);
            const tag = `it-rubrics-r6-${Date.now().toString(36)}`;
            const setupFixture = async (tx: RollbackTx): Promise<Record<string, string>> => {
                if (pg) {
                    const rubricId = randomUUID();
                    const versionId = randomUUID();
                    const scaleId = randomUUID();
                    const levelId = randomUUID();
                    const criterionId = randomUUID();
                    const evaluationId = randomUUID();
                    const ent = await tx.query<{ ID: string }>(`SELECT "ID"::text AS "ID" FROM "${s}"."Entity" ORDER BY "Name" LIMIT 1`);
                    const entityId = ent[0].ID;
                    await tx.query(`INSERT INTO "${s}"."RubricScale" ("ID", "Name", "ScaleType") VALUES ('${scaleId}', '${tag}-scale', 'Levels')`);
                    await tx.query(`INSERT INTO "${s}"."RubricScaleLevel" ("ID", "ScaleID", "Label", "Value", "NormalizedValue", "Sequence") VALUES ('${levelId}', '${scaleId}', 'High', 1, 1.000000, 0)`);
                    await tx.query(`INSERT INTO "${s}"."Rubric" ("ID", "Name") VALUES ('${rubricId}', '${tag}')`);
                    await tx.query(`INSERT INTO "${s}"."RubricVersion" ("ID", "RubricID", "Status") VALUES ('${versionId}', '${rubricId}', 'Draft')`);
                    await tx.query(`INSERT INTO "${s}"."RubricCriterion" ("ID", "RubricVersionID", "Key", "Name", "NodeType", "ScaleID") VALUES ('${criterionId}', '${versionId}', 'clarity', 'Clarity', 'Criterion', '${scaleId}')`);
                    await tx.query(`INSERT INTO "${s}"."RubricBand" ("RubricVersionID", "Label", "MinScore", "MaxScore") VALUES ('${versionId}', 'High', 0.500000, 1.000000)`);
                    await tx.query(`
                        UPDATE "${s}"."RubricVersion"
                           SET "Status" = 'Published', "MajorVersion" = 1, "MinorVersion" = 0, "PatchVersion" = 0,
                               "ContentHash" = '${tag}-content', "ScoringHash" = '${tag}-scoring',
                               "PublishedAt" = NOW(), "AppliedBump" = 'Initial'
                         WHERE "ID" = '${versionId}'
                    `);
                    await tx.query(`
                        INSERT INTO "${s}"."RubricEvaluation" (
                            "ID", "RubricVersionID", "SubjectEntityID", "SubjectRecordID", "EvaluatorType", "Status",
                            "SubmittedAt", "Outcome", "NormalizedScore"
                        ) VALUES (
                            '${evaluationId}', '${versionId}', '${entityId}', '${tag}', 'Deterministic', 'Submitted',
                            NOW(), 'Scored', 1.000000
                        )
                    `);
                    return { VersionID: versionId, ScaleID: scaleId, LevelID: levelId, CriterionID: criterionId, EvaluationID: evaluationId };
                }
                const setup = await tx.query<Record<string, string>>(`
                    DECLARE @rubric uniqueidentifier = NEWID(),
                            @version uniqueidentifier = NEWID(),
                            @scale uniqueidentifier = NEWID(),
                            @level uniqueidentifier = NEWID(),
                            @criterion uniqueidentifier = NEWID(),
                            @evaluation uniqueidentifier = NEWID(),
                            @entity uniqueidentifier = (SELECT TOP 1 [ID] FROM [${s}].[Entity] ORDER BY [Name]);
                    INSERT INTO [${s}].[RubricScale] ([ID], [Name], [ScaleType]) VALUES (@scale, N'${tag}-scale', N'Levels');
                    INSERT INTO [${s}].[RubricScaleLevel] ([ID], [ScaleID], [Label], [Value], [NormalizedValue], [Sequence])
                        VALUES (@level, @scale, N'High', 1, 1.000000, 0);
                    INSERT INTO [${s}].[Rubric] ([ID], [Name]) VALUES (@rubric, N'${tag}');
                    INSERT INTO [${s}].[RubricVersion] ([ID], [RubricID], [Status]) VALUES (@version, @rubric, N'Draft');
                    INSERT INTO [${s}].[RubricCriterion] ([ID], [RubricVersionID], [Key], [Name], [NodeType], [ScaleID])
                        VALUES (@criterion, @version, N'clarity', N'Clarity', N'Criterion', @scale);
                    INSERT INTO [${s}].[RubricBand] ([RubricVersionID], [Label], [MinScore], [MaxScore])
                        VALUES (@version, N'High', 0.500000, 1.000000);
                    UPDATE [${s}].[RubricVersion]
                       SET [Status] = N'Published', [MajorVersion] = 1, [MinorVersion] = 0, [PatchVersion] = 0,
                           [ContentHash] = N'${tag}-content', [ScoringHash] = N'${tag}-scoring',
                           [PublishedAt] = SYSDATETIMEOFFSET(), [AppliedBump] = N'Initial'
                     WHERE [ID] = @version;
                    INSERT INTO [${s}].[RubricEvaluation] (
                        [ID], [RubricVersionID], [SubjectEntityID], [SubjectRecordID], [EvaluatorType], [Status],
                        [SubmittedAt], [Outcome], [NormalizedScore]
                    ) VALUES (
                        @evaluation, @version, @entity, N'${tag}', N'Deterministic', N'Submitted',
                        SYSDATETIMEOFFSET(), N'Scored', 1.000000
                    );
                    SELECT CONVERT(nvarchar(36), @version) AS VersionID,
                           CONVERT(nvarchar(36), @scale) AS ScaleID,
                           CONVERT(nvarchar(36), @level) AS LevelID,
                           CONVERT(nvarchar(36), @criterion) AS CriterionID,
                           CONVERT(nvarchar(36), @evaluation) AS EvaluationID;
                `);
                return setup[0];
            };
            const cases: { error: number; sql: (ids: Record<string, string>) => string }[] = pg
                ? [
                    { error: 51104, sql: (ids) => `INSERT INTO "${s}"."RubricCriterionLevel" ("CriterionID", "AnchorValue", "Descriptor") VALUES ('${ids.CriterionID}', 0.500000, 'A new anchor')` },
                    { error: 51105, sql: (ids) => `INSERT INTO "${s}"."RubricBand" ("RubricVersionID", "Label", "MinScore", "MaxScore") VALUES ('${ids.VersionID}', 'Low', 0, 0.500000)` },
                    { error: 51106, sql: (ids) => `UPDATE "${s}"."RubricScale" SET "HigherIsBetter" = FALSE WHERE "ID" = '${ids.ScaleID}'` },
                    { error: 51107, sql: (ids) => `UPDATE "${s}"."RubricScaleLevel" SET "Value" = 4 WHERE "ID" = '${ids.LevelID}'` },
                    { error: 51108, sql: (ids) => `DELETE FROM "${s}"."RubricEvaluation" WHERE "ID" = '${ids.EvaluationID}'` },
                    { error: 51109, sql: (ids) => `UPDATE "${s}"."RubricEvaluation" SET "Narrative" = 'changed' WHERE "ID" = '${ids.EvaluationID}'` },
                ]
                : [
                    { error: 51104, sql: (ids) => `INSERT INTO [${s}].[RubricCriterionLevel] ([CriterionID], [AnchorValue], [Descriptor]) VALUES ('${ids.CriterionID}', 0.500000, N'A new anchor')` },
                    { error: 51105, sql: (ids) => `INSERT INTO [${s}].[RubricBand] ([RubricVersionID], [Label], [MinScore], [MaxScore]) VALUES ('${ids.VersionID}', N'Low', 0, 0.500000)` },
                    { error: 51106, sql: (ids) => `UPDATE [${s}].[RubricScale] SET [HigherIsBetter] = 0 WHERE [ID] = '${ids.ScaleID}'` },
                    { error: 51107, sql: (ids) => `UPDATE [${s}].[RubricScaleLevel] SET [Value] = 4 WHERE [ID] = '${ids.LevelID}'` },
                    { error: 51108, sql: (ids) => `DELETE FROM [${s}].[RubricEvaluation] WHERE [ID] = '${ids.EvaluationID}'` },
                    { error: 51109, sql: (ids) => `UPDATE [${s}].[RubricEvaluation] SET [Narrative] = N'changed' WHERE [ID] = '${ids.EvaluationID}'` },
                ];
            for (const item of cases) {
                await withRollback(ctx, async (tx) => {
                    const ids = await setupFixture(tx);
                    await expectThrow(tx, pg, item.sql(ids), item.error);
                });
            }
        },
    },
    {
        Id: 'rubrics.R7',
        Name: 'R7: the first publish is 1.0.0 Initial and a weight change is 2.0.0 Major',
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            const tag = `it-rubrics-r7-${Date.now().toString(36)}`;
            await withProviderRollback(ctx, async () => {
                const rubric = await rubricRow(ctx, 'MJ: Rubrics');
                rubric.Name = tag;
                rubric.Status = 'Active';
                await saveRow(rubric);
                const scale = await rubricRow(ctx, 'MJ: Rubric Scales');
                scale.Name = `${tag}-scale`;
                scale.ScaleType = 'Levels';
                await saveRow(scale);
                const level = await rubricRow(ctx, 'MJ: Rubric Scale Levels');
                level.ScaleID = scale.ID;
                level.Label = 'High';
                level.Value = 1;
                level.NormalizedValue = 1;
                level.Sequence = 0;
                await saveRow(level);
                const version = await rubricRow(ctx, 'MJ: Rubric Versions');
                version.RubricID = rubric.ID;
                version.Status = 'Draft';
                await saveRow(version);
                const criterion = await rubricRow(ctx, 'MJ: Rubric Criteria');
                criterion.RubricVersionID = version.ID;
                criterion.Key = 'clarity';
                criterion.Name = 'Clarity';
                criterion.NodeType = 'Criterion';
                criterion.ScaleID = scale.ID;
                criterion.Weight = 1;
                await saveRow(criterion);
                version.Status = 'Published';
                await saveRow(version);
                Assert(version.MajorVersion === 1 && version.MinorVersion === 0 && version.PatchVersion === 0, `first publish was ${version.MajorVersion}.${version.MinorVersion}.${version.PatchVersion}`);
                Assert(version.AppliedBump === 'Initial', `first publish bump was ${version.AppliedBump}`);
                const next = await rubricRow(ctx, 'MJ: Rubric Versions');
                next.RubricID = rubric.ID;
                next.BasedOnVersionID = version.ID;
                next.Status = 'Draft';
                await saveRow(next);
                const changed = await rubricRow(ctx, 'MJ: Rubric Criteria');
                changed.RubricVersionID = next.ID;
                changed.Key = 'clarity';
                changed.Name = 'Clarity';
                changed.NodeType = 'Criterion';
                changed.ScaleID = scale.ID;
                changed.Weight = 2;
                await saveRow(changed);
                next.Status = 'Published';
                await saveRow(next);
                Assert(next.MajorVersion === 2 && next.MinorVersion === 0 && next.PatchVersion === 0, `weight change published ${next.MajorVersion}.${next.MinorVersion}.${next.PatchVersion}`);
                Assert(next.AppliedBump === 'Major', `weight change bump was ${next.AppliedBump}`);
            });
        },
    },
    {
        Id: 'rubrics.R8',
        Name: 'R8: submit stores the RubricScoring result',
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            const pg = isPg(ctx);
            const s = schemaOf(ctx);
            const tag = `it-rubrics-r8-${Date.now().toString(36)}`;
            const entity = await queryDb<{ ID: string }>(
                ctx,
                pg
                    ? `SELECT "ID"::text AS "ID" FROM "${s}"."Entity" ORDER BY "Name" LIMIT 1`
                    : `SELECT TOP 1 CONVERT(nvarchar(36), [ID]) AS ID FROM [${s}].[Entity] ORDER BY [Name]`
            );
            const subjectEntityId = entity[0].ID;
            await withProviderRollback(ctx, async () => {
                const rubric = await rubricRow(ctx, 'MJ: Rubrics');
                rubric.Name = tag;
                rubric.Status = 'Active';
                await saveRow(rubric);
                const scale = await rubricRow(ctx, 'MJ: Rubric Scales');
                scale.Name = `${tag}-scale`;
                scale.ScaleType = 'Levels';
                await saveRow(scale);
                const level = await rubricRow(ctx, 'MJ: Rubric Scale Levels');
                level.ScaleID = scale.ID;
                level.Label = 'High';
                level.Value = 1;
                level.NormalizedValue = 1;
                level.Sequence = 0;
                await saveRow(level);
                const version = await rubricRow(ctx, 'MJ: Rubric Versions');
                version.RubricID = rubric.ID;
                version.Status = 'Draft';
                await saveRow(version);
                const criterion = await rubricRow(ctx, 'MJ: Rubric Criteria');
                criterion.RubricVersionID = version.ID;
                criterion.Key = 'clarity';
                criterion.Name = 'Clarity';
                criterion.NodeType = 'Criterion';
                criterion.ScaleID = scale.ID;
                criterion.Weight = 1;
                await saveRow(criterion);
                version.Status = 'Published';
                await saveRow(version);
                const evaluation = await rubricRow(ctx, 'MJ: Rubric Evaluations');
                evaluation.RubricVersionID = version.ID;
                evaluation.SubjectEntityID = subjectEntityId;
                evaluation.SubjectRecordID = tag;
                evaluation.EvaluatorType = 'Deterministic';
                evaluation.Status = 'Draft';
                await saveRow(evaluation);
                const score = await rubricRow(ctx, 'MJ: Rubric Evaluation Scores');
                score.EvaluationID = evaluation.ID;
                score.CriterionID = criterion.ID;
                score.ScaleLevelID = level.ID;
                await saveRow(score);
                evaluation.Status = 'Submitted';
                await saveRow(evaluation);
                const expected = RubricScoring.Compute({
                    version: scoringVersion({
                        versionId: version.ID,
                        rubricId: rubric.ID,
                        criterionId: criterion.ID,
                        scaleId: scale.ID,
                        levelId: level.ID,
                    }, 1),
                    answers: [{ criterionId: criterion.ID, scaleLevelId: level.ID }],
                });
                Assert(Number(evaluation.NormalizedScore) === expected.normalizedScore, `stored score ${evaluation.NormalizedScore}, RubricScoring ${expected.normalizedScore}`);
                Assert(evaluation.Outcome === expected.outcome, `stored outcome ${evaluation.Outcome}, RubricScoring ${expected.outcome}`);
            });
        },
    },
    {
        Id: 'rubrics.R9',
        Name: 'R9: a second submit supersedes the first, and the new one can be withdrawn',
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            const pg = isPg(ctx);
            const s = schemaOf(ctx);
            const tag = `it-rubrics-r9-${Date.now().toString(36)}`;
            const entity = await queryDb<{ ID: string }>(
                ctx,
                pg
                    ? `SELECT "ID"::text AS "ID" FROM "${s}"."Entity" ORDER BY "Name" LIMIT 1`
                    : `SELECT TOP 1 CONVERT(nvarchar(36), [ID]) AS ID FROM [${s}].[Entity] ORDER BY [Name]`
            );
            const subjectEntityId = entity[0].ID;
            await withProviderRollback(ctx, async () => {
                const rubric = await rubricRow(ctx, 'MJ: Rubrics');
                rubric.Name = tag;
                rubric.Status = 'Active';
                await saveRow(rubric);
                const scale = await rubricRow(ctx, 'MJ: Rubric Scales');
                scale.Name = `${tag}-scale`;
                scale.ScaleType = 'Levels';
                await saveRow(scale);
                const level = await rubricRow(ctx, 'MJ: Rubric Scale Levels');
                level.ScaleID = scale.ID;
                level.Label = 'High';
                level.Value = 1;
                level.NormalizedValue = 1;
                level.Sequence = 0;
                await saveRow(level);
                const version = await rubricRow(ctx, 'MJ: Rubric Versions');
                version.RubricID = rubric.ID;
                version.Status = 'Draft';
                await saveRow(version);
                const criterion = await rubricRow(ctx, 'MJ: Rubric Criteria');
                criterion.RubricVersionID = version.ID;
                criterion.Key = 'clarity';
                criterion.Name = 'Clarity';
                criterion.NodeType = 'Criterion';
                criterion.ScaleID = scale.ID;
                await saveRow(criterion);
                version.Status = 'Published';
                await saveRow(version);
                const first = await rubricRow(ctx, 'MJ: Rubric Evaluations');
                first.RubricVersionID = version.ID;
                first.SubjectEntityID = subjectEntityId;
                first.SubjectRecordID = tag;
                first.EvaluatorType = 'Deterministic';
                first.Status = 'Draft';
                await saveRow(first);
                const firstScore = await rubricRow(ctx, 'MJ: Rubric Evaluation Scores');
                firstScore.EvaluationID = first.ID;
                firstScore.CriterionID = criterion.ID;
                firstScore.ScaleLevelID = level.ID;
                await saveRow(firstScore);
                first.Status = 'Submitted';
                await saveRow(first);
                const second = await rubricRow(ctx, 'MJ: Rubric Evaluations');
                second.RubricVersionID = version.ID;
                second.SubjectEntityID = subjectEntityId;
                second.SubjectRecordID = tag;
                second.EvaluatorType = 'Deterministic';
                second.SupersedesEvaluationID = first.ID;
                second.Status = 'Draft';
                await saveRow(second);
                const secondScore = await rubricRow(ctx, 'MJ: Rubric Evaluation Scores');
                secondScore.EvaluationID = second.ID;
                secondScore.CriterionID = criterion.ID;
                secondScore.ScaleLevelID = level.ID;
                await saveRow(secondScore);
                second.Status = 'Submitted';
                await saveRow(second);
                const prior = await ctx.Provider.GetEntityObject<MJRubricEvaluationEntity>('MJ: Rubric Evaluations', ctx.User);
                if (!prior) throw new Error('The superseded evaluation was not found.');
                await prior.Load(first.ID);
                Assert(prior.Status === 'Superseded', `the first evaluation was ${prior.Status}`);
                Assert(second.Status === 'Submitted', `the replacement was ${second.Status}`);
                second.Status = 'Withdrawn';
                await saveRow(second);
                Assert(second.Status === 'Withdrawn', `withdraw left the status ${second.Status}`);
            });
        },
    },
    {
        Id: 'rubrics.R10',
        Name: 'R10: the cohort mean matches the engine Mean and leaves Self out',
        Fn: async (ctx): Promise<void> => {
            const pg = isPg(ctx);
            const s = schemaOf(ctx);
            const tag = `it-rubrics-r10-${Date.now().toString(36)}`;
            await withRollback(ctx, async (tx) => {
                let lowId: string;
                if (pg) {
                    const versionId = await insertPublishedVersion(tx, pg, s, tag);
                    const ent = await tx.query<{ ID: string }>(`SELECT "ID"::text AS "ID" FROM "${s}"."Entity" ORDER BY "Name" LIMIT 1`);
                    const entityId = ent[0].ID;
                    lowId = randomUUID();
                    const highId = randomUUID();
                    const selfId = randomUUID();
                    await tx.query(`
                        INSERT INTO "${s}"."RubricEvaluation" (
                            "ID", "RubricVersionID", "SubjectEntityID", "SubjectRecordID", "EvaluatorType", "Status",
                            "SubmittedAt", "Outcome", "NormalizedScore"
                        ) VALUES
                            ('${lowId}', '${versionId}', '${entityId}', '${tag}', 'Deterministic', 'Submitted', NOW(), 'Scored', 0.200000),
                            ('${highId}', '${versionId}', '${entityId}', '${tag}', 'Deterministic', 'Submitted', NOW(), 'Scored', 0.800000),
                            ('${selfId}', '${versionId}', '${entityId}', '${tag}', 'Self', 'Submitted', NOW(), 'Scored', 1.000000)
                    `);
                } else {
                    const setup = await tx.query<{ LowID: string }>(`
                        DECLARE @rubric uniqueidentifier = NEWID(),
                                @version uniqueidentifier = NEWID(),
                                @entity uniqueidentifier = (SELECT TOP 1 [ID] FROM [${s}].[Entity] ORDER BY [Name]),
                                @low uniqueidentifier = NEWID(),
                                @high uniqueidentifier = NEWID(),
                                @self uniqueidentifier = NEWID();
                        INSERT INTO [${s}].[Rubric] ([ID], [Name]) VALUES (@rubric, N'${tag}');
                        INSERT INTO [${s}].[RubricVersion] (
                            [ID], [RubricID], [MajorVersion], [MinorVersion], [PatchVersion], [Status],
                            [ContentHash], [ScoringHash], [PublishedAt], [AppliedBump]
                        ) VALUES (
                            @version, @rubric, 1, 0, 0, N'Published',
                            N'${tag}-content', N'${tag}-scoring', SYSDATETIMEOFFSET(), N'Initial'
                        );
                        INSERT INTO [${s}].[RubricEvaluation] (
                            [ID], [RubricVersionID], [SubjectEntityID], [SubjectRecordID], [EvaluatorType], [Status],
                            [SubmittedAt], [Outcome], [NormalizedScore]
                        ) VALUES
                            (@low, @version, @entity, N'${tag}', N'Deterministic', N'Submitted', SYSDATETIMEOFFSET(), N'Scored', 0.200000),
                            (@high, @version, @entity, N'${tag}', N'Deterministic', N'Submitted', SYSDATETIMEOFFSET(), N'Scored', 0.800000),
                            (@self, @version, @entity, N'${tag}', N'Self', N'Submitted', SYSDATETIMEOFFSET(), N'Scored', 1.000000);
                        SELECT CONVERT(nvarchar(36), @low) AS LowID;
                    `);
                    lowId = setup[0].LowID;
                }
                const view = await tx.query<{ MeanScore: number | string; SelfCount: number | string }>(
                    pg
                        ? `SELECT "CohortMeanScore" AS "MeanScore", "SelfAssessmentCount" AS "SelfCount"
                           FROM "${s}"."vwRubricEvaluations"
                           WHERE "ID" = '${lowId}'`
                        : `SELECT [CohortMeanScore] AS MeanScore, [SelfAssessmentCount] AS SelfCount
                           FROM [${s}].[vwRubricEvaluations]
                           WHERE [ID] = '${lowId}'`
                );
                const engine = GetConsensus([0.2, 0.8], 'Mean');
                const viewMean = Number(view[0].MeanScore);
                Assert(engine.Overall !== null && Math.abs(viewMean - engine.Overall) < 0.000001, `view mean ${viewMean}, engine mean ${engine.Overall}`);
                Assert(Number(view[0].SelfCount) === 1, `SelfAssessmentCount was ${view[0].SelfCount}`);
            });
        },
    },
    {
        Id: 'rubrics.R11',
        Name: 'R11: the rubric prompts and every agent judge ship as active metadata prompts',
        Fn: async (ctx): Promise<void> => {
            const view = RunView.FromMetadataProvider(ctx.Provider);
            const [prompts, links] = await view.RunViews([
                { EntityName: 'MJ: AI Prompts', Fields: ['ID', 'Name', 'Status', 'TemplateID'], ExtraFilter: `Name = '${EscapeSQLString(RUBRIC_EVALUATOR_PROMPT)}' OR Name = '${EscapeSQLString(RUBRIC_CRITERION_PROMPT)}' OR Name LIKE 'Rubric Judge - %' OR Name = '${EscapeSQLString(DEFAULT_RUBRIC_JUDGE_PROMPT)}'`, ResultType: 'simple', BypassCache: true },
                { EntityName: 'MJ: AI Agent Rubrics', Fields: ['ID', 'EvaluatorConfig'], ExtraFilter: 'EvaluatorConfig IS NOT NULL', ResultType: 'simple', BypassCache: true },
            ], ctx.User);
            Assert(prompts.Success && links.Success, `could not read prompts or links: ${prompts.ErrorMessage ?? links.ErrorMessage}`);
            const byName = new Map((prompts.Results as { Name: string; Status: string; TemplateID: string | null }[]).map(row => [row.Name, row]));
            for (const name of [RUBRIC_EVALUATOR_PROMPT, RUBRIC_CRITERION_PROMPT, DEFAULT_RUBRIC_JUDGE_PROMPT, SAGE_JUDGE]) {
                const row = byName.get(name);
                if (!row) throw new Error(`the ${name} prompt is not in this database: sync the metadata (mj sync push --dir=metadata)`);
                Assert(row.Status === 'Active', `the ${name} prompt is ${row.Status}, not Active`);
                Assert(!!row.TemplateID, `the ${name} prompt has no template`);
            }
            const named = new Set<string>();
            for (const link of links.Results as { EvaluatorConfig: string }[]) {
                const config = JSON.parse(link.EvaluatorConfig) as { PromptName?: string };
                if (config.PromptName?.startsWith('Rubric Judge - ')) named.add(config.PromptName);
            }
            Assert(named.size >= 10, `only ${named.size} agent links name a shipped judge`);
            for (const name of named) {
                Assert(byName.get(name)?.Status === 'Active', `an agent link names the judge ${name}, which is not an Active prompt`);
            }
        },
    },
    {
        Id: 'rubrics.R12',
        Name: 'R12: the prompt service composes the evaluator, a judge, and the rendered criteria without a model call',
        Fn: async (ctx): Promise<void> => {
            const prompts = ProviderPromptService(ctx.Provider, ctx.User);
            const version = promptVersion();
            const criteria = await RenderCriteriaText(version, prompts, { Name: RUBRIC_CRITERION_PROMPT });
            Assert(criteria.length === 2, `rendered ${criteria.length} criteria`);
            Assert((criteria[0].Text ?? '').includes('Accuracy (`accuracy`)'), `criterion text: ${criteria[0].Text}`);
            Assert((criteria[0].Text ?? '').includes('The answer matches the source.'), 'the criterion text carries its anchor');
            Assert((criteria[0].Text ?? '').includes('gate'), 'the gate criterion says so');
            const subject = 'IT-R12 subject text that must not appear in the system prompt';
            const composed = await prompts.Preview({
                Prompt: { Name: RUBRIC_EVALUATOR_PROMPT },
                Judge: { Name: SAGE_JUDGE },
                Data: PromptData(version, 'SinglePass', criteria, { entityName: 'MJ: Users', recordId: 'it-r12' }),
            });
            Assert(composed.includes('# Judge: Sage'), 'the Sage judge is in the judgePrompt slot');
            Assert(composed.indexOf('# Judge: Sage') < composed.indexOf('## Criteria'), 'the judge comes before the criteria');
            Assert(composed.includes('Judge the reply only.'), 'the rubric instructions are in the prompt');
            Assert(composed.includes('Sourcing (`sourcing`)'), 'every criterion is in the prompt');
            Assert(composed.includes('"decisions"'), 'the SinglePass reply contract is in the prompt');
            Assert(!composed.includes(subject) && !/\{\{|\{%/.test(composed), 'the prompt carries no subject and no unrendered template syntax');
            const perCriterion = await prompts.Preview({
                Prompt: { Name: RUBRIC_EVALUATOR_PROMPT },
                Data: PromptData(version, 'PerCriterion', [criteria[1]], { entityName: 'MJ: Users', recordId: 'it-r12' }),
            });
            Assert(perCriterion.includes('"chosen"') && !perCriterion.includes('Accuracy (`accuracy`)'), 'PerCriterion asks about one criterion');
        },
    },
    {
        Id: 'rubrics.R13',
        Name: 'R13: an LLM evaluation runs through the stored prompts and records them',
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            const subjectEntity = await anyEntityId(ctx);
            const real = ProviderPromptService(ctx.Provider, ctx.User);
            const requests: RubricPromptRequest[] = [];
            const composedPrompts: string[] = [];
            const prompts: RubricPromptService = {
                RenderCriteria: input => real.RenderCriteria(input),
                Preview: input => real.Preview(input),
                async Run(input) {
                    requests.push(input);
                    composedPrompts.push(await real.Preview(input));
                    const decisions = input.Data.Criteria.map(criterion => ({ key: criterion.Key, level: 'Met', rationale: `${criterion.Name} holds.`, evidence: [], confidence: 0.9 }));
                    return { Text: JSON.stringify({ decisions }), PromptRunID: null };
                },
            };
            await withProviderRollback(ctx, async () => {
                const tag = `it-rubrics-r13-${Date.now().toString(36)}`;
                const versionId = await publishPromptRubric(ctx, tag);
                const engine = ProviderRubricEngine(ctx.Provider, ctx.User);
                const version = await engine.GetRubric({ versionId });
                if (!version) throw new Error('the published version did not load');
                const done = await engine.Evaluate({
                    version,
                    subject: { entityName: subjectEntity.name, recordId: tag, entityId: subjectEntity.id },
                    content: { text: 'The reply cites the source and gets the figure right.' },
                    evaluator: 'LLM',
                    settings: { PromptName: SAGE_JUDGE },
                    services: { Prompts: prompts },
                });
                Assert(done.evaluation.status === 'Submitted', `status ${done.evaluation.status}: ${done.evaluation.errorMessage ?? ''}`);
                Assert(requests.length === 1, `ran ${requests.length} prompt calls`);
                Assert(requests[0].Prompt.Name === RUBRIC_EVALUATOR_PROMPT && requests[0].Judge?.Name === SAGE_JUDGE, 'the evaluator ran with the named judge');
                Assert(requests[0].Subject.includes('gets the figure right') && /<rubric-subject [0-9a-f]{32}>/.test(requests[0].Subject), 'the subject is its own delimited message');
                Assert(composedPrompts[0].includes('# Judge: Sage') && composedPrompts[0].includes('Accuracy (`accuracy`)'), 'the stored prompts composed for the call');
                const stored = await storedEvaluation(ctx, done.evaluation.id);
                Assert(stored.EvaluatorType === 'AIPrompt' && stored.EvaluatorName === 'LLM', `stored ${stored.EvaluatorType} ${stored.EvaluatorName}`);
                Assert(stored.Outcome === 'Passed' && Number(stored.NormalizedScore) === 1, `stored ${stored.Outcome} ${stored.NormalizedScore}`);
                const metadata = JSON.parse(stored.Metadata ?? '{}') as { Evaluator?: Record<string, unknown> };
                Assert(metadata.Evaluator?.JudgePrompt === SAGE_JUDGE, `recorded judge ${String(metadata.Evaluator?.JudgePrompt)}`);
                Assert(metadata.Evaluator?.SystemPrompt === RUBRIC_EVALUATOR_PROMPT && metadata.Evaluator?.CriterionPrompt === RUBRIC_CRITERION_PROMPT, 'recorded the evaluator and criterion prompts');
            });
        },
    },
    {
        Id: 'rubrics.R14',
        Name: 'R14: a Decision evaluation asks the rendered criteria on Default Decision through AIDecisionRunner',
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            const subjectEntity = await anyEntityId(ctx);
            const decider = new ScriptedDecision();
            decider.Arm();
            const restore = RegisterScriptedDecision(decider, SCRIPTED_DECISION_DRIVER_CLASSES);
            let promptRunId: string | null = null;
            try {
                await withProviderRollback(ctx, async () => {
                    const tag = `it-rubrics-r14-${Date.now().toString(36)}`;
                    const versionId = await publishPromptRubric(ctx, tag);
                    const engine = ProviderRubricEngine(ctx.Provider, ctx.User);
                    const version = await engine.GetRubric({ versionId });
                    if (!version) throw new Error('the published version did not load');
                    const done = await engine.Evaluate({
                        version,
                        subject: { entityName: subjectEntity.name, recordId: tag, entityId: subjectEntity.id },
                        content: { text: 'The reply guesses a figure and cites nothing.' },
                        evaluator: 'Decision',
                    });
                    promptRunId = done.output?.aiPromptRunId ?? null;
                    Assert(done.evaluation.status === 'Submitted', `status ${done.evaluation.status}: ${done.evaluation.errorMessage ?? ''}`);
                    Assert(decider.Calls.length === 1, `the decision model was called ${decider.Calls.length} times`);
                    const call = decider.Calls[0];
                    Assert(call.QuestionKeys.join(',') === 'accuracy,sourcing', `asked ${call.QuestionKeys.join(',')}`);
                    Assert(call.Instructions[0].includes('Accuracy (`accuracy`)') && call.Instructions[0].includes('Meets accuracy.'), `question text: ${call.Instructions[0]}`);
                    const stored = await storedEvaluation(ctx, done.evaluation.id);
                    Assert(stored.EvaluatorType === 'AIPrompt' && stored.EvaluatorName === 'Decision', `stored ${stored.EvaluatorType} ${stored.EvaluatorName}`);
                    Assert(stored.Outcome !== 'Passed', `the stand-in chose the lowest level, so the outcome is not Passed (got ${stored.Outcome})`);
                    Assert(!!stored.AIPromptRunID, 'the evaluation links the decision prompt run');
                });
            } finally {
                decider.Disarm();
                restore();
                if (promptRunId) await DeleteById('MJ: AI Prompt Runs', promptRunId, ctx.Provider, ctx.User);
            }
        },
    },
    {
        Id: 'rubrics.W1',
        Name: 'W1: the IT world rubric stays published for the product to open',
        RequiresMutation: true,
        Fn: async (ctx): Promise<void> => {
            const pg = isPg(ctx);
            const s = schemaOf(ctx);
            const name = 'IT World — Agent evaluation';
            const existing = await queryDb<{ ID: string }>(
                ctx,
                pg
                    ? `SELECT "ID"::text AS "ID" FROM "${s}"."Rubric" WHERE "Name" = '${sqlText(name)}' LIMIT 1`
                    : `SELECT TOP 1 CONVERT(nvarchar(36), [ID]) AS ID FROM [${s}].[Rubric] WHERE [Name] = N'${name}'`
            );
            if (!existing[0]) {
                const rubric = await rubricRow(ctx, 'MJ: Rubrics');
                rubric.Name = name;
                rubric.Status = 'Active';
                await saveRow(rubric);
                const scale = await rubricRow(ctx, 'MJ: Rubric Scales');
                scale.Name = 'IT World — Met / Not met';
                scale.ScaleType = 'Levels';
                await saveRow(scale);
                const met = await rubricRow(ctx, 'MJ: Rubric Scale Levels');
                met.ScaleID = scale.ID;
                met.Label = 'Met';
                met.Value = 1;
                met.NormalizedValue = 1;
                met.Sequence = 1;
                await saveRow(met);
                const missed = await rubricRow(ctx, 'MJ: Rubric Scale Levels');
                missed.ScaleID = scale.ID;
                missed.Label = 'Not met';
                missed.Value = 0;
                missed.NormalizedValue = 0;
                missed.Sequence = 0;
                await saveRow(missed);
                const version = await rubricRow(ctx, 'MJ: Rubric Versions');
                version.RubricID = rubric.ID;
                version.Status = 'Draft';
                version.NotApplicablePolicy = 'NotAllowed';
                version.PassThreshold = 0.6;
                await saveRow(version);
                for (const criterion of [
                    { key: 'accuracy', name: 'Accuracy', weight: 1, gate: true },
                    { key: 'sourcing', name: 'Sourcing', weight: 1, gate: false },
                    { key: 'completeness', name: 'Completeness', weight: 1, gate: false },
                ]) {
                    const row = await rubricRow(ctx, 'MJ: Rubric Criteria');
                    row.RubricVersionID = version.ID;
                    row.Key = criterion.key;
                    row.Name = criterion.name;
                    row.NodeType = 'Criterion';
                    row.ScaleID = scale.ID;
                    row.Weight = criterion.weight;
                    row.IsGate = criterion.gate;
                    if (criterion.gate) row.GateMinimumScore = 1;
                    await saveRow(row);
                    await ensureAnchor(ctx, row.ID, met.ID, 'The answer matches the source.');
                    await ensureAnchor(ctx, row.ID, missed.ID, 'Does not meet: the answer misses the source.');
                }
                await ensureBand(ctx, version.ID, 'Needs work', 0, 0.5, 'Warning', 0);
                await ensureBand(ctx, version.ID, 'Good', 0.5, 1, 'Success', 1);
                version.Status = 'Published';
                await saveRow(version);
                const draft = await rubricRow(ctx, 'MJ: Rubric Versions');
                draft.RubricID = rubric.ID;
                draft.BasedOnVersionID = version.ID;
                draft.Status = 'Draft';
                draft.NotApplicablePolicy = 'NotAllowed';
                draft.PassThreshold = 0.6;
                await saveRow(draft);
                for (const criterion of [
                    { key: 'accuracy', name: 'Accuracy', weight: 2, gate: true },
                    { key: 'sourcing', name: 'Sourcing', weight: 1, gate: false },
                    { key: 'completeness', name: 'Completeness', weight: 1, gate: false },
                ]) {
                    const row = await rubricRow(ctx, 'MJ: Rubric Criteria');
                    row.RubricVersionID = draft.ID;
                    row.Key = criterion.key;
                    row.Name = criterion.name;
                    row.NodeType = 'Criterion';
                    row.ScaleID = scale.ID;
                    row.Weight = criterion.weight;
                    row.IsGate = criterion.gate;
                    if (criterion.gate) row.GateMinimumScore = 1;
                    await saveRow(row);
                    await ensureAnchor(ctx, row.ID, met.ID, 'The answer matches the source.');
                    await ensureAnchor(ctx, row.ID, missed.ID, 'Does not meet: the answer misses the source.');
                }
                await ensureBand(ctx, draft.ID, 'Needs work', 0, 0.5, 'Warning', 0);
            }
            const published = await queryDb<{ Major: number; Minor: number; Patch: number; Bump: string }>(
                ctx,
                pg
                    ? `SELECT v."MajorVersion" AS "Major", v."MinorVersion" AS "Minor", v."PatchVersion" AS "Patch", v."AppliedBump" AS "Bump"
                       FROM "${s}"."Rubric" r
                       INNER JOIN "${s}"."RubricVersion" v ON v."RubricID" = r."ID"
                       WHERE r."Name" = '${sqlText(name)}' AND v."Status" = 'Published'`
                    : `SELECT v.[MajorVersion] AS Major, v.[MinorVersion] AS Minor, v.[PatchVersion] AS Patch, v.[AppliedBump] AS Bump
                       FROM [${s}].[Rubric] r
                       INNER JOIN [${s}].[RubricVersion] v ON v.[RubricID] = r.[ID]
                       WHERE r.[Name] = N'${name}' AND v.[Status] = N'Published'`
            );
            Assert(published.length === 1, 'the IT world rubric has one published version');
            Assert(Number(published[0].Major) === 1 && published[0].Bump === 'Initial', `published world version was ${published[0].Major} ${published[0].Bump}`);
            const draft = await queryDb<{ Drafts: number | string }>(
                ctx,
                pg
                    ? `SELECT COUNT(*)::int AS "Drafts" FROM "${s}"."Rubric" r
                       INNER JOIN "${s}"."RubricVersion" v ON v."RubricID" = r."ID"
                       WHERE r."Name" = '${sqlText(name)}' AND v."Status" = 'Draft'`
                    : `SELECT COUNT(*) AS Drafts FROM [${s}].[Rubric] r
                       INNER JOIN [${s}].[RubricVersion] v ON v.[RubricID] = r.[ID]
                       WHERE r.[Name] = N'${name}' AND v.[Status] = N'Draft'`
            );
            Assert(Number(draft[0].Drafts) === 1, 'the IT world rubric keeps one draft');
            await ensureItWorld(ctx);
        },
    },
];

for (const check of RubricsChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
