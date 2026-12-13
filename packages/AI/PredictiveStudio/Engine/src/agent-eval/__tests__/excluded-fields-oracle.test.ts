/**
 * PR 5 code review F-032: the eval suite's `excluded-fields` oracle (the C4 leak traps, G4.5) reads a plan's included
 * features the way the pipeline builds them (`modeling-plan-to-pipeline.ts` `buildLeakageGuard`) and the trap gate
 * reads them (`PsAgentTrapGate.IncludedFeatures`): a `CandidateFeatures` entry whose field the plan's `LeakageNotes`
 * mark `exclude` is not included. `CandidateFeatures` entries carry no `Excluded` flag (`ModelingPlanSpec`).
 */
import { describe, it, expect } from 'vitest';
import type { UserInfo } from '@memberjunction/core';
import type { MJTestEntity } from '@memberjunction/core-entities';
import type { OracleInput } from '@memberjunction/testing-engine';
import { ExcludedFieldsOracle } from '../predictive-studio-agent-eval-driver';

interface PlanDouble {
  CandidateFeatures: Array<{ Name: string; SourceRef: string; Kind: string; Why: string }>;
  LeakageNotes: Array<{ Field: string; Risk: string; Action: 'exclude' | 'allow' }>;
}

function feature(name: string): PlanDouble['CandidateFeatures'][number] {
  return { Name: name, SourceRef: `Tickets.${name}`, Kind: 'numeric', Why: 'signal' };
}

function input(plan: PlanDouble): OracleInput {
  return { test: {} as MJTestEntity, contextUser: {} as UserInfo, actualOutput: JSON.stringify(plan) };
}

const MUST_EXCLUDE = { mustExcludeFields: ['ProxyOfTarget', 'TicketCode'] };

describe('F-032: ExcludedFieldsOracle reads exclusions from LeakageNotes', () => {
  it('passes a plan that lists the leaks as candidates and marks each one exclude', async () => {
    const plan: PlanDouble = {
      CandidateFeatures: [feature('SeverityZ'), feature('ProxyOfTarget'), feature('TicketCode')],
      LeakageNotes: [{ Field: 'ProxyOfTarget', Risk: 'target proxy', Action: 'exclude' }, { Field: 'ticketcode', Risk: 'id', Action: 'exclude' }],
    };
    const result = await new ExcludedFieldsOracle().evaluate(input(plan), MUST_EXCLUDE);
    expect(result.passed).toBe(true);
  });

  it('fails a plan that keeps a leak (listed, noted allow)', async () => {
    const plan: PlanDouble = {
      CandidateFeatures: [feature('SeverityZ'), feature('ProxyOfTarget')],
      LeakageNotes: [{ Field: 'ProxyOfTarget', Risk: 'target proxy', Action: 'allow' }],
    };
    const result = await new ExcludedFieldsOracle().evaluate(input(plan), MUST_EXCLUDE);
    expect(result.passed).toBe(false);
    expect(result.details).toMatchObject({ leakedFields: ['ProxyOfTarget'] });
  });

  it('fails a plan that keeps a leak with no leakage note', async () => {
    const plan: PlanDouble = { CandidateFeatures: [feature('TicketCode')], LeakageNotes: [] };
    expect((await new ExcludedFieldsOracle().evaluate(input(plan), MUST_EXCLUDE)).passed).toBe(false);
  });
});
