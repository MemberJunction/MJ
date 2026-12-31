/**
 * The prompt runner renders a stored prompt with the real template engine as the caller's user,
 * so `{% template %}` tags in the prompt work. Metadata is a stub provider.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { AIPromptExtension, TemplateEngineServer } from '@memberjunction/templates';
import type { AIPromptParams } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '../AIPromptRunner';

const CHILD_ID = '695e28fb-ff6e-4ae6-82ea-c60175b0e0cc';
const user = { ID: '3f0c2a54-7a39-4b8e-9d0b-2f4b1f3a6c11', Name: 'Caller' } as UserInfo;
const runView = vi.fn();
const provider = {
  RunView: runView,
  EntityByName: () => ({ GetUserPermisions: () => ({ CanRead: true }) }),
} as unknown as IMetadataProvider;

function template(id: string, name: string, text: string): MJTemplateEntityExtended {
  const content = { ID: `${id}-content`, TemplateID: id, Type: 'Text', Priority: 1, TemplateText: text, IsActive: true };
  return {
    ID: id, Name: name, IsActive: true, Content: [content],
    GetHighestPriorityContent: () => content,
    GetParametersForContent: () => [],
    ValidateTemplateInput: () => ({ Success: true, Errors: [] }),
  } as unknown as MJTemplateEntityExtended;
}

type RenderPromptTemplate = (t: MJTemplateEntityExtended, p: AIPromptParams) => Promise<{ Success: boolean; Output: string | null; Message?: string }>;

function renderPrompt(params: Partial<AIPromptParams>, text = 'Hello {% template "Child" %}') {
  const runner = new AIPromptRunner();
  const render = (runner as unknown as { renderPromptTemplate: RenderPromptTemplate }).renderPromptTemplate.bind(runner);
  const prompt = template('b0f9c0de-1111-4a2b-8c3d-4e5f6a7b8c9d', 'Prompt', text);
  return render(prompt, params as AIPromptParams);
}

describe('AIPromptRunner renders prompt templates as the caller', () => {
  let originalProvider: IMetadataProvider;

  beforeEach(() => {
    originalProvider = Metadata.Provider;
    Metadata.Provider = provider;
    runView.mockReset().mockResolvedValue({ Success: true, Results: [{ ID: CHILD_ID }] });
    vi.spyOn(TemplateEngineServer.Instance, 'FindTemplate').mockReturnValue(template(CHILD_ID, 'Child', 'world'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    TemplateEngineServer.Instance.SetupNunjucks();
  });

  afterEach(() => {
    Metadata.Provider = originalProvider;
    vi.restoreAllMocks();
  });

  it('renders a prompt with a {% template %} tag when the caller has a user', async () => {
    const result = await renderPrompt({ contextUser: user, data: {} });
    expect(result.Success, result.Message).toBe(true);
    expect(result.Output).toBe('Hello world');
    expect(runView).toHaveBeenCalledWith(expect.objectContaining({ EntityName: 'MJ: Templates' }), user);
  });

  it('renders a prompt with an {% AIPrompt %} tag as the caller', async () => {
    const runPrompt = vi.spyOn(AIPromptExtension.prototype as unknown as { runPrompt: () => Promise<string> }, 'runPrompt')
      .mockResolvedValue('there');
    const result = await renderPrompt({ contextUser: user, data: {} }, 'Hello {% AIPrompt %}greet{% endAIPrompt %}');
    expect(result.Success, result.Message).toBe(true);
    expect(result.Output).toBe('Hello there');
    expect(runPrompt).toHaveBeenCalledWith('greet', expect.anything(), user);
  });

  it('does not render the tag for a caller with no user', async () => {
    const result = await renderPrompt({ data: {} });
    expect(result.Success).toBe(false);
    expect(result.Message).toMatch(/requires a render principal/);
    expect(runView).not.toHaveBeenCalled();
  });
});
