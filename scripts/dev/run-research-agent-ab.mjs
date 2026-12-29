#!/usr/bin/env node
/**
 * Live A/B Benchmark: Database Research Agent (Current Loop vs. Governed Execute Code + Meter).
 *
 * Connects to a live MJ SQL Server database (e.g. FPNA_NEXT on localhost:1491) and executes the
 * same multi-record analytical task under two arms:
 *   - Arm A (Baseline): Standard Database Research Agent (5 typed actions, meter off)
 *   - Arm B (Prototype): Database Research Agent with Execute Code (enableBridge=true via
 *     RuntimeActionBridge under contextUser RLS) + MJ_AGENT_RUNTIME_METER=1
 *
 * Cleans up any temporary agent-action link in a `finally` block so the database is unchanged.
 */
import sql from 'mssql';
import { performance } from 'node:perf_hooks';
import { Metadata, RunView, SetProvider } from '../../packages/MJCore/dist/index.js';
import { SQLServerDataProvider, SQLServerProviderConfigData, UserCache } from '../../packages/SQLServerDataProvider/dist/index.js';
import { AIEngine } from '../../packages/AI/Engine/dist/index.js';
import { AgentRunner } from '../../packages/AI/Agents/dist/index.js';
import { ActionEngineServer } from '../../packages/Actions/Engine/dist/index.js';
import { LoadDefaultRuntimeActionBridgeBuilder } from '../../packages/Actions/RuntimeHost/dist/index.js';
import '../../packages/Actions/CoreActions/dist/index.js';
import '../../packages/AI/Providers/Anthropic/dist/index.js';
import '../../packages/AI/Providers/OpenAI/dist/index.js';
import '../../packages/AI/Providers/Gemini/dist/index.js';
import '../../packages/AI/Providers/Groq/dist/index.js';

const DB_HOST = process.env.DB_HOST ?? '127.0.0.1';
const DB_PORT = Number(process.env.DB_PORT ?? '1491');
const DB_DATABASE = process.env.DB_DATABASE ?? 'FPNA_NEXT';
const DB_USER = process.env.DB_USERNAME ?? 'sa';
const DB_PASSWORD = process.env.DB_PASSWORD ?? '';

const TASK_PROMPT = [
    'Analyze the AI subsystem in this MemberJunction database and return a concise JSON summary with:',
    '1. totalAIModels: total count of records in "MJ: AI Models"',
    '2. modelsByVendor: object mapping each AI Vendor Name to count of models',
    '3. top5AgentsByActionCount: array of top 5 { agentName, actionCount } from "MJ: AI Agents" / "MJ: AI Agent Actions"',
    '4. activeAgentsWithoutPrompts: count of Active records in "MJ: AI Agents" that have 0 rows in "MJ: AI Agent Prompts".',
    'Return exact counts verified from the database.',
].join('\n');

const PROTOTYPE_GUIDANCE = [
    'You also have access to the "Execute Code" action with governed data access.',
    'You can pass enableBridge: true to "Execute Code" so your JavaScript code can call:',
    '  - await utilities.rv.RunView({ EntityName: "...", Fields: [...], ResultType: "simple" })',
    '  - await utilities.rq.RunQuery({ QueryName: "..." })',
    'and assign the final JSON object to `output = ...;` in a single script instead of chaining many separate tool calls.',
].join('\n');

async function initProvider() {
    const pool = new sql.ConnectionPool({
        server: DB_HOST,
        port: DB_PORT,
        database: DB_DATABASE,
        user: DB_USER,
        password: DB_PASSWORD,
        options: {
            encrypt: false,
            trustServerCertificate: true,
        },
        requestTimeout: 60000,
    });
    await pool.connect();

    try {
        const provider = new SQLServerDataProvider();
        const config = new SQLServerProviderConfigData(pool, '__mj', 0, undefined, false);
        await provider.Config(config);
        SetProvider(provider);
        if (UserCache.Instance.Users.length === 0) {
            await UserCache.Instance.Refresh(provider);
        }
        LoadDefaultRuntimeActionBridgeBuilder();

        const contextUser = UserCache.Instance.Users.find((u) => u.IsActive) ?? UserCache.Instance.Users[0];
        if (!contextUser) {
            throw new Error('No active user found in UserCache');
        }

        await AIEngine.Instance.Config(false, contextUser);
        await ActionEngineServer.Instance.Config(false, contextUser);

        return { pool, provider, contextUser };
    } catch (initError) {
        await pool.close().catch(() => {});
        throw initError;
    }
}

function summarizeRun(label, result, elapsedMs) {
    const run = result.agentRun;
    const steps = run?.Steps ?? [];
    const promptSteps = steps.filter((s) => s.StepType === 'Prompt').length;
    const actionSteps = steps.filter((s) => s.StepType === 'Actions').length;
    return {
        arm: label,
        success: result.success,
        promptTurns: promptSteps,
        actionSteps,
        inputTokens: run?.TotalPromptTokensUsed ?? 0,
        outputTokens: run?.TotalCompletionTokensUsed ?? 0,
        totalTokens: run?.TotalTokensUsed ?? 0,
        totalCostUsd: Number((run?.TotalCost ?? 0).toFixed(5)),
        elapsedSec: Number((elapsedMs / 1000).toFixed(2)),
        error: result.errorMessage ?? null,
    };
}

