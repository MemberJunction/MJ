import { describe, it, expect, vi } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import type { IMetadataProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import type { MJAIAgentRequestEntity, MJConversationDetailEntity } from '@memberjunction/core-entities';
import { ConversationUtility, IsApprovalResponseForm, type AgentResponseForm, type FormResponseContent } from '@memberjunction/ai-core-plus';
import { DynamicFormsModule } from '@memberjunction/ng-forms';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { Query, QueryAll, renderComponentFixture, Text } from '@memberjunction/ng-test-utils';
import {
  AgentApprovalCardComponent,
  type AgentApprovalCardResult,
} from './agent-approval-card.component';
import { MessageItemComponent } from './message-item.component';

const USER = { ID: 'user-alice-1', Name: 'Alice Executive' } as unknown as UserInfo;
const REQUEST_ID = 'aaaaaaaa-1111-4111-8111-111111111111';

interface RequestRecordStub {
  ID: string;
  Status: MJAIAgentRequestEntity['Status'];
  ResponseSource: MJAIAgentRequestEntity['ResponseSource'];
  Response: string | null;
  ResponseData: string | null;
  RespondedAt: Date | null;
  ExpiresAt: Date | null;
  LatestResult?: { CompleteMessage?: string };
  Load: ReturnType<typeof vi.fn>;
  Save: ReturnType<typeof vi.fn>;
}

function makeFakeProvider(options: {
  hydratedRow?: Partial<RequestRecordStub> | null;
  loadResult?: boolean;
  saveResult?: boolean;
  saveErrorMessage?: string;
} = {}): {
  provider: IMetadataProvider;
  record: RequestRecordStub;
  runViewSpy: ReturnType<typeof vi.fn>;
  getEntityObjectSpy: ReturnType<typeof vi.fn>;
} {
  const rowStatus = options.hydratedRow?.Status ?? 'Requested';
  const record: RequestRecordStub = {
    ID: REQUEST_ID,
    Status: rowStatus,
    ResponseSource: null,
    Response: options.hydratedRow?.Response ?? null,
    ResponseData: options.hydratedRow?.ResponseData ?? null,
    RespondedAt: options.hydratedRow?.RespondedAt ?? null,
    ExpiresAt: options.hydratedRow?.ExpiresAt ?? null,
    LatestResult: options.saveErrorMessage ? { CompleteMessage: options.saveErrorMessage } : undefined,
    Load: vi.fn(async () => options.loadResult ?? true),
    Save: vi.fn(async () => options.saveResult ?? true),
  };

  const runViewSpy = vi.fn(async (_params: RunViewParams): Promise<RunViewResult> => {
    const results = options.hydratedRow === null ? [] : [record];
    return {
      Success: true,
      Results: results,
      RowCount: results.length,
      TotalRowCount: results.length,
      ExecutionTime: 1,
      ErrorMessage: '',
      UserViewRunID: '',
    };
  });

  const getEntityObjectSpy = vi.fn(async () => record);
  const provider = {
    CurrentUser: USER,
    RunView: runViewSpy,
    GetEntityObject: getEntityObjectSpy,
  } as unknown as IMetadataProvider;

  return { provider, record, runViewSpy, getEntityObjectSpy };
}

function buildApprovalForm(overrides: Partial<AgentResponseForm> = {}): AgentResponseForm {
  return {
    variant: 'approval',
    title: 'Enable Weekly Executive Briefing',
    description: 'Creates a recurring Monday morning brief delivered at 8:00 AM.',
    approval: {
      actionLabel: 'Enable Agent Rhythm',
      targetSummary: 'Workstream: executive-briefing | Schedule: 0 8 * * 1 (America/Chicago)',
      approveLabel: 'Approve & Enable',
      rejectLabel: 'Decline',
      agentRequestId: REQUEST_ID,
      ...overrides.approval,
    },
    questions: overrides.questions ?? [],
    ...overrides,
  };
}

async function flushAsync(detectChanges: () => void): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  detectChanges();
}

