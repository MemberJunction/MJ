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
 *    `plans/canon-wave0-answer-eval-baseline.json`.
 */

import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BaseLLM, type ChatParams } from '@memberjunction/ai';
import { ActionEngineServer } from '@memberjunction/actions';
import { RunActionParams } from '@memberjunction/actions-base';
import { MJGlobal } from '@memberjunction/global';
import {
    AssertDistinctJudgeModel,
    BuildLiveModelBaselineSnapshot,
    BuildPairwiseJudgePrompt,
    EvaluatePairwiseBothOrders,
    LiveModelWeeklyAnswerDriver,
    ParsePairwiseJudgeJson,
    SEEDED_GRAPHS_LIVE_EVAL_CORPUS,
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
        const systemPrompt =
            'You are a concise, technically precise MemberJunction assistant. Answer the user question accurately. ' +
            'If authoritative graph context is provided, ground your answer strictly in it and name the exact entities, ' +
            'foreign-key relationships, and columns present in that context. If no graph context is provided or the ' +
            'requested organization-specific information is unavailable, answer honestly and do not fabricate internal policies or records.';

        const userContent =
            context.Mode === 'canon-on' && context.CanonContextMarkdown && context.CanonContextMarkdown.trim().length > 0
                ? `Authoritative Graph Context (${context.GraphName}):\n${context.CanonContextMarkdown}\n\nQuestion:\n${context.Question.QuestionText}`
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
        if (existsSync(join(dir, 'plans', 'canon-factory-run.md'))) {
            return dir;
        }
        dir = join(dir, '..');
    }
    throw new Error(`Could not locate MJ repository root from ${process.cwd()}`);
}

export const CanonAnswerEvalLiveChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.CAEL1`,
        Name: 'CAEL1: Live-model Answer Eval on seeded MJ Canon & Library Knowledge via real Get Graph Context + cross-family both-order judge (D34/D35)',
        RequiresLiveModel: true,
        Fn: async (ctx: IntegrationCheckContext) => {
            const pair = resolveDistinctAnsweringAndJudgeLLMs();
            if (!pair) {
                SkipCheck(
                    'Requires at least two distinct LLM vendor API keys (e.g., AI_VENDOR_API_KEY__GeminiLLM + AI_VENDOR_API_KEY__AnthropicLLM) for cross-family D34 judging.',
                );
                return;
            }

            const runStartedIso = new Date().toISOString();
            await ActionEngineServer.Instance.Config(false, ctx.User);
            const action = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Get Graph Context');
            Assert(action != null, 'Seeded Get Graph Context action must exist');

            const getGraphContextForQuestion = async (question: AnswerEvalQuestion): Promise<string | null> => {
                const seededQ = question as SeededGraphEvalQuestion;
                const seeds: Array<{ EntityName: string; RecordID: string }> = [];
                for (const entityName of seededQ.SeedEntityNames ?? []) {
                    const info = ctx.Provider.EntityByName(entityName);
                    if (info) {
                        seeds.push({ EntityName: 'MJ: Entities', RecordID: info.ID });
                    }
                }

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

            try {
                for (const graphSet of SEEDED_GRAPHS_LIVE_EVAL_CORPUS.Graphs) {
                    graphDomains.set(graphSet.GraphID, graphSet.Domain);
                    for (const question of graphSet.Questions) {
                        const answerPair = await driver.EvaluateQuestionPair(question, graphSet);
                        Assert(answerPair.CanonOn.AnswerText.length > 0, `Canon-ON answer empty for ${question.QuestionID}`);
                        Assert(answerPair.CanonOff.AnswerText.length > 0, `Canon-OFF answer empty for ${question.QuestionID}`);
                        const verdict = await EvaluatePairwiseBothOrders(
                            question,
                            answerPair.CanonOn,
                            answerPair.CanonOff,
                            pair.Answering.Descriptor,
                            judge,
                        );
                        verdicts.push(verdict);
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
                });

                Assert(snapshot.PerGraphSummaries.length === 2, 'Expected per-graph baseline summaries for both MJ Canon and Library Knowledge');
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
                                `${g.GraphName}: ON=${g.CanonOnMeanAccuracy}/${g.CanonOnMeanCompleteness} vs OFF=${g.CanonOffMeanAccuracy}/${g.CanonOffMeanCompleteness} (W=${g.WinCount} L=${g.LossCount} T=${g.TieCount})`,
                        ).join(' | '),
                );

                if (process.env.CANON_ANSWER_EVAL_WRITE_BASELINE === '1') {
                    const outPath = join(locateRepoRoot(), 'plans', 'canon-wave0-answer-eval-baseline.json');
                    writeFileSync(outPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
                    console.log(`      → Wrote live Wave 0 baseline snapshot to ${outPath}`);
                }
            } finally {
                // Clean up ActionExecutionLog and gap-alert AuditLog rows created by our Get Graph Context invocations
                const execProvider = ctx.Provider as unknown as SqlExecProvider;
                if (typeof execProvider.ExecuteSQL === 'function') {
                    const isPg = execProvider.PlatformKey === 'postgresql';
                    const schema = ctx.Schema || '__mj';
                    const tbl = (t: string) => (isPg ? `"${schema}"."${t}"` : `[${schema}].[${t}]`);
                    const col = (c: string) => (isPg ? `"${c}"` : `[${c}]`);
                    await execProvider.ExecuteSQL(
                        `DELETE FROM ${tbl('ActionExecutionLog')} WHERE ${col('ActionID')} = '${action!.ID}' AND ${col('StartedAt')} >= '${runStartedIso}'`,
                    );
                    await execProvider.ExecuteSQL(
                        `DELETE FROM ${tbl('AuditLog')} WHERE ${col('RecordID')} IN ('5AF84BF8-84A5-4D38-B6B3-1FC6CFF64A44', 'F38FAED7-250E-4A27-ABD5-70A633FA063A') AND ${col('__mj_CreatedAt')} >= '${runStartedIso}'`,
                    );
                }
            }
        },
    },
];

for (const check of CanonAnswerEvalLiveChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
