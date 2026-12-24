// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { InferDatasetSchema } from '../../index.js';
import { MJMapController } from '../map.controller.js';

describe('Map controller XSS & feature parity (Draw Area + Pin Preview + Open Record)', () => {
  it('never injects HTML elements from untrusted labels and supports Draw Area + OpenPin', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const maliciousName = '<img src=x onerror=alert(1)>';
    const records = [
      { ID: '1', Name: maliciousName, City: 'Austin', Latitude: 30.2672, Longitude: -97.7431 },
    ];
    const schema = InferDatasetSchema(records);
    const opened: string[] = [];
    const ctrl = new MJMapController({
      Container: container,
      Schema: schema,
      Records: records,
      AriaLabel: 'Test Map',
      Config: { renderMode: 'point', latitudeField: 'Latitude', longitudeField: 'Longitude', labelField: 'Name' },
    });
    ctrl.On('AfterMapPinOpen', (ev) => opened.push(ev.PinKey));

    const drawBtn = container.querySelector('[data-map-action="draw-area"]') as HTMLButtonElement | null;
    expect(drawBtn).not.toBeNull();
    drawBtn!.click();
    expect(container.querySelector('[data-mj-map-draw-overlay]')).not.toBeNull();

    // Ensure zero <img> elements exist in DOM despite malicious label
    expect(container.querySelector('img')).toBeNull();

    // Verify OpenPin event emission
    ctrl.OpenPin('1', 30.2672, -97.7431);
    expect(opened).toEqual(['1']);

    ctrl.Destroy();
    container.remove();
  });
});
