import {
  RenderSlideSceneHtml, type SlideRenderPlan, type PreparedMediaPlayback, type DocumentBlockSpec, type SlideRegionSpec,
} from '@memberjunction/artifacts-core';
import { MountPreparedMedia, ObserveStage, PauseAndDetachMediaElements } from '@memberjunction/artifacts-core/dom';
import { EnsureSlideSceneStyles } from './slide-miniature.component';

type MediaLookup = (region: SlideRegionSpec, block: DocumentBlockSpec) => PreparedMediaPlayback | null;

interface AudienceProjection {
  presenting: boolean;
  laserX: number;
  laserY: number;
  laserActive: boolean;
  overlayMode: string;
  revealStep: number;
}

/** Owns the second window's scene. Pointer events only move the dot, never rebuild the slide. */
export class AudienceStage {
  private readonly clip: HTMLElement;
  private readonly canvas: HTMLElement;
  private readonly laser: HTMLElement;
  private readonly overlay: HTMLElement;
  private stop?: () => void;
  private current?: SlideRenderPlan;

  constructor(private readonly doc: Document, source: HTMLElement) {
    doc.title = 'MJ Slides — Audience Stage';
    EnsureSlideSceneStyles(doc);
    const theme = source.ownerDocument.defaultView?.getComputedStyle(source);
    for (const name of ['--mj-bg-surface-sunken', '--mj-status-error']) {
      doc.documentElement.style.setProperty(name, theme?.getPropertyValue(name) ?? '');
    }
    doc.body.style.cssText = 'margin:0;width:100vw;height:100vh;display:grid;place-items:center;overflow:hidden;background:var(--mj-bg-surface-sunken)';
    this.clip = doc.createElement('div');
    this.canvas = doc.createElement('div');
    this.canvas.id = 'stage';
    this.laser = doc.createElement('div');
    this.laser.id = 'laser';
    this.laser.style.cssText = 'position:absolute;width:14px;height:14px;border-radius:50%;background:var(--mj-status-error);box-shadow:0 0 18px var(--mj-status-error);transform:translate(-50%,-50%)';
    this.overlay = doc.createElement('div');
    this.overlay.id = 'overlay';
    this.overlay.style.cssText = 'position:fixed;inset:0;background:var(--mj-bg-surface-sunken);filter:brightness(0)';
    this.clip.append(this.canvas, this.laser);
    doc.body.replaceChildren(this.clip, this.overlay);
  }

  public Sync(plan: SlideRenderPlan, state: AudienceProjection, media?: MediaLookup): void {
    if (!state.presenting) {
      this.Clear();
      return;
    }
    if (this.current !== plan) {
      PauseAndDetachMediaElements(this.canvas);
      this.stop?.();
      this.current = plan;
      // The serializer only emits sanitized, viewer-projected artwork. No message HTML is accepted.
      this.canvas.innerHTML = RenderSlideSceneHtml(plan, { Mode: 'present' });
      // Measurements belong to the logical page, independently of this window's zoom.
      this.stop = ObserveStage(this.doc.body, this.clip, this.canvas, plan.Geometry.Canvas);
    }
    this.canvas.querySelectorAll<HTMLElement>('.mj-region').forEach((el, i) => {
      const region = plan.Slide.Regions[i];
      const revealed = (region?.RevealStep ?? 0) <= state.revealStep;
      el.style.visibility = revealed ? 'visible' : 'hidden';
      if (region && media) this.syncMedia(el, region, plan.Markdown[i], media, revealed && state.overlayMode === 'none');
    });
    this.laser.hidden = !state.laserActive;
    this.laser.style.left = `${state.laserX ?? 50}%`;
    this.laser.style.top = `${state.laserY ?? 50}%`;
    this.overlay.hidden = state.presenting && state.overlayMode === 'none';
    this.overlay.style.filter = state.overlayMode === 'whiteout' ? 'brightness(0) invert(1)' : 'brightness(0)';
  }

  /** Only a direct same-origin call can supply a player. Laser movement must not restart it. */
  private syncMedia(
    el: HTMLElement, region: SlideRegionSpec, nodes: SlideRenderPlan['Markdown'][number], media: MediaLookup, visible: boolean,
  ): void {
    const blocks = new Map(nodes.flatMap(node => node.Type === 'mj-block' && node.BlockSpec
      ? [[node.BlockSpec.BlockID, node.BlockSpec] as const] : []));
    for (const host of Array.from(el.querySelectorAll<HTMLElement>('.deck-block[data-block-id]'))) {
      const block = blocks.get(host.dataset.blockId || '');
      if (!block || host.dataset.blockStatus) continue;
      const prepared = media(region, block);
      if (host.dataset.player && (!visible || !prepared)) {
        PauseAndDetachMediaElements(host);
        host.replaceChildren();
        delete host.dataset.player;
      }
      if (!prepared || !visible || host.dataset.player) continue;
      host.dataset.player = 'mounted';
      host.style.cssText = 'display:flex;flex-direction:column;width:100%;height:100%;padding:0;margin:0;border:0;background:transparent';
      MountPreparedMedia(host, prepared);
      if ((block.EmbedChrome ?? region.EmbedChrome ?? 'content-only') !== 'content-only') {
        const title = this.doc.createElement('strong');
        title.textContent = (prepared.Title || prepared.Kind) + ' · ' + prepared.Kind;
        host.prepend(title);
      }
    }
  }

  public Clear(): void {
    this.Destroy();
    this.canvas.replaceChildren();
    this.laser.hidden = true;
    this.overlay.hidden = false;
    this.overlay.style.filter = 'brightness(0)';
  }

  public Destroy(): void {
    PauseAndDetachMediaElements(this.canvas);
    this.stop?.();
    this.current = undefined;
    this.stop = undefined;
  }
}
