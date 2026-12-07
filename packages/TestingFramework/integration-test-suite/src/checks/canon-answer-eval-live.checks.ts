/**
 * @fileoverview Integration check bundle `'canon-answer-eval-live'` (`IT197`, `CAEL1`):
 * Live-model per-graph Answer Evaluation on the REAL `Get Graph Context` path with a
 * non-answering cross-family pairwise judge shown both answers in both orders (D34 / D35 / Slice 0.6).
 *
 * Belongs to the `Integration Tests — Live Model` suite (`RequiresLiveModel: true`).
 *
 * Execution flow:
 * 1. Resolves two strictly distinct credentialed LLM vendors/models (answering model vs judge model),
 *    enforcing {@link AssertDistinctJudgeModel}. Skips cleanly via `SkipCheck` when fewer than two
 *    distinct vendor API keys are configured in the environment.
 * 2. Evaluates {@link SEEDED_GRAPHS_LIVE_EVAL_CORPUS} against the real MJ-seeded graphs
 *    (`MJ Canon` and `Library Knowledge`):
 *    - `canon-on`: invokes the real `Get Graph Context` action (`ActionEngineServer.Instance.RunAction`)
 *      with `GraphName`, `Question`, and resolved `Seeds` (when present) and passes the returned
 *      `PromptText` to the answering LLM.
 *    - `canon-off`: invokes the exact same answering LLM on the exact same question with no graph context.
 * 3. Grades every `(Canon-ON, Canon-OFF)` pair via {@link EvaluatePairwiseBothOrders} using the
 *    non-answering judge LLM in BOTH presentation orders (`canon-on-first` and `canon-off-first`).
 * 4. Cleans up any `ActionExecutionLog` and Canon gap-alert `AuditLog` rows created during the run.
 * 5. When `CANON_ANSWER_EVAL_WRITE_BASELINE=1`, writes the measured per-graph baseline snapshot to
 *    `plans/complete/canon/canon-wave0-answer-eval-baseline.json`.
 */

import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BaseLLM, type ChatParams } from '@memberjunction/ai';
import { ActionEngineServer } from '@memberjunction/actions';
import { RunActionParams } from '@memberjunction/actions-base';
import type { IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString, MJGlobal } from '@memberjunction/global';
import {
    AssertDistinctJudgeModel,
    BuildLiveModelBaselineSnapshot,
    BuildPairwiseJudgePrompt,
    EvaluatePairwiseBothOrders,
    LIBRARY_KNOWLEDGE_LIVE_EVAL_SET,
    LiveModelWeeklyAnswerDriver,
    PairwiseJudgeParseError,
    ParsePairwiseJudgeJson,
    SEEDED_GRAPHS_LIVE_EVAL_CORPUS,
    SEEDED_LIBRARY_KNOWLEDGE_GRAPH_ID,
    SEEDED_LIBRARY_KNOWLEDGE_GRAPH_NAME,
    WEEKLY_LIVE_MODEL_OPT_IN_TOKEN,
    type AnswerCandidate,
    type AnswerEvalQuestion,
    type BothOrderPairwiseVerdict,
    type EvalModelDescriptor,
    type IPairwiseJudgeClient,
    type LiveModelAnswerAdapter,
    type LiveModelInvocationContext,
    type PairwiseJudgeCallInput,
    type SeededGraphEvalQuestion,
    type SingleOrderJudgment,
    type UnpopulatedGraphBaselineNote,
} from '@memberjunction/content-pipeline';
import { Assert, IntegrationCheckRegistry, SkipCheck } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
// Side-effect imports ensure LLM drivers are registered in ClassFactory when running standalone
import '@memberjunction/ai-gemini';
import '@memberjunction/ai-anthropic';
import '@memberjunction/ai-openai';

const BUNDLE = 'canon-answer-eval-live';

interface ResolvedLiveLLM {
    readonly Descriptor: EvalModelDescriptor;
    readonly DriverClass: string;
    readonly Instance: BaseLLM;
}

interface SqlExecProvider {
    PlatformKey?: string;
    ExecuteSQL?<T>(query: string): Promise<T[]>;
}

