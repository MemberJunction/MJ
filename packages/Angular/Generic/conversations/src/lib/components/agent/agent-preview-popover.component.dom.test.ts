import '@angular/compiler';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompositeKey, EntityInfo, type RunViewParams, type UserInfo } from '@memberjunction/core';
import {
  USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME,
  USER_CONNECTED_ACCOUNT_ENTITY_NAME,
  USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
  type MJConversationDetailEntity,
} from '@memberjunction/core-entities';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { AgentPreviewDataService } from './agent-preview-data.service';
import { AgentPreviewPopoverComponent } from './agent-preview-popover.component';
import { AgentPreviewPopoverService } from './agent-preview-popover.service';
import {
  AGENT_PREVIEW_HOVER_CLOSE_DELAY_MS,
  AGENT_PREVIEW_HOVER_OPEN_DELAY_MS,
  BuildAgentPreviewAccountBindings,
  type AgentPreviewActionEvent,
  type AgentPreviewSummary,
} from './agent-preview-popover.model';
import { MessageItemComponent } from '../message/message-item.component';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const SAGE_AGENT_ID = '22222222-2222-4222-8222-222222222222';
const M365_TYPE_ID = '33333333-3333-4333-8333-333333333333';
const GOOGLE_TYPE_ID = '44444444-4444-4444-8444-444444444444';
const SLACK_TYPE_ID = '55555555-5555-4555-8555-555555555555';
const AI_AGENTS_ENTITY_ID = '66666666-6666-4666-8666-666666666666';

function buildTwelveScopes(): Array<{ scope: string; label: string }> {
  return Array.from({ length: 12 }, (_, idx) => ({
    scope: `Scope.${idx + 1}`,
    label: `Scope ${idx + 1}`,
  }));
}

function makeFakeAnchor(rect: Partial<DOMRect> = {}): HTMLSpanElement {
  const el = document.createElement('span');
  el.textContent = '@Sage';
  document.body.appendChild(el);
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    top: rect.top ?? 120,
    bottom: rect.bottom ?? 144,
    left: rect.left ?? 100,
    right: rect.right ?? 180,
    width: rect.width ?? 80,
    height: rect.height ?? 24,
    x: rect.left ?? 100,
    y: rect.top ?? 120,
    toJSON: () => ({}),
  } as DOMRect);
  return el;
}

