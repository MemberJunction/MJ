import { describe, it, expect, vi, afterEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TestBed } from '@angular/core/testing';
import type { UserInfo } from '@memberjunction/core';
import type { MJConversationDetailEntity, MJConversationEntity } from '@memberjunction/core-entities';

// ngOnInit warms the agent cache; keep it off the network.
vi.mock('@memberjunction/ai-engine-base', () => ({
  AIEngineBase: { Instance: { Agents: [], EnsureLoaded: () => Promise.resolve() } },
}));

import { MessageItemComponent } from './message-item.component';
import { MentionParserService } from '../../services/mention-parser.service';
import { UICommandHandlerService } from '../../services/ui-command-handler.service';
import { ConversationAgentService } from '../../services/conversation-agent.service';
import { MarkdownService } from '@memberjunction/ng-markdown';

// Stubs for the template's child components, with the inputs the template binds.
@Component({ standalone: false, selector: 'mj-markdown', template: '' })
class StubMarkdownComponent {
  @Input() data: unknown;
  @Input() enableCollapsibleHeadings: unknown;
}

@Component({ standalone: false, selector: 'mj-artifact-message-card', template: '' })
class StubArtifactMessageCardComponent {
  @Input() artifactId: unknown;
  @Input() artifact: unknown;
  @Input() artifactVersion: unknown;
  @Input() currentUser: unknown;
}

@Component({ standalone: false, selector: 'mj-loading', template: '' })
class StubLoadingComponent {
  @Input() text: unknown;
  @Input() size: unknown;
}

@Component({ standalone: false, selector: 'mj-dynamic-form', template: '' })
class StubDynamicFormComponent {
  @Input() FormDefinition: unknown;
  @Input() Disabled: unknown;
}

@Component({ standalone: false, selector: 'mj-actionable-commands', template: '' })
class StubActionableCommandsComponent {
  @Input() commands: unknown;
  @Input() disabled: unknown;
  @Input() isLastMessage: unknown;
  @Input() isConversationOwner: unknown;
}

@Component({ standalone: false, selector: 'mj-conversation-message-rating', template: '' })
class StubMessageRatingComponent {
  @Input() conversationDetailId: unknown;
  @Input() currentUser: unknown;
  @Input() ratingEntityName: unknown;
  @Input() ratingsData: unknown;
  @Input() canEdit: unknown;
}

@Component({ standalone: false, selector: 'mj-task-widget', template: '' })
class StubTaskWidgetComponent {
  @Input() task: unknown;
  @Input() compact: unknown;
  @Input() clickable: unknown;
  @Input() showProgress: unknown;
  @Input() showDuration: unknown;
}

/**
 * Renders the message item and checks where the Edit button shows, so the template's condition is pinned along
 * with the `isOwnMessage` getter it reads.
 */
describe('MessageItemComponent — Edit button (DOM)', () => {
  afterEach(() => TestBed.resetTestingModule());

  function render(ownerID: string, viewerID: string, messageUserID: string | null): HTMLElement {
    TestBed.configureTestingModule({
      imports: [CommonModule, FormsModule],
      declarations: [
        MessageItemComponent,
        StubMarkdownComponent,
        StubArtifactMessageCardComponent,
        StubLoadingComponent,
        StubDynamicFormComponent,
        StubActionableCommandsComponent,
        StubMessageRatingComponent,
        StubTaskWidgetComponent,
      ],
      providers: [
        { provide: MentionParserService, useValue: {} },
        { provide: UICommandHandlerService, useValue: {} },
        { provide: ConversationAgentService, useValue: { getConversationManagerAgent: () => Promise.resolve(null) } },
        { provide: MarkdownService, useValue: {} },
      ],
    });
    const fixture = TestBed.createComponent(MessageItemComponent);
    const item = fixture.componentInstance;
    const message = { ID: 'm1', Role: 'User', Status: 'Complete', UserID: messageUserID, Message: 'hi' } satisfies Pick<
      MJConversationDetailEntity,
      'ID' | 'Role' | 'Status' | 'UserID' | 'Message'
    >;
    const conversation = { ID: 'c1', UserID: ownerID } satisfies Pick<MJConversationEntity, 'ID' | 'UserID'>;
    const viewer = { ID: viewerID } satisfies Pick<UserInfo, 'ID'>;
    // Seam casts: the component reads only the fields picked above.
    item.message = message as unknown as MJConversationDetailEntity;
    item.allMessages = [item.message];
    item.conversation = conversation as unknown as MJConversationEntity;
    item.currentUser = viewer as unknown as UserInfo;
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }
  const hasEdit = (el: HTMLElement) => el.querySelector('.message-edit-icon') !== null;

  it('shows Edit to the owner on their own message, and on one with no author', () => {
    expect(hasEdit(render('OWNER', 'OWNER', 'OWNER'))).toBe(true);
    TestBed.resetTestingModule();
    expect(hasEdit(render('OWNER', 'OWNER', null))).toBe(true);
  });

  it('hides Edit from the owner on a message a grantee wrote', () => {
    expect(hasEdit(render('OWNER', 'OWNER', 'GRANTEE'))).toBe(false);
  });
});
