import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { of, Subject } from 'rxjs';
import { ResourceData, type TelemetryConsentOutput, type TelemetrySetConsentInput } from '@memberjunction/core-entities';
import { NavigationService } from '@memberjunction/ng-shared';
import { MJButtonDirective, MJPageBodyInteriorComponent, MJPageHeaderInteriorComponent } from '@memberjunction/ng-ui-components';
import { MJBadgeComponent } from '@memberjunction/ui-primitives-core/angular';
import { RenderComponentFixture, CreateFakeProvider, Query, QueryAll } from '@memberjunction/ng-test-utils';
import { HealthObservatoryService, type ShareLayerPreviewModel } from '../HealthObservatory/services/health-observatory.service';
import { TelemetrySharingComponent } from './telemetry-sharing.component';

/**
 * DOM coverage for the telemetry consent page (<mj-telemetry-sharing>). The consent operations
 * and the preview service are doubles that return controllable outputs.
 */

const CONSENT: TelemetryConsentOutput = {
  ConsentTier: 'Off',
  InstallID: 'I1',
  EndpointURL: 'https://telemetry.memberjunction.org/v1/package',
  ManagedByEnvironment: false,
  KeyRegistered: false,
  ConsentChangedAt: null,
  SchedulerRunning: true,
  PendingCount: 0,
  DeadLetterCount: 0,
  LastDeliveredAt: null,
};

const PREVIEW: ShareLayerPreviewModel = {
  consentTier: 'HealthAndAggregatedUsage',
  generatedAtIso: '2026-12-11T00:00:00.000Z',
  payloadHashHex: 'abcd',
  payloadJson: '{"Sections":{}}',
  healthSignalsCount: 0,
  aggregatedUsageCount: 0,
  featureUsageCount: 0,
  allowlistCompliant: true,
  sectionRowCounts: {},
};

let consent: TelemetryConsentOutput = CONSENT;
let preview: ShareLayerPreviewModel = PREVIEW;
let previewCall: () => Promise<ShareLayerPreviewModel> = async () => preview;
let getConsentError: Error | null = null;
let setConsentCalls: TelemetrySetConsentInput[] = [];

vi.mock('@memberjunction/core-entities', async importOriginal => {
  const original = await importOriginal<typeof import('@memberjunction/core-entities')>();
  class TelemetryGetConsentOperation {
    async Execute() {
      if (getConsentError) throw getConsentError;
      return { Success: true, Output: consent };
    }
  }
  class TelemetrySetConsentOperation {
    async Execute(input: TelemetrySetConsentInput) {
      setConsentCalls.push(input);
      return { Success: true, Output: { ...consent, ConsentTier: input.ConsentTier } };
    }
  }
  return { ...original, TelemetryGetConsentOperation, TelemetrySetConsentOperation };
});

@Component({ standalone: true, selector: 'mj-loading', template: '' })
class LoadingStub {
  @Input() text = '';
  @Input() size = '';
}

function fakeNavigation() {
  return {
    QueryParamChanged$: new Subject<never>(),
    ResourceReattached$: new Subject<never>(),
    ObserveTabQueryParams: () => of({}),
    UpdateTabQueryParams: vi.fn(),
    SetAgentContext: vi.fn(),
    SetAgentClientTools: vi.fn(),
  };
}

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

async function render() {
  const provider = CreateFakeProvider({ currentUser: { Type: 'Owner' } });
  const fixture = RenderComponentFixture(TelemetrySharingComponent, {
    imports: [CommonModule, MJBadgeComponent, MJPageHeaderInteriorComponent, MJPageBodyInteriorComponent, MJButtonDirective, LoadingStub],
    declarations: [TelemetrySharingComponent],
    providers: [
      { provide: NavigationService, useValue: fakeNavigation() },
      { provide: HealthObservatoryService, useValue: { PreviewSharePackage: vi.fn(() => previewCall()) } },
    ],
    setup: instance => {
      instance.Provider = provider;
      instance.Data = new ResourceData({
        Configuration: { tabId: 'telemetry-sharing-tab', resourceType: 'Custom', driverClass: 'TelemetrySharingResource' },
      });
      instance.LoadCompleteEvent = vi.fn();
    },
  });
  await settle();
  fixture.detectChanges();
  return fixture;
}

describe('TelemetrySharingComponent', () => {
  beforeEach(() => {
    consent = CONSENT;
    preview = PREVIEW;
    previewCall = async () => preview;
    getConsentError = null;
    setConsentCalls = [];
  });

  it('disables the tier choice and shows the managed notice when MJ Central manages the tier', async () => {
    consent = { ...CONSENT, ManagedByEnvironment: true, ConsentTier: 'HealthAndAggregatedUsage' };
    const fixture = await render();
    expect(QueryAll(fixture, 'input[name="consent-tier"]').every(i => (i as HTMLInputElement).disabled)).toBe(true);
    expect(Query(fixture, '[data-notice="managed"]')?.textContent).toContain('MJ Central manages');
  });

  it('warns that nothing is sent when scheduled jobs are off', async () => {
    consent = { ...CONSENT, ConsentTier: 'HealthOnly', SchedulerRunning: false };
    const fixture = await render();
    expect(Query(fixture, '[data-notice="scheduler-off"]')).not.toBeNull();
  });

  it('saves the selected tier', async () => {
    const fixture = await render();
    (Query(fixture, 'input[value="HealthAndAggregatedUsage"]') as HTMLInputElement).click();
    fixture.detectChanges();
    (Query(fixture, '[data-action="save"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(setConsentCalls).toEqual([{ ConsentTier: 'HealthAndAggregatedUsage' }]);
  });

  it('shows the row count of each section in the preview', async () => {
    preview = { ...PREVIEW, sectionRowCounts: { ConnectorRuns: 7 } };
    const fixture = await render();
    (Query(fixture, 'input[value="HealthAndAggregatedUsage"]') as HTMLInputElement).click();
    fixture.detectChanges();
    (Query(fixture, '[data-action="preview"]') as HTMLButtonElement).click();
    await fixture.whenStable(); await settle(); fixture.detectChanges();
    expect(Query(fixture, '[data-section="ConnectorRuns"]')?.textContent).toContain('7');
  });

  it('does not show a preview that finishes after another tier is selected', async () => {
    let finish: (value: ShareLayerPreviewModel) => void = () => undefined;
    previewCall = () => new Promise(resolve => { finish = resolve; });
    const fixture = await render();
    (Query(fixture, 'input[value="HealthOnly"]') as HTMLInputElement).click();
    fixture.detectChanges();
    (Query(fixture, '[data-action="preview"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (Query(fixture, 'input[value="HealthAndAggregatedUsage"]') as HTMLInputElement).click();
    fixture.detectChanges();
    finish({ ...PREVIEW, consentTier: 'HealthOnly', sectionRowCounts: { ConnectorRuns: 7 } });
    await settle(); fixture.detectChanges();
    expect(Query(fixture, '[data-section="ConnectorRuns"]')).toBeNull();
  });

  it('shows the error and ends loading when the consent cannot be read', async () => {
    getConsentError = new Error('The server is not reachable.');
    const fixture = await render();
    expect(Query(fixture, '[data-notice="error"]')?.textContent).toContain('The server is not reachable.');
    expect(Query(fixture, 'mj-loading')).toBeNull();
    expect(fixture.componentInstance.LoadCompleteEvent).toHaveBeenCalled();
  });
});
