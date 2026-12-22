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
    expect(firstVars['effortLevel']).toBe('low');
    expect(firstVars['responseFormat']).toBe('JSON');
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

  it('terminates promptly when Signal aborts during step execution without starting a subsequent step', async () => {
    const controller = new AbortController();
    const mutatingKinds: string[] = [];
    const bridge = createBridge('active');
    const origExecute = bridge.ExecuteAction;
    bridge.ExecuteAction = vi.fn(async (payload: Record<string, unknown>) => {
      const kind = String(payload['Kind'] ?? '');
      if (kind !== 'snapshot' && kind !== 'getActiveWindowInfo') {
        mutatingKinds.push(kind);
        controller.abort();
      }
      return origExecute(payload);
    });
    const executeGql = vi.fn().mockResolvedValue({
      RunAIPrompt: {
        success: true,
        modelName: 'Gemini 3.5 Flash-Lite',
        parsedResult: JSON.stringify({ action: 'click', x: 500, y: 500, summary: 'Click target' }),
      },
    });

    const result = await RunDesktopControlGoal({
      Goal: 'Multi-step goal',
      Bridge: bridge,
      Provider: { ExecuteGQL: executeGql },
      Signal: controller.signal,
      MaxSteps: 5,
    });

    expect(result.Success).toBe(false);
    expect(result.Status).toBe('stopped');
    expect(mutatingKinds).toEqual(['click']);
    expect(executeGql).toHaveBeenCalledTimes(1);
  });
});
