/**
 * The Meet landing's preview-room card: shown to holders of `Realtime: Advanced Session Controls`, it opens the meeting
 * room in preview mode, and leaving that room comes back to the landing.
 *
 * The meeting room and the invite dialog are replaced with stubs that take the same inputs, so these tests assert the
 * resource's landing and what it hands the room, not the room itself.
 */
import { describe, expect, it, vi, afterEach } from 'vitest';
import { ChangeDetectorRef, Component, EventEmitter, Input, Output } from '@angular/core';
import { By } from '@angular/platform-browser';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { IMetadataProvider } from '@memberjunction/core';
import type { RealtimeModelVoices } from '@memberjunction/graphql-dataprovider';
import {
  MJMeetModelVoicePickerComponent,
  type MJLiveKitConnectionMode,
  type TurnAddressingChoice,
  type TurnModeChoice,
} from '@memberjunction/ng-mj-livekit-room';
import { NavigationService } from '@memberjunction/ng-shared';
import { clearOverlayContainers, overlayQueryAll } from '@memberjunction/ng-test-utils';
import { LiveKitRoomResource } from './livekit-room-resource.component';

@Component({ selector: 'mj-livekit-agent-room', standalone: true, template: '' })
class StubAgentRoom {
  @Input() Mode: MJLiveKitConnectionMode = 'agent';
  @Input() RoomName: string | null = null;
  @Input() AgentID: string | null = null;
  @Input() TargetAgentID: string | null = null;
  @Input() AgentName: string | null = null;
  @Input() AvailableAgents: { ID: string; Name: string }[] = [];
  @Input() RealtimeModelID: string | null = null;
  @Input() RealtimeVoice: string | null = null;
  @Input() PreferredAvatarId: string | null = null;
  @Input() CanPickModelVoice = false;
  @Input() AvailableModels: RealtimeModelVoices[] = [];
  @Input() Provider: IMetadataProvider | null = null;
  @Input() ShowAgentState = false;
  @Input() ShowWhiteboard = false;
  @Input() EnableLayoutSwitcher = false;
  @Input() EnablePinning = false;
  @Input() TurnMode: TurnModeChoice | null = null;
  @Input() TurnAddressing: TurnAddressingChoice | null = null;
  @Input() EnableRecording = true;
  @Input() ShortcutsActive = true;
  @Input() ShowExplorerBack = false;
  @Input() ExplorerBackLabel = 'Explorer';
  @Output() Connected = new EventEmitter<void>();
  @Output() Disconnected = new EventEmitter<void>();
  @Output() ErrorOccurred = new EventEmitter<void>();
  @Output() InvitePeopleRequested = new EventEmitter<string | null>();
  @Output() ExplorerBackRequested = new EventEmitter<void>();
}

@Component({ selector: 'mj-dialog', standalone: true, template: '<ng-content></ng-content>' })
class StubDialog {
  @Input() Visible = false;
  @Input() Title = '';
  @Input() Size = '';
  @Input() Width = 0;
  @Output() Close = new EventEmitter<void>();
}

describe('LiveKitRoomResource: the preview room card (DOM)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The Meet landing, as once the agents are resolved; whether the user holds the advanced session controls as given. */
  const landing = (holdsAdvancedControls: boolean): ComponentFixture<LiveKitRoomResource> => {
    // Resolving the agents needs the AI engine; these tests start from the landing it leads to.
    vi.spyOn(LiveKitRoomResource.prototype, 'ngOnInit').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      declarations: [LiveKitRoomResource],
      imports: [StubAgentRoom, StubDialog, MJMeetModelVoicePickerComponent],
      providers: [{ provide: NavigationService, useValue: {} }],
    });
    const f = TestBed.createComponent(LiveKitRoomResource);
    f.componentInstance.Phase = 'landing';
    f.componentInstance.CanPickModelVoice = holdsAdvancedControls;
    f.detectChanges();
    return f;
  };
  const titles = (f: ComponentFixture<LiveKitRoomResource>): string[] =>
    Array.from<Element>(f.nativeElement.querySelectorAll('.mj-lk-card__t')).map((t) => t.firstChild?.textContent?.trim() ?? '');
  const room = (f: ComponentFixture<LiveKitRoomResource>): StubAgentRoom | null =>
    f.debugElement.query(By.directive(StubAgentRoom))?.componentInstance ?? null;

  it('shows the preview room card to holders of the advanced session controls', () => {
    expect(titles(landing(true))).toEqual(['New room', 'Join existing', 'History', 'Preview room']);
  });

  it('shows no preview room card to anyone else', () => {
    expect(titles(landing(false))).toEqual(['New room', 'Join existing', 'History']);
  });

  it('opens the meeting room in preview mode, and leaving it comes back to the landing', () => {
    const f = landing(true);
    (f.nativeElement.querySelector('.mj-lk-card--preview') as HTMLButtonElement).click();
    f.detectChanges();
    expect(room(f)?.Mode).toBe('preview');

    f.componentInstance.OnRoomLeft();
    f.detectChanges();
    expect(room(f)).toBeNull();
    expect(f.componentInstance.RoomMode).toBe('agent');
    expect(titles(f)).toContain('Preview room');
  });
});

