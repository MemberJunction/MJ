/**
 * The Communications shell mounts its tabs with `[Embedded]="true"` and no tab id of their own, so
 * the base class hands them the query params of ANY Explorer tab on a browser Back/Forward. An
 * embedded tab must ignore them: applying another tab's URL would reset its filters (and, for some,
 * save that reset as the user's preference).
 */
import '@angular/compiler';
import { describe, expect, it } from 'vitest';
import { CommunicationLogsResourceComponent } from './communication-logs-resource.component';
import { CommunicationMonitorResourceComponent } from './communication-monitor-resource.component';
import { CommunicationsNewMessageResource } from './communication-new-message-resource.component';
import { CommunicationProvidersResourceComponent } from './communication-providers-resource.component';
import { CommunicationRunsResourceComponent } from './communication-runs-resource.component';
import { CommunicationTemplatesResourceComponent } from './communication-templates-resource.component';

/** The protected query-param hook, reachable from a test. */
interface QueryParamHooks {
  OnQueryParamsChanged(params: Record<string, string>, source: 'popstate' | 'deeplink'): void;
}

/** A bare instance: no constructor, no injected services. Any real work an embedded tab did would throw. */
function makeEmbedded<T extends object>(component: { prototype: T }, state: Partial<T>): T & QueryParamHooks {
  return Object.assign(Object.create(component.prototype), { Embedded: true }, state) as T & QueryParamHooks;
}

/** Query params that belong to some other Explorer tab (a Data Explorer deep link). */
const FOREIGN_PARAMS = { entity: 'Contacts', view: 'grid' };

describe('Communication tabs embedded in the shell ignore query-param changes', () => {
  it('Logs keeps its run drill-down and filters', () => {
    const logs = makeEmbedded(CommunicationLogsResourceComponent, { StatusFilter: 'Failed', RunIdFilter: 'run-1' });
    logs.OnQueryParamsChanged(FOREIGN_PARAMS, 'popstate');
    expect(logs.StatusFilter).toBe('Failed');
    expect(logs.RunIdFilter).toBe('run-1');
  });

  it('Monitor keeps its time window', () => {
    const monitor = makeEmbedded(CommunicationMonitorResourceComponent, { WindowHours: 168, IncludeDryRun: true });
    monitor.OnQueryParamsChanged(FOREIGN_PARAMS, 'popstate');
    expect(monitor.WindowHours).toBe(168);
    expect(monitor.IncludeDryRun).toBe(true);
  });

  it('Bulk Runs keeps its status filter', () => {
    const runs = makeEmbedded(CommunicationRunsResourceComponent, { StatusFilter: 'Failed' });
    runs.OnQueryParamsChanged(FOREIGN_PARAMS, 'popstate');
    expect(runs.StatusFilter).toBe('Failed');
  });

  it('Providers keeps its governance dialog open', () => {
    const open = { ID: 'prov-1' } as CommunicationProvidersResourceComponent['ActiveGovernanceProvider'];
    const providers = makeEmbedded(CommunicationProvidersResourceComponent, { ActiveGovernanceProvider: open });
    providers.OnQueryParamsChanged(FOREIGN_PARAMS, 'popstate');
    expect(providers.ActiveGovernanceProvider).toBe(open);
  });

  it('Templates and New Message do nothing', () => {
    const templates = makeEmbedded(CommunicationTemplatesResourceComponent, {});
    const newMessage = makeEmbedded(CommunicationsNewMessageResource, {});
    expect(() => templates.OnQueryParamsChanged(FOREIGN_PARAMS, 'popstate')).not.toThrow();
    expect(() => newMessage.OnQueryParamsChanged(FOREIGN_PARAMS, 'popstate')).not.toThrow();
  });
});
