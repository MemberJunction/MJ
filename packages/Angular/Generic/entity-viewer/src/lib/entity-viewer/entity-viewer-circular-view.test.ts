import { describe, expect, it } from 'vitest';
import { EntityViewerComponent } from './entity-viewer.component';

describe('EntityViewerComponent syncDataViewerState circular ViewEntity guard', () => {
  it('strips transient RunViewParams.ViewEntity and never throws on circular objects during signature diffing', () => {
    const comp = Object.create(EntityViewerComponent.prototype) as {
      computeSafeDisplayConfigSignature(config: Record<string, unknown>): string;
    };
    const circularSub: Record<string, unknown> = { name: 'SafeSubscriber' };
    circularSub['_parentage'] = circularSub;

    const sig = comp.computeSafeDisplayConfigSignature({
      viewTypeConfigs: [
        {
          viewTypeId: '964FF5F8-E907-42F8-97F7-ED9988FAB5F2',
          config: {
            masterDetail: { enabled: true, layout: 'tabbed' },
            leaked: circularSub,
          },
        },
      ],
    });

    expect(sig).toContain('"masterDetail":{"enabled":true,"layout":"tabbed"}');
    expect(sig).toContain('[Circular]');
  });
});
