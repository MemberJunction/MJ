/**
 * Semantic `--mj-*` stylesheet injected once into document.head by {@link MJMediaTTSSettingsController}.
 * Strictly zero hardcoded hex/rgb/hsl colors so Light, Dark, and white-label themes adapt automatically.
 */

const STYLE_ELEMENT_ATTR = 'data-mj-media-tts-settings-styles';

export const MEDIA_TTS_SETTINGS_CSS = `
.mj-tts {
  display: flex;
  flex-direction: column;
  gap: var(--mj-space-3, 12px);
  color: var(--mj-text-primary);
  font-family: inherit;
  container-type: inline-size;
  min-width: 0;
  max-width: 100%;
}

.mj-tts--compact {
  gap: var(--mj-space-2-5, 10px);
}

.mj-tts__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--mj-space-2, 8px);
  flex-wrap: wrap;
}

.mj-tts__title-row {
  display: flex;
  align-items: center;
  gap: var(--mj-space-2, 8px);
  flex-wrap: wrap;
}

.mj-tts__title {
  margin: 0;
  font-size: var(--mj-text-sm, 13px);
  font-weight: var(--mj-font-semibold, 600);
  color: var(--mj-text-primary);
  display: inline-flex;
  align-items: center;
  gap: var(--mj-space-1-5, 6px);
}

.mj-tts__summary-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--mj-space-1, 4px);
  padding: 2px 10px;
  border-radius: var(--mj-radius-full, 999px);
  font-size: var(--mj-text-xs, 11px);
  font-weight: var(--mj-font-semibold, 600);
  background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
  color: var(--mj-brand-primary);
  border: 1px solid color-mix(in srgb, var(--mj-brand-primary) 28%, var(--mj-border-default));
}

.mj-tts__inherit-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--mj-space-3, 12px);
  flex-wrap: wrap;
  padding: var(--mj-space-2-5, 10px) var(--mj-space-3, 12px);
  border-radius: var(--mj-radius-md, 8px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
}

.mj-tts__inherit-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.mj-tts__inherit-label {
  font-size: var(--mj-text-xs, 12px);
  font-weight: var(--mj-font-semibold, 600);
  color: var(--mj-text-primary);
  display: inline-flex;
  align-items: center;
  gap: var(--mj-space-1-5, 6px);
}

.mj-tts__inherit-sub {
  font-size: var(--mj-text-xs, 11px);
  color: var(--mj-text-muted);
}

.mj-tts__switch-label {
  display: inline-flex;
  align-items: center;
  gap: var(--mj-space-2, 8px);
  cursor: pointer;
  font-size: var(--mj-text-xs, 12px);
  font-weight: var(--mj-font-medium, 500);
  color: var(--mj-text-secondary);
}

.mj-tts__switch-input {
  width: 16px;
  height: 16px;
  accent-color: var(--mj-brand-primary);
  cursor: pointer;
}

.mj-tts__section {
  display: flex;
  flex-direction: column;
  gap: var(--mj-space-2, 8px);
}

.mj-tts__section--inherited {
  opacity: 0.72;
}

.mj-tts__label {
  font-size: var(--mj-text-xs, 11px);
  font-weight: var(--mj-font-semibold, 600);
  color: var(--mj-text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--mj-space-2, 8px);
}

.mj-tts__model-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: var(--mj-space-2, 8px);
}

.mj-tts__model-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--mj-space-1-5, 6px);
  padding: var(--mj-space-2-5, 10px) var(--mj-space-3, 12px);
  border-radius: var(--mj-radius-md, 8px);
  border: 1.5px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  color: var(--mj-text-primary);
  cursor: pointer;
  text-align: left;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}

.mj-tts__model-card:hover:not(:disabled) {
  border-color: var(--mj-border-strong);
  background: var(--mj-bg-surface-hover);
}

.mj-tts__model-card:focus-visible {
  outline: none;
  border-color: var(--mj-border-focus);
  box-shadow: var(--mj-focus-ring);
}

.mj-tts__model-card--selected {
  border-color: var(--mj-brand-primary);
  background: color-mix(in srgb, var(--mj-brand-primary) 7%, var(--mj-bg-surface));
}

.mj-tts__model-card:disabled {
  cursor: default;
  opacity: 0.7;
}

.mj-tts__model-hdr {
  width: 100%;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--mj-space-1-5, 6px);
}

.mj-tts__model-name {
  font-size: var(--mj-text-sm, 13px);
  font-weight: var(--mj-font-semibold, 600);
  color: var(--mj-text-primary);
}

.mj-tts__badges {
  display: flex;
  align-items: center;
  gap: var(--mj-space-1, 4px);
  flex-wrap: wrap;
}

.mj-tts__badge {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border-radius: var(--mj-radius-full, 999px);
  font-size: 10px;
  font-weight: var(--mj-font-semibold, 600);
  white-space: nowrap;
  flex-shrink: 0;
  border: 1px solid var(--mj-border-subtle);
  background: var(--mj-bg-surface-sunken);
  color: var(--mj-text-secondary);
}

.mj-tts__badge--ready {
  background: var(--mj-status-success-bg);
  color: var(--mj-status-success-text);
  border-color: var(--mj-status-success-border);
}

.mj-tts__badge--unconfigured {
  background: var(--mj-status-warning-bg);
  color: var(--mj-status-warning-text);
  border-color: var(--mj-status-warning-border);
}

.mj-tts__badge--tier {
  background: var(--mj-status-info-bg);
  color: var(--mj-status-info-text);
  border-color: var(--mj-status-info-border);
}

.mj-tts__model-desc {
  font-size: var(--mj-text-xs, 11px);
  color: var(--mj-text-muted);
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.mj-tts__grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--mj-space-2-5, 10px);
}

@media (max-width: 600px) {
  .mj-tts__grid-2 {
    grid-template-columns: 1fr;
  }
}

.mj-tts__field {
  display: flex;
  flex-direction: column;
  gap: var(--mj-space-1, 4px);
  min-width: 0;
}

.mj-tts__field-label {
  font-size: var(--mj-text-xs, 11px);
  font-weight: var(--mj-font-semibold, 600);
  color: var(--mj-text-secondary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--mj-space-2, 8px);
}

.mj-tts__value-readout {
  font-variant-numeric: tabular-nums;
  color: var(--mj-text-primary);
  font-weight: var(--mj-font-semibold, 600);
}

.mj-tts__select,
.mj-tts__input,
.mj-tts__textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 10px;
  border-radius: var(--mj-radius-sm, 6px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  color: var(--mj-text-primary);
  font-family: inherit;
  font-size: var(--mj-text-sm, 13px);
}

.mj-tts__select:focus-visible,
.mj-tts__input:focus-visible,
.mj-tts__textarea:focus-visible {
  outline: none;
  border-color: var(--mj-border-focus);
  box-shadow: var(--mj-focus-ring);
}

.mj-tts__select:disabled,
.mj-tts__input:disabled,
.mj-tts__textarea:disabled {
  opacity: 0.65;
  cursor: default;
}

.mj-tts__voice-row {
  display: flex;
  align-items: center;
  gap: var(--mj-space-2, 8px);
  flex-wrap: wrap;
}

.mj-tts__voice-select-wrap {
  flex: 1 1 200px;
  min-width: 0;
}

.mj-tts__voice-meta {
  display: flex;
  align-items: center;
  gap: var(--mj-space-1-5, 6px);
  flex-wrap: wrap;
  font-size: var(--mj-text-xs, 11px);
  color: var(--mj-text-muted);
}

.mj-tts__range {
  width: 100%;
  accent-color: var(--mj-brand-primary);
  cursor: pointer;
}

.mj-tts__chips {
  display: flex;
  align-items: center;
  gap: var(--mj-space-1-5, 6px);
  flex-wrap: wrap;
}

.mj-tts__chip {
  padding: 3px 9px;
  border-radius: var(--mj-radius-full, 999px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  color: var(--mj-text-secondary);
  font-size: var(--mj-text-xs, 11px);
  font-weight: var(--mj-font-medium, 500);
  cursor: pointer;
}

.mj-tts__chip:hover:not(:disabled) {
  background: var(--mj-bg-surface-hover);
  color: var(--mj-text-primary);
  border-color: var(--mj-border-strong);
}

.mj-tts__chip:focus-visible {
  outline: none;
  box-shadow: var(--mj-focus-ring);
}

.mj-tts__actions {
  display: flex;
  align-items: center;
  gap: var(--mj-space-2, 8px);
  flex-wrap: wrap;
}

.mj-tts__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: var(--mj-radius-sm, 6px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  color: var(--mj-text-primary);
  font-family: inherit;
  font-size: var(--mj-text-xs, 12px);
  font-weight: var(--mj-font-semibold, 600);
  cursor: pointer;
  white-space: nowrap;
}

.mj-tts__btn:hover:not(:disabled) {
  background: var(--mj-bg-surface-hover);
  border-color: var(--mj-border-strong);
}

.mj-tts__btn:focus-visible {
  outline: none;
  box-shadow: var(--mj-focus-ring);
}

.mj-tts__btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.mj-tts__btn--primary {
  background: var(--mj-brand-primary);
  border-color: var(--mj-brand-primary);
  color: var(--mj-brand-on-primary);
}

.mj-tts__btn--primary:hover:not(:disabled) {
  background: var(--mj-brand-primary-hover);
  border-color: var(--mj-brand-primary-hover);
}

.mj-tts__btn--danger {
  color: var(--mj-status-error-text);
  border-color: var(--mj-status-error-border);
  background: var(--mj-bg-surface);
}

.mj-tts__btn--danger:hover:not(:disabled) {
  background: var(--mj-status-error-bg);
}

.mj-tts__controls-panel {
  display: flex;
  flex-direction: column;
  gap: var(--mj-space-2-5, 10px);
  padding: var(--mj-space-3, 12px);
  border-radius: var(--mj-radius-md, 8px);
  border: 1px solid var(--mj-border-subtle);
  background: var(--mj-bg-surface-sunken);
}

.mj-tts__speakers-list {
  display: flex;
  flex-direction: column;
  gap: var(--mj-space-2, 8px);
}

.mj-tts__speaker-row {
  display: grid;
  grid-template-columns: minmax(110px, 1fr) minmax(110px, 1fr) minmax(120px, 1.15fr) 74px auto;
  gap: var(--mj-space-2, 8px);
  align-items: center;
  padding: var(--mj-space-2, 8px) var(--mj-space-2-5, 10px);
  border-radius: var(--mj-radius-md, 8px);
  border: 1px solid var(--mj-border-default);
  background: var(--mj-bg-surface);
  min-width: 0;
}

.mj-tts__speaker-row > * {
  min-width: 0;
}

@container (max-width: 720px) {
  .mj-tts__speaker-row {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 82px;
  }

  .mj-tts__speaker-id {
    grid-column: 1;
    grid-row: 1;
  }

  .mj-tts__speaker-row > .mj-tts__actions {
    grid-column: 2 / span 2;
    grid-row: 1;
    justify-content: flex-end;
    flex-wrap: nowrap;
  }
}

@container (max-width: 460px) {
  .mj-tts__speaker-row {
    grid-template-columns: 1fr;
  }

  .mj-tts__speaker-id,
  .mj-tts__speaker-row > .mj-tts__actions {
    grid-column: auto;
    grid-row: auto;
    justify-content: flex-start;
  }
}

.mj-tts__speaker-id {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.mj-tts__speaker-name {
  font-size: var(--mj-text-xs, 12px);
  font-weight: var(--mj-font-semibold, 600);
  color: var(--mj-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mj-tts__speaker-role {
  font-size: 11px;
  color: var(--mj-text-muted);
}

.mj-tts__add-speaker {
  display: flex;
  align-items: center;
  gap: var(--mj-space-2, 8px);
  flex-wrap: wrap;
  padding-top: var(--mj-space-1, 4px);
}

.mj-tts__add-speaker .mj-tts__input {
  flex: 1 1 140px;
}

.mj-tts__status {
  padding: 6px 10px;
  border-radius: var(--mj-radius-sm, 6px);
  font-size: var(--mj-text-xs, 12px);
  border: 1px solid var(--mj-status-info-border);
  background: var(--mj-status-info-bg);
  color: var(--mj-status-info-text);
}

.mj-tts__status--error {
  border-color: var(--mj-status-error-border);
  background: var(--mj-status-error-bg);
  color: var(--mj-status-error-text);
}
`;

/** Ensures the semantic token stylesheet is injected once into the owning document head. */
export function EnsureMediaTTSSettingsStyles(doc: Document): void {
  if (!doc?.head) {
    return;
  }
  if (doc.head.querySelector(`style[${STYLE_ELEMENT_ATTR}]`)) {
    return;
  }
  const styleEl = doc.createElement('style');
  styleEl.setAttribute(STYLE_ELEMENT_ATTR, 'true');
  styleEl.textContent = MEDIA_TTS_SETTINGS_CSS;
  doc.head.appendChild(styleEl);
}
