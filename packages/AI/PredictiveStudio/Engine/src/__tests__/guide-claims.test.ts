/**
 * MZ attack 1 (D5-MZ-2): `guides/PREDICTIVE_STUDIO_GUIDE.md` states what shipped. Each claim below is read from the
 * guide and compared with the source of truth it describes — the agent metadata file, the experiment orchestrator's
 * budget rule, the Feature Pipeline engine's run cache — so a later change to either side that makes the guide wrong
 * turns this file red.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import type { MJAIAgentActionEntity, MJAIAgentEntity } from '@memberjunction/core-entities';

import { FeaturePipelineEngine } from '../feature-pipelines/feature-pipeline-engine';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..');
const GUIDE_PATH = 'guides/PREDICTIVE_STUDIO_GUIDE.md';
const AGENT_PATH = 'metadata/agents/.model-development-agent.json';
const AGENT_NAME: MJAIAgentEntity['Name'] = 'Model Development Agent';
const ACTION_LOOKUP_PREFIX = '@lookup:MJ: Actions.Name=';

/** The slice of the agent metadata file this test reads (`Status` from the entity, never widened to string). */
interface AgentActionLink {
  fields: { ActionID: string; Status: MJAIAgentActionEntity['Status'] };
  deleteRecord?: { delete: boolean };
}
interface AgentMetadataRecord {
  fields: { Name: string; PayloadSelfWritePaths?: string[] };
  relatedEntities?: { 'MJ: AI Agent Actions'?: AgentActionLink[] };
}

/** One heading of the guide and the text under it, up to the next heading of the same or a higher level. */
interface GuideSection {
  Heading: string;
  Body: string;
}

function guideText(): string {
  return readFileSync(path.join(repoRoot, GUIDE_PATH), 'utf8');
}

/**
 * The section whose heading text starts with `headingPrefix` (e.g. `12.1`), its body running to the next heading of
 * the same or a higher level; a missing heading throws, so a renumbered guide fails here rather than passing on ''.
 */
function section(headingPrefix: string): GuideSection {
  const lines = guideText().split('\n');
  const headingOf = (line: string): { Level: number; Text: string } | null => {
    const match = /^(#{1,6})\s+(.*)$/.exec(line);
    return match ? { Level: match[1].length, Text: match[2].trim() } : null;
  };
  let inFence = false;
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('```')) inFence = !inFence;
    if (inFence) continue;
    const heading = headingOf(lines[i]);
    if (!heading) continue;
    if (start === -1) {
      if (heading.Text.startsWith(headingPrefix)) {
        start = i;
        level = heading.Level;
      }
    } else if (heading.Level <= level) {
      return { Heading: lines[start], Body: lines.slice(start + 1, i).join('\n') };
    }
  }
  if (start === -1) throw new Error(`${GUIDE_PATH} has no heading starting "${headingPrefix}"`);
  return { Heading: lines[start], Body: lines.slice(start + 1).join('\n') };
}

function orchestrator(): AgentMetadataRecord {
  const records = JSON.parse(readFileSync(path.join(repoRoot, AGENT_PATH), 'utf8')) as AgentMetadataRecord[];
  const agent = records.find((r) => r.fields.Name === AGENT_NAME);
  if (!agent) throw new Error(`${AGENT_PATH} has no '${AGENT_NAME}' record`);
  return agent;
}

/** The Action names the agent holds: its `Active` links that the metadata file does not delete. */
function agentActiveActionNames(): string[] {
  const links = orchestrator().relatedEntities?.['MJ: AI Agent Actions'];
  if (!links || links.length === 0) throw new Error(`'${AGENT_NAME}' has no MJ: AI Agent Actions links`);
  return links
    .filter((link) => link.fields.Status === 'Active' && link.deleteRecord?.delete !== true)
    .map((link) => {
      if (!link.fields.ActionID.startsWith(ACTION_LOOKUP_PREFIX)) throw new Error(`unexpected ActionID ${link.fields.ActionID}`);
      return link.fields.ActionID.slice(ACTION_LOOKUP_PREFIX.length);
    })
    .sort();
}

/**
 * The first cells of the Markdown table under `headerFirstCell` in `body`: every row after the header's separator,
 * with backticks and bold markers stripped.
 */
