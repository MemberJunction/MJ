/**
 * D6-T14b-8: every Predictive Studio agent prompt bounds its model call and retries it. In the A7b C1 run a Gemini call
 * from the Data Scout never answered (9 and 5 minutes, until the test cancelled it); with `TimeoutMS` set the framework
 * aborts the call with a retriable `AIPromptTimeoutError`, and `MaxRetries` runs it again.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MJAIPromptEntity } from '@memberjunction/core-entities';

/** The slice of a prompt record this test reads, typed from the entity. */
interface PromptRecord {
  readonly fields: {
    readonly Name: MJAIPromptEntity['Name'];
    readonly TimeoutMS?: MJAIPromptEntity['TimeoutMS'];
    readonly MaxRetries?: MJAIPromptEntity['MaxRetries'];
  };
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../../..');
const PROMPTS_FILE = 'metadata/prompts/.model-development-agent-prompts.json';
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
