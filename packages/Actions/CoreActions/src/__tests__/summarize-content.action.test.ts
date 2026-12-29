import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionParam, RunActionParams } from '@memberjunction/actions-base';

const mockRunAction = vi.fn();
const mockConfig = vi.fn();
const mockWebPageAction = { ID: 'web-page-action-id', Name: 'Web Page Content' };

vi.mock('@memberjunction/global', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@memberjunction/global');
  return {
    ...actual,
    RegisterClass: () => (target: unknown) => target,
  };
});

vi.mock('@memberjunction/actions-base', () => ({
  RunActionParams: class MockRunActionParams {
    public Action: unknown;
    public Params: ActionParam[] = [];
    public ContextUser: unknown;
    public SkipActionLog = false;
  },
  ActionEngineBase: {
    get Instance() {
      return {
        Config: mockConfig,
        Actions: [mockWebPageAction],
      };
    },
  },
}));

vi.mock('@memberjunction/actions', () => ({
  BaseAction: class BaseAction {},
  ActionEngineServer: {
    get Instance() {
      return {
        RunAction: mockRunAction,
      };
    },
  },
}));

vi.mock('@memberjunction/core', () => ({
  LogError: vi.fn(),
  RunView: vi.fn(),
}));
vi.mock('@memberjunction/ai-prompts', () => ({ AIPromptRunner: class {} }));
vi.mock('@memberjunction/ai-core-plus', () => ({ AIPromptParams: class {} }));
vi.mock('@memberjunction/aiengine', () => ({ AIEngine: { Instance: { Config: vi.fn(), Prompts: [] } } }));

import { SummarizeContentAction } from '../custom/ai/summarize-content.action';

type FetchWebPageContentFn = (
  url: string,
  params: RunActionParams,
) => Promise<{ success: boolean; content?: string; error?: string }>;

describe('SummarizeContentAction — fetchWebPageContent', () => {
  beforeEach(() => {
    mockConfig.mockReset().mockResolvedValue(undefined);
    mockRunAction.mockReset().mockResolvedValue({ Success: true, Message: 'Clean article content' });
  });

  it('passes ExtractMainContent: true alongside url to Web Page Content action', async () => {
    const action = new SummarizeContentAction();
    const fetchWebPageContent = (
      action as unknown as { fetchWebPageContent: FetchWebPageContentFn }
    ).fetchWebPageContent.bind(action);

    const result = await fetchWebPageContent('https://example.org/story', {
      Params: [],
      ContextUser: { ID: 'user-1' },
    } as unknown as RunActionParams);

    expect(result).toEqual({ success: true, content: 'Clean article content' });
    expect(mockRunAction).toHaveBeenCalledTimes(1);
    const callArg = mockRunAction.mock.calls[0][0] as { Params: ActionParam[] };
    expect(callArg.Params).toEqual([
      { Name: 'url', Type: 'Input', Value: 'https://example.org/story' },
      { Name: 'ExtractMainContent', Type: 'Input', Value: true },
    ]);
  });
});