describe('AgentApprovalCardComponent (DOM)', () => {
  const render = async (inputs: Record<string, unknown>) => {
    const fixture = renderComponentFixture(AgentApprovalCardComponent, {
      imports: [CommonModule, FormsModule, ReactiveFormsModule, MJButtonDirective, DynamicFormsModule, AgentApprovalCardComponent],
      inputs,
    });
    await flushAsync(() => fixture.detectChanges());
    return fixture;
  };

  it('renders distinct pending approval card UI with Approval Required pill, shield icon, target summary, and Approve/Reject buttons (Approve left, Reject right)', async () => {
    const { provider } = makeFakeProvider();
    const f = await render({
      FormDefinition: buildApprovalForm(),
      Provider: provider,
      CurrentUser: USER,
    });

    const card = Query(f, '.approval-card');
    expect(card).not.toBeNull();
    expect(card?.classList.contains('approval-card--pending')).toBe(true);
    expect(Query(f, '.approval-card__icon-badge i')?.classList.contains('fa-shield-halved')).toBe(true);
    expect(Text(f, '.approval-card__status-pill')).toBe('Approval Required');
    expect(Text(f, '.approval-card__title')).toBe('Enable Weekly Executive Briefing');
    expect(Text(f, '.approval-card__action-label')).toBe('Enable Agent Rhythm');
    expect(Text(f, '.approval-card__target-value')).toContain('Workstream: executive-briefing');
    expect(Text(f, '.approval-card__description')).toContain('Monday morning brief');

    const footerButtons = QueryAll(f, '.approval-card__actions button');
    expect(footerButtons.length).toBe(2);
    expect(footerButtons[0].classList.contains('approval-card__approve-btn')).toBe(true);
    expect(footerButtons[0].classList.contains('mj-btn--success')).toBe(true);
    expect(footerButtons[0].textContent).toContain('Approve & Enable');
    expect(footerButtons[1].classList.contains('approval-card__reject-btn')).toBe(true);
    expect(footerButtons[1].classList.contains('mj-btn--outline')).toBe(true);
    expect(footerButtons[1].textContent).toContain('Decline');
  });

  it('Approve click saves MJ: AI Agent Requests as CurrentUser with ResponseSource=Conversation, transitions card to Approved, and emits ConfirmedApprovalRequestID', async () => {
    const { provider, record, getEntityObjectSpy } = makeFakeProvider();
    const f = await render({
      FormDefinition: buildApprovalForm(),
      Provider: provider,
      CurrentUser: USER,
    });

    const emitted: AgentApprovalCardResult[] = [];
    f.componentInstance.ApprovalResolved.subscribe((e) => emitted.push(e));

    (Query(f, 'button.approval-card__approve-btn') as HTMLButtonElement).click();
    await flushAsync(() => f.detectChanges());

    expect(getEntityObjectSpy).toHaveBeenCalledWith('MJ: AI Agent Requests', USER);
    expect(record.Load).toHaveBeenCalledWith(REQUEST_ID);
    expect(record.Save).toHaveBeenCalledTimes(1);
    expect(record.Status).toBe('Approved');
    expect(record.ResponseSource).toBe('Conversation');
    expect(record.RespondedAt).toBeInstanceOf(Date);

    // Card transitioned immediately to read-only Approved state
    const card = Query(f, '.approval-card');
    expect(card?.classList.contains('approval-card--approved')).toBe(true);
    expect(Text(f, '.approval-card__status-pill')).toBe('Approved');
    expect(QueryAll(f, '.approval-card__actions button')).toHaveLength(0);

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      Decision: 'approve',
      Status: 'Approved',
      ConfirmedApprovalRequestID: REQUEST_ID,
    });
  });

  it('Reject click saves Status=Rejected, transitions card to Rejected, and emits ApprovalResolved without ConfirmedApprovalRequestID', async () => {
    const { provider, record } = makeFakeProvider();
    const f = await render({
      FormDefinition: buildApprovalForm(),
      Provider: provider,
      CurrentUser: USER,
    });

    const emitted: AgentApprovalCardResult[] = [];
    f.componentInstance.ApprovalResolved.subscribe((e) => emitted.push(e));

    (Query(f, 'button.approval-card__reject-btn') as HTMLButtonElement).click();
    await flushAsync(() => f.detectChanges());

    expect(record.Status).toBe('Rejected');
    expect(record.ResponseSource).toBe('Conversation');
    expect(record.Save).toHaveBeenCalledTimes(1);

    expect(Query(f, '.approval-card')?.classList.contains('approval-card--rejected')).toBe(true);
    expect(Text(f, '.approval-card__status-pill')).toBe('Rejected');
    expect(QueryAll(f, '.approval-card__actions button')).toHaveLength(0);

    expect(emitted).toHaveLength(1);
    expect(emitted[0].Decision).toBe('reject');
    expect(emitted[0].Status).toBe('Rejected');
    expect(emitted[0].ConfirmedApprovalRequestID).toBeUndefined();
    expect(emitted[0].RejectedApprovalRequestID).toBe(REQUEST_ID);
  });

  it('displays inline error banner and does NOT emit approval when BaseEntity.Save() fails', async () => {
    const { provider } = makeFakeProvider({
      saveResult: false,
      saveErrorMessage: 'You can only modify your own agent requests.',
    });
    const f = await render({
      FormDefinition: buildApprovalForm(),
      Provider: provider,
      CurrentUser: USER,
    });

    const emitted: AgentApprovalCardResult[] = [];
    f.componentInstance.ApprovalResolved.subscribe((e) => emitted.push(e));

    (Query(f, 'button.approval-card__approve-btn') as HTMLButtonElement).click();
    await flushAsync(() => f.detectChanges());

    const errorEl = Query(f, '.approval-card__error[role="alert"]');
    expect(errorEl).not.toBeNull();
    expect(errorEl?.textContent).toContain('You can only modify your own agent requests.');
    expect(Query(f, '.approval-card')?.classList.contains('approval-card--pending')).toBe(true);
    expect(QueryAll(f, '.approval-card__actions button')).toHaveLength(2);
    expect(emitted).toHaveLength(0);
  });

  it('hydrates pre-resolved DB Approved status on load so Dashboard-approved cards render read-only without active buttons', async () => {
    const approvedFixture = await render({
      FormDefinition: buildApprovalForm(),
      Provider: makeFakeProvider({
        hydratedRow: {
          Status: 'Approved',
          Response: 'Approved from Chief of Staff dashboard',
          RespondedAt: new Date('2026-12-01T15:30:00Z'),
        },
      }).provider,
      CurrentUser: USER,
    });
    expect(Query(approvedFixture, '.approval-card')?.classList.contains('approval-card--approved')).toBe(true);
    expect(Text(approvedFixture, '.approval-card__status-pill')).toBe('Approved');
    expect(QueryAll(approvedFixture, '.approval-card__actions button')).toHaveLength(0);
  });

  it('hydrates expired DB row on load so expired cards render read-only without active buttons', async () => {
    const expiredFixture = await render({
      FormDefinition: buildApprovalForm(),
      Provider: makeFakeProvider({
        hydratedRow: {
          Status: 'Requested',
          ExpiresAt: new Date('2020-01-01T00:00:00Z'),
        },
      }).provider,
      CurrentUser: USER,
    });
    expect(Query(expiredFixture, '.approval-card')?.classList.contains('approval-card--muted')).toBe(true);
    expect(Text(expiredFixture, '.approval-card__status-pill')).toBe('Expired');
    expect(QueryAll(expiredFixture, '.approval-card__actions button')).toHaveLength(0);
  });

  it('renders editable non-decision fields via DynamicFormField while deduplicating a 2-option decision question into Approve/Reject footer buttons', async () => {
    const { provider } = makeFakeProvider();
    const form = buildApprovalForm({
      questions: [
        { id: 'subject', label: 'Subject', type: { type: 'text' }, defaultValue: 'Q4 Check-in' },
        {
          id: 'decision',
          label: 'Decision',
          type: {
            type: 'buttongroup',
            options: [
              { value: 'send_now', label: 'Approve' },
              { value: 'cancel_send', label: 'Reject' },
            ],
          },
        },
      ],
    });
    const f = await render({ FormDefinition: form, Provider: provider, CurrentUser: USER });

    // Only the non-decision field renders inside .approval-card__fields
    expect(QueryAll(f, 'mj-dynamic-form-field')).toHaveLength(1);

    const emitted: AgentApprovalCardResult[] = [];
    f.componentInstance.ApprovalResolved.subscribe((e) => emitted.push(e));
    (Query(f, 'button.approval-card__approve-btn') as HTMLButtonElement).click();
    await flushAsync(() => f.detectChanges());

    expect(emitted[0]?.FormData).toMatchObject({
      subject: 'Q4 Check-in',
      decision: 'send_now',
    });
  });
});

