import { beforeEach, describe, expect, it, vi } from 'vitest';

const aiEngineState = {
  Prompts: [] as Array<{ ID: string; Name: string; Status: string }>,
  Models: [] as Array<{ ID: string; Name: string; APIName?: string; IsActive: boolean }>,
  Config: vi.fn(async () => undefined),
};

vi.mock('@memberjunction/ai-engine-base', () => ({
  AIEngineBase: {
    get Instance() {
      return aiEngineState;
    },
  },
}));

import {
  DESKTOP_CONTROL_VISION_PLANNER_PROMPT_ID,
  DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME,
  ResolveDesktopVisionPlannerPromptId,
  RunDesktopControlGoal,
  type DesktopGoalBridge,
  type DesktopGoalPromptProvider,
} from './desktop-control-goal-runner';

function createBridge(leaseStatus: 'active' | 'paused'): DesktopGoalBridge {
  return {
    GetState: vi.fn(async () => ({
      ActiveLease: { Status: leaseStatus },
      SharedDisplayBounds: { X: 1920, Y: 0, Width: 1440, Height: 900 },
    })),
    ExecuteAction: vi.fn(async (payload: Record<string, unknown>) => {
      if (payload['Kind'] === 'snapshot') {
        return {
          Allowed: true,
          Executed: true,
          ScreenshotBase64: 'AAAA',
          SharedDisplayBounds: { X: 1920, Y: 0, Width: 1440, Height: 900 },
        };
      }
      if (payload['Kind'] === 'getActiveWindowInfo') {
        return { Allowed: true, Executed: true, ActiveWindow: { AppName: 'System Settings', WindowTitle: 'Displays' } };
      }
      return { Allowed: true, Executed: true, AuditId: 'audit-1' };
    }),
  };
}

beforeEach(() => {
  aiEngineState.Prompts = [];
  aiEngineState.Models = [];
  aiEngineState.Config.mockReset().mockResolvedValue(undefined);
});

describe('ResolveDesktopVisionPlannerPromptId', () => {
  it('resolves the active Desktop Control - Vision Planner prompt ID from AIEngineBase metadata', async () => {
    aiEngineState.Prompts = [
      { ID: 'custom-planner-id', Name: DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME, Status: 'Active' },
    ];
    await expect(ResolveDesktopVisionPlannerPromptId()).resolves.toBe('custom-planner-id');
  });

  it('falls back to deterministic seeded UUID when metadata cache is empty or inactive', async () => {
    aiEngineState.Prompts = [
      { ID: 'inactive-id', Name: DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME, Status: 'Disabled' },
    ];
    await expect(ResolveDesktopVisionPlannerPromptId()).resolves.toBe(DESKTOP_CONTROL_VISION_PLANNER_PROMPT_ID);
  });

  it('honors an explicit PromptId override without consulting metadata', async () => {
    await expect(ResolveDesktopVisionPlannerPromptId('explicit-id-123')).resolves.toBe('explicit-id-123');
    expect(aiEngineState.Config).not.toHaveBeenCalled();
  });
});

describe('Vision planner JSON response parsing', () => {
  it('parses markdown-fenced JSON actions cleanly', async () => {
    const bridge = createBridge('active');
    const executeGql = vi
      .fn()
      .mockResolvedValueOnce({
        RunAIPrompt: {
          success: true,
          modelName: 'Gemini Helium',
          output: '```json\n{"action":"click","x":500,"y":250,"button":"left","summary":"Click Displays"}\n```',
        },
      })
      .mockResolvedValueOnce({
        RunAIPrompt: {
          success: true,
          modelName: 'Gemini Helium',
          output: '```json\n{"action":"done","summary":"Displays opened"}\n```',
        },
      });

    const result = await RunDesktopControlGoal({
      Goal: 'Open Displays',
      Bridge: bridge,
      Provider: { ExecuteGQL: executeGql },
    });

    expect(result.Success).toBe(true);
    expect(result.Status).toBe('done');
    expect(bridge.ExecuteAction).toHaveBeenCalledWith({
      Kind: 'click',
      X: 720,
      Y: 225,
      Button: 'left',
      CoordinateSpace: 'shared-display',
    });
  });

  it('rejects unsupported action verbs and empty outputs as structured errors', async () => {
    const bridge = createBridge('active');
    const unsupportedVerb = await RunDesktopControlGoal({
      Goal: 'Open Displays',
      Bridge: bridge,
      Provider: {
        ExecuteGQL: vi.fn().mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini Helium',
            parsedResult: JSON.stringify({ action: 'delete_all', summary: 'nope' }),
          },
        }),
      },
    });
    expect(unsupportedVerb.Success).toBe(false);
    expect(unsupportedVerb.Status).toBe('error');
    expect(unsupportedVerb.Summary).toContain('Unparseable planner output');

    const emptyOutput = await RunDesktopControlGoal({
      Goal: 'Open Displays',
      Bridge: bridge,
      Provider: {
        ExecuteGQL: vi.fn().mockResolvedValueOnce({
          RunAIPrompt: { success: true, modelName: 'Gemini Helium', output: '' },
        }),
      },
    });
    expect(emptyOutput.Success).toBe(false);
    expect(emptyOutput.Status).toBe('error');
  });
});