const ANSWERING_CANDIDATES: ReadonlyArray<{
    readonly EnvVar: string;
    readonly DriverClass: string;
    readonly Descriptor: EvalModelDescriptor;
}> = [
    {
        EnvVar: 'AI_VENDOR_API_KEY__GeminiLLM',
        DriverClass: 'GeminiLLM',
        Descriptor: { ModelName: 'Gemini 2.5 Flash', VendorName: 'Google', APIName: 'gemini-2.5-flash' },
    },
    {
        EnvVar: 'AI_VENDOR_API_KEY__OpenAILLM',
        DriverClass: 'OpenAILLM',
        Descriptor: { ModelName: 'GPT-4o-mini', VendorName: 'OpenAI', APIName: 'gpt-4o-mini' },
    },
    {
        EnvVar: 'AI_VENDOR_API_KEY__AnthropicLLM',
        DriverClass: 'AnthropicLLM',
        Descriptor: { ModelName: 'Claude Haiku 4.5', VendorName: 'Anthropic', APIName: 'claude-haiku-4-5-20251001' },
    },
];

const JUDGE_CANDIDATES: ReadonlyArray<{
    readonly EnvVar: string;
    readonly DriverClass: string;
    readonly Descriptor: EvalModelDescriptor;
}> = [
    {
        EnvVar: 'AI_VENDOR_API_KEY__OpenAILLM',
        DriverClass: 'OpenAILLM',
        Descriptor: { ModelName: 'GPT-4o-mini', VendorName: 'OpenAI', APIName: 'gpt-4o-mini' },
    },
    {
        EnvVar: 'AI_VENDOR_API_KEY__AnthropicLLM',
        DriverClass: 'AnthropicLLM',
        Descriptor: { ModelName: 'Claude Haiku 4.5', VendorName: 'Anthropic', APIName: 'claude-haiku-4-5-20251001' },
    },
    {
        EnvVar: 'AI_VENDOR_API_KEY__GeminiLLM',
        DriverClass: 'GeminiLLM',
        Descriptor: { ModelName: 'Gemini 2.5 Flash', VendorName: 'Google', APIName: 'gemini-2.5-flash' },
    },
];

function readEnvKey(envVar: string): string | null {
    const val = process.env[envVar]?.trim();
    return val && val.length > 0 ? val : null;
}

function resolveDistinctAnsweringAndJudgeLLMs(): {
    readonly Answering: ResolvedLiveLLM;
    readonly Judge: ResolvedLiveLLM;
} | null {
    let answering: ResolvedLiveLLM | null = null;
    for (const cand of ANSWERING_CANDIDATES) {
        const apiKey = readEnvKey(cand.EnvVar);
        if (!apiKey) continue;
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseLLM>(BaseLLM, cand.DriverClass, apiKey);
        if (instance) {
            answering = { Descriptor: cand.Descriptor, DriverClass: cand.DriverClass, Instance: instance };
            break;
        }
    }
    if (!answering) {
        return null;
    }

    for (const cand of JUDGE_CANDIDATES) {
        if (cand.Descriptor.VendorName.toLowerCase() === answering.Descriptor.VendorName.toLowerCase()) {
            continue;
        }
        const apiKey = readEnvKey(cand.EnvVar);
        if (!apiKey) continue;
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseLLM>(BaseLLM, cand.DriverClass, apiKey);
        if (instance) {
            const judge: ResolvedLiveLLM = { Descriptor: cand.Descriptor, DriverClass: cand.DriverClass, Instance: instance };
            AssertDistinctJudgeModel(answering.Descriptor, judge.Descriptor);
            return { Answering: answering, Judge: judge };
        }
    }

    return null;
}

/**
 * Real {@link LiveModelAnswerAdapter} implementation calling a live answering LLM with and without
 * real `Get Graph Context` output.
 */
export class GetGraphContextLiveAdapter implements LiveModelAnswerAdapter {
    private readonly llm: ResolvedLiveLLM;

    public constructor(llm: ResolvedLiveLLM) {
        this.llm = llm;
    }