describe('Agent Hover Preview Card — Service, Component, Data Loader & Chat Triggers', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
    document.body.innerHTML = '';
  });

  it('opens after 180ms hover delay, cancels 250ms close timer on card mouseenter, and closes on Esc or outside click', () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      imports: [AgentPreviewPopoverComponent],
    });
    const service = TestBed.inject(AgentPreviewPopoverService);
    const trigger = makeFakeAnchor();
    const summary: AgentPreviewSummary = {
      AgentID: SAGE_AGENT_ID,
      Name: 'Sage',
      Status: 'Active',
      Description: 'General-purpose MemberJunction AI assistant.',
      IconClass: 'fa-solid fa-brain',
      LogoURL: null,
      AccountBindings: [
        {
          AccountID: 'acct-m365',
          ProviderName: 'Microsoft 365',
          AccountLabel: 'Work',
          IdentitySummary: 'alex.morgan@northstar.example',
          IconClass: 'fa-brands fa-microsoft',
          LogoURL: null,
          BindingStatus: 'bound',
          ScopeBadgeText: '11/12 scopes',
          StatusSummaryText: 'Bound (11/12 scopes)',
        },
        {
          AccountID: 'acct-google',
          ProviderName: 'Google Workspace',
          AccountLabel: null,
          IdentitySummary: 'claire.personal@example.com',
          IconClass: 'fa-brands fa-google',
          LogoURL: null,
          BindingStatus: 'not-bound',
          ScopeBadgeText: null,
          StatusSummaryText: 'Not bound',
        },
      ],
      BoundAccountCount: 1,
      TotalAccountCount: 2,
    };

    const configuredEvents: AgentPreviewActionEvent[] = [];
    const openedEvents: AgentPreviewActionEvent[] = [];

    // 1. Hover-open respects 180ms delay
    service.RequestOpen({
      SourceID: 'chip-1',
      AgentID: SAGE_AGENT_ID,
      AgentName: 'Sage',
      AnchorElement: trigger,
      SummaryOverride: summary,
      OnConfigureBindings: (e) => configuredEvents.push(e),
      OnOpenAgent: (e) => openedEvents.push(e),
    });

    vi.advanceTimersByTime(AGENT_PREVIEW_HOVER_OPEN_DELAY_MS - 10);
    expect(service.IsVisible).toBe(false);
    expect(document.querySelector('[data-testid="agent-preview-popover"]')).toBeNull();

    vi.advanceTimersByTime(10);
    expect(service.IsVisible).toBe(true);
    const card = document.querySelector('[data-testid="agent-preview-popover"]') as HTMLElement;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain('Sage');
    expect(card.textContent).toContain('Active');
    expect(card.textContent).toContain('Microsoft 365');
    expect(card.textContent).toContain('Bound (11/12 scopes)');
    expect(card.textContent).toContain('Google Workspace');
    expect(card.textContent).toContain('Not bound');
    expect(card.textContent).toContain('1/2 bound');

    // 2. Leaving the trigger starts the 250ms close grace timer (does NOT disappear immediately)
    service.RequestClose('chip-1');
    vi.advanceTimersByTime(AGENT_PREVIEW_HOVER_CLOSE_DELAY_MS - 50);
    expect(service.IsVisible).toBe(true);

    // 3. Moving pointer onto the popover card cancels the close timer (zero hover-gap bug!)
    card.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
    vi.advanceTimersByTime(1000);
    expect(service.IsVisible).toBe(true);

    // 4. Clicking inside the card does not dismiss it via the outside-click listener
    card.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(service.IsVisible).toBe(true);

    // 5. Clicking Configure Bindings emits exact payload and closes the card
    const configBtn = card.querySelector(
      '[data-testid="agent-preview-configure-bindings-btn"]'
    ) as HTMLButtonElement;
    configBtn.click();
    expect(configuredEvents).toEqual([{ AgentID: SAGE_AGENT_ID, AgentName: 'Sage' }]);
    expect(service.IsVisible).toBe(false);

    // 6. Reopen immediately (keyboard focus, 0ms) and click Agent Settings
    service.RequestOpen({
      SourceID: 'chip-1',
      AgentID: SAGE_AGENT_ID,
      AgentName: 'Sage',
      AnchorElement: trigger,
      HoverDelayMs: 0,
      SummaryOverride: summary,
      OnConfigureBindings: (e) => configuredEvents.push(e),
      OnOpenAgent: (e) => openedEvents.push(e),
    });
    expect(service.IsVisible).toBe(true);
    const openBtn = document.querySelector(
      '[data-testid="agent-preview-open-agent-btn"]'
    ) as HTMLButtonElement;
    openBtn.click();
    expect(openedEvents).toEqual([{ AgentID: SAGE_AGENT_ID, AgentName: 'Sage' }]);
    expect(service.IsVisible).toBe(false);

    // 7. Reopen and verify Esc closes immediately
    service.RequestOpen({
      SourceID: 'chip-1',
      AgentID: SAGE_AGENT_ID,
      AgentName: 'Sage',
      AnchorElement: trigger,
      HoverDelayMs: 0,
      SummaryOverride: summary,
    });
    expect(service.IsVisible).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(service.IsVisible).toBe(false);

    // 8. Reopen and verify leaving the card closes cleanly after 250ms grace period
    service.RequestOpen({
      SourceID: 'chip-1',
      AgentID: SAGE_AGENT_ID,
      AgentName: 'Sage',
      AnchorElement: trigger,
      HoverDelayMs: 0,
      SummaryOverride: summary,
    });
    const reopenedCard = document.querySelector('[data-testid="agent-preview-popover"]') as HTMLElement;
    reopenedCard.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    vi.advanceTimersByTime(AGENT_PREVIEW_HOVER_CLOSE_DELAY_MS - 10);
    expect(service.IsVisible).toBe(true);
    vi.advanceTimersByTime(10);
    expect(service.IsVisible).toBe(false);
  });

  it('loads live per-user bindings with ResultType: simple + Fields projection, caches per (userId, agentId), and refreshes after invalidation', async () => {
    vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
      ReadableAgents: [],
    } as unknown as AIEngineBase);

    const observedQueries: RunViewParams[] = [];
    let isBoundNow = true;
    const provider = CreateFakeProvider<Record<string, unknown>>({
      currentUser: { ID: USER_ID, Name: 'Alex', Email: 'alex.morgan@northstar.example', Type: 'Owner' },
      entityByName: (name: string) =>
        new EntityInfo({
          ID: name === 'MJ: AI Agents' ? AI_AGENTS_ENTITY_ID : `ent-${name}`,
          Name: name,
          Fields: [],
        }),
      runViewResults: (params: RunViewParams): Record<string, unknown>[] => {
        observedQueries.push(params);
        if (params.EntityName === 'MJ: AI Agents') {
          return [
            {
              ID: SAGE_AGENT_ID,
              Name: 'Sage',
              Description: 'Helpful chief assistant',
              Status: 'Active',
              IconClass: 'fa-brain',
              LogoURL: null,
            },
          ];
        }
        if (params.EntityName === USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME) {
          return [
            {
              ID: M365_TYPE_ID,
              Name: 'Microsoft 365',
              Code: 'microsoft365',
              IconClass: 'fa-brands fa-microsoft',
              LogoURL: null,
              OAuthConfigJSON: JSON.stringify({ availableScopes: buildTwelveScopes() }),
              FieldSchemaJSON: null,
            },
            {
              ID: GOOGLE_TYPE_ID,
              Name: 'Google Workspace',
              Code: 'google',
              IconClass: 'fa-brands fa-google',
              LogoURL: null,
              OAuthConfigJSON: JSON.stringify({ availableScopes: [{ scope: 'gmail.read', label: 'Gmail' }] }),
              FieldSchemaJSON: null,
            },
          ];
        }
        if (params.EntityName === USER_CONNECTED_ACCOUNT_ENTITY_NAME) {
          return [
            {
              ID: 'acct-m365',
              TypeID: M365_TYPE_ID,
              Type: 'Microsoft 365',
              Label: 'Work',
              ExternalEmail: 'alex.morgan@northstar.example',
              Status: 'Connected',
            },
            {
              ID: 'acct-google',
              TypeID: GOOGLE_TYPE_ID,
              Type: 'Google Workspace',
              Label: null,
              ExternalEmail: 'claire.personal@example.com',
              Status: 'Connected',
            },
          ];
        }
        if (params.EntityName === USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME) {
          return isBoundNow
            ? [
                {
                  ID: 'bind-1',
                  UserConnectedAccountID: 'acct-m365',
                  TargetEntityID: AI_AGENTS_ENTITY_ID,
                  TargetEntity: 'MJ: AI Agents',
                  TargetRecordID: SAGE_AGENT_ID,
                  IsEnabled: true,
                  AllowedScopesJSON: JSON.stringify(buildTwelveScopes().slice(0, 11).map((s) => s.scope)),
                },
              ]
            : [];
        }
        return [];
      },
    });

    TestBed.configureTestingModule({});
    const dataService = TestBed.inject(AgentPreviewDataService);

    const first = await dataService.LoadAgentPreview({
      AgentID: SAGE_AGENT_ID,
      CurrentUser: { ID: USER_ID } as UserInfo,
      Provider: provider,
    });

    // All 4 batched queries use ResultType: 'simple' and explicit Fields projection
    expect(observedQueries).toHaveLength(4);
    expect(observedQueries.every((q) => q.ResultType === 'simple')).toBe(true);
    expect(observedQueries.every((q) => Array.isArray(q.Fields) && q.Fields.length > 0)).toBe(true);

    expect(first.Name).toBe('Sage');
    expect(first.Status).toBe('Active');
    expect(first.BoundAccountCount).toBe(1);
    expect(first.TotalAccountCount).toBe(2);
    expect(first.AccountBindings[0]).toMatchObject({
      ProviderName: 'Microsoft 365',
      BindingStatus: 'bound',
      StatusSummaryText: 'Bound (11/12 scopes)',
    });
    expect(first.AccountBindings[1]).toMatchObject({
      ProviderName: 'Google Workspace',
      BindingStatus: 'not-bound',
      StatusSummaryText: 'Not bound',
    });

    // Session cache hit: second load performs zero additional RunViews calls
    const cached = await dataService.LoadAgentPreview({
      AgentID: SAGE_AGENT_ID,
      CurrentUser: { ID: USER_ID } as UserInfo,
      Provider: provider,
    });
    expect(cached).toBe(first);
    expect(observedQueries).toHaveLength(4);

    // After edit + InvalidateAgent, refreshes live state immediately
    isBoundNow = false;
    dataService.InvalidateAgent(SAGE_AGENT_ID, provider);
    const refreshed = await dataService.LoadAgentPreview({
      AgentID: SAGE_AGENT_ID,
      CurrentUser: { ID: USER_ID } as UserInfo,
      Provider: provider,
    });
    expect(observedQueries).toHaveLength(8);
    expect(refreshed.BoundAccountCount).toBe(0);
    expect(refreshed.AccountBindings.every((b) => b.BindingStatus === 'not-bound')).toBe(true);
  });

  it('sorts Bound -> Paused -> Not bound and handles wildcard all-scopes & invalid-scopes fail-closed', () => {
    const rows = BuildAgentPreviewAccountBindings({
      AgentID: SAGE_AGENT_ID,
      AiAgentsEntityID: AI_AGENTS_ENTITY_ID,
      AccountTypes: [
        {
          ID: M365_TYPE_ID,
          Name: 'Microsoft 365',
          Code: 'm365',
          IconClass: 'fa-brands fa-microsoft',
          LogoURL: null,
          OAuthConfigJSON: JSON.stringify({ availableScopes: buildTwelveScopes() }),
          FieldSchemaJSON: null,
        },
        {
          ID: GOOGLE_TYPE_ID,
          Name: 'Google Workspace',
          Code: 'google',
          IconClass: 'fa-brands fa-google',
          LogoURL: null,
          OAuthConfigJSON: JSON.stringify({ availableScopes: [{ scope: 'mail', label: 'Mail' }] }),
          FieldSchemaJSON: null,
        },
        {
          ID: SLACK_TYPE_ID,
          Name: 'Slack',
          Code: 'slack',
          IconClass: 'fa-brands fa-slack',
          LogoURL: null,
          OAuthConfigJSON: JSON.stringify({ availableScopes: [{ scope: 'chat:write', label: 'Chat' }] }),
          FieldSchemaJSON: null,
        },
      ],
      Accounts: [
        { ID: 'a-slack', TypeID: SLACK_TYPE_ID, Type: 'Slack', Label: null, ExternalEmail: 'a@b.com', DisplayName: null, ExternalAccountID: null, Status: 'Connected' },
        { ID: 'a-google', TypeID: GOOGLE_TYPE_ID, Type: 'Google Workspace', Label: null, ExternalEmail: 'a@g.com', DisplayName: null, ExternalAccountID: null, Status: 'Connected' },
        { ID: 'a-m365', TypeID: M365_TYPE_ID, Type: 'Microsoft 365', Label: 'Work', ExternalEmail: 'a@m.com', DisplayName: null, ExternalAccountID: null, Status: 'Connected' },
      ],
      Bindings: [
        {
          ID: 'b-m365',
          UserConnectedAccountID: 'a-m365',
          TargetEntityID: AI_AGENTS_ENTITY_ID,
          TargetEntity: 'MJ: AI Agents',
          TargetRecordID: SAGE_AGENT_ID.toLowerCase(),
          IsEnabled: true,
          AllowedScopesJSON: null, // wildcard all scopes
        },
        {
          ID: 'b-google',
          UserConnectedAccountID: 'a-google',
          TargetEntityID: AI_AGENTS_ENTITY_ID,
          TargetEntity: 'MJ: AI Agents',
          TargetRecordID: SAGE_AGENT_ID,
          IsEnabled: false,
          AllowedScopesJSON: 'not-valid-json',
        },
      ],
    });

    expect(rows.map((r) => [r.ProviderName, r.BindingStatus, r.StatusSummaryText])).toEqual([
      ['Microsoft 365', 'bound', 'Bound (12/12 scopes)'],
      ['Google Workspace', 'paused', 'Paused (Invalid scopes)'],
      ['Slack', 'not-bound', 'Not bound'],
    ]);
  });

  it('MessageItemComponent attaches data-agent-id to @Agent mention pills and forwards hover/action events cleanly', () => {
    const requestOpen = vi.fn();
    const requestClose = vi.fn();
    const item = Object.create(MessageItemComponent.prototype) as MessageItemComponent;
    const configured: AgentPreviewActionEvent[] = [];
    const openedRecords: Array<{ entityName: string; compositeKey: CompositeKey }> = [];

    Object.assign(item as unknown as Record<string, unknown>, {
      message: {
        ID: 'msg-1',
        Role: 'User',
        Message: `@{"type":"agent","id":"${SAGE_AGENT_ID}","name":"Sage"} please check my inbox`,
      } as Partial<MJConversationDetailEntity>,
      CurrentUser: { ID: USER_ID, Name: 'Alex' } as UserInfo,
      Provider: null,
      ConfigureAgentBindings: { emit: (e: AgentPreviewActionEvent) => configured.push(e) },
      OpenEntityRecord: { emit: (e: { entityName: string; compositeKey: CompositeKey }) => openedRecords.push(e) },
      agentPreviewPopover: { RequestOpen: requestOpen, RequestClose: requestClose },
      mentionAutocomplete: {
        getAvailableAgents: () => [{ ID: SAGE_AGENT_ID, Name: 'Sage', IconClass: 'fa-brain', LogoURL: null }],
        getAvailableUsers: () => [],
      },
    });

    const html = (item as unknown as { transformMentionsToHTML: (text: string, inline: boolean) => string })
      .transformMentionsToHTML(item.message.Message!, false);
    const wrapper = document.createElement('div');
    wrapper.innerHTML = html;
    const chip = wrapper.querySelector('.mention-badge.agent') as HTMLElement;
    expect(chip).not.toBeNull();
    expect(chip.getAttribute('data-agent-id')).toBe(SAGE_AGENT_ID);
    expect(chip.getAttribute('data-agent-name')).toBe('Sage');
    expect(chip.getAttribute('tabindex')).toBe('0');

    // Hovering the chip invokes RequestOpen with 180ms delay and action callbacks
    const mouseOver = new MouseEvent('mouseover', { bubbles: true });
    Object.defineProperty(mouseOver, 'target', { value: chip });
    item.OnMessageBubbleMouseOver(mouseOver);

    expect(requestOpen).toHaveBeenCalledTimes(1);
    const openArg = requestOpen.mock.calls[0][0];
    expect(openArg.AgentID).toBe(SAGE_AGENT_ID);
    expect(openArg.AgentName).toBe('Sage');
    expect(openArg.HoverDelayMs).toBe(AGENT_PREVIEW_HOVER_OPEN_DELAY_MS);

    // Triggering the callbacks emits ConfigureAgentBindings and OpenEntityRecord ('MJ: AI Agents')
    openArg.OnConfigureBindings({ AgentID: SAGE_AGENT_ID, AgentName: 'Sage' });
    openArg.OnOpenAgent({ AgentID: SAGE_AGENT_ID, AgentName: 'Sage' });
    expect(configured).toEqual([{ AgentID: SAGE_AGENT_ID, AgentName: 'Sage' }]);
    expect(openedRecords).toHaveLength(1);
    expect(openedRecords[0].entityName).toBe('MJ: AI Agents');
    expect(openedRecords[0].compositeKey.GetValueByFieldName('ID')).toBe(SAGE_AGENT_ID);

    // Leaving the chip schedules close via RequestClose
    const mouseOut = new MouseEvent('mouseout', { bubbles: true });
    Object.defineProperty(mouseOut, 'target', { value: chip });
    item.OnMessageBubbleMouseOut(mouseOut);
    expect(requestClose).toHaveBeenCalledTimes(1);
  });

  it('uses only --mj-* semantic design tokens in agent-preview-popover.component.css with zero hardcoded colors', () => {
    const css = readFileSync(resolve(__dirname, 'agent-preview-popover.component.css'), 'utf8');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/i);
    expect(css).not.toMatch(/\bhsla?\s*\(/i);
    expect(css).not.toMatch(/\.mj-btn\b/);
    expect(css).toContain('var(--mj-bg-surface-elevated)');
    expect(css).toContain('var(--mj-status-success-bg)');
    expect(css).toMatch(/\.mj-agent-preview-footer\s*\{[^}]*flex-wrap:\s*wrap/);
  });

  it('widens the popover to 356px on desktop viewports and clamps left offset so footer buttons never clip', () => {
    TestBed.configureTestingModule({
      imports: [AgentPreviewPopoverComponent],
    });
    const fixture = TestBed.createComponent(AgentPreviewPopoverComponent);
    const component = fixture.componentInstance;
    component.SummaryOverride = {
      AgentID: SAGE_AGENT_ID,
      Name: 'Sage',
      Status: 'Active',
      Description: 'Helpful assistant',
      IconClass: 'fa-solid fa-brain',
      LogoURL: null,
      AccountBindings: [],
      BoundAccountCount: 0,
      TotalAccountCount: 0,
    };
    component.AnchorRect = {
      top: 120,
      bottom: 144,
      left: window.innerWidth - 100,
      right: window.innerWidth - 20,
      width: 80,
      height: 24,
    };
    component.Visible = true;
    fixture.detectChanges();

    const expectedWidth = Math.min(356, window.innerWidth - 24);
    expect(component.PopoverStyle['width']).toBe(`${expectedWidth}px`);
    const leftPx = Number.parseFloat(component.PopoverStyle['left']);
    expect(leftPx + expectedWidth).toBeLessThanOrEqual(window.innerWidth - 12);
  });
});
