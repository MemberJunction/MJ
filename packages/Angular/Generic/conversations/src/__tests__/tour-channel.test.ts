import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseRealtimeChannelClient, type RealtimeChannelContext } from '@memberjunction/realtime-runtime';
import {
  LoadTourChannel,
  RegisterTourRealtimeBridge,
  TourChannel,
  type TourChannelBridgeEvent,
  type TourRealtimeBridge,
} from '../lib/components/realtime/channels/tour-channel';

LoadTourChannel();

function createChannelContext(spoken: string[]): RealtimeChannelContext {
  return {
    AgentName: 'Sage',
    Provider: null,
    SendContextNote: () => undefined,
    RequestSpokenResponse: (instructions: string) => {
      spoken.push(instructions);
    },
    RequestSave: () => undefined,
    SetFocusMode: () => undefined,
    SaveAsArtifact: async () => null,
    AgentSessionID: null,
    ExecuteServerAction: async () => null,
  };
}

describe('TourChannel (headless Guided Tour realtime channel)', () => {
  let listeners: Array<(evt: TourChannelBridgeEvent) => void> = [];

  beforeEach(() => {
    listeners = [];
    const bridge: TourRealtimeBridge = {
      GetActiveStep: () => ({
        TourKey: 'core.welcome',
        TourName: 'Welcome to MemberJunction',
        StepKey: 'app-switcher',
        StepTitle: 'Switch between applications',
        StepIndex: 1,
        StepCount: 5,
        Mode: 'Guide',
        DirectorType: 'Voice',
        VoiceScript: 'Click the application switcher in the top left.',
      }),
      GetVisibleAnchors: () => [
        {
          AnchorKey: 'core.shell.app-switcher',
          Strategy: 'Registered',
          AccessibleName: 'Application switcher',
          Role: 'button',
        },
      ],
      Highlight: async (anchorKey: string, _caption?: string, _durationMs?: number) =>
        anchorKey === 'core.shell.app-switcher'
          ? { Success: true }
          : { Success: false, ErrorMessage: 'Anchor not visible.' },
      GoToStep: async (stepKey: string) =>
        stepKey === 'omnibar'
          ? { Success: true }
          : { Success: false, ErrorMessage: 'Not an authored outgoing step.' },
      PrepareStep: async () => ({ Success: true }),
      SelectChoice: async (choiceKey: string) =>
        choiceKey === 'explore-dashboards'
          ? { Success: true }
          : { Success: false, ErrorMessage: 'Unknown choiceKey.' },
      AdvanceStep: async () => ({ Success: true }),
      GoBack: async () => ({ Success: true }),
      DemonstrateStep: async (confirmedMutation?: boolean) =>
        confirmedMutation
          ? { Success: true }
          : {
              Success: false,
              RequiresConfirmation: true,
              ConfirmationPrompt: 'Confirm creating a sample record?',
            },
      SubscribeEvents: (listener) => {
        listeners.push(listener);
        return () => {
          listeners = listeners.filter((l) => l !== listener);
        };
      },
    };
    RegisterTourRealtimeBridge(bridge);
  });

  afterEach(() => {
    RegisterTourRealtimeBridge(null);
  });

  it('registers TourChannel in MJGlobal ClassFactory under BaseRealtimeChannelClient', () => {
    const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseRealtimeChannelClient>(
      BaseRealtimeChannelClient,
      'TourChannel',
    );
    expect(instance).toBeInstanceOf(TourChannel);
    expect(instance?.ChannelName).toBe('Tour');
    expect(instance?.GetDescriptor().DisplayPolicy).toBe('headless');
  });

  it('exposes activeStep and visibleAnchors state and routes highlight / goToStep / prepareStep verbs', async () => {
    const spoken: string[] = [];
    const channel = new TourChannel();
    channel.Initialize(createChannelContext(spoken));

    const state = channel.GetState();
    expect(state['activeStep']).toMatchObject({
      TourKey: 'core.welcome',
      StepKey: 'app-switcher',
      DirectorType: 'Voice',
    });
    expect(state['visibleAnchors']).toEqual([
      {
        AnchorKey: 'core.shell.app-switcher',
        Strategy: 'Registered',
        AccessibleName: 'Application switcher',
        Role: 'button',
      },
    ]);

    const okHighlight = await channel.ApplyVerb('highlight', { anchorKey: 'core.shell.app-switcher' }, 'agent');
    expect(okHighlight.Success).toBe(true);

    const badHighlight = await channel.ApplyVerb('highlight', { anchorKey: 'missing.anchor' }, 'agent');
    expect(badHighlight.Success).toBe(false);
    expect(badHighlight.ErrorCode).toBe('anchor_not_visible');

    const moved = await channel.ApplyVerb('goToStep', { stepKey: 'omnibar' }, 'agent');
    expect(moved.Success).toBe(true);

    const prepared = await channel.ApplyVerb('prepareStep', { consentGranted: true }, 'agent');
    expect(prepared.Success).toBe(true);

    expect(spoken.length).toBe(1);
    expect(spoken[0]).toContain('Click the application switcher in the top left.');

    // step_completed alone does NOT fire a colliding spoken prompt; it folds into the subsequent step_entered
    listeners.forEach((l) =>
      l({
        Kind: 'step_completed',
        TourKey: 'core.welcome',
        StepKey: 'app-switcher',
        StepTitle: 'Switch between applications',
      }),
    );
    expect(spoken.length).toBe(1);

    listeners.forEach((l) =>
      l({
        Kind: 'step_entered',
        TourKey: 'core.welcome',
        StepKey: 'omnibar',
        StepTitle: 'Open Command Palette',
        GuideNotes: 'Show Ctrl+K shortcut.',
      }),
    );
    expect(spoken.length).toBe(2);
    expect(spoken[1]).toContain('Switch between applications');
    expect(spoken[1]).toContain('Open Command Palette');

    // Duplicate step_entered for the same StepKey is deduplicated
    listeners.forEach((l) =>
      l({
        Kind: 'step_entered',
        TourKey: 'core.welcome',
        StepKey: 'omnibar',
        StepTitle: 'Open Command Palette',
      }),
    );
    expect(spoken.length).toBe(2);

    // tour_ended with Completed fires one brief wrap-up prompt
    listeners.forEach((l) =>
      l({
        Kind: 'tour_ended',
        TourKey: 'core.welcome',
        Outcome: 'Completed',
      }),
    );
    expect(spoken.length).toBe(3);

    channel.Dispose();
  });

  it('exposes Sage voice-guide instructions without co-pilot terminology and includes all tour-driving verbs', () => {
    const channel = new TourChannel();
    const descriptor = channel.GetDescriptor();
    expect(descriptor.Instructions).toContain('Sage');
    expect(descriptor.Instructions.toLowerCase()).not.toContain('co-pilot');
    expect(descriptor.Instructions.toLowerCase()).not.toContain('copilot');

    const verbNames = descriptor.Verbs.map((v) => v.Name);
    expect(verbNames).toEqual(
      expect.arrayContaining(['highlight', 'goToStep', 'prepareStep', 'selectChoice', 'advanceStep', 'goBack', 'demonstrateStep']),
    );
  });

  it('routes selectChoice, advanceStep, goBack, and demonstrateStep through TourRealtimeBridge', async () => {
    const spoken: string[] = [];
    const channel = new TourChannel();
    channel.Initialize(createChannelContext(spoken));

    const timedHighlight = await channel.ApplyVerb(
      'highlight',
      { anchorKey: 'core.shell.app-switcher', caption: 'Open switcher', durationMs: 4000 },
      'agent',
    );
    expect(timedHighlight.Success).toBe(true);

    const okChoice = await channel.ApplyVerb('selectChoice', { choiceKey: 'explore-dashboards' }, 'agent');
    expect(okChoice.Success).toBe(true);
    expect(okChoice.Result).toMatchObject({ selectedChoiceKey: 'explore-dashboards' });

    const missingChoice = await channel.ApplyVerb('selectChoice', {}, 'agent');
    expect(missingChoice.Success).toBe(false);
    expect(missingChoice.ErrorCode).toBe('invalid_params');

    const badChoice = await channel.ApplyVerb('selectChoice', { choiceKey: 'nope' }, 'agent');
    expect(badChoice.Success).toBe(false);
    expect(badChoice.ErrorCode).toBe('select_choice_failed');

    const advanced = await channel.ApplyVerb('advanceStep', {}, 'agent');
    expect(advanced.Success).toBe(true);
    expect(advanced.Result).toMatchObject({ advanced: true });

    const wentBack = await channel.ApplyVerb('goBack', {}, 'agent');
    expect(wentBack.Success).toBe(true);
    expect(wentBack.Result).toMatchObject({ movedBack: true });

    const needsConfirm = await channel.ApplyVerb('demonstrateStep', {}, 'agent');
    expect(needsConfirm.Success).toBe(false);
    expect(needsConfirm.ErrorCode).toBe('confirmation_required');
    expect(needsConfirm.Result).toMatchObject({
      requiresConfirmation: true,
      confirmationPrompt: 'Confirm creating a sample record?',
    });

    // Even if the agent tries to pass confirmedMutation=true, TourChannel forces false so the UI confirms
    const selfConfirmBlocked = await channel.ApplyVerb('demonstrateStep', { confirmedMutation: true }, 'agent');
    expect(selfConfirmBlocked.Success).toBe(false);
    expect(selfConfirmBlocked.ErrorCode).toBe('confirmation_required');

    channel.Dispose();
  });

  it('falls back to client tools TourSelectChoice, TourAdvanceStep, TourGoBack, and TourDemonstrateStep when no bridge is registered', async () => {
    RegisterTourRealtimeBridge(null);
    const executed: Array<{ name: string; params: Record<string, unknown> }> = [];
    const channel = new TourChannel();
    channel.Initialize({
      ...createChannelContext([]),
      ExecuteClientTool: async (toolName, params) => {
        executed.push({ name: toolName, params });
        return { Success: true, Result: { ok: true } };
      },
    });

    await channel.ApplyVerb('selectChoice', { choiceKey: 'branch-a' }, 'agent');
    await channel.ApplyVerb('advanceStep', {}, 'agent');
    await channel.ApplyVerb('goBack', {}, 'agent');
    // Even if a model passes confirmedMutation=true, TourChannel strips it so confirmation stays UI-enforced
    await channel.ApplyVerb('demonstrateStep', { confirmedMutation: true }, 'agent');

    expect(executed).toEqual([
      { name: 'TourSelectChoice', params: { ChoiceKey: 'branch-a' } },
      { name: 'TourAdvanceStep', params: {} },
      { name: 'TourGoBack', params: {} },
      { name: 'TourDemonstrateStep', params: {} },
    ]);

    channel.Dispose();
  });

  it('binds automatically when TourRealtimeBridge registers after TourChannel initializes (late binding) and suppresses re-prompting on agent-initiated advanceStep', async () => {
    RegisterTourRealtimeBridge(null);
    const spoken: string[] = [];
    const channel = new TourChannel();
    channel.Initialize(createChannelContext(spoken));
    expect(spoken).toHaveLength(0);

    let lateListeners: Array<(evt: TourChannelBridgeEvent) => void> = [];
    const lateBridge: TourRealtimeBridge = {
      GetActiveStep: () => ({
        TourKey: 'core.late',
        TourName: 'Late Mount Tour',
        StepKey: 'step-1',
        StepTitle: 'Late Step 1',
        StepIndex: 0,
        StepCount: 2,
        Mode: 'Guide',
        DirectorType: 'Voice',
      }),
      GetVisibleAnchors: () => [],
      Highlight: async () => ({ Success: true }),
      GoToStep: async () => ({ Success: true }),
      PrepareStep: async () => ({ Success: true }),
      AdvanceStep: async () => {
        lateListeners.forEach((l) =>
          l({
            Kind: 'step_completed',
            TourKey: 'core.late',
            StepKey: 'step-1',
            StepTitle: 'Late Step 1',
          }),
        );
        lateListeners.forEach((l) =>
          l({
            Kind: 'step_entered',
            TourKey: 'core.late',
            StepKey: 'step-2',
            StepTitle: 'Late Step 2',
          }),
        );
        return { Success: true };
      },
      SubscribeEvents: (listener) => {
        lateListeners.push(listener);
        return () => {
          lateListeners = lateListeners.filter((l) => l !== listener);
        };
      },
    };

    RegisterTourRealtimeBridge(lateBridge);
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toContain('Late Step 1');

    // Agent-initiated advanceStep suppresses duplicate RequestSpokenResponse for the synchronous step_entered
    const advRes = await channel.ApplyVerb('advanceStep', {}, 'agent');
    expect(advRes.Success).toBe(true);
    expect(spoken).toHaveLength(1);

    channel.Dispose();
  });

  it('exposes Choices, OutgoingSteps, CanGoBack, and IsLastStep, resets narration on tour_started, and avoids duplicate step_entered on goToStep', async () => {
    RegisterTourRealtimeBridge(null);
    const spoken: string[] = [];
    const emitted: Array<{ Name: string; Author?: unknown }> = [];
    const channel = new TourChannel();
    channel.Initialize(createChannelContext(spoken));

    let branchListeners: Array<(evt: TourChannelBridgeEvent) => void> = [];
    const stepState = {
      TourKey: 'core.branching',
      TourName: 'Branching Tour',
      StepKey: 'choose-track',
      StepTitle: 'Choose Your Track',
      StepType: 'Choice',
      StepIndex: 0,
      StepCount: 3,
      CanGoBack: false,
      IsLastStep: false,
      Mode: 'Guide',
      DirectorType: 'Voice',
      Choices: [
        { ChoiceKey: 'track-ai', Label: 'Explore AI Studio' },
        { ChoiceKey: 'track-data', Label: 'Explore Data Explorer' },
      ],
      OutgoingSteps: [
        { StepKey: 'ai-step', Title: 'AI Studio Overview' },
        { StepKey: 'data-step', Title: 'Data Explorer Overview' },
      ],
    };

    const branchBridge: TourRealtimeBridge = {
      GetActiveStep: () => stepState,
      GetVisibleAnchors: () => [],
      Highlight: async () => ({ Success: true }),
      GoToStep: async (stepKey: string) => {
        branchListeners.forEach((l) =>
          l({
            Kind: 'step_entered',
            TourKey: 'core.branching',
            StepKey: stepKey,
            StepTitle: 'AI Studio Overview',
          }),
        );
        return { Success: true };
      },
      PrepareStep: async () => ({ Success: true }),
      SubscribeEvents: (listener) => {
        branchListeners.push(listener);
        return () => {
          branchListeners = branchListeners.filter((l) => l !== listener);
        };
      },
    };

    const sub = channel.Events$.subscribe((evt) => {
      emitted.push({ Name: evt.Name, Author: evt.Payload?.['author'] });
    });

    RegisterTourRealtimeBridge(branchBridge);
    const state = channel.GetState();
    expect(state['activeStep']).toMatchObject({
      StepKey: 'choose-track',
      StepType: 'Choice',
      CanGoBack: false,
      IsLastStep: false,
      Choices: [
        { ChoiceKey: 'track-ai', Label: 'Explore AI Studio' },
        { ChoiceKey: 'track-data', Label: 'Explore Data Explorer' },
      ],
      OutgoingSteps: [
        { StepKey: 'ai-step', Title: 'AI Studio Overview' },
        { StepKey: 'data-step', Title: 'Data Explorer Overview' },
      ],
    });
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toContain('ChoiceKey: track-ai');

    // goToStep must emit step_entered only once and attribute author: 'agent'
    emitted.length = 0;
    const goRes = await channel.ApplyVerb('goToStep', { stepKey: 'ai-step' }, 'agent');
    expect(goRes.Success).toBe(true);
    expect(emitted.filter((e) => e.Name === 'step_entered')).toHaveLength(1);
    const changeEvents = emitted.filter((e) => e.Author !== undefined);
    expect(changeEvents.length).toBeGreaterThan(0);
    expect(changeEvents.every((e) => e.Author === 'agent')).toBe(true);
    expect(spoken).toHaveLength(1);

    // tour_started resets lastNarratedStepKey so re-entering the same step narrates fresh
    branchListeners.forEach((l) => l({ Kind: 'tour_started', TourKey: 'core.branching' }));
    branchListeners.forEach((l) =>
      l({
        Kind: 'step_entered',
        TourKey: 'core.branching',
        StepKey: 'ai-step',
        StepTitle: 'AI Studio Overview',
      }),
    );
    expect(spoken).toHaveLength(2);

    sub.unsubscribe();
    channel.Dispose();
  });
});