/**
 * The pre-join model/voice picker (`mj-meet-model-voice-picker`): one voice option per persona, so two personas sharing a
 * voice id (Puck, and Ben: Puck's voice with a face) are two options, only the picked one shows picked, either hands the
 * room the voice id, and the face hands it the avatar. Voices are for everyone; the model picker and the legacy
 * turn-taking overrides follow the authorization and the agent's policy.
 */
describe('LiveKitRoomResource: the pre-join model/voice picker (DOM)', () => {
  const MODELS: RealtimeModelVoices[] = [
    {
      ModelID: 'model-a',
      ModelName: 'Live Voice Model',
      Voices: [
        { ID: 'Puck', Name: 'Puck', PersonaID: 'p-puck' },
        { ID: 'Puck', Name: 'Ben', PersonaID: 'p-ben', AvatarID: 'Ben' },
        { ID: 'Kore', Name: 'Kore' },
      ],
    },
  ];

  afterEach(() => {
    vi.restoreAllMocks();
    clearOverlayContainers();
  });

  type Fixture = ComponentFixture<LiveKitRoomResource>;
  const refresh = (f: Fixture) => {
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();
  };
  const settle = async (f: Fixture) => {
    refresh(f);
    await f.whenStable(); // ngModel writes the dropdown's value in a microtask
    refresh(f);
  };

  /** The pre-join picker, as once the agents and models are loaded, with a voice model chosen. */
  const picking = async (over: { CanPick?: boolean; ModelId?: string | null; Models?: RealtimeModelVoices[] } = {}): Promise<Fixture> => {
    vi.spyOn(LiveKitRoomResource.prototype, 'ngOnInit').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      declarations: [LiveKitRoomResource],
      imports: [StubAgentRoom, StubDialog, MJMeetModelVoicePickerComponent],
      providers: [{ provide: NavigationService, useValue: {} }],
    });
    const f = TestBed.createComponent(LiveKitRoomResource);
    f.componentInstance.Phase = 'picking';
    f.componentInstance.CanPickModelVoice = over.CanPick ?? true;
    f.componentInstance.RealtimeModels = over.Models ?? MODELS;
    f.componentInstance.Agents = [
      { ID: 'agent-1', Name: 'Sage', Description: null },
      { ID: 'agent-2', Name: 'Locked', Description: null, AllowModelOverride: false },
    ];
    f.componentInstance.SelectedTargetId = 'agent-1';
    f.componentInstance.SelectedModelId = over.ModelId === undefined ? 'model-a' : over.ModelId;
    await settle(f);
    return f;
  };
  const trigger = (f: Fixture) => f.nativeElement.querySelector('[data-testid="mj-lk-prejoin-model-voice"] .mj-dropdown') as HTMLElement | null;
  const optionName = (o: Element) => o.querySelector('.mj-mvp__voice-name')?.textContent?.trim() ?? o.textContent?.trim();
  const openList = (f: Fixture) => {
    trigger(f)!.click();
    refresh(f);
  };
  const closeList = (f: Fixture) => {
    (document.querySelector('.mj-dropdown-backdrop') as HTMLElement | null)?.click();
    refresh(f);
  };
  /** Picks the option named `name` the way a user does. */
  const pick = async (f: Fixture, name: string) => {
    openList(f);
    (overlayQueryAll('.mj-dropdown-option').find((o) => optionName(o) === name) as HTMLElement).click();
    await settle(f);
  };
  const picked = (f: Fixture) => {
    openList(f);
    const names = overlayQueryAll('.mj-dropdown-option[aria-selected="true"]').map(optionName);
    closeList(f);
    return names;
  };
  const room = (f: Fixture): StubAgentRoom | null => f.debugElement.query(By.directive(StubAgentRoom))?.componentInstance ?? null;
  const modelSelect = (f: Fixture) => f.nativeElement.querySelector('[data-testid="mj-mvp-model"]') as HTMLSelectElement | null;

  it('lists two personas that share a voice id as two options, with no duplicate keys', async () => {
    const warn = vi.spyOn(console, 'warn');
    const f = await picking();
    openList(f);
    expect(overlayQueryAll('.mj-dropdown-option').map(optionName)).toEqual(['Default voice', 'Puck', 'Ben', 'Kore']);
    // Angular checks the keys when it updates a drawn list, not when it first draws one: check the list again.
    refresh(f);
    expect(warn.mock.calls.some((call) => String(call[0]).includes('NG0955'))).toBe(false);
  });

  it('shows only the picked option as picked, and hands the room the voice id and the avatar', async () => {
    const f = await picking();
    await pick(f, 'Ben');
    expect(picked(f)).toEqual(['Ben']);
    await pick(f, 'Puck');
    expect(picked(f)).toEqual(['Puck']);

    // Drawn again (back to the landing and in again), the list still shows the picked persona, not every match of its id.
    for (const phase of ['landing', 'picking'] as const) {
      f.componentInstance.Phase = phase;
      refresh(f);
    }
    await settle(f);
    expect(picked(f)).toEqual(['Puck']);

    await pick(f, 'Ben');
    expect(f.componentInstance.SelectedVoice).toBe('Puck');
    expect(f.nativeElement.textContent).toContain('Comes with an avatar');

    f.componentInstance.Phase = 'live';
    refresh(f);
    expect(room(f)?.RealtimeVoice).toBe('Puck');
    expect(room(f)?.PreferredAvatarId).toBe('Ben');
  });

  it("offers every user a voice — the first model's with \"Default model\" — but no model or turn-taking pickers without the authorization", async () => {
    const f = await picking({ CanPick: false, ModelId: null });
    expect(modelSelect(f)).toBeNull();
    expect(f.nativeElement.querySelector('#mj-lk-turn-mode')).toBeNull();
    expect(f.nativeElement.querySelector('#mj-lk-turn-addressing')).toBeNull();
    expect(f.nativeElement.textContent).not.toContain('dev');
    openList(f);
    expect(overlayQueryAll('.mj-dropdown-option').map(optionName)).toEqual(['Default voice', 'Puck', 'Ben', 'Kore']);
  });

  it('shows the model and turn-taking pickers with the authorization, and hides the model for an agent that forbids it', async () => {
    const f = await picking();
    expect(modelSelect(f)).not.toBeNull();
    expect(f.nativeElement.querySelector('#mj-lk-turn-mode')).not.toBeNull();

    const target = f.nativeElement.querySelector('#mj-lk-target') as HTMLSelectElement;
    target.value = 'agent-2';
    target.dispatchEvent(new Event('change'));
    await settle(f);
    expect(f.componentInstance.SelectedModelId).toBeNull();
    expect(modelSelect(f)).toBeNull();
    expect(trigger(f)).not.toBeNull();
  });

  it('switching the model clears the voice', async () => {
    const f = await picking({ Models: [...MODELS, { ModelID: 'model-b', ModelName: 'Fast', Voices: [{ ID: 'Sky', Name: 'Sky' }] }] });
    await pick(f, 'Ben');
    const select = modelSelect(f)!;
    select.value = 'model-b';
    select.dispatchEvent(new Event('change'));
    await settle(f);
    expect(f.componentInstance.SelectedModelId).toBe('model-b');
    expect(f.componentInstance.SelectedVoice).toBeNull();
    expect(f.componentInstance.SelectedVoiceOption).toBeNull();
    expect(f.componentInstance.SelectedAvatarId).toBeNull();
  });
});