describe('RunDesktopControlGoal', () => {
  it('runs Desktop Control - Vision Planner via RunAIPrompt with attached screenshot, effortLevel low, and stops on done', async () => {
    aiEngineState.Prompts = [
      { ID: 'resolved-planner-uuid', Name: DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME, Status: 'Active' },
    ];
    const bridge = createBridge('active');
    const executeGql = vi
      .fn()
      .mockResolvedValueOnce({
        RunAIPrompt: {
          success: true,
          modelName: 'Gemini Helium',
          parsedResult: JSON.stringify({
            action: 'click',
            x: 500,
            y: 250,
            summary: 'Open Displays pane in System Settings.',
          }),
        },
      })
      .mockResolvedValueOnce({
        RunAIPrompt: {
          success: true,
          modelName: 'Gemini Helium',
          parsedResult: JSON.stringify({
            action: 'done',
            summary: 'Displays pane is open with larger text selected.',
          }),
        },
      });
    const provider: DesktopGoalPromptProvider = { ExecuteGQL: executeGql };

    const result = await RunDesktopControlGoal({
      Goal: 'Increase text size in Display settings',
      Bridge: bridge,
      Provider: provider,
      MaxSteps: 5,
    });

    expect(result.Success).toBe(true);
    expect(result.Status).toBe('done');
    expect(result.StepsExecuted).toBe(1);
    expect(result.ModelName).toBe('Gemini Helium');
    expect(executeGql).toHaveBeenCalledTimes(2);

    const firstQuery = executeGql.mock.calls[0][0] as string;
    const firstVars = executeGql.mock.calls[0][1] as Record<string, unknown>;
    expect(firstQuery).toContain('RunAIPrompt(');
    expect(firstVars['promptId']).toBe('resolved-planner-uuid');
    expect(firstVars['effortLevel']).toBe('minimal');
    expect(firstVars).not.toHaveProperty('responseFormat');
    expect(firstVars).not.toHaveProperty('omitResultAndMessagesInRunLog');
    expect(firstQuery).not.toContain('responseFormat');
    expect(firstQuery).not.toContain('omitResultAndMessagesInRunLog');
    expect(firstVars['overrideModelId']).toBeUndefined();

    // Verify multimodal screenshot attachment rides inside ChatMessage.content blocks
    const parsedMessages = JSON.parse(firstVars['messages'] as string) as Array<{
      role: string;
      content: Array<{ type: string; content: string; mimeType?: string }>;
    }>;
    expect(parsedMessages).toHaveLength(1);
    expect(parsedMessages[0].role).toBe('user');
    expect(parsedMessages[0].content[0].type).toBe('text');
    expect(parsedMessages[0].content[0].content).toContain('Goal: Increase text size in Display settings');
    expect(parsedMessages[0].content[1]).toEqual({
      type: 'image_url',
      content: 'data:image/png;base64,AAAA',
      mimeType: 'image/png',
    });

    expect(bridge.ExecuteAction).toHaveBeenCalledWith({
      Kind: 'click',
      X: 720,
      Y: 225,
      CoordinateSpace: 'shared-display',
    });
    expect(result.Steps[0]).toContain('click(500,250)->(720,225)');
    expect(JSON.stringify(result)).not.toContain('AAAA');
  });

  it('resolves overrideModelId only when PreferredModels explicitly matches an active model', async () => {
    aiEngineState.Models = [
      { ID: 'model-h2', Name: 'Gemini 4 Hydrogen', APIName: 'gemini-4-hydrogen', IsActive: true },
    ];
    const bridge = createBridge('active');
    const executeGql = vi.fn().mockResolvedValueOnce({
      RunAIPrompt: {
        success: true,
        modelName: 'Gemini 4 Hydrogen',
        parsedResult: JSON.stringify({ action: 'done', summary: 'Already complete.' }),
      },
    });

    const result = await RunDesktopControlGoal({
      Goal: 'Verify screen',
      Bridge: bridge,
      Provider: { ExecuteGQL: executeGql },
      PreferredModels: ['Gemini 4 Hydrogen'],
    });

    expect(result.Success).toBe(true);
    const vars = executeGql.mock.calls[0][1] as Record<string, unknown>;
    expect(vars['overrideModelId']).toBe('model-h2');
  });

  it('omits the model override and warns once when the current user may not choose the planner model', async () => {
    aiEngineState.Models = [
      { ID: 'model-h2', Name: 'Gemini 4 Hydrogen', APIName: 'gemini-4-hydrogen', IsActive: true },
    ];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const executeGql = vi
        .fn()
        .mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini 3.5 Flash-Lite',
            parsedResult: JSON.stringify({ action: 'click', x: 500, y: 250, summary: 'Open pane.' }),
          },
        })
        .mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini 3.5 Flash-Lite',
            parsedResult: JSON.stringify({ action: 'done', summary: 'Complete.' }),
          },
        });
      const canOverride = vi.fn().mockReturnValue(false);

      const result = await RunDesktopControlGoal({
        Goal: 'Verify screen',
        Bridge: createBridge('active'),
        Provider: { ExecuteGQL: executeGql, CanOverridePromptModel: canOverride },
        PreferredModels: ['Gemini 4 Hydrogen'],
      });

      expect(result.Success).toBe(true);
      expect(executeGql).toHaveBeenCalledTimes(2);
      for (const call of executeGql.mock.calls) {
        expect(call[1] as Record<string, unknown>).not.toHaveProperty('overrideModelId');
      }
      const overrideWarnings = warnSpy.mock.calls.filter((args) => String(args[0]).includes('requested planner model was not used'));
      expect(overrideWarnings).toHaveLength(1);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('sends the model override when the current user may choose the planner model', async () => {
    aiEngineState.Models = [
      { ID: 'model-h2', Name: 'Gemini 4 Hydrogen', APIName: 'gemini-4-hydrogen', IsActive: true },
    ];
    const executeGql = vi.fn().mockResolvedValueOnce({
      RunAIPrompt: {
        success: true,
        modelName: 'Gemini 4 Hydrogen',
        parsedResult: JSON.stringify({ action: 'done', summary: 'Already complete.' }),
      },
    });

    await RunDesktopControlGoal({
      Goal: 'Verify screen',
      Bridge: createBridge('active'),
      Provider: { ExecuteGQL: executeGql, CanOverridePromptModel: () => true },
      PreferredModels: ['Gemini 4 Hydrogen'],
    });

    expect((executeGql.mock.calls[0][1] as Record<string, unknown>)['overrideModelId']).toBe('model-h2');
  });

  it('falls back cleanly to legacy RunAIPrompt query when an older server rejects effortLevel/modelName', async () => {
    const bridge = createBridge('active');
    const executeGql = vi
      .fn()
      .mockRejectedValueOnce(new Error('Unknown argument "effortLevel" on field "Mutation.RunAIPrompt".'))
      .mockResolvedValueOnce({
        RunAIPrompt: {
          success: true,
          output: JSON.stringify({ action: 'done', summary: 'Done via legacy server.' }),
          chatResult: JSON.stringify({ data: { model: 'gemini-helium' } }),
        },
      });

    const result = await RunDesktopControlGoal({
      Goal: 'Check legacy fallback',
      Bridge: bridge,
      Provider: { ExecuteGQL: executeGql },
    });

    expect(result.Success).toBe(true);
    expect(result.Status).toBe('done');
    expect(result.ModelName).toBe('gemini-helium');
    expect(executeGql).toHaveBeenCalledTimes(2);
    expect(executeGql.mock.calls[1][1]).not.toHaveProperty('effortLevel');
  });

  it('returns structured error on malformed JSON or RunAIPrompt failure', async () => {
    const bridge = createBridge('active');
    const badJson = await RunDesktopControlGoal({
      Goal: 'Click OK',
      Bridge: bridge,
      Provider: {
        ExecuteGQL: vi.fn().mockResolvedValueOnce({
          RunAIPrompt: { success: true, modelName: 'Gemini Helium', output: 'not-json-at-all' },
        }),
      },
    });
    expect(badJson.Success).toBe(false);
    expect(badJson.Status).toBe('error');
    expect(badJson.Summary).toContain('Unparseable planner output');

    const failedRun = await RunDesktopControlGoal({
      Goal: 'Click OK',
      Bridge: bridge,
      Provider: {
        ExecuteGQL: vi.fn().mockResolvedValueOnce({
          RunAIPrompt: { success: false, error: 'Rate limit exceeded' },
        }),
      },
    });
    expect(failedRun.Success).toBe(false);
    expect(failedRun.Status).toBe('error');
    expect(failedRun.Summary).toBe('Rate limit exceeded');
  });

  it('blocks window-hiding shortcuts like command+h and records them in step history', async () => {
    const bridge = createBridge('active');
    const executeGql = vi
      .fn()
      .mockResolvedValueOnce({
        RunAIPrompt: {
          success: true,
          modelName: 'Gemini 3.5 Flash-Lite',
          parsedResult: JSON.stringify({
            action: 'key_press',
            key: 'h',
            modifiers: ['command'],
            summary: 'Hide window.',
          }),
        },
      })
      .mockResolvedValueOnce({
        RunAIPrompt: {
          success: true,
          modelName: 'Gemini 3.5 Flash-Lite',
          parsedResult: JSON.stringify({
            action: 'needs_user',
            summary: 'Could not find Displays window.',
          }),
        },
      });
    const provider: DesktopGoalPromptProvider = { ExecuteGQL: executeGql };

    const result = await RunDesktopControlGoal({
      Goal: 'Open Displays',
      Bridge: bridge,
      Provider: provider,
      MaxSteps: 4,
    });

    expect(result.Success).toBe(false);
    expect(result.Status).toBe('needs_user');
    expect(result.Steps[0]).toContain('blocked (key_press(command+h))');
    expect(bridge.ExecuteAction).not.toHaveBeenCalledWith(expect.objectContaining({ Kind: 'keyPress' }));
  });

  it('stops looping on repeated identical clicks, executes drag, and treats completion summaries as done', async () => {
    const bridge = createBridge('active');
    const executeGql = vi.fn().mockResolvedValue({
      RunAIPrompt: {
        success: true,
        modelName: 'Gemini Helium',
        parsedResult: JSON.stringify({
          action: 'click',
          x: 353,
          y: 420,
          summary: 'Click the leftmost option under Resolution.',
        }),
      },
    });
    const provider: DesktopGoalPromptProvider = { ExecuteGQL: executeGql };

    const repeated = await RunDesktopControlGoal({
      Goal: 'Select Larger Text',
      Bridge: bridge,
      Provider: provider,
      MaxSteps: 8,
    });

    expect(repeated.Success).toBe(false);
    expect(repeated.Status).toBe('needs_user');
    expect(repeated.StepsExecuted).toBe(2);
    expect(repeated.Summary).toContain('Stopped after repeating click(353,420)');

    executeGql
      .mockResolvedValueOnce({
        RunAIPrompt: {
          success: true,
          modelName: 'Gemini Helium',
          parsedResult: JSON.stringify({
            action: 'drag',
            x: 500,
            y: 100,
            endX: 250,
            endY: 100,
            summary: 'Move window to the left side.',
          }),
        },
      })
      .mockResolvedValueOnce({
        RunAIPrompt: {
          success: true,
          modelName: 'Gemini Helium',
          parsedResult: JSON.stringify({
            action: 'done',
            summary: 'Window moved left.',
          }),
        },
      });
    const dragged = await RunDesktopControlGoal({
      Goal: 'Move window left',
      Bridge: bridge,
      Provider: provider,
      MaxSteps: 4,
    });
    expect(dragged.Success).toBe(true);
    expect(bridge.ExecuteAction).toHaveBeenCalledWith({
      Kind: 'drag',
      FromX: 720,
      FromY: 90,
      ToX: 360,
      ToY: 90,
      CoordinateSpace: 'shared-display',
    });

    executeGql.mockResolvedValue({
      RunAIPrompt: {
        success: true,
        modelName: 'Gemini Helium',
        parsedResult: JSON.stringify({
          action: 'click',
          x: 353,
          y: 420,
          summary: 'The leftmost resolution option is selected. The task is complete.',
        }),
      },
    });
    // Phase 0A (G3): completion prose on an action MUST NOT bypass execution or report early success
    const notEarlyDone = await RunDesktopControlGoal({
      Goal: 'Select Larger Text',
      Bridge: bridge,
      Provider: provider,
      MaxSteps: 1,
    });
    expect(notEarlyDone.Success).toBe(false);
    expect(notEarlyDone.Status).not.toBe('done');
  });

  it('aborts cleanly before executing when Signal is aborted', async () => {
    const bridge = createBridge('active');
    const controller = new AbortController();
    controller.abort();
    const executeGql = vi.fn();

    const result = await RunDesktopControlGoal({
      Goal: 'Open Displays',
      Bridge: bridge,
      Provider: { ExecuteGQL: executeGql },
      Signal: controller.signal,
    });

    expect(result.Success).toBe(false);
    expect(result.Status).toBe('stopped');
    expect(executeGql).not.toHaveBeenCalled();
  });

  it('stops cleanly without capturing or calling the LLM when the lease is paused', async () => {
    const bridge = createBridge('paused');
    const executeGql = vi.fn();
    const provider: DesktopGoalPromptProvider = { ExecuteGQL: executeGql };

    const result = await RunDesktopControlGoal({
      Goal: 'Open Displays',
      Bridge: bridge,
      Provider: provider,
    });

    expect(result.Success).toBe(false);
    expect(result.Status).toBe('stopped');
    expect(executeGql).not.toHaveBeenCalled();
    expect(bridge.ExecuteAction).not.toHaveBeenCalled();
  });

  it('runs past 16 steps when MaxSteps is omitted, keeps 12 recent history items, and finishes on done', async () => {
    vi.useFakeTimers();
    try {
      const bridge = createBridge('active');
      let callIndex = 0;
      const executeGql = vi.fn(async (_query: string, _variables?: Record<string, unknown>) => {
        callIndex += 1;
        if (callIndex === 19) {
          return {
            RunAIPrompt: {
              success: true,
              modelName: 'Gemini Helium',
              parsedResult: JSON.stringify({ action: 'done', summary: 'Completed on step 19.' }),
            },
          };
        }
        return {
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini Helium',
            parsedResult: JSON.stringify({
              action: 'click',
              x: 100 + callIndex * 10,
              y: 200 + callIndex * 10,
              summary: `Navigate step ${callIndex}.`,
            }),
          },
        };
      });
      const provider: DesktopGoalPromptProvider = {
        ExecuteGQL: <T>(query: string, variables?: Record<string, unknown>) =>
          executeGql(query, variables) as Promise<T>,
      };

      const promise = RunDesktopControlGoal({
        Goal: 'Open Displays and select Larger Text',
        Bridge: bridge,
        Provider: provider,
      });
      await vi.runAllTimersAsync();
      const result = await promise;

      expect(result.Success).toBe(true);
      expect(result.Status).toBe('done');
      expect(result.StepsExecuted).toBe(18);
      expect(executeGql).toHaveBeenCalledTimes(19);

      // Final call sees at most the 12 most recent executed steps (Steps 7..18)
      const lastVars = executeGql.mock.calls[18][1];
      const lastMessages = JSON.parse(String(lastVars?.['messages'])) as Array<{
        content: Array<{ text?: string; content: string }>;
      }>;
      const lastPromptText = lastMessages[0].content[0].content;
      expect(lastPromptText).toContain('Step 18:');
      expect(lastPromptText).toContain('Step 7:');
      expect(lastPromptText).not.toContain('Step 6:');
    } finally {
      vi.useRealTimers();
    }
  });

  it('enforces explicit MaxSteps and advises re-invoking run_goal on max_steps', async () => {
    vi.useFakeTimers();
    try {
      const bridge = createBridge('active');
      let callIndex = 0;
      const executeGql = vi.fn(async (_query: string, _variables?: Record<string, unknown>) => {
        callIndex += 1;
        return {
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini Helium',
            parsedResult: JSON.stringify({
              action: 'click',
              x: 100 + callIndex * 20,
              y: 200 + callIndex * 15,
              summary: `Navigate step ${callIndex}.`,
            }),
          },
        };
      });
      const provider: DesktopGoalPromptProvider = {
        ExecuteGQL: <T>(query: string, variables?: Record<string, unknown>) =>
          executeGql(query, variables) as Promise<T>,
      };

      const promise = RunDesktopControlGoal({
        Goal: 'Open Displays',
        Bridge: bridge,
        Provider: provider,
        MaxSteps: 3,
      });
      await vi.runAllTimersAsync();
      const result = await promise;

      expect(result.Success).toBe(false);
      expect(result.Status).toBe('max_steps');
      expect(result.StepsExecuted).toBe(3);
      expect(result.Summary).toContain('Reached step limit (3)');
      expect(result.Summary).toContain('run_goal again');
    } finally {
      vi.useRealTimers();
    }
  });

  it('executes deterministic micro-batches in one LLM call and stops immediately if lease pauses mid-batch', async () => {
    vi.useFakeTimers();
    try {
      let leaseStatus: 'active' | 'paused' = 'active';
      const executed: Array<Record<string, unknown>> = [];
      const bridge: DesktopGoalBridge = {
        GetState: vi.fn(async () => ({
          ActiveLease: { Status: leaseStatus },
          SharedDisplayBounds: { X: 0, Y: 0, Width: 1440, Height: 900 },
        })),
        ExecuteAction: vi.fn(async (payload: Record<string, unknown>) => {
          if (payload['Kind'] === 'snapshot') {
            return {
              Allowed: true,
              Executed: true,
              ScreenshotBase64: 'AAAA',
              SharedDisplayBounds: { X: 0, Y: 0, Width: 1440, Height: 900 },
            };
          }
          if (payload['Kind'] === 'getActiveWindowInfo') {
            return { Allowed: true, Executed: true, ActiveWindow: { AppName: 'Finder' } };
          }
          if (payload['Kind'] === 'getAccessibilityTree') {
            return { Allowed: true, Executed: true, AccessibilityTree: null };
          }
          executed.push(payload);
          return { Allowed: true, Executed: true };
        }),
      };

      const executeGql = vi
        .fn()
        .mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini Helium',
            output: JSON.stringify({
              actions: [
                { action: 'key_press', key: 'space', modifiers: ['command'] },
                { action: 'wait', ms: 250 },
                { action: 'type_text', text: 'System Settings' },
                { action: 'wait', ms: 200 },
                { action: 'key_press', key: 'Return' },
              ],
              summary: 'Launch System Settings via Spotlight.',
            }),
          },
        })
        .mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini Helium',
            output: JSON.stringify({ action: 'done', summary: 'Launched.' }),
          },
        });

      const batchPromise = RunDesktopControlGoal({
        Goal: 'Open System Settings',
        Bridge: bridge,
        Provider: { ExecuteGQL: executeGql },
      });
      await vi.runAllTimersAsync();
      const batchResult = await batchPromise;

      expect(batchResult.Success).toBe(true);
      expect(batchResult.StepsExecuted).toBe(3);
      expect(executeGql).toHaveBeenCalledTimes(2);
      expect(executed).toEqual([
        { Kind: 'keyPress', Key: 'space', Modifiers: ['command'] },
        { Kind: 'typeText', Text: 'System Settings' },
        { Kind: 'keyPress', Key: 'Return' },
      ]);

      // Mid-batch human mouse takeover pauses lease after first action
      executed.length = 0;
      const pauseBridge: DesktopGoalBridge = {
        GetState: vi.fn(async () => ({
          ActiveLease: { Status: leaseStatus },
          SharedDisplayBounds: { X: 0, Y: 0, Width: 1440, Height: 900 },
        })),
        ExecuteAction: vi.fn(async (payload: Record<string, unknown>) => {
          if (payload['Kind'] === 'snapshot') {
            return { Allowed: true, Executed: true, ScreenshotBase64: 'AAAA', SharedDisplayBounds: { X: 0, Y: 0, Width: 1440, Height: 900 } };
          }
          if (payload['Kind'] === 'getActiveWindowInfo') {
            return { Allowed: true, Executed: true, ActiveWindow: { AppName: 'Finder' } };
          }
          if (payload['Kind'] === 'getAccessibilityTree') {
            return { Allowed: true, Executed: true, AccessibilityTree: null };
          }
          executed.push(payload);
          leaseStatus = 'paused';
          return { Allowed: true, Executed: true };
        }),
      };
      const pausedPromise = RunDesktopControlGoal({
        Goal: 'Open System Settings',
        Bridge: pauseBridge,
        Provider: {
          ExecuteGQL: vi.fn().mockResolvedValueOnce({
            RunAIPrompt: {
              success: true,
              modelName: 'Gemini Helium',
              output: JSON.stringify({
                actions: [
                  { action: 'key_press', key: 'space', modifiers: ['command'] },
                  { action: 'type_text', text: 'System Settings' },
                ],
                summary: 'Spotlight launch.',
              }),
            },
          }),
        },
      });
      await vi.runAllTimersAsync();
      const pausedResult = await pausedPromise;
      expect(pausedResult.Success).toBe(false);
      expect(pausedResult.Status).toBe('stopped');
      expect(pausedResult.StepsExecuted).toBe(1);
      expect(executed).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('auto-escalates near-duplicate click attempts from default model to Gemini Helium at minimal effort with a target hint', async () => {
    vi.useFakeTimers();
    try {
      aiEngineState.Models = [
        { ID: 'model-helium', Name: 'Gemini Helium', APIName: 'gemini-helium', IsActive: true },
      ];
      const bridge = createBridge('active');
      const executeGql = vi
        .fn()
        // Round 1 (Flash-Lite default): click (720, 808)
        .mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini 3.5 Flash-Lite',
            parsedResult: JSON.stringify({ action: 'click', x: 720, y: 808, summary: 'Click Displays tile.' }),
          },
        })
        // Round 2 (Flash-Lite default): tries clicking nearly the same spot (726, 812) -> escalated!
        .mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini 3.5 Flash-Lite',
            parsedResult: JSON.stringify({ action: 'click', x: 726, y: 812, summary: 'Retry Displays tile.' }),
          },
        })
        // Round 3 (Gemini Helium low): inspects hint and finishes
        .mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini Helium',
            parsedResult: JSON.stringify({ action: 'done', summary: 'Selected Larger Text.' }),
          },
        });

      const promise = RunDesktopControlGoal({
        Goal: 'Select Larger Text',
        Bridge: bridge,
        Provider: { ExecuteGQL: executeGql },
      });
      await vi.runAllTimersAsync();
      const result = await promise;

      expect(result.Success).toBe(true);
      expect(result.ModelName).toBe('Gemini Helium');
      expect(executeGql).toHaveBeenCalledTimes(3);

      const thirdVars = executeGql.mock.calls[2][1] as Record<string, unknown>;
      expect(thirdVars['overrideModelId']).toBe('model-helium');
      expect(thirdVars['effortLevel']).toBe('minimal');
      const thirdMessages = JSON.parse(thirdVars['messages'] as string) as Array<{
        content: Array<{ content: string }>;
      }>;
      expect(thirdMessages[0].content[0].content).toContain('Previous click at (720,808) had no visible effect');
    } finally {
      vi.useRealTimers();
    }
  });

  it('forwards optional VisualGuidance into the vision planner prompt as high-priority corrective context', async () => {
    const bridge = createBridge('active');
    const executeGql = vi.fn().mockResolvedValueOnce({
      RunAIPrompt: {
        success: true,
        modelName: 'Gemini 3.5 Flash-Lite',
        output: JSON.stringify({ action: 'done', summary: 'Selected Larger Text.' }),
      },
    });
    const guidance = 'Displays is open, but clicks landed too far right — Larger Text is the leftmost preview icon.';
    const result = await RunDesktopControlGoal({
      Goal: 'Select Larger Text',
      VisualGuidance: guidance,
      Bridge: bridge,
      Provider: { ExecuteGQL: executeGql },
    });
    expect(result.Success).toBe(true);
    const messages = JSON.parse((executeGql.mock.calls[0][1] as Record<string, unknown>)['messages'] as string) as Array<{
      content: Array<{ content: string }>;
    }>;
    expect(messages[0].content[0].content).toContain(`Visual guidance from live observer (high priority): ${guidance}`);
  });

  it('aborts promptly mid-micro-batch and during wait without executing subsequent clicks or keystrokes', async () => {
    const controller = new AbortController();
    const executedMutatingKinds: string[] = [];
    const bridge = createBridge('active');
    const origExecute = bridge.ExecuteAction;
    bridge.ExecuteAction = vi.fn(async (payload: Record<string, unknown>) => {
      const kind = String(payload['Kind'] ?? '');
      if (kind !== 'snapshot' && kind !== 'getActiveWindowInfo' && kind !== 'getAccessibilityTree') {
        executedMutatingKinds.push(kind);
        controller.abort();
      }
      return origExecute(payload);
    });

    const executeGql = vi.fn().mockResolvedValueOnce({
      RunAIPrompt: {
        success: true,
        modelName: 'Gemini 3.5 Flash-Lite',
        parsedResult: JSON.stringify({
          summary: 'Click then type',
          actions: [
            { action: 'click', x: 500, y: 500, summary: 'Focus search box' },
            { action: 'type_text', text: 'should never be typed', summary: 'Type query' },
          ],
        }),
      },
    });

    const result = await RunDesktopControlGoal({
      Goal: 'Search something',
      Bridge: bridge,
      Provider: { ExecuteGQL: executeGql },
      Signal: controller.signal,
    });

    expect(result.Success).toBe(false);
    expect(result.Status).toBe('stopped');
    expect(executedMutatingKinds).toEqual(['click']);
  });

  it('falls back to active window center (or display center) when scroll omits x/y', async () => {
    const executedScrolls: Array<Record<string, unknown>> = [];
    const bridge: DesktopGoalBridge = {
      GetState: vi.fn(async () => ({
        ActiveLease: { Status: 'active' },
        SharedDisplayBounds: { X: 1000, Y: 0, Width: 1440, Height: 900 },
      })),
      ExecuteAction: vi.fn(async (payload: Record<string, unknown>) => {
        if (payload['Kind'] === 'snapshot') {
          return {
            Allowed: true,
            Executed: true,
            ScreenshotBase64: 'AAAA',
            SharedDisplayBounds: { X: 1000, Y: 0, Width: 1440, Height: 900 },
          };
        }
        if (payload['Kind'] === 'getActiveWindowInfo') {
          return {
            Allowed: true,
            Executed: true,
            ActiveWindow: {
              AppName: 'System Settings',
              WindowTitle: 'Menu Bar',
              Bounds: { X: 1200, Y: 100, Width: 800, Height: 600 },
            },
          };
        }
        if (payload['Kind'] === 'scroll') {
          executedScrolls.push(payload);
        }
        return { Allowed: true, Executed: true, AuditId: 'audit-scroll' };
      }),
    };

    const executeGql = vi
      .fn()
      .mockResolvedValueOnce({
        RunAIPrompt: {
          success: true,
          modelName: 'Gemini Helium',
          parsedResult: JSON.stringify({ action: 'scroll', deltaY: -400, summary: 'Scroll down in Menu Bar pane.' }),
        },
      })
      .mockResolvedValueOnce({
        RunAIPrompt: {
          success: true,
          modelName: 'Gemini Helium',
          parsedResult: JSON.stringify({ action: 'done', summary: 'Scrolled.' }),
        },
      });

    const onStepExecuted = vi.fn();
    const result = await RunDesktopControlGoal({
      Goal: 'Scroll down in Menu Bar settings',
      Bridge: bridge,
      Provider: { ExecuteGQL: executeGql },
      OnStepExecuted: onStepExecuted,
    });

    expect(result.Success).toBe(true);
    expect(onStepExecuted).toHaveBeenCalledTimes(1);
    // Window [1200..2000, 100..700] inside display starting at X=1000 -> center is (600, 400) shared-display coords
    expect(executedScrolls[0]).toEqual({
      Kind: 'scroll',
      DeltaX: 0,
      DeltaY: -400,
      CoordinateSpace: 'shared-display',
      X: 600,
      Y: 400,
    });
    expect(result.Steps[0]).toContain('scroll(deltaY=-400, at=(600,400))');
  });

  it('adds a corrective hint and blocks immediate done after a zero-diff scroll', async () => {
    vi.useFakeTimers();
    try {
      const staticLuma = new Uint8Array(128 * 128).fill(100);
      const bridge = createBridge('active');
      const executeGql = vi
        .fn()
        // Round 1: scroll produces identical frame (zero diff)
        .mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini Helium',
            parsedResult: JSON.stringify({ action: 'scroll', x: 700, y: 500, deltaY: -400, summary: 'Scroll down.' }),
          },
        })
        // Round 2: planner tries to immediately declare done -> blocked by zero-diff guard!
        .mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini Helium',
            parsedResult: JSON.stringify({ action: 'done', summary: 'Already scrolled.' }),
          },
        })
        // Round 3: after re-inspecting, planner confirms done
        .mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini Helium',
            parsedResult: JSON.stringify({ action: 'done', summary: 'Verified at bottom.' }),
          },
        });

      const promise = RunDesktopControlGoal({
        Goal: 'Scroll down',
        Bridge: bridge,
        Provider: { ExecuteGQL: executeGql },
        FrameProcessor: {
          PrepareFrame: vi.fn(async (raw: string) => ({
            Base64: raw,
            MimeType: 'image/png',
            Width: 1440,
            Height: 900,
            NaturalWidth: 1440,
            NaturalHeight: 900,
            LumaSample: { Width: 128, Height: 128, Pixels: staticLuma },
          })),
          RenderZoomCrop: vi.fn(async () => null),
        },
      });
      await vi.runAllTimersAsync();
      const result = await promise;

      expect(result.Success).toBe(true);
      expect(executeGql).toHaveBeenCalledTimes(3);
      const round2Messages = JSON.parse(String((executeGql.mock.calls[1][1] as Record<string, unknown>)['messages'])) as Array<{
        content: Array<{ content: string }>;
      }>;
      expect(round2Messages[0].content[0].content).toContain('Scroll at (700,500) produced zero visual change');
      const round3Messages = JSON.parse(String((executeGql.mock.calls[2][1] as Record<string, unknown>)['messages'])) as Array<{
        content: Array<{ content: string }>;
      }>;
      expect(round3Messages[0].content[0].content).toContain('Cannot mark done immediately after an unverified zero-diff scroll');
    } finally {
      vi.useRealTimers();
    }
  });

  it('auto-relocates an off-display active window onto SharedDisplayBounds and re-snapshots without looping', async () => {
    vi.useFakeTimers();
    try {
      const actionsSeen: string[] = [];
      let windowRelocated = false;
      const bridge: DesktopGoalBridge = {
        GetState: vi.fn(async () => ({
          ActiveLease: { Status: 'active' },
          SharedDisplayBounds: { X: 1440, Y: 0, Width: 1920, Height: 1080 },
        })),
        ExecuteAction: vi.fn(async (payload: Record<string, unknown>) => {
          const kind = String(payload['Kind'] ?? '');
          actionsSeen.push(kind);
          if (kind === 'snapshot') {
            return {
              Allowed: true,
              Executed: true,
              ScreenshotBase64: windowRelocated ? 'AFTER' : 'BEFORE',
              SharedDisplayBounds: { X: 1440, Y: 0, Width: 1920, Height: 1080 },
            };
          }
          if (kind === 'getActiveWindowInfo') {
            return {
              Allowed: true,
              Executed: true,
              ActiveWindow: {
                AppName: 'System Settings',
                WindowTitle: 'Desktop & Dock',
                Bounds: windowRelocated
                  ? { X: 2050, Y: 240, Width: 700, Height: 600 }
                  : { X: 100, Y: 100, Width: 700, Height: 600 },
              },
            };
          }
          if (kind === 'moveActiveWindowToDisplay') {
            windowRelocated = true;
            return { Allowed: true, Executed: true, WindowMoved: true };
          }
          return { Allowed: true, Executed: true };
        }),
      };

      const executeGql = vi.fn().mockResolvedValueOnce({
        RunAIPrompt: {
          success: true,
          modelName: 'Gemini Helium',
          parsedResult: JSON.stringify({ action: 'done', summary: 'Window is visible now.' }),
        },
      });

      const promise = RunDesktopControlGoal({
        Goal: 'Check System Settings',
        Bridge: bridge,
        Provider: { ExecuteGQL: executeGql },
      });
      await vi.runAllTimersAsync();
      const result = await promise;

      expect(result.Success).toBe(true);
      expect(actionsSeen.filter((k) => k === 'moveActiveWindowToDisplay')).toHaveLength(1);
      expect(result.Steps.some((s) => s.includes('Auto-moved "System Settings" onto the shared display.'))).toBe(true);
      const msgs = JSON.parse(String((executeGql.mock.calls[0][1] as Record<string, unknown>)['messages'])) as Array<{
        content: Array<{ content: string }>;
      }>;
      expect(msgs[0].content[1].content).toContain('AFTER');
    } finally {
      vi.useRealTimers();
    }
  });

  it('triggers 1:1 zoom-crop recovery when a drag produces near-zero visual change and forwards set_element_value actions', async () => {
    vi.useFakeTimers();
    try {
      const staticLuma = new Uint8Array(128 * 128).fill(80);
      const renderZoomCrop = vi.fn(async (_raw: string, crop: { LogicalWidth: number; LogicalHeight: number }) => ({
        Base64: 'ZOOMED',
        MimeType: 'image/jpeg',
        Crop: crop as never,
      }));
      const executedPayloads: Array<Record<string, unknown>> = [];
      const bridge = createBridge('active');
      const origExec = bridge.ExecuteAction;
      bridge.ExecuteAction = vi.fn(async (payload: Record<string, unknown>) => {
        if (payload['Kind'] === 'drag' || payload['Kind'] === 'setElementValue') {
          executedPayloads.push(payload);
        }
        return origExec(payload);
      });

      const executeGql = vi
        .fn()
        // Round 1: drag misses the slider track (zero visual change)
        .mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini Helium',
            parsedResult: JSON.stringify({
              action: 'drag',
              x: 400,
              y: 292,
              endX: 350,
              endY: 292,
              summary: 'Try dragging Size slider left.',
            }),
          },
        })
        // Round 2: in zoom-crop mode, planner switches to set_element_value
        .mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini Helium',
            parsedResult: JSON.stringify({
              action: 'set_element_value',
              role: 'AXSlider',
              name: 'Size',
              value: 0.3,
              normalized: true,
              summary: 'Set Size slider directly to 30%.',
            }),
          },
        })
        // Round 3: done
        .mockResolvedValueOnce({
          RunAIPrompt: {
            success: true,
            modelName: 'Gemini Helium',
            parsedResult: JSON.stringify({ action: 'done', summary: 'Updated Size slider.' }),
          },
        });

      const promise = RunDesktopControlGoal({
        Goal: 'Make the Dock smaller',
        Bridge: bridge,
        Provider: { ExecuteGQL: executeGql },
        FrameProcessor: {
          PrepareFrame: vi.fn(async (raw: string) => ({
            Base64: raw,
            MimeType: 'image/png',
            Width: 1440,
            Height: 900,
            NaturalWidth: 1440,
            NaturalHeight: 900,
            LumaSample: { Width: 128, Height: 128, Pixels: staticLuma },
          })),
          RenderZoomCrop: renderZoomCrop,
        },
      });
      await vi.runAllTimersAsync();
      const result = await promise;

      expect(result.Success).toBe(true);
      expect(renderZoomCrop).toHaveBeenCalledTimes(1);
      expect(executedPayloads[0]?.['Kind']).toBe('drag');
      expect(executedPayloads[1]).toEqual({
        Kind: 'setElementValue',
        Role: 'AXSlider',
        Name: 'Size',
        Value: 0.3,
        Normalized: true,
      });
      const round2Messages = JSON.parse(String((executeGql.mock.calls[1][1] as Record<string, unknown>)['messages'])) as Array<{
        content: Array<{ content: string }>;
      }>;
      expect(round2Messages[0].content[0].content).toContain('ZOOMED 1:1 DETAIL VIEW');
      expect(round2Messages[0].content[0].content).toContain('produced near-zero visual change');
      expect(round2Messages[0].content[0].content).toContain('set_element_value');
    } finally {
      vi.useRealTimers();
    }
  });
});
