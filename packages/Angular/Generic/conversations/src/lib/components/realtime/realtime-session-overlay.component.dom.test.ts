import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Component, ErrorHandler, OnDestroy, OnInit, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, EMPTY, Subject } from 'rxjs';
import type { DisplayCaptureOptions, RealtimeClientToolCall, VideoSourceState } from '@memberjunction/ai-realtime-client';
import { BaseRealtimeClient } from '@memberjunction/ai-realtime-client';
import type { RealtimeToolDefinition } from '@memberjunction/ai';
import type { RealtimeChannelDescriptor, RealtimeSessionClientPolicy } from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import type { IMetadataProvider } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
  BaseRealtimeChannelClient,
  BuildToolBackedVerbs,
  REALTIME_CAPTURES_OFF,
  REALTIME_CAPTURE_OFFERS_NONE,
  REALTIME_MICROPHONE_NONE,
  ReadChannelSurfacePlacement,
  RealtimeSessionRuntime,
  type ChannelSurfacePlacement,
  type IRealtimeMediaHost,
  type SharedSurfaceControlState,
  type RealtimeAvatarNotice,
  type RealtimeCaption,
  type RealtimeCaptureOffers,
  type RealtimeCaptureState,
  type RealtimeCaptureStates,
  type RealtimeChannelContext,
  type RealtimeChannelFocusEvent,
  type RealtimeConnectionState,
  type RealtimeDelegationNarration,
  type RealtimeDelegationProgress,
  type RealtimeMicrophoneState,
  type ParsedDelegationArtifact,
  type StartRealtimeClientSessionResult,
} from '@memberjunction/realtime-runtime';
import { renderComponentFixture, query, queryAll, click, overlayQueryAll, clearOverlayContainers, ExpectNoAxeViolations, capture } from '@memberjunction/ng-test-utils';
import { By } from '@angular/platform-browser';
import { UserInfoEngine } from '@memberjunction/core-entities';
import type { MediaDevice, MediaPlacement, MediaVideoSource } from '@memberjunction/ai-realtime-client/media';
import { SharePanelRegistry } from '@memberjunction/ng-realtime-media';
import {
  WHITEBOARD_TOOL_NAMES,
  WHITEBOARD_TOOL_PREFIX,
  WhiteboardState,
} from '@memberjunction/ng-whiteboard';
import { WHITEBOARD_CHANNEL_TOOL_DEFINITIONS } from './whiteboard/whiteboard-channel';
import {
  REMOTE_BROWSER_TOOL_DEFINITIONS,
  REMOTE_BROWSER_TOOL_NAMES,
  REMOTE_BROWSER_TOOL_PREFIX,
} from './remote-browser/remote-browser-tools';
import { RealtimeSessionOverlayComponent } from './realtime-session-overlay.component';
import { RealtimeComposerComponent } from './realtime-composer.component';
import { RealtimeAgentBannerComponent } from './realtime-agent-banner.component';
import { FLOATING_CALL_HOST } from '../overlay/floating-call-host';
import { RealtimeSessionService } from '../../services/realtime-session.service';
import { RealtimeTabControlService } from '../../services/realtime-tab-control.service';
import { RealtimeAvatarChannel } from './avatar/realtime-avatar-channel';
import { RealtimeCameraChannel, RealtimeScreenShareChannel } from './capture/realtime-capture-channel';
import type { RealtimeSessionReview } from '../../services/realtime-session-review.service';

/** Every surface creation, destruction, bind and unbind, in order. */
const lifecycle: string[] = [];

/** Errors Angular reports while it runs change detection on its own (autoDetect), which would otherwise only be logged. */
const reported: unknown[] = [];

/** The user's saved layout and picture-in-picture boxes as the overlay reads them, and every value it saves. */
let savedLayout: string | undefined;
const savedLayouts: string[] = [];
let savedPips: string | undefined;
const savedPipLayouts: string[] = [];

@Component({ selector: 'mj-test-board', standalone: true, template: '<div class="test-board">board</div>' })
class TestBoardComponent implements OnInit, OnDestroy {
  public ngOnInit(): void {
    lifecycle.push('created');
  }
  public ngOnDestroy(): void {
    lifecycle.push('destroyed');
  }
}

/** A whiteboard channel whose surface records its life. The whiteboard's tab registers as soon as the channel is live. */
class TestWhiteboardChannel extends BaseRealtimeChannelClient<TestBoardComponent> {
  public FocusExits = 0;
  /** Every visibility the host reported for the surface, in order. */
  public readonly Visibility: boolean[] = [];
  /** Every placement the host reported for the surface, in order. */
  public readonly Placements: MediaPlacement[] = [];
  public get ChannelName(): string { return 'Whiteboard'; }
  public get ToolNamePrefix(): string { return 'Whiteboard_'; }
  public get TabTitle(): string { return 'Whiteboard'; }
  public get TabIcon(): string { return 'fa-solid fa-chalkboard'; }
  public GetToolDefinitions(): RealtimeToolDefinition[] { return []; }
  public ApplyAgentTool(): string { return '{}'; }
  public override GetSurfaceComponent(): Type<TestBoardComponent> { return TestBoardComponent; }
  public override BindSurface(): void { lifecycle.push('bound'); }
  public override UnbindSurface(): void { lifecycle.push('unbound'); }
  public override RequestFocusExit(): void { this.FocusExits++; }
  public override OnSurfaceVisibilityChange(visible: boolean): void { this.Visibility.push(visible); }
  public override OnSurfacePlacementChange(placement: MediaPlacement): void { this.Placements.push(placement); }
}

/** The session the overlay reads: its channel set and focus requests are driven by the test. */
function fakeSession() {
  const channels$ = new BehaviorSubject<BaseRealtimeChannelClient[]>([]);
  const focus$ = new Subject<RealtimeChannelFocusEvent>();
  /** Channels the session marks as used, as the runtime does when the agent first uses one. */
  const activity$ = new Subject<BaseRealtimeChannelClient>();
  const usedChannels = new Set<string>();
  activity$.subscribe((plugin) => usedChannels.add(plugin.ChannelName));
  const captures$ = new BehaviorSubject<RealtimeCaptureStates>(REALTIME_CAPTURES_OFF);
  const offers$ = new BehaviorSubject<RealtimeCaptureOffers>(REALTIME_CAPTURE_OFFERS_NONE);
  /** The call's microphone and the ones it can move to, as the runtime lists them. */
  const microphone$ = new BehaviorSubject<RealtimeMicrophoneState>(REALTIME_MICROPHONE_NONE);
  /** The video sources the agent can or could see, as the runtime's arbiter lists them. */
  const sources$ = new BehaviorSubject<readonly VideoSourceState[]>([]);
  /** The call's captions, as the runtime grows them. */
  const captions$ = new BehaviorSubject<RealtimeCaption[]>([]);
  /** Why the call shows no avatar, as the runtime publishes it once per call. */
  const notice$ = new BehaviorSubject<RealtimeAvatarNotice | null>(null);
  /** The call's state, as the runtime maps the client's: a resume on a new connection passes through `'connecting'`. */
  const state$ = new BehaviorSubject<RealtimeConnectionState>('listening');
  /** Whether a call is live, as the runtime says it. The service's `IsActive` reads it too. */
  const active$ = new BehaviorSubject(false);
  /** The progress of the agent's runs, as the runtime reports it: a run's first report gives the call an Activity tab. */
  const progress$ = new Subject<RealtimeDelegationProgress>();
  /** The spoken progress notes of the agent's runs, as the runtime emits them (latest only). */
  const narration$ = new Subject<RealtimeDelegationNarration>();
  /** The capture calls the overlay made, in order. */
  const calls: string[] = [];
  /** The element each screen share asked to show alone (`null` for a whole screen, window or tab). */
  const sharedPanels: Array<Element | null> = [];
  /** A microphone switch waits for this, so a test can look at the menu while the switch runs. */
  let switchGate: Promise<void> = Promise.resolve();
  /** Holds the next microphone switches until the returned function is called. */
  const holdSwitch = (): (() => void) => {
    let release: () => void = () => undefined;
    switchGate = new Promise<void>((resolve) => (release = resolve));
    return release;
  };
  const service = {
    Captions$: captions$.asObservable(),
    DelegationProgress$: progress$.asObservable(),
    DelegationResult$: EMPTY,
    DelegationNarration$: narration$.asObservable(),
    ThoughtNarration$: EMPTY,
    ConnectionState$: state$.asObservable(),
    ModelName$: new BehaviorSubject<string | null>(null).asObservable(),
    Active$: active$.asObservable(),
    ActiveChannels$: channels$.asObservable(),
    get ActiveChannels(): readonly BaseRealtimeChannelClient[] { return channels$.value; },
    ChannelFocus$: focus$.asObservable(),
    ChannelActivity$: activity$.asObservable(),
    VideoSources$: sources$.asObservable(),
    Captures$: captures$.asObservable(),
    CaptureOffers$: offers$.asObservable(),
    Microphone$: microphone$.asObservable(),
    MicrophoneMuted$: new BehaviorSubject(false),
    AvatarNotice$: notice$.asObservable(),
    StartCamera: async (): Promise<RealtimeCaptureState> => {
      calls.push('StartCamera');
      return { Status: 'starting' };
    },
    StopCamera: (): void => {
      calls.push('StopCamera');
    },
    ConfirmCamera: (): RealtimeCaptureState => {
      calls.push('ConfirmCamera');
      return { Status: 'on' };
    },
    SwitchCamera: async (deviceId: string): Promise<RealtimeCaptureState> => {
      calls.push(`SwitchCamera:${deviceId}`);
      return { Status: 'starting', Checking: true };
    },
    SwitchMicrophone: async (deviceId: string): Promise<RealtimeMicrophoneState> => {
      calls.push(`SwitchMicrophone:${deviceId}`);
      await switchGate;
      return microphone$.value;
    },
    StartScreenShare: async (options?: DisplayCaptureOptions): Promise<RealtimeCaptureState> => {
      calls.push(options?.Panel ? `StartScreenShare:panel:${options.PanelLabel}` : `StartScreenShare:${options?.PreferredSurface ?? 'any'}`);
      sharedPanels.push(options?.Panel ?? null);
      return { Status: 'starting' };
    },
    StopScreenShare: (): void => {
      calls.push('StopScreenShare');
    },
    get IsActive(): boolean { return active$.value; },
    CurrentAgentSessionId: null,
    HasChannelBeenUsed: (channelName: string): boolean => usedChannels.has(channelName),
    SetFocusedChannel: (): void => undefined,
    GetAudioActivity: () => null,
    SetVideoSourceEnabled: (): boolean => true,
    SelectVideoSource: (sourceId: string | null): boolean => {
      calls.push(`SelectVideoSource:${sourceId}`);
      return true;
    },
    ToggleMute: (): boolean => false,
    SendText: (): void => undefined,
    SetMinimized: (): void => undefined,
    EndRealtimeSession: async (): Promise<void> => undefined,
    CancelDelegation: async (): Promise<boolean> => true,
  } satisfies Partial<RealtimeSessionService>;
  return { service, channels$, focus$, activity$, usedChannels, captures$, offers$, microphone$, holdSwitch, captions$, sources$, notice$, state$, active$, progress$, calls, sharedPanels, narration$ };
}

/**
 * DOM spec for the overlay's stage: a channel's surface is created once and kept while the panel collapses, while its
 * channel holds focus (it fills the stage) and when focus ends; it goes only when its channel leaves the session.
 * Real overlay, panel and stage; the session and the channel are fakes. jsdom lays nothing out, so the stage and the
 * panel's slot are given boxes.
 */
