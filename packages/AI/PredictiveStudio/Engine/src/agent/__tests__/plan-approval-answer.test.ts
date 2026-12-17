/**
 * `PlanApprovalAnswer.IsApproval` — whether an answer to the orchestrator's plan request approves the build: an
 * `Approved` request, or a `Responded` one whose `ResponseData` carries the plan card's `decision: approve` (the shape
 * the Agent Requests inbox saves).
 */
import { describe, it, expect } from 'vitest';
import { PlanApprovalAnswer } from '../plan-approval-answer';

describe('PlanApprovalAnswer.IsApproval', () => {
  it('Approved is an approval whatever ResponseData holds', () => {
    expect(PlanApprovalAnswer.IsApproval('Approved', null)).toBe(true);
  });
  it('Responded with decision approve is an approval', () => {
    expect(PlanApprovalAnswer.IsApproval('Responded', JSON.stringify({ plan: 'p', decision: 'approve' }))).toBe(true);
  });
  it.each([
    ['decision reject', JSON.stringify({ decision: 'reject' })],
    ['no decision', JSON.stringify({ plan: 'p' })],
    ['no ResponseData', null],
    ['ResponseData that is not JSON', 'approve'],
    ['ResponseData that is a JSON array', JSON.stringify(['approve'])],
  ])('Responded with %s is not an approval', (_label, data) => {
    expect(PlanApprovalAnswer.IsApproval('Responded', data)).toBe(false);
  });
  it.each(['Requested', 'Rejected', 'Canceled', 'Expired'] as const)('%s is not an approval, even with decision approve', (status) => {
    expect(PlanApprovalAnswer.IsApproval(status, JSON.stringify({ decision: 'approve' }))).toBe(false);
  });
});

/** The message the plan card writes when submitted: `ConversationUtility.CreateFormResponse('formSubmit', fields, title)`. */
function cardMessage(fields: Array<{ name: string; value: string | number | boolean }>, prefix = ''): string {
  return `${prefix}@${JSON.stringify({ _mode: 'form', action: 'formSubmit', title: 'Review Plan', fields })}`;
}

describe('PlanApprovalAnswer.FromMessage', () => {
  it('reads the plan, decision and reason of a plan-card answer', () => {
    const message = cardMessage([{ name: 'plan', value: '## Plan\nx' }, { name: 'reason', value: 'ok' }, { name: 'decision', value: 'approve' }]);
    expect(PlanApprovalAnswer.FromMessage(message)).toEqual({ Decision: 'approve', Plan: '## Plan\nx', Reason: 'ok' });
  });
  it('reads the inbox resume message (a status prefix before the form token)', () => {
    const message = cardMessage([{ name: 'plan', value: 'p' }, { name: 'decision', value: 'approve' }], 'Approved.\n\n');
    expect(PlanApprovalAnswer.FromMessage(message)).toEqual({ Decision: 'approve', Plan: 'p', Reason: null });
  });
  it('plain text is not an answer', () => {
    expect(PlanApprovalAnswer.FromMessage('approve it please')).toBeNull();
  });
  it('a form with no decision field is not an answer', () => {
    expect(PlanApprovalAnswer.FromMessage(cardMessage([{ name: 'plan', value: 'p' }]))).toBeNull();
  });
  it('null and empty messages are not answers', () => {
    expect(PlanApprovalAnswer.FromMessage(null)).toBeNull();
    expect(PlanApprovalAnswer.FromMessage('')).toBeNull();
  });
  it('a reject is read as a reject', () => {
    expect(PlanApprovalAnswer.FromMessage(cardMessage([{ name: 'decision', value: 'reject' }]))?.Decision).toBe('reject');
  });
});
