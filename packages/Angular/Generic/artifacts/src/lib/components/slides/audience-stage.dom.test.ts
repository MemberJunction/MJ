import { describe, expect, it, vi } from 'vitest';
import { BuildSlideRenderPlan, SlideDeckEngine } from '@memberjunction/artifacts-core';
import { AudienceStage } from './audience-stage';

describe('AudienceStage', () => {
  it.each(['16:9', '4:3'] as const)('projects a clean %s scene and preserves the laser origin', aspect => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    try {
      const doc = frame.contentDocument!;
      const disconnect = vi.fn();
      Object.defineProperty(doc.defaultView, 'ResizeObserver', {
        value: function () { return { observe: vi.fn(), disconnect }; },
      });
      const stage = new AudienceStage(doc, document.body);
      const deck = new SlideDeckEngine().CreateDefaultDeck('Audience');
      deck.AspectRatio = aspect;
      deck.Slides[0].SpeakerNotes = 'Private presenter notes';
      const plan = BuildSlideRenderPlan(deck.Slides[0], deck, { Mode: 'present' });
      const state = { presenting: true, laserX: 0, laserY: 0, laserActive: true, overlayMode: 'none', revealStep: 0 };
      stage.Sync(plan, state);
      const scene = doc.querySelector('.mj-slide-scene[data-mode="present"]');
      expect(scene).not.toBeNull();
      expect(doc.getElementById('stage')?.style.width).toBe(aspect === '4:3' ? '960px' : '1280px');
      expect(doc.body.textContent).not.toContain('Private presenter notes');
      expect(doc.getElementById('laser')?.style.left).toBe('0%');
      expect(doc.getElementById('laser')?.style.top).toBe('0%');
      stage.Sync(plan, { ...state, laserX: 80, overlayMode: 'whiteout' });
      expect(doc.querySelector('.mj-slide-scene')).toBe(scene);
      expect(doc.getElementById('overlay')?.hidden).toBe(false);
      expect(doc.getElementById('laser')?.style.left).toBe('80%');
      stage.Clear();
      expect(doc.querySelector('.mj-slide-scene')).toBeNull();
      expect(disconnect).toHaveBeenCalledOnce();
    } finally {
      frame.remove();
    }
  });
});