describe('RealtimeSessionOverlayComponent: the stage (DOM)', () => {
  beforeEach(() => {
    lifecycle.length = 0;
    reported.length = 0;
    savedLayout = undefined;
    savedLayouts.length = 0;
    savedPips = undefined;
    savedPipLayouts.length = 0;
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) =>
      key === 'mj.realtime.placement.v1' ? savedLayout : key === 'mj.realtime.pip.v1' ? savedPips : undefined
    );
    vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation((key: string, value: string) => {
      if (key === 'mj.realtime.placement.v1') {
        savedLayouts.push(value);
      } else if (key === 'mj.realtime.pip.v1') {
        savedPipLayouts.push(value);
      }
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('s-pane__slot')) {
        return new DOMRect(600, 48, 380, 500);
      }
      if (this.classList.contains('hero__presenter--on')) {
        return new DOMRect(300, 80, 300, 400);
      }
      if (this.classList.contains('call-presenter--on')) {
        return new DOMRect(240, 64, 126, 168);
      }
      return this.tagName === 'MJ-MEDIA-STAGE' ? new DOMRect(0, 0, 1000, 600) : new DOMRect(0, 0, 0, 0);
    });
  });

  afterEach(() => {
    clearOverlayContainers();
    vi.restoreAllMocks();
    expect(reported).toEqual([]);
  });

  /** Opens a "Move to…" menu from its button and picks an item by its label. */
  const pick = async (f: Awaited<ReturnType<typeof renderWithBoard>>['f'], menuSelector: string, label: string): Promise<void> => {
    (query(f, `${menuSelector} button`) as HTMLButtonElement).click();
    await settle();
    const item = (overlayQueryAll('mj-menu-item') as HTMLElement[]).find((i) => i.textContent?.trim() === label);
    item?.click();
    await settle();
  };

  /** Lets the overlay's deferred work (tab registration, first-tab focus, slot report) land and render. */
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };

  /**
   * A live call with the whiteboard's tab open in the panel (the Details peek), placed as its registry row says. In
   * console chrome (the default) the panel always has room; in orb chrome it shows only while the call is at least as
   * wide as the console breakpoint.
   */
  const renderWithBoard = async (
    placement?: ChannelSurfacePlacement,
    board: TestWhiteboardChannel = new TestWhiteboardChannel(),
    chrome: 'console' | 'orb' = 'console'
  ) => {
    const session = fakeSession();
    if (placement) {
      board.ApplySurfacePlacement(placement);
    }
    const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
      providers: [
        { provide: RealtimeSessionService, useValue: session.service },
        { provide: ErrorHandler, useValue: { handleError: (error: unknown) => reported.push(error) } },
      ],
      inputs: { Chrome: chrome },
      autoDetect: true,
    });
    session.channels$.next([board]);
    session.activity$.next(board);
    await settle();
    return { f, board, ...session };
  };

  const surface = (f: Awaited<ReturnType<typeof renderWithBoard>>['f']): HTMLElement =>
    query(f, '[data-surface="Whiteboard"]') as HTMLElement;
  const isShown = (f: Awaited<ReturnType<typeof renderWithBoard>>['f']): boolean =>
    !surface(f).classList.contains('stage-surface--hidden');

  it("creates the board's surface once, over the panel's slot", async () => {
    const { f } = await renderWithBoard();
    expect(lifecycle).toEqual(['bound', 'created']);
    expect(isShown(f)).toBe(true);
    expect([surface(f).style.left, surface(f).style.width]).toEqual(['600px', '380px']);
    expect(surface(f).querySelector('.test-board')).not.toBeNull();
  });

  it('keeps the surface while the panel is collapsed, and shows it again when it expands', async () => {
    const { f } = await renderWithBoard();
    click(f, '.surface__toggle');
    await settle();
    expect(isShown(f)).toBe(false);
    click(f, '.surface__toggle');
    await settle();
    expect(isShown(f)).toBe(true);
    expect(lifecycle).toEqual(['bound', 'created']);
  });

  it("fills the stage with the focused channel's surface, and returns it to its tab from the pill", async () => {
    const { f, board, focus$ } = await renderWithBoard();
    focus$.next({ Channel: board, Focused: true });
    await settle();
    expect(surface(f).classList.contains('stage-surface--stage')).toBe(true);
    expect(isShown(f)).toBe(true);
    expect(query(f, '.call-panel')).toBeNull();
    expect(query(f, '.call-overlay')?.classList.contains('board-focus')).toBe(true);

    click(f, '.board-focus-pill__btn[title="Show thread"]');
    await settle();
    expect(board.FocusExits).toBe(1);
    expect(query(f, '.call-overlay')?.classList.contains('board-focus')).toBe(false);
    expect(surface(f).classList.contains('stage-surface--stage')).toBe(false);
    expect(isShown(f)).toBe(true);
    expect(lifecycle).toEqual(['bound', 'created']);
  });

  it("creates a new instance's surface only once it is seen, when the channel comes back while the panel is away", async () => {
    const { f, channels$ } = await renderWithBoard();
    f.componentInstance.OnDetailsToggled();
    await settle();
    expect(query(f, '.call-panel')).toBeNull();
    lifecycle.length = 0;
    channels$.next([new TestWhiteboardChannel()]);
    await settle();
    expect(new Set(lifecycle)).toEqual(new Set(['unbound', 'destroyed']));
    f.componentInstance.OnDetailsToggled();
    await settle();
    expect(lifecycle.slice(2)).toEqual(['bound', 'created']);
    expect(isShown(f)).toBe(true);
  });

  it('tells the channel when its surface goes out of sight and comes back', async () => {
    const { f, board } = await renderWithBoard();
    expect(board.Visibility).toEqual([true]);
    click(f, '.surface__toggle');
    await settle();
    click(f, '.surface__toggle');
    await settle();
    expect(board.Visibility).toEqual([true, false, true]);
  });

  it('drops the surface when its channel leaves the session, ending its focus', async () => {
    const { f, board, channels$, focus$ } = await renderWithBoard();
    focus$.next({ Channel: board, Focused: true });
    await settle();
    channels$.next([]);
    await settle();
    expect(query(f, '[data-surface="Whiteboard"]')).toBeNull();
    expect(new Set(lifecycle)).toEqual(new Set(['bound', 'created', 'unbound', 'destroyed']));
    expect(f.componentInstance.ChannelFocusMode).toBe(false);
    expect(query(f, '.call-overlay')?.classList.contains('board-focus')).toBe(false);
  });

  it('moves the board to the stage from the menu beside its tab and back from the pill, saving each layout', async () => {
    const { f, board } = await renderWithBoard();
    await pick(f, '.s-tab-move', 'Stage');
    expect(surface(f).classList.contains('stage-surface--stage')).toBe(true);
    expect(query(f, '.call-overlay')?.classList.contains('board-focus')).toBe(true);
    expect(savedLayouts.at(-1)).toBe('[{"SurfaceKey":"Whiteboard","Placement":"stage"}]');

    await pick(f, '.board-focus-pill mj-media-move-menu', 'Tab');
    expect(surface(f).classList.contains('stage-surface--stage')).toBe(false);
    expect(query(f, '.call-overlay')?.classList.contains('board-focus')).toBe(false);
    expect(isShown(f)).toBe(true);
    expect(savedLayouts.at(-1)).toBe('[{"SurfaceKey":"Whiteboard","Placement":"tab"}]');
    expect(board.Placements).toEqual(['tab', 'stage', 'tab']);
    expect(lifecycle).toEqual(['bound', 'created']);
  });

  it("follows the channel's own requests: its surface goes to the stage and back to its tab", async () => {
    const { f, board, focus$ } = await renderWithBoard();
    focus$.next({ Channel: board, Focused: true });
    await settle();
    expect(f.componentInstance.ChannelFocusMode).toBe(true);
    focus$.next({ Channel: board, Focused: false });
    await settle();
    expect(f.componentInstance.ChannelFocusMode).toBe(false);
    expect(isShown(f)).toBe(true);
    expect(savedLayouts.at(-1)).toBe('[{"SurfaceKey":"Whiteboard","Placement":"tab"}]');
  });

  it('hides the board, and its tab brings it back', async () => {
    const { f, board } = await renderWithBoard();
    await pick(f, '.s-tab-move', 'Hide');
    expect(isShown(f)).toBe(false);
    expect(query(f, '.s-pane__away span')?.textContent?.trim()).toBe('Whiteboard is hidden.');
    click(f, '.s-pane__away button');
    await settle();
    expect(isShown(f)).toBe(true);
    expect(board.Visibility).toEqual([true, false, true]);
    expect(lifecycle).toEqual(['bound', 'created']);
  });

  it("starts from the user's saved layout", async () => {
    savedLayout = '[{"SurfaceKey":"Whiteboard","Placement":"stage"}]';
    const { f, board } = await renderWithBoard();
    expect(surface(f).classList.contains('stage-surface--stage')).toBe(true);
    expect(f.componentInstance.ChannelFocusMode).toBe(true);
    expect(board.Placements).toEqual(['stage']);
  });

  it('resets the layout from the pill: the board goes back to its tab and the saved layout is cleared', async () => {
    savedLayout = '[{"SurfaceKey":"Whiteboard","Placement":"stage"}]';
    const { f } = await renderWithBoard();
    await pick(f, '.board-focus-pill mj-media-move-menu', 'Reset layout');
    expect(f.componentInstance.ChannelFocusMode).toBe(false);
    expect(savedLayouts.at(-1)).toBe('[]');
  });

  describe('the panel collapsed to its strip, when the panel area hides and comes back (#5387, #5433)', () => {
    /** The overlay's width observers, by the element each observes: jsdom has no ResizeObserver and lays nothing out. */
    const observers = new Map<Element, ResizeObserverCallback>();
    class FakeResizeObserver {
      constructor(private readonly callback: ResizeObserverCallback) {}
      public observe(target: Element): void {
        observers.set(target, this.callback);
      }
      public unobserve(): void {}
      public disconnect(): void {}
    }

    /** Reports the call `width` px wide, as the browser does when the window is resized. */
    const resizeCall = async (f: Awaited<ReturnType<typeof renderWithBoard>>['f'], width: number): Promise<void> => {
      const overlay = query(f, '.call-overlay') as Element;
      observers.get(overlay)?.([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver);
      await settle();
    };

    afterEach(() => {
      observers.clear();
      vi.unstubAllGlobals();
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    });

    /** The panel as the user sees it: the width the overlay gives it, its strip or its tabs, and whether it can be resized. */
    const panel = (f: Awaited<ReturnType<typeof renderWithBoard>>['f']) => {
      const area = query(f, '.call-panel') as HTMLElement | null;
      if (!area) {
        return null;
      }
      const shows = query(f, '.surface__strip') ? 'strip' : query(f, '.surface-tabs') ? 'tabs' : 'nothing';
      return { width: area.style.width, shows, resizable: query(f, '.call-resizer') !== null };
    };
    const expanded = { width: '380px', shows: 'tabs', resizable: true };
    const collapsed = { width: '40px', shows: 'strip', resizable: false };

    /** The title of the panel's focused tab. */
    const activeTab = (f: Awaited<ReturnType<typeof renderWithBoard>>['f']): string | null | undefined =>
      query(f, '.s-tab--active')?.getAttribute('title');

    /** The header's Details control, which shows the panel and hides it. */
    const details = (f: Awaited<ReturnType<typeof renderWithBoard>>['f'], title: 'Show the session panels' | 'Hide the session panels') =>
      click(f, `mj-realtime-agent-banner button[title="${title}"]`);

    it('comes back expanded at its width, with its tabs and the board, after the Details control hides and shows it', async () => {
      const { f } = await renderWithBoard();
      expect(panel(f)).toEqual(expanded);
      click(f, '.surface__toggle');
      await settle();
      expect(panel(f)).toEqual(collapsed);

      details(f, 'Hide the session panels');
      await settle();
      expect(panel(f)).toBeNull();
      details(f, 'Show the session panels');
      await settle();
      expect(panel(f)).toEqual(expanded);
      expect(isShown(f)).toBe(true);

      click(f, '.surface__toggle');
      await settle();
      expect(panel(f)).toEqual(collapsed);
    });

    it('comes back expanded after a channel holds the stage and gives it back', async () => {
      const { f, board, focus$ } = await renderWithBoard();
      click(f, '.surface__toggle');
      await settle();
      focus$.next({ Channel: board, Focused: true });
      await settle();
      expect(panel(f)).toBeNull();
      click(f, '.board-focus-pill__btn[title="Show thread"]');
      await settle();
      expect(panel(f)).toEqual(expanded);
      expect(isShown(f)).toBe(true);
    });

    it('stays collapsed after the call narrows below the console breakpoint and widens again, until its chevron expands it', async () => {
      vi.stubGlobal('ResizeObserver', FakeResizeObserver);
      const { f } = await renderWithBoard(undefined, new TestWhiteboardChannel(), 'orb');
      await resizeCall(f, 1000);
      expect(panel(f)).toEqual(expanded);
      click(f, '.surface__toggle');
      await settle();
      expect(panel(f)).toEqual(collapsed);

      // Only the room changed, so the panel comes back as the user left it, with the board out of sight.
      await resizeCall(f, 480);
      expect(panel(f)).toBeNull();
      await resizeCall(f, 1000);
      expect(panel(f)).toEqual(collapsed);
      expect(isShown(f)).toBe(false);

      click(f, '.surface__toggle');
      await settle();
      expect(panel(f)).toEqual(expanded);
      expect(isShown(f)).toBe(true);
    });

    it('comes back expanded when the user closes it with Details while the call is too narrow for it, and opens it again', async () => {
      vi.stubGlobal('ResizeObserver', FakeResizeObserver);
      const { f } = await renderWithBoard(undefined, new TestWhiteboardChannel(), 'orb');
      await resizeCall(f, 1000);
      click(f, '.surface__toggle');
      await settle();
      await resizeCall(f, 480);
      expect(panel(f)).toBeNull();

      // The narrow call's compact dock keeps Details under "More controls".
      click(f, 'mj-realtime-composer button[title="More controls"]');
      await settle();
      details(f, 'Hide the session panels');
      await settle();
      await resizeCall(f, 1000);
      expect(panel(f)).toBeNull();
      details(f, 'Show the session panels');
      await settle();
      expect(panel(f)).toEqual(expanded);
      expect(isShown(f)).toBe(true);
    });

    it('comes back expanded in the live call a reviewed session turns into', async () => {
      // The thread scrolls to what the live call adds to it; jsdom has no scrollIntoView.
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => undefined });
      const review: RealtimeSessionReview = {
        SessionID: 'past-1', AgentID: 'agent-1', AgentName: 'Sage', TargetAgentID: 'agent-1', ConversationID: null,
        Status: 'Closed', CloseReason: null, StartedAt: null, LastActiveAt: null, ClosedAt: null,
        RecordingFileID: null, RecordingStartedAt: null, RecordingMedia: null,
        Turns: [], DelegatedRuns: [], ChannelStates: [], Legs: [], Artifacts: [],
      };
      const session = fakeSession();
      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: unknown) => reported.push(error) } },
        ],
        inputs: { Chrome: 'console', ReviewData: review },
        autoDetect: true,
      });
      await settle();
      // No channel tab is focused in this call, so the expanded panel keeps its normal width.
      const normal = { width: '308px', shows: 'tabs', resizable: true };
      expect(panel(f)).toEqual(normal);
      click(f, '.surface__toggle');
      await settle();
      expect(panel(f)).toEqual(collapsed);

      // "Start live session": the host starts the call, then lets the review go.
      click(f, '.start-live-pill');
      session.active$.next(true);
      f.componentRef.setInput('ReviewData', null);
      await settle();
      expect(panel(f)).toBeNull();
      details(f, 'Show the session panels');
      await settle();
      expect(panel(f)).toEqual(normal);
    });

    it('comes back at the normal width on Activity when the channel whose tab was focused left the call while it was away', async () => {
      // The thread scrolls to the run's card; jsdom has no scrollIntoView.
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => undefined });
      const { f, channels$, progress$ } = await renderWithBoard();
      // A run gives the call its Activity tab; the board's tab is focused, so the panel takes the wide tier.
      progress$.next({ CallID: 'run-1', Step: 'prompt_execution', Message: 'Looking up the plan' });
      await settle();
      expect(activeTab(f)).toBe('Whiteboard');
      expect(panel(f)).toEqual(expanded);

      details(f, 'Hide the session panels');
      await settle();
      channels$.next([]);
      await settle();
      details(f, 'Show the session panels');
      await settle();
      expect(activeTab(f)).toBe('Activity');
      expect(panel(f)).toEqual({ width: '308px', shows: 'tabs', resizable: true });
    });

    it('comes back at the normal width in the live call a reviewed session turns into, when that call has no board', async () => {
      // The thread scrolls to what the live call adds to it; jsdom has no scrollIntoView.
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => undefined });
      // The past session saved a board, so the review opens on its tab and the panel takes the wide tier.
      const review: RealtimeSessionReview = {
        SessionID: 'past-1', AgentID: 'agent-1', AgentName: 'Sage', TargetAgentID: 'agent-1', ConversationID: null,
        Status: 'Closed', CloseReason: null, StartedAt: null, LastActiveAt: null, ClosedAt: null,
        RecordingFileID: null, RecordingStartedAt: null, RecordingMedia: null,
        Turns: [], DelegatedRuns: [], ChannelStates: [{ ChannelName: 'Whiteboard', StateJson: new WhiteboardState().ToJSON() }],
        Legs: [], Artifacts: [],
      };
      const session = fakeSession();
      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: unknown) => reported.push(error) } },
        ],
        inputs: { Chrome: 'console', ReviewData: review },
        autoDetect: true,
      });
      await settle();
      expect(activeTab(f)).toBe('Whiteboard');
      expect(panel(f)).toEqual(expanded);

      // "Start live session" into a call with no Whiteboard channel: the review's board tab has no live board to become.
      click(f, '.start-live-pill');
      session.active$.next(true);
      f.componentRef.setInput('ReviewData', null);
      await settle();
      expect(panel(f)).toBeNull();
      details(f, 'Show the session panels');
      await settle();
      expect(activeTab(f)).toBeUndefined();
      expect(panel(f)).toEqual({ width: '308px', shows: 'tabs', resizable: true });
    });
  });

  describe('picture-in-picture', () => {
    const place = (element: HTMLElement) => [element.style.left, element.style.top, element.style.width, element.style.height];

    it("puts the board in a box from its tab's menu; the box's bar carries the same menu and its tab says where it went", async () => {
      const { f, board } = await renderWithBoard();
      await pick(f, '.s-tab-move', 'Picture-in-picture');
      expect(surface(f).classList.contains('stage-surface--pip')).toBe(true);
      expect(place(surface(f))).toEqual(['664px', '384px', '320px', '200px']);
      expect(surface(f).querySelector('.stage-pip-title')?.textContent?.trim()).toBe('Whiteboard');
      expect(surface(f).querySelector('.stage-pip-bar mj-media-move-menu')).not.toBeNull();
      expect(query(f, '.s-pane__away span')?.textContent?.trim()).toBe('Whiteboard is in picture-in-picture.');
      expect(f.componentInstance.ChannelFocusMode).toBe(false);
      expect(board.Placements).toEqual(['tab', 'pip']);
      expect(lifecycle).toEqual(['bound', 'created']);
    });

    it('saves where the user drags a box', async () => {
      savedLayout = '[{"SurfaceKey":"Whiteboard","Placement":"pip"}]';
      const { f } = await renderWithBoard();
      const bar = surface(f).querySelector('.stage-pip-bar') as HTMLElement;
      bar.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 700, clientY: 400 }));
      bar.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 300, clientY: 100 }));
      bar.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 300, clientY: 100 }));
      await settle();
      expect(savedPipLayouts.at(-1)).toBe('{"Whiteboard":{"X":0.264,"Y":0.14,"W":0.32,"H":0.3333333333333333}}');
      expect(place(surface(f))).toEqual(['264px', '84px', '320px', '200px']);
    });

    it('starts each box where the user last put it', async () => {
      savedLayout = '[{"SurfaceKey":"Whiteboard","Placement":"pip"}]';
      savedPips = '{"Whiteboard":{"X":0.264,"Y":0.14,"W":0.32,"H":0.3333333333333333}}';
      const { f } = await renderWithBoard();
      expect(place(surface(f))).toEqual(['264px', '84px', '320px', '200px']);
    });

    it('Reset layout puts every box back in its corner', async () => {
      savedLayout = '[{"SurfaceKey":"Whiteboard","Placement":"pip"}]';
      savedPips = '{"Whiteboard":{"X":0.1,"Y":0.1,"W":0.3,"H":0.3}}';
      const { f } = await renderWithBoard();
      await pick(f, '.stage-pip-bar mj-media-move-menu', 'Reset layout');
      expect(savedPipLayouts.at(-1)).toBe('{}');
      expect(savedLayouts.at(-1)).toBe('[]');
      expect(surface(f).classList.contains('stage-surface--pip')).toBe(false);
    });
  });

  describe("the camera's picture-in-picture box and the call's controls (#5408)", () => {
    /**
     * Boxes as Chrome lays out the call in orb chrome with the camera on (measured from the real components): the stage,
     * which covers the call, the call's controls along its foot (the "Agent can see" chip and the composer) and End call
     * in them. A narrow call (420 x 640) has no room for the side panel and shows the compact dock; a wide one
     * (960 x 640) shows the strip, beside the side panel while it is open.
     */
    const NARROW = { Stage: new DOMRect(0, 0, 420, 640), Controls: new DOMRect(0, 510.5, 420, 129.5), EndCall: new DOMRect(354, 568, 52, 52) };
    const WIDE = { Stage: new DOMRect(0, 0, 960, 640), Controls: new DOMRect(0, 484.5, 960, 155.5), EndCall: new DOMRect(697.86, 547, 52, 52) };
    const WIDE_BESIDE_PANEL = { Controls: new DOMRect(0, 484.5, 530.61, 155.5), EndCall: new DOMRect(453.17, 547, 52, 52) };

    /** The layout the boxes come from; WIDE switches to WIDE_BESIDE_PANEL while the side panel is open. */
    let layout: typeof NARROW = NARROW;
    const panelOpen = (): boolean => document.querySelector('.call-panel') !== null;
    const controlsBox = (): DOMRect => (layout === WIDE && panelOpen() ? WIDE_BESIDE_PANEL.Controls : layout.Controls);
    const endCallBox = (): DOMRect => (layout === WIDE && panelOpen() ? WIDE_BESIDE_PANEL.EndCall : layout.EndCall);

    /** The resize observers by the element each observes: jsdom has none and lays nothing out. */
    const observers = new Map<Element, ResizeObserverCallback>();
    class FakeResizeObserver {
      constructor(private readonly callback: ResizeObserverCallback) {}
      public observe(target: Element): void {
        observers.set(target, this.callback);
      }
      public unobserve(): void {}
      public disconnect(): void {}
    }

    beforeEach(() => {
      layout = NARROW;
      vi.stubGlobal('ResizeObserver', FakeResizeObserver);
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
      vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
        if (this.tagName === 'MJ-MEDIA-STAGE' || this.classList.contains('call-overlay')) {
          return layout.Stage;
        }
        if (this.classList.contains('call-controls')) {
          return controlsBox();
        }
        return this.matches('mj-realtime-composer button[title="End call"]') ? endCallBox() : new DOMRect(0, 0, 0, 0);
      });
    });

    /** The calls each test rendered. */
    const calls: Array<{ destroy(): void }> = [];

    afterEach(() => {
      // Ended while the video stand-ins are still in place: jsdom pauses a video taken out of the page, and has no pause.
      calls.splice(0).forEach((call) => call.destroy());
      observers.clear();
      vi.unstubAllGlobals();
    });

    /** The call's controls changed size (the side panel opened or closed beside them): the browser tells the stage. */
    const controlsResized = async (f: Awaited<ReturnType<typeof renderWithCamera>>['f']): Promise<void> => {
      const controls = query(f, '.call-controls') as Element;
      observers.get(controls)?.([], {} as ResizeObserver);
      await settle();
    };

    /** The stage needs a live stream identity. jsdom has no MediaStream constructor or media tracks. */
    const emptyStream = (id: string): MediaStream => Object.assign(new EventTarget(), {
      id, active: true, onaddtrack: null, onremovetrack: null,
      getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [],
      getTrackById: () => null, addTrack: () => undefined, removeTrack: () => undefined,
      clone: () => emptyStream(id),
    });

    const renderWithCapture = async (channel: RealtimeCameraChannel | RealtimeScreenShareChannel, states: RealtimeCaptureStates) => {
      const host = { CallElapsed$: new BehaviorSubject('04:16'), Collapse: vi.fn(), ToggleMaximize: vi.fn(), OnOpenFullChatWorkspace: vi.fn(), Maximized: false };
      const control = {
        State$: new BehaviorSubject<SharedSurfaceControlState>({ Available: false, Enabled: false, Message: 'Share this MJ tab to enable control.' }),
        SetEnabled: vi.fn(),
        Revoke: vi.fn(),
      };
      const session = fakeSession();
      session.captures$.next(states);
      const context: RealtimeChannelContext = {
        AgentName: 'Sage',
        Provider: null,
        SendContextNote: () => undefined,
        RequestSave: () => undefined,
        SetFocusMode: () => undefined,
        SaveAsArtifact: async () => null,
        AgentSessionID: 'session-1',
        ExecuteServerAction: async () => null,
        Captures$: session.captures$.asObservable(),
      };
      channel.ApplySurfacePlacement(ReadChannelSurfacePlacement({ Placement: 'pip' }));
      channel.Initialize(context);
      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: FLOATING_CALL_HOST, useValue: host },
          { provide: RealtimeTabControlService, useValue: control },
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: unknown) => reported.push(error) } },
        ],
        inputs: { Chrome: 'orb' },
        autoDetect: true,
      });
      calls.push(f);
      session.channels$.next([channel]);
      await settle();
      session.activity$.next(channel);
      await settle();
      return { f, host, channel, control, ...session };
    };

    const renderWithCamera = () => renderWithCapture(new RealtimeCameraChannel(), {
      ...REALTIME_CAPTURES_OFF,
      Camera: { Status: 'on', Stream: emptyStream('camera') },
    });

    const minimizeShare = 'button[aria-label="Minimize screen share preview"]';
    const restoreShare = 'button[aria-label="Restore screen share preview"]';

    it('keeps labelled call actions available while typing, toggling captions and using the host menu', async () => {
      const { f, host, calls, offers$, state$ } = await renderWithCapture(new RealtimeScreenShareChannel(), REALTIME_CAPTURES_OFF);
      f.componentRef.setInput('FloatingCall', true);
      offers$.next({ Camera: true, Screen: true });
      state$.next('speaking');
      await settle();
      expect(query(f, '.hero__sub')?.textContent).toBe('Speaking');
      await pick(f, '.floating-call-header', 'Compact view');
      expect(query(f, '.compact-call .small-orb')).not.toBeNull();
      await pick(f, '.floating-call-header', 'Maximize');
      expect(host.ToggleMaximize).toHaveBeenCalledOnce();
      click(f, '.floating-dock .captions');
      await settle();
      expect(query(f, '.floating-dock .captions')?.getAttribute('aria-pressed')).toBe('true');
      await pick(f, '.floating-call-header', 'Type a message');
      expect(query(f, '.dock__input')).not.toBeNull();
      expect(query(f, '.compact-call')).toBeNull();
      expect(queryAll(f, '.floating-dock button')).toHaveLength(4);
      click(f, '.floating-dock button:nth-child(2)');
      expect(calls).toEqual(['StartScreenShare:any']);
    });

    it('expands a compact floating call while a ScreenShare prompt is asked and restores compact when declined', async () => {
      const { f, channel, offers$ } = await renderWithCapture(new RealtimeScreenShareChannel(), REALTIME_CAPTURES_OFF);
      f.componentRef.setInput('FloatingCall', true);
      offers$.next({ Camera: true, Screen: true });
      await settle();
      await pick(f, '.floating-call-header', 'Compact view');
      expect(query(f, '.compact-call')).not.toBeNull();
      expect(f.componentInstance.HasPendingCapturePrompt).toBe(false);

      channel.Model.Ask('Need to inspect the error message.');
      await settle();
      expect(f.componentInstance.HasPendingCapturePrompt).toBe(true);
      expect(query(f, '.compact-call')).toBeNull();
      expect(query(f, '[data-surface="ScreenShare"]')?.textContent).toContain('Share your screen');
      expect(query(f, '[data-surface="ScreenShare"]')?.textContent).toContain('Need to inspect the error message.');

      channel.Model.Decline();
      await settle();
      expect(f.componentInstance.HasPendingCapturePrompt).toBe(false);
      expect(query(f, '.compact-call')).not.toBeNull();
    });

    it('expands a compact floating call while a Camera prompt is asked and restores compact when dismissed', async () => {
      const { f, channel, offers$ } = await renderWithCapture(new RealtimeCameraChannel(), REALTIME_CAPTURES_OFF);
      f.componentRef.setInput('FloatingCall', true);
      offers$.next({ Camera: true, Screen: true });
      await settle();
      await pick(f, '.floating-call-header', 'Compact view');
      expect(query(f, '.compact-call')).not.toBeNull();

      channel.Model.Ask('Show me the device label.');
      await settle();
      expect(f.componentInstance.HasPendingCapturePrompt).toBe(true);
      expect(query(f, '.compact-call')).toBeNull();
      expect(query(f, '[data-surface="Camera"]')?.textContent).toContain('Turn on camera');

      channel.Model.Decline();
      await settle();
      expect(f.componentInstance.HasPendingCapturePrompt).toBe(false);
      expect(query(f, '.compact-call')).not.toBeNull();
    });

    it('consolidates floating call identity, permission, preview and stop without minimizing the shared session', async () => {
      const { f, host, control, calls, sources$ } = await renderWithCapture(new RealtimeScreenShareChannel(), {
        ...REALTIME_CAPTURES_OFF, Screen: { Status: 'on', Stream: emptyStream('tab'), Surface: 'tab' },
      });
      f.componentRef.setInput('FloatingCall', true);
      f.componentRef.setInput('AgentName', 'Sage');
      sources$.next([{
        SourceID: 'capture:screen', Label: 'Shared screen', Kind: 'screen', Enabled: true, Active: true, FramesSent: 1,
      }]);
      control.State$.next({ Available: true, Enabled: false, Message: '' });
      await settle();
      expect(query(f, '.floating-call-header')?.textContent).toContain('04:16');
      expect(query(f, '.floating-call-header')?.textContent).toContain('Sage');
      expect(query(f, '.hero__name')).toBeNull();
      expect(query(f, '.source-picker')?.textContent).toContain('Shared screen');
      expect(query(f, '.floating-dock')?.textContent).not.toContain('Share');
      const permission = query(f, '.floating-share [role=switch]') as HTMLInputElement;
      expect(permission.checked).toBe(false);
      expect(control.SetEnabled).not.toHaveBeenCalled();
      permission.click();
      expect(control.SetEnabled).toHaveBeenCalledWith(true, expect.any(Event));
      control.State$.next({ Available: true, Enabled: true, Message: 'Agent control is on.' });
      click(f, restoreShare);
      await settle();
      expect(permission.checked).toBe(true);
      expect(query(f, '.floating-share .tab-control-message')).toBeNull();
      expect(permission.getAttribute('aria-description')).toBe('Agent control is on.');
      click(f, minimizeShare);
      await settle();
      click(f, '.floating-call-header [aria-label=Minimize]');
      expect(host.Collapse).toHaveBeenCalledOnce();
      expect(calls).toEqual([]);
      click(f, '.stop-sharing');
      expect(control.Revoke).toHaveBeenCalledOnce();
      expect(calls).toEqual(['StopScreenShare']);
    });

    it('requests control only from a checkbox click and keeps revoke available through both minimizations', async () => {
      const { f, control, calls, captures$ } = await renderWithCapture(new RealtimeScreenShareChannel(), {
        ...REALTIME_CAPTURES_OFF, Screen: { Status: 'on', Stream: emptyStream('tab'), Surface: 'tab' },
      });
      const checkbox = query(f, '.tab-control input') as HTMLInputElement;
      expect(checkbox.getAttribute('aria-label')).toBe('Allow control of this MJ tab');
      expect(checkbox.disabled).toBe(true);
      expect(checkbox.checked).toBe(false);
      expect(query(f, '.tab-control')?.textContent).toContain('Share this MJ tab to enable control.');
      control.State$.next({ Available: true, Enabled: false, Message: 'The agent can click, type and scroll here.' });
      await settle();
      expect(checkbox.disabled).toBe(false);
      expect(checkbox.checked).toBe(false);
      checkbox.dispatchEvent(new Event('change', { bubbles: true }));
      expect(control.SetEnabled).not.toHaveBeenCalled();
      checkbox.click();
      expect(control.SetEnabled).toHaveBeenCalledWith(true, expect.objectContaining({ type: 'click', target: checkbox }));
      control.State$.next({ Available: true, Enabled: true, Message: 'Agent control is on.' });
      await settle();
      click(f, minimizeShare);
      await settle();
      expect(checkbox.checked).toBe(true);
      expect(query(f, '.tab-control button')?.textContent).toContain('Stop control');
      click(f, '.tab-control button');
      expect(control.Revoke).toHaveBeenCalledOnce();
      f.componentRef.setInput('Hidden', true);
      await settle();
      click(f, '.tab-control-floating button');
      expect(control.Revoke).toHaveBeenCalledTimes(2);
      expect(calls).toEqual([]);
      control.State$.next({ Available: false, Enabled: false, Message: '' });
      captures$.next(REALTIME_CAPTURES_OFF);
      await settle();
      expect(query(f, '.tab-control, .tab-control-floating')).toBeNull();
    });

    it('stops screen capture and revokes control from the chip even while the agent sees the camera', async () => {
      const camera = emptyStream('camera');
      const { f, control, calls, captures$, sources$ } = await renderWithCapture(new RealtimeScreenShareChannel(), {
        Camera: { Status: 'on', Stream: camera },
        Screen: { Status: 'on', Stream: emptyStream('tab'), Surface: 'tab' },
      });
      const cameraSource: VideoSourceState = {
        SourceID: 'capture:camera', Label: 'Camera', Kind: 'camera', Enabled: true, Active: true, FramesSent: 1,
      };
      sources$.next([cameraSource, {
        SourceID: 'capture:screen', Label: 'Shared screen', Kind: 'screen', Enabled: true, Active: false, FramesSent: 0,
      }]);
      control.State$.next({ Available: true, Enabled: true, Message: 'Agent control is on.' });
      await settle();
      expect(query(f, '.perception-chip__trigger')?.textContent).toContain('Agent sees: Camera');
      expect(query(f, '.perception-chip__panel')).toBeNull();
      click(f, '.perception-chip__stop');
      expect(control.Revoke).toHaveBeenCalledOnce();
      expect(calls).toEqual(['StopScreenShare']);
      captures$.next({ ...REALTIME_CAPTURES_OFF, Camera: { Status: 'on', Stream: camera } });
      sources$.next([cameraSource]);
      await settle();
      expect(query(f, '.perception-chip__stop')).toBeNull();
      expect(query(f, '.perception-chip__trigger')?.textContent).toContain('Camera');
    });

    it('hides the checkbox without a host and names the surface the host allows', async () => {
      const { f, control } = await renderWithCapture(new RealtimeScreenShareChannel(), {
        ...REALTIME_CAPTURES_OFF, Screen: { Status: 'on', Stream: emptyStream('tab'), Surface: 'tab' },
      });
      control.State$.next({ Available: false, Enabled: false, Message: '' });
      await settle();
      expect(query(f, '.tab-control')).toBeNull();
      control.State$.next({ Available: true, Enabled: false, Message: 'Control this surface.', Label: 'this application' });
      await settle();
      expect(query(f, '.tab-control input')?.getAttribute('aria-label')).toBe('Allow control of this application');
    });

    it('does not offer tab control for a camera or a shared MJ panel', async () => {
      const { f, captures$ } = await renderWithCamera();
      expect(query(f, '.tab-control')).toBeNull();
      captures$.next({
        ...REALTIME_CAPTURES_OFF, Screen: { Status: 'on', Stream: emptyStream('panel'), PanelLabel: 'Whiteboard' },
      });
      await settle();
      expect(query(f, '.tab-control')).toBeNull();
    });

    it('keeps a shared window live while minimizing into the dock and restores the same preview and focus', async () => {
      const stream = emptyStream('window');
      const { f, calls, channel } = await renderWithCapture(new RealtimeScreenShareChannel(), {
        ...REALTIME_CAPTURES_OFF, Screen: { Status: 'on', Stream: stream, Surface: 'window' },
      });
      const preview = query(f, 'mj-share-preview');
      const surface = query(f, '[data-surface="ScreenShare"]');
      expect(preview).not.toBeNull();
      expect(surface?.querySelector('.stage-pip-bar ' + minimizeShare)).not.toBeNull();
      click(f, minimizeShare);
      await settle();
      expect(surface?.classList.contains('stage-surface--hidden')).toBe(true);
      expect(query(f, '.call-controls .share-preview-bar')?.textContent).toContain('Sharing a window');
      expect(document.activeElement).toBe(query(f, restoreShare));
      expect(channel.Model.View.Source).toEqual({ Kind: 'stream', Stream: stream });
      click(f, restoreShare);
      await settle();
      expect(query(f, 'mj-share-preview')).toBe(preview);
      expect(surface?.classList.contains('stage-surface--pip')).toBe(true);
      expect(document.activeElement).toBe(query(f, minimizeShare));
      expect(query(f, '.share-preview-bar')).toBeNull();
      expect(calls).toEqual([]);
      expect(savedLayouts).toEqual([]);
      expect(savedPipLayouts).toEqual([]);
    });

    it('leaves permission prompts visible and stops only on request, starting the next share expanded', async () => {
      const { f, calls, captures$, channel } = await renderWithCapture(new RealtimeScreenShareChannel(), REALTIME_CAPTURES_OFF);
      channel.Model.Ask('See tab');
      await settle();
      expect(query(f, '.capture__ask')).not.toBeNull();
      expect(query(f, minimizeShare)).toBeNull();
      captures$.next({ ...REALTIME_CAPTURES_OFF, Screen: { Status: 'starting' } });
      await settle();
      expect(query(f, minimizeShare)).toBeNull();
      captures$.next({ ...REALTIME_CAPTURES_OFF, Screen: { Status: 'on', Stream: emptyStream('first'), Surface: 'tab' } });
      await settle();
      click(f, minimizeShare);
      await settle();
      click(f, '.share-preview-bar button[aria-label="Stop sharing"]');
      expect(calls).toEqual(['StopScreenShare']);
      captures$.next(REALTIME_CAPTURES_OFF);
      await settle();
      expect(query(f, '.share-preview-bar')).toBeNull();
      captures$.next({ ...REALTIME_CAPTURES_OFF, Screen: { Status: 'on', Stream: emptyStream('next') } });
      await settle();
      expect(query(f, minimizeShare)).not.toBeNull();
      expect(query(f, '.share-preview-bar')).toBeNull();
    });

    /** The camera's box, as the stage placed it. */
    const cameraBox = (f: Awaited<ReturnType<typeof renderWithCamera>>['f']): DOMRect => {
      const element = query(f, '[data-surface="Camera"]') as HTMLElement;
      const [left, top, width, height] = [element.style.left, element.style.top, element.style.width, element.style.height].map(parseFloat);
      return new DOMRect(left, top, width, height);
    };
    const place = (box: DOMRect): number[] => [box.left, box.top, box.width, box.height];
    const covers = (a: DOMRect, b: DOMRect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

    it('starts clear of End call and the rest of the controls, with the camera on and no side panel', async () => {
      const { f } = await renderWithCamera();
      expect(query(f, '.call-panel')).toBeNull();
      expect(query(f, '[data-surface="Camera"]')?.classList.contains('stage-surface--pip')).toBe(true);
      expect(query(f, minimizeShare)).toBeNull();
      expect(covers(cameraBox(f), NARROW.EndCall)).toBe(false);
      expect(covers(cameraBox(f), NARROW.Controls)).toBe(false);
      // Still in the bottom-right corner's column, 16 px above the controls.
      expect(place(cameraBox(f))).toEqual([84, 294.5, 320, 200]);
    });

    it('keeps its corner over the side panel while it is open, and moves above the controls when the user closes the panel', async () => {
      layout = WIDE;
      const { f } = await renderWithCamera();
      expect(query(f, '.call-panel')).not.toBeNull();
      await controlsResized(f);
      expect(place(cameraBox(f))).toEqual([624, 424, 320, 200]);
      expect(covers(cameraBox(f), WIDE_BESIDE_PANEL.Controls)).toBe(false);

      click(f, 'mj-realtime-agent-banner button[title="Hide the session panels"]');
      await settle();
      await controlsResized(f);
      expect(query(f, '.call-panel')).toBeNull();
      expect(covers(cameraBox(f), WIDE.EndCall)).toBe(false);
      expect(covers(cameraBox(f), WIDE.Controls)).toBe(false);
      expect(place(cameraBox(f))).toEqual([624, 268.5, 320, 200]);
    });

    /** Where the user drags the box in these tests: down over the controls, End call included. */
    const MOVED = { X: 64 / 420, Y: 425 / 640, W: 320 / 420, H: 200 / 640 };

    it('stays where the user drags it, over the controls or not, and saves that place', async () => {
      const { f } = await renderWithCamera();
      const bar = query(f, '[data-surface="Camera"] .stage-pip-bar') as HTMLElement;
      bar.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 200, clientY: 310 }));
      bar.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 180, clientY: 440.5 }));
      bar.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 180, clientY: 440.5 }));
      await settle();
      expect(place(cameraBox(f))).toEqual([64, 425, 320, 200]);
      expect(covers(cameraBox(f), NARROW.EndCall)).toBe(true);
      expect(JSON.parse(savedPipLayouts.at(-1) ?? '{}')).toEqual({ Camera: MOVED });
      await controlsResized(f);
      expect(place(cameraBox(f))).toEqual([64, 425, 320, 200]);
    });

    it('starts where the user last put it, over the controls or not', async () => {
      savedPips = JSON.stringify({ Camera: MOVED });
      const { f } = await renderWithCamera();
      expect(place(cameraBox(f))).toEqual([64, 425, 320, 200]);
    });
  });

  describe("the composer's Camera and Share", () => {
    const composerButton = (f: Awaited<ReturnType<typeof renderWithBoard>>['f'], title: string) =>
      query(f, `mj-realtime-composer mj-media-controls button[title="${title}"]`) as HTMLButtonElement | null;

    it('shows neither while the call offers neither', async () => {
      const { f } = await renderWithBoard();
      expect(query(f, 'mj-realtime-composer mj-media-controls')).not.toBeNull();
      expect(composerButton(f, 'Turn on camera')).toBeNull();
      expect(composerButton(f, 'Share screen')).toBeNull();
    });

    it('shows them once the call offers them, and starts and stops the camera through the session', async () => {
      const { f, offers$, captures$, calls } = await renderWithBoard();
      offers$.next({ Camera: true, Screen: true });
      await settle();
      expect(composerButton(f, 'Turn on camera')?.classList.contains('mj-btn--secondary')).toBe(true);
      composerButton(f, 'Turn on camera')?.click();
      captures$.next({ ...REALTIME_CAPTURES_OFF, Camera: { Status: 'starting' } });
      await settle();
      composerButton(f, 'Turn off camera')?.click();
      expect(calls).toEqual(['StartCamera', 'StopCamera']);
    });

    it('asks the session to share from the More menu, and to stop from the bar while sharing', async () => {
      const { f, offers$, captures$, calls } = await renderWithBoard();
      offers$.next({ Camera: false, Screen: true });
      await settle();
      expect(composerButton(f, 'Share screen')).toBeNull();
      (query(f, 'mj-realtime-composer button[title="More controls"]') as HTMLButtonElement).click();
      await settle();
      (overlayQueryAll('mj-menu-item') as HTMLElement[]).find((item) => item.textContent?.trim() === 'Share your screen')?.click();
      captures$.next({ ...REALTIME_CAPTURES_OFF, Screen: { Status: 'on' } });
      await settle();
      composerButton(f, 'Stop sharing')?.click();
      expect(calls).toEqual(['StartScreenShare:any', 'StopScreenShare']);
    });
  });

  describe("the composer's device menu (#5371)", () => {
    const BUILT_IN_MIC: MediaDevice = { DeviceID: 'mic-built-in', Kind: 'microphone', Label: 'Built-in Microphone', GroupID: 'laptop' };
    const HEADSET: MediaDevice = { DeviceID: 'mic-headset', Kind: 'microphone', Label: 'USB Headset', GroupID: 'headset' };
    const BUILT_IN_CAMERA: MediaDevice = { DeviceID: 'cam-built-in', Kind: 'camera', Label: 'Built-in Camera', GroupID: 'laptop' };
    const DESK_CAMERA: MediaDevice = { DeviceID: 'cam-desk', Kind: 'camera', Label: 'Desk Camera', GroupID: 'desk' };
    const MICROPHONE: RealtimeMicrophoneState = { DeviceID: 'mic-built-in', Devices: [BUILT_IN_MIC, HEADSET] };
    const CAMERA_ON: RealtimeCaptureState = {
      Status: 'on',
      Stream: { id: 'camera', getTracks: () => [] } as unknown as MediaStream,
      DeviceID: 'cam-desk',
      Devices: [BUILT_IN_CAMERA, DESK_CAMERA],
    };

    type Fixture = Awaited<ReturnType<typeof renderWithBoard>>['f'];
    const chevron = (f: Fixture, title: string) => query(f, `mj-realtime-composer mj-media-controls button[title="${title}"]`) as HTMLButtonElement | null;
    const selects = (f: Fixture) => queryAll(f, 'mj-realtime-composer .devices select') as HTMLSelectElement[];
    const options = (select: HTMLSelectElement) => Array.from(select.options).map((o) => o.textContent?.trim());
    const pickIn = (select: HTMLSelectElement, deviceId: string): void => {
      select.value = deviceId;
      select.dispatchEvent(new Event('change'));
    };

    it('has no chevron while the call lists no microphone', async () => {
      const { f } = await renderWithBoard();
      expect(query(f, 'mj-realtime-composer mj-media-controls')).not.toBeNull();
      expect(query(f, 'mj-realtime-composer .microphone__devices')).toBeNull();
    });

    it("lists the call's microphones, and its cameras while the camera is open, with the ones in use picked", async () => {
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
      const { f, microphone$, captures$ } = await renderWithBoard();
      microphone$.next(MICROPHONE);
      await settle();
      chevron(f, 'Choose microphone')?.click();
      await settle();
      expect(selects(f).map(options)).toEqual([['Built-in Microphone', 'USB Headset']]);
      expect(selects(f)[0].value).toBe('mic-built-in');

      captures$.next({ ...REALTIME_CAPTURES_OFF, Camera: CAMERA_ON });
      await settle();
      expect(chevron(f, 'Choose microphone and camera')?.getAttribute('aria-expanded')).toBe('true');
      expect(selects(f).map(options)).toEqual([
        ['Built-in Microphone', 'USB Headset'],
        ['Built-in Camera', 'Desk Camera'],
      ]);
      expect(selects(f)[1].value).toBe('cam-desk');

      captures$.next(REALTIME_CAPTURES_OFF);
      await settle();
      expect(selects(f).map(options)).toEqual([['Built-in Microphone', 'USB Headset']]);
    });

    it('switches the picked microphone and camera through the session, and says a control was used', async () => {
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
      const { f, microphone$, captures$, calls } = await renderWithBoard();
      const used: string[] = [];
      f.componentInstance.ControlInvoked.subscribe((control: string) => used.push(control));
      microphone$.next(MICROPHONE);
      captures$.next({ ...REALTIME_CAPTURES_OFF, Camera: CAMERA_ON });
      await settle();
      chevron(f, 'Choose microphone and camera')?.click();
      await settle();

      pickIn(selects(f)[0], 'mic-headset');
      pickIn(selects(f)[1], 'cam-built-in');
      await settle();

      expect(calls).toEqual(['SwitchMicrophone:mic-headset', 'SwitchCamera:cam-built-in']);
      expect(used).toEqual(['devices', 'devices']);
    });

    it('shows the pick while the microphone switches, then the one in use: the new one, or the old one when the new one could not open', async () => {
      const { f, microphone$, holdSwitch } = await renderWithBoard();
      microphone$.next(MICROPHONE);
      await settle();
      chevron(f, 'Choose microphone')?.click();
      await settle();

      // The headset could not open: the call stays on the built-in microphone.
      let release = holdSwitch();
      pickIn(selects(f)[0], 'mic-headset');
      await settle();
      expect(f.componentInstance.SelectedMicrophoneID).toBe('mic-headset');
      release();
      await settle();
      expect(f.componentInstance.SelectedMicrophoneID).toBe('mic-built-in');
      expect(selects(f)[0].value).toBe('mic-built-in');

      // The headset opened: the call names it.
      release = holdSwitch();
      pickIn(selects(f)[0], 'mic-headset');
      await settle();
      microphone$.next({ ...MICROPHONE, DeviceID: 'mic-headset' });
      release();
      await settle();
      expect(f.componentInstance.SelectedMicrophoneID).toBe('mic-headset');
      expect(selects(f)[0].value).toBe('mic-headset');
    });

    it('switches nothing for the device in use', async () => {
      const { f, microphone$, calls } = await renderWithBoard();
      microphone$.next(MICROPHONE);
      await settle();
      await f.componentInstance.OnDeviceSelected({ Kind: 'microphone', DeviceID: 'mic-built-in' });
      await f.componentInstance.OnDeviceSelected({ Kind: 'speaker', DeviceID: 'speaker-built-in' });
      expect(calls).toEqual([]);
    });
  });

  describe('the notice while no microphone works (#5406)', () => {
    const BUILT_IN_MIC: MediaDevice = { DeviceID: 'mic-built-in', Kind: 'microphone', Label: 'Built-in Microphone', GroupID: 'laptop' };
    const HEADSET: MediaDevice = { DeviceID: 'mic-headset', Kind: 'microphone', Label: 'USB Headset', GroupID: 'headset' };
    const WORKING: RealtimeMicrophoneState = { DeviceID: 'mic-built-in', Devices: [BUILT_IN_MIC, HEADSET] };
    /** The call lost its microphone: the switch and the fallback to the default both failed. */
    const LOST: RealtimeMicrophoneState = { Devices: [BUILT_IN_MIC, HEADSET], Failure: 'in-use' };
    const LOST_LINE = "Sage can't hear you: no microphone is working. Connect one, or choose one from the arrow next to the microphone button.";
    const BLOCKED_LINE =
      "Sage can't hear you: the browser blocked the microphone. Allow it for this site, then choose it from the arrow next to the microphone button.";

    /** A live call fronting Sage, in the given chrome; the test publishes the call's microphone. */
    const renderCall = async (chrome: 'orb' | 'console' = 'console', inputs: Record<string, unknown> = {}) => {
      const session = fakeSession();
      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: unknown) => reported.push(error) } },
        ],
        inputs: { Chrome: chrome, AgentName: 'Sage', ...inputs },
        autoDetect: true,
      });
      await settle();
      return { f, ...session };
    };
    type Fixture = Awaited<ReturnType<typeof renderCall>>['f'];
    const noticeOf = (f: Fixture): HTMLElement | null => query(f, 'mj-alert.call-microphone-notice') as HTMLElement | null;
    const microphoneSelect = (f: Fixture): HTMLSelectElement => query(f, 'mj-realtime-composer .devices select') as HTMLSelectElement;

    it('follows a mute change from the minimized bar without emitting another action', async () => {
      const { f, service } = await renderCall('orb');
      const changed = vi.fn();
      f.componentInstance.MuteChanged.subscribe(changed);
      service.MicrophoneMuted$.next(true);
      await settle();
      expect(f.componentInstance.Muted).toBe(true);
      expect(f.componentInstance.FocusPillMuted).toBe(true);
      service.MicrophoneMuted$.next(false);
      await settle();
      expect(f.componentInstance.Muted).toBe(false);
      expect(f.componentInstance.FocusPillMuted).toBe(false);
      expect(changed).not.toHaveBeenCalled();
    });

    it('says under the banner, as an alert with no dismiss button, that the agent cannot hear the user', async () => {
      const { f, microphone$ } = await renderCall();
      microphone$.next(WORKING);
      await settle();
      expect(noticeOf(f)).toBeNull();

      microphone$.next(LOST);
      await settle();
      const notice = noticeOf(f);
      expect(notice?.textContent?.trim()).toBe(LOST_LINE);
      expect(notice?.getAttribute('role')).toBe('alert');
      expect(notice?.classList.contains('mj-alert--warning')).toBe(true);
      expect(notice?.classList.contains('mj-alert--sm')).toBe(true);
      expect(notice?.querySelector('.mj-alert__icon')?.classList.contains('fa-microphone-slash')).toBe(true);
      expect(notice?.querySelector('.mj-alert__dismiss')).toBeNull();
      expect(notice?.previousElementSibling?.tagName).toBe('MJ-REALTIME-AGENT-BANNER');
    });

    it('says to allow the microphone first when the browser blocked it, in the orb chrome too', async () => {
      const { f, microphone$ } = await renderCall('orb');
      microphone$.next({ ...LOST, Failure: 'denied' });
      await settle();
      expect(query(f, '.hero')).not.toBeNull();
      expect(noticeOf(f)?.textContent?.trim()).toBe(BLOCKED_LINE);
    });

    it('opens a picked microphone through the session, stays while none opens, and goes once one is on', async () => {
      const { f, microphone$, calls } = await renderCall();
      microphone$.next(LOST);
      await settle();
      (query(f, 'mj-realtime-composer button[title="Choose microphone"]') as HTMLButtonElement).click();
      await settle();
      expect(microphoneSelect(f).value).toBe('');

      // The headset cannot open either: the call still has no microphone, and says so.
      microphoneSelect(f).value = 'mic-headset';
      microphoneSelect(f).dispatchEvent(new Event('change'));
      await settle();
      expect(calls).toEqual(['SwitchMicrophone:mic-headset']);
      expect(noticeOf(f)?.textContent?.trim()).toBe(LOST_LINE);
      expect(f.componentInstance.SelectedMicrophoneID).toBeNull();

      // It opens on the next pick: the call names it, and the notice goes.
      microphoneSelect(f).value = 'mic-headset';
      microphoneSelect(f).dispatchEvent(new Event('change'));
      microphone$.next({ DeviceID: 'mic-headset', Devices: [BUILT_IN_MIC, HEADSET] });
      await settle();
      expect(calls).toEqual(['SwitchMicrophone:mic-headset', 'SwitchMicrophone:mic-headset']);
      expect(noticeOf(f)).toBeNull();
      expect(microphoneSelect(f).value).toBe('mic-headset');
    });

    it('goes when the call ends', async () => {
      const { f, microphone$ } = await renderCall();
      microphone$.next(LOST);
      await settle();
      expect(noticeOf(f)).not.toBeNull();
      microphone$.next(REALTIME_MICROPHONE_NONE);
      await settle();
      expect(noticeOf(f)).toBeNull();
    });

    it('says nothing in review', async () => {
      const review: RealtimeSessionReview = {
        SessionID: 'past-1', AgentID: 'agent-1', AgentName: 'Sage', TargetAgentID: 'agent-1', ConversationID: null,
        Status: 'Closed', CloseReason: null, StartedAt: null, LastActiveAt: null, ClosedAt: null,
        RecordingFileID: null, RecordingStartedAt: null, RecordingMedia: null,
        Turns: [], DelegatedRuns: [], ChannelStates: [], Legs: [], Artifacts: [],
      };
      const { f, microphone$ } = await renderCall('console', { ReviewData: review });
      microphone$.next(LOST);
      await settle();
      expect(f.componentInstance.IsReviewing).toBe(true);
      expect(noticeOf(f)).toBeNull();
    });

    it('has no axe violations while it shows', async () => {
      const { f, microphone$ } = await renderCall();
      microphone$.next(LOST);
      await settle();
      expect(noticeOf(f)).not.toBeNull();
      await ExpectNoAxeViolations(f);
    });
  });

  describe('the Share menu\'s "This panel"', () => {
    /** A whiteboard whose surface the user may share on its own, as the real one's. */
    class ShareableWhiteboardChannel extends TestWhiteboardChannel {
      public override get SurfaceShareable(): boolean {
        return true;
      }
    }

    /** Desktop Chrome as the share-panel registry sees it. No IntersectionObserver, so every panel counts as on screen. */
    const stubPanelShareSupport = (): void => {
      const getDisplayMedia = async (): Promise<MediaStream> => {
        throw new Error('No picker in these tests.');
      };
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });
      vi.stubGlobal('CropTarget', { fromElement: async () => ({}) });
      vi.stubGlobal('IntersectionObserver', undefined);
    };

    /** A panel of the page outside the call, such as an app's dashboard. */
    const outsidePanel = (): HTMLElement => {
      const element = document.createElement('section');
      element.className = 'sample-panel';
      return document.body.appendChild(element);
    };

    afterEach(() => {
      vi.unstubAllGlobals();
      Reflect.deleteProperty(navigator, 'mediaDevices');
      document.querySelectorAll('.sample-panel').forEach((element) => element.remove());
    });

    const menuLabels = (menu: string): string[] =>
      (overlayQueryAll(`${menu} mj-menu-item`) as HTMLElement[]).map((item) => item.textContent?.trim() ?? '');
    const menuItem = (menu: string, label: string): HTMLElement | undefined =>
      (overlayQueryAll(`${menu} mj-menu-item`) as HTMLElement[]).find((item) => item.textContent?.trim() === label);

    /** Opens the composer's More menu, which holds the share choices, offering a share as the call does. */
    const openShareMenu = async (f: Awaited<ReturnType<typeof renderWithBoard>>['f'], offers$: Awaited<ReturnType<typeof renderWithBoard>>['offers$']) => {
      offers$.next({ Camera: false, Screen: true });
      await settle();
      (query(f, 'mj-realtime-composer button[title="More controls"]') as HTMLButtonElement).click();
      await settle();
    };

    /** Opens "Share a panel" in the open More menu and picks a panel. */
    const pickPanel = async (label: string): Promise<void> => {
      menuItem('mj-menu', 'Share a panel')?.click();
      await settle();
      menuItem('mj-menu[aria-label="This panel"]', label)?.click();
      await settle();
    };

    it('lists the panels on screen in page order, leaving out one that holds the call, and shares the picked one by its name', async () => {
      stubPanelShareSupport();
      const dashboard = outsidePanel();
      const { f, offers$, calls, sharedPanels } = await renderWithBoard(undefined, new ShareableWhiteboardChannel());
      const registry = TestBed.inject(SharePanelRegistry);
      registry.Register(dashboard, 'Sample dashboard', 'fa-solid fa-chart-line');
      registry.Register(document.body, 'Main content');
      await openShareMenu(f, offers$);

      menuItem('mj-menu', 'Share a panel')?.click();
      await settle();
      expect(menuLabels('mj-menu[aria-label="This panel"]')).toEqual(['Sample dashboard', 'Whiteboard']);
      menuItem('mj-menu[aria-label="This panel"]', 'Whiteboard')?.click();
      expect(calls).toEqual(['StartScreenShare:panel:Whiteboard']);
      expect(sharedPanels).toEqual([query(f, '.stage-frame[aria-label="Whiteboard"]')]);
    });

    it('stops the share when the shared panel goes away, and not when another one does', async () => {
      stubPanelShareSupport();
      const dashboard = outsidePanel();
      const { f, offers$, captures$, channels$, calls } = await renderWithBoard(undefined, new ShareableWhiteboardChannel());
      const other = TestBed.inject(SharePanelRegistry).Register(dashboard, 'Sample dashboard');
      await openShareMenu(f, offers$);
      await pickPanel('Whiteboard');
      captures$.next({ ...REALTIME_CAPTURES_OFF, Screen: { Status: 'on', PanelLabel: 'Whiteboard' } });
      await settle();

      other.Unregister();
      expect(calls).toEqual(['StartScreenShare:panel:Whiteboard']);
      channels$.next([]);
      await settle();
      expect(calls).toEqual(['StartScreenShare:panel:Whiteboard', 'StopScreenShare']);
    });

    it('leaves alone a share that is already over when its panel goes away', async () => {
      stubPanelShareSupport();
      const { f, offers$, captures$, channels$, calls } = await renderWithBoard(undefined, new ShareableWhiteboardChannel());
      await openShareMenu(f, offers$);
      await pickPanel('Whiteboard');
      captures$.next({ ...REALTIME_CAPTURES_OFF, Screen: { Status: 'on', PanelLabel: 'Whiteboard' } });
      await settle();
      captures$.next(REALTIME_CAPTURES_OFF);
      await settle();

      channels$.next([]);
      await settle();
      expect(calls).toEqual(['StartScreenShare:panel:Whiteboard']);
    });

    it('shares nothing when the picked panel went away since the menu listed it', async () => {
      stubPanelShareSupport();
      const { f, calls } = await renderWithBoard(undefined, new ShareableWhiteboardChannel());
      const gone = TestBed.inject(SharePanelRegistry).Register(outsidePanel(), 'Sample dashboard');
      gone.Unregister();
      f.componentInstance.OnShareRequested({ Kind: 'panel', PanelKey: gone.Key });
      await settle();
      expect(calls).toEqual([]);
    });

    it("does not offer a channel's surface unless its channel opts in", async () => {
      stubPanelShareSupport();
      const { f, offers$ } = await renderWithBoard();
      await openShareMenu(f, offers$);
      expect(menuLabels('mj-menu')).toEqual(['Share your screen', 'Type a message']);
    });

    it('offers no This panel where the browser cannot share a single panel', async () => {
      const { f, offers$ } = await renderWithBoard(undefined, new ShareableWhiteboardChannel());
      await openShareMenu(f, offers$);
      expect(menuLabels('mj-menu')).toEqual(['Share your screen', 'Type a message']);
    });
  });

  describe('the "Agent can see" chip', () => {
    it('stays hidden by default when only background surface bridges exist and no camera or screen is shared', async () => {
      const { f, sources$ } = await renderWithBoard();
      sources$.next([{
        SourceID: 'Whiteboard#1',
        Label: 'Whiteboard',
        Kind: 'surface',
        Enabled: true,
        Active: true,
        FramesSent: 1,
      }]);
      await settle();
      expect(query(f, '.perception-chip__trigger')).toBeNull();
    });

    it("passes the user's pick of the source the agent sees, and the return to the call's choice, to the session", async () => {
      const { f, sources$, calls } = await renderWithBoard();
      const state = (id: string, label: string, active: boolean, picked = false): VideoSourceState => ({
        SourceID: id,
        Label: label,
        Kind: 'camera',
        Enabled: true,
        Active: active,
        FramesSent: 0,
        ...(picked ? { Picked: true } : {}),
      });
      sources$.next([state('capture:camera', 'Camera', true), state('capture:screen', 'Shared screen', false)]);
      await settle();
      (query(f, '.perception-chip__trigger') as HTMLButtonElement).click();
      await settle();
      (query(f, '.perception-chip__pick') as HTMLButtonElement).click();
      sources$.next([state('capture:camera', 'Camera', false), state('capture:screen', 'Shared screen', true, true)]);
      await settle();
      (query(f, '.perception-chip__auto') as HTMLButtonElement).click();
      expect(calls).toEqual(['SelectVideoSource:capture:screen', 'SelectVideoSource:null']);
    });
  });

  describe('the camera check', () => {
    const checking: RealtimeCaptureState = {
      Status: 'starting',
      Checking: true,
      Stream: { id: 'camera', getTracks: () => [] } as unknown as MediaStream,
      DeviceID: 'cam-1',
      Devices: [
        { DeviceID: 'cam-1', Kind: 'camera', Label: 'Front camera', GroupID: 'laptop' },
        { DeviceID: 'cam-2', Kind: 'camera', Label: 'Desk camera', GroupID: 'desk' },
      ],
    };

    it('shows the check over the call while the camera waits for it, and answers through the session', async () => {
      vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
      vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
      const { f, captures$, calls } = await renderWithBoard();
      expect(query(f, 'mj-realtime-camera-check-card')).toBeNull();
      captures$.next({ ...REALTIME_CAPTURES_OFF, Camera: checking });
      await settle();
      expect(query(f, 'mj-realtime-camera-check-card .mj-dialog-title')?.textContent?.trim()).toBe('Check your camera');
      const select = query(f, 'mj-realtime-camera-check-card select') as HTMLSelectElement;
      select.value = 'cam-2';
      select.dispatchEvent(new Event('change'));
      (query(f, 'mj-realtime-camera-check-card .check__confirm') as HTMLButtonElement).click();
      (query(f, 'mj-realtime-camera-check-card .check__cancel') as HTMLButtonElement).click();
      expect(calls).toEqual(['SwitchCamera:cam-2', 'ConfirmCamera', 'StopCamera']);
      captures$.next({ ...REALTIME_CAPTURES_OFF, Camera: { Status: 'on', Stream: checking.Stream } });
      await settle();
      expect(query(f, 'mj-realtime-camera-check-card')).toBeNull();
    });
  });

  describe("the channel's placement (its registry row's UIConfig)", () => {
    /** Opens a "Move to…" menu and lists its items. */
    const menuItems = async (f: Awaited<ReturnType<typeof renderWithBoard>>['f'], menuSelector: string): Promise<Array<string | undefined>> => {
      (query(f, `${menuSelector} button`) as HTMLButtonElement).click();
      await settle();
      const items = (overlayQueryAll('mj-menu-item') as HTMLElement[]).map((item) => item.textContent?.trim());
      clearOverlayContainers();
      return items;
    };

    it('starts the board in a box when its channel places it there, and offers no tab when the channel allows none', async () => {
      const { f, board } = await renderWithBoard({ Default: 'pip', Allowed: ['stage', 'pip', 'hidden'] });
      expect(surface(f).classList.contains('stage-surface--pip')).toBe(true);
      expect(query(f, '.s-pane__away span')?.textContent?.trim()).toBe('Whiteboard is in picture-in-picture.');
      expect(query(f, '.s-pane__away button')).toBeNull();
      expect(await menuItems(f, '.stage-pip-bar mj-media-move-menu')).toEqual(['Stage', 'Picture-in-picture', 'Hide', 'Reset layout']);
      expect(board.Placements).toEqual(['pip']);
      expect(savedLayouts).toEqual([]);
    });

    it('sends the board back to its box, not a tab, when the user leaves the stage', async () => {
      const { f, board } = await renderWithBoard({ Default: 'pip', Allowed: ['stage', 'pip', 'hidden'] });
      await pick(f, '.stage-pip-bar mj-media-move-menu', 'Stage');
      expect(f.componentInstance.ChannelFocusMode).toBe(true);
      expect(await menuItems(f, '.board-focus-pill mj-media-move-menu')).toEqual(['Stage', 'Picture-in-picture', 'Hide', 'Reset layout']);
      click(f, '.board-focus-pill__btn[title="Show thread"]');
      await settle();
      expect(f.componentInstance.ChannelFocusMode).toBe(false);
      expect(surface(f).classList.contains('stage-surface--pip')).toBe(true);
      expect(savedLayouts.at(-1)).toBe('[{"SurfaceKey":"Whiteboard","Placement":"pip"}]');
      expect(board.Placements).toEqual(['pip', 'stage', 'pip']);
    });

    it('sends the board back to its box when the channel lets go of the stage', async () => {
      const { f, board, focus$ } = await renderWithBoard({ Default: 'pip', Allowed: ['stage', 'pip', 'hidden'] });
      focus$.next({ Channel: board, Focused: true });
      await settle();
      expect(f.componentInstance.ChannelFocusMode).toBe(true);
      focus$.next({ Channel: board, Focused: false });
      await settle();
      expect(f.componentInstance.ChannelFocusMode).toBe(false);
      expect(surface(f).classList.contains('stage-surface--pip')).toBe(true);
    });
  });

  describe('the Avatar channel', () => {
    /** Frame callbacks the avatar tile's video registered: jsdom has none of its own. */
    let frames: Array<() => void> = [];

    beforeEach(() => {
      frames = [];
      Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
        configurable: true,
        value: (callback: () => void) => frames.push(callback),
      });
      Object.defineProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback', { configurable: true, value: () => undefined });
    });

    afterEach(() => {
      Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback');
      Reflect.deleteProperty(HTMLVideoElement.prototype, 'cancelVideoFrameCallback');
    });

    /** A player source that records where it was attached. */
    const player = () => {
      const attached: HTMLVideoElement[] = [];
      const source: MediaVideoSource = { Kind: 'element', Attach: (element) => (attached.push(element), () => undefined) };
      return { source, attached };
    };

    /**
     * A call with the Avatar channel in it, placed as its registry row places it, and the agent's video the test sends.
     * Other channels (a whiteboard) can join it.
     */
    const renderWithAvatar = async (chrome: 'orb' | 'console' = 'console', others: BaseRealtimeChannelClient[] = []) => {
      const session = fakeSession();
      const video$ = new BehaviorSubject<MediaVideoSource | null>(null);
      const avatar = new RealtimeAvatarChannel();
      avatar.ApplySurfacePlacement(ReadChannelSurfacePlacement({ Placement: 'stage' }));
      avatar.Initialize({
        AgentName: 'Sage',
        Provider: null,
        SendContextNote: () => undefined,
        RequestSave: () => undefined,
        SetFocusMode: () => undefined,
        SaveAsArtifact: async () => null,
        AgentSessionID: 'session-1',
        ExecuteServerAction: async () => null,
        AgentVideo$: video$.asObservable(),
        ConnectionState$: session.service.ConnectionState$,
      });
      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: unknown) => reported.push(error) } },
        ],
        inputs: { Chrome: chrome },
        autoDetect: true,
      });
      session.channels$.next([avatar, ...others]);
      await settle();
      /** The agent's video arrives, the runtime marks the Avatar as used, and the video's first frame shows. */
      const sendVideo = async () => {
        const video = player();
        video$.next(video.source);
        session.activity$.next(avatar);
        await settle();
        const pending = frames;
        frames = [];
        pending.forEach((callback) => callback());
        await settle();
        return video;
      };
      return { f, avatar, video$, sendVideo, ...session };
    };

    const avatarBox = (f: Awaited<ReturnType<typeof renderWithAvatar>>['f']): HTMLElement | null => query(f, '[data-surface="Avatar"]') as HTMLElement | null;
    const place = (element: HTMLElement | null) => [element?.style.left, element?.style.top, element?.style.width, element?.style.height];

    it('shows nothing of the avatar while the agent sends no video', async () => {
      const { f } = await renderWithAvatar();
      expect(avatarBox(f)).toBeNull();
      expect(f.componentInstance.ChannelFocusMode).toBe(false);
      expect(query(f, '.call-presenter--on')).toBeNull();
    });

    it("puts the agent's video above the thread in the console, labelled as AI-generated, without the focus layout", async () => {
      const { f, sendVideo } = await renderWithAvatar('console');
      const { attached } = await sendVideo();
      expect(f.componentInstance.PresenterOnStage).toBe(true);
      expect(f.componentInstance.ChannelFocusMode).toBe(false);
      expect(query(f, '.board-focus-pill')).toBeNull();
      expect(avatarBox(f)?.classList.contains('stage-surface--in-slot')).toBe(true);
      expect(place(avatarBox(f))).toEqual(['240px', '64px', '126px', '168px']);
      expect(query(f, 'mj-realtime-avatar-surface .tile__chip')?.textContent?.trim()).toBe('AI-generated video');
      expect(attached).toHaveLength(1);
    });

    it("puts the agent's video in the orb's place in the hero", async () => {
      const { f, sendVideo } = await renderWithAvatar('orb');
      expect(query(f, '.hero__orb')).not.toBeNull();
      await sendVideo();
      expect(query(f, '.hero__orb')).toBeNull();
      expect(query(f, '.hero__name')).toBeNull();
      expect(query(f, '.hero__sub')).toBeNull();
      expect(query(f, '.hero[role="status"] .hero__sr')?.textContent?.trim()).toBe('Listening');
      expect(queryAll(f, 'mj-realtime-avatar-surface .tile__chip').map((c) => c.textContent?.trim())).toEqual(['AI-generated video', 'Listening']);
      expect(place(avatarBox(f))).toEqual(['300px', '80px', '300px', '400px']);
      expect(f.componentInstance.ChannelFocusMode).toBe(false);
    });

    it('does not open the panel when the video arrives', async () => {
      const { f, sendVideo } = await renderWithAvatar('console');
      await sendVideo();
      expect(f.componentInstance.DetailsPeek).toBe(false);
    });

    it("moves the avatar from its own menu, and the hero's orb comes back", async () => {
      const { f, sendVideo } = await renderWithAvatar('orb');
      await sendVideo();
      await pick(f, '.stage-presenter-move', 'Picture-in-picture');
      expect(avatarBox(f)?.classList.contains('stage-surface--pip')).toBe(true);
      expect(f.componentInstance.PresenterOnStage).toBe(false);
      expect(query(f, '.hero__orb')).not.toBeNull();
      expect(savedLayouts.at(-1)).toBe('[{"SurfaceKey":"Avatar","Placement":"pip"}]');
    });

    it('keeps the conversation and the typing box when the video arrives after the box was opened with captions on (#6120)', async () => {
      const { f, sendVideo } = await renderWithAvatar('orb');
      f.componentInstance.SetCaptions(true);
      await settle();
      expect(query(f, 'mj-realtime-session-thread')).not.toBeNull();
      f.componentInstance.OnComposerOpenChanged(true);
      await settle();
      await sendVideo();
      expect(f.componentInstance.PresenterOnStage).toBe(true);
      expect(f.componentInstance.ComposerOpen).toBe(true);
      expect(query(f, 'mj-realtime-session-thread')).not.toBeNull();
    });

    describe('captions over the video', () => {
      const caption = (f: Awaited<ReturnType<typeof renderWithAvatar>>['f']) => query(f, '.hero__caption')?.textContent?.replace(/\s+/g, ' ').trim();

      it('keeps the hero with captions on, and runs the newest caption over the video, the user marked as you', async () => {
        const { f, sendVideo, captions$ } = await renderWithAvatar('orb');
        await sendVideo();
        f.componentInstance.SetCaptions(true);
        captions$.next([{ Role: 'Assistant', Text: 'Hello there.' }]);
        await settle();
        expect(query(f, 'mj-realtime-session-thread')).toBeNull();
        expect(query(f, '.hero__presenter--on .hero__caption')).not.toBeNull();
        expect(caption(f)).toBe('Hello there.');
        expect(query(f, '.hero__caption')?.getAttribute('aria-hidden')).toBe('true');
        captions$.next([{ Role: 'Assistant', Text: 'Hello there.' }, { Role: 'User', Text: 'Hi Sage' }]);
        await settle();
        expect(caption(f)).toBe('You: Hi Sage');
      });

      it('opens the conversation from "Show the conversation", and runs captions alone again once they are turned off and on', async () => {
        const { f, sendVideo, captions$ } = await renderWithAvatar('orb');
        await sendVideo();
        captions$.next([{ Role: 'Assistant', Text: 'Hello there.' }]);
        (query(f, '.hero__reveal') as HTMLButtonElement).click();
        await settle();
        expect(query(f, 'mj-realtime-session-thread')).not.toBeNull();
        expect(query(f, '.hero__caption')).toBeNull();
        f.componentInstance.SetCaptions(false);
        await settle();
        expect(query(f, '.hero')).not.toBeNull();
        expect(query(f, '.hero__caption')).toBeNull();
        f.componentInstance.SetCaptions(true);
        await settle();
        expect(query(f, 'mj-realtime-session-thread')).toBeNull();
        expect(caption(f)).toBe('Hello there.');
      });

      it('opens the conversation with captions on while no video presents, as before', async () => {
        const { f, captions$ } = await renderWithAvatar('orb');
        captions$.next([{ Role: 'Assistant', Text: 'Hello there.' }]);
        f.componentInstance.SetCaptions(true);
        await settle();
        expect(query(f, 'mj-realtime-session-thread')).not.toBeNull();
        expect(query(f, '.hero__caption')).toBeNull();
      });

      it('opens the conversation once the video leaves the hero', async () => {
        const { f, sendVideo, captions$ } = await renderWithAvatar('orb');
        await sendVideo();
        captions$.next([{ Role: 'Assistant', Text: 'Hello there.' }]);
        f.componentInstance.SetCaptions(true);
        await settle();
        await pick(f, '.stage-presenter-move', 'Picture-in-picture');
        expect(query(f, 'mj-realtime-session-thread')).not.toBeNull();
        expect(query(f, '.hero__caption')).toBeNull();
      });
    });

    it('gives the stage to a whiteboard moved there, and the avatar goes to picture-in-picture', async () => {
      const board = new TestWhiteboardChannel();
      const { f, sendVideo, activity$ } = await renderWithAvatar('console', [board]);
      await sendVideo();
      activity$.next(board);
      await settle();
      f.componentInstance.OnMoveRequested({ Key: 'Whiteboard', Placement: 'stage' });
      await settle();
      expect(f.componentInstance.ChannelFocusMode).toBe(true);
      expect(surface(f).classList.contains('stage-surface--stage')).toBe(true);
      expect(surface(f).classList.contains('stage-surface--in-slot')).toBe(false);
      expect(avatarBox(f)?.classList.contains('stage-surface--pip')).toBe(true);
    });

    /**
     * A resume on a new connection (Google's `goAway`, a dropped socket, the relay's reconnect) takes the call through
     * `'connecting'` and back. The agent's video must keep its place and its element meanwhile, so its last frame stays
     * on screen: no jump, no empty box, no second attach.
     */
    describe('while the call reconnects', () => {
      const chips = (f: Awaited<ReturnType<typeof renderWithAvatar>>['f']) =>
        queryAll(f, 'mj-realtime-avatar-surface .tile__chip').map((c) => c.textContent?.trim());
      const tileVideo = (f: Awaited<ReturnType<typeof renderWithAvatar>>['f']) => query(f, 'mj-realtime-avatar-surface video');

      it("keeps the agent's video in its place in the hero, on the same element, its tile saying the call is connecting", async () => {
        const { f, sendVideo, state$ } = await renderWithAvatar('orb');
        const { attached } = await sendVideo();
        const element = tileVideo(f);

        state$.next('connecting');
        await settle();
        expect(query(f, '.call-connecting')).toBeNull();
        expect(query(f, '.call-body')?.classList.contains('call-body--hero')).toBe(true);
        expect(avatarBox(f)?.classList.contains('stage-surface--in-slot')).toBe(true);
        expect(avatarBox(f)?.classList.contains('stage-surface--hidden')).toBe(false);
        expect(place(avatarBox(f))).toEqual(['300px', '80px', '300px', '400px']);
        expect(chips(f)).toEqual(['AI-generated video', 'Connecting']);
        expect(query(f, '.hero[role="status"] .hero__sr')?.textContent?.trim()).toBe('Connecting…');

        state$.next('listening');
        await settle();
        expect(place(avatarBox(f))).toEqual(['300px', '80px', '300px', '400px']);
        expect(chips(f)).toEqual(['AI-generated video', 'Listening']);
        expect(tileVideo(f)).toBe(element);
        expect(attached).toEqual([element]);
      });

      it('keeps it above the thread in the console, where the connecting screen takes only the thread', async () => {
        const { f, sendVideo, state$ } = await renderWithAvatar('console');
        const { attached } = await sendVideo();

        state$.next('connecting');
        await settle();
        expect(query(f, '.call-connecting')).not.toBeNull();
        expect(place(avatarBox(f))).toEqual(['240px', '64px', '126px', '168px']);
        expect(chips(f)).toEqual(['AI-generated video', 'Connecting']);

        state$.next('listening');
        await settle();
        expect(place(avatarBox(f))).toEqual(['240px', '64px', '126px', '168px']);
        expect(attached).toHaveLength(1);
      });

      it("puts video that arrives while the call still connects in the hero's place, not over the whole call", async () => {
        const { f, sendVideo, state$ } = await renderWithAvatar('orb');
        state$.next('connecting');
        await settle();
        expect(query(f, '.call-connecting')).not.toBeNull();

        await sendVideo();
        expect(query(f, '.call-connecting')).toBeNull();
        expect(avatarBox(f)?.classList.contains('stage-surface--in-slot')).toBe(true);
        expect(place(avatarBox(f))).toEqual(['300px', '80px', '300px', '400px']);
      });

      it('shows the connecting screen in the hero while no video presents there: none yet, or moved to picture-in-picture', async () => {
        const { f, sendVideo, state$ } = await renderWithAvatar('orb');
        state$.next('connecting');
        await settle();
        expect(query(f, '.call-connecting')).not.toBeNull();
        expect(query(f, '.hero')).toBeNull();

        state$.next('listening');
        await settle();
        const { attached } = await sendVideo();
        await pick(f, '.stage-presenter-move', 'Picture-in-picture');
        state$.next('connecting');
        await settle();
        expect(query(f, '.call-connecting')).not.toBeNull();
        expect(query(f, '.hero')).toBeNull();
        expect(avatarBox(f)?.classList.contains('stage-surface--pip')).toBe(true);
        expect(avatarBox(f)?.classList.contains('stage-surface--hidden')).toBe(false);
        expect(attached).toHaveLength(1);
      });
    });
  });

  describe('the avatar notice', () => {
    const ENDPOINT: RealtimeAvatarNotice = { Reason: 'endpoint' };
    const NOTICE_MS = 10_000;

    /** A placeholder past session, for review mode. */
    const REVIEW: RealtimeSessionReview = {
      SessionID: 'past-1', AgentID: 'agent-1', AgentName: 'Sage', TargetAgentID: 'agent-1', ConversationID: null,
      Status: 'Closed', CloseReason: null, StartedAt: null, LastActiveAt: null, ClosedAt: null,
      RecordingFileID: null, RecordingStartedAt: null, RecordingMedia: null,
      Turns: [], DelegatedRuns: [], ChannelStates: [], Legs: [], Artifacts: [],
    };

    /** A live call in the given chrome; the test publishes the runtime's notice. */
    const renderCall = async (chrome: 'orb' | 'console' = 'console', inputs: Record<string, unknown> = {}) => {
      const session = fakeSession();
      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: unknown) => reported.push(error) } },
        ],
        inputs: { Chrome: chrome, AgentName: 'Sage', ShowAvatarNotice: true, ...inputs },
        autoDetect: true,
      });
      await settle();
      return { f, ...session };
    };

    const alertOf = (f: Awaited<ReturnType<typeof renderCall>>['f']): HTMLElement | null =>
      query(f, 'mj-alert.call-avatar-notice') as HTMLElement | null;
    const textOf = (f: Awaited<ReturnType<typeof renderCall>>['f']): string | undefined => alertOf(f)?.textContent?.trim();

    /** The handle of the notice's 10 s timer, from a spy on `setTimeout`. */
    const noticeTimer = (timers: { mock: { calls: unknown[][]; results: Array<{ value: unknown }> } }): unknown => {
      const index = timers.mock.calls.findIndex((call) => call[1] === NOTICE_MS);
      return index >= 0 ? timers.mock.results[index].value : undefined;
    };

    it('is hidden by default unless ShowAvatarNotice is enabled', async () => {
      const { f, notice$ } = await renderCall('console', { ShowAvatarNotice: false });
      notice$.next(ENDPOINT);
      await settle();
      expect(alertOf(f)).toBeNull();
    });

    it('says why under the banner once the call has a notice, as a polite status with a dismiss button', async () => {
      const { f, notice$ } = await renderCall('console');
      expect(alertOf(f)).toBeNull();
      notice$.next(ENDPOINT);
      await settle();
      const alert = alertOf(f);
      expect(textOf(f)).toBe("Audio only: this voice model can't show an avatar");
      expect(alert?.getAttribute('role')).toBe('status');
      expect(alert?.classList.contains('mj-alert--info')).toBe(true);
      expect(alert?.classList.contains('mj-alert--sm')).toBe(true);
      expect(alert?.querySelector('.mj-alert__icon')?.classList.contains('fa-video-slash')).toBe(true);
      expect(alert?.querySelector('.mj-alert__dismiss')?.getAttribute('aria-label')).toBe('Dismiss');
      expect(alert?.previousElementSibling?.tagName).toBe('MJ-REALTIME-AGENT-BANNER');
    });

    it('says it in the orb chrome too', async () => {
      const { f, notice$ } = await renderCall('orb');
      notice$.next({ Reason: 'host' });
      await settle();
      expect(query(f, '.hero')).not.toBeNull();
      expect(textOf(f)).toBe("Audio only: this app can't show the avatar");
    });

    it("uses the host's own words for a reason it gives", async () => {
      const { f, notice$ } = await renderCall('console', { AvatarNoticeLabels: { host: "Audio only: the Example widget can't show the avatar" } });
      notice$.next({ Reason: 'host' });
      await settle();
      expect(textOf(f)).toBe("Audio only: the Example widget can't show the avatar");
    });

    it("says the call can't show the avatar when the notice has no reason (one this version doesn't know)", async () => {
      const { f, notice$ } = await renderCall('console');
      notice$.next({});
      await settle();
      const alert = alertOf(f);
      expect(textOf(f)).toBe("Audio only: the avatar can't be shown in this call");
      expect(alert?.getAttribute('role')).toBe('status');
      expect(alert?.querySelector('.mj-alert__icon')?.classList.contains('fa-video-slash')).toBe(true);
    });

    it("uses the host's own line for a reason this version doesn't know (unknown), and only for that reason", async () => {
      const { f, notice$ } = await renderCall('orb', { AvatarNoticeLabels: { unknown: 'Audio only: Example Chat shows {Agent} without an avatar' } });
      notice$.next({});
      await settle();
      expect(textOf(f)).toBe('Audio only: Example Chat shows Sage without an avatar');
      notice$.next(null);
      notice$.next(ENDPOINT);
      await settle();
      expect(textOf(f)).toBe("Audio only: this voice model can't show an avatar");
    });

    it('goes when dismissed and does not come back in that call; the next call says its own', async () => {
      const { f, notice$ } = await renderCall();
      notice$.next(ENDPOINT);
      await settle();
      click(f, 'mj-alert.call-avatar-notice .mj-alert__dismiss');
      await settle();
      expect(alertOf(f)).toBeNull();
      notice$.next(ENDPOINT);
      await settle();
      expect(alertOf(f)).toBeNull();
      notice$.next(null);
      notice$.next({ Reason: 'browser' });
      await settle();
      expect(textOf(f)).toBe("Audio only: this browser can't play the avatar");
    });

    it('hides itself after 10 s and stays hidden', async () => {
      const { f, notice$ } = await renderCall();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        notice$.next(ENDPOINT);
        await vi.advanceTimersByTimeAsync(NOTICE_MS - 1);
        expect(f.componentInstance.AvatarNotice).toEqual(ENDPOINT);
        await vi.advanceTimersByTimeAsync(1);
        expect(f.componentInstance.AvatarNotice).toBeNull();
        await vi.runOnlyPendingTimersAsync(); // the render Angular scheduled on the faked clock
        expect(alertOf(f)).toBeNull();
      } finally {
        vi.useRealTimers();
      }
      notice$.next(ENDPOINT);
      await settle();
      expect(alertOf(f)).toBeNull();
    });

    /** A call showing a notice, with spies on the timers, so a test can see the notice's timer stop. */
    const renderWithTimer = async () => {
      const timers = vi.spyOn(globalThis, 'setTimeout');
      const cleared = vi.spyOn(globalThis, 'clearTimeout');
      const call = await renderCall();
      call.notice$.next(ENDPOINT);
      await settle();
      const timer = noticeTimer(timers);
      expect(timer).toBeDefined();
      return { ...call, timer, cleared };
    };

    it('goes when the call ends, and its timer stops', async () => {
      const { f, notice$, timer, cleared } = await renderWithTimer();
      notice$.next(null);
      await settle();
      expect(alertOf(f)).toBeNull();
      expect(cleared).toHaveBeenCalledWith(timer);
    });

    it('stops its timer when dismissed', async () => {
      const { f, timer, cleared } = await renderWithTimer();
      click(f, 'mj-alert.call-avatar-notice .mj-alert__dismiss');
      expect(cleared).toHaveBeenCalledWith(timer);
    });

    it('stops its timer when the overlay goes', async () => {
      const { f, timer, cleared } = await renderWithTimer();
      f.destroy();
      expect(cleared).toHaveBeenCalledWith(timer);
    });

    it('says nothing in review, even with a notice', async () => {
      const { f, notice$ } = await renderCall('console', { ReviewData: REVIEW });
      notice$.next(ENDPOINT);
      await settle();
      expect(f.componentInstance.IsReviewing).toBe(true);
      expect(alertOf(f)).toBeNull();
    });

    it('has no axe violations while it shows', async () => {
      const { f, notice$ } = await renderCall();
      notice$.next(ENDPOINT);
      await settle();
      expect(alertOf(f)).not.toBeNull();
      await ExpectNoAxeViolations(f);
    });
  });

  describe('host switches (#6101)', () => {
    /** A live call fronting Sage, in the given chrome, with the given host inputs bound. */
    const renderCall = async (chrome: 'orb' | 'console' = 'console', inputs: Record<string, unknown> = {}) => {
      const session = fakeSession();
      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: unknown) => reported.push(error) } },
        ],
        inputs: { Chrome: chrome, AgentName: 'Sage', ...inputs },
        autoDetect: true,
      });
      session.active$.next(true);
      await settle();
      return { f, ...session };
    };
    type Fixture = Awaited<ReturnType<typeof renderCall>>['f'];
    // Type a message lives in the composer's More menu; with no share offered (as here) More exists only while typing is allowed.
    const TYPE_BUTTON = 'mj-realtime-composer button[title="More controls"]';
    const keydown = (f: Fixture, key: string): void => {
      f.componentInstance.OnDocumentKeydown(new KeyboardEvent('keydown', { key, bubbles: true }));
      f.detectChanges();
    };

    it('prevents a host preference from enabling typing on a voice-only transport', async () => {
      const { f, service, offers$ } = await renderCall('console', { AllowTyping: true });
      Object.assign(service, { SupportsTextInput: false });
      offers$.next({ Camera: false, Screen: false });
      f.detectChanges();
      expect(queryAll(f, TYPE_BUTTON)).toHaveLength(0);
      keydown(f, 'h');
      expect(f.componentInstance.ComposerOpen).toBe(false);
    });

    it('AllowTyping=false removes the Type buttons, ignores the hotkey and refuses a programmatic open', async () => {
      const { f } = await renderCall('console', { AllowTyping: false });
      expect(queryAll(f, TYPE_BUTTON)).toHaveLength(0);
      keydown(f, 'h');
      expect(f.componentInstance.ComposerOpen).toBe(false);
      expect(query(f, '.dock__input')).toBeNull();
      f.componentInstance.OnComposerOpenChanged(true);
      f.detectChanges();
      expect(f.componentInstance.ComposerOpen).toBe(false);
    });

    it('AllowTextReveal=false also removes typing, the hero reveal button and the captions control', async () => {
      const { f } = await renderCall('console', { AllowTextReveal: false });
      expect(query(f, '.hero')).not.toBeNull();
      expect(query(f, 'mj-realtime-session-thread')).toBeNull();
      expect(query(f, '.hero__reveal')).toBeNull();
      expect(queryAll(f, TYPE_BUTTON)).toHaveLength(0);
      expect(queryAll(f, '[aria-label="Captions"]')).toHaveLength(0);
      keydown(f, 'h');
      expect(f.componentInstance.ComposerOpen).toBe(false);
    });

    it('ShowSurfacePanel=false removes the Details control from the header (#6120)', async () => {
      const { f } = await renderCall('console', { ShowSurfacePanel: false });
      expect(query(f, 'mj-realtime-agent-banner')).not.toBeNull();
      expect(queryAll(f, '[title="Show the session panels"]')).toHaveLength(0);
      expect(queryAll(f, 'mj-realtime-composer [title="Show the session panels"], mj-realtime-composer [title="Peek at the session panels"]')).toHaveLength(0);
    });

    it('Details sits in the header, beside the gear, and not in the call bar', async () => {
      const { f } = await renderCall('console');
      expect(queryAll(f, 'mj-realtime-agent-banner [title="Show the session panels"]')).toHaveLength(1);
      expect(queryAll(f, 'mj-realtime-composer [title="Show the session panels"], mj-realtime-composer [title="Peek at the session panels"]')).toHaveLength(0);
    });

    it('the bar drops its More menu when typing is off and there is nothing to share (#6120)', async () => {
      const { f } = await renderCall('orb', { AllowTyping: false, ShowSurfacePanel: false });
      expect(query(f, 'mj-realtime-composer')).not.toBeNull();
      expect(query(f, 'mj-realtime-composer button[title="More controls"]')).toBeNull();
    });

    it('an open dock closes when the host turns typing off, and the draft survives', async () => {
      const { f } = await renderCall('console');
      f.componentInstance.OnComposerOpenChanged(true);
      f.detectChanges();
      await settle();
      const composer = f.debugElement.query(By.directive(RealtimeComposerComponent)).componentInstance as RealtimeComposerComponent;
      const input = query(f, '.dock__input') as HTMLTextAreaElement;
      input.value = 'keep me';
      input.dispatchEvent(new Event('input'));
      f.detectChanges();
      expect(composer.Draft).toBe('keep me');
      f.componentInstance.AllowTyping = false;
      f.detectChanges();
      expect(f.componentInstance.ComposerOpen).toBe(false);
      expect(query(f, '.dock__input')).toBeNull();
      expect(composer.Draft).toBe('keep me');
    });

    it('the UiConfig bag gates typing', async () => {
      const { f } = await renderCall('console', { UiConfig: { allowTyping: false } });
      expect(queryAll(f, TYPE_BUTTON)).toHaveLength(0);
    });

    it('a dedicated AllowTyping=true wins over a UiConfig bag false', async () => {
      const { f } = await renderCall('console', { UiConfig: { allowTyping: false }, AllowTyping: true });
      expect(queryAll(f, TYPE_BUTTON)).toHaveLength(1);
    });

    it('ShowEnd=false removes End from the composer', async () => {
      const { f } = await renderCall('console', { ShowEnd: false });
      expect(queryAll(f, '[aria-label="End call"]')).toHaveLength(0);
    });

    it('ShowDevLinks=false removes the gear toggle and passes no dev mode to the banner and thread even after DevMode is on', async () => {
      const { f } = await renderCall('console', { ShowDevLinks: false });
      f.componentInstance.OnDevModeToggled(true);
      f.detectChanges();
      const banner = f.debugElement.query(By.directive(RealtimeAgentBannerComponent)).componentInstance as RealtimeAgentBannerComponent;
      expect(banner.DevMode).toBe(false);
      expect(banner.AllowDevLinks).toBe(false);
      click(f, 'mj-realtime-agent-banner .bar-actions .iconb[aria-expanded]');
      await settle();
      expect(query(f, '.gear-pop')).not.toBeNull();
      expect(query(f, '.gp-link')).toBeNull();
      expect(query(f, '.dev-link')).toBeNull();
    });

    it('RevealText and SetCaptions(true) are refused when text is disallowed: nothing emitted, hero stays', async () => {
      const { f } = await renderCall('console', { AllowTextReveal: false });
      const revealed = capture(f.componentInstance.TextRevealed);
      f.componentInstance.ShowCaptions = false;
      f.componentInstance.RevealText();
      f.componentInstance.SetCaptions(true);
      f.detectChanges();
      expect(revealed).toHaveLength(0);
      expect(f.componentInstance.ShowCaptions).toBe(false);
      expect(query(f, '.hero')).not.toBeNull();
    });

    it('a captions preference saved as on cannot leak text under AllowTextReveal=false', async () => {
      vi.mocked(UserInfoEngine.Instance.GetSetting).mockImplementation((key: string) =>
        key === 'mj.realtimeVoice.captions.v1' ? 'true'
          : key === 'mj.realtime.placement.v1' ? savedLayout
          : key === 'mj.realtime.pip.v1' ? savedPips
          : undefined
      );
      const { f } = await renderCall('console', { AllowTextReveal: false });
      expect(f.componentInstance.ShowCaptions).toBe(true);
      expect(query(f, 'mj-realtime-session-thread')).toBeNull();
      expect(query(f, '.hero__caption')).toBeNull();
      expect(f.componentInstance.ShowAvatarCaptions).toBe(false);
      // The gate must hold even while the agent's video presents in the hero (captions would run over it).
      vi.spyOn(f.componentInstance, 'PresenterOnStage', 'get').mockReturnValue(true);
      expect(f.componentInstance.ShowHero).toBe(true);
      expect(f.componentInstance.ShowAvatarCaptions).toBe(false);
    });

    it('the focus pill hides End when the host disallows it, and keeps its exit as "Back to the call" when text is disallowed', async () => {
      const { f, board, focus$ } = await renderWithBoard(undefined, new TestWhiteboardChannel(), 'console');
      f.componentInstance.ShowEnd = false;
      f.componentInstance.AllowTextReveal = false;
      focus$.next({ Channel: board, Focused: true });
      await settle();
      expect(query(f, '.board-focus-pill')).not.toBeNull();
      expect(query(f, '.board-focus-pill__btn--end')).toBeNull();
      expect(query(f, '[aria-label="Show the conversation thread"]')).toBeNull();
      // The exit is the only way off a focused surface, so a pure-voice user keeps it, relabelled.
      const exit = query(f, '[aria-label="Leave focus mode and return to the call"]') as HTMLButtonElement;
      expect(exit).not.toBeNull();
      expect(exit.title).toBe('Back to the call');
      exit.click();
      await settle();
      expect(board.FocusExits).toBe(1);
    });

    describe('the narration note under the banner', () => {
      /** A live call at the thread's disclosure level, with a spoken progress note and no working card. */
      const renderNarrating = async (inputs: Record<string, unknown> = {}) => {
        const call = await renderCall('console', inputs);
        call.f.componentInstance.Disclosure.Raise('text');
        call.narration$.next({ Text: 'Looking that up now' });
        call.f.detectChanges();
        await settle();
        return call;
      };

      it('shows by default', async () => {
        const { f } = await renderNarrating();
        expect(query(f, '.banner-live-note')?.textContent).toContain('Looking that up now');
      });

      it('is absent under AllowTextReveal=false', async () => {
        const { f } = await renderNarrating({ AllowTextReveal: false });
        expect(f.componentInstance.State.Narration).toBe('Looking that up now');
        expect(query(f, '.banner-live-note')).toBeNull();
      });
    });

    describe('the note line follows the thread (Caliber follow-up)', () => {
      /** A live call in the given chrome with captions as given and a spoken progress note with no working card. */
      const renderNoting = async (chrome: 'orb' | 'console', captionsOn: boolean) => {
        const call = await renderCall(chrome);
        call.f.componentInstance.SetCaptions(captionsOn);
        call.narration$.next({ Text: 'Looking that up now' });
        call.f.detectChanges();
        await settle();
        return call;
      };

      it('the note line hides when the participant turns captions off (auto chrome)', async () => {
        const { f } = await renderNoting('orb', true);
        expect(query(f, 'mj-realtime-session-thread')).not.toBeNull();
        expect(query(f, '.banner-live-note')?.textContent).toContain('Looking that up now');
        f.componentInstance.SetCaptions(false);
        f.detectChanges();
        await settle();
        expect(query(f, 'mj-realtime-session-thread')).toBeNull();
        expect(f.componentInstance.State.Narration).toBe('Looking that up now');
        expect(query(f, '.banner-live-note')).toBeNull();
      });

      it('the note line stays in a console, where the thread stays', async () => {
        const { f } = await renderNoting('console', false);
        expect(f.componentInstance.ShowCaptions).toBe(false);
        expect(query(f, 'mj-realtime-session-thread')).not.toBeNull();
        expect(query(f, '.banner-live-note')?.textContent).toContain('Looking that up now');
      });
    });

    describe('the typing box is open only while the conversation is readable (Caliber follow-up)', () => {
      /** A live call in the orb chrome with captions off, so the thread is hidden behind the hero. */
      const renderHidden = async (inputs: Record<string, unknown> = {}) => {
        const call = await renderCall('orb', inputs);
        call.f.componentInstance.SetCaptions(false);
        call.f.detectChanges();
        await settle();
        expect(query(call.f, 'mj-realtime-session-thread')).toBeNull();
        return call;
      };
      const composerOf = (f: Fixture): RealtimeComposerComponent =>
        f.debugElement.query(By.directive(RealtimeComposerComponent)).componentInstance as RealtimeComposerComponent;

      it('opening the typing box with captions off reveals the conversation first', async () => {
        const { f } = await renderHidden();
        const revealed = capture(f.componentInstance.TextRevealed);
        f.componentInstance.OnComposerOpenChanged(true);
        f.detectChanges();
        await settle();
        expect(f.componentInstance.ComposerOpen).toBe(true);
        expect(f.componentInstance.ShowCaptions).toBe(true);
        expect(query(f, 'mj-realtime-session-thread')).not.toBeNull();
        expect(revealed).toHaveLength(1);
      });

      it('the hotkey with captions off opens the box, reveals the conversation and keeps the typed letter', async () => {
        const { f } = await renderHidden();
        keydown(f, 'h');
        await settle();
        f.detectChanges();
        expect(f.componentInstance.ComposerOpen).toBe(true);
        expect(f.componentInstance.ShowCaptions).toBe(true);
        expect(query(f, 'mj-realtime-session-thread')).not.toBeNull();
        expect(composerOf(f).Draft).toBe('h');
        expect((query(f, '.dock__input') as HTMLTextAreaElement).value).toBe('h');
      });

      it('turning captions off closes the typing box and keeps the draft', async () => {
        const { f } = await renderCall('orb');
        f.componentInstance.SetCaptions(true);
        f.componentInstance.OnComposerOpenChanged(true);
        f.detectChanges();
        await settle();
        const composer = composerOf(f);
        const input = query(f, '.dock__input') as HTMLTextAreaElement;
        input.value = 'keep me';
        input.dispatchEvent(new Event('input'));
        f.detectChanges();
        expect(composer.Draft).toBe('keep me');
        f.componentInstance.SetCaptions(false);
        f.detectChanges();
        await settle();
        expect(f.componentInstance.ComposerOpen).toBe(false);
        expect(query(f, '.dock__input')).toBeNull();
        f.componentInstance.OnComposerOpenChanged(true);
        f.detectChanges();
        await settle();
        expect(composerOf(f)).toBe(composer);
        expect(composer.Draft).toBe('keep me');
        expect((query(f, '.dock__input') as HTMLTextAreaElement).value).toBe('keep me');
      });

      it('with typing disallowed, opening is still refused and nothing is revealed', async () => {
        const { f } = await renderHidden({ AllowTyping: false });
        const revealed = capture(f.componentInstance.TextRevealed);
        f.componentInstance.OnComposerOpenChanged(true);
        f.detectChanges();
        await settle();
        expect(f.componentInstance.ComposerOpen).toBe(false);
        expect(f.componentInstance.ShowCaptions).toBe(false);
        expect(query(f, 'mj-realtime-session-thread')).toBeNull();
        expect(revealed).toHaveLength(0);
      });

      it('in a console, opening the typing box with captions off turns captions on', async () => {
        // A console keeps the thread with captions off, but the thread hides every caption turn — the conversation
        // is shown yet unreadable, so the box must still reveal it. The thread scrolls to new turns; jsdom has no scrollIntoView.
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => undefined });
        try {
          const { f, captions$ } = await renderCall('console');
          f.componentInstance.SetCaptions(false);
          captions$.next([{ Role: 'Assistant', Text: 'Hello there.' }]);
          f.detectChanges();
          await settle();
          expect(query(f, 'mj-realtime-session-thread')).not.toBeNull();
          expect(f.componentInstance.ShowCaptions).toBe(false);
          expect(queryAll(f, 'mj-realtime-session-thread .turn')).toHaveLength(0);
          f.componentInstance.OnComposerOpenChanged(true);
          f.detectChanges();
          await settle();
          expect(f.componentInstance.ComposerOpen).toBe(true);
          expect(f.componentInstance.ShowCaptions).toBe(true);
          expect(queryAll(f, 'mj-realtime-session-thread .turn')).toHaveLength(1);
        } finally {
          Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
        }
      });
    });
  });

  describe('channel activity auto-switching', () => {
    class TestSurfaceChannel extends BaseRealtimeChannelClient<TestBoardComponent> {
      public constructor(
        private readonly channelName: string,
        private readonly tabTitle: string,
        private readonly prefix: string,
      ) {
        super();
      }
      public get ChannelName(): string { return this.channelName; }
      public get ToolNamePrefix(): string { return this.prefix; }
      public get TabTitle(): string { return this.tabTitle; }
      public get TabIcon(): string { return 'fa-solid fa-window-maximize'; }
      public GetToolDefinitions(): RealtimeToolDefinition[] { return []; }
      public ApplyAgentTool(): string { return '{}'; }
      public override GetSurfaceComponent(): Type<TestBoardComponent> { return TestBoardComponent; }
    }

    class TestHeadlessChannel extends BaseRealtimeChannelClient {
      public get ChannelName(): string { return 'ClientContextChannel'; }
      public get ToolNamePrefix(): string { return 'ContextTool'; }
      public get TabTitle(): string { return 'Context'; }
      public get TabIcon(): string { return 'fa-solid fa-code'; }
      public GetToolDefinitions(): RealtimeToolDefinition[] { return []; }
      public ApplyAgentTool(): string { return '{}'; }
    }

    const activeTabTitle = (f: ReturnType<typeof renderComponentFixture<RealtimeSessionOverlayComponent>>): string =>
      query(f, '.s-tab--active')?.textContent?.trim() ?? '';

    it('switches to whichever channel the agent is acting on, including returning to earlier channels', async () => {
      const session = fakeSession();
      const board = new TestWhiteboardChannel();
      const docs = new TestSurfaceChannel('ArtifactWorkspace', 'Workspace', 'ArtifactWorkspace_');
      const browser = new TestSurfaceChannel('Remote Browser', 'Browser', 'browser_');
      const media = new TestSurfaceChannel('Media', 'Media', 'Media_');

      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: Error) => reported.push(error) } },
        ],
        inputs: { Chrome: 'console' },
        autoDetect: true,
      });
      session.active$.next(true);
      session.channels$.next([board, docs, browser, media]);
      await settle();

      expect(query(f, '.call-panel')).toBeNull();

      // Unused channels (including Whiteboard) must not appear before any channel is used.
      f.componentInstance.OnDetailsToggled();
      await settle();
      expect(queryAll(f, '.s-tab')).toHaveLength(0);

      // First workspace doc opens/focuses directly onto Workspace (never Whiteboard)
      session.activity$.next(docs);
      await settle();
      expect(activeTabTitle(f)).toContain('Workspace');
      expect(queryAll(f, '.s-tab').map((el) => el.textContent?.trim() ?? '')).not.toContain('Whiteboard');

      // Agent switches to Remote Browser
      session.activity$.next(browser);
      await settle();
      expect(activeTabTitle(f)).toContain('Browser');

      // Agent switches to Media
      session.activity$.next(media);
      await settle();
      expect(activeTabTitle(f)).toContain('Media');

      // Agent switches BACK to Workspace, then BACK to Browser, then to Whiteboard (now Whiteboard joins!)
      session.activity$.next(docs);
      await settle();
      expect(activeTabTitle(f)).toContain('Workspace');

      session.activity$.next(browser);
      await settle();
      expect(activeTabTitle(f)).toContain('Browser');

      session.activity$.next(board);
      await settle();
      expect(activeTabTitle(f)).toContain('Whiteboard');
    });

    it('reopens a collapsed or hidden panel onto the channel the agent acts on', async () => {
      const session = fakeSession();
      const board = new TestWhiteboardChannel();
      const media = new TestSurfaceChannel('Media', 'Media', 'Media_');

      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: Error) => reported.push(error) } },
        ],
        inputs: { Chrome: 'console' },
        autoDetect: true,
      });
      session.active$.next(true);
      session.channels$.next([board, media]);
      await settle();

      session.activity$.next(media);
      await settle();
      expect(activeTabTitle(f)).toContain('Media');

      // User collapses panel strip; new activity on Media must re-expand it onto Media.
      click(f, '.surface__toggle');
      await settle();
      expect(f.componentInstance.PanelCollapsed).toBe(true);

      session.activity$.next(media);
      await settle();
      expect(f.componentInstance.PanelCollapsed).toBe(false);
      expect(activeTabTitle(f)).toContain('Media');

      // User hides the panel via Details; new activity on Media must reopen it onto Media.
      f.componentInstance.OnDetailsToggled();
      await settle();
      expect(f.componentInstance.DetailsPeek).toBe(false);

      session.activity$.next(media);
      await settle();
      expect(f.componentInstance.DetailsPeek).toBe(true);
      expect(activeTabTitle(f)).toContain('Media');
    });

    describe('a reveal that arrives while the panel is hidden lands on its channel, not the first tab (#6390)', () => {
      /** Every deferred step of a fresh panel (the setter's reveal, OpenSurfacePanel's own timer) runs inside this. */
      const settleLong = async (): Promise<void> => {
        await settle();
        await new Promise((resolve) => setTimeout(resolve, 300));
        await settle();
      };

      /** A live call where the Whiteboard and the Browser have been used, so the Whiteboard's tab leads the strip. */
      const mountWithBothUsedAndPanelHidden = async () => {
        const session = fakeSession();
        const board = new TestWhiteboardChannel();
        const browser = new TestSurfaceChannel('Remote Browser', 'Browser', 'browser_');
        const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
          providers: [
            { provide: RealtimeSessionService, useValue: session.service },
            { provide: ErrorHandler, useValue: { handleError: (error: Error) => reported.push(error) } },
          ],
          inputs: { Chrome: 'console' },
          autoDetect: true,
        });
        session.active$.next(true);
        session.channels$.next([board, browser]);
        await settle();
        session.activity$.next(board);
        session.activity$.next(browser);
        await settleLong();
        f.componentInstance.CollapseSurfacePanel();
        await settleLong();
        expect(query(f, '.call-panel')).toBeNull();
        return { f, board, browser, ...session };
      };

      it("the agent's activity on a channel recreates the panel on that channel", async () => {
        const { f, browser, activity$ } = await mountWithBothUsedAndPanelHidden();

        activity$.next(browser);
        await settleLong();

        expect(f.componentInstance.StageSlot?.Key).toBe('Remote Browser');
        expect(activeTabTitle(f)).toContain('Browser');
      });

      it('OpenSurfacePanel(channel) opens the hidden panel on that channel', async () => {
        const { f } = await mountWithBothUsedAndPanelHidden();

        f.componentInstance.OpenSurfacePanel('Remote Browser');
        await settleLong();

        expect(f.componentInstance.StageSlot?.Key).toBe('Remote Browser');
        expect(activeTabTitle(f)).toContain('Browser');
      });

      it('OpenSurfacePanel(channel) on an open panel switches to that channel', async () => {
        const { f } = await mountWithBothUsedAndPanelHidden();
        f.componentInstance.OpenSurfacePanel();
        await settleLong();
        expect(activeTabTitle(f)).toContain('Whiteboard');

        f.componentInstance.OpenSurfacePanel('Remote Browser');
        await settleLong();

        expect(activeTabTitle(f)).toContain('Browser');
      });

      it('OpenSurfacePanel() with no channel still opens on the first tab', async () => {
        const { f } = await mountWithBothUsedAndPanelHidden();

        f.componentInstance.OpenSurfacePanel();
        await settleLong();

        expect(activeTabTitle(f)).toContain('Whiteboard');
      });

      it('a later channel request wins over an earlier one queued for the same hidden panel', async () => {
        const { f } = await mountWithBothUsedAndPanelHidden();

        f.componentInstance.OpenSurfacePanel('Remote Browser');
        f.componentInstance.OpenSurfacePanel('Whiteboard');
        await settleLong();
        expect(activeTabTitle(f)).toContain('Whiteboard');

        f.componentInstance.CollapseSurfacePanel();
        await settleLong();
        f.componentInstance.OpenSurfacePanel('Remote Browser');
        await settleLong();
        expect(activeTabTitle(f)).toContain('Browser');
      });

      it("a run card's artifact opens the hidden panel on the Activity tab", async () => {
        // The Activity rail scrolls to the artifact it opens; jsdom has no scrollIntoView.
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => undefined });
        const { f } = await mountWithBothUsedAndPanelHidden();
        const artifact: ParsedDelegationArtifact = { ArtifactID: 'a1', ArtifactVersionID: 'v1', Name: 'Renewal Report' };

        f.componentInstance.OnOpenArtifactRequested(artifact);
        await settleLong();

        // The Activity tab shows only its icon, so its title names it.
        expect(query(f, '.s-tab--active')?.getAttribute('title')).toBe('Activity');
      });
    });

    it('ignores activity from headless channels with no surface', async () => {
      const session = fakeSession();
      const board = new TestWhiteboardChannel();
      const headless = new TestHeadlessChannel();

      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: Error) => reported.push(error) } },
        ],
        inputs: { Chrome: 'console' },
        autoDetect: true,
      });
      session.active$.next(true);
      session.channels$.next([board, headless]);
      await settle();

      session.activity$.next(headless);
      await settle();

      expect(f.componentInstance.DetailsPeek).toBe(false);
      expect(query(f, '.call-panel')).toBeNull();
    });

    it('keeps the surface panel closed on read-only and exposure-refused channel tools, then reveals it on the first mutating tool (#6391)', async () => {
      const appliedTools: string[] = [];

      @RegisterClass(BaseRealtimeChannelClient, 'DomTestReadOnlyBrowser')
      class DomTestBrowserChannel extends BaseRealtimeChannelClient<TestBoardComponent> {
        public get ChannelName(): string { return 'Remote Browser'; }
        public override get ToolNamePrefix(): string { return REMOTE_BROWSER_TOOL_PREFIX; }
        public override get TabTitle(): string { return 'Browser'; }
        public override get TabIcon(): string { return 'fa-solid fa-globe'; }
        public override GetToolDefinitions(): RealtimeToolDefinition[] { return REMOTE_BROWSER_TOOL_DEFINITIONS; }
        public override GetSurfaceComponent(): Type<TestBoardComponent> { return TestBoardComponent; }
        public override GetDescriptor(): RealtimeChannelDescriptor {
          return {
            Key: this.ChannelName,
            Version: '2.0.0',
            DisplayName: this.TabTitle,
            Instructions: 'Browser.',
            Nouns: [],
            Verbs: BuildToolBackedVerbs(this.GetToolDefinitions(), this.ToolNamePrefix, 'agent', {
              [REMOTE_BROWSER_TOOL_NAMES.Inspect]: 'state',
              [REMOTE_BROWSER_TOOL_NAMES.GetPageText]: 'state',
              [REMOTE_BROWSER_TOOL_NAMES.DescribePage]: 'pixels',
              [REMOTE_BROWSER_TOOL_NAMES.LocateElement]: 'pixels',
              [REMOTE_BROWSER_TOOL_NAMES.AchieveGoal]: 'state',
            }),
            DisplayPolicy: 'open-on-start',
            DefaultAvailability: 'all-sessions',
            MaxExposure: 'pixels',
          };
        }
        public override ApplyAgentTool(toolName: string): string {
          appliedTools.push(toolName);
          return JSON.stringify({ success: true, tool: toolName });
        }
      }

      @RegisterClass(BaseRealtimeChannelClient, 'DomTestReadOnlyWhiteboard')
      class DomTestWhiteboardChannel extends BaseRealtimeChannelClient<TestBoardComponent> {
        public get ChannelName(): string { return 'Whiteboard'; }
        public override get ToolNamePrefix(): string { return WHITEBOARD_TOOL_PREFIX; }
        public override get TabTitle(): string { return 'Whiteboard'; }
        public override get TabIcon(): string { return 'fa-solid fa-chalkboard'; }
        public override GetToolDefinitions(): RealtimeToolDefinition[] { return WHITEBOARD_CHANNEL_TOOL_DEFINITIONS; }
        public override GetSurfaceComponent(): Type<TestBoardComponent> { return TestBoardComponent; }
        public override GetDescriptor(): RealtimeChannelDescriptor {
          return {
            Key: this.ChannelName,
            Version: '2.0.0',
            DisplayName: this.TabTitle,
            Instructions: 'Whiteboard.',
            Nouns: [],
            Verbs: BuildToolBackedVerbs(this.GetToolDefinitions(), this.ToolNamePrefix, 'agent', {
              [WHITEBOARD_TOOL_NAMES.InspectWidget]: 'state',
              [WHITEBOARD_TOOL_NAMES.OperateWidget]: 'state',
              [WHITEBOARD_TOOL_NAMES.CallWidget]: 'state',
            }),
            DisplayPolicy: 'open-on-start',
            DefaultAvailability: 'all-sessions',
            MaxExposure: 'pixels',
          };
        }
        public override ApplyAgentTool(toolName: string): string {
          appliedTools.push(toolName);
          return JSON.stringify({ success: true, tool: toolName });
        }
      }

      let liveClient: DomTestRealtimeClient | null = null;
      const toolResults: Array<{ CallID: string; Output: string }> = [];

      @RegisterClass(BaseRealtimeClient, 'dom-test-reads-only-client')
      class DomTestRealtimeClient extends BaseRealtimeClient {
        public async Connect(): Promise<void> {
          liveClient = this;
          this.emitStateChange('listening');
        }
        public Fire(call: RealtimeClientToolCall): void {
          this.emitToolCall(call);
        }
        public SendText(): void {}
        public CancelActiveResponse(): void {}
        public SendContextNote(): void {}
        public RequestSpokenUpdate(): void {}
        public SendToolResult(callID: string, outputJson: string): void {
          toolResults.push({ CallID: callID, Output: outputJson });
        }
        public SetMuted(): void {}
        public async Disconnect(): Promise<void> {}
        public get IsBusy(): boolean { return false; }
        public get IsAudioPlaying(): boolean { return false; }
      }

      // Reference local registered classes so TypeScript treats them as used.
      expect(DomTestBrowserChannel).toBeDefined();
      expect(DomTestWhiteboardChannel).toBeDefined();
      expect(DomTestRealtimeClient).toBeDefined();

      const policy: RealtimeSessionClientPolicy = {
        Version: 1,
        Channels: [
          { Key: 'Remote Browser', DisplayPolicy: 'open-on-start', MaxExposure: 'pixels', Exposure: 'pixels', Source: 'default' },
          { Key: 'Whiteboard', DisplayPolicy: 'open-on-start', MaxExposure: 'pixels', Exposure: 'pixels', Source: 'default' },
        ],
      };
      vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
        Config: async () => undefined,
        AgentChannels: [
          { ID: 'ch-browser', Name: 'Remote Browser', ClientPluginClass: 'DomTestReadOnlyBrowser', IsActive: true },
          { ID: 'ch-board', Name: 'Whiteboard', ClientPluginClass: 'DomTestReadOnlyWhiteboard', IsActive: true },
        ],
      } as unknown as AIEngineBase);

      const host: IRealtimeMediaHost = {
        AcquireMicrophone: async () => ({ getTracks: () => [], getAudioTracks: () => [] }) as unknown as MediaStream,
      };
      const runtime = new RealtimeSessionRuntime(host);
      runtime.Provider = {
        Entities: [{ Name: 'MJ: AI Agent Channels' }],
        ExecuteGQL: async (queryText: string) => {
          if (queryText.includes('mutation StartRealtimeClientSession')) {
            const result: StartRealtimeClientSessionResult = {
              AgentSessionId: 'dom-sess-6391',
              ConversationId: 'dom-conv-6391',
              Provider: 'dom-test-reads-only-client',
              Model: 'm',
              EphemeralToken: 't',
              ExpiresAt: '2030-01-01T00:00:00Z',
              SessionConfigJson: '{}',
              ModelName: 'Fake',
              NarrationInstructionsTemplate: null,
              PriorChannelStatesJson: null,
              ClientPolicyJson: JSON.stringify(policy),
            };
            return { StartRealtimeClientSession: result };
          }
          return {};
        },
        PushStatusUpdates: () => ({ subscribe: () => ({ unsubscribe: () => undefined }) }),
      } as unknown as IMetadataProvider;

      const session = fakeSession();
      const bridgedService: Partial<RealtimeSessionService> = {
        ...session.service,
        Active$: runtime.Active$,
        ActiveChannels$: runtime.ActiveChannels$,
        get ActiveChannels(): readonly BaseRealtimeChannelClient[] { return runtime.ActiveChannels; },
        ChannelActivity$: runtime.ChannelActivity$,
        get IsActive(): boolean { return runtime.IsActive; },
        HasChannelBeenUsed: (channelName: string): boolean => runtime.HasChannelBeenUsed(channelName),
      };

      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: bridgedService },
          { provide: ErrorHandler, useValue: { handleError: (error: Error) => reported.push(error) } },
        ],
        inputs: { Chrome: 'console' },
        autoDetect: true,
      });

      await runtime.StartRealtimeSession('agent-1', null, null, 'Sage', null, null, null, null, false, null, null, null);
      await settle();
      expect(query(f, '.call-panel')).toBeNull();

      const invokeTool = async (toolName: string): Promise<{ success: boolean; errorCode?: string }> => {
        const before = toolResults.length;
        liveClient!.Fire({ CallID: `call-${before}-${toolName}`, ToolName: toolName, ArgumentsJson: '{}' });
        await vi.waitFor(() => expect(toolResults.length).toBeGreaterThan(before));
        await settle();
        return JSON.parse(toolResults[toolResults.length - 1].Output) as { success: boolean; errorCode?: string };
      };

      // 1. Read-only inspection tools execute cleanly without opening the panel or marking channels used.
      for (const readOnlyTool of [
        REMOTE_BROWSER_TOOL_NAMES.GetPageText,
        REMOTE_BROWSER_TOOL_NAMES.Inspect,
        REMOTE_BROWSER_TOOL_NAMES.DescribePage,
        REMOTE_BROWSER_TOOL_NAMES.LocateElement,
        WHITEBOARD_TOOL_NAMES.InspectWidget,
      ]) {
        expect((await invokeTool(readOnlyTool)).success).toBe(true);
      }
      expect(appliedTools).toEqual([
        REMOTE_BROWSER_TOOL_NAMES.GetPageText,
        REMOTE_BROWSER_TOOL_NAMES.Inspect,
        REMOTE_BROWSER_TOOL_NAMES.DescribePage,
        REMOTE_BROWSER_TOOL_NAMES.LocateElement,
        WHITEBOARD_TOOL_NAMES.InspectWidget,
      ]);
      expect(f.componentInstance.DetailsPeek).toBe(false);
      expect(query(f, '.call-panel')).toBeNull();
      expect(runtime.HasChannelBeenUsed('Remote Browser')).toBe(false);
      expect(runtime.HasChannelBeenUsed('Whiteboard')).toBe(false);

      // 2. An exposure-refused tool does NOT open the panel or spend the reveal.
      runtime.SetUserChannelExposure('Remote Browser', 'none');
      expect((await invokeTool(REMOTE_BROWSER_TOOL_NAMES.AchieveGoal)).errorCode).toBe('exposure_restricted');
      expect(f.componentInstance.DetailsPeek).toBe(false);
      expect(query(f, '.call-panel')).toBeNull();
      expect(runtime.HasChannelBeenUsed('Remote Browser')).toBe(false);

      // 3. A subsequent mutating tool DOES emit ChannelActivity$, open the panel, and reveal the Browser tab.
      expect((await invokeTool(REMOTE_BROWSER_TOOL_NAMES.OpenUrl)).success).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await settle();
      expect(f.componentInstance.DetailsPeek).toBe(true);
      expect(query(f, '.call-panel')).not.toBeNull();
      expect(activeTabTitle(f)).toContain('Browser');
      expect(runtime.HasChannelBeenUsed('Remote Browser')).toBe(true);

      // 4. And a mutating Whiteboard tool reveals and focuses the Whiteboard tab.
      expect((await invokeTool(WHITEBOARD_TOOL_NAMES.AddNote)).success).toBe(true);
      await settle();
      expect(activeTabTitle(f)).toContain('Whiteboard');
      expect(runtime.HasChannelBeenUsed('Whiteboard')).toBe(true);

      await runtime.EndRealtimeSession();
    });
  });

  describe('session review workspace tabs', () => {
    const emptyReview = (): RealtimeSessionReview => ({
      SessionID: 'past-ws-1',
      AgentID: 'agent-1',
      AgentName: 'Sage',
      TargetAgentID: 'agent-1',
      ConversationID: null,
      Status: 'Closed',
      CloseReason: null,
      StartedAt: null,
      LastActiveAt: null,
      ClosedAt: null,
      RecordingFileID: null,
      RecordingStartedAt: null,
      RecordingMedia: null,
      Turns: [],
      DelegatedRuns: [],
      ChannelStates: [],
      Legs: [],
      Artifacts: [],
    });

    it('restores saved Docs (ArtifactWorkspace) and Media workspace tabs, focuses Docs, and keeps Docs read-only', async () => {
      const savedDocs = JSON.stringify({
        activeArtifactId: 'art-1',
        instances: [
          {
            ArtifactID: 'art-1',
            ArtifactVersionID: 'ver-1',
            VersionNumber: 3,
            Name: 'Canadian Maple Syrup Production',
            ArtifactTypeName: 'Excel Spreadsheet',
          },
          {
            ArtifactID: 'art-2',
            ArtifactVersionID: 'ver-2',
            VersionNumber: 2,
            Name: 'Canadian Maple Syrup: Liquid Gold',
            ArtifactTypeName: 'Presentation',
          },
        ],
      });
      const savedMedia = JSON.stringify({
        V: 1,
        Items: [
          {
            Id: 'm-1',
            Type: 'image',
            Url: 'https://example.com/syrup.png',
            DisplayName: 'Syrup Chart',
          },
        ],
        ActiveItemId: 'm-1',
      });
      const review: RealtimeSessionReview = {
        ...emptyReview(),
        ChannelStates: [
          { ChannelName: 'ArtifactWorkspace', StateJson: savedDocs },
          { ChannelName: 'Media', StateJson: savedMedia },
        ],
        Artifacts: [
          { ArtifactID: 'art-1', ArtifactVersionID: 'ver-1', Name: 'Canadian Maple Syrup Production' },
          { ArtifactID: 'art-2', ArtifactVersionID: 'ver-2', Name: 'Canadian Maple Syrup: Liquid Gold' },
        ],
      };

      const session = fakeSession();
      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: Error) => reported.push(error) } },
        ],
        inputs: { Chrome: 'console', ReviewData: review },
        autoDetect: true,
      });
      await settle();

      const stripTitles = queryAll(f, '.s-tab').map((el) => el.textContent?.trim() ?? '');
      expect(stripTitles.some((t) => t.includes('Workspace'))).toBe(true);
      expect(stripTitles.some((t) => t.includes('Media'))).toBe(true);
      expect(query(f, '.s-tab--active')?.textContent?.trim()).toContain('Workspace');

      // Workspace renders both tabs with art-1 selected and no close button (read-only review).
      const workspaceTabs = queryAll(f, '.aw-tab').map((el) => el.textContent?.trim() ?? '');
      expect(workspaceTabs).toHaveLength(2);
      expect(query(f, '.aw-tab--active')?.textContent?.trim()).toContain('Canadian Maple Syrup Production');
      expect(query(f, '.aw-close')).toBeNull();
    });

    it('falls back to deduplicated non-component review.Artifacts in Workspace when no ArtifactWorkspace ChannelState was saved', async () => {
      const review: RealtimeSessionReview = {
        ...emptyReview(),
        Artifacts: [
          { ArtifactID: 'art-1', ArtifactVersionID: 'v1', Name: 'Draft v1' },
          { ArtifactID: 'art-1', ArtifactVersionID: 'v2', Name: 'Draft v2' },
          { ArtifactID: 'art-comp', ArtifactVersionID: 'c1', Name: 'Widget', ArtifactTypeName: 'Component' },
        ],
      };

      const session = fakeSession();
      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: Error) => reported.push(error) } },
        ],
        inputs: { Chrome: 'console', ReviewData: review },
        autoDetect: true,
      });
      await settle();

      expect(query(f, '.s-tab--active')?.textContent?.trim()).toContain('Workspace');
      const workspaceTabs = queryAll(f, '.aw-tab').map((el) => el.textContent?.trim() ?? '');
      expect(workspaceTabs).toHaveLength(1);
      expect(workspaceTabs[0]).toContain('Draft v2');
    });

    it('clears stale Workspace/Media review tabs when transitioning review → live without active live tabs', async () => {
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => undefined });
      try {
        const savedDocs = JSON.stringify({
          activeArtifactId: 'art-1',
          instances: [{ ArtifactID: 'art-1', ArtifactVersionID: 'ver-1', VersionNumber: 1, Name: 'Plan Doc' }],
        });
        const review: RealtimeSessionReview = {
          ...emptyReview(),
          ChannelStates: [{ ChannelName: 'ArtifactWorkspace', StateJson: savedDocs }],
        };

        const session = fakeSession();
        const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
          providers: [
            { provide: RealtimeSessionService, useValue: session.service },
            { provide: ErrorHandler, useValue: { handleError: (error: Error) => reported.push(error) } },
          ],
          inputs: { Chrome: 'console', ReviewData: review },
          autoDetect: true,
        });
        await settle();
        expect(query(f, '.s-tab--active')?.textContent?.trim()).toContain('Workspace');

        // Start live session and resolve empty live channel set: stale review Docs tab must not linger.
        click(f, '.start-live-pill');
        session.active$.next(true);
        session.channels$.next([]);
        f.componentRef.setInput('ReviewData', null);
        await settle();

        expect(f.componentInstance.ReviewWorkspaceEngine).toBeNull();
        f.componentInstance.OnDetailsToggled();
        await settle();
        expect(queryAll(f, '.s-tab')).toHaveLength(0);
      } finally {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
      }
    });

    it('restores saved Browser tab with snapshot + visited URLs from ChannelStates', async () => {
      const savedBrowser = JSON.stringify({
        V: 1,
        CurrentUrl: 'https://example.com/maple',
        History: [{ Url: 'https://example.com/maple', VisitedAt: '2026-11-17T16:00:00Z' }],
        ScreenshotDataUrl: 'data:image/png;base64,AAAA',
      });
      const review: RealtimeSessionReview = {
        ...emptyReview(),
        ChannelStates: [{ ChannelName: 'Remote Browser', StateJson: savedBrowser }],
      };

      const session = fakeSession();
      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: Error) => reported.push(error) } },
        ],
        inputs: { Chrome: 'console', ReviewData: review },
        autoDetect: true,
      });
      await settle();

      expect(query(f, '.s-tab--active')?.textContent?.trim()).toContain('Browser');
      expect(query(f, '.rb-url')?.textContent?.trim()).toBe('https://example.com/maple');
      expect(query(f, '.rb-screenshot')?.getAttribute('src')).toBe('data:image/png;base64,AAAA');
      expect(queryAll(f, '.rb-history__item')).toHaveLength(1);
    });

    it('reconstructs Browser tab retroactively from browser_* DirectActions when no ChannelState exists', async () => {
      const review: RealtimeSessionReview = {
        ...emptyReview(),
        DirectActions: [
          {
            ID: 'act-1',
            CallID: 'call-1',
            ToolName: 'browser_OpenUrl',
            ArgsJson: JSON.stringify({ url: 'https://example.com/start' }),
            ResultJson: JSON.stringify({ success: true, currentUrl: 'https://example.com/final', detail: 'Loaded final page' }),
            Success: true,
            DurationMs: 250,
            At: new Date('2026-11-17T16:01:00Z'),
          },
        ],
      };

      const session = fakeSession();
      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: Error) => reported.push(error) } },
        ],
        inputs: { Chrome: 'console', ReviewData: review },
        autoDetect: true,
      });
      await settle();

      expect(query(f, '.s-tab--active')?.textContent?.trim()).toContain('Browser');
      expect(query(f, '.rb-url')?.textContent?.trim()).toBe('https://example.com/final');
      expect(query(f, '.rb-iframe')).not.toBeNull();
      expect(query(f, '.rb-open-btn')?.getAttribute('href')).toBe('https://example.com/final');
      expect(queryAll(f, '.rb-history__item')).toHaveLength(1);
      expect(query(f, '.rb-history__detail')?.textContent?.trim()).toBe('Loaded final page');
    });

    it('labels the review resume pill "Resume session" and auto-opens restored prior tabs on resume', async () => {
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => undefined });
      try {
        const review: RealtimeSessionReview = {
          ...emptyReview(),
          AgentName: 'Sage',
          ChannelStates: [{ ChannelName: 'Whiteboard', StateJson: '{}' }],
        };
        const session = fakeSession();
        const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
          providers: [
            { provide: RealtimeSessionService, useValue: session.service },
            { provide: ErrorHandler, useValue: { handleError: (error: Error) => reported.push(error) } },
          ],
          inputs: { Chrome: 'console', ReviewData: review },
          autoDetect: true,
        });
        await settle();

        expect(query(f, '.start-live-pill')?.textContent?.trim()).toContain('Resume session');

        // Transition review → resumed live call where PriorChannelStatesJson marked Whiteboard used.
        click(f, '.start-live-pill');
        session.active$.next(true);
        f.componentRef.setInput('ReviewData', null);
        const restoredBoard = new TestWhiteboardChannel();
        session.usedChannels.add('Whiteboard');
        session.channels$.next([restoredBoard]);
        await settle();

        expect(f.componentInstance.DetailsPeek).toBe(true);
        expect(queryAll(f, '.s-tab').map(el => el.textContent?.trim())).toContain('Whiteboard');
      } finally {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
      }
    });

    it('hides ShowDetailsControl on narrow viewports (< 861px) while offering it on wide viewports', async () => {
      const originalMatchMedia = window.matchMedia;
      try {
        let narrow = false;
        Object.defineProperty(window, 'matchMedia', {
          configurable: true,
          writable: true,
          value: (q: string): MediaQueryList =>
            ({
              matches: narrow && q.includes('860px'),
              media: q,
              onchange: null,
              addListener: () => undefined,
              removeListener: () => undefined,
              addEventListener: () => undefined,
              removeEventListener: () => undefined,
              dispatchEvent: () => false,
            }) as MediaQueryList,
        });

        const { f } = await renderWithBoard();
        expect(f.componentInstance.ShowDetailsControl).toBe(true);

        narrow = true;
        expect(f.componentInstance.ShowDetailsControl).toBe(false);
      } finally {
        Object.defineProperty(window, 'matchMedia', {
          configurable: true,
          writable: true,
          value: originalMatchMedia,
        });
      }
    });
  });

  describe('Chrome="bar" (compact horizontal bar)', () => {
    it('renders .call-overlay--bar with mini orb, agent name, audio meter, caption/status, mute, expand, and end controls', async () => {
      const session = fakeSession();
      session.active$.next(true);
      session.state$.next('listening');

      const f = renderComponentFixture(RealtimeSessionOverlayComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: Error) => reported.push(error) } },
        ],
        inputs: { Chrome: 'bar', AgentName: 'Sage', ShowExpandButton: true },
        autoDetect: true,
      });
      await settle();

      expect(query(f, '.call-overlay--bar')).not.toBeNull();
      expect(query(f, '.call-main')).toBeNull();
      expect(query(f, '.call-bar__orb')).not.toBeNull();
      expect(query(f, '.call-bar__agent')?.textContent?.trim()).toBe('Sage');
      expect(query(f, 'mj-audio-meter.call-bar__meter')).not.toBeNull();
      expect(query(f, '.call-bar__caption')?.textContent?.trim()).toBe('Listening');

      session.captions$.next([{ Role: 'Assistant', Text: 'Click the applications switcher in the top left.' }]);
      await settle();
      expect(query(f, '.call-bar__caption')?.textContent?.trim()).toBe('Click the applications switcher in the top left.');

      const expanded = vi.fn();
      const ended = vi.fn();
      f.componentInstance.ExpandRequested.subscribe(expanded);
      f.componentInstance.Ended.subscribe(ended);

      click(f, 'button[title="Open full Sage view"]');
      expect(expanded).toHaveBeenCalledTimes(1);

      click(f, 'button[title="Stop voice guide"]');
      await settle();
      expect(ended).toHaveBeenCalledTimes(1);
    });

    it('hides the expand button unless ShowExpandButton is true and projects [mjRealtimeBarActions]', async () => {
      const session = fakeSession();
      session.active$.next(true);

      @Component({
        standalone: true,
        imports: [RealtimeSessionOverlayComponent],
        template: `
          <mj-realtime-session-overlay Chrome="bar" AgentName="Sage">
            <button mjRealtimeBarActions type="button" class="projected-show-me">Show me</button>
          </mj-realtime-session-overlay>
        `,
      })
      class BarHostComponent {}

      const f = renderComponentFixture(BarHostComponent, {
        providers: [
          { provide: RealtimeSessionService, useValue: session.service },
          { provide: ErrorHandler, useValue: { handleError: (error: Error) => reported.push(error) } },
        ],
        autoDetect: true,
      });
      await settle();

      expect(query(f, 'button[title="Open full Sage view"]')).toBeNull();
      expect(query(f, '.projected-show-me')?.textContent?.trim()).toBe('Show me');
    });
  });
});
