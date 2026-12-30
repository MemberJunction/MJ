/**
 * Semantic `--mj-*` stylesheet injected once into `document.head` by {@link MJMediaStudioController}.
 * Strictly zero hardcoded hex/rgb/hsl colors so Light, Dark, and white-label themes adapt seamlessly.
 */

const STYLE_ELEMENT_ATTR = 'data-mj-media-studio-styles';

export const MEDIA_STUDIO_CSS = `
.ms-studio {
  display: flex;
  flex-direction: column;
  gap: var(--mj-space-4, 16px);
  padding: var(--mj-space-4, 16px);
  box-sizing: border-box;
  background: var(--mj-bg-surface);
  color: var(--mj-text-primary);
  container-type: inline-size;
  container-name: media-studio;
  font-family: inherit;
  min-width: 0;
  width: 100%;
}

.ms-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--mj-space-3, 12px);
  flex-wrap: wrap;
  padding: var(--mj-space-3, 12px);
  border-radius: var(--mj-radius-lg, 10px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface-card);
}

.ms-header__identity,
.ms-header__actions {
  display: flex;
  align-items: center;
  gap: var(--mj-space-2, 8px);
  flex-wrap: wrap;
}

.ms-kind-pill,
.ms-voice-pill,
.ms-pill,
.ms-status-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--mj-space-1-5, 6px);
  padding: 4px 10px;
  border-radius: var(--mj-radius-full, 999px);
  font-size: var(--mj-text-xs, 12px);
  font-weight: var(--mj-font-semibold, 600);
  background: var(--mj-bg-surface-sunken);
  color: var(--mj-text-secondary);
  border: 1px solid var(--mj-border-subtle);
}

.ms-kind-pill {
  background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
  color: var(--mj-brand-primary);
  border-color: color-mix(in srgb, var(--mj-brand-primary) 28%, var(--mj-border-default));
}

.ms-status-badge--rendered {
  background: var(--mj-status-success-bg);
  color: var(--mj-status-success-text);
  border-color: var(--mj-status-success-border);
}

.ms-status-badge--rendering {
  background: var(--mj-status-info-bg);
  color: var(--mj-status-info-text);
  border-color: var(--mj-status-info-border);
}

.ms-status-badge--failed {
  background: var(--mj-status-error-bg);
  color: var(--mj-status-error-text);
  border-color: var(--mj-status-error-border);
}

.ms-status-badge--draft {
  background: var(--mj-bg-surface-sunken);
  color: var(--mj-text-secondary);
  border-color: var(--mj-border-default);
}

.ms-brand-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: var(--mj-radius-full, 999px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  color: var(--mj-text-primary);
  font-size: var(--mj-text-xs, 12px);
  font-weight: 500;
  cursor: pointer;
}

.ms-brand-badge:hover:not(:disabled) {
  background: var(--mj-bg-surface-hover);
  border-color: var(--mj-border-strong);
}

.ms-brand-badge:disabled {
  opacity: 0.65;
  cursor: default;
}

.ms-brand-badge--attention {
  background: var(--mj-status-warning-bg);
  color: var(--mj-status-warning-text);
  border-color: var(--mj-status-warning-border);
}

.ms-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: var(--mj-radius-md, 7px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  color: var(--mj-text-primary);
  font-size: var(--mj-text-xs, 12px);
  font-weight: 600;
  cursor: pointer;
  line-height: 1.25;
}

.ms-btn:hover:not(:disabled) {
  background: var(--mj-bg-surface-hover);
  border-color: var(--mj-border-strong);
}

.ms-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--mj-border-focus);
}

.ms-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ms-btn--primary {
  background: var(--mj-brand-primary);
  color: var(--mj-brand-on-primary, var(--mj-text-inverse));
  border-color: var(--mj-brand-primary);
}

.ms-btn--primary:hover:not(:disabled) {
  background: var(--mj-brand-primary-hover);
  border-color: var(--mj-brand-primary-hover);
}

.ms-btn--active {
  background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
  color: var(--mj-brand-primary);
  border-color: color-mix(in srgb, var(--mj-brand-primary) 42%, var(--mj-border-default));
}

.ms-btn--sm {
  padding: 4px 9px;
  font-size: 11px;
}

.ms-count-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: var(--mj-radius-full, 999px);
  background: var(--mj-status-warning-bg);
  color: var(--mj-status-warning-text);
  font-size: 11px;
  font-weight: 700;
}

.ms-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-radius: var(--mj-radius-md, 8px);
  border: 1px solid var(--mj-status-warning-border);
  background: var(--mj-status-warning-bg);
  color: var(--mj-status-warning-text);
  font-size: 13px;
}

.ms-banner--info {
  border-color: var(--mj-status-info-border);
  background: var(--mj-status-info-bg);
  color: var(--mj-status-info-text);
}

.ms-banner--success {
  border-color: var(--mj-status-success-border);
  background: var(--mj-status-success-bg);
  color: var(--mj-status-success-text);
}

.ms-banner--error {
  border-color: var(--mj-status-error-border);
  background: var(--mj-status-error-bg);
  color: var(--mj-status-error-text);
}

.ms-banner__copy {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ms-status-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--mj-radius-sm, 6px);
  background: var(--mj-status-info-bg);
  color: var(--mj-status-info-text);
  border: 1px solid var(--mj-status-info-border);
  font-size: 12px;
}

.ms-suggestions-banner {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: var(--mj-radius-lg, 10px);
  border: 1px solid var(--mj-status-info-border);
  background: color-mix(in srgb, var(--mj-status-info) 6%, var(--mj-bg-surface));
}

.ms-suggestions-banner__header {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--mj-status-info-text);
}

.ms-suggestions-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ms-suggestion-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: var(--mj-radius-md, 8px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
}

.ms-suggestion-card__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--mj-text-secondary);
}

.ms-suggestion-card__target {
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--mj-bg-surface-sunken);
  color: var(--mj-text-primary);
  font-weight: 600;
}

.ms-suggestion-diff {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}

.ms-suggestion-diff__del {
  padding: 4px 8px;
  border-radius: 4px;
  background: var(--mj-status-error-bg);
  color: var(--mj-status-error-text);
}

.ms-suggestion-diff__add {
  padding: 4px 8px;
  border-radius: 4px;
  background: var(--mj-status-success-bg);
  color: var(--mj-status-success-text);
}

.ms-suggestion-card__actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ms-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: var(--mj-space-4, 16px);
  align-items: start;
}

.ms-main-column,
.ms-side-column {
  display: flex;
  flex-direction: column;
  gap: var(--mj-space-4, 16px);
  min-width: 0;
}

.ms-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: var(--mj-radius-lg, 10px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface-card);
  min-width: 0;
}

.ms-card__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.ms-card__title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--mj-text-primary);
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.ms-card__controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ms-empty-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 10px;
  padding: 28px 20px;
  border-radius: var(--mj-radius-md, 8px);
  border: 1px dashed var(--mj-border-strong);
  background: var(--mj-bg-surface-sunken);
  color: var(--mj-text-secondary);
}

.ms-empty-stage__icon {
  font-size: 28px;
  color: var(--mj-brand-primary);
}

.ms-empty-stage__title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--mj-text-primary);
}

.ms-empty-stage__msg {
  margin: 0;
  font-size: 13px;
  color: var(--mj-text-secondary);
  max-width: 440px;
}

.ms-format-bar,
.ms-chapters,
.ms-edit-modes,
.ms-speakers-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ms-composer-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ms-field-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 10px;
}

.ms-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.ms-field__label {
  font-size: 11px;
  font-weight: 600;
  color: var(--mj-text-secondary);
}

.ms-input,
.ms-select,
.ms-textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 7px 10px;
  border-radius: var(--mj-radius-sm, 6px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  color: var(--mj-text-primary);
  font-size: 13px;
  font-family: inherit;
}

.ms-input:focus,
.ms-select:focus,
.ms-textarea:focus {
  outline: none;
  border-color: var(--mj-border-focus);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--mj-border-focus) 22%, transparent);
}

.ms-textarea {
  resize: vertical;
  min-height: 58px;
}

.ms-beat-strip {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
}

.ms-beat-chip {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 9px 10px;
  text-align: left;
  border-radius: var(--mj-radius-md, 8px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  color: var(--mj-text-primary);
  cursor: pointer;
}

.ms-beat-chip:hover {
  background: var(--mj-bg-surface-hover);
  border-color: var(--mj-border-strong);
}

.ms-beat-chip--active {
  border-color: var(--mj-brand-primary);
  background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
}

.ms-beat-chip__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--mj-text-muted);
}

.ms-beat-chip__label {
  font-size: 12px;
  font-weight: 600;
  color: var(--mj-text-primary);
}

.ms-slot-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
}

.ms-hero-canvas {
  position: relative;
  border-radius: var(--mj-radius-md, 8px);
  background: var(--mj-bg-surface-sunken);
  overflow: hidden;
  min-height: 220px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.ms-hero-canvas--pinning {
  cursor: crosshair;
}

.ms-hero-stage {
  position: relative;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 220px;
}

.ms-hero-img {
  max-width: 100%;
  max-height: 420px;
  object-fit: contain;
  display: block;
}

.ms-hero-pin-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.ms-region-pin {
  position: absolute;
  z-index: 2;
  width: 24px;
  height: 24px;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  border: 2px solid var(--mj-bg-surface);
  background: var(--mj-brand-primary);
  color: var(--mj-brand-on-primary, var(--mj-text-inverse));
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: auto;
  cursor: pointer;
}

.ms-region-pin--pending {
  background: var(--mj-status-warning);
  color: var(--mj-status-on-warning, var(--mj-text-primary));
}

.ms-region-pin--active {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--mj-brand-primary) 40%, transparent);
  transform: translate(-50%, -50%) scale(1.12);
}

.ms-region-box {
  position: absolute;
  z-index: 1;
  border: 2px solid var(--mj-brand-primary);
  background: color-mix(in srgb, var(--mj-brand-primary) 16%, transparent);
  border-radius: 6px;
  pointer-events: none;
  padding: 0;
}

.ms-region-box--active {
  border-color: var(--mj-status-warning);
  background: color-mix(in srgb, var(--mj-status-warning) 20%, transparent);
}

.ms-status-badge--failed {
  background: color-mix(in srgb, var(--mj-status-error) 14%, var(--mj-bg-surface));
  color: var(--mj-status-error);
  border-color: color-mix(in srgb, var(--mj-status-error) 35%, var(--mj-border-default));
}

.ms-status-badge--blocked {
  background: color-mix(in srgb, var(--mj-status-warning) 16%, var(--mj-bg-surface));
  color: var(--mj-status-warning);
  border-color: color-mix(in srgb, var(--mj-status-warning) 35%, var(--mj-border-default));
}

.ms-status-badge--published {
  background: color-mix(in srgb, var(--mj-status-success) 16%, var(--mj-bg-surface));
  color: var(--mj-status-success);
  border-color: color-mix(in srgb, var(--mj-status-success) 35%, var(--mj-border-default));
}

.ms-comment-item--highlighted {
  border-color: var(--mj-brand-primary);
  background: color-mix(in srgb, var(--mj-brand-primary) 8%, var(--mj-bg-surface));
}

.ms-compare-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.ms-compare-pane {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: var(--mj-radius-md, 8px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
}

.ms-compare-pane__label {
  font-size: 12px;
  font-weight: 600;
  color: var(--mj-text-secondary);
}

.ms-variant-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 10px;
}

.ms-variant-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: var(--mj-radius-md, 8px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  cursor: pointer;
}

.ms-variant-card--selected {
  border-color: var(--mj-brand-primary);
  box-shadow: 0 0 0 1px var(--mj-brand-primary);
}

.ms-variant-card__thumb {
  width: 100%;
  aspect-ratio: 16 / 10;
  object-fit: cover;
  border-radius: 5px;
  background: var(--mj-bg-surface-sunken);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--mj-text-muted);
  font-size: 11px;
}

.ms-history {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ms-history__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--mj-border-subtle);
  background: var(--mj-bg-surface);
  font-size: 12px;
}

.ms-script-chapter {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 8px;
  border: 1px solid var(--mj-border-subtle);
  background: var(--mj-bg-surface);
}

.ms-script-chapter__hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--mj-text-primary);
  cursor: pointer;
}

.ms-script-line {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--mj-border-subtle);
}

.ms-script-line__meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ms-timecode {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--mj-text-muted);
}

.ms-comment-composer {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ms-comment-list,
.ms-source-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ms-comment-item,
.ms-source-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 9px 10px;
  border-radius: 7px;
  border: 1px solid var(--mj-border-subtle);
  background: var(--mj-bg-surface);
  font-size: 12px;
}

.ms-comment-item__hdr {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.ms-comment-item__reply {
  margin-top: 4px;
  padding: 6px 8px;
  border-radius: 5px;
  background: var(--mj-status-info-bg);
  color: var(--mj-status-info-text);
}

.ms-inline-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--mj-text-secondary);
  cursor: pointer;
}

.ms-muted-text {
  margin: 0;
  font-size: 12px;
  color: var(--mj-text-muted);
}

.ms-pin-status {
  font-size: 11px;
  font-weight: 600;
  color: var(--mj-status-warning-text);
  background: var(--mj-status-warning-bg);
  padding: 4px 8px;
  border-radius: 5px;
}

.ms-add-line-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

@container media-studio (max-width: 920px) {
  .ms-workspace {
    grid-template-columns: 1fr;
  }
  .ms-compare-grid {
    grid-template-columns: 1fr;
  }
}
`;

/** Injects the Media Studio semantic stylesheet once into the owning document. */
export function EnsureMediaStudioStyles(
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : null,
): void {
  if (!doc || !doc.head) return;
  if (doc.head.querySelector(`style[${STYLE_ELEMENT_ATTR}]`)) return;
  const style = doc.createElement('style');
  style.setAttribute(STYLE_ELEMENT_ATTR, 'true');
  style.textContent = MEDIA_STUDIO_CSS;
  doc.head.appendChild(style);
}
