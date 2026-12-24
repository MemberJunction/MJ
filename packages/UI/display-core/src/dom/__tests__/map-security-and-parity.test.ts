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

  it('R2-L3-M1 & R2-L4-NM3: draw-area overlay exposes region/tabindex and cancels on Escape; map-core escapeHtml neutralizes quotes', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const schema: IDatasetSchema = {
      Name: 'Accounts',
      KeyFields: ['ID'],
      Fields: [
        { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsKey: true, Sequence: 1 },
        { Name: 'Name', DisplayName: 'Name', DataType: 'string', Sequence: 2 },
        { Name: 'Latitude', DisplayName: 'Latitude', DataType: 'number', Sequence: 3 },
        { Name: 'Longitude', DisplayName: 'Longitude', DataType: 'number', Sequence: 4 },
      ],
    };
    const ctrl = new MJMapController({
      Container: container,
      Schema: schema,
      Records: [{ ID: '1', Name: 'Austin', Latitude: 30.2672, Longitude: -97.7431 }],
      AriaLabel: 'Test Map',
      Config: { renderMode: 'point', latitudeField: 'Latitude', longitudeField: 'Longitude', labelField: 'Name' },
    });

    ctrl.ToggleAreaDrawMode(true);
    const overlay = container.querySelector('[data-mj-map-draw-overlay]') as HTMLElement | null;
    expect(overlay).not.toBeNull();
    expect(overlay?.getAttribute('role')).toBe('region');
    expect(overlay?.getAttribute('tabindex')).toBe('0');
    expect(overlay?.style.display).not.toBe('none');

    // Escape cancels draw mode cleanly
    overlay!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(overlay?.style.display).toBe('none');

    // Verify map-core.js escapeHtml neutralizes double and single quotes (attribute XSS prevention)
    const fs = await import('node:fs');
    const path = await import('node:path');
    const mapCoreSrc = fs.readFileSync(
      path.resolve(process.cwd(), '../../geo/geo-maps/src/map-core.js'),
      'utf8',
    );
    const fnMatch = mapCoreSrc.match(/function escapeHtml\(text\)\s*\{[\s\S]*?\n\s*\}/);
    expect(fnMatch).not.toBeNull();
    const escapeHtml = new Function(`${fnMatch![0]}; return escapeHtml;`)() as (v: string) => string;
    const payload = `x" onpointerenter="alert(1)'`;
    const escaped = escapeHtml(payload);
    expect(escaped).not.toContain('"');
    expect(escaped).not.toContain("'");
    expect(escaped).toContain('&quot;');
    expect(escaped).toContain('&#39;');

    ctrl.Destroy();
    container.remove();
  });
});
