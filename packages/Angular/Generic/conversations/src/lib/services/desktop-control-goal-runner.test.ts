import { describe, expect, it, vi } from 'vitest';
import {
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

describe('RunDesktopControlGoal', () => {
  it('captures one screenshot per step, uses Gemini 4 Hydrogen by default, executes on shared-display, and stops on done', async () => {
    const bridge = createBridge('active');
    const executeGql = vi
      .fn()
      .mockResolvedValueOnce({
        ExecuteSimplePrompt: {
          success: true,
          modelName: 'Gemini 4 Hydrogen',
          resultObject: JSON.stringify({
            action: 'click',
            x: 500,
            y: 250,
            summary: 'Open Displays pane in System Settings.',
          }),
        },
      })
      .mockResolvedValueOnce({
        ExecuteSimplePrompt: {
          success: true,
          modelName: 'Gemini 4 Hydrogen',
          resultObject: JSON.stringify({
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
    expect(result.ModelName).toBe('Gemini 4 Hydrogen');
    expect(executeGql).toHaveBeenCalledTimes(2);
    const firstVars = executeGql.mock.calls[0][1] as Record<string, unknown>;
    expect(firstVars['preferredModels']).toEqual(['Gemini Helium', 'Gemini 3.5 Flash-Lite', 'Gemini 4 Hydrogen']);
    expect(firstVars['effortLevel']).toBe('low');
    expect(firstVars['responseFormat']).toBe('JSON');
    expect(bridge.ExecuteAction).toHaveBeenCalledWith({
      Kind: 'click',
      X: 720,
      Y: 225,
      CoordinateSpace: 'shared-display',
    });
    expect(result.Steps[0]).toContain('click(500,250)->(720,225)');
    expect(JSON.stringify(result)).not.toContain('AAAA');
  });

  it('blocks window-hiding shortcuts like command+h and records them in step history', async () => {
    const bridge = createBridge('active');
    const executeGql = vi
      .fn()
      .mockResolvedValueOnce({
        ExecuteSimplePrompt: {
          success: true,
          modelName: 'Gemini 3.5 Flash-Lite',
          resultObject: JSON.stringify({
            action: 'key_press',
            key: 'h',
            modifiers: ['command'],
            summary: 'Hide window.',
          }),
        },
      })
      .mockResolvedValueOnce({
        ExecuteSimplePrompt: {
          success: true,
          modelName: 'Gemini 3.5 Flash-Lite',
          resultObject: JSON.stringify({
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

  it('stops looping on repeated identical clicks and treats completion summaries as done', async () => {
    const bridge = createBridge('active');
    const executeGql = vi
      .fn()
      .mockResolvedValue({
        ExecuteSimplePrompt: {
          success: true,
          modelName: 'Gemini Helium',
          resultObject: JSON.stringify({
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

    executeGql.mockResolvedValueOnce({
      ExecuteSimplePrompt: {
        success: true,
        modelName: 'Gemini Helium',
        resultObject: JSON.stringify({
          action: 'drag',
          x: 500,
          y: 100,
          endX: 250,
          endY: 100,
          summary: 'Move window to the left side.',
        }),
      },
    }).mockResolvedValueOnce({
      ExecuteSimplePrompt: {
        success: true,
        modelName: 'Gemini Helium',
        resultObject: JSON.stringify({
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

    executeGql.mockResolvedValueOnce({
      ExecuteSimplePrompt: {
        success: true,
        modelName: 'Gemini Helium',
        resultObject: JSON.stringify({
          action: 'click',
          x: 353,
          y: 420,
          summary: 'The leftmost resolution option is selected. The task is complete.',
        }),
      },
    });
    const doneInferred = await RunDesktopControlGoal({
      Goal: 'Select Larger Text',
      Bridge: bridge,
      Provider: provider,
      MaxSteps: 4,
    });
    expect(doneInferred.Success).toBe(true);
    expect(doneInferred.Status).toBe('done');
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
});
