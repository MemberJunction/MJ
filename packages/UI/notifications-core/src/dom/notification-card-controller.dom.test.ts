import { describe, expect, it, vi } from 'vitest';
import {
  BuildAgentRequestFormModel,
  DefaultNotificationCardRegistry,
  type NotificationFeedRecord,
} from '../index.js';
import { MJNotificationCardController } from './notification-card-controller.js';

function makeAgentNotification(): NotificationFeedRecord {
  return {
    ID: '11111111-1111-4111-8111-111111111111',
    UserID: '22222222-2222-4222-8222-222222222222',
    Title: 'Sage needs your approval',
    Message: 'Approve publishing the Q1 report?',
    Unread: true,
    ReadAt: null,
    CreatedAt: '2026-12-31T18:00:00.000Z',
    UpdatedAt: null,
    Priority: 'High',
    EffectivePriority: 'High',
    NeedsAction: true,
    ActionCompletedAt: null,
    NotificationTypeID: '972C9F5F-4A9F-4D80-BA5E-6015145F2426',
    NotificationTypeName: 'Agent Feedback Request',
    NotificationTypeIcon: 'fa-solid fa-comment-dots',
    NotificationTypeColor: null,
    CardDriverClass: 'AgentRequestNotificationCard',
    ResourceTypeID: null,
    ResourceTypeName: null,
    ResourceRecordID: 'req-123',
    ResourceConfiguration: JSON.stringify({ requestId: 'req-123', agentName: 'Sage', conversationId: 'conv-9' }),
    SourceApplicationID: null,
    SourceApplicationName: 'AI',
    SourceAgentID: null,
    SourceAgentName: 'Sage',
    SourceConversationDetailID: null,
    SourceInboxMessageID: null,
  };
}

describe('MJNotificationCardController & MJAgentRequestFormController (L1 DOM)', () => {
  it('renders an Agent Request card with compact form, validates required fields, and emits submission', () => {
    const host = document.createElement('div');
    const onSubmit = vi.fn();
    const formModel = BuildAgentRequestFormModel({
      RequestID: 'req-123',
      AgentName: 'Sage',
      RequestText: 'Choose release target and confirm.',
      Status: 'Requested',
      ResponseSchema: JSON.stringify({
        questions: [{ id: 'target', label: 'Target', type: 'text', required: true }],
      }),
    });

    const cardModel = DefaultNotificationCardRegistry.BuildCardModel(makeAgentNotification(), {
      AgentRequestForm: formModel,
    });
    const controller = new MJNotificationCardController(host, cardModel, { OnSubmit: onSubmit });

    // Submit without filling required field -> shows validation error, does not call OnSubmit
    const submitBtn = host.querySelector<HTMLButtonElement>('button[data-decision="Responded"]');
    expect(submitBtn).not.toBeNull();
    submitBtn!.click();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Target is required.');

    // Fill field and submit -> emits submission
    const input = host.querySelector<HTMLInputElement>('input.mj-notif-input');
    expect(input).not.toBeNull();
    input!.value = 'Edge 10';
    input!.dispatchEvent(new Event('input'));
    host.querySelector<HTMLButtonElement>('button[data-decision="Responded"]')!.click();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({
      Status: 'Responded',
      Response: 'target: Edge 10',
      ResponseData: { target: 'Edge 10' },
    });

    controller.Destroy();
  });

  it('renders read-only resolved banner when Agent Request is already answered', () => {
    const host = document.createElement('div');
    const onOpenConv = vi.fn();
    const formModel = BuildAgentRequestFormModel({
      RequestID: 'req-123',
      AgentName: 'Sage',
      RequestText: 'Approve?',
      Status: 'Approved',
      ResponseByName: 'Jane Doe',
      Response: 'Approved for launch',
      ConversationID: 'conv-9',
    });

    const cardModel = DefaultNotificationCardRegistry.BuildCardModel(makeAgentNotification(), {
      AgentRequestForm: formModel,
    });
    const controller = new MJNotificationCardController(host, cardModel, { OnOpenConversation: onOpenConv });

    expect(host.querySelector('button[data-decision]')).toBeNull();
    expect(host.textContent).toContain('Approved by Jane Doe');
    expect(host.textContent).toContain('Approved for launch');
    controller.Destroy();
  });
});
