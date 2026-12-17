import { CommonModule } from '@angular/common';
import { ComponentFixture } from '@angular/core/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { ComposerModule } from '@memberjunction/ng-composer';
import { renderComponentFixture, queryAll } from '@memberjunction/ng-test-utils';
import { AiComposerComponent } from './ai-composer.component';
import { MentionAutocompleteService } from '../../services/mention-autocomplete.service';

const CURRENT_USER_ID = '11111111-1111-1111-1111-111111111111';
const PERSONAL_ALPHA_ID = 'aaaaaaaa-0000-0000-0000-000000000001';
const SHARED_ALPINE_ID = 'bbbbbbbb-0000-0000-0000-000000000002';

function makeUser(): UserInfo {
  const user = new UserInfo();
  user.ID = CURRENT_USER_ID;
  user.Name = 'Scope Tester';
  return user;
}

function makeAgent(opts: {
  id: string;
  name: string;
  ownerUserId?: string | null;
  baseAgentId?: string | null;
}): MJAIAgentEntityExtended {
  return {
    ID: opts.id,
    Name: opts.name,
    Description: `${opts.name} agent`,
    Status: 'Active',
    IsRestricted: false,
    ParentID: null,
    BaseAgentID: opts.baseAgentId ?? null,
    OwnerUserID: opts.ownerUserId ?? null,
    LogoURL: null,
    IconClass: 'fa-solid fa-robot',
    CategoryID: null,
    TypeID: null,
  } as unknown as MJAIAgentEntityExtended;
}

interface InternalMentionEngine {
  isInitialized: boolean;
  currentUser: UserInfo | null;
  agentsCache: MJAIAgentEntityExtended[];
  restrictedAgentsCache: MJAIAgentEntityExtended[];
  usersCache: Array<{ ID: string; Name: string }>;
  presetsCache: Map<string, unknown[]>;
}

function seedMentionEngine(agents: MJAIAgentEntityExtended[], user: UserInfo): () => void {
  const engine = MentionAutocompleteService.Instance as unknown as InternalMentionEngine;
  const prev = {
    isInitialized: engine.isInitialized,
    currentUser: engine.currentUser,
    agentsCache: engine.agentsCache,
    restrictedAgentsCache: engine.restrictedAgentsCache,
    usersCache: engine.usersCache,
    presetsCache: engine.presetsCache,
  };
  engine.isInitialized = true;
  engine.currentUser = user;
  engine.agentsCache = agents;
  engine.restrictedAgentsCache = [];
  engine.usersCache = [];
  engine.presetsCache = new Map();
  return () => {
    engine.isInitialized = prev.isInitialized;
    engine.currentUser = prev.currentUser;
    engine.agentsCache = prev.agentsCache;
    engine.restrictedAgentsCache = prev.restrictedAgentsCache;
    engine.usersCache = prev.usersCache;
    engine.presetsCache = prev.presetsCache;
  };
}

async function typeInComposer(
  fixture: ComponentFixture<AiComposerComponent>,
  textValue: string
): Promise<void> {
  const editorComp = fixture.componentInstance.InputBox!.MentionEditor!;
  const editor = editorComp.EditorRef.nativeElement;
  editor.textContent = textValue;
  const textNode = editor.firstChild as Text;
  const range = document.createRange();
  range.setStart(textNode, textValue.length);
  range.collapse(true);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await fixture.whenStable();
  fixture.detectChanges();
}

