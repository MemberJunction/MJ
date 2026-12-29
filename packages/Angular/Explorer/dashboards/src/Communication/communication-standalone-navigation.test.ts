/**
 * The Communication app registers each view as its own nav item, so by default no shell is
 * listening to a view's outputs. Opened standalone, a cross-view button has to navigate itself;
 * embedded in the shell it hands the request to the shell.
 */
import '@angular/compiler';
import { EventEmitter } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import { CommunicationProvidersResourceComponent } from './communication-providers-resource.component';
import { CommunicationRunsResourceComponent } from './communication-runs-resource.component';
import { CommunicationTemplatesResourceComponent } from './communication-templates-resource.component';

const APP_ID = 'app-comms';

function makeView<T extends object>(component: { prototype: T }, embedded: boolean, outputs: Record<string, EventEmitter<unknown>>) {
  const switchToApp = vi.fn().mockResolvedValue(true);
  const view = Object.assign(
    Object.create(component.prototype),
    {
      Embedded: embedded,
      Data: { Configuration: { applicationId: APP_ID } },
      navigationService: { SwitchToApp: switchToApp },
      cdr: { detectChanges: vi.fn(), markForCheck: vi.fn() },
    },
    outputs,
  ) as T;
  return { view, switchToApp };
}

function emitted(emitter: EventEmitter<unknown>): unknown[] {
  const seen: unknown[] = [];
  emitter.subscribe((value) => seen.push(value));
  return seen;
}

describe('Communication views opened standalone navigate on their own', () => {
  it('Templates "Use in New Message" opens New Message with the template', () => {
    const { view, switchToApp } = makeView(CommunicationTemplatesResourceComponent, false, {
      UseInNewMessageRequested: new EventEmitter<unknown>(),
    });
    view.OnUseInNewMessage('tpl-1');
    expect(switchToApp).toHaveBeenCalledWith(APP_ID, 'New Message', { templateId: 'tpl-1' });
  });

  it('Runs "View Run Logs" opens Logs filtered to the run', () => {
    const { view, switchToApp } = makeView(CommunicationRunsResourceComponent, false, {
      ViewRunLogsRequested: new EventEmitter<unknown>(),
    });
    view.RequestViewRunLogs({ ID: 'run-1' } as Parameters<CommunicationRunsResourceComponent['RequestViewRunLogs']>[0]);
    expect(switchToApp).toHaveBeenCalledWith(APP_ID, 'Logs', { runId: 'run-1', providerId: null });
  });

  it('Providers "Logs" opens Logs filtered to the provider', () => {
    const { view, switchToApp } = makeView(CommunicationProvidersResourceComponent, false, {
      ViewProviderLogsRequested: new EventEmitter<unknown>(),
    });
    view.ViewProviderLogs({ ID: 'prov-1', Name: 'SendGrid' } as Parameters<CommunicationProvidersResourceComponent['ViewProviderLogs']>[0]);
    expect(switchToApp).toHaveBeenCalledWith(APP_ID, 'Logs', { providerId: 'prov-1', runId: null });
  });

  it.each(['senders', 'domains'] as const)('Providers opens Compliance & Admin on the %s tab', (tab) => {
    const { view, switchToApp } = makeView(CommunicationProvidersResourceComponent, false, {
      NavigateToComplianceTab: new EventEmitter<unknown>(),
    });
    view.RequestComplianceTab(tab);
    expect(switchToApp).toHaveBeenCalledWith(APP_ID, 'Compliance & Admin', { tab });
  });
});

describe('Communication views embedded in the shell hand the request to the shell', () => {
  it('Templates emits and does not navigate', () => {
    const output = new EventEmitter<unknown>();
    const { view, switchToApp } = makeView(CommunicationTemplatesResourceComponent, true, { UseInNewMessageRequested: output });
    const seen = emitted(output);
    view.OnUseInNewMessage('tpl-1');
    expect(seen).toEqual(['tpl-1']);
    expect(switchToApp).not.toHaveBeenCalled();
  });

  it('Runs emits and does not navigate', () => {
    const output = new EventEmitter<unknown>();
    const { view, switchToApp } = makeView(CommunicationRunsResourceComponent, true, { ViewRunLogsRequested: output });
    const seen = emitted(output);
    view.RequestViewRunLogs({ ID: 'run-1' } as Parameters<CommunicationRunsResourceComponent['RequestViewRunLogs']>[0]);
    expect(seen).toEqual(['run-1']);
    expect(switchToApp).not.toHaveBeenCalled();
  });

  it('Providers emits and does not navigate', () => {
    const logs = new EventEmitter<unknown>();
    const compliance = new EventEmitter<unknown>();
    const { view, switchToApp } = makeView(CommunicationProvidersResourceComponent, true, {
      ViewProviderLogsRequested: logs,
      NavigateToComplianceTab: compliance,
    });
    const seenLogs = emitted(logs);
    const seenCompliance = emitted(compliance);
    view.ViewProviderLogs({ ID: 'prov-1', Name: 'SendGrid' } as Parameters<CommunicationProvidersResourceComponent['ViewProviderLogs']>[0]);
    view.RequestComplianceTab('domains');
    expect(seenLogs).toEqual([{ ProviderID: 'prov-1', ProviderName: 'SendGrid' }]);
    expect(seenCompliance).toEqual(['domains']);
    expect(switchToApp).not.toHaveBeenCalled();
  });
});
