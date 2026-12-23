import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import { firstValueFrom } from 'rxjs';
import { ActiveTasksService } from '../lib/services/active-tasks.service';

describe('ActiveTasksService', () => {
  it('clears ConversationIdsWithTasks$ when Clear() is called', async () => {
    const service = new ActiveTasksService();
    service.Add({
      agentName: 'Sage',
      status: 'Working',
      relatedMessageId: 'msg-1',
      conversationId: 'conv-1',
      conversationDetailId: 'aaaaaaaa-0000-4000-8000-000000000001',
      agentRunId: 'bbbbbbbb-0000-4000-8000-000000000001',
    });

    expect((await firstValueFrom(service.ConversationIdsWithTasks$)).has('conv-1')).toBe(true);

    service.Clear();

    expect((await firstValueFrom(service.Tasks$))).toEqual([]);
    expect((await firstValueFrom(service.ConversationIdsWithTasks$)).size).toBe(0);
  });

  it('matches conversationDetailId and agentRunId case-insensitively', () => {
    const service = new ActiveTasksService();
    const taskId = service.Add({
      agentName: 'Sage',
      status: 'Working',
      relatedMessageId: 'msg-1',
      conversationId: 'conv-1',
      conversationDetailId: 'aaaaaaaa-0000-4000-8000-000000000001',
      agentRunId: 'bbbbbbbb-0000-4000-8000-000000000001',
    });

    expect(service.GetByConversationDetailId('AAAAAAAA-0000-4000-8000-000000000001')?.id).toBe(taskId);
    expect(service.GetByAgentRunId('BBBBBBBB-0000-4000-8000-000000000001')?.id).toBe(taskId);
  });
});