describe('AiComposerComponent — real AgentMentionProvider scope & HasMyAgentsInScope (DOM)', () => {
  let restoreEngine: (() => void) | null = null;

  beforeAll(() => {
    if (typeof Range.prototype.getBoundingClientRect !== 'function') {
      Range.prototype.getBoundingClientRect = () =>
        ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    }
  });

  afterEach(() => {
    restoreEngine?.();
    restoreEngine = null;
    vi.restoreAllMocks();
  });

  it('narrows AllowedAgentIDs in place while open on My Agents + @Al and refreshes to Alpine under All without another keystroke', async () => {
    const user = makeUser();
    const alpha = makeAgent({
      id: PERSONAL_ALPHA_ID,
      name: 'Alpha',
      ownerUserId: CURRENT_USER_ID,
      baseAgentId: '99999999-9999-9999-9999-999999999999',
    });
    const alpine = makeAgent({
      id: SHARED_ALPINE_ID,
      name: 'Alpine',
      ownerUserId: null,
      baseAgentId: null,
    });
    restoreEngine = seedMentionEngine([alpha, alpine], user);

    const fixture = renderComponentFixture(AiComposerComponent, {
      imports: [CommonModule, ComposerModule],
      declarations: [AiComposerComponent],
      inputs: {
        CurrentUser: user,
        AllowedAgentIDs: [PERSONAL_ALPHA_ID, SHARED_ALPINE_ID],
      },
    });
    const editor = fixture.componentInstance.InputBox!.MentionEditor!;

    await typeInComposer(fixture, '@Al');
    expect(editor.ShowMentionDropdown).toBe(true);
    expect(editor.HasMyAgentsInScope).toBe(true);

    // Switch to My Agents — only personal Alpha should appear
    editor.OnMentionPopulationFilterChanged('my-agents');
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(editor.MentionPopulationFilter).toBe('my-agents');
    expect(editor.MentionSuggestions.map((s) => s.name)).toEqual(['Alpha']);

    // Host narrows ONLY AllowedAgentIDs to shared Alpine — no extra keystroke!
    fixture.componentRef.setInput('AllowedAgentIDs', [SHARED_ALPINE_ID]);
    fixture.detectChanges();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(editor.ShowMentionDropdown).toBe(true);
    expect(editor.HasMyAgentsInScope).toBe(false);
    expect(editor.MentionPopulationFilter).toBe('all');
    expect(editor.MentionSuggestions.map((s) => s.name)).toEqual(['Alpine']);
    const tabTexts = queryAll(fixture, '.mention-dropdown .filter-tab, .mention-dropdown button')
      .map((el) => el.textContent?.trim() ?? '');
    expect(tabTexts.some((t) => t.includes('My Agents'))).toBe(false);
  });

  it('hides My Agents on a non-empty first query (@Al) with the real AgentMentionProvider when only shared Alpine is allowed', async () => {
    const user = makeUser();
    const alpha = makeAgent({
      id: PERSONAL_ALPHA_ID,
      name: 'Alpha',
      ownerUserId: CURRENT_USER_ID,
      baseAgentId: '99999999-9999-9999-9999-999999999999',
    });
    const alpine = makeAgent({
      id: SHARED_ALPINE_ID,
      name: 'Alpine',
      ownerUserId: null,
      baseAgentId: null,
    });
    restoreEngine = seedMentionEngine([alpha, alpine], user);

    const fixture = renderComponentFixture(AiComposerComponent, {
      imports: [CommonModule, ComposerModule],
      declarations: [AiComposerComponent],
      inputs: {
        CurrentUser: user,
        AllowedAgentIDs: [SHARED_ALPINE_ID],
      },
    });
    const editor = fixture.componentInstance.InputBox!.MentionEditor!;

    // First query in the session already has text ("@Al") — never saw empty "@"
    await typeInComposer(fixture, '@Al');

    expect(editor.ShowMentionDropdown).toBe(true);
    expect(editor.HasMyAgentsInScope).toBe(false);
    expect(editor.MentionSuggestions.map((s) => s.name)).toEqual(['Alpine']);
    const tabTexts = queryAll(fixture, '.mention-dropdown .filter-tab, .mention-dropdown button')
      .map((el) => el.textContent?.trim() ?? '');
    expect(tabTexts.some((t) => t.includes('My Agents'))).toBe(false);
  });
});
