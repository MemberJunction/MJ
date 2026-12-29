import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { DecisionAnswer } from '@memberjunction/ai';
import type { AIPromptParams, AIPromptRunResult } from '@memberjunction/ai-core-plus';

// The resolver's decorators need build-time reflection vitest does not emit; this test covers the
// classification logic, not the GraphQL schema.
vi.mock('type-graphql', () => {
  const noopDecorator = () => () => undefined;
  return {
    Resolver: noopDecorator, Mutation: noopDecorator, Query: noopDecorator, ObjectType: noopDecorator,
    InputType: noopDecorator, Field: noopDecorator, Arg: noopDecorator, Ctx: noopDecorator,
  };
});

const state = vi.hoisted(() => ({
  feedbackSettings: { enabled: true, decisionMode: 'Decision' } as { enabled: boolean; decisionMode: string },
  prompts: [
    { Name: 'Default Decision', Status: 'Active' },
    { Name: 'Feedback Classifier', Status: 'Active' },
  ] as Array<{ Name: string; Status: string }>,
  executeDecision: vi.fn(),
  executePrompt: vi.fn(),
}));

vi.mock('../config.js', () => ({ configInfo: { get feedbackSettings() { return state.feedbackSettings; } } }));
vi.mock('@memberjunction/aiengine', () => ({
  AIEngine: {
    Instance: {
      Config: vi.fn(),
      get Prompts() { return state.prompts; },
    },
  },
}));
vi.mock('@memberjunction/ai-prompts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/ai-prompts')>();
  return {
    ...actual,
    AIPromptRunner: class {
      public ExecutePrompt(params: AIPromptParams): Promise<AIPromptRunResult<Record<string, unknown>>> {
        return state.executePrompt(params);
      }
    },
  };
});

import { FeedbackResolver } from '../resolvers/FeedbackResolver.js';
import type { AppContext } from '../types.js';
import { SetFeedbackDecisionRunner } from '../services/FeedbackClassificationDecision.js';

function choice(value: string): DecisionAnswer {
  return { Kind: 'Choice', Value: value, Probabilities: { [value]: 1 }, Confidence: 1 };
}

const ctx = { userPayload: { userRecord: { ID: 'user-1', Name: 'User' } } } as unknown as AppContext;
const input = { Title: 'Save button broken', Description: 'Clicking save does nothing.' };

function promptAnswersRaw(rawResult: string) {
  state.executePrompt.mockResolvedValue({ success: true, rawResult, result: undefined });
}

function promptAnswersObject(result: Record<string, unknown>) {
  state.executePrompt.mockResolvedValue({ success: true, rawResult: JSON.stringify(result), result });
}

