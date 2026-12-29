import { it, expect } from 'vitest';
import { CreateWorkflowDraft, MergeWorkflowDrafts } from '../index.js';

it('keeps independent edits, detects overlapping edits and refuses to merge across publication', () => {
    const base = CreateWorkflowDraft({ Name: 'ICF' });
    const local = {...base, Agent:{ Name:'ICF Brief' }, Revision: 1};
    const remote = {...base, Agent:{...base.Agent, Description:'Claire Dubois'}, Revision:1};
    expect(MergeWorkflowDrafts(base, local, remote)?.Agent).toEqual({Name:'ICF Brief',Description:'Claire Dubois'});
    expect(MergeWorkflowDrafts(base, local, {...remote, Agent:{Name:'ICF Grants'}})).toBeNull();
    expect(MergeWorkflowDrafts(base, local, {...remote, Base:{LiveFingerprint:'changed'}})).toBeNull();
});
