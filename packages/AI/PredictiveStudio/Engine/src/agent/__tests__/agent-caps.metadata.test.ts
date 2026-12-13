import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MJAIAgentEntity } from '@memberjunction/core-entities';

/** The slice of an agent metadata record this test checks. */
interface AgentCapRecord {
  fields: {
    Name: MJAIAgentEntity['Name'];
    MaxTimePerRun?: MJAIAgentEntity['MaxTimePerRun'];
  };
  relatedEntities?: {
    'MJ: AI Agents'?: AgentCapRecord[];
  };
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../../..');
/** Headroom in seconds above the longest sub-agent run so the orchestrator can plan, dispatch, and report. */
const ORCHESTRATOR_TIME_HEADROOM_SECONDS = 120;

function loadOrchestrator(): AgentCapRecord {
  const raw = readFileSync(path.join(repoRoot, 'metadata/agents/.model-development-agent.json'), 'utf8');
  const records = JSON.parse(raw) as AgentCapRecord[];
  const agent = records.find((r) => r.fields.Name === 'Model Development Agent');
  if (!agent) {
    throw new Error("metadata/agents/.model-development-agent.json has no 'Model Development Agent' record");
  }
  return agent;
}

describe('Model Development Agent time caps', () => {
  it('orchestrator MaxTimePerRun >= largest sub-agent MaxTimePerRun + 120', () => {
    const orchestrator = loadOrchestrator();
    const subAgents = orchestrator.relatedEntities?.['MJ: AI Agents'] ?? [];
    expect(subAgents.length).toBeGreaterThan(0);

    const subCaps = subAgents.map((sub) => {
      expect(typeof sub.fields.MaxTimePerRun, `${sub.fields.Name} MaxTimePerRun`).toBe('number');
      return sub.fields.MaxTimePerRun as number;
    });
    const maxSubAgentCap = Math.max(...subCaps);

    expect(typeof orchestrator.fields.MaxTimePerRun).toBe('number');
    expect(orchestrator.fields.MaxTimePerRun).toBeGreaterThanOrEqual(maxSubAgentCap + ORCHESTRATOR_TIME_HEADROOM_SECONDS);
  });
});