describe('FeedbackResolver.ClassifyFeedback', () => {
  beforeEach(() => {
    // Feedback counts as enabled only with GitHub credentials configured.
    vi.stubEnv('GITHUB_APP_ID', '');
    vi.stubEnv('GITHUB_PAT', 'test-token');
    state.feedbackSettings = { enabled: true, decisionMode: 'Decision' };
    state.prompts = [
      { Name: 'Default Decision', Status: 'Active' },
      { Name: 'Feedback Classifier', Status: 'Active' },
    ];
    state.executeDecision.mockReset();
    state.executePrompt.mockReset();
    SetFeedbackDecisionRunner({ ExecuteDecision: state.executeDecision, WaitForPendingPromptRunSaves: vi.fn() });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    SetFeedbackDecisionRunner(null);
  });

  it('Decision mode: two Choices answer, as the requesting user, and the classifier prompt is not called', async () => {
    state.executeDecision.mockResolvedValue({ success: true, Answers: { category: choice('bug'), severity: choice('minor') } });

    const result = await new FeedbackResolver().ClassifyFeedback(input, ctx);

    expect(result).toEqual({ Success: true, Category: 'bug', Severity: 'minor' });
    expect(state.executePrompt).not.toHaveBeenCalled();
    const params = state.executeDecision.mock.calls[0][0];
    expect(params.contextUser.ID).toBe('user-1');
    expect(params.State).toBe('Title: Save button broken\nDescription: Clicking save does nothing.');
    expect(Object.keys(params.Questions)).toEqual(['category', 'severity']);
  });

  it('Decision mode: a failed decision falls back to the Feedback Classifier prompt via AIPromptRunner', async () => {
    state.executeDecision.mockResolvedValue({ success: false, Answers: {}, errorMessage: 'down' });
    promptAnswersRaw('```json\n{"category":"feature","severity":"minor"}\n```');

    const result = await new FeedbackResolver().ClassifyFeedback(input, ctx);

    expect(result).toEqual({ Success: true, Category: 'feature', Severity: 'minor' });
    expect(state.executeDecision).toHaveBeenCalledTimes(1);
    expect(state.executePrompt).toHaveBeenCalledTimes(1);
    const params: AIPromptParams = state.executePrompt.mock.calls[0][0];
    expect(params.prompt.Name).toBe('Feedback Classifier');
    expect(params.contextUser?.ID).toBe('user-1');
    expect(params.data).toEqual({ Title: input.Title, Description: input.Description });
  });

  it('Decision mode: with no user the decision is not asked; the classifier prompt runs with undefined contextUser', async () => {
    promptAnswersRaw('{"category":"question","severity":"trivial"}');

    const result = await new FeedbackResolver().ClassifyFeedback(input, { userPayload: {} } as unknown as AppContext);

    expect(result).toEqual({ Success: true, Category: 'question', Severity: 'trivial' });
    expect(state.executeDecision).not.toHaveBeenCalled();
    expect(state.executePrompt).toHaveBeenCalledTimes(1);
    const params: AIPromptParams = state.executePrompt.mock.calls[0][0];
    expect(params.contextUser).toBeUndefined();
  });

  it.each([
    { category: 'bug', severity: 'critical' },
    { category: 'feature', severity: 'minor' },
    { category: 'question', severity: 'trivial' },
    { category: 'other', severity: 'minor' },
  ])('Prompt mode: parses structured JSON result for $category/$severity', async ({ category, severity }) => {
    state.feedbackSettings = { enabled: true, decisionMode: 'prompt' };
    promptAnswersObject({ category, severity });

    const result = await new FeedbackResolver().ClassifyFeedback(input, ctx);

    expect(result).toEqual({ Success: true, Category: category, Severity: severity });
    expect(state.executeDecision).not.toHaveBeenCalled();
    expect(state.executePrompt).toHaveBeenCalledTimes(1);
  });

  it('Prompt mode: normalizes casing and whitespace in parsed category and severity', async () => {
    state.feedbackSettings = { enabled: true, decisionMode: 'prompt' };
    promptAnswersRaw('{"category":" Bug ","severity":" MAJOR "}');

    const result = await new FeedbackResolver().ClassifyFeedback(input, ctx);

    expect(result).toEqual({ Success: true, Category: 'bug', Severity: 'major' });
  });

  it('returns failure when the classifier prompt returns malformed JSON', async () => {
    state.prompts = [{ Name: 'Feedback Classifier', Status: 'Active' }];
    promptAnswersRaw('not json');

    const result = await new FeedbackResolver().ClassifyFeedback(input, ctx);

    expect(result).toEqual({ Success: false, Error: 'Classification failed' });
  });

  it('returns failure when the classifier prompt returns invalid category or severity values', async () => {
    state.feedbackSettings = { enabled: true, decisionMode: 'prompt' };
    promptAnswersObject({ category: 'rant', severity: 'minor' });

    const result = await new FeedbackResolver().ClassifyFeedback(input, ctx);

    expect(result).toEqual({ Success: false, Error: 'Classification failed' });
  });

  it('returns empty-response error when the classifier prompt returns no content', async () => {
    state.feedbackSettings = { enabled: true, decisionMode: 'prompt' };
    state.executePrompt.mockResolvedValue({ success: true, rawResult: '   ', result: undefined });

    const result = await new FeedbackResolver().ClassifyFeedback(input, ctx);

    expect(result).toEqual({ Success: false, Error: 'Empty response from AI' });
  });

  it('returns failure when AIPromptRunner reports success: false', async () => {
    state.feedbackSettings = { enabled: true, decisionMode: 'prompt' };
    state.executePrompt.mockResolvedValue({ success: false, errorMessage: 'No API keys found' });

    const result = await new FeedbackResolver().ClassifyFeedback(input, ctx);

    expect(result).toEqual({ Success: false, Error: 'No API keys found' });
  });

  it('returns missing-prompt error when Feedback Classifier is absent or inactive', async () => {
    state.prompts = [
      { Name: 'Default Decision', Status: 'Active' },
      { Name: 'Feedback Classifier', Status: 'Disabled' },
    ];
    state.executeDecision.mockResolvedValue({ success: false, Answers: {}, errorMessage: 'down' });

    const result = await new FeedbackResolver().ClassifyFeedback(input, ctx);

    expect(result).toEqual({ Success: false, Error: 'Feedback classifier prompt is not configured' });
    expect(state.executePrompt).not.toHaveBeenCalled();
  });

  it('refuses when feedback is disabled', async () => {
    state.feedbackSettings = { enabled: false, decisionMode: 'Decision' };
    const result = await new FeedbackResolver().ClassifyFeedback(input, ctx);
    expect(result.Success).toBe(false);
    expect(state.executeDecision).not.toHaveBeenCalled();
    expect(state.executePrompt).not.toHaveBeenCalled();
  });
});
