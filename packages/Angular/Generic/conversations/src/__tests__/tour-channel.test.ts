import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { BaseRealtimeChannelClient, type RealtimeChannelContext } from '@memberjunction/realtime-runtime';
import {
  LoadTourChannel,
  RegisterTourRealtimeBridge,
  TourChannel,
  type TourChannelActiveStepState,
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

    const pascalHighlight = await channel.ApplyVerb('highlight', { AnchorKey: 'core.shell.app-switcher' }, 'agent');
    expect(pascalHighlight.Success).toBe(true);

    const missingHighlight = await channel.ApplyVerb('highlight', {}, 'agent');
    expect(missingHighlight.Success).toBe(false);
    expect(missingHighlight.ErrorCode).toBe('invalid_params');
    expect(missingHighlight.Error).toContain('core.shell.app-switcher');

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
    expect(okChoice.Result).toMatchObject({
      selectedChoiceKey: 'explore-dashboards',
      visibleAnchors: [{ AnchorKey: 'core.shell.app-switcher', Strategy: 'Registered', AccessibleName: 'Application switcher' }],
      __mj_scheduling: 'WHEN_IDLE',
    });

    const missingChoice = await channel.ApplyVerb('selectChoice', {}, 'agent');
    expect(missingChoice.Success).toBe(false);
    expect(missingChoice.ErrorCode).toBe('invalid_params');

    const badChoice = await channel.ApplyVerb('selectChoice', { choiceKey: 'nope' }, 'agent');
    expect(badChoice.Success).toBe(false);
    expect(badChoice.ErrorCode).toBe('select_choice_failed');

    const advanced = await channel.ApplyVerb('advanceStep', {}, 'agent');
    expect(advanced.Success).toBe(true);
    expect(advanced.Result).toMatchObject({
      advanced: true,
      visibleAnchors: [{ AnchorKey: 'core.shell.app-switcher', Strategy: 'Registered', AccessibleName: 'Application switcher' }],
      __mj_scheduling: 'WHEN_IDLE',
    });

    const wentBack = await channel.ApplyVerb('goBack', {}, 'agent');
    expect(wentBack.Success).toBe(true);
    expect(wentBack.Result).toMatchObject({
      movedBack: true,
      visibleAnchors: [{ AnchorKey: 'core.shell.app-switcher', Strategy: 'Registered', AccessibleName: 'Application switcher' }],
      __mj_scheduling: 'WHEN_IDLE',
    });

    const needsConfirm = await channel.ApplyVerb('demonstrateStep', {}, 'agent');
    expect(needsConfirm.Success).toBe(false);
    expect(needsConfirm.ErrorCode).toBe('confirmation_required');
    expect(needsConfirm.Error).toBe('Confirm creating a sample record?');
    expect(needsConfirm.Details).toEqual(['Ask the user to click Confirm in the tour UI to approve this demonstration.']);
    expect(needsConfirm.Result).toBeUndefined();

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

    const choiceRes = await channel.ApplyVerb('selectChoice', { choiceKey: 'branch-a' }, 'agent');
    const advanceRes = await channel.ApplyVerb('advanceStep', {}, 'agent');
    const backRes = await channel.ApplyVerb('goBack', {}, 'agent');
    // Even if a model passes confirmedMutation=true, TourChannel strips it so confirmation stays UI-enforced
    const demoRes = await channel.ApplyVerb('demonstrateStep', { confirmedMutation: true }, 'agent');

    expect(choiceRes.Result).toMatchObject({ ok: true, __mj_scheduling: 'WHEN_IDLE' });
    expect(advanceRes.Result).toMatchObject({ ok: true, __mj_scheduling: 'WHEN_IDLE' });
    expect(backRes.Result).toMatchObject({ ok: true, __mj_scheduling: 'WHEN_IDLE' });
    expect(demoRes.Result).toMatchObject({ ok: true, __mj_scheduling: 'WHEN_IDLE' });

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
    expect(spoken[0]).toContain('choiceKey: "track-ai"');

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

  it('flushes a fresh full snapshot on OnControlChannelLive, uses StepBody on Step 1, and cancels stale speech on manual step change or dismiss', () => {
    RegisterTourRealtimeBridge(null);
    const spoken: string[] = [];
    const notes: string[] = [];
    const callOrder: string[] = [];
    const channel = new TourChannel();

    let liveListeners: Array<(evt: TourChannelBridgeEvent) => void> = [];
    let activeStepState: TourChannelActiveStepState | null = {
      TourKey: 'core.home',
      TourName: 'Home Basics',
      StepKey: 'home-overview',
      StepTitle: 'Your Home Workspace',
      StepBody: 'Pin dashboards, launch apps, and jump back into recent work.',
      StepType: 'Spotlight',
      StepIndex: 0,
      StepCount: 3,
      Mode: 'Guide',
      DirectorType: 'Voice',
    };
    const liveBridge: TourRealtimeBridge = {
      GetActiveStep: () => activeStepState,
      GetVisibleAnchors: () => [
        { AnchorKey: 'core.home.pins', Strategy: 'Registered', AccessibleName: 'Pinned dashboards' },
      ],
      Highlight: async () => ({ Success: true }),
      GoToStep: async () => ({ Success: true }),
      PrepareStep: async () => ({ Success: true }),
      SubscribeEvents: (listener) => {
        liveListeners.push(listener);
        return () => {
          liveListeners = liveListeners.filter((l) => l !== listener);
        };
      },
    };

    RegisterTourRealtimeBridge(liveBridge);
    channel.Initialize({
      ...createChannelContext(spoken),
      SendContextNote: (text: string) => {
        callOrder.push('note');
        notes.push(text);
      },
      RequestSpokenResponse: (instructions: string) => {
        callOrder.push('speak');
        spoken.push(instructions);
      },
      CancelActiveResponse: () => {
        callOrder.push('cancel');
      },
    });

    // Descriptor explicitly suppresses unscripted ScreenShare tour flow when activeStep is set
    expect(channel.GetDescriptor().Instructions).toContain('ScreenShare');

    // Step 1 uses StepBody when VoiceScript/GuideNotes are absent
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toContain('Pin dashboards, launch apps');

    // OnControlChannelLive immediately flushes a full state snapshot (even if pre-live notes dropped)
    notes.length = 0;
    channel.OnControlChannelLive();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('"snapshot"');
    expect(notes[0]).toContain('home-overview');
    expect(notes[0]).toContain('core.home.pins');

    // User-initiated step_entered cancels stale audio, flushes fresh state BEFORE requesting narration,
    // and frames VoiceScript cleanly after a completed-step acknowledgement.
    callOrder.length = 0;
    activeStepState = {
      ...activeStepState!,
      StepKey: 'recent-work',
      StepTitle: 'Recent Work',
      StepBody: 'Resume recently opened tabs and records.',
      StepIndex: 1,
    };
    liveListeners.forEach((l) =>
      l({
        Kind: 'step_completed',
        TourKey: 'core.home',
        StepKey: 'home-overview',
        StepTitle: 'Your Home Workspace',
      }),
    );
    liveListeners.forEach((l) =>
      l({
        Kind: 'step_entered',
        TourKey: 'core.home',
        StepKey: 'recent-work',
        StepTitle: 'Recent Work',
        VoiceScript: 'Here is where your recent tabs appear.',
      }),
    );
    expect(callOrder).toEqual(['cancel', 'note', 'speak']);
    expect(spoken[spoken.length - 1]).toContain('Briefly acknowledge that the user finished "Your Home Workspace", then deliver this naturally in your own voice: Here is where your recent tabs appear.');

    // Dismissed tour_ended cancels active speech and flushes activeStep: null without emitting a wrap-up
    callOrder.length = 0;
    activeStepState = null;
    liveListeners.forEach((l) =>
      l({
        Kind: 'tour_ended',
        TourKey: 'core.home',
        Outcome: 'Dismissed',
      }),
    );
    expect(callOrder).toEqual(['cancel', 'note']);

    channel.Dispose();
  });

  it('validates TourChannel state against its descriptor with zero issues when activeStep is populated or null', () => {
    const channel = new TourChannel();
    channel.Initialize(createChannelContext([]));

    // Active step from beforeEach bridge
    expect(channel.ValidateState()).toEqual([]);

    // Active step with null optional fields (e.g. nullable DB columns) and activeStep: null when tour ends
    const nullableStepJson = JSON.stringify({
      TourKey: 'core.welcome',
      TourName: 'Welcome',
      StepKey: 's1',
      StepTitle: 'Welcome',
      StepBody: null,
      GuideNotes: null,
      VoiceScript: null,
      StepIndex: 0,
      StepCount: 1,
      Mode: 'Guide',
      DirectorType: 'Voice',
    });
    let stepState: TourChannelActiveStepState | null = JSON.parse(nullableStepJson);
    RegisterTourRealtimeBridge({
      GetActiveStep: () => stepState,
      GetVisibleAnchors: () => [
        { AnchorKey: 'core.a1', Strategy: 'Registered', AccessibleName: 'Button', Role: undefined },
      ],
      Highlight: async () => ({ Success: true }),
      GoToStep: async () => ({ Success: true }),
      PrepareStep: async () => ({ Success: true }),
      SubscribeEvents: () => () => undefined,
    });
    expect(channel.ValidateState()).toEqual([]);

    stepState = null;
    expect(channel.ValidateState()).toEqual([]);

    // No bridge registered -> activeStep: null
    RegisterTourRealtimeBridge(null);
    expect(channel.ValidateState()).toEqual([]);

    channel.Dispose();
  });

  it('syncs perception baseline without firing a colliding SendContextNote on agent advanceStep', async () => {
    vi.useFakeTimers();
    try {
      RegisterTourRealtimeBridge(null);
      const notes: string[] = [];
      const spoken: string[] = [];
      let listenersForSync: Array<(evt: TourChannelBridgeEvent) => void> = [];
      let currentStep: TourChannelActiveStepState = {
        TourKey: 'core.welcome',
        TourName: 'Welcome',
        StepKey: 'app-switcher',
        StepTitle: 'Switch Apps',
        StepIndex: 1,
        StepCount: 3,
        Mode: 'Guide',
        DirectorType: 'Voice',
      };

      RegisterTourRealtimeBridge({
        GetActiveStep: () => currentStep,
        GetVisibleAnchors: () => [],
        Highlight: async () => ({ Success: true }),
        GoToStep: async () => ({ Success: true }),
        PrepareStep: async () => ({ Success: true }),
        AdvanceStep: async () => {
          currentStep = { ...currentStep, StepKey: 'omnibar', StepTitle: 'Omnibar', StepIndex: 2 };
          listenersForSync.forEach((l) =>
            l({ Kind: 'step_entered', TourKey: 'core.welcome', StepKey: 'omnibar', StepTitle: 'Omnibar' }),
          );
          return { Success: true };
        },
        SubscribeEvents: (listener) => {
          listenersForSync.push(listener);
          return () => {
            listenersForSync = listenersForSync.filter((l) => l !== listener);
          };
        },
      });

      const channel = new TourChannel();
      channel.Initialize({
        ...createChannelContext(spoken),
        SendContextNote: (text) => notes.push(text),
      });
      channel.OnControlChannelLive();
      notes.length = 0;

      // Agent advanceStep returns activeStep + WHEN_IDLE directly and suppresses redundant immediate/debounced notes
      const res = await channel.ApplyVerb('advanceStep', {}, 'agent');
      expect(res.Success).toBe(true);
      expect(res.Result).toMatchObject({
        advanced: true,
        activeStep: { StepKey: 'omnibar' },
        __mj_scheduling: 'WHEN_IDLE',
      });
      vi.advanceTimersByTime(2000);
      expect(notes).toEqual([]);

      channel.Dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('tracks demonstrateStep as agent-initiated so step transitions attribute to agent without cancelling speech or double-narrating', async () => {
    vi.useFakeTimers();
    try {
      RegisterTourRealtimeBridge(null);
      const notes: string[] = [];
      const spoken: string[] = [];
      const cancelCalls: number[] = [];
      let demoListeners: Array<(evt: TourChannelBridgeEvent) => void> = [];
      let currentStep: TourChannelActiveStepState = {
        TourKey: 'core.welcome',
        TourName: 'Welcome',
        StepKey: 'demo-step',
        StepTitle: 'Try the filter',
        AnchorKey: 'core.views.filter',
        StepIndex: 1,
        StepCount: 3,
        Mode: 'Show',
        DirectorType: 'Voice',
      };

      RegisterTourRealtimeBridge({
        GetActiveStep: () => currentStep,
        GetVisibleAnchors: () => [
          { AnchorKey: 'core.views.filter', Strategy: 'Registered', AccessibleName: 'Filter bar' },
        ],
        Highlight: async () => ({ Success: true }),
        GoToStep: async () => ({ Success: true }),
        PrepareStep: async () => ({ Success: true }),
        DemonstrateStep: async () => {
          demoListeners.forEach((l) =>
            l({ Kind: 'step_completed', TourKey: 'core.welcome', StepKey: 'demo-step', StepTitle: 'Try the filter' }),
          );
          currentStep = {
            ...currentStep,
            StepKey: 'wrap-up',
            StepTitle: 'Wrap up',
            AnchorKey: undefined,
            StepIndex: 2,
          };
          demoListeners.forEach((l) =>
            l({ Kind: 'step_entered', TourKey: 'core.welcome', StepKey: 'wrap-up', StepTitle: 'Wrap up' }),
          );
          return { Success: true };
        },
        SubscribeEvents: (listener) => {
          demoListeners.push(listener);
          return () => {
            demoListeners = demoListeners.filter((l) => l !== listener);
          };
        },
      });

      const channel = new TourChannel();
      channel.Initialize({
        ...createChannelContext(spoken),
        SendContextNote: (text) => notes.push(text),
        CancelActiveResponse: () => cancelCalls.push(1),
      });
      channel.OnControlChannelLive();
      notes.length = 0;
      spoken.length = 0;
      cancelCalls.length = 0;

      const res = await channel.ApplyVerb('demonstrateStep', {}, 'agent');
      expect(res.Success).toBe(true);
      expect(res.Result).toMatchObject({
        demonstrated: true,
        activeStep: { StepKey: 'wrap-up', StepTitle: 'Wrap up' },
        visibleAnchors: [{ AnchorKey: 'core.views.filter', AccessibleName: 'Filter bar' }],
        __mj_scheduling: 'WHEN_IDLE',
      });
      expect(cancelCalls).toEqual([]);
      expect(spoken).toEqual([]);
      vi.advanceTimersByTime(2000);
      expect(notes).toEqual([]);

      channel.Dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('allows omitting anchorKey on highlight to spotlight the active step anchor and surfaces visible anchors when unanchored', async () => {
    const channel = new TourChannel();
    const highlightVerb = channel.GetDescriptor().Verbs.find((v) => v.Name === 'highlight');
    expect(highlightVerb).toBeDefined();
    expect(highlightVerb?.ParametersSchema['required']).toBeUndefined();

    const highlightCalls: Array<{ anchorKey: string; caption?: string }> = [];
    let currentStep: TourChannelActiveStepState = {
      TourKey: 'core.welcome',
      TourName: 'Welcome',
      StepKey: 'app-switcher',
      StepTitle: 'Switch Apps',
      AnchorKey: 'core.shell.app-switcher',
      StepIndex: 1,
      StepCount: 3,
      Mode: 'Guide',
      DirectorType: 'Voice',
    };

    RegisterTourRealtimeBridge({
      GetActiveStep: () => currentStep,
      GetVisibleAnchors: () => [
        { AnchorKey: 'core.shell.app-switcher', Strategy: 'Registered', AccessibleName: 'Application switcher' },
      ],
      Highlight: async (anchorKey, caption) => {
        highlightCalls.push({ anchorKey, caption });
        return { Success: true };
      },
      GoToStep: async () => ({ Success: true }),
      PrepareStep: async () => ({ Success: true }),
      SubscribeEvents: () => () => undefined,
    });

    channel.Initialize(createChannelContext([]));

    // Omitting anchorKey defaults to activeStep.AnchorKey and StepTitle caption
    const fallbackRes = await channel.ApplyVerb('highlight', {}, 'agent');
    expect(fallbackRes.Success).toBe(true);
    expect(fallbackRes.Result).toMatchObject({
      highlighted: true,
      anchorKey: 'core.shell.app-switcher',
      caption: 'Switch Apps',
      __mj_scheduling: 'WHEN_IDLE',
    });
    expect(highlightCalls[0]).toEqual({ anchorKey: 'core.shell.app-switcher', caption: 'Switch Apps' });
    expect(channel.ValidateState()).toEqual([]);

    // On an unanchored step with omitted anchorKey, returns invalid_params listing visible anchors
    currentStep = { ...currentStep, StepKey: 'modal-intro', AnchorKey: undefined };
    const missingRes = await channel.ApplyVerb('highlight', {}, 'agent');
    expect(missingRes.Success).toBe(false);
    expect(missingRes.ErrorCode).toBe('invalid_params');
    expect(missingRes.Error).toContain('Visible anchors:');
    expect(missingRes.Error).toContain('core.shell.app-switcher');

    channel.Dispose();
  });

  it('returns activeStep: null and tourCompleted: true without firing a colliding SendContextNote when agent advanceStep completes the tour', async () => {
    vi.useFakeTimers();
    try {
      RegisterTourRealtimeBridge(null);
      const notes: string[] = [];
      const spoken: string[] = [];
      const cancelCalls: number[] = [];
      let endListeners: Array<(evt: TourChannelBridgeEvent) => void> = [];
      let currentStep: TourChannelActiveStepState | null = {
        TourKey: 'core.welcome',
        TourName: 'Welcome',
        StepKey: 'final-step',
        StepTitle: 'All done',
        StepIndex: 2,
        StepCount: 3,
        IsLastStep: true,
        Mode: 'Guide',
        DirectorType: 'Voice',
      };

      RegisterTourRealtimeBridge({
        GetActiveStep: () => currentStep,
        GetVisibleAnchors: () => [],
        Highlight: async () => ({ Success: true }),
        GoToStep: async () => ({ Success: true }),
        PrepareStep: async () => ({ Success: true }),
        AdvanceStep: async () => {
          endListeners.forEach((l) =>
            l({ Kind: 'step_completed', TourKey: 'core.welcome', StepKey: 'final-step', StepTitle: 'All done' }),
          );
          currentStep = null;
          endListeners.forEach((l) =>
            l({ Kind: 'tour_ended', TourKey: 'core.welcome', Outcome: 'Completed' }),
          );
          return { Success: true };
        },
        SubscribeEvents: (listener) => {
          endListeners.push(listener);
          return () => {
            endListeners = endListeners.filter((l) => l !== listener);
          };
        },
      });

      const channel = new TourChannel();
      channel.Initialize({
        ...createChannelContext(spoken),
        SendContextNote: (text) => notes.push(text),
        CancelActiveResponse: () => cancelCalls.push(1),
      });
      channel.OnControlChannelLive();
      notes.length = 0;
      spoken.length = 0;
      cancelCalls.length = 0;

      const res = await channel.ApplyVerb('advanceStep', {}, 'agent');
      expect(res.Success).toBe(true);
      expect(res.Result).toMatchObject({
        advanced: true,
        activeStep: null,
        tourCompleted: true,
        __mj_scheduling: 'WHEN_IDLE',
      });
      expect(cancelCalls).toEqual([]);
      expect(spoken).toEqual([]);
      vi.advanceTimersByTime(2000);
      expect(notes).toEqual([]);

      channel.Dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
