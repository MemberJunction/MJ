/**
 * Semantic `--mj-*` stylesheet injected once into `document.head` by {@link MJMediaPlayerController}.
 * Strictly zero hardcoded hex/rgb/hsl colors so Light, Dark, and white-label themes adapt seamlessly.
 */

const STYLE_ELEMENT_ATTR = 'data-mj-media-player-styles';

export const MEDIA_PLAYER_CSS = `
.mj-media-player {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  width: 100%;
  gap: 0;
  background: var(--mj-bg-surface);
  color: var(--mj-text-primary);
  border: 1px solid var(--mj-border-default);
  border-radius: var(--mj-radius-md, 8px);
  overflow: hidden;
  outline: none;
  container-type: inline-size;
  font-family: inherit;
}

.mj-media-player:focus-visible {
  box-shadow: 0 0 0 2px var(--mj-border-focus);
}

.mj-media-player--has-transcript:not(.mj-media-player--bottom-transcript) {
  flex-direction: row;
  align-items: stretch;
}

.mj-media-main {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}

.mj-media-player--audio.mj-media-player--bottom-transcript .mj-media-main {
  flex: 0 0 auto;
}

.mj-media-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  padding: 2.5rem 1rem;
  color: var(--mj-text-muted);
}

.mj-media-empty__icon {
  font-size: 2rem;
}

.mj-media-error {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.75rem 1rem;
  color: var(--mj-status-error-text);
  background: var(--mj-status-error-bg);
  font-size: 0.875rem;
}

.mj-media-stage {
  position: relative;
  background: var(--mj-bg-surface-sunken);
  min-height: 80px;
}

.mj-media-player--video .mj-media-stage {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
}

.mj-media-audio {
  display: none;
}

.mj-media-audio-art {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2rem;
  font-size: 2.25rem;
  color: var(--mj-text-disabled);
}

.mj-media-waveform {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
  width: 100%;
  box-sizing: border-box;
  height: 96px;
  padding: 0.75rem 1rem;
  overflow: hidden;
  cursor: pointer;
  touch-action: none;
  outline: none;
}

.mj-media-waveform:focus-visible {
  box-shadow: inset 0 0 0 2px var(--mj-border-focus);
  border-radius: var(--mj-radius-sm, 4px);
}

.mj-media-waveform__bar {
  flex: 1 1 0;
  min-width: 0;
  min-height: 3px;
  align-self: center;
  background: var(--mj-border-strong);
  border-radius: 2px;
  pointer-events: none;
  transition: background-color 0.1s ease;
}

.mj-media-waveform__bar--played {
  background: var(--mj-brand-primary);
}

.mj-media-waveform__progress {
  position: absolute;
  top: 0.5rem;
  bottom: 0.5rem;
  width: 2px;
  margin-left: -1px;
  background: var(--mj-brand-primary);
  opacity: 0.9;
  pointer-events: none;
}

.mj-media-waveform-fallback {
  position: relative;
  display: flex;
  align-items: center;
  height: 76px;
  padding: 0 1rem;
  cursor: pointer;
  touch-action: none;
  outline: none;
}

.mj-media-waveform-fallback:focus-visible {
  box-shadow: inset 0 0 0 2px var(--mj-border-focus);
  border-radius: var(--mj-radius-sm, 4px);
}

.mj-media-waveform-fallback__rail {
  position: relative;
  flex: 1 1 auto;
  height: 6px;
  background: var(--mj-border-strong);
  border-radius: var(--mj-radius-full, 999px);
  overflow: hidden;
}

.mj-media-waveform-fallback__fill {
  position: absolute;
  inset: 0 auto 0 0;
  background: var(--mj-brand-primary);
}

.mj-media-video-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 4px;
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  background: var(--mj-bg-surface-sunken);
}

.mj-media-video-grid--multi {
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
}

.mj-media-video-cell {
  position: relative;
  display: flex;
  min-height: 0;
}

.mj-media-video-cell__label {
  position: absolute;
  top: 0.5rem;
  left: 0.5rem;
  z-index: 1;
  padding: 0.125rem 0.5rem;
  font-size: 0.75rem;
  border-radius: var(--mj-radius-sm, 4px);
  color: var(--mj-text-inverse);
  background: color-mix(in srgb, var(--mj-bg-overlay) 72%, transparent);
}

.mj-media-video {
  width: 100%;
  height: auto;
  display: block;
  background: var(--mj-bg-surface-sunken);
}

.mj-media-video-grid:not(.mj-media-video-grid--multi) .mj-media-video {
  height: 100%;
  min-height: 0;
  object-fit: contain;
}

.mj-media-busy {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.625rem;
  pointer-events: none;
  color: var(--mj-text-inverse);
  background: color-mix(in srgb, var(--mj-bg-overlay) 55%, transparent);
}

.mj-media-busy__spinner {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  border: 3px solid color-mix(in srgb, var(--mj-text-inverse) 35%, transparent);
  border-top-color: var(--mj-text-inverse);
  animation: mj-media-spin 0.8s linear infinite;
}

.mj-media-busy__label {
  font-size: 0.8125rem;
  font-weight: 600;
}

@keyframes mj-media-spin {
  to {
    transform: rotate(360deg);
  }
}

.mj-media-busy--static .mj-media-busy__spinner {
  animation: none;
}

.mj-media-transport {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.625rem 0.875rem 0.75rem;
  background: var(--mj-bg-surface-card);
  border-top: 1px solid var(--mj-border-subtle);
}

.mj-media-scrubber {
  position: relative;
  display: flex;
  align-items: center;
  height: 18px;
  cursor: pointer;
  touch-action: none;
  outline: none;
}

.mj-media-scrubber:focus-visible .mj-media-scrubber__rail {
  box-shadow: 0 0 0 2px var(--mj-border-focus);
}

.mj-media-scrubber__rail {
  position: relative;
  flex: 1 1 auto;
  height: 5px;
  background: var(--mj-border-strong);
  border-radius: var(--mj-radius-full, 999px);
}

.mj-media-scrubber__fill {
  position: absolute;
  inset: 0 auto 0 0;
  background: var(--mj-brand-primary);
  border-radius: var(--mj-radius-full, 999px);
}

.mj-media-scrubber__thumb {
  position: absolute;
  top: 50%;
  width: 12px;
  height: 12px;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  background: var(--mj-brand-primary);
  border: 2px solid var(--mj-bg-surface);
  pointer-events: none;
}

.mj-media-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.mj-media-controls__left,
.mj-media-controls__right {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  flex-wrap: wrap;
}

.mj-media-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
  min-width: 32px;
  height: 32px;
  padding: 0 0.5rem;
  border-radius: var(--mj-radius-sm, 6px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  color: var(--mj-text-primary);
  font-size: 0.8125rem;
  font-weight: 500;
  cursor: pointer;
}

.mj-media-btn:hover {
  background: var(--mj-bg-surface-hover);
  border-color: var(--mj-border-strong);
}

.mj-media-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--mj-border-focus);
}

.mj-media-btn--primary {
  background: var(--mj-brand-primary);
  color: var(--mj-brand-on-primary, var(--mj-text-inverse));
  border-color: var(--mj-brand-primary);
}

.mj-media-btn--primary:hover {
  background: var(--mj-brand-primary-hover);
  border-color: var(--mj-brand-primary-hover);
}

.mj-media-btn--active {
  background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
  color: var(--mj-brand-primary);
  border-color: color-mix(in srgb, var(--mj-brand-primary) 40%, var(--mj-border-default));
}

.mj-media-time {
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  color: var(--mj-text-secondary);
  padding: 0 0.25rem;
}

.mj-media-status {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  font-size: 0.6875rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--mj-text-muted);
}

.mj-media-status--busy {
  color: var(--mj-brand-primary);
}

.mj-media-status__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--mj-brand-primary);
}

.mj-media-volume {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
}

.mj-media-volume__slider {
  width: 72px;
  accent-color: var(--mj-brand-primary);
}

.mj-media-rate {
  position: relative;
}

.mj-media-rate__menu {
  position: absolute;
  bottom: calc(100% + 4px);
  right: 0;
  z-index: 20;
  list-style: none;
  margin: 0;
  padding: 0.25rem;
  min-width: 76px;
  border-radius: var(--mj-radius-md, 8px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface-elevated);
  box-shadow: var(--mj-shadow-md, 0 8px 20px rgba(0, 0, 0, 0.14));
}

.mj-media-rate__item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.375rem 0.5rem;
  border: none;
  border-radius: var(--mj-radius-sm, 4px);
  background: transparent;
  color: var(--mj-text-primary);
  font-size: 0.8125rem;
  cursor: pointer;
}

.mj-media-rate__item:hover {
  background: var(--mj-bg-surface-hover);
}

.mj-media-rate__item--active {
  color: var(--mj-brand-primary);
  font-weight: 600;
  background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
}

.mj-media-transcript {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.625rem;
  background: var(--mj-bg-surface);
  border-top: 1px solid var(--mj-border-subtle);
  max-height: 240px;
  overflow-y: auto;
}

.mj-media-player--has-transcript:not(.mj-media-player--bottom-transcript) .mj-media-transcript {
  border-top: none;
  border-left: 1px solid var(--mj-border-subtle);
  width: 300px;
  max-width: 38%;
  max-height: none;
}

.mj-media-cue {
  display: flex;
  align-items: flex-start;
  gap: 0.625rem;
  width: 100%;
  text-align: left;
  padding: 0.5rem 0.625rem;
  border-radius: var(--mj-radius-sm, 6px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--mj-text-primary);
  font-size: 0.8125rem;
  cursor: pointer;
}

.mj-media-cue:hover {
  background: var(--mj-bg-surface-hover);
}

.mj-media-cue:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--mj-border-focus);
}

.mj-media-cue--active {
  background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
  border-color: color-mix(in srgb, var(--mj-brand-primary) 32%, var(--mj-border-default));
}

.mj-media-cue__time {
  flex: 0 0 auto;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  color: var(--mj-text-muted);
  padding-top: 1px;
}

.mj-media-cue__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.mj-media-cue__speaker {
  font-size: 0.75rem;
  font-weight: 600;
}

.mj-media-cue__text {
  line-height: 1.4;
  color: var(--mj-text-primary);
}

@container (max-width: 480px) {
  .mj-media-volume__slider {
    display: none;
  }
  .mj-media-player--has-transcript:not(.mj-media-player--bottom-transcript) {
    flex-direction: column;
  }
  .mj-media-player--has-transcript:not(.mj-media-player--bottom-transcript) .mj-media-transcript {
    width: 100%;
    max-width: 100%;
    max-height: 220px;
    border-left: none;
    border-top: 1px solid var(--mj-border-subtle);
  }
}
`;

/** Injects the Media Player semantic stylesheet once into the owning document. */
export function EnsureMediaPlayerStyles(doc: Document | null | undefined = typeof document !== 'undefined' ? document : null): void {
  if (!doc || !doc.head) return;
  if (doc.head.querySelector(`style[${STYLE_ELEMENT_ATTR}]`)) return;
  const style = doc.createElement('style');
  style.setAttribute(STYLE_ELEMENT_ATTR, 'true');
  style.textContent = MEDIA_PLAYER_CSS;
  doc.head.appendChild(style);
}
