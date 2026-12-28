import '@angular/compiler';
import { CommonModule } from '@angular/common';
import { OverlayModule } from '@angular/cdk/overlay';
import { EventEmitter } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import { UserInfoEngine, type MJConversationEntity } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ConversationAgentPickerComponent } from './conversation-agent-picker.component';
import { MessageInputComponent } from '../message/message-input.component';

const PEPPER_ID = '11111111-1111-4111-8111-111111111111';
const DEMO_LOOP_ID = '22222222-2222-4222-8222-222222222222';
const SAGE_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';

function makeConversation(defaultAgentId: string | null): MJConversationEntity {
  return {
    ID: 'conv-1',
    Name: 'Demo Loop Test',
    UserID: USER_ID,
    DefaultAgentID: defaultAgentId,
    Save: vi.fn(async () => true),
  } as Partial<MJConversationEntity> as MJConversationEntity;
}

describe('Composer bottom-left agent picker — syncs with active replying agent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  function setupPicker() {
    const agents = [
      {
        ID: PEPPER_ID,
        Name: 'Pepper',
        Status: 'Active',
        ParentID: null,
        InvocationMode: 'Top-Level',
        IconClass: 'fa-solid fa-pepper-hot',
        LogoURL: null,
      },
      {
        ID: DEMO_LOOP_ID,
        Name: 'Demo Loop Agent',
        Status: 'Active',
        ParentID: null,
        InvocationMode: 'Top-Level',
        IconClass: 'fa-solid fa-arrows-spin',
        LogoURL: null,
      },
      {
        ID: SAGE_ID,
        Name: 'Sage',
        Status: 'Active',
        ParentID: null,
        InvocationMode: 'Top-Level',
        IconClass: 'fa-solid fa-brain',
        LogoURL: null,
      },
    ];
    vi.spyOn(AIEngineBase.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(AIEngineBase.Instance, 'ReadableAgents', 'get').mockReturnValue(
      agents as unknown as AIEngineBase['ReadableAgents']
    );
    vi.spyOn(UserInfoEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);

    TestBed.configureTestingModule({
      declarations: [ConversationAgentPickerComponent],
      imports: [CommonModule, OverlayModule],
      providers: [
        { provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } },
      ],
    });

    return { agents };
  }

  it('displays Demo Loop Agent in the bottom-left pill when replying to Demo Loop Agent even if Conversation.DefaultAgentID is Pepper', async () => {
    const { agents } = setupPicker();
    const fixture = TestBed.createComponent(ConversationAgentPickerComponent);
    const comp = fixture.componentInstance;

    // Conversation default is still Pepper, but the user tagged / is replying to Demo Loop Agent
    comp.Conversation = makeConversation(PEPPER_ID);
    comp.CurrentUser = { ID: USER_ID, Name: 'Amith' } as UserInfo;
    comp.Appearance = 'ghost';
    comp.Placement = 'above';
    comp.ActiveAgentID = DEMO_LOOP_ID;
    comp.ActiveAgentName = 'Demo Loop Agent';

    await comp.ngOnInit();
    fixture.detectChanges();

    const triggerLabel = (fixture.nativeElement as HTMLElement).querySelector(
      '.mj-cv-agent-picker__label'
    );
    expect(triggerLabel?.textContent?.trim()).toBe('Demo Loop Agent');
    expect(comp.CurrentAgentIconClass).toBe('fa-solid fa-arrows-spin');
    expect(comp.IsSelected(agents[1] as unknown as Parameters<ConversationAgentPickerComponent['IsSelected']>[0])).toBe(true);
    expect(comp.IsSelected(agents[0] as unknown as Parameters<ConversationAgentPickerComponent['IsSelected']>[0])).toBe(false);
  });

  it('allows explicitly switching back to Pepper via dropdown even when Conversation.DefaultAgentID is already Pepper', async () => {
    const { agents } = setupPicker();
    const fixture = TestBed.createComponent(ConversationAgentPickerComponent);
    const comp = fixture.componentInstance;
    const emitted: Array<string | null> = [];
    comp.AgentChanged.subscribe((id) => emitted.push(id));

    comp.Conversation = makeConversation(PEPPER_ID);
    comp.ActiveAgentID = DEMO_LOOP_ID;
    comp.ActiveAgentName = 'Demo Loop Agent';
    await comp.ngOnInit();
    fixture.detectChanges();

    await comp.PickAgent(agents[0] as unknown as Parameters<ConversationAgentPickerComponent['PickAgent']>[0]);
    expect(emitted).toEqual([PEPPER_ID]);
  });

  it('falls back to Conversation.DefaultAgentID or Auto when ActiveAgentID is unset', async () => {
    setupPicker();
    const fixture = TestBed.createComponent(ConversationAgentPickerComponent);
    const comp = fixture.componentInstance;

    comp.Conversation = makeConversation(PEPPER_ID);
    comp.ActiveAgentID = null;
    await comp.ngOnInit();
    fixture.detectChanges();
    expect(comp.CurrentAgentLabel).toBe('Pepper');

    comp.Conversation = makeConversation(null);
    fixture.changeDetectorRef.markForCheck();
    fixture.detectChanges();
    expect(comp.CurrentAgentLabel).toBe('Auto');
  });

  it('MessageInputComponent.OnComposerAgentPicked inserts an @Pepper mention when switching back from Demo Loop Agent', () => {
    vi.spyOn(AIEngineBase.Instance, 'ReadableAgents', 'get').mockReturnValue([
      { ID: PEPPER_ID, Name: 'Pepper', IconClass: 'fa-pepper-hot', LogoURL: null },
      { ID: DEMO_LOOP_ID, Name: 'Demo Loop Agent', IconClass: 'fa-arrows-spin', LogoURL: null },
    ] as unknown as AIEngineBase['ReadableAgents']);

    const insertMention = vi.fn(() => true);
    const markForCheck = vi.fn();
    const emitted: Array<string | null> = [];

    const comp = Object.create(MessageInputComponent.prototype) as MessageInputComponent;
    const internals = comp as unknown as Record<string, unknown>;
    internals['ConversationAgentChanged'] = new EventEmitter<string | null>();
    (internals['ConversationAgentChanged'] as EventEmitter<string | null>).subscribe((id) => emitted.push(id));
    internals['InputBox'] = { InsertMention: insertMention };
    internals['cdr'] = { markForCheck };
    Object.defineProperty(comp, 'CurrentRouteAgent', {
      get: () => ({ ID: DEMO_LOOP_ID, Name: 'Demo Loop Agent', IsConversationManager: false }),
      configurable: true,
    });

    comp.OnComposerAgentPicked(PEPPER_ID);

    expect(emitted).toEqual([PEPPER_ID]);
    expect(insertMention).toHaveBeenCalledTimes(1);
    expect(insertMention).toHaveBeenCalledWith(
      expect.objectContaining({ id: PEPPER_ID, type: 'agent', name: 'Pepper' }),
      true
    );
  });
});