    public async GenerateAnswer(context: LiveModelInvocationContext): Promise<AnswerCandidate> {
        const startedAt = Date.now();
        const hasContext =
            context.Mode === 'canon-on' &&
            Boolean(context.CanonContextMarkdown && context.CanonContextMarkdown.trim().length > 0);
        // Finding #39: give the Canon-off arm a neutral prompt that never mentions "authoritative graph context"
        // so the model answers from its own knowledge rather than refusing due to missing graph context.
        const systemPrompt = hasContext
            ? 'You are a concise, technically precise MemberJunction assistant. Ground your answer in the provided ' +
              'graph context and name the exact entities, foreign-key relationships, and columns present in it. ' +
              'Do not fabricate entities or columns that are not supported.'
            : 'You are a concise, technically precise MemberJunction assistant. Answer the user question accurately ' +
              'from your knowledge of MemberJunction, naming exact entities, foreign-key relationships, and columns ' +
              'where you know them. If you do not know a specific detail, say so honestly without fabricating.';

        const userContent = hasContext
            ? `Graph Context (${context.GraphName}):\n${context.CanonContextMarkdown}\n\nQuestion:\n${context.Question.QuestionText}`
            : `Question:\n${context.Question.QuestionText}`;

        const chatParams: ChatParams = {
            model: this.llm.Descriptor.APIName,
            temperature: 0,
            maxOutputTokens: 600,
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userContent },
            ],
        };

        const result = await this.llm.Instance.ChatCompletion(chatParams);
        if (!result.success) {
            throw new Error(`Answering LLM (${this.llm.Descriptor.APIName}) failed: ${result.errorMessage ?? 'unknown error'}`);
        }
        const answerText = (result.data?.choices?.[0]?.message?.content ?? '').toString().trim();
        const totalTokens = result.data?.usage?.totalTokens;

        return {
            QuestionID: context.Question.QuestionID,
            GraphID: context.GraphID,
            Mode: context.Mode,
            AnswerText: answerText,
            CitedIDs: [],
            CitedLabels: [],
            AmbiguityStatus: 'answered',
            ClarificationCandidates: [],
            CanonContextUsed: context.Mode === 'canon-on' && Boolean(context.CanonContextMarkdown?.trim()),
            CanonContextChars: context.Mode === 'canon-on' ? (context.CanonContextMarkdown?.length ?? 0) : 0,
            EstimatedTokens: typeof totalTokens === 'number' ? totalTokens : undefined,
            LatencyMs: Date.now() - startedAt,
        };
    }
}

/**
 * Real cross-family {@link IPairwiseJudgeClient} calling a non-answering judge LLM.
 */
export class CrossFamilyLLMPairwiseJudge implements IPairwiseJudgeClient {
    public readonly JudgeModel: EvalModelDescriptor;
    private readonly llm: ResolvedLiveLLM;

    public constructor(llm: ResolvedLiveLLM) {
        this.llm = llm;
        this.JudgeModel = llm.Descriptor;
    }

    public async JudgePair(input: PairwiseJudgeCallInput): Promise<SingleOrderJudgment> {
        const prompt = BuildPairwiseJudgePrompt(input);
        const chatParams: ChatParams = {
            model: this.llm.Descriptor.APIName,
            temperature: 0,
            maxOutputTokens: 400,
            messages: [
                { role: 'system', content: prompt.SystemPrompt },
                { role: 'user', content: prompt.UserPrompt },
            ],
        };
        const result = await this.llm.Instance.ChatCompletion(chatParams);
        if (!result.success) {
            throw new Error(`Judge LLM (${this.llm.Descriptor.APIName}) failed: ${result.errorMessage ?? 'unknown error'}`);
        }
        const rawText = (result.data?.choices?.[0]?.message?.content ?? '').toString();
        return ParsePairwiseJudgeJson(rawText);
    }
}

function locateRepoRoot(): string {
    let dir = process.cwd();
    for (let i = 0; i < 10; i++) {
        if (existsSync(join(dir, 'guides', 'CANON_AND_SEMANTIC_GRAPHS_GUIDE.md'))) {
            return dir;
        }
        dir = join(dir, '..');
    }
    throw new Error(`Could not locate MJ repository root from ${process.cwd()}`);
}