describe('MessageItemComponent approval card integration & user response pills', () => {
  it('distinguishes approval forms from standard forms and Plan Mode forms', () => {
    const item = Object.create(MessageItemComponent.prototype) as MessageItemComponent;

    item.message = {
      ID: 'm-info',
      ResponseForm: JSON.stringify({
        title: 'Review Plan',
        questions: [
          { id: 'plan', label: 'Plan', type: { type: 'textarea', markdown: true } },
          { id: 'reason', label: 'Feedback', type: { type: 'textarea' } },
          {
            id: 'decision',
            label: 'Decision',
            type: { type: 'buttongroup', options: [{ value: 'approve', label: 'Approve' }, { value: 'reject', label: 'Reject' }] },
          },
        ],
      }),
    } as unknown as MJConversationDetailEntity;
    expect(item.IsApprovalForm).toBe(false);

    item.message = {
      ID: 'm-approval',
      ResponseForm: JSON.stringify(buildApprovalForm()),
    } as unknown as MJConversationDetailEntity;
    expect(item.IsApprovalForm).toBe(true);
    expect(IsApprovalResponseForm({ questions: [], approval: { agentRequestId: 'req-99' } })).toBe(true);
  });

  it('OnApprovalResolved emits form token carrying ConfirmedApprovalRequestID and renders concise user approval pill', () => {
    const item = Object.create(MessageItemComponent.prototype) as MessageItemComponent;
    const beforeSpy = vi.fn();
    const selectedSpy = vi.fn();
    const afterSpy = vi.fn();
    item.BeforeResponseFormSubmitted = { emit: beforeSpy } as unknown as MessageItemComponent['BeforeResponseFormSubmitted'];
    item.SuggestedResponseSelected = { emit: selectedSpy } as unknown as MessageItemComponent['SuggestedResponseSelected'];
    item.AfterResponseFormSubmitted = { emit: afterSpy } as unknown as MessageItemComponent['AfterResponseFormSubmitted'];
    item.message = {
      ID: 'm-approval-1',
      ResponseForm: JSON.stringify(buildApprovalForm()),
    } as unknown as MJConversationDetailEntity;

    item.OnApprovalResolved({
      Decision: 'approve',
      Status: 'Approved',
      ConfirmedApprovalRequestID: REQUEST_ID,
      FormData: { decision: 'approve' },
      ResponseText: 'Approved',
    });

    expect(beforeSpy).toHaveBeenCalledTimes(1);
    expect(afterSpy).toHaveBeenCalledTimes(1);
    expect(selectedSpy).toHaveBeenCalledTimes(1);

    const emittedText = (selectedSpy.mock.calls[0][0] as { text: string }).text;
    expect(ConversationUtility.ContainsFormResponse(emittedText)).toBe(true);
    expect(ConversationUtility.ToAgentContext(emittedText)).toContain(`ConfirmedApprovalRequestID: ${REQUEST_ID}`);

    const parsedToken = ConversationUtility.ParseSpecialContent(emittedText)[0]?.content as FormResponseContent;
    const html = (item as unknown as { renderFormHTML(c: FormResponseContent): string }).renderFormHTML(parsedToken);
    expect(html).toContain('approval-pill--approved');
    expect(html).toContain('Approved');
    expect(html).toContain('Enable Agent Rhythm');
    expect(html).not.toContain(REQUEST_ID);
  });
});