async function runArm(label, agent, contextUser, userMessage, enableMeter) {
    process.env.MJ_AGENT_RUNTIME_METER = enableMeter ? '1' : '0';
    const runner = new AgentRunner();
    const t0 = performance.now();
    const result = await runner.RunAgent({
        agent,
        conversationMessages: [{ role: 'user', content: userMessage }],
        contextUser,
    });
    const elapsedMs = performance.now() - t0;
    return {
        summary: summarizeRun(label, result, elapsedMs),
        finalMessage: result.agentRun?.Message ?? result.payload ?? '',
    };
}

async function main() {
    if (!DB_PASSWORD) {
        throw new Error('DB_PASSWORD environment variable is required.');
    }

    console.log(`==> Connecting to ${DB_HOST}:${DB_PORT}/${DB_DATABASE}...`);
    const { pool, contextUser } = await initProvider();

    let tempAgentActionEntity = null;
    try {
        const agent = AIEngine.Instance.Agents.find((a) => a.Name === 'Database Research Agent');
        if (!agent) {
            throw new Error('Database Research Agent not found in AIEngine.Instance.Agents');
        }
        const execCodeAction = ActionEngineServer.Instance.Actions.find((a) => a.Name === 'Execute Code');
        if (!execCodeAction) {
            throw new Error('Execute Code action not found in ActionEngineServer.Instance.Actions');
        }

        console.log(`==> Found agent '${agent.Name}' (${agent.ID}) and action '${execCodeAction.Name}' (${execCodeAction.ID})`);

        // Validate baseline arm purity before running Arm A
        const rv = new RunView();
        const existingLinks = await rv.RunView(
            {
                EntityName: 'MJ: AI Agent Actions',
                ExtraFilter: `AgentID='${agent.ID}' AND ActionID='${execCodeAction.ID}'`,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!existingLinks.Success) {
            throw new Error(`Failed to query MJ: AI Agent Actions: ${existingLinks.ErrorMessage || 'unknown error'}`);
        }
        const activeExisting = (existingLinks.Results ?? []).filter((r) => r.Status === 'Active');
        if (activeExisting.length > 0) {
            throw new Error(
                'Benchmark setup invalid: Execute Code is already actively attached to Database Research Agent, which would contaminate Arm A (Baseline).',
            );
        }

        console.log('==> Running Arm A (Baseline Loop)...');
        const armA = await runArm('Arm A (Baseline Loop)', agent, contextUser, TASK_PROMPT, false);
        console.log('Arm A complete:', armA.summary);

        // Temporarily attach an Active Execute Code link for Arm B via MJ entity lifecycle
        const md = new Metadata();
        const link = await md.GetEntityObject('MJ: AI Agent Actions', contextUser);
        link.NewRecord();
        link.AgentID = agent.ID;
        link.ActionID = execCodeAction.ID;
        link.Status = 'Active';
        const saved = await link.Save();
        if (!saved) {
            throw new Error(
                `Failed to attach Execute Code action to agent: ${link.LatestResult?.CompleteMessage || 'unknown error'}`,
            );
        }
        tempAgentActionEntity = link;
        await AIEngine.Instance.Config(true, contextUser);

        const refreshedAgent = AIEngine.Instance.Agents.find((a) => a.ID === agent.ID);
        if (!refreshedAgent) {
            throw new Error(`Failed to reload agent '${agent.ID}' after attaching Execute Code action.`);
        }
        console.log('==> Running Arm B (Governed Execute Code + Runtime Meter)...');
        const armB = await runArm(
            'Arm B (Governed Code + Meter)',
            refreshedAgent,
            contextUser,
            `${TASK_PROMPT}\n\n${PROTOTYPE_GUIDANCE}`,
            true,
        );
        console.log('Arm B complete:', armB.summary);

        console.log('\n=== DATABASE RESEARCH AGENT A/B BENCHMARK ===');
        console.table([armA.summary, armB.summary]);
        console.log(JSON.stringify({ armA: armA.summary, armB: armB.summary }, null, 2));

        if (!armA.summary.success || !armB.summary.success) {
            console.error(
                `Benchmark arm failed (armA.success=${armA.summary.success}, armB.success=${armB.summary.success}).`,
            );
            process.exitCode = 1;
        }
    } finally {
        try {
            if (tempAgentActionEntity) {
                const deleted = await tempAgentActionEntity.Delete();
                if (!deleted) {
                    console.error(
                        'Failed to clean up temp agent-action link:',
                        tempAgentActionEntity.LatestResult?.CompleteMessage || 'unknown error',
                    );
                    process.exitCode = 1;
                } else {
                    console.log('==> Cleaned up temporary Execute Code agent-action link.');
                }
            }
        } catch (cleanupErr) {
            console.error('Exception while cleaning up temp agent-action link:', cleanupErr);
            process.exitCode = 1;
        } finally {
            await pool.close();
        }
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
