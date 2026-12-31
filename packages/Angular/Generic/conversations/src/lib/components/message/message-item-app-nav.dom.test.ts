import { Component } from '@angular/core';
import { CommonModule } from '@angular/common';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CompositeKey, IMetadataProvider } from '@memberjunction/core';
import { ConversationEngine, type MJConversationDetailEntity } from '@memberjunction/core-entities';
import { MarkdownComponent } from '@memberjunction/ng-markdown';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { MessageItemComponent } from './message-item.component';
import type { OpenAppNavigationEvent } from '../../models/app-navigation-event';

function buildProvider(): IMetadataProvider {
  return {
    Applications: [
      {
        ID: '78B0C46C-2E66-4956-9FBF-71B204FEFB68',
        Name: 'Inbox',
        Path: 'inbox',
        Icon: 'fa-solid fa-envelope',
      },
      {
        ID: 'D0000000-0000-4000-8000-00000000000D',
        Name: 'Data Explorer',
        Path: 'data-explorer',
        Icon: 'fa-table-cells',
      },
    ],
    EntityByName: () => undefined,
  } as unknown as IMetadataProvider;
}

describe('MessageItemComponent — Direct OpenApp Navigation Chips (DOM)', () => {
  beforeEach(() => {
    ConversationEngine.Instance.ClearCache();
  });

  function makeMessageItem(messageText: string): {
    item: MessageItemComponent;
    openedApps: OpenAppNavigationEvent[];
    openedRecords: Array<{ entityName: string; compositeKey: CompositeKey }>;
  } {
    const item = Object.create(MessageItemComponent.prototype) as MessageItemComponent;
    const openedApps: OpenAppNavigationEvent[] = [];
    const openedRecords: Array<{ entityName: string; compositeKey: CompositeKey }> = [];

    Object.assign(item as unknown as Record<string, unknown>, {
      Provider: buildProvider(),
      ShowCitedSources: true,
      EnableInlineCitations: true,
      message: {
        ID: 'msg-app-nav-1',
        ConversationID: 'conv-app-nav-1',
        Role: 'AI',
        Status: 'Complete',
        Message: messageText,
      } as unknown as MJConversationDetailEntity,
      agentService: { ConversationManagerAgentName: 'Sage' },
      mentionAutocomplete: {
        getAvailableAgents: () => [],
        getAvailableUsers: () => [],
        getAvailableEntities: () => [],
        getAvailableQueries: () => [],
        getQueriesEntityIcon: () => 'fa-solid fa-database',
      },
      OpenApp: {
        emit: (payload: OpenAppNavigationEvent) => openedApps.push(payload),
      },
      OpenEntityRecord: {
        emit: (payload: { entityName: string; compositeKey: CompositeKey }) => openedRecords.push(payload),
      },
      DiagnosticRequested: { emit: vi.fn() },
    });

    return { item, openedApps, openedRecords };
  }

  it('renders both @{type:"app",...} and [[app:...]] as accessible chips and emits OpenApp on click, Enter, and Space', () => {
    const { item, openedApps, openedRecords } = makeMessageItem(
      'Open @{type:"app", app:"Inbox", nav:"Inbox", params:{"view":"calendar"}, label:"Open Calendar"} or [[app:Inbox||view=needsReply|Needs Reply]].'
    );

    const html = (item as unknown as { computeDisplayMessage: () => string }).computeDisplayMessage();

    const container = document.createElement('div');
    container.innerHTML = html;
    const chips = Array.from(container.querySelectorAll('.mention-badge.app.app-nav-chip')) as HTMLElement[];
    expect(chips).toHaveLength(2);

    // Chip 1 (JSON syntax)
    expect(chips[0].getAttribute('role')).toBe('link');
    expect(chips[0].getAttribute('tabindex')).toBe('0');
    expect(chips[0].getAttribute('data-app-target')).toBe('Inbox');
    expect(chips[0].getAttribute('data-app-nav')).toBe('Inbox');
    expect(chips[0].textContent).toContain('Open Calendar');
    expect(chips[0].querySelector('i.fa-envelope')).not.toBeNull();
    expect(chips[0].querySelector('i.app-nav-launch-icon')).not.toBeNull();

    // Chip 2 (Bracket syntax with omitted nav)
    expect(chips[1].getAttribute('data-app-target')).toBe('Inbox');
    expect(chips[1].getAttribute('data-app-nav')).toBeNull();
    expect(chips[1].textContent).toContain('Needs Reply');

    // App chips must NOT pollute CitedSources footer
    expect(item.CitedSources).toHaveLength(0);

    // Click chip 1
    item.OnMessageBubbleClick({
      target: chips[0],
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as MouseEvent);

    // Keyboard Enter on chip 2
    item.OnMessageBubbleKeydown({
      key: 'Enter',
      target: chips[1],
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    // Keyboard Space on chip 1
    item.OnMessageBubbleKeydown({
      key: ' ',
      target: chips[0],
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(openedRecords).toHaveLength(0);
    expect(openedApps).toEqual([
      { AppNameOrID: 'Inbox', NavItemName: 'Inbox', QueryParams: { view: 'calendar' } },
      { AppNameOrID: 'Inbox', QueryParams: { view: 'needsReply' } },
      { AppNameOrID: 'Inbox', NavItemName: 'Inbox', QueryParams: { view: 'calendar' } },
    ]);
  });

  it('escapes HTML/XSS payloads cleanly and strips prototype-pollution keys on render and click', () => {
    const xssPayload =
      '@{"type":"app","app":"Inbox","params":{"__proto__":"pwn","constructor":"bad","prototype":"x","view":"calendar"},"label":"<img src=x onerror=alert(1)>Calendar"}';
    const { item, openedApps } = makeMessageItem(xssPayload);

    const html = (item as unknown as { computeDisplayMessage: () => string }).computeDisplayMessage();
    const container = document.createElement('div');
    container.innerHTML = html;

    // Zero injected <img> or <script> tags
    expect(container.querySelectorAll('img')).toHaveLength(0);
    expect(container.querySelectorAll('script')).toHaveLength(0);

    const chip = container.querySelector('.mention-badge.app') as HTMLElement;
    expect(chip).not.toBeNull();
    expect(chip.textContent).toContain('<img src=x onerror=alert(1)>Calendar');

    // Also test tampered DOM attribute with __proto__
    chip.setAttribute('data-app-params', '{"__proto__":"evil","constructor":"bad","view":"calendar"}');
    item.OnMessageBubbleClick({
      target: chip,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as MouseEvent);

    expect(openedApps).toHaveLength(1);
    expect(openedApps[0]).toEqual({
      AppNameOrID: 'Inbox',
      QueryParams: { view: 'calendar' },
    });
    expect(Object.prototype.hasOwnProperty.call(openedApps[0].QueryParams, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(openedApps[0].QueryParams, 'constructor')).toBe(false);
  });

  it('leaves app chips untouched inside inline code spans and fenced code blocks', () => {
    const { item } = makeMessageItem(
      'Docs: `@{type:"app", app:"Inbox", label:"Inline Code"}` and `[[app:Inbox||view=calendar|Code]]`.'
    );

    const html = (item as unknown as { computeDisplayMessage: () => string }).computeDisplayMessage();
    expect(html).not.toContain('app-nav-chip');
    expect(html).toContain('`@{type:"app", app:"Inbox", label:"Inline Code"}`');
    expect(html).toContain('`[[app:Inbox||view=calendar|Code]]`');
  });

  it('survives production <mj-markdown> rendering + Angular sanitization and emits OpenApp on real dispatched DOM events (M8)', async () => {
    const rawMessage =
      'Open @{type:"app", app:"Inbox", nav:"Inbox", params:{"view":"calendar"}, label:"Open Calendar"} or [[app:Inbox||view=needsReply|Needs Reply]] and block <img src=x onerror=alert(1)>.';
    const { item, openedApps } = makeMessageItem(rawMessage);
    const renderedMarkdownInput = (item as unknown as { computeDisplayMessage: () => string }).computeDisplayMessage();

    @Component({
      standalone: false,
      selector: 'test-markdown-chip-host',
      template: `
        <div class="message-bubble"
             (click)="OnBubbleClick($event)"
             (keydown)="OnBubbleKeydown($event)">
          <mj-markdown [data]="MarkdownData"></mj-markdown>
        </div>
      `,
    })
    class MarkdownChipHostComponent {
      public MarkdownData = renderedMarkdownInput;
      public OnBubbleClick(event: MouseEvent): void {
        item.OnMessageBubbleClick(event);
      }
      public OnBubbleKeydown(event: KeyboardEvent): void {
        item.OnMessageBubbleKeydown(event);
      }
    }

    const fixture = renderComponentFixture(MarkdownChipHostComponent, {
      imports: [CommonModule],
      declarations: [MarkdownChipHostComponent, MarkdownComponent],
    });
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();

    const hostEl = fixture.nativeElement as HTMLElement;
    const chips = Array.from(hostEl.querySelectorAll('.mention-badge.app.app-nav-chip')) as HTMLElement[];
    expect(chips).toHaveLength(2);
    expect(hostEl.querySelectorAll('script')).toHaveLength(0);

    // Real bubbling DOM MouseEvent on rendered chip 1 inside <mj-markdown>
    chips[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    // Real bubbling DOM KeyboardEvent (Enter) on rendered chip 2 inside <mj-markdown>
    chips[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    expect(openedApps).toEqual([
      { AppNameOrID: 'Inbox', NavItemName: 'Inbox', QueryParams: { view: 'calendar' } },
      { AppNameOrID: 'Inbox', QueryParams: { view: 'needsReply' } },
    ]);
  });

  it('renders Markdown links, images, and autolinks inside chip labels as literal text inside <mj-markdown> (R2 M7)', async () => {
    const rawMessage =
      'Try @{type:"app", app:"Inbox", label:"![pic](https://example.com/a.png) [click](https://evil.example) https://auto.example"}.';
    const { item } = makeMessageItem(rawMessage);
    const renderedMarkdownInput = (item as unknown as { computeDisplayMessage: () => string }).computeDisplayMessage();

    @Component({
      standalone: false,
      selector: 'test-markdown-literal-chip-host',
      template: `<mj-markdown [data]="MarkdownData"></mj-markdown>`,
    })
    class LiteralChipHostComponent {
      public MarkdownData = renderedMarkdownInput;
    }

    const fixture = renderComponentFixture(LiteralChipHostComponent, {
      imports: [CommonModule],
      declarations: [LiteralChipHostComponent, MarkdownComponent],
    });
    fixture.detectChanges();
    await Promise.resolve();
    fixture.detectChanges();

    const hostEl = fixture.nativeElement as HTMLElement;
    const chip = hostEl.querySelector('.mention-badge.app.app-nav-chip') as HTMLElement;
    expect(chip).not.toBeNull();
    expect(chip.querySelectorAll('img')).toHaveLength(0);
    expect(chip.querySelectorAll('a')).toHaveLength(0);
    expect(chip.textContent).toContain('![pic](https://example.com/a.png)');
    expect(chip.textContent).toContain('[click](https://evil.example)');
    expect(chip.textContent).toContain('https://auto.example');
  });
});