function getSqlExecProvider(provider: IMetadataProvider): SqlExecProvider | null {
    const candidate = provider as IMetadataProvider & SqlExecProvider;
    return typeof candidate.ExecuteSQL === 'function' ? candidate : null;
}

export const CanonAnswerEvalLiveChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.CAEL1`,
        Name: 'CAEL1: Live-model Answer Eval on seeded MJ Canon via real Get Graph Context + cross-family both-order judge (D34/D35)',
        RequiresLiveModel: true,
        Fn: async (ctx: IntegrationCheckContext) => {
            const pair = resolveDistinctAnsweringAndJudgeLLMs();
            if (!pair) {
                SkipCheck(
                    'Requires at least two distinct LLM vendor API keys (e.g., AI_VENDOR_API_KEY__GeminiLLM + AI_VENDOR_API_KEY__OpenAILLM) for cross-family D34 judging.',
                );
                return;
            }

            await ActionEngineServer.Instance.Config(false, ctx.User);
            const action = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Get Graph Context');
            Assert(action != null, 'Seeded Get Graph Context action must exist');

            // Finding #36: collect ONLY the exact ActionExecutionLog and AuditLog row IDs created by THIS run
            const createdActionLogIds = new Set<string>();
            const createdAuditLogIds = new Set<string>();
            const execProvider = getSqlExecProvider(ctx.Provider);
            const isPg = execProvider?.PlatformKey === 'postgresql';
            const schema = ctx.Schema || '__mj';
            const tbl = (t: string) => (isPg ? `"${schema}"."${t}"` : `[${schema}].[${t}]`);
            const col = (c: string) => (isPg ? `"${c}"` : `[${c}]`);

            // Note (#39): AuditLog IDs created by Get Graph Context are identified via a before-and-after
            // snapshot scoped to (RecordID = graphId, UserID = ctx.User.ID). Known limitation: a concurrent
            // audit row written by the exact same user on the same graph from another session during the
            // action call would also fall in the diff and be deleted during teardown.
            const listUserAuditIdsForGraph = async (graphId: string): Promise<Set<string>> => {
                if (!execProvider?.ExecuteSQL) return new Set();
                const safeGraphId = EscapeSQLString(graphId);
                const safeUserId = EscapeSQLString(ctx.User.ID);
                const rows = await execProvider.ExecuteSQL<{ ID: string }>(
                    `SELECT ${col('ID')} AS ${col('ID')} FROM ${tbl('AuditLog')} WHERE ${col('RecordID')} = '${safeGraphId}' AND ${col('UserID')} = '${safeUserId}'`,
                );
                return new Set(rows.map((r) => String(r.ID)));
            };

            const getGraphContextForQuestion = async (question: AnswerEvalQuestion): Promise<string | null> => {
                const seededQ = question as SeededGraphEvalQuestion;
                const seeds: Array<{ EntityName: string; RecordID: string }> = [];
                for (const entityName of seededQ.SeedEntityNames ?? []) {
                    const info = ctx.Provider.EntityByName(entityName);
                    if (info) {
                        seeds.push({ EntityName: 'MJ: Entities', RecordID: info.ID });
                    }
                }

                const preAuditIds = await listUserAuditIdsForGraph(question.GraphID);

                const params = new RunActionParams();
                params.Action = action!;
                params.ContextUser = ctx.User;
                params.Params = [
                    { Name: 'GraphName', Value: question.GraphName, Type: 'Input' },
                    { Name: 'Question', Value: question.QuestionText, Type: 'Input' },
                    { Name: 'Depth', Value: 1, Type: 'Input' },
                    { Name: 'MaxNodes', Value: 40, Type: 'Input' },
                    ...(seeds.length > 0 ? [{ Name: 'Seeds', Value: seeds, Type: 'Input' as const }] : []),
                ];

                const res = await ActionEngineServer.Instance.RunAction(params);
                if (res.LogEntryPersisted) {
                    await res.LogEntryPersisted;
                }
                if (res.LogEntry?.ID) {
                    createdActionLogIds.add(res.LogEntry.ID);
                }

                const postAuditIds = await listUserAuditIdsForGraph(question.GraphID);
                for (const id of postAuditIds) {
                    if (!preAuditIds.has(id)) {
                        createdAuditLogIds.add(id);
                    }
                }

                const promptTextParam = res.Params?.find((p) => p.Name === 'PromptText');
                const promptText = typeof promptTextParam?.Value === 'string' ? promptTextParam.Value.trim() : '';
                if (res.ResultCode === 'SUCCESS' || res.ResultCode === 'AMBIGUOUS_CONCEPT') {
                    return promptText.length > 0 ? promptText : null;
                }
                return null;
            };

            const adapter = new GetGraphContextLiveAdapter(pair.Answering);
            const judge = new CrossFamilyLLMPairwiseJudge(pair.Judge);
            const driver = new LiveModelWeeklyAnswerDriver({
                Enabled: true,
                WeeklyTierOptIn: WEEKLY_LIVE_MODEL_OPT_IN_TOKEN,
                DriverName: `LiveGetGraphContext-${pair.Answering.Descriptor.APIName}`,
                Adapter: adapter,
                CanonContextProvider: (q) => getGraphContextForQuestion(q),
                MaxConcurrency: 1,
                MaxQuestionsPerRun: 25,
                MaxRetries: 2,
            });

            const verdicts: BothOrderPairwiseVerdict[] = [];
            const graphDomains = new Map<string, string>();
            const unpopulatedGraphs: UnpopulatedGraphBaselineNote[] = [
                {
                    GraphID: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_ID,
                    GraphName: SEEDED_LIBRARY_KNOWLEDGE_GRAPH_NAME,
                    Domain: LIBRARY_KNOWLEDGE_LIVE_EVAL_SET.Domain,
                    Status: 'no-content-no-baseline',
                    Reason: 'Library Knowledge starts with 0 indexed documents/concepts on a freshly seeded Wave 0 database; baseline deferred until Wave 1+ populates it.',
                },
            ];

            try {
                for (const graphSet of SEEDED_GRAPHS_LIVE_EVAL_CORPUS.Graphs) {
                    graphDomains.set(graphSet.GraphID, graphSet.Domain);
                    for (const question of graphSet.Questions) {
                        const answerPair = await driver.EvaluateQuestionPair(question, graphSet);
                        Assert(answerPair.CanonOn.AnswerText.length > 0, `Canon-ON answer empty for ${question.QuestionID}`);
                        Assert(answerPair.CanonOff.AnswerText.length > 0, `Canon-OFF answer empty for ${question.QuestionID}`);
                        try {
                            const verdict = await EvaluatePairwiseBothOrders(
                                question,
                                answerPair.CanonOn,
                                answerPair.CanonOff,
                                pair.Answering.Descriptor,
                                judge,
                            );
                            verdicts.push(verdict);
                        } catch (err) {
                            if (err instanceof PairwiseJudgeParseError) {
                                // Finding #39 / #40 non-blocking: record judge parse failures separately (not as ties or zero scores).
                                verdicts.push({
                                    QuestionID: question.QuestionID,
                                    GraphID: question.GraphID,
                                    GraphName: question.GraphName,
                                    QuestionText: question.QuestionText,
                                    CanonContextChars: answerPair.CanonOn.CanonContextChars ?? 0,
                                    CanonContextUsed: answerPair.CanonOn.CanonContextUsed,
                                    CanonOnAnswerText: answerPair.CanonOn.AnswerText,
                                    CanonOffAnswerText: answerPair.CanonOff.AnswerText,
                                    CanonOnTokens: answerPair.CanonOn.EstimatedTokens ?? null,
                                    CanonOffTokens: answerPair.CanonOff.EstimatedTokens ?? null,
                                    ForwardWinner: 'judge-parse-error',
                                    ReversedWinner: 'judge-parse-error',
                                    Outcome: 'judge-parse-error',
                                    OrderConsistent: false,
                                    PositionBiasDetected: false,
                                    CanonOnAccuracy: null,
                                    CanonOffAccuracy: null,
                                    CanonOnCompleteness: null,
                                    CanonOffCompleteness: null,
                                    AccuracyDelta: null,
                                    CompletenessDelta: null,
                                    ForwardRationale: '',
                                    ReversedRationale: '',
                                    JudgeParseError: err.message,
                                });
                            } else {
                                throw err;
                            }
                        }
                    }
                }

                const snapshot = BuildLiveModelBaselineSnapshot({
                    CorpusName: SEEDED_GRAPHS_LIVE_EVAL_CORPUS.CorpusName,
                    CorpusVersion: SEEDED_GRAPHS_LIVE_EVAL_CORPUS.Version,
                    EvaluatedAtIso: new Date().toISOString(),
                    AnsweringModel: pair.Answering.Descriptor,
                    JudgeModel: pair.Judge.Descriptor,
                    GraphDomains: graphDomains,
                    Verdicts: verdicts,
                    UnpopulatedGraphs: unpopulatedGraphs,
                });

                Assert(snapshot.PerGraphSummaries.length === 1, 'Expected per-graph baseline summary for populated MJ Canon graph');
                Assert(
                    snapshot.UnpopulatedGraphs?.some(
                        (g) => g.GraphID === SEEDED_LIBRARY_KNOWLEDGE_GRAPH_ID && g.Status === 'no-content-no-baseline',
                    ) === true,
                    'Expected Library Knowledge to be reported explicitly as no-content-no-baseline',
                );
                const mjCanonSummary = snapshot.PerGraphSummaries.find((g) => g.GraphName === 'MJ Canon');
                Assert(mjCanonSummary != null, 'MJ Canon summary must be present');
                Assert(
                    mjCanonSummary!.ContextMatchedCount === mjCanonSummary!.QuestionCount,
                    `Expected Get Graph Context to return live MJ Canon context for all ${mjCanonSummary!.QuestionCount} questions, matched ${mjCanonSummary!.ContextMatchedCount}`,
                );

                console.log(
                    `      → Live Answer Eval (${pair.Answering.Descriptor.APIName} judged by ${pair.Judge.Descriptor.APIName} in both orders): ` +
                        snapshot.PerGraphSummaries.map(
                            (g) =>
                                `${g.GraphName}: ON=${g.CanonOnMeanAccuracy}/${g.CanonOnMeanCompleteness} vs OFF=${g.CanonOffMeanAccuracy}/${g.CanonOffMeanCompleteness} (W=${g.WinCount} L=${g.LossCount} T=${g.TieCount}${g.JudgeParseErrorCount ? ` ParseErr=${g.JudgeParseErrorCount}` : ''})`,
                        ).join(' | ') +
                        ' | Library Knowledge: no-content-no-baseline',
                );

                if (process.env.CANON_ANSWER_EVAL_WRITE_BASELINE === '1') {
                    const outPath = join(locateRepoRoot(), 'plans', 'complete', 'canon', 'canon-wave0-answer-eval-baseline.json');
                    writeFileSync(outPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
                    console.log(`      → Wrote live Wave 0 baseline snapshot to ${outPath}`);
                }
            } finally {
                // Finding #36: delete ONLY the exact ActionExecutionLog and AuditLog IDs created by THIS run
                if (execProvider?.ExecuteSQL) {
                    if (createdActionLogIds.size > 0) {
                        const idList = Array.from(createdActionLogIds)
                            .map((id) => `'${EscapeSQLString(id)}'`)
                            .join(', ');
                        await execProvider.ExecuteSQL(
                            `DELETE FROM ${tbl('ActionExecutionLog')} WHERE ${col('ID')} IN (${idList})`,
                        );
                    }
                    if (createdAuditLogIds.size > 0) {
                        const idList = Array.from(createdAuditLogIds)
                            .map((id) => `'${EscapeSQLString(id)}'`)
                            .join(', ');
                        await execProvider.ExecuteSQL(
                            `DELETE FROM ${tbl('AuditLog')} WHERE ${col('ID')} IN (${idList})`,
                        );
                    }
                }
            }
        },
    },
];

for (const check of CanonAnswerEvalLiveChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
