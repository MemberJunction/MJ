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
            x: 120,
            y: 260,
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
    expect(firstVars['preferredModels']).toEqual(['Gemini 3.5 Flash-Lite', 'Gemini 4 Hydrogen']);
    expect(firstVars['responseFormat']).toBe('JSON');
    expect(bridge.ExecuteAction).toHaveBeenCalledWith({
      Kind: 'click',
      X: 120,
      Y: 260,
      CoordinateSpace: 'shared-display',
    });
    expect(JSON.stringify(result)).not.toContain('AAAA');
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
