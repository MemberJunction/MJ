import { describe, it, expect, vi, afterEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';

// ngOnInit warms the agent cache; keep it off the network.
vi.mock('@memberjunction/ai-engine-base', () => ({
  AIEngineBase: { Instance: { Agents: [], EnsureLoaded: () => Promise.resolve() } },
}));

import { MessageItemComponent } from './message-item.component';
import { MentionParserService } from '../../services/mention-parser.service';
import { UICommandHandlerService } from '../../services/ui-command-handler.service';
import { ConversationAgentService } from '../../services/conversation-agent.service';
import { MarkdownService } from '@memberjunction/ng-markdown';

/**
 * Renders the message item and checks where the Edit button shows, so the template's condition is pinned along
 * with the `isOwnMessage` getter it reads.
 */
describe('MessageItemComponent — Edit button (DOM)', () => {
  afterEach(() => TestBed.resetTestingModule());

  function render(ownerID: string, viewerID: string, messageUserID: string | null): HTMLElement {
    TestBed.configureTestingModule({
      imports: [CommonModule],
      declarations: [MessageItemComponent],
      providers: [
        { provide: MentionParserService, useValue: {} },
        { provide: UICommandHandlerService, useValue: {} },
        { provide: ConversationAgentService, useValue: { getConversationManagerAgent: () => Promise.resolve(null) } },
        { provide: MarkdownService, useValue: {} },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    });
    const fixture = TestBed.createComponent(MessageItemComponent);
    const item = fixture.componentInstance;
    const message = { ID: 'm1', Role: 'User', Status: 'Complete', UserID: messageUserID, Message: 'hi' };
    item.message = message as never;
    item.allMessages = [message] as never;
    item.conversation = { ID: 'c1', UserID: ownerID } as never;
    item.currentUser = { ID: viewerID } as never;
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }
  const hasEdit = (el: HTMLElement) => el.querySelector('.message-edit-icon') !== null;

  it("shows Edit to the owner on their own message, and on one with no author", () => {
    expect(hasEdit(render('OWNER', 'OWNER', 'OWNER'))).toBe(true);
    TestBed.resetTestingModule();
    expect(hasEdit(render('OWNER', 'OWNER', null))).toBe(true);
  });

  it('hides Edit from the owner on a message a grantee wrote', () => {
    expect(hasEdit(render('OWNER', 'OWNER', 'GRANTEE'))).toBe(false);
  });
});