function tableFirstColumn(body: string, headerFirstCell: string): string[] {
  const lines = body.split('\n');
  const header = lines.findIndex((l) => l.startsWith('|') && l.split('|')[1]?.trim() === headerFirstCell);
  if (header === -1) throw new Error(`no table whose first header cell is "${headerFirstCell}"`);
  const rows: string[] = [];
  for (let i = header + 2; i < lines.length && lines[i].startsWith('|'); i++) {
    rows.push(lines[i].split('|')[1].replace(/[`*]/g, '').trim());
  }
  return rows;
}

/** The guide's sentences (split on sentence ends and line-starting list markers), code fences removed. */
function guideSentences(): string[] {
  const prose = guideText().replace(/```[\s\S]*?```/g, ' ');
  return prose.split(/(?<=[.!?])\s+|\n\s*[-*]\s+|\n\n/).map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s.length > 0);
}

describe('MZ attack 1 — the guide states what shipped (D5-MZ-2)', () => {
  describe('§7.1 budget paragraph (F-DOC-9)', () => {
    const budgetParagraph = (): string => {
      const body = section('7.1').Body;
      const paragraph = body.split('\n\n').find((p) => p.includes('**The budget gate'));
      if (!paragraph) throw new Error('§7.1 has no paragraph starting "**The budget gate"');
      return paragraph.replace(/\s+/g, ' ');
    };

    it('says every attempt, a failed one included, counts against the budget', () => {
      const p = budgetParagraph();
      expect(p).toMatch(/every attempt counts against the budget/i);
      expect(p).toMatch(/failed/i);
    });

    it('says only scored attempts rank on the leaderboard', () => {
      expect(budgetParagraph()).toMatch(/only (an attempt|attempts) (that|whose)[^.]*scor[^.]*leaderboard|only scored attempts[^.]*leaderboard/i);
    });

    it('names the budget halt: the stop reasons, Paused, shouldStop and the per-attempt seconds reservation', () => {
      const p = budgetParagraph();
      for (const reason of ['budget-maxRuns', 'budget-maxComputeCost', 'budget-maxWallclock']) expect(p).toContain(`\`${reason}\``);
      expect(p).toContain('`Paused`');
      expect(p).toContain('shouldStop');
      expect(p).toMatch(/reserve[sd]?[^.]*seconds|seconds[^.]*reserved/i);
    });

    it('names the real compute cost: ComputeSeconds always, ComputeCost priced by PS_COMPUTE_USD_PER_SECOND', () => {
      const p = budgetParagraph();
      expect(p).toContain('`ComputeSeconds`');
      expect(p).toContain('`ComputeCost`');
      expect(p).toContain('`PS_COMPUTE_USD_PER_SECOND`');
    });

    it('nowhere says the gate leaves "no in-flight overrun"', () => {
      expect(guideText()).not.toMatch(/no in-flight overrun/i);
    });
  });

  describe('§12.1 the agent\'s Actions and write paths (F-DOC-13, F-DOC-14)', () => {
    it("lists exactly the agent JSON's Active Actions", () => {
      const listed = tableFirstColumn(section('12.1').Body, 'Action (`MJ: Actions`)').sort();
      const held = agentActiveActionNames();
      expect(held.length).toBeGreaterThan(0);
      expect(listed).toEqual(held);
    });

    it("states the orchestrator's PayloadSelfWritePaths exactly as the agent JSON holds them", () => {
      const declared = orchestrator().fields.PayloadSelfWritePaths;
      if (!declared) throw new Error(`'${AGENT_NAME}' declares no PayloadSelfWritePaths`);
      const statements = [...guideText().matchAll(/`PayloadSelfWritePaths: (\[[^\]`]*\])`/g)].map((m) => JSON.parse(m[1]) as string[]);
      expect(statements.length).toBe(1);
      expect(section('12.1').Body).toContain('`PayloadSelfWritePaths: ');
      expect(statements[0]).toEqual(declared);
    });
  });

  describe('§12.2 ground truth (F-DOC-16)', () => {
    it('has no sentence saying the Data Scout may draft a Pending query', () => {
      const offending = guideSentences().filter((s) => /\bPending\b/.test(s) && /quer(y|ies)/i.test(s) && /draft/i.test(s));
      expect(offending).toEqual([]);
    });
  });

  describe('§11 the FeaturePipelineEngine paragraph (F-DOC-10)', () => {
    const enginePara = (): string => {
      const body = section('11.').Body;
      const bullet = body.split('\n').find((l) => l.startsWith('- **`FeaturePipelineEngine`**'));
      if (!bullet) throw new Error('§11 has no "- **`FeaturePipelineEngine`**" bullet');
      return bullet;
    };

    it('names the run cache cap and its value', () => {
      const p = enginePara();
      expect(p).toContain('`MAX_RUNS_PER_PIPELINE`');
      expect(p).toContain(`${FeaturePipelineEngine.MAX_RUNS_PER_PIPELINE} `);
    });

    it('does not say it caches all Process Runs or "recent" runs without the cap', () => {
      const p = enginePara();
      expect(p).not.toMatch(/caches all `MJ: Record Processes` \+ recent/);
      expect(p).not.toMatch(/all (`MJ: )?Process Runs/);
    });
  });
});
