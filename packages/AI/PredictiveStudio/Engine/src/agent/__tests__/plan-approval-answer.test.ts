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
