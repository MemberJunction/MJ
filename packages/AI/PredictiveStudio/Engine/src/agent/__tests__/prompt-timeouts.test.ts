/**
 * D6-T14b-8: every Predictive Studio agent prompt bounds its model call and retries it. In the A7b C1 run a Gemini call
 * from the Data Scout never answered (9 and 5 minutes, until the test cancelled it); with `TimeoutMS` set the framework
 * aborts the call with a retriable `AIPromptTimeoutError`, and `MaxRetries` runs it again.
 *
 * D6-T14b-9: an agent runs its own prompt as the child of the agent type's system prompt, and the runner reads
 * `TimeoutMS` from the prompt it runs (the parent), so the child's bound reaches the call only through
 * `AIPromptParams.timeoutMS`. Each PS planning agent names {@link PredictiveStudioPromptHelper} as its prompt helper,
 * which copies the bound there.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MJAIAgentEntity, MJAIPromptEntity } from '@memberjunction/core-entities';
import { AIPromptParams } from '@memberjunction/ai-core-plus';
import { BaseAgentPromptHelper } from '@memberjunction/ai-agents';
import { MJGlobal } from '@memberjunction/global';
import { PredictiveStudioPromptHelper, PS_PROMPT_HELPER } from '../prompt-helper';

/** The slice of a prompt record this test reads, typed from the entity. */
interface PromptRecord {
  readonly fields: {
    readonly Name: MJAIPromptEntity['Name'];
    readonly TimeoutMS?: MJAIPromptEntity['TimeoutMS'];
    readonly MaxRetries?: MJAIPromptEntity['MaxRetries'];
  };
}

/** The slice of an agent record this test reads, typed from the entity; `Configuration` is authored as an object. */
interface AgentRecord {
  readonly fields: { readonly Name: MJAIAgentEntity['Name']; readonly Configuration?: { readonly helperPlugins?: ReadonlyArray<{ readonly seam: string; readonly driverClass: string }> } };
  readonly relatedEntities?: { readonly 'MJ: AI Agents'?: readonly AgentRecord[] };
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../../..');
const PROMPTS_FILE = 'metadata/prompts/.model-development-agent-prompts.json';
const AGENTS_FILE = 'metadata/agents/.model-development-agent.json';
const PS_PLANNING_AGENTS = ['Model Development Agent', 'Goal Analyst', 'Data Scout', 'Experiment Designer'];
const PS_PROMPTS = [
  'Model Development Agent - Main Prompt',
  'Goal Analyst - Main Prompt',
  'Data Scout - Main Prompt',
  'Experiment Designer - Main Prompt',
];
/** The longest a PS prompt call waits before it is aborted and retried: the slowest of 3,239 answered calls on w5 took 39.4 s. */
const PROMPT_TIMEOUT_MS = 120_000;
/** Retries after a timed-out or failed call. */
const PROMPT_RETRIES = 2;

const records = JSON.parse(readFileSync(path.join(repoRoot, PROMPTS_FILE), 'utf8')) as PromptRecord[];

describe('Predictive Studio prompts bound and retry their model call (D6-T14b-8)', () => {
  it.each(PS_PROMPTS)('%s sets TimeoutMS and MaxRetries', (name) => {
    const prompt = records.find((r) => r.fields.Name === name);
    expect(prompt, `${PROMPTS_FILE} has no '${name}' record`).toBeDefined();
    expect(prompt?.fields.TimeoutMS).toBe(PROMPT_TIMEOUT_MS);
    expect(prompt?.fields.MaxRetries).toBe(PROMPT_RETRIES);
  });
});

const agentRoots = JSON.parse(readFileSync(path.join(repoRoot, AGENTS_FILE), 'utf8')) as AgentRecord[];
const allAgents = (roots: readonly AgentRecord[]): AgentRecord[] => roots.flatMap((a) => [a, ...allAgents(a.relatedEntities?.['MJ: AI Agents'] || [])]);

describe('the child prompt bound reaches the model call (D6-T14b-9)', () => {
  it.each(PS_PLANNING_AGENTS)('%s names the PS prompt helper', (name) => {
    const agent = allAgents(agentRoots).find((a) => a.fields.Name === name);
    expect(agent, `${AGENTS_FILE} has no '${name}' record`).toBeDefined();
    expect(agent?.fields.Configuration?.helperPlugins).toEqual([{ seam: 'prompt', driverClass: PS_PROMPT_HELPER }]);
  });

  it('the helper is registered under that key', () => {
    const made = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseAgentPromptHelper>(BaseAgentPromptHelper, PS_PROMPT_HELPER);
    expect(made.Resolved).toBe(true);
    expect(made.Instance).toBeInstanceOf(PredictiveStudioPromptHelper);
  });

  it("copies the child prompt's TimeoutMS onto the params", () => {
    const params = PredictiveStudioPromptHelper.ApplyChildPromptBound(new AIPromptParams(), { TimeoutMS: PROMPT_TIMEOUT_MS });
    expect(params.timeoutMS).toBe(PROMPT_TIMEOUT_MS);
  });

  it("keeps a caller's own bound", () => {
    const callerParams = new AIPromptParams();
    callerParams.timeoutMS = 5_000;
    expect(PredictiveStudioPromptHelper.ApplyChildPromptBound(callerParams, { TimeoutMS: PROMPT_TIMEOUT_MS }).timeoutMS).toBe(5_000);
  });

  it('leaves the params unbounded when the child prompt sets none', () => {
    expect(PredictiveStudioPromptHelper.ApplyChildPromptBound(new AIPromptParams(), { TimeoutMS: null }).timeoutMS).toBeUndefined();
    expect(PredictiveStudioPromptHelper.ApplyChildPromptBound(new AIPromptParams(), undefined).timeoutMS).toBeUndefined();
  });
});
