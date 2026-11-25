/**
 * The data utilities the harness builds when the caller passes none, and the entity metadata it
 * copies into the page. A component calls the utilities as `utilities.rv.RunView(...)`, so each
 * one must still reach its own RunView or RunQuery object.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EntityInfo, IRunQueryProvider, IRunViewProvider, Metadata, RunQuery, RunView, UserInfo } from '@memberjunction/core';
import { ComponentSpec, ComponentUtilities } from '@memberjunction/interactive-component-types';
import { ComponentRunner } from '../../lib/component-runner';
import { BrowserManager } from '../../lib/browser-context';

const user = new UserInfo(undefined, { ID: '00000000-0000-0000-0000-000000000001', Name: 'Test User' });

function buildRunner(): ComponentRunner {
  const runner = new ComponentRunner(new BrowserManager({ headless: true }));
  // The AI tools load AIEngine from the database; they are not under test here.
  vi.spyOn(runner as unknown as { BuildLocalSimpleAITools: () => Promise<unknown> }, 'BuildLocalSimpleAITools')
    .mockResolvedValue({});
  // No metadata provider is loaded in a unit test.
  vi.spyOn(Metadata.prototype, 'Entities', 'get').mockReturnValue([]);
  return runner;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('local MJ utilities', () => {
  it('runs RunView, RunViews and RunQuery when the component calls them through utilities', async () => {
    const viewProvider = {
      RunView: vi.fn(async () => ({ Success: true, Results: [] })),
      RunViews: vi.fn(async () => []),
    };
    const queryProvider = { RunQuery: vi.fn(async () => ({ Success: true, Results: [] })) };
    vi.spyOn(RunView.prototype, 'ProviderToUse', 'get').mockReturnValue(viewProvider as unknown as IRunViewProvider);
    vi.spyOn(RunQuery.prototype, 'ProviderToUse', 'get').mockReturnValue(queryProvider as unknown as IRunQueryProvider);

    const util = await buildRunner()['buildLocalMJUtilities'](user) as ComponentUtilities;
    await util.rv.RunView({ EntityName: 'MJ: AI Agents' }, user);
    await util.rv.RunViews([{ EntityName: 'MJ: AI Agents' }], user);
    await util.rq.RunQuery({ QueryName: 'Agent Count' }, user);

    expect(viewProvider.RunView).toHaveBeenCalledWith({ EntityName: 'MJ: AI Agents' }, user);
    expect(viewProvider.RunViews).toHaveBeenCalledWith([{ EntityName: 'MJ: AI Agents' }], user);
    expect(queryProvider.RunQuery).toHaveBeenCalledWith({ QueryName: 'Agent Count' }, user);
  });
});

describe('entity metadata sent to the page', () => {
  /** Records the argument of each page.evaluate call; page.evaluate copies it into the browser. */
  class RecordingPage {
    public readonly EvaluateArgs: unknown[] = [];
    public async exposeFunction(): Promise<void> {}
    public async evaluate(_fn: unknown, arg?: unknown): Promise<unknown> {
      this.EvaluateArgs.push(arg);
      return undefined;
    }
  }

  it('leaves out private caches that hold the database provider, which the page cannot copy', async () => {
    const entity = new EntityInfo({ ID: '00000000-0000-0000-0000-0000000000aa', Name: 'Accounts', ParentID: '00000000-0000-0000-0000-0000000000bb' });
    // What EntityInfo keeps after an entity save asks for its IS-A ancestors.
    (entity as unknown as { _liveAncestorsMemo: unknown })._liveAncestorsMemo = { provider: { pool: { creator: () => undefined } } };
    const page = new RecordingPage();
    const utilities = { md: { Entities: [entity] }, rv: {}, rq: {} } as unknown as ComponentUtilities;
    const spec = { name: 'Widget', code: 'function Widget() { return null; }' } as ComponentSpec;

    await buildRunner()['exposeMJUtilities'](page, { componentSpec: spec, contextUser: user, utilities }, [], new Set<string>(), [], false);

    const sent = page.EvaluateArgs[0] as { mockMd: { Entities: Array<Record<string, unknown>> } };
    expect(sent.mockMd.Entities[0].Name).toBe('Accounts');
    expect(sent.mockMd.Entities[0]).not.toHaveProperty('_liveAncestorsMemo');
  });
});
